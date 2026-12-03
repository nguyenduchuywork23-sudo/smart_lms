import { evaluateAtRiskStudentsForSection } from './academic-workflows.processor';

describe('evaluateAtRiskStudentsForSection (US-030 Early Warning Detector)', () => {
  const now = new Date('2026-11-15T12:00:00.000Z');
  const sectionId = '11111111-1111-4111-8111-111111111111';

  it('flags inactive learners (>= threshold) and upcoming < 24h deadlines while excluding submitted or extended students', () => {
    const findings = evaluateAtRiskStudentsForSection({
      sectionId,
      atRiskThresholdDays: 7,
      now,
      students: [
        // Student 1: inactive for 9 days (>= 7)
        {
          studentId: 'stu-inactive',
          enrolledAt: new Date('2026-10-01T00:00:00Z'),
          lastHeartbeatAt: new Date('2026-11-06T10:00:00Z'),
        },
        // Student 2: active yesterday, unsubmitted assignment due in 12h (< 24h)
        {
          studentId: 'stu-deadline',
          enrolledAt: new Date('2026-10-01T00:00:00Z'),
          lastHeartbeatAt: new Date('2026-11-14T18:00:00Z'),
        },
        // Student 3: active yesterday, ALREADY submitted assignment -> NOT at risk
        {
          studentId: 'stu-submitted',
          enrolledAt: new Date('2026-10-01T00:00:00Z'),
          lastHeartbeatAt: new Date('2026-11-14T18:00:00Z'),
        },
        // Student 4: active yesterday, approved extension pushes effectiveDueDate +5 days -> NOT at risk
        {
          studentId: 'stu-extended',
          enrolledAt: new Date('2026-10-01T00:00:00Z'),
          lastHeartbeatAt: new Date('2026-11-14T18:00:00Z'),
        },
        // Duplicate enrollment guard check (idempotent deduplication)
        {
          studentId: 'stu-inactive',
          enrolledAt: new Date('2026-10-01T00:00:00Z'),
          lastHeartbeatAt: new Date('2026-11-06T10:00:00Z'),
        },
      ],
      publishedAssignments: [
        {
          assignmentId: 'asgn-due-soon',
          title: 'Lab 3',
          dueDate: new Date('2026-11-16T00:00:00.000Z'), // +12h from now
        },
      ],
      submissions: [
        {
          assignmentId: 'asgn-due-soon',
          studentId: 'stu-submitted',
          latestAttemptNumber: 1,
          effectiveDueDate: null,
        },
        {
          assignmentId: 'asgn-due-soon',
          studentId: 'stu-extended',
          latestAttemptNumber: 0,
          effectiveDueDate: new Date('2026-11-20T00:00:00.000Z'),
        },
      ],
    });

    expect(findings).toHaveLength(2);
    expect(findings.map((f) => f.studentId)).toEqual(['stu-inactive', 'stu-deadline']);
    expect(findings[0]?.reasons).toContain('INACTIVE_9D');
    expect(findings[0]?.reasons).toContain('DEADLINE_UNDER_24H:asgn-due-soon');
    expect(findings[0]?.dedupeKey).toBe(`atrisk-${sectionId}-stu-inactive-2026-11-15`);
    expect(findings[1]?.reasons).toEqual(['DEADLINE_UNDER_24H:asgn-due-soon']);
  });
});
