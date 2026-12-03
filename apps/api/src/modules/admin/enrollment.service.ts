import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  EnrollmentStatus as PrismaEnrollmentStatus,
  GlobalRole as PrismaGlobalRole,
  SectionRole as PrismaSectionRole,
} from '@prisma/client';
import { EnrollmentStatus, GlobalRole, SectionRole } from '@smart-lms/shared';
import { AuditService, AuthenticatedUser, RedisService } from '../../common';
import { PrismaService } from '../../prisma';
import {
  CourseEnrollmentResponseDto,
  CreateSectionEnrollmentsRequestDto,
  CreateSectionEnrollmentsResponseDto,
  DeleteEnrollmentResponseDto,
} from './dto/admin.dto';

@Injectable()
export class EnrollmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
    private readonly auditService: AuditService,
  ) {}

  async listSectionEnrollments(sectionId: string): Promise<CourseEnrollmentResponseDto[]> {
    const section = await this.prisma.courseSection.findUnique({
      where: { id: sectionId },
      select: { id: true },
    });
    if (!section) {
      throw new NotFoundException({
        errorCode: 'SECTION_NOT_FOUND',
        message: 'Course section was not found',
      });
    }

    const rows = await this.prisma.courseEnrollment.findMany({
      where: { sectionId },
      include: {
        user: {
          select: {
            email: true,
            fullName: true,
            institutionalCode: true,
          },
        },
      },
      orderBy: [{ sectionRole: 'asc' }, { enrolledAt: 'asc' }],
    });

    return rows.map((e) => ({
      id: e.id,
      sectionId: e.sectionId,
      userId: e.userId,
      userEmail: e.user.email,
      userFullName: e.user.fullName,
      institutionalCode: e.user.institutionalCode,
      sectionRole: e.sectionRole as SectionRole,
      enrollmentStatus: e.enrollmentStatus as EnrollmentStatus,
      attendanceRate: e.attendanceRate,
      finalScore: e.finalScore,
      letterGrade: e.letterGrade,
      enrolledAt: e.enrolledAt.toISOString(),
    }));
  }

  async assignEnrollments(
    sectionId: string,
    dto: CreateSectionEnrollmentsRequestDto,
    actor: AuthenticatedUser,
    meta: { ipAddress: string | null; userAgent: string | null },
  ): Promise<CreateSectionEnrollmentsResponseDto> {
    const requestedMap = new Map<string, SectionRole>();

    if (Array.isArray(dto.enrollments) && dto.enrollments.length > 0) {
      for (const item of dto.enrollments) {
        requestedMap.set(item.userId, item.sectionRole);
      }
    }
    if (Array.isArray(dto.userIds) && dto.userIds.length > 0) {
      const role = dto.sectionRole ?? SectionRole.STUDENT;
      for (const uid of dto.userIds) {
        requestedMap.set(uid, role);
      }
    }
    if (dto.userId) {
      const role = dto.sectionRole ?? SectionRole.STUDENT;
      requestedMap.set(dto.userId, role);
    }

    if (requestedMap.size === 0) {
      throw new BadRequestException({
        errorCode: 'EMPTY_ENROLLMENT_REQUEST',
        message: 'Provide userId, userIds, or enrollments array',
      });
    }

    const section = await this.prisma.courseSection.findUnique({
      where: { id: sectionId },
      select: { id: true, sectionCode: true, capacity: true },
    });
    if (!section) {
      throw new NotFoundException({
        errorCode: 'SECTION_NOT_FOUND',
        message: 'Target course section was not found',
      });
    }

    const targetUserIds = Array.from(requestedMap.keys());
    const users = await this.prisma.user.findMany({
      where: { id: { in: targetUserIds } },
      select: {
        id: true,
        email: true,
        fullName: true,
        institutionalCode: true,
        role: true,
      },
    });

    if (users.length !== targetUserIds.length) {
      throw new NotFoundException({
        errorCode: 'ENROLLMENT_USER_NOT_FOUND',
        message: 'One or more target users do not exist',
      });
    }

    for (const user of users) {
      const desiredSectionRole = requestedMap.get(user.id)!;
      if (
        user.role === PrismaGlobalRole.SYSADMIN ||
        user.role === PrismaGlobalRole.ADMIN
      ) {
        throw new BadRequestException({
          errorCode: 'PRIVILEGED_ROLE_CANNOT_BE_ENROLLED',
          message: `User ${user.email} (${user.role}) cannot be enrolled in a course section`,
        });
      }
      if (
        user.role === PrismaGlobalRole.STUDENT &&
        desiredSectionRole === SectionRole.TEACHER
      ) {
        throw new BadRequestException({
          errorCode: 'ROLE_COMPATIBILITY_MISMATCH',
          message: `Student account ${user.email} cannot be assigned as section TEACHER`,
        });
      }
      if (
        user.role === PrismaGlobalRole.TEACHER &&
        desiredSectionRole === SectionRole.STUDENT
      ) {
        throw new BadRequestException({
          errorCode: 'ROLE_COMPATIBILITY_MISMATCH',
          message: `Teacher account ${user.email} cannot be enrolled as section STUDENT`,
        });
      }
    }

    const [currentActiveStudentCount, existingEnrollmentsForTargets] = await Promise.all([
      this.prisma.courseEnrollment.count({
        where: {
          sectionId,
          sectionRole: PrismaSectionRole.STUDENT,
          enrollmentStatus: PrismaEnrollmentStatus.ACTIVE,
        },
      }),
      this.prisma.courseEnrollment.findMany({
        where: {
          sectionId,
          userId: { in: targetUserIds },
        },
        select: {
          userId: true,
          sectionRole: true,
          enrollmentStatus: true,
        },
      }),
    ]);

    const alreadyActiveStudentIds = new Set(
      existingEnrollmentsForTargets
        .filter(
          (e) =>
            e.sectionRole === PrismaSectionRole.STUDENT &&
            e.enrollmentStatus === PrismaEnrollmentStatus.ACTIVE,
        )
        .map((e) => e.userId),
    );

    let netNewStudents = 0;
    for (const [uid, sRole] of requestedMap.entries()) {
      if (sRole === SectionRole.STUDENT && !alreadyActiveStudentIds.has(uid)) {
        netNewStudents += 1;
      }
    }

    if (
      dto.overrideCapacity !== true &&
      netNewStudents > 0 &&
      currentActiveStudentCount + netNewStudents > section.capacity
    ) {
      throw new ConflictException({
        errorCode: 'SECTION_CAPACITY_EXCEEDED',
        message: `SECTION_CAPACITY_EXCEEDED: Enrolling ${netNewStudents} student(s) exceeds section capacity (${section.capacity})`,
      });
    }

    const savedRows = await this.prisma.$transaction(async (tx) => {
      const results: CourseEnrollmentResponseDto[] = [];

      for (const [uid, sRole] of requestedMap.entries()) {
        const saved = await tx.courseEnrollment.upsert({
          where: {
            sectionId_userId: {
              sectionId,
              userId: uid,
            },
          },
          update: {
            sectionRole: sRole as PrismaSectionRole,
            enrollmentStatus: PrismaEnrollmentStatus.ACTIVE,
          },
          create: {
            sectionId,
            userId: uid,
            sectionRole: sRole as PrismaSectionRole,
            enrollmentStatus: PrismaEnrollmentStatus.ACTIVE,
          },
          include: {
            user: {
              select: {
                email: true,
                fullName: true,
                institutionalCode: true,
              },
            },
          },
        });

        results.push({
          id: saved.id,
          sectionId: saved.sectionId,
          userId: saved.userId,
          userEmail: saved.user.email,
          userFullName: saved.user.fullName,
          institutionalCode: saved.user.institutionalCode,
          sectionRole: saved.sectionRole as SectionRole,
          enrollmentStatus: saved.enrollmentStatus as EnrollmentStatus,
          attendanceRate: saved.attendanceRate,
          finalScore: saved.finalScore,
          letterGrade: saved.letterGrade,
          enrolledAt: saved.enrolledAt.toISOString(),
        });
      }

      await this.auditService.record(
        {
          actorId: actor.sub,
          actorRole: GlobalRole.ADMIN,
          action: 'ADMIN_SECTION_ENROLLMENTS_ASSIGNED',
          targetEntity: 'CourseEnrollment',
          targetId: sectionId,
          afterJson: {
            sectionCode: section.sectionCode,
            enrolledCount: results.length,
            overrideCapacity: Boolean(dto.overrideCapacity),
            assignments: results.map((r) => ({
              userId: r.userId,
              sectionRole: r.sectionRole,
            })),
          },
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
        tx,
      );

      return results;
    });

    // Immediate Redis CourseContextGuard cache invalidation (US-016)
    await this.redisService.invalidateSectionEnrollments(sectionId, targetUserIds);

    return {
      enrolledCount: savedRows.length,
      enrollments: savedRows,
      ...(savedRows.length === 1 ? { enrollment: savedRows[0] } : {}),
    };
  }

  async removeEnrollment(
    sectionId: string,
    enrollmentId: string,
    actor: AuthenticatedUser,
    meta: { ipAddress: string | null; userAgent: string | null },
  ): Promise<DeleteEnrollmentResponseDto> {
    const existing = await this.prisma.courseEnrollment.findUnique({
      where: { id: enrollmentId },
    });

    if (!existing || existing.sectionId !== sectionId) {
      throw new NotFoundException({
        errorCode: 'ENROLLMENT_NOT_FOUND',
        message: 'Course enrollment record was not found in this section',
      });
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.courseEnrollment.delete({
        where: { id: enrollmentId },
      });

      await this.auditService.record(
        {
          actorId: actor.sub,
          actorRole: GlobalRole.ADMIN,
          action: 'ADMIN_SECTION_ENROLLMENT_REMOVED',
          targetEntity: 'CourseEnrollment',
          targetId: enrollmentId,
          beforeJson: {
            sectionId: existing.sectionId,
            userId: existing.userId,
            sectionRole: existing.sectionRole,
            enrollmentStatus: existing.enrollmentStatus,
          },
          afterJson: null,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
        tx,
      );
    });

    // Immediate Redis CourseContextGuard cache invalidation (US-016)
    await this.redisService.invalidateEnrollmentContext(sectionId, existing.userId);

    return {
      removed: true,
      enrollmentId,
      sectionId,
      userId: existing.userId,
    };
  }
}
