import { BadRequestException } from '@nestjs/common';

export interface RubricCriterionBound {
  readonly id: string;
  readonly title: string;
  readonly maxPoints: number;
}

export interface RubricBreakdownInputItem {
  readonly criterionId: string;
  readonly levelId?: string;
  readonly pointsAwarded: number;
  readonly comment?: string;
}

export interface CalculatedRubricGrade {
  readonly rawScore: number;
  readonly latePenaltyApplied: number;
  readonly peerReviewScoreAvg: number | null;
  readonly finalScore: number;
  readonly normalizedBreakdown: Array<{
    readonly criterionId: string;
    readonly levelId: string | null;
    readonly pointsAwarded: number;
    readonly comment: string | null;
  }> | null;
}

/**
 * Validates Rubric criterion scores against criterion ceilings, sums `rawScore`,
 * deducts `latePenaltyPercent`, and computes deterministic `finalScore` (US-026).
 */
export function calculateRubricAndFinalGrade(params: {
  readonly assignmentMaxScore: number;
  readonly criteria: readonly RubricCriterionBound[];
  readonly rubricBreakdown?: readonly RubricBreakdownInputItem[] | null;
  readonly explicitRawScore?: number | null;
  readonly latePenaltyPercent: number;
  readonly peerReviewScoreAvg?: number | null;
}): CalculatedRubricGrade {
  const {
    assignmentMaxScore,
    criteria,
    rubricBreakdown,
    explicitRawScore,
    latePenaltyPercent,
    peerReviewScoreAvg = null,
  } = params;

  let rawScore = 0;
  let normalizedBreakdown: Array<{
    criterionId: string;
    levelId: string | null;
    pointsAwarded: number;
    comment: string | null;
  }> | null = null;

  if (rubricBreakdown && rubricBreakdown.length > 0) {
    const critMap = new Map<string, RubricCriterionBound>();
    for (const c of criteria) {
      critMap.set(c.id, c);
    }

    const seen = new Set<string>();
    normalizedBreakdown = [];

    for (const item of rubricBreakdown) {
      if (seen.has(item.criterionId)) {
        throw new BadRequestException({
          errorCode: 'DUPLICATE_RUBRIC_CRITERION_SCORE',
          message: `Duplicate rubric score entry for criterion ${item.criterionId}`,
        });
      }
      seen.add(item.criterionId);

      const crit = critMap.get(item.criterionId);
      if (crit) {
        if (item.pointsAwarded < 0 || item.pointsAwarded > crit.maxPoints + 0.001) {
          throw new BadRequestException({
            errorCode: 'RUBRIC_CRITERION_SCORE_EXCEEDED',
            message: `Points (${item.pointsAwarded}) for '${crit.title}' cannot exceed maxPoints (${crit.maxPoints})`,
          });
        }
      } else if (item.pointsAwarded < 0) {
        throw new BadRequestException('Points awarded cannot be negative');
      }

      rawScore += item.pointsAwarded;
      normalizedBreakdown.push({
        criterionId: item.criterionId,
        levelId: item.levelId ?? null,
        pointsAwarded: Number(item.pointsAwarded.toFixed(2)),
        comment: item.comment ?? null,
      });
    }

    rawScore = Number(rawScore.toFixed(2));
  } else if (typeof explicitRawScore === 'number' && Number.isFinite(explicitRawScore)) {
    rawScore = Number(explicitRawScore.toFixed(2));
  } else {
    throw new BadRequestException({
      errorCode: 'SCORE_OR_RUBRIC_REQUIRED',
      message: 'Either rawScore or rubricBreakdown must be supplied when grading',
    });
  }

  if (rawScore < 0 || rawScore > assignmentMaxScore + 0.01) {
    throw new BadRequestException({
      errorCode: 'RAW_SCORE_OUT_OF_BOUNDS',
      message: `rawScore (${rawScore}) must be between 0 and assignment maxScore (${assignmentMaxScore})`,
    });
  }

  const clampedPenalty = Math.min(100, Math.max(0, latePenaltyPercent));
  const finalScore = Math.max(
    0,
    Number((rawScore * (1 - clampedPenalty / 100)).toFixed(2)),
  );

  return {
    rawScore,
    latePenaltyApplied: clampedPenalty,
    peerReviewScoreAvg:
      typeof peerReviewScoreAvg === 'number'
        ? Number(peerReviewScoreAvg.toFixed(2))
        : null,
    finalScore,
    normalizedBreakdown,
  };
}

export interface WeightedAssignmentScoreItem {
  readonly finalScore: number;
  readonly maxScore: number;
  readonly weightPercent: number;
}

export function computeWeightedCourseFinalScore(
  items: readonly WeightedAssignmentScoreItem[],
  gradingPolicyJson?: unknown,
): { readonly finalScore: number | null; readonly letterGrade: string | null } {
  if (items.length === 0) {
    return { finalScore: null, letterGrade: null };
  }

  let weightedEarned = 0;
  let totalWeight = 0;

  for (const item of items) {
    if (item.maxScore <= 0) {
      continue;
    }
    const effectiveWeight = item.weightPercent > 0 ? item.weightPercent : 1;
    const normalizedPercent = Math.min(100, Math.max(0, (item.finalScore / item.maxScore) * 100));
    weightedEarned += normalizedPercent * effectiveWeight;
    totalWeight += effectiveWeight;
  }

  if (totalWeight <= 0) {
    return { finalScore: null, letterGrade: null };
  }

  const finalScore = Number((weightedEarned / totalWeight).toFixed(2));
  const letterGrade = deriveLetterGrade(finalScore, gradingPolicyJson);
  return { finalScore, letterGrade };
}

export function deriveLetterGrade(scorePercent: number, gradingPolicyJson?: unknown): string {
  if (
    gradingPolicyJson &&
    typeof gradingPolicyJson === 'object' &&
    !Array.isArray(gradingPolicyJson)
  ) {
    const policyRec = gradingPolicyJson as Record<string, unknown>;
    const scale = policyRec.letterThresholds ?? policyRec.gradingScale;
    if (scale && typeof scale === 'object' && !Array.isArray(scale)) {
      const entries = Object.entries(scale as Record<string, unknown>)
        .filter(([, v]) => typeof v === 'number')
        .map(([letter, min]) => ({ letter, min: min as number }))
        .sort((a, b) => b.min - a.min);
      for (const entry of entries) {
        if (scorePercent >= entry.min) {
          return entry.letter;
        }
      }
    }
  }

  if (scorePercent >= 93) return 'A';
  if (scorePercent >= 90) return 'A-';
  if (scorePercent >= 87) return 'B+';
  if (scorePercent >= 83) return 'B';
  if (scorePercent >= 80) return 'B-';
  if (scorePercent >= 77) return 'C+';
  if (scorePercent >= 70) return 'C';
  if (scorePercent >= 60) return 'D';
  return 'F';
}
