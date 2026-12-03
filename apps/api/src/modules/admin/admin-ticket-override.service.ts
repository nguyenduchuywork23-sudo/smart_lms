import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  EnrollmentStatus as PrismaEnrollmentStatus,
  GlobalRole as PrismaGlobalRole,
  SectionRole as PrismaSectionRole,
  SectionStatus as PrismaSectionStatus,
  SubmissionStatus as PrismaSubmissionStatus,
  TicketStatus as PrismaTicketStatus,
  TicketType as PrismaTicketType,
  UserStatus as PrismaUserStatus,
} from '@prisma/client';
import { GlobalRole, TicketStatus, TicketType } from '@smart-lms/shared';
import { AuditService, AuthenticatedUser } from '../../common';
import { PrismaService } from '../../prisma';
import {
  AdminAnalyticsOverviewResponseDto,
  AdminTicketOverrideRequestDto,
  AdminTicketResponseDto,
  DepartmentAnalyticsItemDto,
} from './dto/admin.dto';

@Injectable()
export class AdminTicketOverrideService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async listTickets(statusFilter?: TicketStatus): Promise<AdminTicketResponseDto[]> {
    const rows = await this.prisma.academicTicket.findMany({
      where: statusFilter
        ? { status: statusFilter as PrismaTicketStatus }
        : {
            OR: [
              { status: PrismaTicketStatus.ESCALATED_ADMIN },
              { type: PrismaTicketType.LEAVE_EXCESS_OVERRIDE },
            ],
          },
      include: {
        section: { select: { sectionCode: true } },
        student: { select: { email: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    return rows.map((t) => ({
      id: t.id,
      ticketCode: t.ticketCode,
      sectionId: t.sectionId,
      sectionCode: t.section.sectionCode,
      studentId: t.studentId,
      studentEmail: t.student.email,
      assignmentId: t.assignmentId,
      type: t.type as TicketType,
      status: t.status as TicketStatus,
      reasonMarkdown: t.reasonMarkdown,
      requestedDueDate: t.requestedDueDate ? t.requestedDueDate.toISOString() : null,
      evidenceMinioKey: t.evidenceMinioKey,
      resolutionNote: t.resolutionNote,
      previousScore: t.previousScore,
      adjustedScore: t.adjustedScore,
      resolvedAt: t.resolvedAt ? t.resolvedAt.toISOString() : null,
      createdAt: t.createdAt.toISOString(),
    }));
  }

  async overrideTicket(
    ticketId: string,
    dto: AdminTicketOverrideRequestDto,
    actor: AuthenticatedUser,
    meta: { ipAddress: string | null; userAgent: string | null },
  ): Promise<AdminTicketResponseDto> {
    const ticket = await this.prisma.academicTicket.findUnique({
      where: { id: ticketId },
      include: {
        section: { select: { sectionCode: true } },
        student: { select: { email: true } },
        gradeRecord: true,
      },
    });

    if (!ticket) {
      throw new NotFoundException({
        errorCode: 'TICKET_NOT_FOUND',
        message: 'Academic ticket was not found',
      });
    }

    const canAdminAdjudicate =
      ticket.status === PrismaTicketStatus.ESCALATED_ADMIN ||
      (ticket.type === PrismaTicketType.LEAVE_EXCESS_OVERRIDE &&
        ticket.status === PrismaTicketStatus.PENDING_TEACHER);

    if (!canAdminAdjudicate) {
      throw new BadRequestException({
        errorCode: 'INVALID_TICKET_OVERRIDE_STATE',
        message: `Ticket in status '${ticket.status}' (${ticket.type}) cannot be overridden by ADMIN unless escalated`,
      });
    }

    const nextStatus = (dto.status ?? dto.decision ?? TicketStatus.APPROVED) as PrismaTicketStatus;
    const effectiveDueDate = dto.requestedDueDate
      ? new Date(dto.requestedDueDate)
      : ticket.requestedDueDate;

    if (
      nextStatus === PrismaTicketStatus.APPROVED &&
      ticket.type === PrismaTicketType.DEADLINE_EXTENSION &&
      !effectiveDueDate
    ) {
      throw new BadRequestException({
        errorCode: 'EFFECTIVE_DUE_DATE_REQUIRED',
        message: 'requestedDueDate is required when approving a DEADLINE_EXTENSION ticket',
      });
    }

    const result = await this.prisma.$transaction(async (tx) => {
      let appliedEffectiveDueDate: Date | null = null;
      let previousScore = ticket.previousScore;
      const adjustedScore = dto.adjustedScore ?? ticket.adjustedScore;

      if (nextStatus === PrismaTicketStatus.APPROVED) {
        if (ticket.assignmentId && effectiveDueDate) {
          appliedEffectiveDueDate = effectiveDueDate;
          await tx.submission.upsert({
            where: {
              assignmentId_studentId: {
                assignmentId: ticket.assignmentId,
                studentId: ticket.studentId,
              },
            },
            update: {
              effectiveDueDate,
            },
            create: {
              assignmentId: ticket.assignmentId,
              studentId: ticket.studentId,
              status: PrismaSubmissionStatus.DRAFT,
              effectiveDueDate,
            },
          });
        }

        if (
          ticket.type === PrismaTicketType.GRADE_APPEAL &&
          ticket.gradeRecordId &&
          dto.adjustedScore !== undefined
        ) {
          previousScore = ticket.gradeRecord?.finalScore ?? ticket.previousScore ?? null;
          await tx.gradeRecord.update({
            where: { id: ticket.gradeRecordId },
            data: {
              rawScore: dto.adjustedScore,
              finalScore: dto.adjustedScore,
            },
          });
        }
      }

      const updatedTicket = await tx.academicTicket.update({
        where: { id: ticket.id },
        data: {
          status: nextStatus,
          adminReviewerId: actor.sub,
          resolutionNote: dto.resolutionNote ?? ticket.resolutionNote,
          ...(effectiveDueDate ? { requestedDueDate: effectiveDueDate } : {}),
          ...(previousScore !== null && previousScore !== undefined ? { previousScore } : {}),
          ...(adjustedScore !== null && adjustedScore !== undefined ? { adjustedScore } : {}),
          resolvedAt: new Date(),
        },
      });

      await this.auditService.record(
        {
          actorId: actor.sub,
          actorRole: GlobalRole.ADMIN,
          action: 'ADMIN_TICKET_OVERRIDE_RESOLVED',
          targetEntity: 'AcademicTicket',
          targetId: updatedTicket.id,
          beforeJson: {
            status: ticket.status,
            requestedDueDate: ticket.requestedDueDate?.toISOString() ?? null,
          },
          afterJson: {
            status: updatedTicket.status,
            effectiveDueDate: appliedEffectiveDueDate?.toISOString() ?? null,
            adjustedScore: updatedTicket.adjustedScore,
            resolutionNote: updatedTicket.resolutionNote,
          },
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
        tx,
      );

      return { updatedTicket, appliedEffectiveDueDate };
    });

    return {
      id: result.updatedTicket.id,
      ticketCode: result.updatedTicket.ticketCode,
      sectionId: result.updatedTicket.sectionId,
      sectionCode: ticket.section.sectionCode,
      studentId: result.updatedTicket.studentId,
      studentEmail: ticket.student.email,
      assignmentId: result.updatedTicket.assignmentId,
      type: result.updatedTicket.type as TicketType,
      status: result.updatedTicket.status as TicketStatus,
      reasonMarkdown: result.updatedTicket.reasonMarkdown,
      requestedDueDate: result.updatedTicket.requestedDueDate
        ? result.updatedTicket.requestedDueDate.toISOString()
        : null,
      effectiveDueDate: result.appliedEffectiveDueDate
        ? result.appliedEffectiveDueDate.toISOString()
        : null,
      evidenceMinioKey: result.updatedTicket.evidenceMinioKey,
      resolutionNote: result.updatedTicket.resolutionNote,
      previousScore: result.updatedTicket.previousScore,
      adjustedScore: result.updatedTicket.adjustedScore,
      resolvedAt: result.updatedTicket.resolvedAt
        ? result.updatedTicket.resolvedAt.toISOString()
        : null,
      createdAt: result.updatedTicket.createdAt.toISOString(),
    };
  }

  async getAnalyticsOverview(): Promise<AdminAnalyticsOverviewResponseDto> {
    const [
      activeUsersByRole,
      activeSectionsCount,
      studentEnrollments,
      totalAttempts,
      onTimeAttempts,
      ticketsByStatus,
      departmentsWithSections,
    ] = await Promise.all([
      this.prisma.user.groupBy({
        by: ['role'],
        where: { status: PrismaUserStatus.ACTIVE },
        _count: { _all: true },
      }),
      this.prisma.courseSection.count({
        where: {
          status: {
            in: [PrismaSectionStatus.OPEN, PrismaSectionStatus.IN_PROGRESS],
          },
        },
      }),
      this.prisma.courseEnrollment.findMany({
        where: {
          sectionRole: PrismaSectionRole.STUDENT,
          enrollmentStatus: PrismaEnrollmentStatus.ACTIVE,
        },
        select: {
          attendanceRate: true,
          letterGrade: true,
        },
      }),
      this.prisma.submissionAttempt.count(),
      this.prisma.submissionAttempt.count({
        where: { isLate: false },
      }),
      this.prisma.academicTicket.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
      this.prisma.department.findMany({
        include: {
          courses: {
            include: {
              sections: {
                include: {
                  enrollments: {
                    where: {
                      sectionRole: PrismaSectionRole.STUDENT,
                      enrollmentStatus: PrismaEnrollmentStatus.ACTIVE,
                    },
                    select: { attendanceRate: true },
                  },
                },
              },
            },
          },
        },
        orderBy: { code: 'asc' },
      }),
    ]);

    let totalActiveUsers = 0;
    let totalActiveTeachers = 0;
    let totalActiveStudents = 0;

    for (const row of activeUsersByRole) {
      totalActiveUsers += row._count._all;
      if (row.role === PrismaGlobalRole.TEACHER) {
        totalActiveTeachers = row._count._all;
      } else if (row.role === PrismaGlobalRole.STUDENT) {
        totalActiveStudents = row._count._all;
      }
    }

    const overallAttendanceRate =
      studentEnrollments.length > 0
        ? Number(
            (
              studentEnrollments.reduce((acc, e) => acc + e.attendanceRate, 0) /
              studentEnrollments.length
            ).toFixed(2),
          )
        : 0;

    const submissionOnTimeRate =
      totalAttempts > 0
        ? Number(((onTimeAttempts / totalAttempts) * 100).toFixed(2))
        : 100;

    const statusMap = new Map<string, number>();
    for (const t of ticketsByStatus) {
      statusMap.set(t.status, t._count._all);
    }

    const pendingTeacher = statusMap.get(PrismaTicketStatus.PENDING_TEACHER) ?? 0;
    const escalatedAdminCount = statusMap.get(PrismaTicketStatus.ESCALATED_ADMIN) ?? 0;
    const approvedCount = statusMap.get(PrismaTicketStatus.APPROVED) ?? 0;
    const rejectedCount = statusMap.get(PrismaTicketStatus.REJECTED) ?? 0;

    const departmentBreakdown: DepartmentAnalyticsItemDto[] = departmentsWithSections.map(
      (dept) => {
        let sectionCount = 0;
        const rates: number[] = [];

        for (const course of dept.courses) {
          sectionCount += course.sections.length;
          for (const sec of course.sections) {
            for (const enr of sec.enrollments) {
              rates.push(enr.attendanceRate);
            }
          }
        }

        const averageAttendanceRate =
          rates.length > 0
            ? Number((rates.reduce((a, b) => a + b, 0) / rates.length).toFixed(2))
            : 0;

        return {
          departmentId: dept.id,
          departmentCode: dept.code,
          departmentName: dept.name,
          sectionCount,
          activeEnrollments: rates.length,
          averageAttendanceRate,
        };
      },
    );

    const gradeDistribution: Record<string, number> = {
      A: 0,
      B: 0,
      C: 0,
      D: 0,
      F: 0,
      UNGRADED: 0,
    };

    for (const enr of studentEnrollments) {
      const letter = enr.letterGrade?.trim().toUpperCase();
      if (letter && letter in gradeDistribution) {
        gradeDistribution[letter] = (gradeDistribution[letter] ?? 0) + 1;
      } else if (letter) {
        gradeDistribution[letter] = (gradeDistribution[letter] ?? 0) + 1;
      } else {
        gradeDistribution.UNGRADED = (gradeDistribution.UNGRADED ?? 0) + 1;
      }
    }

    return {
      totalActiveUsers,
      totalActiveTeachers,
      totalActiveStudents,
      totalActiveSections: activeSectionsCount,
      overallAttendanceRate,
      submissionOnTimeRate,
      tickets: {
        openCount: pendingTeacher + escalatedAdminCount,
        escalatedAdminCount,
        approvedCount,
        rejectedCount,
      },
      departmentBreakdown,
      gradeDistribution,
    };
  }
}
