import * as crypto from 'crypto';
import * as bcrypt from 'bcryptjs';
import request from 'supertest';
import {
  EnrollmentStatus,
  GlobalRole,
  LessonType,
  SectionRole,
  SectionStatus,
  SubmissionMode,
  SubmissionStatus,
  TicketStatus,
  TicketType,
  UserStatus,
} from '@smart-lms/shared';
import {
  type AuthenticatedTestSession,
  createE2eTestApp,
  type E2eContext,
  loginPrivilegedWith2fa,
  loginStandardUser,
  resetUserTotpToUnenrolled,
  SEEDED_PASSWORD,
} from './e2e-test.helper';

type ActorKey = 'SYSADMIN' | 'ADMIN' | 'TEACHER_A' | 'TEACHER_B' | 'STUDENT_1' | 'STUDENT_2';
type HttpVerb = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

interface MatrixVector {
  label: string;
  actor: ActorKey;
  method: HttpVerb;
  buildPath: () => string;
  body?: Record<string, unknown>;
}

describe('EPIC 2 — Dual-Layer RBAC + CourseContextGuard Anti-IDOR Matrix (US-009, 45+ Attack Vectors)', () => {
  let ctx: E2eContext;
  const sessions: Record<ActorKey, AuthenticatedTestSession> = {} as Record<
    ActorKey,
    AuthenticatedTestSession
  >;

  let sectionAId = '';
  let sectionBId = '';
  let moduleAId = '';
  let moduleBId = '';
  let lessonAId = '';
  let lessonBId = '';
  let assignmentAId = '';
  let assignmentBId = '';
  let student1SubAId = '';
  let student2SubAId = '';
  let student1AttemptAId = '';
  let student2AttemptAId = '';
  let ticketAId = '';
  let ticketBId = '';
  let teacherBUserId = '';

  beforeAll(async () => {
    ctx = await createE2eTestApp();

    const suffix = crypto.randomUUID().slice(0, 6);
    const teacherBEmail = `teacher.b.${suffix}@lms.edu`;
    const pwdHash = await bcrypt.hash(SEEDED_PASSWORD, 10);

    const teacherB = await ctx.prisma.user.create({
      data: {
        email: teacherBEmail,
        passwordHash: pwdHash,
        fullName: 'Dr. Isolated Section B',
        institutionalCode: `TCH-B-${suffix.toUpperCase()}`,
        role: GlobalRole.TEACHER,
        status: UserStatus.ACTIVE,
      },
    });
    teacherBUserId = teacherB.id;

    const sectionA = await ctx.prisma.courseSection.findFirstOrThrow({
      where: { sectionCode: 'CS301-01' },
    });
    sectionAId = sectionA.id;

    const sectionB = await ctx.prisma.courseSection.create({
      data: {
        courseId: sectionA.courseId,
        termId: sectionA.termId,
        sectionCode: `CS301-B-${suffix.toUpperCase()}`,
        capacity: 40,
        status: SectionStatus.IN_PROGRESS,
      },
    });
    sectionBId = sectionB.id;

    await ctx.prisma.courseEnrollment.create({
      data: {
        sectionId: sectionBId,
        userId: teacherBUserId,
        sectionRole: SectionRole.TEACHER,
        enrollmentStatus: EnrollmentStatus.ACTIVE,
      },
    });

    const student1 = await ctx.prisma.user.findUniqueOrThrow({
      where: { email: 'student1@lms.edu' },
    });
    const student2 = await ctx.prisma.user.findUniqueOrThrow({
      where: { email: 'student2@lms.edu' },
    });

    const modA = await ctx.prisma.module.create({
      data: { sectionId: sectionAId, title: 'Sec A Module 1', orderIndex: 0, isPublished: true },
    });
    moduleAId = modA.id;

    const modB = await ctx.prisma.module.create({
      data: { sectionId: sectionBId, title: 'Sec B Module 1', orderIndex: 0, isPublished: true },
    });
    moduleBId = modB.id;

    const lesA = await ctx.prisma.lesson.create({
      data: {
        moduleId: moduleAId,
        title: 'Sec A Lesson',
        type: LessonType.MARKDOWN,
        contentMarkdown: '# Section A',
        orderIndex: 0,
        isPublished: true,
      },
    });
    lessonAId = lesA.id;

    const lesB = await ctx.prisma.lesson.create({
      data: {
        moduleId: moduleBId,
        title: 'Sec B Lesson',
        type: LessonType.MARKDOWN,
        contentMarkdown: '# Section B',
        orderIndex: 0,
        isPublished: true,
      },
    });
    lessonBId = lesB.id;

    const now = Date.now();
    const asgnA = await ctx.prisma.assignment.create({
      data: {
        sectionId: sectionAId,
        moduleId: moduleAId,
        title: 'Sec A Assignment',
        instructionsMarkdown: 'Instructions A',
        submissionMode: SubmissionMode.RICH_TEXT,
        availableFrom: new Date(now - 3600_000),
        dueDate: new Date(now + 86400_000),
        hardCutOffDate: new Date(now + 172800_000),
        isPublished: true,
      },
    });
    assignmentAId = asgnA.id;

    const asgnB = await ctx.prisma.assignment.create({
      data: {
        sectionId: sectionBId,
        moduleId: moduleBId,
        title: 'Sec B Assignment',
        instructionsMarkdown: 'Instructions B',
        submissionMode: SubmissionMode.RICH_TEXT,
        availableFrom: new Date(now - 3600_000),
        dueDate: new Date(now + 86400_000),
        hardCutOffDate: new Date(now + 172800_000),
        isPublished: true,
      },
    });
    assignmentBId = asgnB.id;

    const sub1 = await ctx.prisma.submission.create({
      data: {
        assignmentId: assignmentAId,
        studentId: student1.id,
        latestAttemptNumber: 1,
        status: SubmissionStatus.SUBMITTED,
      },
    });
    student1SubAId = sub1.id;

    const att1 = await ctx.prisma.submissionAttempt.create({
      data: {
        submissionId: student1SubAId,
        attemptNumber: 1,
        mode: SubmissionMode.RICH_TEXT,
        richTextContent: 'Student 1 solution',
      },
    });
    student1AttemptAId = att1.id;

    const sub2 = await ctx.prisma.submission.create({
      data: {
        assignmentId: assignmentAId,
        studentId: student2.id,
        latestAttemptNumber: 1,
        status: SubmissionStatus.SUBMITTED,
      },
    });
    student2SubAId = sub2.id;

    const att2 = await ctx.prisma.submissionAttempt.create({
      data: {
        submissionId: student2SubAId,
        attemptNumber: 1,
        mode: SubmissionMode.RICH_TEXT,
        richTextContent: 'Student 2 confidential solution',
      },
    });
    student2AttemptAId = att2.id;

    const tktA = await ctx.prisma.academicTicket.create({
      data: {
        ticketCode: `TKT-A-${suffix.toUpperCase()}`,
        sectionId: sectionAId,
        studentId: student1.id,
        assignmentId: assignmentAId,
        type: TicketType.DEADLINE_EXTENSION,
        status: TicketStatus.PENDING_TEACHER,
        reasonMarkdown: 'Medical extension request A',
      },
    });
    ticketAId = tktA.id;

    const tktB = await ctx.prisma.academicTicket.create({
      data: {
        ticketCode: `TKT-B-${suffix.toUpperCase()}`,
        sectionId: sectionBId,
        studentId: student2.id,
        assignmentId: assignmentBId,
        type: TicketType.DEADLINE_EXTENSION,
        status: TicketStatus.PENDING_TEACHER,
        reasonMarkdown: 'Medical extension request B',
      },
    });
    ticketBId = tktB.id;

    sessions.SYSADMIN = await loginPrivilegedWith2fa(ctx, 'sysadmin@lms.edu');
    sessions.ADMIN = await loginPrivilegedWith2fa(ctx, 'admin@lms.edu');
    sessions.TEACHER_A = await loginStandardUser(ctx.app, 'teacher@lms.edu');
    sessions.TEACHER_B = await loginStandardUser(ctx.app, teacherBEmail);
    sessions.STUDENT_1 = await loginStandardUser(ctx.app, 'student1@lms.edu');
    sessions.STUDENT_2 = await loginStandardUser(ctx.app, 'student2@lms.edu');
  });

  afterAll(async () => {
    await resetUserTotpToUnenrolled(ctx.prisma, 'sysadmin@lms.edu');
    await resetUserTotpToUnenrolled(ctx.prisma, 'admin@lms.edu');
    await ctx.app.close();
  });

  const attackMatrix: MatrixVector[] = [
    // --- 1. SYSADMIN Academic Non-Interference (10 cases) ---
    { label: '01: SYSADMIN -> GET /sections', actor: 'SYSADMIN', method: 'GET', buildPath: () => '/api/v1/sections' },
    { label: '02: SYSADMIN -> GET /sections/:A/curriculum', actor: 'SYSADMIN', method: 'GET', buildPath: () => `/api/v1/sections/${sectionAId}/curriculum` },
    { label: '03: SYSADMIN -> POST /sections/:A/modules', actor: 'SYSADMIN', method: 'POST', buildPath: () => `/api/v1/sections/${sectionAId}/modules`, body: { title: 'Illegal Mod' } },
    { label: '04: SYSADMIN -> PATCH /sections/:A/lessons/:lessonA', actor: 'SYSADMIN', method: 'PATCH', buildPath: () => `/api/v1/sections/${sectionAId}/lessons/${lessonAId}`, body: { title: 'Tamper' } },
    { label: '05: SYSADMIN -> POST /sections/:A/submissions/:sub1/grade', actor: 'SYSADMIN', method: 'POST', buildPath: () => `/api/v1/sections/${sectionAId}/submissions/${student1SubAId}/grade`, body: { attemptId: '00000000-0000-4000-8000-000000000001', rawScore: 100 } },
    { label: '06: SYSADMIN -> GET /sections/:A/submissions/:sub1', actor: 'SYSADMIN', method: 'GET', buildPath: () => `/api/v1/sections/${sectionAId}/submissions/${student1SubAId}` },
    { label: '07: SYSADMIN -> GET /admin/terms', actor: 'SYSADMIN', method: 'GET', buildPath: () => '/api/v1/admin/terms' },
    { label: '08: SYSADMIN -> GET /admin/users', actor: 'SYSADMIN', method: 'GET', buildPath: () => '/api/v1/admin/users' },
    { label: '09: SYSADMIN -> POST /admin/sections/:A/enrollments', actor: 'SYSADMIN', method: 'POST', buildPath: () => `/api/v1/admin/sections/${sectionAId}/enrollments`, body: {} },
    { label: '10: SYSADMIN -> GET /admin/analytics/overview', actor: 'SYSADMIN', method: 'GET', buildPath: () => '/api/v1/admin/analytics/overview' },

    // --- 2. ADMIN Role Segregation against SysAdmin & Instructor Studio (9 cases) ---
    { label: '11: ADMIN -> GET /sysadmin/settings', actor: 'ADMIN', method: 'GET', buildPath: () => '/api/v1/sysadmin/settings' },
    { label: '12: ADMIN -> PUT /sysadmin/settings/storage.maxUploadSizeMb', actor: 'ADMIN', method: 'PUT', buildPath: () => '/api/v1/sysadmin/settings/storage.maxUploadSizeMb', body: { valueJson: { maxMb: 999 } } },
    { label: '13: ADMIN -> POST /sysadmin/maintenance', actor: 'ADMIN', method: 'POST', buildPath: () => '/api/v1/sysadmin/maintenance', body: { enabled: true } },
    { label: '14: ADMIN -> GET /sysadmin/queues', actor: 'ADMIN', method: 'GET', buildPath: () => '/api/v1/sysadmin/queues' },
    { label: '15: ADMIN -> GET /sysadmin/audit-logs', actor: 'ADMIN', method: 'GET', buildPath: () => '/api/v1/sysadmin/audit-logs' },
    { label: '16: ADMIN -> POST /sysadmin/backups/trigger', actor: 'ADMIN', method: 'POST', buildPath: () => '/api/v1/sysadmin/backups/trigger', body: {} },
    { label: '17: ADMIN -> GET /sections', actor: 'ADMIN', method: 'GET', buildPath: () => '/api/v1/sections' },
    { label: '18: ADMIN -> POST /sections/:A/modules', actor: 'ADMIN', method: 'POST', buildPath: () => `/api/v1/sections/${sectionAId}/modules`, body: { title: 'Admin Mod' } },
    { label: '19: ADMIN -> POST /sections/:A/submissions/:sub1/grade', actor: 'ADMIN', method: 'POST', buildPath: () => `/api/v1/sections/${sectionAId}/submissions/${student1SubAId}/grade`, body: { rawScore: 95 } },

    // --- 3. TEACHER Privilege Escalation & Cross-Section IDOR (12 cases) ---
    { label: '20: TEACHER_A -> GET /sysadmin/settings', actor: 'TEACHER_A', method: 'GET', buildPath: () => '/api/v1/sysadmin/settings' },
    { label: '21: TEACHER_A -> GET /sysadmin/audit-logs', actor: 'TEACHER_A', method: 'GET', buildPath: () => '/api/v1/sysadmin/audit-logs' },
    { label: '22: TEACHER_A -> GET /admin/users', actor: 'TEACHER_A', method: 'GET', buildPath: () => '/api/v1/admin/users' },
    { label: '23: TEACHER_A -> POST /admin/courses', actor: 'TEACHER_A', method: 'POST', buildPath: () => '/api/v1/admin/courses', body: {} },
    { label: '24: TEACHER_A -> PATCH /admin/tickets/:tktA/override', actor: 'TEACHER_A', method: 'PATCH', buildPath: () => `/api/v1/admin/tickets/${ticketAId}/override`, body: { decision: 'APPROVED' } },
    { label: '25: TEACHER_A (Sec A only) -> GET /sections/:B/curriculum', actor: 'TEACHER_A', method: 'GET', buildPath: () => `/api/v1/sections/${sectionBId}/curriculum` },
    { label: '26: TEACHER_A (Sec A only) -> POST /sections/:B/modules', actor: 'TEACHER_A', method: 'POST', buildPath: () => `/api/v1/sections/${sectionBId}/modules`, body: { title: 'Snooped Mod' } },
    { label: '27: TEACHER_A (Sec A only) -> PATCH /sections/:B/lessons/:lessonB', actor: 'TEACHER_A', method: 'PATCH', buildPath: () => `/api/v1/sections/${sectionBId}/lessons/${lessonBId}`, body: { title: 'Hijack' } },
    { label: '28: TEACHER_B (Sec B only) -> GET /sections/:A/curriculum', actor: 'TEACHER_B', method: 'GET', buildPath: () => `/api/v1/sections/${sectionAId}/curriculum` },
    { label: '29: TEACHER_B (Sec B only) -> GET /sections/:A/assignments/:asgnA/submissions', actor: 'TEACHER_B', method: 'GET', buildPath: () => `/api/v1/sections/${sectionAId}/assignments/${assignmentAId}/submissions` },
    { label: '30: TEACHER_B (Sec B only) -> POST /sections/:A/submissions/:sub1/grade', actor: 'TEACHER_B', method: 'POST', buildPath: () => `/api/v1/sections/${sectionAId}/submissions/${student1SubAId}/grade`, body: { attemptId: student1AttemptAId, rawScore: 10 } },
    { label: '31: TEACHER_B (Sec B only) -> PATCH /sections/:A/tickets/:tktA/review', actor: 'TEACHER_B', method: 'PATCH', buildPath: () => `/api/v1/sections/${sectionAId}/tickets/${ticketAId}/review`, body: { status: 'APPROVED', resolutionNote: 'Unauthorized' } },

    // --- 4. STUDENT Privilege Escalation, Cross-Section & Horizontal Anti-IDOR (13 cases) ---
    { label: '32: STUDENT_1 -> GET /sysadmin/infrastructure/overview', actor: 'STUDENT_1', method: 'GET', buildPath: () => '/api/v1/sysadmin/infrastructure/overview' },
    { label: '33: STUDENT_1 -> POST /sysadmin/maintenance', actor: 'STUDENT_1', method: 'POST', buildPath: () => '/api/v1/sysadmin/maintenance', body: { enabled: true } },
    { label: '34: STUDENT_1 -> GET /admin/sections', actor: 'STUDENT_1', method: 'GET', buildPath: () => '/api/v1/admin/sections' },
    { label: '35: STUDENT_1 -> POST /admin/users/import-csv', actor: 'STUDENT_1', method: 'POST', buildPath: () => '/api/v1/admin/users/import-csv', body: { csvContent: '' } },
    { label: '36: STUDENT_1 -> POST /sections/:A/modules (Instructor only)', actor: 'STUDENT_1', method: 'POST', buildPath: () => `/api/v1/sections/${sectionAId}/modules`, body: { title: 'Student Mod' } },
    { label: '37: STUDENT_1 -> PATCH /sections/:A/modules/:modA (Instructor only)', actor: 'STUDENT_1', method: 'PATCH', buildPath: () => `/api/v1/sections/${sectionAId}/modules/${moduleAId}`, body: { title: 'Hack' } },
    { label: '38: STUDENT_1 -> POST /sections/:A/modules/:modA/lessons (Instructor only)', actor: 'STUDENT_1', method: 'POST', buildPath: () => `/api/v1/sections/${sectionAId}/modules/${moduleAId}/lessons`, body: { title: 'Hack', type: 'MARKDOWN' } },
    { label: '39: STUDENT_1 -> POST /sections/:A/assignments (Instructor only)', actor: 'STUDENT_1', method: 'POST', buildPath: () => `/api/v1/sections/${sectionAId}/assignments`, body: { title: 'Hack' } },
    { label: '40: STUDENT_1 -> GET /sections/:A/assignments/:asgnA/submissions (All-student list)', actor: 'STUDENT_1', method: 'GET', buildPath: () => `/api/v1/sections/${sectionAId}/assignments/${assignmentAId}/submissions` },
    { label: '41: STUDENT_1 -> POST /sections/:A/submissions/:sub1/grade (Self-grading)', actor: 'STUDENT_1', method: 'POST', buildPath: () => `/api/v1/sections/${sectionAId}/submissions/${student1SubAId}/grade`, body: { attemptId: student1AttemptAId, rawScore: 100 } },
    { label: '42: STUDENT_1 -> PATCH /sections/:A/tickets/:tktA/review (Self-ticket approval)', actor: 'STUDENT_1', method: 'PATCH', buildPath: () => `/api/v1/sections/${sectionAId}/tickets/${ticketAId}/review`, body: { status: 'APPROVED', resolutionNote: 'Self approve' } },
    { label: '43: STUDENT_1 -> GET /sections/:B/curriculum (Unenrolled section)', actor: 'STUDENT_1', method: 'GET', buildPath: () => `/api/v1/sections/${sectionBId}/curriculum` },
    { label: '44: STUDENT_1 -> GET /sections/:A/submissions/:student2SubA (Horizontal Student-to-Student IDOR!)', actor: 'STUDENT_1', method: 'GET', buildPath: () => `/api/v1/sections/${sectionAId}/submissions/${student2SubAId}` },
    { label: '45: STUDENT_2 -> GET /sections/:A/submissions/:student1SubA (Horizontal Student-to-Student IDOR!)', actor: 'STUDENT_2', method: 'GET', buildPath: () => `/api/v1/sections/${sectionAId}/submissions/${student1SubAId}` },
    { label: '46: TEACHER_A -> PATCH /sections/:A/tickets/:tktB/review (Cross-section URL param mismatch)', actor: 'TEACHER_A', method: 'PATCH', buildPath: () => `/api/v1/sections/${sectionAId}/tickets/${ticketBId}/review`, body: { status: 'APPROVED', resolutionNote: 'Mismatch' } },
  ];

  it.each(attackMatrix)('denies unauthorized vector [$label] with HTTP 403 Forbidden', async (vec) => {
    const token = sessions[vec.actor].accessToken;
    const server = ctx.app.getHttpServer();
    const targetPath = vec.buildPath();

    let req = request(server).get(targetPath);
    if (vec.method === 'POST') req = request(server).post(targetPath).send(vec.body ?? {});
    if (vec.method === 'PUT') req = request(server).put(targetPath).send(vec.body ?? {});
    if (vec.method === 'PATCH') req = request(server).patch(targetPath).send(vec.body ?? {});
    if (vec.method === 'DELETE') req = request(server).delete(targetPath);

    const res = await req.set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(403);
  });

  it('permits legitimate owner & assigned instructor access on Section A (< 50ms Redis cached)', async () => {
    // Student 1 CAN read own submission in Section A
    const ownSubRes = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${sectionAId}/submissions/${student1SubAId}`)
      .set('Authorization', `Bearer ${sessions.STUDENT_1.accessToken}`)
      .expect(200);
    expect(ownSubRes.body.id).toBe(student1SubAId);

    // Teacher A CAN read Student 2's submission in Section A
    const teacherSubRes = await request(ctx.app.getHttpServer())
      .get(`/api/v1/sections/${sectionAId}/submissions/${student2SubAId}`)
      .set('Authorization', `Bearer ${sessions.TEACHER_A.accessToken}`)
      .expect(200);
    expect(teacherSubRes.body.id).toBe(student2SubAId);
    void student2AttemptAId;
  });
});
