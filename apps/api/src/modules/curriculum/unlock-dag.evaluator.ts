import { ForbiddenException } from '@nestjs/common';
import { LogicOperator, UnlockTargetType } from '@smart-lms/shared';
import { PrismaService } from '../../prisma';
import { TelemetryProgressSnapshot } from '../../queues/processors/curriculum-unlock.processor';

export interface DagUnlockConditionItem {
  readonly sourceLessonId: string;
  readonly minWatchPercent?: number | null;
  readonly minQuizScore?: number | null;
}

export interface DagRuleLike {
  readonly id?: string;
  readonly targetType: string;
  readonly targetModuleId?: string | null;
  readonly targetLessonId?: string | null;
  readonly targetAssignmentId?: string | null;
  readonly sourceLessonId?: string | null;
  readonly ruleOperator: string;
  readonly minWatchPercent?: number | null;
  readonly minQuizScore?: number | null;
  readonly conditionsJson?: unknown;
}

export interface UnmetPrerequisiteCondition {
  readonly ruleId: string | null;
  readonly ruleOperator: LogicOperator;
  readonly sourceLessonId: string;
  readonly sourceLessonTitle: string | null;
  readonly requiredWatchPercent: number | null;
  readonly currentWatchPercent: number;
  readonly requiredQuizScore: number | null;
  readonly currentQuizScore: number | null;
}

export interface TargetUnlockEvaluation {
  readonly isUnlocked: boolean;
  readonly unmetPrerequisites: UnmetPrerequisiteCondition[];
}

export function extractRuleConditions(rule: DagRuleLike): DagUnlockConditionItem[] {
  const conditions: DagUnlockConditionItem[] = [];
  const seenKeys = new Set<string>();

  const pushUnique = (item: DagUnlockConditionItem): void => {
    const key = `${item.sourceLessonId}:${item.minWatchPercent ?? ''}:${item.minQuizScore ?? ''}`;
    if (seenKeys.has(key)) {
      return;
    }
    seenKeys.add(key);
    conditions.push(item);
  };

  if (rule.sourceLessonId) {
    pushUnique({
      sourceLessonId: rule.sourceLessonId,
      minWatchPercent: rule.minWatchPercent ?? null,
      minQuizScore: rule.minQuizScore ?? null,
    });
  }

  if (Array.isArray(rule.conditionsJson)) {
    for (const rawItem of rule.conditionsJson) {
      if (rawItem && typeof rawItem === 'object' && !Array.isArray(rawItem)) {
        const rec = rawItem as Record<string, unknown>;
        if (typeof rec.sourceLessonId === 'string' && rec.sourceLessonId.length > 0) {
          pushUnique({
            sourceLessonId: rec.sourceLessonId,
            minWatchPercent:
              typeof rec.minWatchPercent === 'number' ? rec.minWatchPercent : null,
            minQuizScore: typeof rec.minQuizScore === 'number' ? rec.minQuizScore : null,
          });
        }
      }
    }
  }

  return conditions;
}

function getRuleTargetNodeKey(rule: DagRuleLike): string | null {
  if (rule.targetType === UnlockTargetType.MODULE && rule.targetModuleId) {
    return `module:${rule.targetModuleId}`;
  }
  if (rule.targetType === UnlockTargetType.LESSON && rule.targetLessonId) {
    return `lesson:${rule.targetLessonId}`;
  }
  if (rule.targetType === UnlockTargetType.ASSIGNMENT && rule.targetAssignmentId) {
    return `assignment:${rule.targetAssignmentId}`;
  }
  return null;
}

/**
 * Cycle-safe DFS evaluator over Module -> Lesson / Assignment prerequisite rules.
 * Returns `{ hasCycle: true, cyclePath }` if adding `candidateRule` introduces any cycle.
 */
