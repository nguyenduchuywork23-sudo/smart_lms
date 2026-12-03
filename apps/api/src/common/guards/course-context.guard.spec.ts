import { ExecutionContext, ForbiddenException } from '@nestjs/common';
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
});
