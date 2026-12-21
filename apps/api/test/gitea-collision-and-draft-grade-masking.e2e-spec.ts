import * as crypto from 'crypto';
import * as bcrypt from 'bcryptjs';
import request from 'supertest';
import { GlobalRole, UserStatus } from '@smart-lms/shared';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { GiteaApiService } from '../src/modules/gitea/gitea-api.service';
import {
  AuthenticatedTestSession,
  createE2eTestApp,
  E2eContext,
  loginPrivilegedWith2fa,
  loginStandardUser,
  resetUserTotpToUnenrolled,
  SEEDED_PASSWORD,
} from './e2e-test.helper';

describe('PR #6 Regression E2E: Collision-Free Gitea Auto-Account + Collaborator Write Rights (US-025) & Strict Draft Grade Masking (US-026)', () => {
  let ctx: E2eContext;
  let adminSession: AuthenticatedTestSession;
  let teacherSession: AuthenticatedTestSession;
  let sectionId = '';
  let sectionCode = '';
  let giteaInternalUrl = '';
  let giteaAdminHeaders: Record<string, string> = {};

  beforeAll(async () => {
    ctx = await createE2eTestApp();
    adminSession = await loginPrivilegedWith2fa(ctx, 'admin@lms.edu');
    teacherSession = await loginStandardUser(ctx.app, 'teacher@lms.edu');

    const giteaService = ctx.app.get(GiteaApiService);
    giteaInternalUrl = giteaService.getInternalBaseUrl();
    const authHeader = await giteaService.resolveAdminAuthHeader();
    giteaAdminHeaders = {
      Authorization: authHeader,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };

    const seededSection = await ctx.prisma.courseSection.findFirstOrThrow({
      where: { sectionCode: 'CS301-01' },
    });
    const suffix = `${Date.now().toString().slice(-5)}${crypto.randomBytes(2).toString('hex')}`;

    sectionCode = `CS301-PR6-${suffix}`;
    const secRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/admin/sections')
      .set('Authorization', `Bearer ${adminSession.accessToken}`)
      .send({
        courseId: seededSection.courseId,
        termId: seededSection.termId,
        sectionCode,
        capacity: 50,
        status: 'IN_PROGRESS',
      })
      .expect(201);
    sectionId = (secRes.body as { id: string }).id;

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/admin/sections/${sectionId}/enrollments`)
      .set('Authorization', `Bearer ${adminSession.accessToken}`)
      .send({
        enrollments: [{ userId: teacherSession.user.id, sectionRole: 'TEACHER' }],
        overrideCapacity: false,
      })
      .expect(201);
  });

  afterAll(async () => {
    await resetUserTotpToUnenrolled(ctx.prisma, 'admin@lms.edu');
    await ctx.app.close();
  });

  it('US-025: auto-creates collision-free Gitea accounts for giteaUsername=null students, avoids reserved/external collisions, grants live 204 write collaborator rights, and never leaks localhost:2222 on production GITEA_PUBLIC_URL', async () => {
    const runTag = crypto.randomBytes(3).toString('hex');
    const sharedSlugPrefix = `colstu${runTag}`;
    const preExistingSlug = `exttaken${runTag}`;
    const sameEmailSlug = `samelink${runTag}`;
    const studentPassword = 'StudentAutoGitea2026!';

    // Pre-seed two accounts directly in live Gitea:
    // 1) `exttaken<tag>` owned by an external non-LMS email (must NEVER be hijacked!)
    const extCreateResp = await fetch(`${giteaInternalUrl}/api/v1/admin/users`, {
      method: 'POST',
      headers: giteaAdminHeaders,
      body: JSON.stringify({
        username: preExistingSlug,
        email: `${preExistingSlug}@external-non-lms.org`,
        full_name: 'Pre-Existing External Gitea User',
        password: `${crypto.randomBytes(20).toString('base64url')}A1!`,
        must_change_password: false,
        send_notify: false,
        visibility: 'public',
      }),
    });
    expect([201, 422]).toContain(extCreateResp.status);

    // 2) `samelink<tag>` with the exact same email as an incoming giteaUsername=null LMS student (must link cleanly!)
    const sameEmailAddress = `${sameEmailSlug}@lms.edu`;
    const sameCreateResp = await fetch(`${giteaInternalUrl}/api/v1/admin/users`, {
      method: 'POST',
      headers: giteaAdminHeaders,
      body: JSON.stringify({
        username: sameEmailSlug,
        email: sameEmailAddress,
        full_name: 'Pre-Existing Same Email Student',
        password: `${crypto.randomBytes(20).toString('base64url')}A1!`,
        must_change_password: false,
        send_notify: false,
        visibility: 'public',
      }),
    });
    expect(sameCreateResp.status).toBe(201);
    const sameCreatedJson = (await sameCreateResp.json()) as { id: number };

    // Import a CSV cohort student (giteaUsername omitted -> stored as null) + create 5 collision-matrix students with giteaUsername=null:
    const csvStuEmail = `csv.gitea.${runTag}@lms.edu`;
    const csvImportRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/admin/users/import-csv')
      .set('Authorization', `Bearer ${adminSession.accessToken}`)
      .send({
        csvContent: [
          'email,fullName,institutionalCode,role,sectionCode',
          `${csvStuEmail},CSV Imported Gitea Learner,STU-PR6-${runTag.toUpperCase()},STUDENT,${sectionCode}`,
        ].join('\n'),
        defaultPassword: studentPassword,
      })
      .expect(200);
    expect(csvImportRes.body.importedCount).toBe(1);
    const csvStuRow = await ctx.prisma.user.findUniqueOrThrow({
      where: { email: csvStuEmail },
    });
    expect(csvStuRow.giteaUsername).toBeNull();

    const passwordHash = await bcrypt.hash(studentPassword, 10);
    const studentSpecs = [
      { key: 'stuCsv', email: csvStuEmail, fullName: 'CSV Imported Gitea Learner', alreadyCreatedId: csvStuRow.id },
      { key: 'stuA', email: `${sharedSlugPrefix}@a.lms.edu`, fullName: 'Collision Student A', alreadyCreatedId: null },
      { key: 'stuB', email: `${sharedSlugPrefix}@b.lms.edu`, fullName: 'Collision Student B', alreadyCreatedId: null },
      { key: 'stuReserved', email: `admin@${runTag}.dept.lms.edu`, fullName: 'Reserved Admin Slug Student', alreadyCreatedId: null },
      { key: 'stuExternal', email: `${preExistingSlug}@lms.edu`, fullName: 'External Collision Student', alreadyCreatedId: null },
      { key: 'stuSameEmail', email: sameEmailAddress, fullName: 'Same Email Link Student', alreadyCreatedId: null },
    ] as const;

    const createdStudents: Record<string, { id: string; email: string }> = {};

    for (const spec of studentSpecs) {
      if (spec.alreadyCreatedId) {
        createdStudents[spec.key] = { id: spec.alreadyCreatedId, email: spec.email };
        continue;
      }
      const created = await ctx.prisma.user.create({
        data: {
          email: spec.email,
          passwordHash,
          fullName: spec.fullName,
          institutionalCode: null,
          giteaUsername: null,
          giteaUserId: null,
          role: GlobalRole.STUDENT,
          status: UserStatus.ACTIVE,
        },
      });
      expect(created.giteaUsername).toBeNull();
      createdStudents[spec.key] = { id: created.id, email: spec.email };
    }

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/admin/sections/${sectionId}/enrollments`)
      .set('Authorization', `Bearer ${adminSession.accessToken}`)
      .send({
        enrollments: Object.entries(createdStudents)
          .filter(([key]) => key !== 'stuCsv')
          .map(([, u]) => ({
            userId: u.id,
            sectionRole: 'STUDENT',
          })),
        overrideCapacity: false,
      })
      .expect(201);

    const now = Date.now();
    const giteaAsgnRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/assignments`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        title: `Collision Safe Gitea Lab ${runTag}`,
        instructionsMarkdown: 'Implement sum(a, b).',
        submissionMode: 'GITEA_REPO',
        maxScore: 100,
        availableFrom: new Date(now - 3600_000).toISOString(),
        dueDate: new Date(now + 86400_000).toISOString(),
        hardCutOffDate: new Date(now + 172800_000).toISOString(),
        giteaTemplateOwner: 'lms-templates',
        giteaTemplateRepo: 'cs301-starter',
        isPublished: true,
      })
      .expect(201);
    const giteaAsgnId = (giteaAsgnRes.body as ApiSchemas['AssignmentResponseDto']).id;

    const allocatedUsernames = new Set<string>();
    const sessionsByKey: Record<string, AuthenticatedTestSession> = {};

    for (const spec of studentSpecs) {
      const stuInfo = createdStudents[spec.key]!;
      const stuSession = await loginStandardUser(ctx.app, stuInfo.email, studentPassword);
      sessionsByKey[spec.key] = stuSession;

      const provRes = await request(ctx.app.getHttpServer())
        .post(`/api/v1/sections/${sectionId}/assignments/${giteaAsgnId}/gitea/provision`)
        .set('Authorization', `Bearer ${stuSession.accessToken}`)
        .send({})
        .expect(201);

      const prov = provRes.body as ApiSchemas['ProvisionGiteaWorkspaceResponseDto'];
      const dbAfter = await ctx.prisma.user.findUniqueOrThrow({ where: { id: stuInfo.id } });

      expect(dbAfter.giteaUsername).toBeTruthy();
      expect(dbAfter.giteaUserId).not.toBeNull();
      const resolvedUsername = dbAfter.giteaUsername!;

      expect(allocatedUsernames.has(resolvedUsername)).toBe(false);
      allocatedUsernames.add(resolvedUsername);

      // Verify Gitea user exists on live Gitea
      const liveUserResp = await fetch(
        `${giteaInternalUrl}/api/v1/users/${encodeURIComponent(resolvedUsername)}`,
        { headers: giteaAdminHeaders },
      );
      expect(liveUserResp.status).toBe(200);

      // Verify live Gitea collaborator membership returns 204 No Content & write permission
      const collabCheckResp = await fetch(
        `${giteaInternalUrl}/api/v1/repos/${encodeURIComponent(prov.repoOwner)}/${encodeURIComponent(prov.repoName)}/collaborators/${encodeURIComponent(resolvedUsername)}`,
        { headers: giteaAdminHeaders },
      );
      expect(collabCheckResp.status).toBe(204);

      const permResp = await fetch(
        `${giteaInternalUrl}/api/v1/repos/${encodeURIComponent(prov.repoOwner)}/${encodeURIComponent(prov.repoName)}/collaborators/${encodeURIComponent(resolvedUsername)}/permission`,
        { headers: giteaAdminHeaders },
      );
      expect(permResp.status).toBe(200);
      const permJson = (await permResp.json()) as { permission?: string };
      expect(['write', 'admin']).toContain(permJson.permission);
    }

    // Specific collision assertions
    const stuCsvDb = await ctx.prisma.user.findUniqueOrThrow({
      where: { id: createdStudents.stuCsv!.id },
    });
    const stuADb = await ctx.prisma.user.findUniqueOrThrow({
      where: { id: createdStudents.stuA!.id },
    });
    const stuBDb = await ctx.prisma.user.findUniqueOrThrow({
      where: { id: createdStudents.stuB!.id },
    });
    const stuReservedDb = await ctx.prisma.user.findUniqueOrThrow({
      where: { id: createdStudents.stuReserved!.id },
    });
    const stuExternalDb = await ctx.prisma.user.findUniqueOrThrow({
      where: { id: createdStudents.stuExternal!.id },
    });
    const stuSameEmailDb = await ctx.prisma.user.findUniqueOrThrow({
      where: { id: createdStudents.stuSameEmail!.id },
    });

    expect(stuCsvDb.giteaUsername).toBe(`stu-pr6-${runTag}`);
    expect(stuADb.giteaUsername).toBe(sharedSlugPrefix);
    expect(stuBDb.giteaUsername).toBe(
      `${sharedSlugPrefix}-${createdStudents.stuB!.id.replace(/-/g, '').slice(0, 6)}`,
    );
    expect(stuReservedDb.giteaUsername).not.toBe('admin');
    expect(stuReservedDb.giteaUsername?.startsWith('lms-admin')).toBe(true);
    expect(stuExternalDb.giteaUsername).toBe(
      `${preExistingSlug}-${createdStudents.stuExternal!.id.replace(/-/g, '').slice(0, 6)}`,
    );
    expect(stuSameEmailDb.giteaUsername).toBe(sameEmailSlug);
    expect(stuSameEmailDb.giteaUserId).toBe(sameCreatedJson.id);

    // Confirm pre-existing external Gitea user was untouched
    const extVerifyResp = await fetch(
      `${giteaInternalUrl}/api/v1/users/${encodeURIComponent(preExistingSlug)}`,
      { headers: giteaAdminHeaders },
    );
    const extVerifyJson = (await extVerifyResp.json()) as { email?: string };
    expect(extVerifyJson.email).toBe(`${preExistingSlug}@external-non-lms.org`);

    // Verify sshUrl formatting with production GITEA_PUBLIC_URL=https://git.smart-lms.app never leaks localhost:2222
    const prevPublicUrl = process.env.GITEA_PUBLIC_URL;
    try {
      process.env.GITEA_PUBLIC_URL = 'https://git.smart-lms.app';
      const prodSshRes = await request(ctx.app.getHttpServer())
        .post(`/api/v1/sections/${sectionId}/assignments/${giteaAsgnId}/gitea/provision`)
        .set('Authorization', `Bearer ${sessionsByKey.stuA!.accessToken}`)
        .send({});
      expect([200, 201]).toContain(prodSshRes.status);
      const prodProv = prodSshRes.body as ApiSchemas['ProvisionGiteaWorkspaceResponseDto'];
      expect(prodProv.sshUrl).toBe(
        `git@git.smart-lms.app:${prodProv.repoOwner}/${prodProv.repoName}.git`,
      );
      expect(prodProv.sshUrl).not.toContain('localhost:2222');
    } finally {
      if (prevPublicUrl === undefined) {
        delete process.env.GITEA_PUBLIC_URL;
      } else {
        process.env.GITEA_PUBLIC_URL = prevPublicUrl;
      }
    }
  }, 45_000);

  it('US-026: enforces zero draft grade leakage across #62, #64, #53, #69 (masking on-time SUBMITTED and late LATE_SUBMITTED) and exposes feedbackMarkdown + rubricBreakdownJson upon publication', async () => {
    const tag = crypto.randomBytes(3).toString('hex');
    const stuPass = SEEDED_PASSWORD;
    const pwdHash = await bcrypt.hash(stuPass, 10);

    const [onTimeUser, lateUser] = await Promise.all([
      ctx.prisma.user.create({
        data: {
          email: `ontime.mask.${tag}@lms.edu`,
          passwordHash: pwdHash,
          fullName: 'OnTime Mask Student',
          role: GlobalRole.STUDENT,
          status: UserStatus.ACTIVE,
        },
      }),
      ctx.prisma.user.create({
        data: {
          email: `late.mask.${tag}@lms.edu`,
          passwordHash: pwdHash,
          fullName: 'Late Mask Student',
          role: GlobalRole.STUDENT,
          status: UserStatus.ACTIVE,
        },
      }),
    ]);
    const onTimeStuId = onTimeUser.id;
    const lateStuId = lateUser.id;

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/admin/sections/${sectionId}/enrollments`)
      .set('Authorization', `Bearer ${adminSession.accessToken}`)
      .send({
        enrollments: [
          { userId: onTimeStuId, sectionRole: 'STUDENT' },
          { userId: lateStuId, sectionRole: 'STUDENT' },
        ],
        overrideCapacity: false,
      })
      .expect(201);

    const onTimeSession = await loginStandardUser(
      ctx.app,
      `ontime.mask.${tag}@lms.edu`,
      stuPass,
    );
    const lateSession = await loginStandardUser(
      ctx.app,
      `late.mask.${tag}@lms.edu`,
      stuPass,
    );

    const now = Date.now();
    // 1) On-time rubric-graded assignment
    const asgnRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/assignments`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        title: `Draft Grade Masking Essay ${tag}`,
        instructionsMarkdown: 'Explain linearizability vs sequential consistency.',
        submissionMode: 'RICH_TEXT',
        maxScore: 100,
        weightPercent: 60,
        availableFrom: new Date(now - 3600_000).toISOString(),
        dueDate: new Date(now + 86400_000).toISOString(),
        hardCutOffDate: new Date(now + 172800_000).toISOString(),
        isPublished: true,
      })
      .expect(201);
    const assignmentId = (asgnRes.body as ApiSchemas['AssignmentResponseDto']).id;

    const rubricRes = await request(ctx.app.getHttpServer())
      .put(`/api/v1/sections/${sectionId}/assignments/${assignmentId}/rubric`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        title: 'Consistency Models Rubric',
        criteria: [
          {
            title: 'Formal Definitions',
            maxPoints: 60,
            orderIndex: 0,
            levels: [
              { id: 'f-hi', label: 'Complete', points: 60 },
              { id: 'f-lo', label: 'Partial', points: 30 },
            ],
          },
          {
            title: 'Real-World Examples',
            maxPoints: 40,
            orderIndex: 1,
            levels: [
              { id: 'e-hi', label: 'Complete', points: 40 },
              { id: 'e-lo', label: 'Partial', points: 20 },
            ],
          },
        ],
      })
      .expect(200);
    const rubric = rubricRes.body as ApiSchemas['RubricResponseDto'];
    const c1Id = rubric.criteria[0]!.id;
    const c2Id = rubric.criteria[1]!.id;

    // 2) Past-due assignment to verify late-submitted draft grade masks status to LATE_SUBMITTED
    const lateAsgnRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/assignments`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        title: `Late Draft Masking Lab ${tag}`,
        instructionsMarkdown: 'Late submission status masking verification.',
        submissionMode: 'RICH_TEXT',
        maxScore: 100,
        weightPercent: 40,
        availableFrom: new Date(now - 72 * 3600_000).toISOString(),
        dueDate: new Date(now - 12 * 3600_000).toISOString(),
        hardCutOffDate: new Date(now + 48 * 3600_000).toISOString(),
        latePenaltyPerDayPercent: 10,
        maxLatePenaltyPercent: 50,
        isPublished: true,
      })
      .expect(201);
    const lateAssignmentId = (lateAsgnRes.body as ApiSchemas['AssignmentResponseDto']).id;

    const onTimeAttemptRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/assignments/${assignmentId}/submit-text`)
      .set('Authorization', `Bearer ${onTimeSession.accessToken}`)
      .send({ richTextContent: '# Linearizability Proof\nReal-time ordering invariants.' })
      .expect(201);
    const onTimeSubId = onTimeAttemptRes.body.submissionId as string;
    const onTimeAttemptId = onTimeAttemptRes.body.id as string;

    const lateAttemptRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/assignments/${lateAssignmentId}/submit-text`)
      .set('Authorization', `Bearer ${lateSession.accessToken}`)
      .send({ richTextContent: '# Late Consistency Report' })
      .expect(201);
    const lateSubId = lateAttemptRes.body.submissionId as string;
    const lateAttemptId = lateAttemptRes.body.id as string;
    expect(lateAttemptRes.body.isLate).toBe(true);

    // Teacher pins annotation on OnTime student's attempt
    await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/attempts/${onTimeAttemptId}/annotations`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        targetType: 'CODE_LINE',
        lineStart: 1,
        lineEnd: 1,
        commentText: 'Confidential teacher draft annotation',
      })
      .expect(201);

    // Teacher saves UNPUBLISHED DRAFT grades (isPublished: false) for both students
    const draftGradeRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/submissions/${onTimeSubId}/grade`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        attemptId: onTimeAttemptId,
        rubricBreakdown: [
          { criterionId: c1Id, levelId: 'f-hi', pointsAwarded: 54, comment: 'Draft c1 note' },
          { criterionId: c2Id, levelId: 'e-hi', pointsAwarded: 34, comment: 'Draft c2 note' },
        ],
        feedbackMarkdown: 'SECRET_UNPUBLISHED_DRAFT_FEEDBACK',
        isPublished: false,
      })
      .expect(201);
    expect(draftGradeRes.body.isPublished).toBe(false);
    expect(draftGradeRes.body.finalScore).toBe(88);

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/submissions/${lateSubId}/grade`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        attemptId: lateAttemptId,
        rawScore: 90,
        feedbackMarkdown: 'SECRET_LATE_DRAFT_FEEDBACK',
        isPublished: false,
      })
      .expect(201);

    // TEACHER sees full draft gradeRecord on #64
    const teacherDraftView = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${sectionId}/submissions/${onTimeSubId}`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .expect(200);
    expect(teacherDraftView.body.status).toBe('GRADED');
    expect(teacherDraftView.body.finalScore).toBe(88);
    expect(teacherDraftView.body.attempts[0].annotations).toHaveLength(1);
    expect(teacherDraftView.body.gradeRecord).toMatchObject({
      attemptId: onTimeAttemptId,
      graderId: teacherSession.user.id,
      rawScore: 88,
      finalScore: 88,
      feedbackMarkdown: 'SECRET_UNPUBLISHED_DRAFT_FEEDBACK',
      isPublished: false,
    });
    expect(teacherDraftView.body.gradeRecord.rubricBreakdownJson).toHaveLength(2);
    expect(typeof teacherDraftView.body.gradeRecord.updatedAt).toBe('string');

    // STUDENT sees ZERO draft leakage across #62, #64, #53, #69 + DB CourseEnrollment
    const stuMySubDraft = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${sectionId}/assignments/${assignmentId}/my-submission`)
      .set('Authorization', `Bearer ${onTimeSession.accessToken}`)
      .expect(200);
    expect(stuMySubDraft.body.status).toBe('SUBMITTED');
    expect(stuMySubDraft.body.finalScore).toBeNull();
    expect(stuMySubDraft.body.gradeRecord).toBeNull();
    expect(stuMySubDraft.body.attempts[0].annotations).toEqual([]);
    expect(JSON.stringify(stuMySubDraft.body)).not.toContain('SECRET_UNPUBLISHED_DRAFT_FEEDBACK');

    const stuByIdDraft = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${sectionId}/submissions/${onTimeSubId}`)
      .set('Authorization', `Bearer ${onTimeSession.accessToken}`)
      .expect(200);
    expect(stuByIdDraft.body.status).toBe('SUBMITTED');
    expect(stuByIdDraft.body.finalScore).toBeNull();
    expect(stuByIdDraft.body.gradeRecord).toBeNull();
    expect(stuByIdDraft.body.attempts[0].annotations).toEqual([]);

    const lateMySubDraft = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${sectionId}/assignments/${lateAssignmentId}/my-submission`)
      .set('Authorization', `Bearer ${lateSession.accessToken}`)
      .expect(200);
    expect(lateMySubDraft.body.status).toBe('LATE_SUBMITTED');
    expect(lateMySubDraft.body.gradeRecord).toBeNull();

    const onTimeAsgnList = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${sectionId}/assignments`)
      .set('Authorization', `Bearer ${onTimeSession.accessToken}`)
      .expect(200);
    const listedOnTime = (onTimeAsgnList.body as ApiSchemas['AssignmentResponseDto'][]).find(
      (a) => a.id === assignmentId,
    );
    expect(listedOnTime?.mySubmissionStatus).toBe('SUBMITTED');

    const lateAsgnList = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${sectionId}/assignments`)
      .set('Authorization', `Bearer ${lateSession.accessToken}`)
      .expect(200);
    const listedLate = (lateAsgnList.body as ApiSchemas['AssignmentResponseDto'][]).find(
      (a) => a.id === lateAssignmentId,
    );
    expect(listedLate?.mySubmissionStatus).toBe('LATE_SUBMITTED');

    const stuGradebookDraft = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${sectionId}/gradebook`)
      .set('Authorization', `Bearer ${onTimeSession.accessToken}`)
      .expect(200);
    const stuRowDraft = stuGradebookDraft.body.rows[0];
    expect(stuRowDraft.courseFinalScore).toBeNull();
    expect(stuRowDraft.letterGrade).toBeNull();
    const draftCell = (
      stuRowDraft.grades as Array<{
        assignmentId: string;
        status: string | null;
        rawScore: number | null;
        finalScore: number | null;
        isPublished: boolean;
      }>
    ).find((g) => g.assignmentId === assignmentId);
    expect(draftCell).toMatchObject({
      assignmentId,
      status: 'SUBMITTED',
      rawScore: null,
      finalScore: null,
      isPublished: false,
    });

    const enrollDraftDb = await ctx.prisma.courseEnrollment.findUniqueOrThrow({
      where: {
        sectionId_userId: {
          sectionId,
          userId: onTimeStuId,
        },
      },
    });
    expect(enrollDraftDb.finalScore).toBeNull();
    expect(enrollDraftDb.letterGrade).toBeNull();

    // Teacher now PUBLISHES the grade (isPublished: true)
    await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/submissions/${onTimeSubId}/grade`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        attemptId: onTimeAttemptId,
        rubricBreakdown: [
          { criterionId: c1Id, levelId: 'f-hi', pointsAwarded: 56, comment: 'Excellent formal proof' },
          { criterionId: c2Id, levelId: 'e-hi', pointsAwarded: 36, comment: 'Clear Spanner & Etcd examples' },
        ],
        feedbackMarkdown: 'Official published feedback: outstanding consistency analysis!',
        isPublished: true,
      })
      .expect(201);

    // STUDENT now receives complete gradeRecord including feedbackMarkdown & rubricBreakdownJson on BOTH #62 and #64
    const stuMySubPub = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${sectionId}/assignments/${assignmentId}/my-submission`)
      .set('Authorization', `Bearer ${onTimeSession.accessToken}`)
      .expect(200);
    expect(stuMySubPub.body.status).toBe('GRADED');
    expect(stuMySubPub.body.finalScore).toBe(92);
    expect(stuMySubPub.body.attempts[0].annotations).toHaveLength(1);
    expect(stuMySubPub.body.gradeRecord).toMatchObject({
      attemptId: onTimeAttemptId,
      graderId: teacherSession.user.id,
      rawScore: 92,
      finalScore: 92,
      feedbackMarkdown: 'Official published feedback: outstanding consistency analysis!',
      isPublished: true,
    });
    expect(stuMySubPub.body.gradeRecord.rubricBreakdownJson).toEqual([
      {
        criterionId: c1Id,
        levelId: 'f-hi',
        pointsAwarded: 56,
        comment: 'Excellent formal proof',
      },
      {
        criterionId: c2Id,
        levelId: 'e-hi',
        pointsAwarded: 36,
        comment: 'Clear Spanner & Etcd examples',
      },
    ]);

    const stuByIdPub = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${sectionId}/submissions/${onTimeSubId}`)
      .set('Authorization', `Bearer ${onTimeSession.accessToken}`)
      .expect(200);
    expect(stuByIdPub.body.status).toBe('GRADED');
    expect(stuByIdPub.body.gradeRecord.feedbackMarkdown).toBe(
      'Official published feedback: outstanding consistency analysis!',
    );
    expect(stuByIdPub.body.gradeRecord.rubricBreakdownJson).toHaveLength(2);

    const stuGradebookPub = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${sectionId}/gradebook`)
      .set('Authorization', `Bearer ${onTimeSession.accessToken}`)
      .expect(200);
    expect(stuGradebookPub.body.rows[0].courseFinalScore).toBe(92);
    expect(typeof stuGradebookPub.body.rows[0].letterGrade).toBe('string');
  }, 45_000);

  it('US-025 (Pre-Existing giteaUsername Identity Guard): blocks mismatched giteaUserId, mismatched email, Gitea admin account, and stale 404 bound ID with 409 GITEA_USER_IDENTITY_MISMATCH (zero collaborator grant), while binding & granting write access to legitimate pre-set user', async () => {
    const tag = crypto.randomBytes(3).toString('hex');
    const stuPass = 'StudentIdentityGuard2026!';
    const pwdHash = await bcrypt.hash(stuPass, 10);

    // Pre-create two real Gitea users on live Gitea:
    // A) `giteavictim<tag>` with email `real.owner.<tag>@external.edu`
    const victimHandle = `giteavictim${tag}`;
    const victimCreateResp = await fetch(`${giteaInternalUrl}/api/v1/admin/users`, {
      method: 'POST',
      headers: giteaAdminHeaders,
      body: JSON.stringify({
        username: victimHandle,
        email: `real.owner.${tag}@external.edu`,
        full_name: 'Real External Gitea Owner',
        password: `${crypto.randomBytes(20).toString('base64url')}A1!`,
        must_change_password: false,
        send_notify: false,
        visibility: 'public',
      }),
    });
    expect(victimCreateResp.status).toBe(201);
    const victimJson = (await victimCreateResp.json()) as { id: number };

    // B) `legitpreset<tag>` with email `legit.preset.<tag>@lms.edu` (matches legitimate LMS student)
    const legitHandle = `legitpreset${tag}`;
    const legitEmail = `legit.preset.${tag}@lms.edu`;
    const legitCreateResp = await fetch(`${giteaInternalUrl}/api/v1/admin/users`, {
      method: 'POST',
      headers: giteaAdminHeaders,
      body: JSON.stringify({
        username: legitHandle,
        email: legitEmail,
        full_name: 'Legit Pre-Set Student',
        password: `${crypto.randomBytes(20).toString('base64url')}A1!`,
        must_change_password: false,
        send_notify: false,
        visibility: 'public',
      }),
    });
    expect(legitCreateResp.status).toBe(201);
    const legitJson = (await legitCreateResp.json()) as { id: number };

    // C) `idmismatch<tag>` with email `id.mismatch.<tag>@lms.edu`, while LMS DB stores wrong giteaUserId
    const idMismatchHandle = `idmismatch${tag}`;
    const idMismatchEmail = `id.mismatch.${tag}@lms.edu`;
    const idMismatchCreateResp = await fetch(`${giteaInternalUrl}/api/v1/admin/users`, {
      method: 'POST',
      headers: giteaAdminHeaders,
      body: JSON.stringify({
        username: idMismatchHandle,
        email: idMismatchEmail,
        full_name: 'ID Mismatch Student',
        password: `${crypto.randomBytes(20).toString('base64url')}A1!`,
        must_change_password: false,
        send_notify: false,
        visibility: 'public',
      }),
    });
    expect(idMismatchCreateResp.status).toBe(201);
    const idMismatchJson = (await idMismatchCreateResp.json()) as { id: number };

    const giteaAdminUsername =
      process.env.GITEA_ADMIN_USERNAME?.trim() || 'lms-gitea-admin';

    await ctx.prisma.user.updateMany({
      where: {
        giteaUsername: giteaAdminUsername,
        email: { startsWith: 'admin.claim.' },
      },
      data: { giteaUsername: null },
    });

    const [
      stuWrongId,
      stuWrongEmail,
      stuAdminClaim,
      stuStale404,
      stuLegitPreSet,
    ] = await Promise.all([
      // 1. Stored giteaUserId != live Gitea id
      ctx.prisma.user.create({
        data: {
          email: idMismatchEmail,
          passwordHash: pwdHash,
          fullName: 'Wrong Gitea ID Student',
          giteaUsername: idMismatchHandle,
          giteaUserId: idMismatchJson.id + 999999,
          role: GlobalRole.STUDENT,
          status: UserStatus.ACTIVE,
        },
      }),
      // 2a. Pre-existing giteaUsername pointing to live Gitea user with DIFFERENT email
      ctx.prisma.user.create({
        data: {
          email: `impersonator.${tag}@lms.edu`,
          passwordHash: pwdHash,
          fullName: 'Email Impersonator Student',
          giteaUsername: victimHandle,
          giteaUserId: null,
          role: GlobalRole.STUDENT,
          status: UserStatus.ACTIVE,
        },
      }),
      // 2b. Pre-existing giteaUsername pointing to Gitea admin account
      ctx.prisma.user.create({
        data: {
          email: `admin.claim.${tag}@lms.edu`,
          passwordHash: pwdHash,
          fullName: 'Admin Handle Claim Student',
          giteaUsername: giteaAdminUsername,
          giteaUserId: null,
          role: GlobalRole.STUDENT,
          status: UserStatus.ACTIVE,
        },
      }),
      // 3. Pre-existing giteaUsername + non-null giteaUserId where live Gitea returns 404
      ctx.prisma.user.create({
        data: {
          email: `stale404.${tag}@lms.edu`,
          passwordHash: pwdHash,
          fullName: 'Stale 404 Bound Student',
          giteaUsername: `missinggitea${tag}`,
          giteaUserId: victimJson.id + 888888,
          role: GlobalRole.STUDENT,
          status: UserStatus.ACTIVE,
        },
      }),
      // 4. Legitimate pre-existing giteaUsername (giteaUserId: null, matching email)
      ctx.prisma.user.create({
        data: {
          email: legitEmail,
          passwordHash: pwdHash,
          fullName: 'Legit Pre-Set Student',
          giteaUsername: legitHandle,
          giteaUserId: null,
          role: GlobalRole.STUDENT,
          status: UserStatus.ACTIVE,
        },
      }),
    ]);

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/admin/sections/${sectionId}/enrollments`)
      .set('Authorization', `Bearer ${adminSession.accessToken}`)
      .send({
        enrollments: [
          stuWrongId,
          stuWrongEmail,
          stuAdminClaim,
          stuStale404,
          stuLegitPreSet,
        ].map((u) => ({
          userId: u.id,
          sectionRole: 'STUDENT',
        })),
        overrideCapacity: false,
      })
      .expect(201);

    const now = Date.now();
    const asgnRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/assignments`)
      .set('Authorization', `Bearer ${teacherSession.accessToken}`)
      .send({
        title: `Identity Guard Gitea Lab ${tag}`,
        instructionsMarkdown: 'Verify Gitea user identity binding.',
        submissionMode: 'GITEA_REPO',
        maxScore: 100,
        availableFrom: new Date(now - 3600_000).toISOString(),
        dueDate: new Date(now + 86400_000).toISOString(),
        hardCutOffDate: new Date(now + 172800_000).toISOString(),
        giteaTemplateOwner: 'lms-templates',
        giteaTemplateRepo: 'cs301-starter',
        isPublished: true,
      })
      .expect(201);
    const guardAsgnId = (asgnRes.body as ApiSchemas['AssignmentResponseDto']).id;

    // Cases 1, 2a, 2b, 3 MUST all reject with 409 GITEA_USER_IDENTITY_MISMATCH and create zero submissions
    for (const rejectedStu of [stuWrongId, stuWrongEmail, stuAdminClaim, stuStale404]) {
      const sess = await loginStandardUser(ctx.app, rejectedStu.email, stuPass);
      const errRes = await request(ctx.app.getHttpServer())
        .post(`/api/v1/sections/${sectionId}/assignments/${guardAsgnId}/gitea/provision`)
        .set('Authorization', `Bearer ${sess.accessToken}`)
        .send({})
        .expect(409);

      expect(errRes.body.errorCode).toBe('GITEA_USER_IDENTITY_MISMATCH');

      const subRow = await ctx.prisma.submission.findUnique({
        where: {
          assignmentId_studentId: {
            assignmentId: guardAsgnId,
            studentId: rejectedStu.id,
          },
        },
      });
      expect(subRow).toBeNull();
    }

    // Confirm stale 404 handle was NOT silently recreated in live Gitea
    const staleGiteaCheck = await fetch(
      `${giteaInternalUrl}/api/v1/users/${encodeURIComponent(`missinggitea${tag}`)}`,
      { headers: giteaAdminHeaders },
    );
    expect(staleGiteaCheck.status).toBe(404);

    // Case 4: Legitimate pre-existing giteaUsername binds giteaUserId in DB and receives 204 write collaborator access
    const legitSess = await loginStandardUser(ctx.app, stuLegitPreSet.email, stuPass);
    const legitProvRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/sections/${sectionId}/assignments/${guardAsgnId}/gitea/provision`)
      .set('Authorization', `Bearer ${legitSess.accessToken}`)
      .send({})
      .expect(201);

    const legitProv = legitProvRes.body as ApiSchemas['ProvisionGiteaWorkspaceResponseDto'];
    const legitDbAfter = await ctx.prisma.user.findUniqueOrThrow({
      where: { id: stuLegitPreSet.id },
    });
    expect(legitDbAfter.giteaUsername).toBe(legitHandle);
    expect(legitDbAfter.giteaUserId).toBe(legitJson.id);

    const collabResp = await fetch(
      `${giteaInternalUrl}/api/v1/repos/${encodeURIComponent(legitProv.repoOwner)}/${encodeURIComponent(legitProv.repoName)}/collaborators/${encodeURIComponent(legitHandle)}`,
      { headers: giteaAdminHeaders },
    );
    expect(collabResp.status).toBe(204);
  }, 45_000);
});
