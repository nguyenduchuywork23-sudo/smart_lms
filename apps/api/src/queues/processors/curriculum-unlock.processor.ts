import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import {
  CurriculumUnlockJobPayload,
  CurriculumUnlockJobPayloadSchema,
  CurriculumUnlockJobResult,
  EnrollmentStatus,
  LogicOperator,
  UnlockTargetType,
} from '@smart-lms/shared';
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

export interface TelemetryProgressSnapshot {
  readonly watchPercent: number;
  readonly bestQuizScore: number | null;
}

export interface UnlockConditionEntry {
  readonly sourceLessonId: string;
  readonly minWatchPercent?: number | null;
  readonly minQuizScore?: number | null;
}

export interface UnlockRuleModelLike {
  readonly targetType: string;
  readonly targetModuleId: string | null;
  readonly targetLessonId: string | null;
  readonly targetAssignmentId: string | null;
  readonly sourceLessonId: string | null;
  readonly ruleOperator: string;
  readonly minWatchPercent: number | null;
  readonly minQuizScore: number | null;
  readonly conditionsJson: unknown;
}

export function isSingleConditionMet(
  condition: UnlockConditionEntry,
  telemetryByLesson: ReadonlyMap<string, TelemetryProgressSnapshot>,
): boolean {
  const progress = telemetryByLesson.get(condition.sourceLessonId);
  if (!progress) {
    const needsWatch =
      typeof condition.minWatchPercent === 'number' && condition.minWatchPercent > 0;
    const needsQuiz = typeof condition.minQuizScore === 'number' && condition.minQuizScore > 0;
    return !needsWatch && !needsQuiz;
  }

  if (
    typeof condition.minWatchPercent === 'number' &&
    progress.watchPercent < condition.minWatchPercent
  ) {
    return false;
  }

  if (typeof condition.minQuizScore === 'number') {
    if (progress.bestQuizScore === null || progress.bestQuizScore < condition.minQuizScore) {
      return false;
    }
  }

  return true;
}

export function evaluateUnlockRule(
  rule: UnlockRuleModelLike,
  telemetryByLesson: ReadonlyMap<string, TelemetryProgressSnapshot>,
): boolean {
  const conditions: UnlockConditionEntry[] = [];

  if (rule.sourceLessonId) {
    conditions.push({
      sourceLessonId: rule.sourceLessonId,
      minWatchPercent: rule.minWatchPercent,
      minQuizScore: rule.minQuizScore,
    });
  }

  if (Array.isArray(rule.conditionsJson)) {
    for (const item of rule.conditionsJson) {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const rec = item as Record<string, unknown>;
        if (typeof rec.sourceLessonId === 'string') {
          conditions.push({
            sourceLessonId: rec.sourceLessonId,
            minWatchPercent:
              typeof rec.minWatchPercent === 'number' ? rec.minWatchPercent : undefined,
            minQuizScore: typeof rec.minQuizScore === 'number' ? rec.minQuizScore : undefined,
          });
        }
      }
    }
  }

  if (conditions.length === 0) {
    return true;
  }

  if (rule.ruleOperator === LogicOperator.OR) {
    return conditions.some((cond) => isSingleConditionMet(cond, telemetryByLesson));
  }
  return conditions.every((cond) => isSingleConditionMet(cond, telemetryByLesson));
}

