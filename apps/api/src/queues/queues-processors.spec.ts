import { NotFoundException } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import * as crypto from 'crypto';
import { Readable } from 'stream';
import {
  AutogradeStatus,
  AcademicWorkflowType,
  CurriculumUnlockTriggerReason,
  LMS_QUEUE_NAMES,
  LogicOperator,
  SettingCategory,
  UnlockTargetType,
} from '@smart-lms/shared';
import { GiteaApiService } from '../modules/gitea/gitea-api.service';
import { StorageService } from '../modules/storage/storage.service';
import { PrismaService } from '../prisma';
import { AcademicWorkflowsProcessor } from './processors/academic-workflows.processor';
import {
  CurriculumUnlockProcessor,
  evaluateUnlockRule,
} from './processors/curriculum-unlock.processor';
import { GiteaAutogradeProcessor } from './processors/gitea-autograde.processor';
import {
  SubmissionIntegrityProcessor,
  verifyFileMagicBytes,
} from './processors/submission-integrity.processor';
import {
  ALL_QUEUE_NAMES,
  buildBullRedisConnectionOptions,
  BUSINESS_QUEUE_NAMES,
  isGiteaAutogradeQueueEnabled,
  resolveActiveQueueNames,
  resolveDisabledQueueNames,
  resolveQueueConcurrency,
} from './queues.constants';
import { QueuesProducerService } from './queues-producer.service';
import { QueuesWorkerModule } from './queues-worker.module';

