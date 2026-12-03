import { LogicOperator, UnlockTargetType } from '@smart-lms/shared';
import {
  detectUnlockDagCycle,
  evaluateRulesWithDiagnostics,
} from './unlock-dag.evaluator';

describe('unlock-dag.evaluator (US-019 Cycle-Safe DAG & Prerequisite Evaluation)', () => {
  const L1 = '11111111-1111-4111-8111-111111111111';
  const L2 = '22222222-2222-4222-8222-222222222222';
  const L3 = '33333333-3333-4333-8333-333333333333';
  const L4 = '44444444-4444-4444-8444-444444444444';
  const MOD2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  it('detects direct 2-node cycles (L1 -> L2 and L2 -> L1)', () => {
    const existing = [
      {
        targetType: UnlockTargetType.LESSON,
        targetLessonId: L2,
        sourceLessonId: L1,
        ruleOperator: LogicOperator.AND,
        minWatchPercent: 85,
      },
    ];

    const candidate = {
      targetType: UnlockTargetType.LESSON,
      targetLessonId: L1,
      sourceLessonId: L2,
      ruleOperator: LogicOperator.AND,
      minWatchPercent: 85,
    };

    const result = detectUnlockDagCycle(existing, candidate);
    expect(result.hasCycle).toBe(true);
    expect(result.cyclePath.length).toBeGreaterThanOrEqual(2);
  });

  it('detects 4-node transitive cycles (L1 -> L2 -> L3 -> L4 -> L1)', () => {
    const existing = [
      {
        targetType: UnlockTargetType.LESSON,
        targetLessonId: L2,
        sourceLessonId: L1,
        ruleOperator: LogicOperator.AND,
        minWatchPercent: 80,
      },
      {
        targetType: UnlockTargetType.LESSON,
        targetLessonId: L3,
        sourceLessonId: L2,
        ruleOperator: LogicOperator.AND,
        minWatchPercent: 80,
      },
      {
        targetType: UnlockTargetType.LESSON,
        targetLessonId: L4,
        sourceLessonId: L3,
        ruleOperator: LogicOperator.AND,
        minQuizScore: 70,
      },
    ];

    const candidate = {
      targetType: UnlockTargetType.LESSON,
      targetLessonId: L1,
      ruleOperator: LogicOperator.AND,
      conditionsJson: [{ sourceLessonId: L4, minQuizScore: 75 }],
    };

    expect(detectUnlockDagCycle(existing, candidate).hasCycle).toBe(true);
  });

  it('detects module-containment cycles when a Module depends on a Lesson inside itself', () => {
    const moduleLessonsMap = new Map<string, readonly string[]>([[MOD2, [L3, L4]]]);

    const candidate = {
      targetType: UnlockTargetType.MODULE,
      targetModuleId: MOD2,
      sourceLessonId: L3,
      ruleOperator: LogicOperator.AND,
      minWatchPercent: 85,
    };

    expect(detectUnlockDagCycle([], candidate, moduleLessonsMap).hasCycle).toBe(true);
  });

  it('permits valid diamond DAG topologies without false-positive cycle errors', () => {
    const existing = [
      {
        targetType: UnlockTargetType.LESSON,
        targetLessonId: L2,
        sourceLessonId: L1,
        ruleOperator: LogicOperator.AND,
        minWatchPercent: 85,
      },
      {
        targetType: UnlockTargetType.LESSON,
        targetLessonId: L3,
        sourceLessonId: L1,
        ruleOperator: LogicOperator.AND,
        minWatchPercent: 85,
      },
    ];

    const candidate = {
      targetType: UnlockTargetType.LESSON,
      targetLessonId: L4,
      ruleOperator: LogicOperator.AND,
      conditionsJson: [
        { sourceLessonId: L2, minWatchPercent: 85 },
        { sourceLessonId: L3, minQuizScore: 80 },
      ],
    };

    expect(detectUnlockDagCycle(existing, candidate).hasCycle).toBe(false);
  });

  it('returns detailed unmetPrerequisites diagnostics for AND / OR rules', () => {
    const telemetryMap = new Map([
      [L1, { watchPercent: 50, bestQuizScore: null }],
      [L2, { watchPercent: 100, bestQuizScore: 90 }],
    ]);
    const titles = new Map([
      [L1, 'Intro Video'],
      [L2, 'Checkpoint Quiz 1'],
    ]);

    const andEval = evaluateRulesWithDiagnostics(
      [
        {
          id: 'rule-1',
          targetType: UnlockTargetType.LESSON,
          targetLessonId: L3,
          ruleOperator: LogicOperator.AND,
          conditionsJson: [
            { sourceLessonId: L1, minWatchPercent: 85 },
            { sourceLessonId: L2, minQuizScore: 80 },
          ],
        },
      ],
      telemetryMap,
      titles,
    );

    expect(andEval.isUnlocked).toBe(false);
    expect(andEval.unmetPrerequisites).toHaveLength(1);
    expect(andEval.unmetPrerequisites[0]).toMatchObject({
      sourceLessonId: L1,
      sourceLessonTitle: 'Intro Video',
      requiredWatchPercent: 85,
      currentWatchPercent: 50,
    });

    const orEval = evaluateRulesWithDiagnostics(
      [
        {
          id: 'rule-2',
          targetType: UnlockTargetType.LESSON,
          targetLessonId: L3,
          ruleOperator: LogicOperator.OR,
          conditionsJson: [
            { sourceLessonId: L1, minWatchPercent: 85 },
            { sourceLessonId: L2, minQuizScore: 80 },
          ],
        },
      ],
      telemetryMap,
      titles,
    );

    expect(orEval.isUnlocked).toBe(true);
    expect(orEval.unmetPrerequisites).toHaveLength(0);
  });
});
