import {
  BadRequestException,
  ExecutionContext,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { EnrollmentStatus } from '@prisma/client';
import { GlobalRole, SectionRole } from '@smart-lms/shared';
import { PrismaService } from '../../prisma';
import { COURSE_CONTEXT_KEY, CourseContextOptions } from '../decorators/course-context.decorator';
import { AuditService } from '../services/audit.service';
import { RedisService } from '../services/redis.service';
import { CourseContextGuard } from './course-context.guard';

const SECTION_101 = '11111111-1111-4111-8111-111111111101';
const SECTION_102 = '11111111-1111-4111-8111-111111111102';
const LESSON_1 = '22222222-2222-4222-8222-222222222201';
const SUBMISSION_B = '33333333-3333-4333-8333-333333333302';
const ATTEMPT_B = '44444444-4444-4444-8444-444444444402';
const TEACHER_A = '55555555-5555-4555-8555-555555555501';
const STUDENT_A = '66666666-6666-4666-8666-666666666601';
const STUDENT_B = '66666666-6666-4666-8666-666666666602';

describe('CourseContextGuard (Layer 2 Anti-IDOR)', () => {
  function setupGuard(
    options: CourseContextOptions,
    deps: {
      redisGet?: jest.Mock;
      prisma?: Partial<PrismaService>;
    },
  ): { guard: CourseContextGuard; redisSet: jest.Mock } {
    const reflector = new Reflector();
    jest.spyOn(reflector, 'getAllAndOverride').mockImplementation((key: unknown) => {
      if (key === COURSE_CONTEXT_KEY) return options;
      return false;
    });

    const redisSet = jest.fn().mockResolvedValue(undefined);
    const mockRedis = {
      get: deps.redisGet ?? jest.fn().mockResolvedValue(null),
      set: redisSet,
    } as unknown as RedisService;

    const mockAudit = {
      record: jest.fn().mockResolvedValue({ id: 'a1' }),
    } as unknown as AuditService;

    const guard = new CourseContextGuard(
      reflector,
      (deps.prisma ?? {}) as PrismaService,
      mockRedis,
      mockAudit,
    );

    return { guard, redisSet };
  }

  function makeCtx(params: Record<string, string>, user: { sub: string; role: GlobalRole }): {
    ctx: ExecutionContext;
    req: Record<string, unknown>;
  } {
    const req: Record<string, unknown> = {
      params,
      body: {},
      query: {},
      headers: {},
      user: {
        ...user,
        id: user.sub,
        email: 'test@lms.edu',
        tfaEnabled: false,
        tfaVerified: false,
        sessionId: 's1',
        jti: 'j1',
      },
    };

    const ctx = {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => req,
      }),
    } as unknown as ExecutionContext;

    return { ctx, req };
  }

  it('resolves lessonId -> sectionId on cache miss, caches mapping & enrollment, and grants enrolled STUDENT', async () => {
    const { guard, redisSet } = setupGuard(
      {
        idSource: 'lessonId',
        sectionRoles: [SectionRole.TEACHER, SectionRole.STUDENT],
      },
      {
        prisma: {
          lesson: {
            findUnique: jest.fn().mockResolvedValue({
              module: { sectionId: SECTION_101 },
            }),
          } as never,
          courseEnrollment: {
            findUnique: jest.fn().mockResolvedValue({
              sectionRole: SectionRole.STUDENT,
              enrollmentStatus: EnrollmentStatus.ACTIVE,
            }),
          } as never,
        },
      },
    );

    const { ctx, req } = makeCtx(
      { sectionId: SECTION_101, lessonId: LESSON_1 },
      { sub: STUDENT_A, role: GlobalRole.STUDENT },
    );

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req.courseContext).toEqual({
      sectionId: SECTION_101,
      sectionRole: SectionRole.STUDENT,
    });
    expect(redisSet).toHaveBeenCalledWith(`ctx:map:lessonId:${LESSON_1}`, SECTION_101, 600);
    expect(redisSet).toHaveBeenCalledWith(
      `ctx:enroll:${SECTION_101}:${STUDENT_A}`,
      SectionRole.STUDENT,
      300,
    );
  });

  it('denies Teacher A via Redis cache hit when probing unassigned Section 102', async () => {
    const redisGet = jest.fn().mockResolvedValue('NONE');
    const { guard } = setupGuard(
      {
        idSource: 'sectionId',
        sectionRoles: [SectionRole.TEACHER],
      },
      { redisGet },
    );

    const { ctx } = makeCtx(
      { sectionId: SECTION_102 },
      { sub: TEACHER_A, role: GlobalRole.TEACHER },
    );

    await expect(guard.canActivate(ctx)).rejects.toThrow(ForbiddenException);
  });

  it('blocks horizontal Student-to-Student IDOR on submissionId and attemptId in the same section', async () => {
    const redisGet = jest.fn().mockImplementation(async (key: string) => {
      if (key === `ctx:enroll:${SECTION_101}:${STUDENT_A}`) {
        return SectionRole.STUDENT;
      }
      return null;
    });

    const { guard } = setupGuard(
      {
        idSource: 'submissionId',
        sectionRoles: [SectionRole.TEACHER, SectionRole.STUDENT],
        checkOwnership: true,
      },
      {
        redisGet,
        prisma: {
          submission: {
            findUnique: jest.fn().mockResolvedValue({
              studentId: STUDENT_B,
              assignment: { sectionId: SECTION_101 },
            }),
          } as never,
        },
      },
    );

    const { ctx } = makeCtx(
      { sectionId: SECTION_101, submissionId: SUBMISSION_B },
      { sub: STUDENT_A, role: GlobalRole.STUDENT },
    );

    await expect(guard.canActivate(ctx)).rejects.toThrow(ForbiddenException);

    // Also verify attemptId -> sectionId resolution & ownership check
    const { guard: attemptGuard } = setupGuard(
      {
        idSource: 'attemptId',
        sectionRoles: [SectionRole.TEACHER, SectionRole.STUDENT],
      },
      {
        redisGet,
        prisma: {
          submissionAttempt: {
            findUnique: jest.fn().mockResolvedValue({
              submission: {
                studentId: STUDENT_B,
                assignment: { sectionId: SECTION_101 },
              },
            }),
          } as never,
        },
      },
    );

    const attemptCall = makeCtx(
      { sectionId: SECTION_101, attemptId: ATTEMPT_B },
      { sub: STUDENT_A, role: GlobalRole.STUDENT },
    );

    await expect(attemptGuard.canActivate(attemptCall.ctx)).rejects.toThrow(ForbiddenException);
  });

  it('resolves ruleId (UnlockRule), moduleId, and assignmentId -> sectionId and blocks cross-section URL mismatch', async () => {
    const RULE_1 = '77777777-7777-4777-8777-777777777701';
    const MODULE_1 = '77777777-7777-4777-8777-777777777702';
    const ASSIGNMENT_1 = '77777777-7777-4777-8777-777777777703';

    const redisGet = jest.fn().mockImplementation(async (key: string) => {
      if (key === `ctx:enroll:${SECTION_101}:${TEACHER_A}`) {
        return SectionRole.TEACHER;
      }
      return null;
    });

    const { guard: ruleGuard, redisSet } = setupGuard(
      {
        idSource: 'ruleId',
        sectionRoles: [SectionRole.TEACHER],
      },
      {
        redisGet,
        prisma: {
          unlockRule: {
            findUnique: jest.fn().mockResolvedValue({ sectionId: SECTION_101 }),
          } as never,
        },
      },
    );

    const validRuleCall = makeCtx(
      { sectionId: SECTION_101, ruleId: RULE_1 },
      { sub: TEACHER_A, role: GlobalRole.TEACHER },
    );
    await expect(ruleGuard.canActivate(validRuleCall.ctx)).resolves.toBe(true);
    expect(redisSet).toHaveBeenCalledWith(`ctx:map:ruleId:${RULE_1}`, SECTION_101, 600);

    // Cross-section mismatch (:sectionId = SECTION_102 while rule belongs to SECTION_101) -> 403
    const mismatchCall = makeCtx(
      { sectionId: SECTION_102, ruleId: RULE_1 },
      { sub: TEACHER_A, role: GlobalRole.TEACHER },
    );
    await expect(ruleGuard.canActivate(mismatchCall.ctx)).rejects.toThrow(ForbiddenException);

    // Verify moduleId & assignmentId resolution
    const { guard: modGuard } = setupGuard(
      { idSource: 'moduleId', sectionRoles: [SectionRole.TEACHER] },
      {
        redisGet,
        prisma: {
          module: { findUnique: jest.fn().mockResolvedValue({ sectionId: SECTION_101 }) } as never,
        },
      },
    );
    await expect(
      modGuard.canActivate(
        makeCtx(
          { sectionId: SECTION_101, moduleId: MODULE_1 },
          { sub: TEACHER_A, role: GlobalRole.TEACHER },
        ).ctx,
      ),
    ).resolves.toBe(true);

    const { guard: asgnGuard } = setupGuard(
      { idSource: 'assignmentId', sectionRoles: [SectionRole.TEACHER, SectionRole.STUDENT] },
      {
        redisGet,
        prisma: {
          assignment: {
            findUnique: jest.fn().mockResolvedValue({ sectionId: SECTION_101 }),
          } as never,
        },
      },
    );
    await expect(
      asgnGuard.canActivate(
        makeCtx(
          { sectionId: SECTION_101, assignmentId: ASSIGNMENT_1 },
          { sub: TEACHER_A, role: GlobalRole.TEACHER },
        ).ctx,
      ),
    ).resolves.toBe(true);
  });

  it('covers SYSADMIN block, missing user, invalid UUID, body/query extraction, cached map, allowAdminRead, role mismatch, and not found', async () => {
    const TICKET_1 = '88888888-8888-4888-8888-888888888801';
    const THREAD_1 = '88888888-8888-4888-8888-888888888802';
    const ANN_1 = '88888888-8888-4888-8888-888888888803';
    const PR_1 = '88888888-8888-4888-8888-888888888804';
    const ADMIN_1 = '99999999-9999-4999-8999-999999999901';
    const SYS_1 = '99999999-9999-4999-8999-999999999902';

    const { guard: noUserGuard } = setupGuard(
      { idSource: 'sectionId' },
      {},
    );
    const noUserCtx = {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({ getRequest: () => ({ params: {}, body: {}, query: {} }) }),
    } as unknown as ExecutionContext;
    await expect(noUserGuard.canActivate(noUserCtx)).rejects.toThrow(UnauthorizedException);

    // SYSADMIN blocked
    await expect(
      noUserGuard.canActivate(
        makeCtx({ sectionId: SECTION_101 }, { sub: SYS_1, role: GlobalRole.SYSADMIN }).ctx,
      ),
    ).rejects.toThrow(ForbiddenException);

    // Invalid UUID -> 400
    await expect(
      noUserGuard.canActivate(
        makeCtx({ sectionId: 'not-a-uuid' }, { sub: TEACHER_A, role: GlobalRole.TEACHER }).ctx,
      ),
    ).rejects.toThrow(BadRequestException);

    // allowAdminRead bypasses enrollment check
    const { guard: adminGuard } = setupGuard(
      { idSource: 'sectionId', allowAdminRead: true },
      {},
    );
    const adminCall = makeCtx(
      { sectionId: SECTION_101 },
      { sub: ADMIN_1, role: GlobalRole.ADMIN },
    );
    await expect(adminGuard.canActivate(adminCall.ctx)).resolves.toBe(true);
    expect(adminCall.req.courseContext).toEqual({
      sectionId: SECTION_101,
      sectionRole: SectionRole.TEACHER,
    });

    // Insufficient section role (STUDENT trying TEACHER-only endpoint)
    const { guard: roleGuard } = setupGuard(
      { idSource: 'sectionId', sectionRoles: [SectionRole.TEACHER] },
      {
        redisGet: jest.fn().mockResolvedValue(SectionRole.STUDENT),
      },
    );
    await expect(
      roleGuard.canActivate(
        makeCtx({ sectionId: SECTION_101 }, { sub: STUDENT_A, role: GlobalRole.STUDENT }).ctx,
      ),
    ).rejects.toThrow(ForbiddenException);

    // Entity not found -> 404
    const { guard: notFoundGuard } = setupGuard(
      { idSource: 'ticketId' },
      {
        prisma: {
          academicTicket: { findUnique: jest.fn().mockResolvedValue(null) } as never,
        },
      },
    );
    await expect(
      notFoundGuard.canActivate(
        makeCtx({ ticketId: TICKET_1 }, { sub: TEACHER_A, role: GlobalRole.TEACHER }).ctx,
      ),
    ).rejects.toThrow(NotFoundException);

    // Resolve ticketId, threadId, annotationId, peerReviewId + Redis map cache hit + body/query extraction
    const { guard: ticketGuard } = setupGuard(
      { idSource: 'ticketId', sectionRoles: [SectionRole.TEACHER, SectionRole.STUDENT] },
      {
        redisGet: jest.fn().mockImplementation(async (k: string) =>
          k.startsWith('ctx:enroll:') ? SectionRole.STUDENT : null,
        ),
        prisma: {
          academicTicket: {
            findUnique: jest.fn().mockResolvedValue({
              sectionId: SECTION_101,
              studentId: STUDENT_A,
            }),
          } as never,
        },
      },
    );
    await expect(
      ticketGuard.canActivate(
        makeCtx({ ticketId: TICKET_1 }, { sub: STUDENT_A, role: GlobalRole.STUDENT }).ctx,
      ),
    ).resolves.toBe(true);

    const { guard: threadGuard } = setupGuard(
      { idSource: 'threadId', sectionRoles: [SectionRole.TEACHER] },
      {
        redisGet: jest.fn().mockImplementation(async (k: string) =>
          k.startsWith('ctx:enroll:') ? SectionRole.TEACHER : null,
        ),
        prisma: {
          contextualThread: {
            findUnique: jest.fn().mockResolvedValue({
              sectionId: SECTION_101,
              authorId: TEACHER_A,
            }),
          } as never,
        },
      },
    );
    await expect(
      threadGuard.canActivate(
        makeCtx({ threadId: THREAD_1 }, { sub: TEACHER_A, role: GlobalRole.TEACHER }).ctx,
      ),
    ).resolves.toBe(true);

    const { guard: annGuard } = setupGuard(
      { idSource: 'annotationId', sectionRoles: [SectionRole.TEACHER] },
      {
        redisGet: jest.fn().mockImplementation(async (k: string) =>
          k.startsWith('ctx:enroll:') ? SectionRole.TEACHER : null,
        ),
        prisma: {
          inlineAnnotation: {
            findUnique: jest.fn().mockResolvedValue({
              attempt: {
                submission: {
                  studentId: STUDENT_A,
                  assignment: { sectionId: SECTION_101 },
                },
              },
            }),
          } as never,
        },
      },
    );
    await expect(
      annGuard.canActivate(
        makeCtx({ annotationId: ANN_1 }, { sub: TEACHER_A, role: GlobalRole.TEACHER }).ctx,
      ),
    ).resolves.toBe(true);

    const { guard: prGuard } = setupGuard(
      { idSource: 'peerReviewId', sectionRoles: [SectionRole.STUDENT] },
      {
        redisGet: jest.fn().mockImplementation(async (k: string) =>
          k.startsWith('ctx:enroll:') ? SectionRole.STUDENT : null,
        ),
        prisma: {
          peerReviewAssignment: {
            findUnique: jest.fn().mockResolvedValue({
              reviewerStudentId: STUDENT_A,
              assignment: { sectionId: SECTION_101 },
            }),
          } as never,
        },
      },
    );
    await expect(
      prGuard.canActivate(
        makeCtx({ peerReviewId: PR_1 }, { sub: STUDENT_A, role: GlobalRole.STUDENT }).ctx,
      ),
    ).resolves.toBe(true);

    // Body/query extraction & cache hit on non-owner lookup
    const { guard: cacheMapGuard } = setupGuard(
      { idSource: 'lessonId', sectionRoles: [SectionRole.TEACHER] },
      {
        redisGet: jest.fn().mockImplementation(async (k: string) => {
          if (k === `ctx:map:lessonId:${LESSON_1}`) return SECTION_101;
          if (k === `ctx:enroll:${SECTION_101}:${TEACHER_A}`) return SectionRole.TEACHER;
          return null;
        }),
      },
    );
    const bodyCtx = {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({
          params: {},
          body: { lessonId: LESSON_1 },
          query: {},
          headers: {},
          user: { sub: TEACHER_A, role: GlobalRole.TEACHER },
        }),
      }),
    } as unknown as ExecutionContext;
    await expect(cacheMapGuard.canActivate(bodyCtx)).resolves.toBe(true);

    // Inactive enrollment -> cache NONE & deny 403
    const { guard: inactiveGuard, redisSet } = setupGuard(
      { idSource: 'sectionId' },
      {
        prisma: {
          courseEnrollment: {
            findUnique: jest.fn().mockResolvedValue({
              sectionRole: SectionRole.STUDENT,
              enrollmentStatus: EnrollmentStatus.DROPPED,
            }),
          } as never,
        },
      },
    );
    await expect(
      inactiveGuard.canActivate(
        makeCtx({ sectionId: SECTION_101 }, { sub: STUDENT_A, role: GlobalRole.STUDENT }).ctx,
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(redisSet).toHaveBeenCalledWith(
      `ctx:enroll:${SECTION_101}:${STUDENT_A}`,
      'NONE',
      300,
    );
  });
});
