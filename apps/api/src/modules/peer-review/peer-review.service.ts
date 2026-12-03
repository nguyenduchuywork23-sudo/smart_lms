import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  GlobalRole,
  LMS_MINIO_BUCKETS,
  PeerReviewStatus,
  SubmissionMode,
  SubmissionStatus,
} from '@smart-lms/shared';
import { AuditService, RedisService } from '../../common';
import { PrismaService } from '../../prisma';
import { RubricLevelDto, RubricResponseDto } from '../assignments/dto/assignments.dto';
import { RubricScoreBreakdownItemDto } from '../grading/dto/grading.dto';
import { calculateRubricAndFinalGrade } from '../grading/rubric-grade.calculator';
import { StorageService } from '../storage/storage.service';
import {
  AssignedPeerReviewItemDto,
  DispatchPeerReviewsRequestDto,
  DispatchPeerReviewsResponseDto,
  SubmitPeerReviewDto,
  SubmitPeerReviewResponseDto,
} from './dto/peer-review.dto';
import { buildDoubleBlindPeerReviewPairs } from './peer-review-matcher.util';

@Injectable()
export class PeerReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
    private readonly auditService: AuditService,
    private readonly storageService: StorageService,
  ) {}

  async dispatchAssignmentPeerReviews(
    sectionId: string,
    assignmentId: string,
    actorId?: string | null,
    dto?: DispatchPeerReviewsRequestDto,
  ): Promise<DispatchPeerReviewsResponseDto> {
    const assignment = await this.prisma.assignment.findUnique({
      where: { id: assignmentId },
      select: {
        id: true,
        sectionId: true,
        peerReviewsPerStudent: true,
      },
    });

    if (!assignment || assignment.sectionId !== sectionId) {
      throw new NotFoundException('ASSIGNMENT_NOT_FOUND_IN_SECTION');
    }

    const eligibleSubmissions = await this.prisma.submission.findMany({
      where: {
        assignmentId,
        latestAttemptNumber: { gt: 0 },
        status: {
          in: [
            SubmissionStatus.SUBMITTED,
            SubmissionStatus.LATE_SUBMITTED,
            SubmissionStatus.GRADING,
            SubmissionStatus.GRADED,
          ],
        },
      },
      select: {
        id: true,
        studentId: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    const reviewsPerStudent =
      dto?.reviewsPerStudent ?? assignment.peerReviewsPerStudent ?? 2;

    const pairs = buildDoubleBlindPeerReviewPairs(
      eligibleSubmissions.map((s) => ({
        submissionId: s.id,
        studentId: s.studentId,
      })),
      reviewsPerStudent,
    );

    let createdCount = 0;
    if (pairs.length > 0) {
      const inserted = await this.prisma.peerReviewAssignment.createMany({
        data: pairs.map((p) => ({
          assignmentId,
          submissionId: p.submissionId,
          reviewerStudentId: p.reviewerStudentId,
          anonymousAlias: p.anonymousAlias,
          status: PeerReviewStatus.ASSIGNED,
        })),
        skipDuplicates: true,
      });
      createdCount = inserted.count;
    }

    const allAssigned = await this.prisma.peerReviewAssignment.findMany({
      where: { assignmentId },
      select: { id: true },
    });

    await Promise.all(
      allAssigned.map((row) =>
        this.redisService.set(`ctx:map:peerReviewId:${row.id}`, sectionId, 600),
      ),
    );

    if (actorId) {
      await this.auditService
        .record({
          actorId,
          actorRole: GlobalRole.TEACHER,
          action: 'PEER_REVIEWS_DISPATCHED',
          targetEntity: 'Assignment',
          targetId: assignmentId,
          afterJson: {
            eligibleSubmissionsCount: eligibleSubmissions.length,
            createdAssignmentsCount: createdCount,
            totalActiveAssignmentsCount: allAssigned.length,
          },
        })
        .catch(() => undefined);
    }

    return {
      assignmentId,
      eligibleSubmissionsCount: eligibleSubmissions.length,
      createdAssignmentsCount: createdCount,
      totalActiveAssignmentsCount: allAssigned.length,
    };
  }

  /**
   * Lists anonymized peer submissions assigned to `reviewerStudentId`.
   * STRICT DOUBLE-BLIND REDACTION: `authorId`, `studentId`, `fullName`, `email`,
   * `institutionalCode`, `giteaRepoOwner`, and `submissionId` are never exposed!
   */
  async listAssignedPeerReviewsForStudent(
    sectionId: string,
    assignmentId: string,
    reviewerStudentId: string,
  ): Promise<AssignedPeerReviewItemDto[]> {
    const assignment = await this.prisma.assignment.findUnique({
      where: { id: assignmentId },
      include: {
        rubric: {
          include: {
            criteria: { orderBy: { orderIndex: 'asc' } },
          },
        },
      },
    });

    if (!assignment || assignment.sectionId !== sectionId) {
      throw new NotFoundException('ASSIGNMENT_NOT_FOUND_IN_SECTION');
    }

    const assignedRows = await this.prisma.peerReviewAssignment.findMany({
      where: {
        assignmentId,
        reviewerStudentId,
      },
      include: {
        submission: {
          include: {
            attempts: {
              orderBy: { attemptNumber: 'desc' },
              take: 1,
            },
          },
        },
      },
      orderBy: { assignedAt: 'asc' },
    });

    const rubricDto = assignment.rubric ? this.mapRubric(assignment.rubric) : null;

    const results: AssignedPeerReviewItemDto[] = [];
    for (let index = 0; index < assignedRows.length; index += 1) {
      const row = assignedRows[index];
      const latestAttempt = row.submission.attempts[0] ?? null;

      let downloadUrl: string | null = null;
      if (latestAttempt?.minioKey) {
        const signed = await this.storageService.createPresignedDownloadUrl(
          LMS_MINIO_BUCKETS.SUBMISSIONS,
          latestAttempt.minioKey,
          300,
        );
        downloadUrl = signed.downloadUrl;
      }

      const parsedScores: RubricScoreBreakdownItemDto[] | null = Array.isArray(
        row.rubricScoresJson,
      )
        ? row.rubricScoresJson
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

      results.push({
        peerReviewId: row.id,
        assignmentId: row.assignmentId,
        myAnonymousAlias: row.anonymousAlias,
        status: row.status as PeerReviewStatus,
        assignedAt: row.assignedAt.toISOString(),
        submittedAt: row.submittedAt?.toISOString() ?? null,
        totalScore: row.totalScore,
        feedbackMarkdown: row.feedbackMarkdown,
        rubricScoresJson: parsedScores,
        rubric: rubricDto,
        artifact: latestAttempt
          ? {
              anonymousSubmissionLabel: `Peer Submission #${index + 1}`,
              mode: latestAttempt.mode as SubmissionMode,
              richTextContent: latestAttempt.richTextContent,
              fileName: latestAttempt.fileName
                ? `peer-artifact-${index + 1}.${latestAttempt.fileName.split('.').pop() ?? 'bin'}`
                : null,
              mimeType: latestAttempt.mimeType,
              fileSize: latestAttempt.fileSize,
              downloadUrl,
              submittedAt: latestAttempt.submittedAt.toISOString(),
            }
          : null,
      });
    }

    return results;
  }

  async submitPeerReviewEvaluation(
    sectionId: string,
    peerReviewId: string,
    reviewerStudentId: string,
    dto: SubmitPeerReviewDto,
  ): Promise<SubmitPeerReviewResponseDto> {
    const pr = await this.prisma.peerReviewAssignment.findUnique({
      where: { id: peerReviewId },
      include: {
        assignment: {
          include: {
            rubric: {
              include: {
                criteria: { orderBy: { orderIndex: 'asc' } },
              },
            },
          },
        },
      },
    });

    if (!pr || pr.assignment.sectionId !== sectionId) {
      throw new NotFoundException('PEER_REVIEW_ASSIGNMENT_NOT_FOUND');
    }

    if (pr.reviewerStudentId !== reviewerStudentId) {
      throw new ConflictException('HORIZONTAL_PEER_REVIEW_OWNERSHIP_MISMATCH');
    }

    const calculated = calculateRubricAndFinalGrade({
      assignmentMaxScore: pr.assignment.maxScore,
      criteria:
        pr.assignment.rubric?.criteria.map((c) => ({
          id: c.id,
          title: c.title,
          maxPoints: c.maxPoints,
        })) ?? [],
      rubricBreakdown: dto.rubricScores ?? null,
      explicitRawScore: dto.totalScore ?? null,
      latePenaltyPercent: 0,
    });

    if (calculated.rawScore < 0 || calculated.rawScore > pr.assignment.maxScore + 0.01) {
      throw new BadRequestException('Peer review totalScore out of bounds');
    }

    const now = new Date();

    const updated = await this.prisma.$transaction(async (tx) => {
      const savedPr = await tx.peerReviewAssignment.update({
        where: { id: peerReviewId },
        data: {
          rubricScoresJson: calculated.normalizedBreakdown
            ? (calculated.normalizedBreakdown as unknown as Prisma.InputJsonArray)
            : Prisma.JsonNull,
          totalScore: calculated.rawScore,
          feedbackMarkdown: dto.feedbackMarkdown.trim(),
          status: PeerReviewStatus.SUBMITTED,
          submittedAt: now,
        },
      });

      const submittedPeers = await tx.peerReviewAssignment.findMany({
        where: {
          submissionId: pr.submissionId,
          status: PeerReviewStatus.SUBMITTED,
        },
        select: { totalScore: true },
      });

      const validScores = submittedPeers
        .map((p) => p.totalScore)
        .filter((s): s is number => typeof s === 'number' && Number.isFinite(s));

      if (validScores.length > 0) {
        const avg = Number(
          (validScores.reduce((acc, s) => acc + s, 0) / validScores.length).toFixed(2),
        );
        await tx.gradeRecord.updateMany({
          where: { submissionId: pr.submissionId },
          data: { peerReviewScoreAvg: avg },
        });
      }

      return savedPr;
    });

    return {
      peerReviewId: updated.id,
      status: updated.status as PeerReviewStatus,
      anonymousAlias: updated.anonymousAlias,
      totalScore: updated.totalScore ?? calculated.rawScore,
      feedbackMarkdown: updated.feedbackMarkdown ?? dto.feedbackMarkdown.trim(),
      submittedAt: (updated.submittedAt ?? now).toISOString(),
    };
  }

  private mapRubric(rubric: {
    id: string;
    assignmentId: string;
    title: string;
    totalPoints: number;
    isLocked: boolean;
    criteria: Array<{
      id: string;
      title: string;
      description: string | null;
      maxPoints: number;
      orderIndex: number;
      levelsJson: Prisma.JsonValue;
    }>;
  }): RubricResponseDto {
    return {
      id: rubric.id,
      assignmentId: rubric.assignmentId,
      title: rubric.title,
      totalPoints: rubric.totalPoints,
      isLocked: rubric.isLocked,
      criteria: rubric.criteria.map((c) => ({
        id: c.id,
        title: c.title,
        description: c.description,
        maxPoints: c.maxPoints,
        orderIndex: c.orderIndex,
        levels: Array.isArray(c.levelsJson)
          ? c.levelsJson
              .filter(
                (item): item is Prisma.JsonObject =>
                  Boolean(item && typeof item === 'object' && !Array.isArray(item)),
              )
              .map(
                (rec): RubricLevelDto => ({
                  id: typeof rec.id === 'string' ? rec.id : 'lvl',
                  label: typeof rec.label === 'string' ? rec.label : 'Level',
                  points: typeof rec.points === 'number' ? rec.points : 0,
                  description: typeof rec.description === 'string' ? rec.description : '',
                }),
              )
          : [],
      })),
    };
  }
}
