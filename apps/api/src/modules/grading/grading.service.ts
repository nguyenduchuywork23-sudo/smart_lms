import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  AnnotationTargetType,
  EnrollmentStatus,
  GlobalRole,
  SectionRole,
  SubmissionStatus,
} from '@smart-lms/shared';
import { AuditService, RedisService } from '../../common';
import { PrismaService } from '../../prisma';
import {
  BoundingBoxDto,
  CreateInlineAnnotationDto,
  DeleteInlineAnnotationResponseDto,
  DetailedGradeRecordResponseDto,
  GradebookAssignmentColumnDto,
  GradebookStudentRowDto,
  InlineAnnotationResponseDto,
  RubricScoreBreakdownItemDto,
  SectionGradebookResponseDto,
  SubmitRubricGradeDto,
  UpdateInlineAnnotationDto,
} from './dto/grading.dto';
import {
  calculateRubricAndFinalGrade,
  computeWeightedCourseFinalScore,
} from './rubric-grade.calculator';
import { maskStudentSubmissionStatus } from '../submissions/submissions.service';

@Injectable()
export class GradingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
    private readonly auditService: AuditService,
  ) {}

  async createInlineAnnotation(
    sectionId: string,
    attemptId: string,
    authorId: string,
    dto: CreateInlineAnnotationDto,
  ): Promise<InlineAnnotationResponseDto> {
    const attempt = await this.prisma.submissionAttempt.findUnique({
      where: { id: attemptId },
      include: {
        submission: {
          include: {
            assignment: { select: { sectionId: true } },
          },
        },
      },
    });

    if (!attempt || attempt.submission.assignment.sectionId !== sectionId) {
      throw new NotFoundException('ATTEMPT_NOT_FOUND_IN_SECTION');
    }

    if (dto.targetType === AnnotationTargetType.PDF_REGION && !dto.boundingBoxJson) {
      throw new BadRequestException('PDF_REGION annotation requires boundingBoxJson coordinates');
    }
    if (
      dto.targetType === AnnotationTargetType.CODE_LINE &&
      dto.lineStart !== undefined &&
      dto.lineEnd !== undefined &&
      dto.lineEnd < dto.lineStart
    ) {
      throw new BadRequestException('lineEnd must be greater than or equal to lineStart');
    }

    const created = await this.prisma.inlineAnnotation.create({
      data: {
        attemptId,
        authorId,
        targetType: dto.targetType,
        filePath: dto.filePath ?? null,
        pageNumber: dto.pageNumber ?? null,
        lineStart: dto.lineStart ?? null,
        lineEnd: dto.lineEnd ?? null,
        boundingBoxJson: dto.boundingBoxJson
          ? (dto.boundingBoxJson as unknown as Prisma.InputJsonObject)
          : Prisma.JsonNull,
        commentText: dto.commentText.trim(),
        isResolved: false,
      },
      include: {
        author: { select: { fullName: true } },
      },
    });

    await this.redisService.set(`ctx:map:annotationId:${created.id}`, sectionId, 600);

    return this.toAnnotationDto(created);
  }

  async updateInlineAnnotation(
    sectionId: string,
    annotationId: string,
    dto: UpdateInlineAnnotationDto,
  ): Promise<InlineAnnotationResponseDto> {
    const existing = await this.prisma.inlineAnnotation.findUnique({
      where: { id: annotationId },
      include: {
        attempt: {
          include: {
            submission: {
              include: {
                assignment: { select: { sectionId: true } },
              },
            },
          },
        },
      },
    });

    if (!existing || existing.attempt.submission.assignment.sectionId !== sectionId) {
      throw new NotFoundException('ANNOTATION_NOT_FOUND_IN_SECTION');
    }

    const updated = await this.prisma.inlineAnnotation.update({
      where: { id: annotationId },
      data: {
        ...(dto.commentText !== undefined ? { commentText: dto.commentText.trim() } : {}),
        ...(dto.isResolved !== undefined ? { isResolved: dto.isResolved } : {}),
      },
      include: {
        author: { select: { fullName: true } },
      },
    });

    return this.toAnnotationDto(updated);
  }

  async deleteInlineAnnotation(
    sectionId: string,
    annotationId: string,
  ): Promise<DeleteInlineAnnotationResponseDto> {
    const existing = await this.prisma.inlineAnnotation.findUnique({
      where: { id: annotationId },
      include: {
        attempt: {
          include: {
            submission: {
              include: {
                assignment: { select: { sectionId: true } },
              },
            },
          },
        },
      },
    });

    if (!existing || existing.attempt.submission.assignment.sectionId !== sectionId) {
      throw new NotFoundException('ANNOTATION_NOT_FOUND_IN_SECTION');
    }

    await this.prisma.inlineAnnotation.delete({
      where: { id: annotationId },
    });
    await this.redisService.del(`ctx:map:annotationId:${annotationId}`);

    return {
      deleted: true,
      annotationId,
    };
  }

  async submitSubmissionGrade(
    sectionId: string,
    submissionId: string,
    graderId: string,
    dto: SubmitRubricGradeDto,
    ipAddress?: string | null,
    userAgent?: string | null,
  ): Promise<DetailedGradeRecordResponseDto> {
    const submission = await this.prisma.submission.findUnique({
      where: { id: submissionId },
      include: {
        assignment: {
          include: {
            rubric: {
              include: {
                criteria: { orderBy: { orderIndex: 'asc' } },
              },
            },
            section: {
              include: {
                term: { select: { gradingPolicyJson: true } },
              },
            },
          },
        },
        attempts: { orderBy: { attemptNumber: 'desc' }, take: 1 },
        gradeRecord: true,
        peerReviews: {
          where: { status: 'SUBMITTED' },
          select: { totalScore: true },
        },
      },
    });

    if (!submission || submission.assignment.sectionId !== sectionId) {
      throw new NotFoundException('SUBMISSION_NOT_FOUND_IN_SECTION');
    }

    const targetAttemptId = dto.attemptId ?? submission.attempts[0]?.id;
    if (!targetAttemptId) {
      throw new BadRequestException('NO_SUBMISSION_ATTEMPT_AVAILABLE_TO_GRADE');
    }

    const targetAttempt = await this.prisma.submissionAttempt.findUnique({
      where: { id: targetAttemptId },
      select: { id: true, submissionId: true, latePenalty: true },
    });
    if (!targetAttempt || targetAttempt.submissionId !== submissionId) {
      throw new BadRequestException('ATTEMPT_DOES_NOT_BELONG_TO_SUBMISSION');
    }

    const validPeerScores = submission.peerReviews
      .map((pr) => pr.totalScore)
      .filter((s): s is number => typeof s === 'number' && Number.isFinite(s));

    const peerReviewScoreAvg =
      validPeerScores.length > 0
        ? Number(
            (
              validPeerScores.reduce((acc, s) => acc + s, 0) / validPeerScores.length
            ).toFixed(2),
          )
        : (submission.gradeRecord?.peerReviewScoreAvg ?? null);

    const breakdownInput = dto.rubricBreakdown ?? dto.rubricBreakdownJson ?? null;

    const calculated = calculateRubricAndFinalGrade({
      assignmentMaxScore: submission.assignment.maxScore,
      criteria:
        submission.assignment.rubric?.criteria.map((c) => ({
          id: c.id,
          title: c.title,
          maxPoints: c.maxPoints,
        })) ?? [],
      rubricBreakdown: breakdownInput,
      explicitRawScore: dto.rawScore ?? null,
      latePenaltyPercent: targetAttempt.latePenalty,
      peerReviewScoreAvg,
    });

    const beforeJson = submission.gradeRecord
      ? {
          rawScore: submission.gradeRecord.rawScore,
          latePenaltyApplied: submission.gradeRecord.latePenaltyApplied,
          finalScore: submission.gradeRecord.finalScore,
          isPublished: submission.gradeRecord.isPublished,
        }
      : null;

    const saved = await this.prisma.$transaction(async (tx) => {
      const upserted = await tx.gradeRecord.upsert({
        where: { submissionId },
        create: {
          submissionId,
          attemptId: targetAttemptId,
          graderId,
          rubricBreakdownJson: calculated.normalizedBreakdown
            ? (calculated.normalizedBreakdown as unknown as Prisma.InputJsonArray)
            : Prisma.JsonNull,
          rawScore: calculated.rawScore,
          latePenaltyApplied: calculated.latePenaltyApplied,
          peerReviewScoreAvg: calculated.peerReviewScoreAvg,
          finalScore: calculated.finalScore,
          feedbackMarkdown: dto.feedbackMarkdown ?? null,
          isPublished: dto.isPublished ?? true,
        },
        update: {
          attemptId: targetAttemptId,
          graderId,
          ...(calculated.normalizedBreakdown !== null
            ? {
                rubricBreakdownJson:
                  calculated.normalizedBreakdown as unknown as Prisma.InputJsonArray,
              }
            : {}),
          rawScore: calculated.rawScore,
          latePenaltyApplied: calculated.latePenaltyApplied,
          peerReviewScoreAvg: calculated.peerReviewScoreAvg,
          finalScore: calculated.finalScore,
          ...(dto.feedbackMarkdown !== undefined
            ? { feedbackMarkdown: dto.feedbackMarkdown }
            : {}),
          isPublished: dto.isPublished ?? true,
          gradedAt: new Date(),
        },
      });

      await tx.submission.update({
        where: { id: submissionId },
        data: { status: SubmissionStatus.GRADED },
      });

      if (submission.assignment.rubric && !submission.assignment.rubric.isLocked) {
        await tx.rubric.update({
          where: { id: submission.assignment.rubric.id },
          data: { isLocked: true },
        });
      }

      await this.refreshStudentCourseEnrollmentScore(
        tx,
        sectionId,
        submission.studentId,
        submission.assignment.section.term.gradingPolicyJson,
      );

      await this.auditService.record(
        {
          actorId: graderId,
          actorRole: GlobalRole.TEACHER,
          action: 'GRADE_UPDATED',
          targetEntity: 'GradeRecord',
          targetId: upserted.id,
          beforeJson,
          afterJson: {
            submissionId,
            attemptId: targetAttemptId,
            rawScore: upserted.rawScore,
            latePenaltyApplied: upserted.latePenaltyApplied,
            finalScore: upserted.finalScore,
            isPublished: upserted.isPublished,
          },
          ipAddress: ipAddress ?? null,
          userAgent: userAgent ?? null,
        },
        tx,
      );

      return upserted;
    });

    return this.toDetailedGradeDto(saved);
  }

  async recalculateStudentEnrollmentFinalScore(
    sectionId: string,
    studentId: string,
  ): Promise<void> {
    const section = await this.prisma.courseSection.findUnique({
      where: { id: sectionId },
      select: {
        term: { select: { gradingPolicyJson: true } },
      },
    });

    await this.prisma.$transaction(async (tx) => {
      await this.refreshStudentCourseEnrollmentScore(
        tx,
        sectionId,
        studentId,
        section?.term.gradingPolicyJson,
      );
    });
  }

  async getSectionGradebook(
    sectionId: string,
    viewerUserId: string,
    viewerSectionRole: SectionRole,
    format?: string,
  ): Promise<SectionGradebookResponseDto> {
    const isStudent = viewerSectionRole === SectionRole.STUDENT;

    const section = await this.prisma.courseSection.findUnique({
      where: { id: sectionId },
      select: {
        id: true,
        sectionCode: true,
        term: {
          select: { gradingPolicyJson: true },
        },
        assignments: {
          where: isStudent ? { isPublished: true } : undefined,
          orderBy: { dueDate: 'asc' },
          select: {
            id: true,
            title: true,
            maxScore: true,
            weightPercent: true,
          },
        },
      },
    });

    if (!section) {
      throw new NotFoundException('COURSE_SECTION_NOT_FOUND');
    }

    const [enrollments, submissions] = await Promise.all([
      this.prisma.courseEnrollment.findMany({
        where: {
          sectionId,
          sectionRole: SectionRole.STUDENT,
          enrollmentStatus: EnrollmentStatus.ACTIVE,
          ...(isStudent ? { userId: viewerUserId } : {}),
        },
        include: {
          user: {
            select: {
              id: true,
              fullName: true,
              email: true,
              institutionalCode: true,
            },
          },
        },
        orderBy: { user: { fullName: 'asc' } },
      }),
      this.prisma.submission.findMany({
        where: {
          assignment: { sectionId },
          ...(isStudent ? { studentId: viewerUserId } : {}),
        },
        include: {
          gradeRecord: true,
          attempts: {
            orderBy: { attemptNumber: 'desc' },
            take: 1,
            select: { isLate: true },
          },
        },
      }),
    ]);

    const subMap = new Map<string, (typeof submissions)[number]>();
    for (const sub of submissions) {
      subMap.set(`${sub.studentId}:${sub.assignmentId}`, sub);
    }

    const assignmentCols: GradebookAssignmentColumnDto[] = section.assignments.map((a) => ({
      assignmentId: a.id,
      title: a.title,
      maxScore: a.maxScore,
      weightPercent: a.weightPercent,
    }));

    const rows: GradebookStudentRowDto[] = enrollments.map((enroll) => {
      const publishedWeightedItems: Array<{
        finalScore: number;
        maxScore: number;
        weightPercent: number;
      }> = [];

      const grades = section.assignments.map((asgn) => {
        const sub = subMap.get(`${enroll.user.id}:${asgn.id}`);
        const gr = sub?.gradeRecord ?? null;
        const isGradePublished = Boolean(gr?.isPublished);
        const visibleToViewer = !isStudent || isGradePublished;

        if (gr && isGradePublished) {
          publishedWeightedItems.push({
            finalScore: gr.finalScore,
            maxScore: asgn.maxScore,
            weightPercent: asgn.weightPercent,
          });
        }

        const cellStatus = sub
          ? isStudent
            ? maskStudentSubmissionStatus({
                status: sub.status as SubmissionStatus,
                isGradePublished,
                latestAttemptIsLate: Boolean(sub.attempts[0]?.isLate),
                hasAttempts: sub.latestAttemptNumber > 0 || sub.attempts.length > 0,
              })
            : sub.status
          : null;

        return {
          assignmentId: asgn.id,
          submissionId: sub?.id ?? null,
          status: cellStatus,
          rawScore: gr && visibleToViewer ? gr.rawScore : null,
          latePenaltyApplied: gr && visibleToViewer ? gr.latePenaltyApplied : null,
          peerReviewScoreAvg: gr && visibleToViewer ? gr.peerReviewScoreAvg : null,
          finalScore: gr && visibleToViewer ? gr.finalScore : null,
          isPublished: isGradePublished,
        };
      });

      const publishedRollup = computeWeightedCourseFinalScore(
        publishedWeightedItems,
        section.term?.gradingPolicyJson,
      );

      return {
        studentId: enroll.user.id,
        fullName: enroll.user.fullName,
        email: enroll.user.email,
        institutionalCode: enroll.user.institutionalCode,
        attendanceRate: enroll.attendanceRate,
        courseFinalScore: isStudent ? publishedRollup.finalScore : enroll.finalScore,
        letterGrade: isStudent ? publishedRollup.letterGrade : enroll.letterGrade,
        grades,
      };
    });

    let csv: string | null = null;
    if (format?.toLowerCase() === 'csv') {
      const headers = [
        'Student Name',
        'Email',
        'Code',
        'Attendance %',
        ...assignmentCols.map((c) => `${c.title} (/${c.maxScore})`),
        'Final Score %',
        'Letter Grade',
      ];
      const escapeCsv = (val: string | number | null | undefined): string => {
        const str = val === null || val === undefined ? '' : String(val);
        return str.includes(',') || str.includes('"')
          ? `"${str.replace(/"/g, '""')}"`
          : str;
      };

      const csvLines = [headers.map(escapeCsv).join(',')];
      for (const row of rows) {
        csvLines.push(
          [
            row.fullName,
            row.email,
            row.institutionalCode ?? '',
            row.attendanceRate,
            ...row.grades.map((g) => g.finalScore ?? ''),
            row.courseFinalScore ?? '',
            row.letterGrade ?? '',
          ]
            .map(escapeCsv)
            .join(','),
        );
      }
      csv = csvLines.join('\n');
    }

    return {
      sectionId: section.id,
      sectionCode: section.sectionCode,
      assignments: assignmentCols,
      rows,
      csv,
    };
  }

  private async refreshStudentCourseEnrollmentScore(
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
          select: {
            maxScore: true,
            weightPercent: true,
          },
        },
        gradeRecord: {
          select: {
            finalScore: true,
          },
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

  private toAnnotationDto(ann: {
    id: string;
    attemptId: string;
    authorId: string;
    author?: { fullName: string } | null;
    targetType: string;
    filePath: string | null;
    pageNumber: number | null;
    lineStart: number | null;
    lineEnd: number | null;
    boundingBoxJson: Prisma.JsonValue;
    commentText: string;
    isResolved: boolean;
    createdAt: Date;
    updatedAt: Date;
  }): InlineAnnotationResponseDto {
    let box: BoundingBoxDto | null = null;
    if (
      ann.boundingBoxJson &&
      typeof ann.boundingBoxJson === 'object' &&
      !Array.isArray(ann.boundingBoxJson)
    ) {
      const rec = ann.boundingBoxJson as Prisma.JsonObject;
      if (
        typeof rec.x === 'number' &&
        typeof rec.y === 'number' &&
        typeof rec.width === 'number' &&
        typeof rec.height === 'number'
      ) {
        box = {
          x: rec.x,
          y: rec.y,
          width: rec.width,
          height: rec.height,
        };
      }
    }

    return {
      id: ann.id,
      attemptId: ann.attemptId,
      authorId: ann.authorId,
      authorName: ann.author?.fullName ?? null,
      targetType: ann.targetType as AnnotationTargetType,
      filePath: ann.filePath,
      pageNumber: ann.pageNumber,
      lineStart: ann.lineStart,
      lineEnd: ann.lineEnd,
      boundingBoxJson: box,
      commentText: ann.commentText,
      isResolved: ann.isResolved,
      createdAt: ann.createdAt.toISOString(),
      updatedAt: ann.updatedAt.toISOString(),
    };
  }

  private toDetailedGradeDto(gr: {
    id: string;
    submissionId: string;
    attemptId: string;
    graderId: string | null;
    rubricBreakdownJson: Prisma.JsonValue;
    rawScore: number;
    latePenaltyApplied: number;
    peerReviewScoreAvg: number | null;
    finalScore: number;
    feedbackMarkdown: string | null;
    isPublished: boolean;
    gradedAt: Date;
    updatedAt: Date;
  }): DetailedGradeRecordResponseDto {
    const breakdown: RubricScoreBreakdownItemDto[] | null = Array.isArray(
      gr.rubricBreakdownJson,
    )
      ? gr.rubricBreakdownJson
          .filter(
            (item): item is Prisma.JsonObject =>
              Boolean(item && typeof item === 'object' && !Array.isArray(item)),
          )
          .filter((rec) => typeof rec.criterionId === 'string')
          .map((rec) => ({
            criterionId: rec.criterionId as string,
            ...(typeof rec.levelId === 'string' ? { levelId: rec.levelId } : {}),
            pointsAwarded: typeof rec.pointsAwarded === 'number' ? rec.pointsAwarded : 0,
            ...(typeof rec.comment === 'string' ? { comment: rec.comment } : {}),
          }))
      : null;

    return {
      id: gr.id,
      submissionId: gr.submissionId,
      attemptId: gr.attemptId,
      graderId: gr.graderId,
      rawScore: gr.rawScore,
      latePenaltyApplied: gr.latePenaltyApplied,
      peerReviewScoreAvg: gr.peerReviewScoreAvg,
      finalScore: gr.finalScore,
      feedbackMarkdown: gr.feedbackMarkdown,
      rubricBreakdownJson: breakdown,
      isPublished: gr.isPublished,
      gradedAt: gr.gradedAt.toISOString(),
      updatedAt: gr.updatedAt.toISOString(),
    };
  }
}
