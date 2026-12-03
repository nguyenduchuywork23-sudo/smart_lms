import * as crypto from 'crypto';
import * as bcrypt from 'bcryptjs';
import request from 'supertest';
import {
  GlobalRole,
  SectionRole,
  SubmissionMode,
  SubmissionStatus,
  TicketStatus,
  TicketType,
  UserStatus,
} from '@smart-lms/shared';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import {
  type AuthenticatedTestSession,
  createE2eTestApp,
  type E2eContext,
  loginPrivilegedWith2fa,
  loginStandardUser,
  resetUserTotpToUnenrolled,
  SEEDED_PASSWORD,
} from './e2e-test.helper';

describe('EPIC 4 — Admin Catalog, Bulk CSV Cohort Import, Enrollment Cache Sync & Ticket Overrides (US-014..US-017)', () => {
  let ctx: E2eContext;
  let admin: AuthenticatedTestSession;
  let teacher: AuthenticatedTestSession;
  let student1: AuthenticatedTestSession;

  beforeAll(async () => {
    ctx = await createE2eTestApp();
    admin = await loginPrivilegedWith2fa(ctx, 'admin@lms.edu');
    teacher = await loginStandardUser(ctx.app, 'teacher@lms.edu');
    student1 = await loginStandardUser(ctx.app, 'student1@lms.edu');
  });

  afterAll(async () => {
    // Ensure seeded 2026-FALL term stays current
    await ctx.prisma.academicTerm.updateMany({
      where: { code: { not: '2026-FALL' } },
      data: { isCurrent: false },
    });
    await ctx.prisma.academicTerm.updateMany({
      where: { code: '2026-FALL' },
      data: { isCurrent: true },
    });
    await resetUserTotpToUnenrolled(ctx.prisma, 'admin@lms.edu');
    await ctx.app.close();
  });

  describe('US-014 — Academic Terms, Departments, Courses & Gitea Section Provisioning', () => {
    it('creates Term (enforcing single isCurrent) -> Department -> Course -> Section + 409 on duplicate section', async () => {
      const tag = crypto.randomUUID().slice(0, 5).toUpperCase();

      const termRes = await request(ctx.app.getHttpServer())
        .post('/api/v1/admin/terms')
        .set('Authorization', `Bearer ${admin.accessToken}`)
        .send({
          code: `2027-S-${tag}`,
          name: `Spring ${tag}`,
          startDate: '2027-01-15T00:00:00.000Z',
          endDate: '2027-05-30T23:59:59.000Z',
          isCurrent: true,
        })
        .expect(201);

      // Verify single-current-term invariant
      const currentTerms = await ctx.prisma.academicTerm.findMany({
        where: { isCurrent: true },
      });
      expect(currentTerms).toHaveLength(1);
      expect(currentTerms[0]?.id).toBe(termRes.body.id);

      // Restore 2026-FALL as current via PATCH
      const fallTerm = await ctx.prisma.academicTerm.findUniqueOrThrow({
        where: { code: '2026-FALL' },
      });
      await request(ctx.app.getHttpServer())
        .patch(`/api/v1/admin/terms/${fallTerm.id}`)
        .set('Authorization', `Bearer ${admin.accessToken}`)
        .send({ isCurrent: true })
        .expect(200);

      const deptRes = await request(ctx.app.getHttpServer())
        .post('/api/v1/admin/departments')
        .set('Authorization', `Bearer ${admin.accessToken}`)
        .send({
          code: `AI-${tag}`,
          name: `Department of AI ${tag}`,
        })
        .expect(201);

      const courseRes = await request(ctx.app.getHttpServer())
        .post('/api/v1/admin/courses')
        .set('Authorization', `Bearer ${admin.accessToken}`)
        .send({
          departmentId: deptRes.body.id,
          code: `AI400-${tag}`,
          title: 'Autonomous Systems Engineering',
          credits: 4,
        })
        .expect(201);

      const secRes = await request(ctx.app.getHttpServer())
        .post('/api/v1/admin/sections')
        .set('Authorization', `Bearer ${admin.accessToken}`)
        .send({
          courseId: courseRes.body.id,
          termId: fallTerm.id,
          sectionCode: `AI400-${tag}-01`,
          capacity: 30,
        })
        .expect(201);

      expect(secRes.body.giteaOrgName).toBeTruthy();

      // Duplicate (courseId, termId, sectionCode) MUST return 409 Conflict
      await request(ctx.app.getHttpServer())
        .post('/api/v1/admin/sections')
        .set('Authorization', `Bearer ${admin.accessToken}`)
        .send({
          courseId: courseRes.body.id,
          termId: fallTerm.id,
          sectionCode: `AI400-${tag}-01`,
          capacity: 30,
        })
        .expect(409);
    });
  });

  describe('US-015 — Bulk CSV Cohort User Import, Privilege Escalation Block & Instant Lock Revocation', () => {
    it('blocks SYSADMIN in CSV (403), reports row errors on mixed CSV, imports valid cohort, and immediately revokes locked user token', async () => {
      const tag = crypto.randomUUID().slice(0, 5).toLowerCase();

      // 1. Attempting to import SYSADMIN via CSV MUST be blocked with 403 PRIVILEGE_ESCALATION_BLOCKED
      const escalationCsv = [
        'email,fullName,institutionalCode,role,sectionCode',
        `rogue.${tag}@lms.edu,Rogue Admin,SYS-ROGUE,SYSADMIN,CS301-01`,
      ].join('\n');

      const escRes = await request(ctx.app.getHttpServer())
        .post('/api/v1/admin/users/import-csv')
        .set('Authorization', `Bearer ${admin.accessToken}`)
        .send({ csvContent: escalationCsv })
        .expect(403);
      expect(escRes.body.errorCode).toBe('PRIVILEGE_ESCALATION_BLOCKED');

      // 2. Mixed valid + malformed CSV returns structured row errors and imports valid rows
      const validImportedEmail = `csv.stu.${tag}@lms.edu`;
      const mixedCsv = [
        'email,fullName,institutionalCode,role,sectionCode',
        `${validImportedEmail},Pham Van Minh,STU-CSV-${tag.toUpperCase()},STUDENT,CS301-01`,
        `not-an-email,Bad Email Row,STU-BAD-${tag.toUpperCase()},STUDENT,CS301-01`,
      ].join('\n');

      const importRes = await request(ctx.app.getHttpServer())
        .post('/api/v1/admin/users/import-csv')
        .set('Authorization', `Bearer ${admin.accessToken}`)
        .send({
          csvContent: mixedCsv,
          defaultPassword: SEEDED_PASSWORD,
        })
        .expect(200);

      const report = importRes.body as ApiSchemas['ImportCsvUsersResponseDto'];
      expect(report.importedCount).toBe(1);
      expect(report.errors.length).toBeGreaterThanOrEqual(1);
      expect(report.errors[0]?.field).toBe('email');

      // 3. Imported student logs in -> Admin locks user -> active token immediately returns 401!
      const importedLogin = await loginStandardUser(ctx.app, validImportedEmail);
      const importedUserId = importedLogin.user.id;

      await request(ctx.app.getHttpServer())
        .patch(`/api/v1/admin/users/${importedUserId}/status`)
        .set('Authorization', `Bearer ${admin.accessToken}`)
        .send({ status: UserStatus.LOCKED, reason: 'E2E lock test' })
        .expect(200);

      await request(ctx.app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${importedLogin.accessToken}`)
        .expect(401);
    });
  });

  describe('US-016 — Section Capacity Enforcement & Instant Redis Context Cache Invalidation', () => {
    it('enforces capacity (409) and busts Redis CourseContextGuard cache immediately on enroll & remove', async () => {
      const tag = crypto.randomUUID().slice(0, 5);
      const pwdHash = await bcrypt.hash(SEEDED_PASSWORD, 10);

      const freshStudentEmail = `cache.stu.${tag}@lms.edu`;
      const extraStudentEmail = `extra.stu.${tag}@lms.edu`;
      const [freshStu, extraStu] = await Promise.all([
        ctx.prisma.user.create({
          data: {
            email: freshStudentEmail,
            passwordHash: pwdHash,
            fullName: 'Cache Sync Learner',
            institutionalCode: `STU-CS-${tag.toUpperCase()}`,
            role: GlobalRole.STUDENT,
            status: UserStatus.ACTIVE,
          },
        }),
        ctx.prisma.user.create({
          data: {
            email: extraStudentEmail,
            passwordHash: pwdHash,
            fullName: 'Capacity Overflow Learner',
            institutionalCode: `STU-OV-${tag.toUpperCase()}`,
            role: GlobalRole.STUDENT,
            status: UserStatus.ACTIVE,
          },
        }),
      ]);

      const course = await ctx.prisma.course.findFirstOrThrow({ where: { code: 'CS301' } });
      const term = await ctx.prisma.academicTerm.findUniqueOrThrow({
        where: { code: '2026-FALL' },
      });

      // Section with capacity = 1
      const secRes = await request(ctx.app.getHttpServer())
        .post('/api/v1/admin/sections')
        .set('Authorization', `Bearer ${admin.accessToken}`)
        .send({
          courseId: course.id,
          termId: term.id,
          sectionCode: `CS301-CAP-${tag.toUpperCase()}`,
          capacity: 1,
        })
        .expect(201);
      const capSectionId = secRes.body.id as string;

      const freshSession = await loginStandardUser(ctx.app, freshStudentEmail);

      // 1. Before enrollment -> Student gets 403 (populates Redis ctx:enroll = 'NONE')
      await request(ctx.app.getHttpServer())
        .get(`/api/v1/sections/${capSectionId}/curriculum`)
        .set('Authorization', `Bearer ${freshSession.accessToken}`)
        .expect(403);

      // 2. Admin enrolls freshStu -> busts Redis -> Student IMMEDIATELY gets 200!
      const enrollRes = await request(ctx.app.getHttpServer())
        .post(`/api/v1/admin/sections/${capSectionId}/enrollments`)
        .set('Authorization', `Bearer ${admin.accessToken}`)
        .send({
          userId: freshStu.id,
          sectionRole: SectionRole.STUDENT,
        })
        .expect(201);

      const enrollmentId = enrollRes.body.enrollments[0].id as string;

      await request(ctx.app.getHttpServer())
        .get(`/api/v1/sections/${capSectionId}/curriculum`)
        .set('Authorization', `Bearer ${freshSession.accessToken}`)
        .expect(200);

      // 3. Enrolling extraStu beyond capacity=1 without overrideCapacity MUST return 409 SECTION_CAPACITY_EXCEEDED
      const capErr = await request(ctx.app.getHttpServer())
        .post(`/api/v1/admin/sections/${capSectionId}/enrollments`)
        .set('Authorization', `Bearer ${admin.accessToken}`)
        .send({
          userId: extraStu.id,
          sectionRole: SectionRole.STUDENT,
          overrideCapacity: false,
        })
        .expect(409);
      expect(capErr.body.errorCode).toBe('SECTION_CAPACITY_EXCEEDED');

      // 4. Admin removes freshStu enrollment -> busts Redis -> Student IMMEDIATELY gets 403!
      await request(ctx.app.getHttpServer())
        .delete(`/api/v1/admin/sections/${capSectionId}/enrollments/${enrollmentId}`)
        .set('Authorization', `Bearer ${admin.accessToken}`)
        .expect(200);

      await request(ctx.app.getHttpServer())
        .get(`/api/v1/sections/${capSectionId}/curriculum`)
        .set('Authorization', `Bearer ${freshSession.accessToken}`)
        .expect(403);
    });
  });

  describe('US-017 — Escalated Academic Ticket Override & Institution Analytics Overview', () => {
    it('escalates ticket as TEACHER, approves override as ADMIN updating Submission.effectiveDueDate, and returns Analytics KPIs', async () => {
      const section = await ctx.prisma.courseSection.findFirstOrThrow({
        where: { sectionCode: 'CS301-01' },
      });

      const now = Date.now();
      const assignment = await ctx.prisma.assignment.create({
        data: {
          sectionId: section.id,
          title: 'Escalation Override Assignment',
          instructionsMarkdown: 'Submit distributed consensus report.',
          submissionMode: SubmissionMode.FILE_UPLOAD,
          availableFrom: new Date(now - 3600_000),
          dueDate: new Date(now + 86400_000),
          hardCutOffDate: new Date(now + 172800_000),
          isPublished: true,
        },
      });

      const submission = await ctx.prisma.submission.create({
        data: {
          assignmentId: assignment.id,
          studentId: student1.user.id,
          status: SubmissionStatus.DRAFT,
        },
      });

      const requestedIso = new Date(now + 10 * 86400_000).toISOString();

      // 1. Student files DEADLINE_EXTENSION ticket
      const createTktRes = await request(ctx.app.getHttpServer())
        .post(`/api/v1/sections/${section.id}/tickets`)
        .set('Authorization', `Bearer ${student1.accessToken}`)
        .send({
          type: TicketType.DEADLINE_EXTENSION,
          assignmentId: assignment.id,
          reasonMarkdown: 'Hospitalized for 10 days; medical certificate attached.',
          requestedDueDate: requestedIso,
        })
        .expect(201);

      const ticketId = createTktRes.body.id as string;

      // 2. Teacher escalates ticket to ESCALATED_ADMIN
      await request(ctx.app.getHttpServer())
        .patch(`/api/v1/sections/${section.id}/tickets/${ticketId}/review`)
        .set('Authorization', `Bearer ${teacher.accessToken}`)
        .send({
          status: TicketStatus.ESCALATED_ADMIN,
          resolutionNote: 'Exceeds 7-day instructor ceiling; escalating to Admin.',
        })
        .expect(200);

      // 3. Admin approves escalated ticket override -> updates Submission.effectiveDueDate
      const overrideRes = await request(ctx.app.getHttpServer())
        .patch(`/api/v1/admin/tickets/${ticketId}/override`)
        .set('Authorization', `Bearer ${admin.accessToken}`)
        .send({
          decision: 'APPROVED',
          requestedDueDate: requestedIso,
          resolutionNote: 'Approved 10-day medical extension.',
        })
        .expect(200);

      expect(overrideRes.body.status).toBe(TicketStatus.APPROVED);

      const updatedSub = await ctx.prisma.submission.findUniqueOrThrow({
        where: { id: submission.id },
      });
      expect(updatedSub.effectiveDueDate?.toISOString()).toBe(requestedIso);

      // 4. Verify Institution Analytics Overview
      const analyticsRes = await request(ctx.app.getHttpServer())
        .get('/api/v1/admin/analytics/overview')
        .set('Authorization', `Bearer ${admin.accessToken}`)
        .expect(200);

      const kpis = analyticsRes.body as ApiSchemas['AdminAnalyticsOverviewResponseDto'];
      expect(kpis.totalActiveUsers).toBeGreaterThanOrEqual(4);
      expect(kpis.tickets.approvedCount).toBeGreaterThanOrEqual(1);
      expect(Array.isArray(kpis.departmentBreakdown)).toBe(true);
    });
  });
});
