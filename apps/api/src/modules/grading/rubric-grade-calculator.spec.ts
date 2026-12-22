import { BadRequestException } from '@nestjs/common';
import {
  calculateRubricAndFinalGrade,
  computeWeightedCourseFinalScore,
  deriveLetterGrade,
} from './rubric-grade.calculator';

describe('rubric-grade.calculator (US-026 Rubric Sum, Late Penalty & Course Final Score)', () => {
  const criteria = [
    { id: 'c1', title: 'Design', maxPoints: 40 },
    { id: 'c2', title: 'Implementation', maxPoints: 40 },
    { id: 'c3', title: 'Testing', maxPoints: 20 },
  ];

  it('sums Rubric criterion points, deducts latePenaltyPercent, and preserves peerReviewScoreAvg', () => {
    const res = calculateRubricAndFinalGrade({
      assignmentMaxScore: 100,
      criteria,
      rubricBreakdown: [
        { criterionId: 'c1', levelId: 'l1', pointsAwarded: 35, comment: 'Solid architecture' },
        { criterionId: 'c2', levelId: 'l1', pointsAwarded: 38 },
        { criterionId: 'c3', levelId: 'l2', pointsAwarded: 17 },
      ],
      latePenaltyPercent: 20,
      peerReviewScoreAvg: 88.5,
    });

    expect(res.rawScore).toBe(90);
    expect(res.latePenaltyApplied).toBe(20);
    expect(res.peerReviewScoreAvg).toBe(88.5);
    expect(res.finalScore).toBe(72);
    expect(res.normalizedBreakdown).toHaveLength(3);
  });

  it('rejects criterion points exceeding criterion.maxPoints or duplicate criteria', () => {
    expect(() =>
      calculateRubricAndFinalGrade({
        assignmentMaxScore: 100,
        criteria,
        rubricBreakdown: [{ criterionId: 'c3', pointsAwarded: 25 }], // max is 20
        latePenaltyPercent: 0,
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      calculateRubricAndFinalGrade({
        assignmentMaxScore: 100,
        criteria,
        rubricBreakdown: [
          { criterionId: 'c1', pointsAwarded: 20 },
          { criterionId: 'c1', pointsAwarded: 20 },
        ],
        latePenaltyPercent: 0,
      }),
    ).toThrow(BadRequestException);
  });

  it('computes weighted CourseEnrollment finalScore and derives accurate letter grades', () => {
    const rollup = computeWeightedCourseFinalScore([
      { finalScore: 90, maxScore: 100, weightPercent: 40 },
      { finalScore: 40, maxScore: 50, weightPercent: 60 }, // 80%
    ]);

    // (90 * 40 + 80 * 60) / 100 = 36 + 48 = 84% -> 'B'
    expect(rollup.finalScore).toBe(84);
    expect(rollup.letterGrade).toBe('B');

    expect(deriveLetterGrade(95)).toBe('A');
    expect(
      deriveLetterGrade(85, {
        letterThresholds: { A: 85, B: 70, C: 55, F: 0 },
      }),
    ).toBe('A');
  });

  it('handles explicitRawScore, unknown criterion negative guard, missing score error, and out-of-bounds rawScore', () => {
    const fromExplicit = calculateRubricAndFinalGrade({
      assignmentMaxScore: 100,
      criteria,
      explicitRawScore: 82.456,
      latePenaltyPercent: 150, // clamped to 100%
    });
    expect(fromExplicit.rawScore).toBe(82.46);
    expect(fromExplicit.latePenaltyApplied).toBe(100);
    expect(fromExplicit.finalScore).toBe(0);
    expect(fromExplicit.peerReviewScoreAvg).toBeNull();
    expect(fromExplicit.normalizedBreakdown).toBeNull();

    // Unknown criterion with negative points rejected
    expect(() =>
      calculateRubricAndFinalGrade({
        assignmentMaxScore: 100,
        criteria,
        rubricBreakdown: [{ criterionId: 'unknown', pointsAwarded: -1 }],
        latePenaltyPercent: 0,
      }),
    ).toThrow(BadRequestException);

    // Unknown criterion with positive points allowed
    expect(
      calculateRubricAndFinalGrade({
        assignmentMaxScore: 100,
        criteria,
        rubricBreakdown: [{ criterionId: 'extra', pointsAwarded: 5 }],
        latePenaltyPercent: -10, // clamped to 0%
      }),
    ).toMatchObject({ rawScore: 5, latePenaltyApplied: 0, finalScore: 5 });

    // Neither rubricBreakdown nor explicitRawScore supplied
    expect(() =>
      calculateRubricAndFinalGrade({
        assignmentMaxScore: 100,
        criteria,
        latePenaltyPercent: 0,
      }),
    ).toThrow(BadRequestException);

    // Out-of-bounds explicit rawScore
    expect(() =>
      calculateRubricAndFinalGrade({
        assignmentMaxScore: 100,
        criteria,
        explicitRawScore: 105,
        latePenaltyPercent: 0,
      }),
    ).toThrow(BadRequestException);
    expect(() =>
      calculateRubricAndFinalGrade({
        assignmentMaxScore: 100,
        criteria,
        explicitRawScore: -5,
        latePenaltyPercent: 0,
      }),
    ).toThrow(BadRequestException);
  });

  it('handles empty/zero-weight course rollups, gradingScale policy, and all default letter grade bands', () => {
    expect(computeWeightedCourseFinalScore([])).toEqual({
      finalScore: null,
      letterGrade: null,
    });
    expect(
      computeWeightedCourseFinalScore([{ finalScore: 50, maxScore: 0, weightPercent: 100 }]),
    ).toEqual({ finalScore: null, letterGrade: null });
    expect(
      computeWeightedCourseFinalScore([{ finalScore: 80, maxScore: 100, weightPercent: 0 }]),
    ).toEqual({ finalScore: 80, letterGrade: 'B-' });

    expect(
      deriveLetterGrade(78, { gradingScale: { A: 90, B: 80, invalid: 'x' } }),
    ).toBe('C+');
    expect(deriveLetterGrade(91)).toBe('A-');
    expect(deriveLetterGrade(88)).toBe('B+');
    expect(deriveLetterGrade(84)).toBe('B');
    expect(deriveLetterGrade(81)).toBe('B-');
    expect(deriveLetterGrade(77)).toBe('C+');
    expect(deriveLetterGrade(72)).toBe('C');
    expect(deriveLetterGrade(62)).toBe('D');
    expect(deriveLetterGrade(40)).toBe('F');
  });
});