@Processor(
  { name: QUEUE_NAMES.CURRICULUM_UNLOCK, configKey: LMS_BULLMQ_CONFIG_KEY },
  { concurrency: QUEUE_CONCURRENCY[QUEUE_NAMES.CURRICULUM_UNLOCK] },
)
export class CurriculumUnlockProcessor extends WorkerHost {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async process(
    job: Job<CurriculumUnlockJobPayload | SyntheticProbePayload>,
  ): Promise<CurriculumUnlockJobResult | { readonly probe: string }> {
    const rawData = (job.data ?? {}) as Record<string, unknown>;

    if (rawData.simulateFailure === true) {
      throw new Error('Simulated curriculum-unlock failure');
    }
    if (rawData.failOnFirstAttempt === true && job.attemptsMade < 1) {
      throw new Error('Simulated transient curriculum-unlock failure');
    }
    if (
      job.name === 'health-probe' ||
      rawData.healthProbe === true ||
      rawData.testProbe === true
    ) {
      return { probe: 'ok' };
    }

    const payload = CurriculumUnlockJobPayloadSchema.parse(job.data);

    const [modules, assignments, unlockRules, telemetryRows] = await Promise.all([
      this.prisma.module.findMany({
        where: { sectionId: payload.sectionId, isPublished: true },
        include: {
          lessons: {
            where: { isPublished: true },
            select: { id: true },
          },
        },
      }),
      this.prisma.assignment.findMany({
        where: { sectionId: payload.sectionId, isPublished: true },
        select: { id: true, moduleId: true },
      }),
      this.prisma.unlockRule.findMany({
        where: { sectionId: payload.sectionId },
      }),
      this.prisma.learningTelemetry.findMany({
        where: {
          sectionId: payload.sectionId,
          studentId: payload.studentId,
        },
        select: {
          lessonId: true,
          watchPercent: true,
          bestQuizScore: true,
          attendanceCredited: true,
        },
      }),
    ]);

    const telemetryMap = new Map<string, TelemetryProgressSnapshot>();
    let creditedCount = 0;
    const publishedLessonIds = new Set<string>();
    for (const mod of modules) {
      for (const lesson of mod.lessons) {
        publishedLessonIds.add(lesson.id);
      }
    }

    for (const row of telemetryRows) {
      telemetryMap.set(row.lessonId, {
        watchPercent: row.watchPercent,
        bestQuizScore: row.bestQuizScore,
      });
      if (row.attendanceCredited && publishedLessonIds.has(row.lessonId)) {
        creditedCount += 1;
      }
    }

    const totalPublishedLessons = publishedLessonIds.size;
    const attendanceRate =
      totalPublishedLessons > 0
        ? Number(Math.min(100, (creditedCount / totalPublishedLessons) * 100).toFixed(2))
        : 0;

    await this.prisma.courseEnrollment.updateMany({
      where: {
        sectionId: payload.sectionId,
        userId: payload.studentId,
        enrollmentStatus: EnrollmentStatus.ACTIVE,
      },
      data: { attendanceRate },
    });

    const moduleRules = unlockRules.filter((r) => r.targetType === UnlockTargetType.MODULE);
    const lessonRules = unlockRules.filter((r) => r.targetType === UnlockTargetType.LESSON);
    const assignmentRules = unlockRules.filter((r) => r.targetType === UnlockTargetType.ASSIGNMENT);

    const unlockedModuleIds: string[] = [];
    for (const mod of modules) {
      const rulesForMod = moduleRules.filter((r) => r.targetModuleId === mod.id);
      const isUnlocked = rulesForMod.every((r) => evaluateUnlockRule(r, telemetryMap));
      if (isUnlocked) {
        unlockedModuleIds.push(mod.id);
      }
    }
    const unlockedModuleSet = new Set<string>(unlockedModuleIds);

    const unlockedLessonIds: string[] = [];
    for (const mod of modules) {
      if (!unlockedModuleSet.has(mod.id)) {
        continue;
      }
      for (const lesson of mod.lessons) {
        const rulesForLesson = lessonRules.filter((r) => r.targetLessonId === lesson.id);
        const isUnlocked = rulesForLesson.every((r) => evaluateUnlockRule(r, telemetryMap));
        if (isUnlocked) {
          unlockedLessonIds.push(lesson.id);
        }
      }
    }

    const unlockedAssignmentIds: string[] = [];
    for (const asgn of assignments) {
      if (asgn.moduleId && !unlockedModuleSet.has(asgn.moduleId)) {
        continue;
      }
      const rulesForAsgn = assignmentRules.filter((r) => r.targetAssignmentId === asgn.id);
      const isUnlocked = rulesForAsgn.every((r) => evaluateUnlockRule(r, telemetryMap));
      if (isUnlocked) {
        unlockedAssignmentIds.push(asgn.id);
      }
    }

    return {
      sectionId: payload.sectionId,
      studentId: payload.studentId,
      unlockedModuleIds,
      unlockedLessonIds,
      unlockedAssignmentIds,
      attendanceRate,
    };
  }
}
