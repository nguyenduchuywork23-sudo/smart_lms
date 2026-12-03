import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as crypto from 'crypto';
import {
  EnrollmentStatus,
  GlobalRole,
  LMS_MINIO_BUCKETS,
  SectionRole,
  SubmissionStatus,
  TicketStatus,
  TicketType,
} from '@smart-lms/shared';
import { AuditService, RedisService } from '../../common';
import { PrismaService } from '../../prisma';
import { computeWeightedCourseFinalScore } from '../grading/rubric-grade.calculator';
import { StorageService } from '../storage/storage.service';
import {
  CreateTicketDto,
  ReviewTicketDto,
  TicketItemResponseDto,
} from './dto/tickets.dto';

const DEFAULT_INSTRUCTOR_MAX_EXTENSION_DAYS = 7;

export function resolveInstructorMaxExtensionDays(gradingPolicyJson: unknown): number {
  if (
    gradingPolicyJson &&
    typeof gradingPolicyJson === 'object' &&
    !Array.isArray(gradingPolicyJson)
  ) {
    const rec = gradingPolicyJson as Record<string, unknown>;
    const candidate = rec.maxInstructorExtensionDays ?? rec.maxExtensionDays;
    if (typeof candidate === 'number' && candidate > 0) {
      return candidate;
    }
  }
  return DEFAULT_INSTRUCTOR_MAX_EXTENSION_DAYS;
}

export function calculateRequestedExtensionDays(
  originalDueDate: Date,
  requestedDueDate: Date,
): number {
  const diffMs = requestedDueDate.getTime() - originalDueDate.getTime();
  if (diffMs <= 0) {
    return 0;
  }
  return Math.ceil(diffMs / 86_400_000);
}

