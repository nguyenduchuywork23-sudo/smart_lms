import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import {
  AcademicWorkflowJobPayload,
  AcademicWorkflowJobPayloadSchema,
  AcademicWorkflowJobResult,
  AcademicWorkflowType,
  EnrollmentStatus,
  GlobalRole,
  LMS_MINIO_BUCKETS,
  PeerReviewStatus,
  SectionRole,
  SubmissionStatus,
} from '@smart-lms/shared';
import { buildDoubleBlindPeerReviewPairs } from '../../modules/peer-review/peer-review-matcher.util';
import { StorageService } from '../../modules/storage/storage.service';
import { PrismaService } from '../../prisma';
import {
  LMS_BULLMQ_CONFIG_KEY,
  QUEUE_CONCURRENCY,
  QUEUE_NAMES,
} from '../queues.constants';

interface SyntheticProbePayload {
  readonly healthProbe?: boolean;
  readonly testProbe?: boolean;
  readonly simulateFailure?: boolean;
  readonly failOnFirstAttempt?: boolean;
}

export interface AtRiskEvaluationStudentInput {
  readonly studentId: string;
  readonly enrolledAt: Date;
  readonly lastHeartbeatAt: Date | null;
}

export interface AtRiskEvaluationAssignmentInput {
  readonly assignmentId: string;
  readonly title: string;
  readonly dueDate: Date;
}

export interface AtRiskEvaluationSubmissionInput {
  readonly assignmentId: string;
  readonly studentId: string;
  readonly latestAttemptNumber: number;
  readonly effectiveDueDate: Date | null;
}

export interface AtRiskStudentFinding {
  readonly studentId: string;
  readonly dedupeKey: string;
  readonly inactiveDays: number;
  readonly reasons: string[];
}

/**
 * Pure deterministic At-Risk Learner evaluator (US-030):
 * Flags enrolled students when:
 * 1) `now - (lastHeartbeatAt ?? enrolledAt) >= atRiskThresholdDays`, OR
 * 2) Unsubmitted published assignment (`latestAttemptNumber === 0`) has `0 < (effectiveDueDate ?? dueDate) - now <= 24h`.
 */
export function evaluateAtRiskStudentsForSection(params: {
  readonly sectionId: string;
  readonly atRiskThresholdDays: number;
  readonly now: Date;
  readonly students: readonly AtRiskEvaluationStudentInput[];
  readonly publishedAssignments: readonly AtRiskEvaluationAssignmentInput[];
  readonly submissions: readonly AtRiskEvaluationSubmissionInput[];
}): AtRiskStudentFinding[] {
  const {
    sectionId,
    atRiskThresholdDays,
    now,
    students,
    publishedAssignments,
    submissions,
  } = params;

  const nowMs = now.getTime();
  const thresholdMs = Math.max(1, atRiskThresholdDays) * 86_400_000;
  const dateBucket = now.toISOString().slice(0, 10);

  const subMap = new Map<string, AtRiskEvaluationSubmissionInput>();
  for (const s of submissions) {
    subMap.set(`${s.studentId}:${s.assignmentId}`, s);
  }

  const seenStudentIds = new Set<string>();
  const findings: AtRiskStudentFinding[] = [];

  for (const stu of students) {
    if (seenStudentIds.has(stu.studentId)) {
      continue;
    }
    seenStudentIds.add(stu.studentId);

    const reasons: string[] = [];
    const lastActiveMs = (stu.lastHeartbeatAt ?? stu.enrolledAt).getTime();
    const inactiveMs = Math.max(0, nowMs - lastActiveMs);
    const inactiveDays = Math.floor(inactiveMs / 86_400_000);

    if (inactiveMs >= thresholdMs) {
      reasons.push(`INACTIVE_${inactiveDays}D`);
    }

    for (const asgn of publishedAssignments) {
      const sub = subMap.get(`${stu.studentId}:${asgn.assignmentId}`);
      if (sub && sub.latestAttemptNumber > 0) {
        continue;
      }
      const personalDueMs = (sub?.effectiveDueDate ?? asgn.dueDate).getTime();
      const remainingMs = personalDueMs - nowMs;
      if (remainingMs > 0 && remainingMs <= 86_400_000) {
        reasons.push(`DEADLINE_UNDER_24H:${asgn.assignmentId}`);
      }
    }

    if (reasons.length > 0) {
      findings.push({
        studentId: stu.studentId,
        dedupeKey: `atrisk-${sectionId}-${stu.studentId}-${dateBucket}`,
        inactiveDays,
        reasons,
      });
    }
  }

  return findings;
}

