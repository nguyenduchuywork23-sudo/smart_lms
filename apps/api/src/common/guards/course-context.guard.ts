import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { EnrollmentStatus } from '@prisma/client';
import { GlobalRole, SectionRole } from '@smart-lms/shared';
import { PrismaService } from '../../prisma';
import {
  COURSE_CONTEXT_KEY,
  CourseContextIdSource,
  CourseContextOptions,
} from '../decorators/course-context.decorator';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { AuthenticatedRequest } from '../interfaces/authenticated-request.interface';
import { AuditService } from '../services/audit.service';
import { RedisService } from '../services/redis.service';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface EntityResolutionResult {
  sectionId: string;
  ownerStudentId?: string | null;
}

@Injectable()
export class CourseContextGuard implements CanActivate {
  private readonly logger = new Logger(CourseContextGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
    private readonly auditService: AuditService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const options = this.reflector.getAllAndOverride<CourseContextOptions | undefined>(
      COURSE_CONTEXT_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!options) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.user;
    if (!user) {
      throw new UnauthorizedException({
        errorCode: 'UNAUTHORIZED',
        message: 'Authentication required for course context verification',
      });
    }

    if (user.role === GlobalRole.SYSADMIN) {
      throw new ForbiddenException({
        errorCode: 'SYSADMIN_ACADEMIC_NON_INTERFERENCE',
        message: 'SYSADMIN cannot access course-scoped academic contexts',
      });
    }

    const paramKey = options.paramName ?? options.idSource;
    const rawId = this.extractEntityId(request, paramKey);
    if (!rawId || !UUID_REGEX.test(rawId)) {
      throw new BadRequestException({
        errorCode: 'INVALID_CONTEXT_IDENTIFIER',
        message: `Valid UUID parameter '${paramKey}' is required`,
      });
    }

    const needsOwnershipCheck =
      user.role === GlobalRole.STUDENT &&
      (options.checkOwnership === true ||
        (options.checkOwnership !== false &&
          (options.idSource === 'submissionId' ||
            options.idSource === 'attemptId' ||
            options.idSource === 'ticketId' ||
            options.idSource === 'peerReviewId')));

    const resolution = await this.resolveSectionAndOwner(
      options.idSource,
      rawId,
      needsOwnershipCheck,
    );

    // Prevent cross-section URL parameter mismatch when both :sectionId and child entity ID exist
    const explicitSectionParam = request.params?.sectionId;
    if (
      typeof explicitSectionParam === 'string' &&
      explicitSectionParam.length > 0 &&
      explicitSectionParam !== resolution.sectionId
    ) {
      this.logIdorAttempt(request, user.sub, user.role, options.idSource, rawId);
      throw new ForbiddenException({
        errorCode: 'CROSS_SECTION_IDOR_BLOCKED',
        message: 'Target entity does not belong to the requested course section',
      });
    }

    if (options.allowAdminRead === true && user.role === GlobalRole.ADMIN) {
      request.courseContext = {
        sectionId: resolution.sectionId,
        sectionRole: SectionRole.TEACHER,
      };
      return true;
    }

    const enrolledRole = await this.resolveUserEnrollmentRole(resolution.sectionId, user.sub);
    if (!enrolledRole) {
      this.logIdorAttempt(request, user.sub, user.role, options.idSource, rawId);
      throw new ForbiddenException({
        errorCode: 'COURSE_CONTEXT_ACCESS_DENIED',
        message: 'Active enrollment in this course section is required',
      });
    }

    if (
      options.sectionRoles &&
      options.sectionRoles.length > 0 &&
      !options.sectionRoles.includes(enrolledRole)
    ) {
      this.logIdorAttempt(request, user.sub, user.role, options.idSource, rawId);
      throw new ForbiddenException({
        errorCode: 'INSUFFICIENT_SECTION_ROLE',
        message: `Section role ${enrolledRole} is not permitted for this endpoint`,
      });
    }

    if (needsOwnershipCheck && resolution.ownerStudentId !== user.sub) {
      this.logIdorAttempt(request, user.sub, user.role, options.idSource, rawId);
      throw new ForbiddenException({
        errorCode: 'HORIZONTAL_IDOR_OWNERSHIP_DENIED',
        message: 'Students can only access their own personal submissions, attempts, or tickets',
      });
    }

    request.courseContext = {
      sectionId: resolution.sectionId,
      sectionRole: enrolledRole,
    };

    return true;
  }

  private extractEntityId(request: AuthenticatedRequest, paramKey: string): string | null {
    const fromParams = request.params?.[paramKey];
    if (typeof fromParams === 'string' && fromParams.trim().length > 0) {
      return fromParams.trim();
    }

    if (request.body !== null && typeof request.body === 'object') {
      const bodyObj = request.body as Record<string, unknown>;
      const fromBody = bodyObj[paramKey];
      if (typeof fromBody === 'string' && fromBody.trim().length > 0) {
        return fromBody.trim();
      }
    }

    const fromQuery = request.query?.[paramKey];
    if (typeof fromQuery === 'string' && fromQuery.trim().length > 0) {
      return fromQuery.trim();
    }

    return null;
  }

