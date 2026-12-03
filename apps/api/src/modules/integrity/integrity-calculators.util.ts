import { IntegrityEventType, RiskSeverity } from '@smart-lms/shared';

export const SEVERITY_RANK: Readonly<Record<RiskSeverity, number>> = {
  [RiskSeverity.LOW]: 1,
  [RiskSeverity.MEDIUM]: 2,
  [RiskSeverity.HIGH]: 3,
  [RiskSeverity.CRITICAL]: 4,
};

/**
 * Deterministic Exam Integrity severity calculator (US-031):
 * - CRITICAL: `IP_CHANGE` or `tabSwitchCount >= 5`
 * - HIGH: `WEBCAM_MISSING` or `tabSwitchCount >= 3`
 * - MEDIUM: `FULLSCREEN_EXIT`, `CLIPBOARD_ATTEMPT`, or `tabSwitchCount === 2`
 * - LOW: `WEBCAM_SNAPSHOT`, or `TAB_BLUR`/`VISIBILITY_HIDDEN` with `tabSwitchCount <= 1`
 */
export function calculateIntegrityRiskSeverity(params: {
  readonly eventType: IntegrityEventType;
  readonly tabSwitchCount: number;
}): RiskSeverity {
  const { eventType, tabSwitchCount } = params;

  if (eventType === IntegrityEventType.IP_CHANGE || tabSwitchCount >= 5) {
    return RiskSeverity.CRITICAL;
  }

  if (eventType === IntegrityEventType.WEBCAM_MISSING || tabSwitchCount >= 3) {
    return RiskSeverity.HIGH;
  }

  if (
    eventType === IntegrityEventType.FULLSCREEN_EXIT ||
    eventType === IntegrityEventType.CLIPBOARD_ATTEMPT ||
    tabSwitchCount === 2
  ) {
    return RiskSeverity.MEDIUM;
  }

  return RiskSeverity.LOW;
}

export interface RawIntegrityLogEvent {
  readonly id: string;
  readonly studentId: string;
  readonly studentName: string;
  readonly studentEmail: string;
  readonly institutionalCode: string | null;
  readonly lessonId: string | null;
  readonly assignmentId: string | null;
  readonly sessionToken: string;
  readonly eventType: IntegrityEventType;
  readonly tabSwitchCount: number;
  readonly snapshotMinioKey: string | null;
  readonly snapshotSha256: string | null;
  readonly severity: RiskSeverity;
  readonly ipAddress: string | null;
  readonly occurredAt: Date;
}

export interface AggregatedIntegritySession {
  readonly sessionToken: string;
  readonly studentId: string;
  readonly studentName: string;
  readonly studentEmail: string;
  readonly institutionalCode: string | null;
  readonly lessonId: string | null;
  readonly assignmentId: string | null;
  readonly peakSeverity: RiskSeverity;
  readonly maxTabSwitchCount: number;
  readonly eventCount: number;
  readonly snapshotCount: number;
  readonly startedAt: string;
  readonly lastEventAt: string;
  readonly events: RawIntegrityLogEvent[];
}

export function aggregateProctoringSessions(
  logs: readonly RawIntegrityLogEvent[],
  severityFilter?: RiskSeverity,
): AggregatedIntegritySession[] {
  const grouped = new Map<string, RawIntegrityLogEvent[]>();

  for (const log of logs) {
    const key = `${log.studentId}::${log.sessionToken}`;
    let list = grouped.get(key);
    if (!list) {
      list = [];
      grouped.set(key, list);
    }
    list.push(log);
  }

  const sessions: AggregatedIntegritySession[] = [];

  for (const events of grouped.values()) {
    const chronological = [...events].sort(
      (a, b) => a.occurredAt.getTime() - b.occurredAt.getTime(),
    );
    const first = chronological[0];
    const last = chronological[chronological.length - 1];

    let peakSeverity: RiskSeverity = RiskSeverity.LOW;
    let maxTabSwitchCount = 0;
    let snapshotCount = 0;

    for (const ev of chronological) {
      if (SEVERITY_RANK[ev.severity] > SEVERITY_RANK[peakSeverity]) {
        peakSeverity = ev.severity;
      }
      if (ev.tabSwitchCount > maxTabSwitchCount) {
        maxTabSwitchCount = ev.tabSwitchCount;
      }
      if (ev.snapshotMinioKey) {
        snapshotCount += 1;
      }
    }

    if (severityFilter && peakSeverity !== severityFilter) {
      continue;
    }

    sessions.push({
      sessionToken: first.sessionToken,
      studentId: first.studentId,
      studentName: first.studentName,
      studentEmail: first.studentEmail,
      institutionalCode: first.institutionalCode,
      lessonId: first.lessonId,
      assignmentId: first.assignmentId,
      peakSeverity,
      maxTabSwitchCount,
      eventCount: chronological.length,
      snapshotCount,
      startedAt: first.occurredAt.toISOString(),
      lastEventAt: last.occurredAt.toISOString(),
      events: chronological,
    });
  }

  sessions.sort((a, b) => {
    const rankDiff = SEVERITY_RANK[b.peakSeverity] - SEVERITY_RANK[a.peakSeverity];
    if (rankDiff !== 0) {
      return rankDiff;
    }
    if (b.maxTabSwitchCount !== a.maxTabSwitchCount) {
      return b.maxTabSwitchCount - a.maxTabSwitchCount;
    }
    return b.lastEventAt.localeCompare(a.lastEventAt);
  });

  return sessions;
}