describe('BullMQ Queue Infrastructure & Processors', () => {
  describe('Canonical Queue Registry', () => {
    it('exports all 5 canonical queues from ARCHITECTURE_SPEC.md and defaults Redis to db 1', () => {
      expect(ALL_QUEUE_NAMES).toEqual([
        'gitea-autograde',
        'submission-integrity',
        'curriculum-unlock',
        'telemetry-rollup',
        'academic-workflows',
      ]);

      const prevDb = process.env.REDIS_QUEUE_DB;
      delete process.env.REDIS_QUEUE_DB;
      const conn = buildBullRedisConnectionOptions();
      expect(conn.db).toBe(1);
      expect(conn.maxRetriesPerRequest).toBeNull();
      if (prevDb !== undefined) {
        process.env.REDIS_QUEUE_DB = prevDb;
      }

      // Verify t3.small-safe concurrency defaults and env overrides
      expect(resolveQueueConcurrency({})).toEqual({
        'gitea-autograde': 1,
        'submission-integrity': 2,
        'curriculum-unlock': 2,
        'telemetry-rollup': 1,
        'academic-workflows': 1,
      });
      expect(
        resolveQueueConcurrency({
          WORKER_CONCURRENCY: '1',
          WORKER_CONCURRENCY_INTEGRITY: '4',
          WORKER_CONCURRENCY_AUTOGRADE: '2',
        }),
      ).toEqual({
        'gitea-autograde': 2,
        'submission-integrity': 4,
        'curriculum-unlock': 1,
        'telemetry-rollup': 1,
        'academic-workflows': 1,
      });
    });

    it('QueuesProducerService inspects metrics, retries failed jobs, and throws 404 on unknown queue', async () => {
      const retryMock = jest.fn().mockResolvedValue(undefined);
      const makeMockQueue = (): Queue =>
        ({
          getJobCounts: jest.fn().mockResolvedValue({
            waiting: 1,
            active: 0,
            completed: 5,
            failed: 1,
            delayed: 0,
          }),
          isPaused: jest.fn().mockResolvedValue(false),
          getFailed: jest.fn().mockResolvedValue([
            {
              id: 'job-42',
              name: 'autograde-commit',
              failedReason: 'Timeout',
              stacktrace: ['Error: Timeout'],
              attemptsMade: 2,
              timestamp: 1700000000000,
            },
          ]),
          getJob: jest.fn().mockImplementation((id: string) =>
            Promise.resolve(id === 'job-42' ? { id: 'job-42', retry: retryMock } : null),
          ),
        }) as unknown as Queue;

      const producer = new QueuesProducerService(
        makeMockQueue(),
        makeMockQueue(),
        makeMockQueue(),
        makeMockQueue(),
        makeMockQueue(),
      );

      const snapshots = await producer.inspectAllQueues();
      expect(snapshots).toHaveLength(5);
      expect(snapshots[0]?.queueName).toBe(LMS_QUEUE_NAMES.GITEA_AUTOGRADE);
      expect(snapshots[0]?.failedJobs[0]?.jobId).toBe('job-42');

      const retryRes = await producer.retryFailedJob('gitea-autograde', 'job-42');
      expect(retryRes).toEqual({ retried: true });
      expect(retryMock).toHaveBeenCalledTimes(1);

      expect(() => producer.getQueue('non-existent-queue')).toThrow(NotFoundException);
    });
  });

  describe('SubmissionIntegrityProcessor & Magic Header Verification', () => {
    it('verifies PDF magic headers and rejects disguised Windows PE executables', () => {
      const validPdfHeader = Buffer.from('%PDF-1.7\n%stub', 'ascii');
      expect(verifyFileMagicBytes(validPdfHeader, 'application/pdf')).toBe(true);

      const exeDisguisedAsPdf = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]);
      expect(verifyFileMagicBytes(exeDisguisedAsPdf, 'application/pdf')).toBe(false);
      expect(verifyFileMagicBytes(exeDisguisedAsPdf, 'text/plain')).toBe(false);
    });

    it('streams object from StorageService, validates SHA-256 + magic bytes, and updates SubmissionAttempt', async () => {
      const pdfBuffer = Buffer.from('%PDF-1.7\nHello Smart LMS Integrity Test\n%%EOF', 'utf8');
      const expectedSha256 = crypto.createHash('sha256').update(pdfBuffer).digest('hex');

      const updateAttemptMock = jest.fn().mockResolvedValue({});
      const mockPrisma = {
        submissionAttempt: { update: updateAttemptMock },
      } as unknown as PrismaService;

      const mockStorage = {
        getObjectStream: jest.fn().mockImplementation(() => Promise.resolve(Readable.from([pdfBuffer]))),
      } as unknown as StorageService;

      const processor = new SubmissionIntegrityProcessor(mockPrisma, mockStorage);
      const attemptId = '11111111-1111-4111-8111-111111111111';
      const submissionId = '22222222-2222-4222-8222-222222222222';

      const validJob = {
        name: 'verify-object-checksum',
        attemptsMade: 0,
        data: {
          attemptId,
          submissionId,
          bucket: 'lms-submissions',
          minioKey: 'sec/submission/sub/file.pdf',
          expectedSha256,
          declaredMimeType: 'application/pdf',
          declaredFileSize: pdfBuffer.byteLength,
        },
      } as unknown as Job<never>;

      const res = await processor.process(validJob);
      expect(res).toEqual({
        attemptId,
        checksumVerified: true,
        computedSha256: expectedSha256,
        magicMimeMatched: true,
        actualByteSize: pdfBuffer.byteLength,
        failureReason: undefined,
      });
      expect(updateAttemptMock).toHaveBeenCalledWith({
        where: { id: attemptId },
        data: { checksumVerified: true },
      });
    });
  });

  describe('CurriculumUnlockProcessor & DAG Rule Evaluator', () => {
    it('evaluates AND / OR prerequisite conditions accurately', () => {
      const lessonA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      const lessonB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
      const telemetryMap = new Map([
        [lessonA, { watchPercent: 90, bestQuizScore: null }],
        [lessonB, { watchPercent: 100, bestQuizScore: 65 }],
      ]);

      const andRule = {
        targetType: UnlockTargetType.LESSON,
        targetModuleId: null,
        targetLessonId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        targetAssignmentId: null,
        sourceLessonId: null,
        ruleOperator: LogicOperator.AND,
        minWatchPercent: null,
        minQuizScore: null,
        conditionsJson: [
          { sourceLessonId: lessonA, minWatchPercent: 85 },
          { sourceLessonId: lessonB, minQuizScore: 80 },
        ],
      };

      expect(evaluateUnlockRule(andRule, telemetryMap)).toBe(false);
      expect(
        evaluateUnlockRule({ ...andRule, ruleOperator: LogicOperator.OR }, telemetryMap),
      ).toBe(true);
    });

    it('computes unlocked entities and updates student attendanceRate', async () => {
      const sectionId = '11111111-1111-4111-8111-111111111111';
      const studentId = '22222222-2222-4222-8222-222222222222';
      const modId = '33333333-3333-4333-8333-333333333333';
      const lesson1Id = '44444444-4444-4444-8444-444444444444';
      const lesson2Id = '55555555-5555-4555-8555-555555555555';

      const updateManyMock = jest.fn().mockResolvedValue({ count: 1 });
      const mockPrisma = {
        module: {
          findMany: jest.fn().mockResolvedValue([
            { id: modId, lessons: [{ id: lesson1Id }, { id: lesson2Id }] },
          ]),
        },
        assignment: { findMany: jest.fn().mockResolvedValue([]) },
        unlockRule: {
          findMany: jest.fn().mockResolvedValue([
            {
              targetType: UnlockTargetType.LESSON,
              targetModuleId: null,
              targetLessonId: lesson2Id,
              targetAssignmentId: null,
              sourceLessonId: lesson1Id,
              ruleOperator: LogicOperator.AND,
              minWatchPercent: 85,
              minQuizScore: null,
              conditionsJson: null,
            },
          ]),
        },
        learningTelemetry: {
          findMany: jest.fn().mockResolvedValue([
            {
              lessonId: lesson1Id,
              watchPercent: 92,
              bestQuizScore: null,
              attendanceCredited: true,
            },
          ]),
        },
        courseEnrollment: { updateMany: updateManyMock },
      } as unknown as PrismaService;

      const processor = new CurriculumUnlockProcessor(mockPrisma);
      const result = await processor.process({
        name: 'evaluate-unlock-dag',
        attemptsMade: 0,
        data: {
          sectionId,
          studentId,
          triggerReason: CurriculumUnlockTriggerReason.HEARTBEAT_THRESHOLD,
        },
      } as unknown as Job<never>);

      expect(result).toEqual({
        sectionId,
        studentId,
        unlockedModuleIds: [modId],
        unlockedLessonIds: [lesson1Id, lesson2Id],
        unlockedAssignmentIds: [],
        attendanceRate: 50,
      });
      expect(updateManyMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('AcademicWorkflowsProcessor (Peer Review Derangement & Masked System Backup)', () => {
    it('dispatches double-blind peer reviews with zero self-assignments and masks secrets in backups', async () => {
      const createdPairs: Array<{ submissionId: string; reviewerStudentId: string }> = [];
      const auditCreateMock = jest.fn().mockResolvedValue({});

      const mockPrisma = {
        submission: {
          findMany: jest.fn().mockResolvedValue([
            { id: 'sub-1', studentId: 'stu-1' },
            { id: 'sub-2', studentId: 'stu-2' },
            { id: 'sub-3', studentId: 'stu-3' },
          ]),
        },
        peerReviewAssignment: {
          createMany: jest.fn().mockImplementation(({ data }: { data: typeof createdPairs }) => {
            createdPairs.push(...data);
            return Promise.resolve({ count: data.length });
          }),
        },
        systemSetting: {
          findMany: jest.fn().mockResolvedValue([
            {
              key: 'gitea.adminToken',
              category: SettingCategory.GITEA,
              isSecret: true,
              description: 'Token',
              updatedAt: new Date('2026-12-02T00:00:00Z'),
              valueJson: 'raw-secret-token',
            },
          ]),
        },
        academicTerm: { findMany: jest.fn().mockResolvedValue([]) },
        department: { findMany: jest.fn().mockResolvedValue([]) },
        course: { findMany: jest.fn().mockResolvedValue([]) },
        courseSection: { findMany: jest.fn().mockResolvedValue([]) },
        auditLog: { create: auditCreateMock },
      } as unknown as PrismaService;

      let uploadedPayload: Record<string, unknown> | undefined;
      const mockStorage = {
        putJsonSnapshot: jest
          .fn()
          .mockImplementation((bucket: string, key: string, payload: Record<string, unknown>) => {
            uploadedPayload = payload;
            return Promise.resolve({ bucket, key, byteLength: 256 });
          }),
      } as unknown as StorageService;

      const processor = new AcademicWorkflowsProcessor(mockPrisma, mockStorage);

      const prResult = await processor.process({
        name: 'workflow:peer_review_dispatch',
        attemptsMade: 0,
        data: {
          workflowType: AcademicWorkflowType.PEER_REVIEW_DISPATCH,
          sectionId: '11111111-1111-4111-8111-111111111111',
          assignmentId: '22222222-2222-4222-8222-222222222222',
          reviewsPerStudent: 2,
        },
      } as unknown as Job<never>);

      expect(prResult).toMatchObject({
        workflowType: AcademicWorkflowType.PEER_REVIEW_DISPATCH,
        processedCount: 6,
      });
      // Guarantee zero self-review
      for (const pair of createdPairs) {
        const subIndex = pair.submissionId.split('-')[1];
        const revIndex = pair.reviewerStudentId.split('-')[1];
        expect(subIndex).not.toBe(revIndex);
      }

      const backupResult = await processor.process({
        name: 'workflow:system_backup_snapshot',
        attemptsMade: 0,
        data: {
          workflowType: AcademicWorkflowType.SYSTEM_BACKUP_SNAPSHOT,
          triggeredAtIso: new Date().toISOString(),
        },
      } as unknown as Job<never>);

      expect(backupResult).toMatchObject({
        workflowType: AcademicWorkflowType.SYSTEM_BACKUP_SNAPSHOT,
        processedCount: 1,
      });
      const exportedSettings = uploadedPayload?.settings as Array<{ valueJson: unknown }>;
      expect(exportedSettings[0]?.valueJson).toBe('[REDACTED_SECRET]');
      expect(auditCreateMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('Independent gitea-autograde Toggle & Stale-Job / Grade Protection', () => {
    it('registers only the 4 business queues when gitea-autograde is disabled and enables all 5 when properly configured', () => {
      const bizOnlyEnv: NodeJS.ProcessEnv = {
        NODE_ENV: 'production',
        ENABLE_GITEA_AUTOGRADE: 'false',
        AUTOGRADE_SANDBOX_MODE: 'disabled',
      };
      expect(isGiteaAutogradeQueueEnabled(bizOnlyEnv)).toBe(false);
      expect(resolveActiveQueueNames(bizOnlyEnv)).toEqual(BUSINESS_QUEUE_NAMES);
      expect(resolveDisabledQueueNames(bizOnlyEnv)).toEqual(['gitea-autograde']);

      const bizMod = QueuesWorkerModule.register(bizOnlyEnv);
      expect(bizMod.providers).not.toContain(GiteaAutogradeProcessor);
      expect(bizMod.providers).toContain(SubmissionIntegrityProcessor);
      expect(bizMod.providers).toContain(CurriculumUnlockProcessor);
      expect(bizMod.providers).toContain(AcademicWorkflowsProcessor);

      // Even if ENABLE_GITEA_AUTOGRADE=true, production MUST reject in-process-dev
      const prodUnsafeEnv: NodeJS.ProcessEnv = {
        NODE_ENV: 'production',
        ENABLE_GITEA_AUTOGRADE: 'true',
        AUTOGRADE_SANDBOX_MODE: 'in-process-dev',
        ALLOW_IN_PROCESS_AUTOGRADE_SANDBOX: 'true',
      };
      expect(isGiteaAutogradeQueueEnabled(prodUnsafeEnv)).toBe(false);
      expect(QueuesWorkerModule.register(prodUnsafeEnv).providers).not.toContain(
        GiteaAutogradeProcessor,
      );

      // Explicit external runner enables gitea-autograde
      const extEnv: NodeJS.ProcessEnv = {
        NODE_ENV: 'production',
        ENABLE_GITEA_AUTOGRADE: 'true',
        AUTOGRADE_SANDBOX_MODE: 'external-runner',
        AUTOGRADE_RUNNER_URL: 'http://sandbox-runner:8088',
      };
      expect(isGiteaAutogradeQueueEnabled(extEnv)).toBe(true);
      expect(resolveActiveQueueNames(extEnv)).toEqual(ALL_QUEUE_NAMES);
      expect(resolveDisabledQueueNames(extEnv)).toEqual([]);
      expect(QueuesWorkerModule.register(extEnv).providers).toContain(
        GiteaAutogradeProcessor,
      );
    });

    it('skips duplicate finalized attempts and prevents late retries from overwriting finalized status with SYSTEM_ERROR', async () => {
      const savedMode = process.env.AUTOGRADE_SANDBOX_MODE;
      const savedAllow = process.env.ALLOW_IN_PROCESS_AUTOGRADE_SANDBOX;
      process.env.AUTOGRADE_SANDBOX_MODE = 'in-process-dev';
      process.env.ALLOW_IN_PROCESS_AUTOGRADE_SANDBOX = 'true';

      try {
        const attemptUpdateMock = jest.fn();
        const attemptUpdateManyMock = jest.fn().mockResolvedValue({ count: 0 });
        const mockPrisma = {
          submissionAttempt: {
            findUnique: jest.fn().mockResolvedValue({
              id: '11111111-1111-4111-8111-111111111111',
              attemptNumber: 1,
              autogradeStatus: AutogradeStatus.PASSED,
            }),
            update: attemptUpdateMock,
            updateMany: attemptUpdateManyMock,
          },
          assignment: {
            findUnique: jest.fn().mockResolvedValue({ autogradeConfigJson: null }),
          },
        } as unknown as PrismaService;

        const mockGitea = {
          redactCredentialsFromText: (s: string) => s,
        } as unknown as GiteaApiService;

        const processor = new GiteaAutogradeProcessor(mockPrisma, mockGitea);
        const basePayload = {
          submissionId: '22222222-2222-4222-8222-222222222222',
          attemptId: '11111111-1111-4111-8111-111111111111',
          assignmentId: '33333333-3333-4333-8333-333333333333',
          sectionId: '44444444-4444-4444-8444-444444444444',
          studentId: '55555555-5555-4555-8555-555555555555',
          repoOwner: 'lms-submissions',
          repoName: 'demo-repo',
          cloneUrl: 'http://gitea:3000/lms-submissions/demo-repo.git',
          commitSha: 'a'.repeat(40),
          maxScore: 100,
          latePenaltyPercent: 0,
          timeoutSec: 10,
        };

        const skippedRes = await processor.process({
          name: 'autograde-commit',
          attemptsMade: 1,
          data: basePayload,
        } as unknown as Job<never>);
        expect(skippedRes).toMatchObject({
          autogradeStatus: AutogradeStatus.PASSED,
          stderrExcerpt: 'Skipped: attempt already finalized',
        });
        expect(attemptUpdateMock).not.toHaveBeenCalled();

        // Now simulate missing teacherTestFiles on a QUEUED attempt -> fails closed & guards updateMany
        (mockPrisma.submissionAttempt.findUnique as jest.Mock).mockResolvedValueOnce({
          id: basePayload.attemptId,
          attemptNumber: 1,
          autogradeStatus: AutogradeStatus.QUEUED,
        });
        await expect(
          processor.process({
            name: 'autograde-commit',
            attemptsMade: 0,
            data: basePayload,
          } as unknown as Job<never>),
        ).rejects.toThrow(/TRUSTED_TEACHER_TESTS_REQUIRED/i);

        expect(attemptUpdateManyMock).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              id: basePayload.attemptId,
              autogradeStatus: {
                in: [
                  AutogradeStatus.NOT_APPLICABLE,
                  AutogradeStatus.QUEUED,
                  AutogradeStatus.RUNNING,
                ],
              },
            },
          }),
        );
      } finally {
        if (savedMode === undefined) {
          delete process.env.AUTOGRADE_SANDBOX_MODE;
        } else {
          process.env.AUTOGRADE_SANDBOX_MODE = savedMode;
        }
        if (savedAllow === undefined) {
          delete process.env.ALLOW_IN_PROCESS_AUTOGRADE_SANDBOX;
        } else {
          process.env.ALLOW_IN_PROCESS_AUTOGRADE_SANDBOX = savedAllow;
        }
      }
    });
  });
});