@Processor(
  { name: QUEUE_NAMES.ACADEMIC_WORKFLOWS, configKey: LMS_BULLMQ_CONFIG_KEY },
  { concurrency: QUEUE_CONCURRENCY[QUEUE_NAMES.ACADEMIC_WORKFLOWS] },
)
export class AcademicWorkflowsProcessor extends WorkerHost {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storageService: StorageService,
  ) {
    super();
  }

  async process(
    job: Job<AcademicWorkflowJobPayload | SyntheticProbePayload>,
  ): Promise<AcademicWorkflowJobResult | { readonly probe: string }> {
    const rawData = (job.data ?? {}) as Record<string, unknown>;

    if (rawData.simulateFailure === true) {
      throw new Error('Simulated academic-workflows failure');
    }
    if (rawData.failOnFirstAttempt === true && job.attemptsMade < 1) {
      throw new Error('Simulated transient academic-workflows failure');
    }
    if (
      job.name === 'health-probe' ||
      rawData.healthProbe === true ||
      rawData.testProbe === true
    ) {
      return { probe: 'ok' };
    }

    const normalizedInput =
      typeof rawData.workflowType === 'string'
        ? rawData
        : job.name.toLowerCase().includes('backup')
          ? {
              workflowType: AcademicWorkflowType.SYSTEM_BACKUP_SNAPSHOT,
              requestedByUserId:
                typeof rawData.requestedByUserId === 'string'
                  ? rawData.requestedByUserId
                  : typeof rawData.actorId === 'string'
                    ? rawData.actorId
                    : undefined,
              targetBucket:
                typeof rawData.targetBucket === 'string' ? rawData.targetBucket : undefined,
              triggeredAtIso: new Date().toISOString(),
            }
          : rawData;

    const payload = AcademicWorkflowJobPayloadSchema.parse(normalizedInput);

    switch (payload.workflowType) {
      case AcademicWorkflowType.PEER_REVIEW_DISPATCH:
        return this.handlePeerReviewDispatch(
          payload.assignmentId,
          payload.reviewsPerStudent,
        );
      case AcademicWorkflowType.AT_RISK_SCAN:
        return this.handleAtRiskScan(payload.sectionId);
      case AcademicWorkflowType.DEADLINE_NUDGE:
        return this.handleDeadlineNudge(payload.sectionId, payload.assignmentId);
      case AcademicWorkflowType.SYSTEM_BACKUP_SNAPSHOT:
        return this.handleSystemBackupSnapshot(
          payload.requestedByUserId,
          payload.targetBucket,
        );
    }
  }

  private async handlePeerReviewDispatch(
    assignmentId: string,
    reviewsPerStudent: number,
  ): Promise<AcademicWorkflowJobResult> {
    const submissions = await this.prisma.submission.findMany({
      where: {
        assignmentId,
        status: {
          in: [
            SubmissionStatus.SUBMITTED,
            SubmissionStatus.LATE_SUBMITTED,
            SubmissionStatus.GRADED,
          ],
        },
      },
      select: { id: true, studentId: true },
      orderBy: { createdAt: 'asc' },
    });

    if (submissions.length < 2) {
      return {
        workflowType: AcademicWorkflowType.PEER_REVIEW_DISPATCH,
        processedCount: 0,
        summary: 'Insufficient submissions (< 2) for double-blind peer review pairing',
      };
    }

    const pairs = buildDoubleBlindPeerReviewPairs(
      submissions.map((s) => ({ submissionId: s.id, studentId: s.studentId })),
      reviewsPerStudent,
    );

    const created = await this.prisma.peerReviewAssignment.createMany({
      data: pairs.map((p) => ({
        assignmentId,
        submissionId: p.submissionId,
        reviewerStudentId: p.reviewerStudentId,
        anonymousAlias: p.anonymousAlias,
        status: PeerReviewStatus.ASSIGNED,
      })),
      skipDuplicates: true,
    });

    return {
      workflowType: AcademicWorkflowType.PEER_REVIEW_DISPATCH,
      processedCount: created.count,
      summary: `Dispatched ${created.count} anonymized peer review assignments`,
    };
  }

  private async handleAtRiskScan(sectionId?: string): Promise<AcademicWorkflowJobResult> {
    const now = new Date();
    const sections = await this.prisma.courseSection.findMany({
      where: sectionId ? { id: sectionId } : {},
      select: {
        id: true,
        atRiskThresholdDays: true,
        enrollments: {
          where: {
            sectionRole: SectionRole.STUDENT,
            enrollmentStatus: EnrollmentStatus.ACTIVE,
          },
          select: { userId: true, enrolledAt: true },
        },
        assignments: {
          where: { isPublished: true },
          select: {
            id: true,
            title: true,
            dueDate: true,
            hardCutOffDate: true,
            peerReviewEnabled: true,
            peerReviewsPerStudent: true,
          },
        },
      },
    });

    let flaggedCount = 0;

    for (const section of sections) {
      const [telemetryRows, submissionRows] = await Promise.all([
        this.prisma.learningTelemetry
          ? this.prisma.learningTelemetry.findMany({
              where: { sectionId: section.id },
              select: { studentId: true, lastHeartbeatAt: true },
            })
          : Promise.resolve([]),
        this.prisma.submission
          ? this.prisma.submission.findMany({
              where: { assignment: { sectionId: section.id } },
              select: {
                assignmentId: true,
                studentId: true,
                latestAttemptNumber: true,
                effectiveDueDate: true,
              },
            })
          : Promise.resolve([]),
      ]);

      const latestHeartbeatMap = new Map<string, Date>();
      for (const t of telemetryRows) {
        const cur = latestHeartbeatMap.get(t.studentId);
        if (!cur || t.lastHeartbeatAt > cur) {
          latestHeartbeatMap.set(t.studentId, t.lastHeartbeatAt);
        }
      }

      const findings = evaluateAtRiskStudentsForSection({
        sectionId: section.id,
        atRiskThresholdDays: section.atRiskThresholdDays,
        now,
        students: section.enrollments.map((e) => ({
          studentId: e.userId,
          enrolledAt: e.enrolledAt ?? new Date(0),
          lastHeartbeatAt: latestHeartbeatMap.get(e.userId) ?? null,
        })),
        publishedAssignments: (section.assignments ?? []).map((a) => ({
          assignmentId: a.id,
          title: a.title,
          dueDate: a.dueDate,
        })),
        submissions: submissionRows,
      });

      flaggedCount += findings.length;

      // Auto-dispatch peer reviews for past-cutoff assignments with peerReviewEnabled === true
      for (const asgn of section.assignments ?? []) {
        if (asgn.peerReviewEnabled && asgn.hardCutOffDate <= now) {
          const existingCount = await this.prisma.peerReviewAssignment
            .count({ where: { assignmentId: asgn.id } })
            .catch(() => 0);
          if (existingCount === 0) {
            await this.handlePeerReviewDispatch(
              asgn.id,
              asgn.peerReviewsPerStudent ?? 2,
            ).catch(() => undefined);
          }
        }
      }
    }

    return {
      workflowType: AcademicWorkflowType.AT_RISK_SCAN,
      processedCount: flaggedCount,
      summary: `Evaluated ${sections.length} section(s); identified ${flaggedCount} at-risk learner(s)`,
    };
  }

  private async handleDeadlineNudge(
    sectionId: string,
    assignmentId: string,
  ): Promise<AcademicWorkflowJobResult> {
    const [enrollments, submittedRows] = await Promise.all([
      this.prisma.courseEnrollment.findMany({
        where: {
          sectionId,
          sectionRole: SectionRole.STUDENT,
          enrollmentStatus: EnrollmentStatus.ACTIVE,
        },
        select: { userId: true },
      }),
      this.prisma.submission.findMany({
        where: {
          assignmentId,
          latestAttemptNumber: { gt: 0 },
        },
        select: { studentId: true },
      }),
    ]);

    const submittedSet = new Set(submittedRows.map((s) => s.studentId));
    const pendingStudents = enrollments.filter((e) => !submittedSet.has(e.userId));

    return {
      workflowType: AcademicWorkflowType.DEADLINE_NUDGE,
      processedCount: pendingStudents.length,
      summary: `Prepared ${pendingStudents.length} upcoming deadline reminder(s)`,
    };
  }

  private async handleSystemBackupSnapshot(
    requestedByUserId?: string,
    targetBucket?: string,
  ): Promise<AcademicWorkflowJobResult> {
    const [settings, terms, departments, courses, sections] = await Promise.all([
      this.prisma.systemSetting.findMany({ orderBy: { key: 'asc' } }),
      this.prisma.academicTerm.findMany({ orderBy: { startDate: 'desc' } }),
      this.prisma.department.findMany({ orderBy: { code: 'asc' } }),
      this.prisma.course.findMany({ orderBy: { code: 'asc' } }),
      this.prisma.courseSection.findMany({ orderBy: { createdAt: 'desc' } }),
    ]);

    const maskedSettings = settings.map((s) => ({
      key: s.key,
      category: s.category,
      isSecret: s.isSecret,
      description: s.description,
      updatedAt: s.updatedAt.toISOString(),
      valueJson: s.isSecret ? '[REDACTED_SECRET]' : s.valueJson,
    }));

    const timestampSlug = new Date().toISOString().replace(/[:.]/g, '-');
    const bucket = targetBucket ?? LMS_MINIO_BUCKETS.CURRICULUM;
    const objectKey = `system-backups/metadata-snapshot-${timestampSlug}.json`;

    const snapshotResult = await this.storageService.putJsonSnapshot(bucket, objectKey, {
      exportedAt: new Date().toISOString(),
      requestedByUserId: requestedByUserId ?? null,
      counts: {
        settings: maskedSettings.length,
        terms: terms.length,
        departments: departments.length,
        courses: courses.length,
        sections: sections.length,
      },
      settings: maskedSettings,
      terms,
      departments,
      courses,
      sections,
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: requestedByUserId ?? null,
        actorRole: GlobalRole.SYSADMIN,
        action: 'SYSADMIN_BACKUP_SNAPSHOT_COMPLETED',
        targetEntity: 'SystemBackup',
        targetId: snapshotResult.key,
        afterJson: {
          bucket: snapshotResult.bucket,
          objectKey: snapshotResult.key,
          byteLength: snapshotResult.byteLength,
        },
      },
    });

    return {
      workflowType: AcademicWorkflowType.SYSTEM_BACKUP_SNAPSHOT,
      processedCount:
        maskedSettings.length +
        terms.length +
        departments.length +
        courses.length +
        sections.length,
      artifactKey: `${snapshotResult.bucket}/${snapshotResult.key}`,
      summary: `Metadata snapshot uploaded to ${snapshotResult.bucket}/${snapshotResult.key} (${snapshotResult.byteLength} bytes)`,
    };
  }
}
