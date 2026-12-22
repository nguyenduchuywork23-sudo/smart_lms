import { Job } from 'bullmq';
import { AcademicWorkflowType } from '@smart-lms/shared';
import { RedisService } from '../../common';
import { StorageService } from '../../modules/storage/storage.service';
import { PrismaService } from '../../prisma';
import { QueuesProducerService } from '../queues-producer.service';
import {
  AcademicWorkflowsProcessor,
  evaluateAtRiskStudentsForSection,
} from './academic-workflows.processor';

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

  it('connects AT_RISK_SCAN -> deduplicated DEADLINE_NUDGE enqueue and records idempotent AuditLog reminder trails without SMTP', async () => {
    const dueSoon = new Date(Date.now() + 6 * 3_600_000);
    const asgnId = '22222222-2222-4222-8222-222222222222';
    const stuDue = '33333333-3333-4333-8333-333333333333';
    const stuExtended = '44444444-4444-4444-8444-444444444444';

    const recordedAuditTargetIds = new Set<string>();
    const enqueuedJobIds = new Set<string>();
    const enqueueMock = jest.fn(async (_payload: unknown, opts?: { jobId?: string }) => {
      if (opts?.jobId) enqueuedJobIds.add(opts.jobId);
      return { id: opts?.jobId ?? 'job-1' };
    });

    const mockProducer = {
      getQueue: jest.fn().mockReturnValue({
        getJob: jest.fn(async (id: string) => (enqueuedJobIds.has(id) ? { id } : null)),
      }),
      enqueueAcademicWorkflow: enqueueMock,
    } as unknown as QueuesProducerService;

    const mockPrisma = {
      courseSection: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: sectionId,
            atRiskThresholdDays: 7,
            enrollments: [
              { userId: stuDue, enrolledAt: new Date(Date.now() - 2 * 86_400_000) },
              { userId: stuExtended, enrolledAt: new Date(Date.now() - 2 * 86_400_000) },
            ],
            assignments: [
              {
                id: asgnId,
                title: 'Lab 4',
                dueDate: dueSoon,
                hardCutOffDate: new Date(Date.now() + 48 * 3_600_000),
                peerReviewEnabled: false,
                peerReviewsPerStudent: 2,
              },
            ],
          },
        ]),
      },
      learningTelemetry: {
        findMany: jest.fn().mockResolvedValue([
          { studentId: stuDue, lastHeartbeatAt: new Date() },
          { studentId: stuExtended, lastHeartbeatAt: new Date() },
        ]),
      },
      assignment: {
        findUnique: jest.fn().mockResolvedValue({
          id: asgnId,
          sectionId,
          title: 'Lab 4',
          dueDate: dueSoon,
          isPublished: true,
        }),
      },
      courseEnrollment: {
        findMany: jest.fn().mockResolvedValue([
          { userId: stuDue },
          { userId: stuExtended },
        ]),
      },
      submission: {
        findMany: jest.fn().mockResolvedValue([
          {
            assignmentId: asgnId,
            studentId: stuExtended,
            latestAttemptNumber: 0,
            effectiveDueDate: new Date(Date.now() + 72 * 3_600_000),
          },
        ]),
      },
      auditLog: {
        findFirst: jest.fn(async ({ where }: { where: { targetId: string } }) =>
          recordedAuditTargetIds.has(where.targetId) ? { id: 'existing' } : null,
        ),
        create: jest.fn(async ({ data }: { data: { targetId: string } }) => {
          recordedAuditTargetIds.add(data.targetId);
          return { id: 'created' };
        }),
      },
    } as unknown as PrismaService;

    const processor = new AcademicWorkflowsProcessor(
      mockPrisma,
      {} as StorageService,
      mockProducer,
    );

    // 1. First AT_RISK_SCAN flags stuDue, records AT_RISK_LEARNER_FLAGGED, and enqueues 1 DEADLINE_NUDGE
    const scan1 = await processor.process({
      name: 'workflow:at_risk_scan',
      attemptsMade: 0,
      data: {
        workflowType: AcademicWorkflowType.AT_RISK_SCAN,
        sectionId,
        triggeredAtIso: new Date().toISOString(),
      },
    } as unknown as Job<never>);

    expect(scan1).toMatchObject({
      workflowType: AcademicWorkflowType.AT_RISK_SCAN,
      processedCount: 1,
    });
    expect(enqueueMock).toHaveBeenCalledTimes(1);

    // 2. Re-running AT_RISK_SCAN same day MUST NOT enqueue duplicate DEADLINE_NUDGE or duplicate AuditLog
    await processor.process({
      name: 'workflow:at_risk_scan',
      attemptsMade: 0,
      data: {
        workflowType: AcademicWorkflowType.AT_RISK_SCAN,
        sectionId,
        triggeredAtIso: new Date().toISOString(),
      },
    } as unknown as Job<never>);
    expect(enqueueMock).toHaveBeenCalledTimes(1);

    // 3. Running DEADLINE_NUDGE records 1 reminder for stuDue (excludes stuExtended)
    const nudge1 = await processor.process({
      name: 'workflow:deadline_nudge',
      attemptsMade: 0,
      data: {
        workflowType: AcademicWorkflowType.DEADLINE_NUDGE,
        sectionId,
        assignmentId: asgnId,
        hoursRemaining: 24,
      },
    } as unknown as Job<never>);
    expect(nudge1).toMatchObject({
      workflowType: AcademicWorkflowType.DEADLINE_NUDGE,
      processedCount: 1,
    });

    // 4. Re-running DEADLINE_NUDGE same day is idempotent -> 0 new duplicates
    const nudge2 = await processor.process({
      name: 'workflow:deadline_nudge',
      attemptsMade: 0,
      data: {
        workflowType: AcademicWorkflowType.DEADLINE_NUDGE,
        sectionId,
        assignmentId: asgnId,
        hoursRemaining: 24,
      },
    } as unknown as Job<never>);
    expect(nudge2).toMatchObject({
      workflowType: AcademicWorkflowType.DEADLINE_NUDGE,
      processedCount: 0,
    });
  });

  it('never creates reminders for missing, cross-section, or errored assignments and deduplicates concurrent AuditLog writes via Redis setNx', async () => {
    const asgnId = '22222222-2222-4222-8222-222222222222';
    const otherSectionId = '99999999-9999-4999-8999-999999999999';
    const stuId = '33333333-3333-4333-8333-333333333333';
    const dueSoon = new Date(Date.now() + 4 * 3_600_000);

    const redisLocks = new Set<string>();
    const mockRedis = {
      setNx: jest.fn(async (k: string) => {
        if (redisLocks.has(k)) return false;
        redisLocks.add(k);
        return true;
      }),
      del: jest.fn(async (k: string) => (redisLocks.delete(k) ? 1 : 0)),
    } as unknown as RedisService;

    const auditCreateMock = jest.fn(async () => ({ id: 'audit-1' }));
    const assignmentFindMock = jest.fn();
    const mockPrisma = {
      assignment: { findUnique: assignmentFindMock },
      courseEnrollment: { findMany: jest.fn().mockResolvedValue([{ userId: stuId }]) },
      submission: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: auditCreateMock,
      },
    } as unknown as PrismaService;

    const processor = new AcademicWorkflowsProcessor(
      mockPrisma,
      {} as StorageService,
      undefined,
      mockRedis,
    );

    const job = {
      name: 'workflow:deadline_nudge',
      attemptsMade: 0,
      data: {
        workflowType: AcademicWorkflowType.DEADLINE_NUDGE,
        sectionId,
        assignmentId: asgnId,
        hoursRemaining: 24,
      },
    } as unknown as Job<never>;

    // 1. Missing assignment -> 0 reminders
    assignmentFindMock.mockResolvedValueOnce(null);
    const missingRes = await processor.process(job);
    expect(missingRes).toMatchObject({ processedCount: 0 });
    expect(auditCreateMock).not.toHaveBeenCalled();

    // 2. Assignment in different section -> 0 reminders
    assignmentFindMock.mockResolvedValueOnce({
      id: asgnId,
      sectionId: otherSectionId,
      title: 'Wrong Section Lab',
      dueDate: dueSoon,
      isPublished: true,
    });
    const crossSecRes = await processor.process(job);
    expect(crossSecRes).toMatchObject({ processedCount: 0 });
    expect(auditCreateMock).not.toHaveBeenCalled();

    // 3. DB query error -> propagates (fail-closed)
    assignmentFindMock.mockRejectedValueOnce(new Error('DB connection dropped'));
    await expect(processor.process(job)).rejects.toThrow('DB connection dropped');
    expect(auditCreateMock).not.toHaveBeenCalled();

    // 4. Two concurrent DEADLINE_NUDGE runs -> atomic Redis setNx ensures strictly 1 AuditLog write
    assignmentFindMock.mockResolvedValue({
      id: asgnId,
      sectionId,
      title: 'Concurrent Lab',
      dueDate: dueSoon,
      isPublished: true,
    });
    const [c1, c2] = await Promise.all([processor.process(job), processor.process(job)]);
    const totalCreated =
      ('processedCount' in c1 ? c1.processedCount : 0) +
      ('processedCount' in c2 ? c2.processedCount : 0);
    expect(totalCreated).toBe(1);
    expect(auditCreateMock).toHaveBeenCalledTimes(1);

    // 5. If DB create throws on first attempt, Redis lock is released so retry succeeds
    redisLocks.clear();
    auditCreateMock.mockRejectedValueOnce(new Error('Transient DB write error'));
    await expect(processor.process(job)).rejects.toThrow('Transient DB write error');
    expect(redisLocks.size).toBe(0);

    auditCreateMock.mockResolvedValueOnce({ id: 'audit-retry-ok' });
    const retryRes = await processor.process(job);
    expect(retryRes).toMatchObject({ processedCount: 1 });
  });
});
