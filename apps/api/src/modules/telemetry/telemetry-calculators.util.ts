import { BadRequestException } from '@nestjs/common';
import { CompletionStatus, LessonType } from '@smart-lms/shared';

export type WatchedIntervalTuple = readonly [number, number];

export const MAX_PLAYBACK_RATE = 2.0;
export const MAX_SINGLE_HEARTBEAT_SPAN_SEC = 45;

export interface HeartbeatIntervalInput {
  readonly startSec: number;
  readonly endSec: number;
  readonly currentPosSec: number;
  readonly playbackRate: number;
}

export interface MergedTelemetryResult {
  readonly mergedRanges: Array<[number, number]>;
  readonly watchedSeconds: number;
  readonly watchPercent: number;
  readonly maxPositionSec: number;
}

export function parseWatchedRangesJson(raw: unknown): Array<[number, number]> {
  if (!Array.isArray(raw)) {
    return [];
  }
  const parsed: Array<[number, number]> = [];
  for (const entry of raw) {
    if (
      Array.isArray(entry) &&
      entry.length === 2 &&
      typeof entry[0] === 'number' &&
      typeof entry[1] === 'number' &&
      Number.isFinite(entry[0]) &&
      Number.isFinite(entry[1]) &&
      entry[1] >= entry[0] &&
      entry[0] >= 0
    ) {
      parsed.push([entry[0], entry[1]]);
    }
  }
  return mergeIntervalTuples(parsed);
}

export function mergeIntervalTuples(intervals: ReadonlyArray<WatchedIntervalTuple>): Array<[number, number]> {
  if (intervals.length === 0) {
    return [];
  }
  const sorted = [...intervals]
    .filter(([s, e]) => e > s && s >= 0)
    .sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));

  if (sorted.length === 0) {
    return [];
  }

  const merged: Array<[number, number]> = [[sorted[0][0], sorted[0][1]]];
  for (let i = 1; i < sorted.length; i += 1) {
    const [curStart, curEnd] = sorted[i];
    const last = merged[merged.length - 1];
    if (curStart <= last[1]) {
      last[1] = Math.max(last[1], curEnd);
    } else {
      merged.push([curStart, curEnd]);
    }
  }
  return merged;
}

/**
 * Anti-cheat video heartbeat validator & interval union merger (US-020).
 * Rejects playbackRate > 2.0x and rejects spoofed fast-forward jumps (> 45s in a single heartbeat).
 */
export function validateAndMergeHeartbeatInterval(
  existingRanges: ReadonlyArray<WatchedIntervalTuple>,
  previousMaxPosSec: number,
  input: HeartbeatIntervalInput,
  mediaDurationSec: number | null,
): MergedTelemetryResult {
  if (
    !Number.isFinite(input.playbackRate) ||
    input.playbackRate <= 0 ||
    input.playbackRate > MAX_PLAYBACK_RATE
  ) {
    throw new BadRequestException({
      errorCode: 'PLAYBACK_RATE_EXCEEDED',
      message: `PLAYBACK_RATE_EXCEEDED: playbackRate must be between 0.1 and ${MAX_PLAYBACK_RATE}x`,
    });
  }

  if (
    !Number.isFinite(input.startSec) ||
    !Number.isFinite(input.endSec) ||
    !Number.isFinite(input.currentPosSec) ||
    input.startSec < 0 ||
    input.endSec < input.startSec ||
    input.currentPosSec < 0
  ) {
    throw new BadRequestException({
      errorCode: 'INVALID_HEARTBEAT_INTERVAL',
      message: 'Heartbeat startSec, endSec, and currentPosSec must be non-negative with endSec >= startSec',
    });
  }

  const rawDelta = input.endSec - input.startSec;
  if (rawDelta > MAX_SINGLE_HEARTBEAT_SPAN_SEC) {
    throw new BadRequestException({
      errorCode: 'TELEMETRY_FAST_FORWARD_SPOOF_DETECTED',
      message: `TELEMETRY_FAST_FORWARD_SPOOF_DETECTED: Single heartbeat segment (${rawDelta}s) exceeds maximum continuous playback window (${MAX_SINGLE_HEARTBEAT_SPAN_SEC}s)`,
    });
  }

  const effectiveDuration =
    typeof mediaDurationSec === 'number' && mediaDurationSec > 0 ? mediaDurationSec : null;

  const clampedStart =
    effectiveDuration !== null ? Math.min(input.startSec, effectiveDuration) : input.startSec;
  const clampedEnd =
    effectiveDuration !== null ? Math.min(input.endSec, effectiveDuration) : input.endSec;
  const clampedPos =
    effectiveDuration !== null
      ? Math.min(input.currentPosSec, effectiveDuration)
      : input.currentPosSec;

  const nextCandidate: Array<WatchedIntervalTuple> =
    clampedEnd > clampedStart ? [...existingRanges, [clampedStart, clampedEnd]] : [...existingRanges];

  const mergedRanges = mergeIntervalTuples(nextCandidate);
  const rawWatchedSeconds = mergedRanges.reduce((acc, [s, e]) => acc + (e - s), 0);
  const watchedSeconds = Math.round(rawWatchedSeconds);

  const watchPercent =
    effectiveDuration !== null && effectiveDuration > 0
      ? Number(Math.min(100, (rawWatchedSeconds / effectiveDuration) * 100).toFixed(2))
      : rawWatchedSeconds > 0
        ? 100
        : 0;

  const maxPositionSec = Math.max(previousMaxPosSec, Math.round(clampedPos), Math.round(clampedEnd));

  return {
    mergedRanges,
    watchedSeconds,
    watchPercent,
    maxPositionSec,
  };
}

