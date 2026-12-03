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
});