  private async resolveSectionAndOwner(
    idSource: CourseContextIdSource,
    entityId: string,
    includeOwner: boolean,
  ): Promise<EntityResolutionResult> {
    if (idSource === 'sectionId') {
      return { sectionId: entityId };
    }

    const mapKey = `ctx:map:${idSource}:${entityId}`;
    if (!includeOwner) {
      const cachedSectionId = await this.redisService.get(mapKey);
      if (cachedSectionId) {
        return { sectionId: cachedSectionId };
      }
    }

    let resolved: EntityResolutionResult | null = null;

    switch (idSource) {
      case 'moduleId': {
        const mod = await this.prisma.module.findUnique({
          where: { id: entityId },
          select: { sectionId: true },
        });
        if (mod) {
          resolved = { sectionId: mod.sectionId };
        }
        break;
      }
      case 'lessonId': {
        const lesson = await this.prisma.lesson.findUnique({
          where: { id: entityId },
          select: { module: { select: { sectionId: true } } },
        });
        if (lesson) {
          resolved = { sectionId: lesson.module.sectionId };
        }
        break;
      }
      case 'ruleId': {
        const rule = await this.prisma.unlockRule.findUnique({
          where: { id: entityId },
          select: { sectionId: true },
        });
        if (rule) {
          resolved = { sectionId: rule.sectionId };
        }
        break;
      }
      case 'assignmentId': {
        const assignment = await this.prisma.assignment.findUnique({
          where: { id: entityId },
          select: { sectionId: true },
        });
        if (assignment) {
          resolved = { sectionId: assignment.sectionId };
        }
        break;
      }
      case 'submissionId': {
        const submission = await this.prisma.submission.findUnique({
          where: { id: entityId },
          select: {
            studentId: true,
            assignment: { select: { sectionId: true } },
          },
        });
        if (submission) {
          resolved = {
            sectionId: submission.assignment.sectionId,
            ownerStudentId: submission.studentId,
          };
        }
        break;
      }
      case 'attemptId': {
        const attempt = await this.prisma.submissionAttempt.findUnique({
          where: { id: entityId },
          select: {
            submission: {
              select: {
                studentId: true,
                assignment: { select: { sectionId: true } },
              },
            },
          },
        });
        if (attempt) {
          resolved = {
            sectionId: attempt.submission.assignment.sectionId,
            ownerStudentId: attempt.submission.studentId,
          };
        }
        break;
      }
      case 'ticketId': {
        const ticket = await this.prisma.academicTicket.findUnique({
          where: { id: entityId },
          select: { sectionId: true, studentId: true },
        });
        if (ticket) {
          resolved = {
            sectionId: ticket.sectionId,
            ownerStudentId: ticket.studentId,
          };
        }
        break;
      }
      case 'threadId': {
        const thread = await this.prisma.contextualThread.findUnique({
          where: { id: entityId },
          select: { sectionId: true, authorId: true },
        });
        if (thread) {
          resolved = {
            sectionId: thread.sectionId,
            ownerStudentId: thread.authorId,
          };
        }
        break;
      }
      case 'annotationId': {
        const annotation = await this.prisma.inlineAnnotation.findUnique({
          where: { id: entityId },
          select: {
            attempt: {
              select: {
                submission: {
                  select: {
                    studentId: true,
                    assignment: { select: { sectionId: true } },
                  },
                },
              },
            },
          },
        });
        if (annotation) {
          resolved = {
            sectionId: annotation.attempt.submission.assignment.sectionId,
            ownerStudentId: annotation.attempt.submission.studentId,
          };
        }
        break;
      }
      case 'peerReviewId': {
        const pr = await this.prisma.peerReviewAssignment.findUnique({
          where: { id: entityId },
          select: {
            reviewerStudentId: true,
            assignment: { select: { sectionId: true } },
          },
        });
        if (pr) {
          resolved = {
            sectionId: pr.assignment.sectionId,
            ownerStudentId: pr.reviewerStudentId,
          };
        }
        break;
      }
    }

    if (!resolved) {
      throw new NotFoundException({
        errorCode: 'CONTEXT_ENTITY_NOT_FOUND',
        message: `Target ${idSource} was not found`,
      });
    }

    await this.redisService.set(mapKey, resolved.sectionId, 600);
    return resolved;
  }

  private async resolveUserEnrollmentRole(
    sectionId: string,
    userId: string,
  ): Promise<SectionRole | null> {
    const enrollKey = `ctx:enroll:${sectionId}:${userId}`;
    const cached = await this.redisService.get(enrollKey);

    if (cached !== null) {
      if (cached === 'NONE') {
        return null;
      }
      if (
        cached === SectionRole.TEACHER ||
        cached === SectionRole.TA ||
        cached === SectionRole.STUDENT
      ) {
        return cached;
      }
    }

    const enrollment = await this.prisma.courseEnrollment.findUnique({
      where: {
        sectionId_userId: {
          sectionId,
          userId,
        },
      },
      select: {
        sectionRole: true,
        enrollmentStatus: true,
      },
    });

    if (!enrollment || enrollment.enrollmentStatus !== EnrollmentStatus.ACTIVE) {
      await this.redisService.set(enrollKey, 'NONE', 300);
      return null;
    }

    const role = enrollment.sectionRole as SectionRole;
    await this.redisService.set(enrollKey, role, 300);
    return role;
  }

  private logIdorAttempt(
    request: AuthenticatedRequest,
    userId: string,
    role: GlobalRole,
    idSource: string,
    targetId: string,
  ): void {
    const path = request.originalUrl ?? request.url ?? '/';
    this.logger.warn(`Blocked IDOR/context probe by ${userId} (${role}) on ${path}`);
    void this.auditService
      .record({
        actorId: userId,
        actorRole: role,
        action: 'SECURITY_COURSE_CONTEXT_ACCESS_DENIED',
        targetEntity: idSource,
        targetId,
        afterJson: { path, method: request.method },
        ipAddress: request.ip ?? null,
        userAgent:
          typeof request.headers?.['user-agent'] === 'string'
            ? request.headers['user-agent']
            : null,
      })
      .catch(() => undefined);
  }
}