export function calculateSectionAttendanceRate(
  totalPublishedLessons: number,
  creditedPublishedLessons: number,
): number {
  if (totalPublishedLessons <= 0) {
    return 0;
  }
  const safeCredited = Math.max(0, Math.min(totalPublishedLessons, creditedPublishedLessons));
  return Number(((safeCredited / totalPublishedLessons) * 100).toFixed(2));
}

export function evaluateLessonCompletionState(params: {
  readonly lessonType: LessonType;
  readonly requiredWatchPercent: number;
  readonly minPassScore: number | null;
  readonly hasMediaAsset: boolean;
  readonly watchPercent: number;
  readonly bestQuizScore: number | null;
}): {
  readonly completionStatus: CompletionStatus;
  readonly attendanceCredited: boolean;
} {
  const {
    lessonType,
    requiredWatchPercent,
    minPassScore,
    hasMediaAsset,
    watchPercent,
    bestQuizScore,
  } = params;

  const effectiveQuizPassScore =
    lessonType === LessonType.QUIZ ? (minPassScore ?? 70) : minPassScore;

  const watchSatisfied =
    lessonType === LessonType.QUIZ && !hasMediaAsset
      ? true
      : watchPercent >= requiredWatchPercent;

  const quizSatisfied =
    typeof effectiveQuizPassScore === 'number'
      ? bestQuizScore !== null && bestQuizScore >= effectiveQuizPassScore
      : true;

  if (watchSatisfied && quizSatisfied) {
    return {
      completionStatus: CompletionStatus.COMPLETED,
      attendanceCredited: true,
    };
  }

  if (watchPercent > 0 || bestQuizScore !== null) {
    return {
      completionStatus: CompletionStatus.IN_PROGRESS,
      attendanceCredited: false,
    };
  }

  return {
    completionStatus: CompletionStatus.NOT_STARTED,
    attendanceCredited: false,
  };
}

export interface QuizQuestionBreakdownItem {
  readonly questionId: string;
  readonly isCorrect: boolean;
  readonly pointsAwarded: number;
  readonly maxPoints: number;
}

export interface QuizScoringOutcome {
  readonly scorePercent: number;
  readonly earnedPoints: number;
  readonly totalPoints: number;
  readonly breakdown: QuizQuestionBreakdownItem[];
}

export function scoreQuizAttemptServerSide(
  rawQuizSchemaJson: unknown,
  submittedAnswers: ReadonlyArray<{
    readonly questionId: string;
    readonly selectedOptionIds: readonly string[];
  }>,
): QuizScoringOutcome {
  if (!rawQuizSchemaJson || typeof rawQuizSchemaJson !== 'object' || Array.isArray(rawQuizSchemaJson)) {
    throw new BadRequestException('LESSON_QUIZ_SCHEMA_NOT_CONFIGURED');
  }

  const schemaObj = rawQuizSchemaJson as Record<string, unknown>;
  const rawQuestions = schemaObj.questions;
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
    throw new BadRequestException('LESSON_QUIZ_QUESTIONS_EMPTY');
  }

  const submittedMap = new Map<string, Set<string>>();
  for (const ans of submittedAnswers) {
    submittedMap.set(
      ans.questionId,
      new Set(ans.selectedOptionIds.map((opt) => opt.trim()).filter(Boolean)),
    );
  }

  let totalPoints = 0;
  let earnedPoints = 0;
  const breakdown: QuizQuestionBreakdownItem[] = [];

  for (const rawQ of rawQuestions) {
    if (!rawQ || typeof rawQ !== 'object' || Array.isArray(rawQ)) {
      continue;
    }
    const qRec = rawQ as Record<string, unknown>;
    const qId = typeof qRec.id === 'string' ? qRec.id : '';
    if (!qId) {
      continue;
    }

    const qPoints =
      typeof qRec.points === 'number' && qRec.points > 0 ? qRec.points : 1;
    totalPoints += qPoints;

    const correctSet = new Set<string>();
    if (Array.isArray(qRec.correctOptionIds)) {
      for (const c of qRec.correctOptionIds) {
        if (typeof c === 'string' && c.trim().length > 0) {
          correctSet.add(c.trim());
        }
      }
    } else if (typeof qRec.correctOptionId === 'string' && qRec.correctOptionId.trim().length > 0) {
      correctSet.add(qRec.correctOptionId.trim());
    }

    const studentSet = submittedMap.get(qId) ?? new Set<string>();
    const isCorrect =
      correctSet.size > 0 &&
      studentSet.size === correctSet.size &&
      Array.from(correctSet).every((opt) => studentSet.has(opt));

    const pointsAwarded = isCorrect ? qPoints : 0;
    earnedPoints += pointsAwarded;

    breakdown.push({
      questionId: qId,
      isCorrect,
      pointsAwarded,
      maxPoints: qPoints,
    });
  }

  if (totalPoints <= 0) {
    throw new BadRequestException('INVALID_QUIZ_TOTAL_POINTS');
  }

  const scorePercent = Number(((earnedPoints / totalPoints) * 100).toFixed(2));
  return {
    scorePercent,
    earnedPoints,
    totalPoints,
    breakdown,
  };
}