export function detectUnlockDagCycle(
  existingRules: readonly DagRuleLike[],
  candidateRule: DagRuleLike,
  moduleLessonsMap: ReadonlyMap<string, readonly string[]> = new Map(),
): { readonly hasCycle: boolean; readonly cyclePath: string[] } {
  const adj = new Map<string, Set<string>>();

  const addEdge = (from: string, to: string): void => {
    let neighbors = adj.get(from);
    if (!neighbors) {
      neighbors = new Set<string>();
      adj.set(from, neighbors);
    }
    neighbors.add(to);
    if (!adj.has(to)) {
      adj.set(to, new Set<string>());
    }
  };

  // Module containment edges: unlocking module M is an implicit prerequisite for lessons inside M
  for (const [moduleId, lessonIds] of moduleLessonsMap.entries()) {
    const modKey = `module:${moduleId}`;
    for (const lessonId of lessonIds) {
      addEdge(modKey, `lesson:${lessonId}`);
    }
  }

  const allRules: DagRuleLike[] = [...existingRules, candidateRule];
  for (const rule of allRules) {
    const targetNode = getRuleTargetNodeKey(rule);
    if (!targetNode) {
      continue;
    }
    const conditions = extractRuleConditions(rule);
    for (const cond of conditions) {
      const srcNode = `lesson:${cond.sourceLessonId}`;
      addEdge(srcNode, targetNode);
    }
  }

  // 0 = unvisited, 1 = visiting (in recursion stack), 2 = visited
  const color = new Map<string, 0 | 1 | 2>();
  const parent = new Map<string, string>();

  const dfs = (node: string): string[] | null => {
    color.set(node, 1);
    const neighbors = adj.get(node);
    if (neighbors) {
      for (const next of neighbors) {
        const nextState = color.get(next) ?? 0;
        if (nextState === 1) {
          // Reconstruct cycle path
          const cycle: string[] = [next, node];
          let cur = node;
          while (cur !== next) {
            const p = parent.get(cur);
            if (!p || p === next) {
              break;
            }
            cycle.push(p);
            cur = p;
          }
          cycle.push(next);
          cycle.reverse();
          return cycle;
        }
        if (nextState === 0) {
          parent.set(next, node);
          const found = dfs(next);
          if (found) {
            return found;
          }
        }
      }
    }
    color.set(node, 2);
    return null;
  };

  for (const node of adj.keys()) {
    if ((color.get(node) ?? 0) === 0) {
      const cyclePath = dfs(node);
      if (cyclePath) {
        return { hasCycle: true, cyclePath };
      }
    }
  }

  return { hasCycle: false, cyclePath: [] };
}

export function evaluateSingleConditionDetailed(
  cond: DagUnlockConditionItem,
  telemetryMap: ReadonlyMap<string, TelemetryProgressSnapshot>,
): {
  readonly met: boolean;
  readonly currentWatchPercent: number;
  readonly currentQuizScore: number | null;
} {
  const progress = telemetryMap.get(cond.sourceLessonId);
  const currentWatchPercent = progress?.watchPercent ?? 0;
  const currentQuizScore = progress?.bestQuizScore ?? null;

  if (
    typeof cond.minWatchPercent === 'number' &&
    cond.minWatchPercent > 0 &&
    currentWatchPercent < cond.minWatchPercent
  ) {
    return { met: false, currentWatchPercent, currentQuizScore };
  }

  if (typeof cond.minQuizScore === 'number' && cond.minQuizScore > 0) {
    if (currentQuizScore === null || currentQuizScore < cond.minQuizScore) {
      return { met: false, currentWatchPercent, currentQuizScore };
    }
  }

  return { met: true, currentWatchPercent, currentQuizScore };
}