@Injectable()
export class TicketsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
    private readonly auditService: AuditService,
    private readonly storageService: StorageService,
  ) {}

  async createTicket(
    sectionId: string,
    studentId: string,
    dto: CreateTicketDto,
  ): Promise<TicketItemResponseDto> {
    let previousScore: number | null = null;
    let resolvedAssignmentId: string | null = dto.assignmentId ?? null;

    if (dto.type === TicketType.DEADLINE_EXTENSION) {
      if (!dto.assignmentId || !dto.requestedDueDate) {
        throw new BadRequestException({
          errorCode: 'EXTENSION_PARAMS_MISSING',
          message: 'DEADLINE_EXTENSION requires assignmentId and requestedDueDate',
        });
      }
      const asgn = await this.prisma.assignment.findUnique({
        where: { id: dto.assignmentId },
        select: { id: true, sectionId: true, dueDate: true },
      });
      if (!asgn || asgn.sectionId !== sectionId) {
        throw new NotFoundException('ASSIGNMENT_NOT_FOUND_IN_SECTION');
      }
      const reqDate = new Date(dto.requestedDueDate);
      if (Number.isNaN(reqDate.getTime()) || reqDate <= asgn.dueDate) {
        throw new BadRequestException({
          errorCode: 'INVALID_REQUESTED_DUE_DATE',
          message: 'requestedDueDate must be strictly later than the original assignment dueDate',
        });
      }
    }

    if (dto.type === TicketType.GRADE_APPEAL) {
      if (!dto.gradeRecordId) {
        throw new BadRequestException({
          errorCode: 'GRADE_RECORD_ID_REQUIRED',
          message: 'GRADE_APPEAL requires gradeRecordId',
        });
      }
      const gradeRecord = await this.prisma.gradeRecord.findUnique({
        where: { id: dto.gradeRecordId },
        include: {
          submission: {
            include: {
              assignment: { select: { id: true, sectionId: true } },
            },
          },
        },
      });

      if (
        !gradeRecord ||
        gradeRecord.submission.studentId !== studentId ||
        gradeRecord.submission.assignment.sectionId !== sectionId
      ) {
        throw new NotFoundException('GRADE_RECORD_NOT_FOUND_FOR_STUDENT');
      }

      if (!gradeRecord.isPublished) {
        throw new BadRequestException({
          errorCode: 'GRADE_NOT_PUBLISHED',
          message: 'Grade appeals can only be submitted on published GradeRecords',
        });
      }

      const duplicateOpen = await this.prisma.academicTicket.findFirst({
        where: {
          gradeRecordId: dto.gradeRecordId,
          status: { in: [TicketStatus.PENDING_TEACHER, TicketStatus.ESCALATED_ADMIN] },
        },
        select: { id: true },
      });
      if (duplicateOpen) {
        throw new ConflictException({
          errorCode: 'DUPLICATE_ACTIVE_APPEAL',
          message: 'An open grade appeal already exists for this GradeRecord',
        });
      }

      previousScore = gradeRecord.finalScore;
      resolvedAssignmentId = resolvedAssignmentId ?? gradeRecord.submission.assignment.id;
    }

    const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
    const ticketCode = `TKT-${new Date().getUTCFullYear()}-${suffix}`;

    const created = await this.prisma.$transaction(async (tx) => {
      const ticket = await tx.academicTicket.create({
        data: {
          ticketCode,
          sectionId,
          studentId,
          assignmentId: resolvedAssignmentId,
          gradeRecordId: dto.gradeRecordId ?? null,
          type: dto.type,
          status: TicketStatus.PENDING_TEACHER,
          reasonMarkdown: dto.reasonMarkdown.trim(),
          requestedDueDate: dto.requestedDueDate ? new Date(dto.requestedDueDate) : null,
          evidenceMinioKey: dto.evidenceMinioKey ?? null,
          evidenceSha256: dto.evidenceSha256?.toLowerCase() ?? null,
          evidenceMimeType: dto.evidenceMimeType ?? null,
          previousScore,
        },
        include: {
          student: { select: { fullName: true, email: true } },
          assignment: { select: { title: true } },
        },
      });

      if (dto.type === TicketType.GRADE_APPEAL && dto.gradeRecordId) {
        const gr = await tx.gradeRecord.findUnique({
          where: { id: dto.gradeRecordId },
          select: { submissionId: true },
        });
        if (gr) {
          await tx.submission.update({
            where: { id: gr.submissionId },
            data: { status: SubmissionStatus.APPEALED },
          });
        }
      }

      return ticket;
    });

    await this.redisService.set(`ctx:map:ticketId:${created.id}`, sectionId, 600);

    return this.toTicketDto(created);
  }

  async listSectionTickets(
    sectionId: string,
    viewerUserId: string,
    viewerRole: SectionRole,
  ): Promise<TicketItemResponseDto[]> {
    const tickets = await this.prisma.academicTicket.findMany({
      where: {
        sectionId,
        ...(viewerRole === SectionRole.STUDENT ? { studentId: viewerUserId } : {}),
      },
      include: {
        student: { select: { fullName: true, email: true } },
        assignment: { select: { title: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    return Promise.all(tickets.map((t) => this.toTicketDto(t)));
  }

  async reviewTicket(
    sectionId: string,
    ticketId: string,
    teacherId: string,
    dto: ReviewTicketDto,
    ipAddress?: string | null,
    userAgent?: string | null,
  ): Promise<TicketItemResponseDto> {
    const existing = await this.prisma.academicTicket.findUnique({
      where: { id: ticketId },
      include: {
        section: {
          include: {
            term: { select: { gradingPolicyJson: true } },
          },
        },
        assignment: true,
        gradeRecord: {
          include: {
            submission: {
              include: {
                assignment: { select: { maxScore: true } },
              },
            },
          },
        },
      },
    });

    if (!existing || existing.sectionId !== sectionId) {
      throw new NotFoundException('TICKET_NOT_FOUND_IN_SECTION');
    }

    if (existing.status !== TicketStatus.PENDING_TEACHER) {
      throw new ConflictException({
        errorCode: 'TICKET_ALREADY_RESOLVED_OR_ESCALATED',
        message: `Ticket is already in ${existing.status} status`,
      });
    }

    if (
      dto.status === TicketStatus.APPROVED &&
      existing.type === TicketType.DEADLINE_EXTENSION &&
      existing.assignment &&
      existing.requestedDueDate
    ) {
      const maxDays = resolveInstructorMaxExtensionDays(
        existing.section.term.gradingPolicyJson,
      );
      const requestedDays = calculateRequestedExtensionDays(
        existing.assignment.dueDate,
        existing.requestedDueDate,
      );
      if (requestedDays > maxDays) {
        throw new BadRequestException({
          errorCode: 'EXTENSION_EXCEEDS_INSTRUCTOR_AUTHORITY',
          message: `Requested extension (${requestedDays} days) exceeds instructor authority (${maxDays} days); transition status to ESCALATED_ADMIN instead`,
        });
      }
    }

    if (existing.type === TicketType.GRADE_APPEAL && dto.status === TicketStatus.APPROVED) {
      const maxScore =
        existing.gradeRecord?.submission.assignment.maxScore ??
        existing.assignment?.maxScore ??
        100;
      if (
        dto.adjustedScore === undefined ||
        dto.adjustedScore < 0 ||
        dto.adjustedScore > maxScore + 0.01
      ) {
        throw new BadRequestException({
          errorCode: 'INVALID_ADJUSTED_SCORE',
          message: `adjustedScore is required when approving a GRADE_APPEAL and must be between 0 and ${maxScore}`,
        });
      }
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const nextTicket = await tx.academicTicket.update({
        where: { id: ticketId },
        data: {
          status: dto.status,
          teacherReviewerId: teacherId,
          resolutionNote: dto.resolutionNote.trim(),
          adjustedScore: dto.adjustedScore ?? existing.adjustedScore,
          resolvedAt:
            dto.status === TicketStatus.APPROVED || dto.status === TicketStatus.REJECTED
              ? new Date()
              : null,
        },
        include: {
          student: { select: { fullName: true, email: true } },
          assignment: { select: { title: true } },
        },
      });

      if (
        dto.status === TicketStatus.APPROVED &&
        existing.type === TicketType.DEADLINE_EXTENSION &&
        existing.assignmentId &&
        existing.requestedDueDate
      ) {
        const upsertedSub = await tx.submission.upsert({
          where: {
            assignmentId_studentId: {
              assignmentId: existing.assignmentId,
              studentId: existing.studentId,
            },
          },
          create: {
            assignmentId: existing.assignmentId,
            studentId: existing.studentId,
            effectiveDueDate: existing.requestedDueDate,
            status: SubmissionStatus.DRAFT,
          },
          update: {
            effectiveDueDate: existing.requestedDueDate,
          },
          include: {
            gradeRecord: {
              include: {
                attempt: { select: { submittedAt: true } },
              },
            },
          },
        });

        // If student had already submitted before the newly approved effectiveDueDate, waive late penalty on GradeRecord
        if (
          upsertedSub.gradeRecord &&
          upsertedSub.gradeRecord.latePenaltyApplied > 0 &&
          upsertedSub.gradeRecord.attempt.submittedAt <= existing.requestedDueDate
        ) {
          await tx.gradeRecord.update({
            where: { id: upsertedSub.gradeRecord.id },
            data: {
              latePenaltyApplied: 0,
              finalScore: upsertedSub.gradeRecord.rawScore,
            },
          });
          await this.refreshEnrollmentScoreTx(
            tx,
            sectionId,
            existing.studentId,
            existing.section.term.gradingPolicyJson,
          );
        }
      }

      if (existing.type === TicketType.GRADE_APPEAL && existing.gradeRecordId) {
        const gr = await tx.gradeRecord.findUnique({
          where: { id: existing.gradeRecordId },
          select: { id: true, submissionId: true, finalScore: true },
        });
        if (gr) {
          if (dto.status === TicketStatus.APPROVED && dto.adjustedScore !== undefined) {
            await tx.gradeRecord.update({
              where: { id: gr.id },
              data: { finalScore: dto.adjustedScore },
            });
            await tx.submission.update({
              where: { id: gr.submissionId },
              data: { status: SubmissionStatus.GRADED },
            });
            await this.refreshEnrollmentScoreTx(
              tx,
              sectionId,
              existing.studentId,
              existing.section.term.gradingPolicyJson,
            );
          } else if (dto.status === TicketStatus.REJECTED) {
            await tx.submission.update({
              where: { id: gr.submissionId },
              data: { status: SubmissionStatus.GRADED },
            });
          }
        }
      }

      await this.auditService.record(
        {
          actorId: teacherId,
          actorRole: GlobalRole.TEACHER,
          action:
            dto.status === TicketStatus.ESCALATED_ADMIN
              ? 'TICKET_ESCALATED_ADMIN'
              : existing.type === TicketType.GRADE_APPEAL &&
                  dto.status === TicketStatus.APPROVED
                ? 'GRADE_APPEAL_APPROVED'
                : 'TICKET_REVIEWED_BY_TEACHER',
          targetEntity: 'AcademicTicket',
          targetId: ticketId,
          beforeJson: {
            status: existing.status,
            previousScore: existing.previousScore,
          },
          afterJson: {
            ticketId,
            status: nextTicket.status,
            previousScore: existing.previousScore,
            adjustedScore: nextTicket.adjustedScore,
            requestedDueDate: nextTicket.requestedDueDate?.toISOString() ?? null,
            resolutionNote: nextTicket.resolutionNote,
          },
          ipAddress: ipAddress ?? null,
          userAgent: userAgent ?? null,
        },
        tx,
      );

      return nextTicket;
    });

    return this.toTicketDto(updated);
  }

  private async refreshEnrollmentScoreTx(
    tx: Prisma.TransactionClient,
    sectionId: string,
    studentId: string,
    gradingPolicyJson?: unknown,
  ): Promise<void> {
    const gradedSubmissions = await tx.submission.findMany({
      where: {
        studentId,
        assignment: { sectionId },
        gradeRecord: { isPublished: true },
      },
      select: {
        assignment: {
          select: { maxScore: true, weightPercent: true },
        },
        gradeRecord: {
          select: { finalScore: true },
        },
      },
    });

    const weightedItems = gradedSubmissions
      .filter((s) => s.gradeRecord !== null)
      .map((s) => ({
        finalScore: s.gradeRecord!.finalScore,
        maxScore: s.assignment.maxScore,
        weightPercent: s.assignment.weightPercent,
      }));

    const { finalScore, letterGrade } = computeWeightedCourseFinalScore(
      weightedItems,
      gradingPolicyJson,
    );

    await tx.courseEnrollment.updateMany({
      where: {
        sectionId,
        userId: studentId,
        enrollmentStatus: EnrollmentStatus.ACTIVE,
      },
      data: {
        finalScore,
        letterGrade,
      },
    });
  }

  private async toTicketDto(ticket: {
    id: string;
    ticketCode: string;
    sectionId: string;
    studentId: string;
    student?: { fullName: string; email: string } | null;
    assignmentId: string | null;
    assignment?: { title: string } | null;
    gradeRecordId: string | null;
    type: string;
    status: string;
    reasonMarkdown: string;
    requestedDueDate: Date | null;
    evidenceMinioKey: string | null;
    evidenceSha256: string | null;
    evidenceMimeType: string | null;
    resolutionNote: string | null;
    previousScore: number | null;
    adjustedScore: number | null;
    resolvedAt: Date | null;
    createdAt: Date;
  }): Promise<TicketItemResponseDto> {
    let evidenceDownloadUrl: string | null = null;
    if (ticket.evidenceMinioKey) {
      const signed = await this.storageService
        .createPresignedDownloadUrl(
          LMS_MINIO_BUCKETS.TICKETS,
          ticket.evidenceMinioKey,
          300,
        )
        .catch(() => null);
      evidenceDownloadUrl = signed?.downloadUrl ?? null;
    }

    return {
      id: ticket.id,
      ticketCode: ticket.ticketCode,
      sectionId: ticket.sectionId,
      studentId: ticket.studentId,
      studentName: ticket.student?.fullName ?? null,
      studentEmail: ticket.student?.email ?? null,
      assignmentId: ticket.assignmentId,
      assignmentTitle: ticket.assignment?.title ?? null,
      gradeRecordId: ticket.gradeRecordId,
      type: ticket.type as TicketType,
      status: ticket.status as TicketStatus,
      reasonMarkdown: ticket.reasonMarkdown,
      requestedDueDate: ticket.requestedDueDate?.toISOString() ?? null,
      evidenceMinioKey: ticket.evidenceMinioKey,
      evidenceSha256: ticket.evidenceSha256,
      evidenceMimeType: ticket.evidenceMimeType,
      evidenceDownloadUrl,
      resolutionNote: ticket.resolutionNote,
      previousScore: ticket.previousScore,
      adjustedScore: ticket.adjustedScore,
      resolvedAt: ticket.resolvedAt?.toISOString() ?? null,
      createdAt: ticket.createdAt.toISOString(),
    };
  }
}