export function evaluateRulesWithDiagnostics(
  applicableRules: readonly DagRuleLike[],
  telemetryMap: ReadonlyMap<string, TelemetryProgressSnapshot>,
  lessonTitleMap: ReadonlyMap<string, string> = new Map(),
): TargetUnlockEvaluation {
  const unmetPrerequisites: UnmetPrerequisiteCondition[] = [];

  for (const rule of applicableRules) {
    const conditions = extractRuleConditions(rule);
    if (conditions.length === 0) {
      continue;
    }

    const operator: LogicOperator =
      rule.ruleOperator === LogicOperator.OR ? LogicOperator.OR : LogicOperator.AND;

    const evaluated = conditions.map((cond) => ({
      cond,
      outcome: evaluateSingleConditionDetailed(cond, telemetryMap),
    }));

    const ruleSatisfied =
      operator === LogicOperator.OR
        ? evaluated.some((e) => e.outcome.met)
        : evaluated.every((e) => e.outcome.met);

    if (!ruleSatisfied) {
      for (const item of evaluated) {
        if (!item.outcome.met) {
          unmetPrerequisites.push({
            ruleId: rule.id ?? null,
            ruleOperator: operator,
            sourceLessonId: item.cond.sourceLessonId,
            sourceLessonTitle: lessonTitleMap.get(item.cond.sourceLessonId) ?? null,
            requiredWatchPercent:
              typeof item.cond.minWatchPercent === 'number' ? item.cond.minWatchPercent : null,
            currentWatchPercent: item.outcome.currentWatchPercent,
            requiredQuizScore:
              typeof item.cond.minQuizScore === 'number' ? item.cond.minQuizScore : null,
            currentQuizScore: item.outcome.currentQuizScore,
          });
        }
      }
    }
  }

  return {
    isUnlocked: unmetPrerequisites.length === 0,
    unmetPrerequisites,
  };
}

/**
 * Server-side gate helper enforcing UnlockRule prerequisites for a STUDENT on a target
 * LESSON or ASSIGNMENT (including any rule attached to its parent MODULE).
 */
export async function assertStudentTargetUnlocked(
  prisma: PrismaService,
  params: {
    readonly sectionId: string;
    readonly studentId: string;
    readonly targetType: 'LESSON' | 'ASSIGNMENT';
    readonly targetId: string;
    readonly parentModuleId?: string | null;
  },
): Promise<void> {
  const [rules, telemetryRows, lessons] = await Promise.all([
    prisma.unlockRule.findMany({
      where: {
        sectionId: params.sectionId,
        OR: [
          params.targetType === UnlockTargetType.LESSON
            ? { targetType: UnlockTargetType.LESSON, targetLessonId: params.targetId }
            : { targetType: UnlockTargetType.ASSIGNMENT, targetAssignmentId: params.targetId },
          ...(params.parentModuleId
            ? [{ targetType: UnlockTargetType.MODULE, targetModuleId: params.parentModuleId }]
            : []),
        ],
      },
    }),
    prisma.learningTelemetry.findMany({
      where: {
        sectionId: params.sectionId,
        studentId: params.studentId,
      },
      select: {
        lessonId: true,
        watchPercent: true,
        bestQuizScore: true,
      },
    }),
    prisma.lesson.findMany({
      where: { module: { sectionId: params.sectionId } },
      select: { id: true, title: true },
    }),
  ]);

  if (rules.length === 0) {
    return;
  }

  const telemetryMap = new Map<string, TelemetryProgressSnapshot>();
  for (const row of telemetryRows) {
    telemetryMap.set(row.lessonId, {
      watchPercent: row.watchPercent,
      bestQuizScore: row.bestQuizScore,
    });
  }

  const titleMap = new Map<string, string>();
  for (const lesson of lessons) {
    titleMap.set(lesson.id, lesson.title);
  }

  const evaluation = evaluateRulesWithDiagnostics(rules, telemetryMap, titleMap);
  if (!evaluation.isUnlocked) {
    throw new ForbiddenException({
      errorCode: 'CONTENT_LOCKED_BY_PREREQUISITE',
      message:
        'CONTENT_LOCKED_BY_PREREQUISITE: Complete all required prerequisite lessons and quizzes before accessing this item',
      unmetPrerequisites: evaluation.unmetPrerequisites,
    });
  }
}
