import { Job } from 'bullmq';
import {
  AutogradeStatus,
  TelemetryRollupMode,
} from '@smart-lms/shared';
import { GiteaApiService } from '../modules/gitea/gitea-api.service';
import { PrismaService } from '../prisma';
import { WorkerHealthService } from '../worker.module';
import { GiteaAutogradeProcessor } from './processors/gitea-autograde.processor';
import { TelemetryRollupProcessor } from './processors/telemetry-rollup.processor';

describe('GiteaAutogradeProcessor, TelemetryRollupProcessor & WorkerHealthService', () => {
  describe('GiteaAutogradeProcessor', () => {
    it('supports synthetic failOnFirstAttempt retry recovery and health probes for US-011 queue monitor', async () => {
      const mockPrisma = {} as unknown as PrismaService;
      const mockGitea = {
        redactCredentialsFromText: (s: string) => s,
      } as unknown as GiteaApiService;

      const processor = new GiteaAutogradeProcessor(mockPrisma, mockGitea);

      // First attempt fails
      await expect(
        processor.process({
          name: 'test-retry',
          attemptsMade: 0,
          data: { failOnFirstAttempt: true },
        } as unknown as Job<never>),
      ).rejects.toThrow(/first-attempt failure/i);

      // Subsequent retry succeeds
      const recovered = await processor.process({
        name: 'test-retry',
        attemptsMade: 1,
        data: { failOnFirstAttempt: true, testProbe: true },
      } as unknown as Job<never>);

      expect(recovered).toEqual({ probe: 'ok' });
    });

    it('redacts embedded Gitea admin tokens when repository fetch fails and marks attempt SYSTEM_ERROR', async () => {
      const savedMode = process.env.AUTOGRADE_SANDBOX_MODE;
      const savedAllow = process.env.ALLOW_IN_PROCESS_AUTOGRADE_SANDBOX;
      process.env.AUTOGRADE_SANDBOX_MODE = 'in-process-dev';
      process.env.ALLOW_IN_PROCESS_AUTOGRADE_SANDBOX = 'true';

      try {
        const attemptId = '11111111-1111-4111-8111-111111111111';
        const updateAttemptMock = jest.fn().mockResolvedValue({});
        const mockPrisma = {
          submissionAttempt: { update: updateAttemptMock },
        } as unknown as PrismaService;

        const giteaService = new GiteaApiService(mockPrisma);
        jest
          .spyOn(giteaService, 'buildInternalAuthenticatedCloneUrl')
          .mockResolvedValue('http://lms-gitea-admin:super_secret_token_999@127.0.0.1:1/org/repo.git');

        const processor = new GiteaAutogradeProcessor(mockPrisma, giteaService);

        await expect(
          processor.process({
            name: 'autograde-commit',
            attemptsMade: 0,
            data: {
              submissionId: '22222222-2222-4222-8222-222222222222',
              attemptId,
              assignmentId: '33333333-3333-4333-8333-333333333333',
              sectionId: '44444444-4444-4444-8444-444444444444',
              studentId: '55555555-5555-4555-8555-555555555555',
              repoOwner: '2026f-cs301-01',
              repoName: 'lab1-stu1',
              cloneUrl: 'http://localhost:3002/2026f-cs301-01/lab1-stu1.git',
              commitSha: 'abcdef1234567',
              branch: 'main',
              timeoutSec: 5,
              maxScore: 100,
              latePenaltyPercent: 10,
              teacherTestFiles: [{ path: 'test.js', content: 'module.exports = () => {};\n' }],
            },
          } as unknown as Job<never>),
        ).rejects.toThrow();

        // Verify RUNNING then SYSTEM_ERROR states and zero leaked secret token
        expect(updateAttemptMock).toHaveBeenCalledWith({
          where: { id: attemptId },
          data: { autogradeStatus: AutogradeStatus.RUNNING },
        });
        const lastCallArg = updateAttemptMock.mock.calls[1]?.[0] as {
          data: { autogradeStatus: string; autogradeLogJson: { systemError: string } };
        };
        expect(lastCallArg.data.autogradeStatus).toBe(AutogradeStatus.SYSTEM_ERROR);
        expect(lastCallArg.data.autogradeLogJson.systemError).not.toContain('super_secret_token_999');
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

    it('TASK 3: updates GradeRecord for valid new attempt superseding earlier auto-graded published grade, while protecting stale, duplicate, and teacher-graded records', async () => {
      const savedMode = process.env.AUTOGRADE_SANDBOX_MODE;
      const savedAllow = process.env.ALLOW_IN_PROCESS_AUTOGRADE_SANDBOX;
      const savedUrl = process.env.AUTOGRADE_RUNNER_URL;
      process.env.AUTOGRADE_SANDBOX_MODE = 'external-runner';
      delete process.env.ALLOW_IN_PROCESS_AUTOGRADE_SANDBOX;

      const http = await import('http');
      let capturedNonce = '';
      let capturedEntry = '';
      const server = http.createServer((req, res) => {
        let data = '';
        req.on('data', (chunk) => {
          data += chunk;
        });
        req.on('end', () => {
          const body = JSON.parse(data) as { entrypoint: string; harnessNonce: string };
          capturedEntry = body.entrypoint;
          capturedNonce = body.harnessNonce;
          const verdictLine = `__SMARTLMS_VERDICT__:${JSON.stringify({
            nonce: capturedNonce,
            teacherTestFile: 'test.js',
            passed: true,
            score: 90,
            totalAssertions: 2,
            passedAssertions: 2,
            failedCount: 0,
          })}\n`;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              exitCode: 0,
              signal: null,
              timedOut: false,
              durationMs: 15,
              stdout: `ok ${capturedEntry}\n${verdictLine}`,
              stderr: '',
              stdoutTruncated: false,
              stderrTruncated: false,
            }),
          );
        });
      });

      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const addr = server.address() as { port: number };
      process.env.AUTOGRADE_RUNNER_URL = `http://127.0.0.1:${addr.port}`;

      const sandboxExec = await import('./sandbox/sandbox-exec.util');
      const runCmdSpy = jest.spyOn(sandboxExec, 'runSandboxedCommand');

      const basePayload = {
        submissionId: '22222222-2222-4222-8222-222222222222',
        assignmentId: '33333333-3333-4333-8333-333333333333',
        sectionId: '44444444-4444-4444-8444-444444444444',
        studentId: '55555555-5555-4555-8555-555555555555',
        repoOwner: '2026f-cs301-01',
        repoName: 'lab1-stu1',
        cloneUrl: 'http://localhost:3002/2026f-cs301-01/lab1-stu1.git',
        commitSha: 'abcdef1234567',
        branch: 'main',
        timeoutSec: 5,
        maxScore: 100,
        latePenaltyPercent: 10,
        teacherTestFiles: [{ path: 'test.js', content: 'module.exports = () => {};\n' }],
      };

      const makeMockGitOk = () => {
        runCmdSpy.mockResolvedValue({
          exitCode: 0,
          signal: null,
          stdout: '',
          stderr: '',
          stdoutTruncated: false,
          stderrTruncated: false,
          timedOut: false,
          durationMs: 5,
          workDir: '/tmp/fake',
          workDirCleaned: false,
        });
      };

      const mockGitea = {
        buildInternalAuthenticatedCloneUrl: jest.fn().mockResolvedValue('http://127.0.0.1/repo.git'),
        redactCredentialsFromText: (s: string) => s,
      } as unknown as GiteaApiService;

      try {
        // Case A: Valid new attempt (attemptNumber=2 == latestAttemptNumber=2) supersedes earlier auto-graded published GradeRecord (graderId: null, isPublished: true)
        makeMockGitOk();
        const gradeUpdateManyA = jest.fn().mockResolvedValue({ count: 1 });
        const subUpdateManyA = jest.fn().mockResolvedValue({ count: 1 });
        const txA = {
          submission: {
            findUnique: jest.fn().mockResolvedValue({
              id: basePayload.submissionId,
              latestAttemptNumber: 2,
              status: 'SUBMITTED',
              gradeRecord: {
                id: 'grade-1',
                attemptId: 'att-1',
                graderId: null,
                isPublished: true,
              },
            }),
            updateMany: subUpdateManyA,
          },
          submissionAttempt: {
            findUnique: jest.fn().mockResolvedValue({
              id: '11111111-1111-4111-8111-111111111102',
              attemptNumber: 2,
              autogradeStatus: AutogradeStatus.RUNNING,
            }),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          },
          gradeRecord: { updateMany: gradeUpdateManyA },
        };
        const prismaA = {
          submissionAttempt: {
            findUnique: jest.fn().mockResolvedValue({
              id: '11111111-1111-4111-8111-111111111102',
              attemptNumber: 2,
              autogradeStatus: AutogradeStatus.QUEUED,
            }),
            update: jest.fn().mockResolvedValue({}),
          },
          $transaction: jest.fn(async (fn: (tx: typeof txA) => Promise<void>) => fn(txA)),
        } as unknown as PrismaService;

        const resA = await new GiteaAutogradeProcessor(prismaA, mockGitea).process({
          name: 'autograde-commit',
          attemptsMade: 0,
          data: { ...basePayload, attemptId: '11111111-1111-4111-8111-111111111102' },
        } as unknown as Job<never>);

        expect(resA).toMatchObject({ autogradeStatus: AutogradeStatus.PASSED, autogradeScore: 90, finalScore: 81 });
        expect(gradeUpdateManyA).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { submissionId: basePayload.submissionId, graderId: null },
            data: expect.objectContaining({
              attemptId: '11111111-1111-4111-8111-111111111102',
              rawScore: 90,
              finalScore: 81,
              isPublished: true,
            }),
          }),
        );
        expect(subUpdateManyA).toHaveBeenCalled();

        // Case B: Stale attempt (attemptNumber=1 < latestAttemptNumber=2) MUST NOT overwrite GradeRecord
        makeMockGitOk();
        const gradeUpdateManyB = jest.fn();
        const subUpdateManyB = jest.fn();
        const txB = {
          submission: {
            findUnique: jest.fn().mockResolvedValue({
              id: basePayload.submissionId,
              latestAttemptNumber: 2,
              status: 'GRADED',
              gradeRecord: { id: 'grade-1', attemptId: 'att-2', graderId: null, isPublished: true },
            }),
            updateMany: subUpdateManyB,
          },
          submissionAttempt: {
            findUnique: jest.fn().mockResolvedValue({
              id: '11111111-1111-4111-8111-111111111101',
              attemptNumber: 1,
              autogradeStatus: AutogradeStatus.RUNNING,
            }),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          },
          gradeRecord: { updateMany: gradeUpdateManyB },
        };
        const prismaB = {
          submissionAttempt: {
            findUnique: jest.fn().mockResolvedValue({
              id: '11111111-1111-4111-8111-111111111101',
              attemptNumber: 1,
              autogradeStatus: AutogradeStatus.QUEUED,
            }),
            update: jest.fn().mockResolvedValue({}),
          },
          $transaction: jest.fn(async (fn: (tx: typeof txB) => Promise<void>) => fn(txB)),
        } as unknown as PrismaService;
        await new GiteaAutogradeProcessor(prismaB, mockGitea).process({
          name: 'autograde-commit',
          attemptsMade: 0,
          data: { ...basePayload, attemptId: '11111111-1111-4111-8111-111111111101' },
        } as unknown as Job<never>);
        expect(gradeUpdateManyB).not.toHaveBeenCalled();
        expect(subUpdateManyB).not.toHaveBeenCalled();

        // Case C: Concurrent teacher grading (gradeRecord.updateMany returns count=0) MUST NOT overwrite Submission.status
        makeMockGitOk();
        const subUpdateManyC = jest.fn();
        const txC = {
          submission: {
            findUnique: jest.fn().mockResolvedValue({
              id: basePayload.submissionId,
              latestAttemptNumber: 2,
              status: 'SUBMITTED',
              gradeRecord: { id: 'grade-1', attemptId: 'att-1', graderId: null, isPublished: true },
            }),
            updateMany: subUpdateManyC,
          },
          submissionAttempt: {
            findUnique: jest.fn().mockResolvedValue({
              id: '11111111-1111-4111-8111-111111111103',
              attemptNumber: 2,
              autogradeStatus: AutogradeStatus.RUNNING,
            }),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          },
          gradeRecord: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
        };
        const prismaC = {
          submissionAttempt: {
            findUnique: jest.fn().mockResolvedValue({
              id: '11111111-1111-4111-8111-111111111103',
              attemptNumber: 2,
              autogradeStatus: AutogradeStatus.QUEUED,
            }),
            update: jest.fn().mockResolvedValue({}),
          },
          $transaction: jest.fn(async (fn: (tx: typeof txC) => Promise<void>) => fn(txC)),
        } as unknown as PrismaService;
        await new GiteaAutogradeProcessor(prismaC, mockGitea).process({
          name: 'autograde-commit',
          attemptsMade: 0,
          data: { ...basePayload, attemptId: '11111111-1111-4111-8111-111111111103' },
        } as unknown as Job<never>);
        expect(subUpdateManyC).not.toHaveBeenCalled();

        // Case D: Already-finalized duplicate/retry job MUST skip immediately without touching DB
        const updateAttemptD = jest.fn();
        const prismaD = {
          submissionAttempt: {
            findUnique: jest.fn().mockResolvedValue({
              id: '11111111-1111-4111-8111-111111111104',
              attemptNumber: 2,
              autogradeStatus: AutogradeStatus.PASSED,
            }),
            update: updateAttemptD,
          },
        } as unknown as PrismaService;
        const resD = await new GiteaAutogradeProcessor(prismaD, mockGitea).process({
          name: 'autograde-commit',
          attemptsMade: 1,
          data: { ...basePayload, attemptId: '11111111-1111-4111-8111-111111111104' },
        } as unknown as Job<never>);
        expect(resD).toMatchObject({ autogradeStatus: AutogradeStatus.PASSED, stderrExcerpt: 'Skipped: attempt already finalized' });
        expect(updateAttemptD).not.toHaveBeenCalled();
      } finally {
        runCmdSpy.mockRestore();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        if (savedMode === undefined) delete process.env.AUTOGRADE_SANDBOX_MODE;
        else process.env.AUTOGRADE_SANDBOX_MODE = savedMode;
        if (savedAllow === undefined) delete process.env.ALLOW_IN_PROCESS_AUTOGRADE_SANDBOX;
        else process.env.ALLOW_IN_PROCESS_AUTOGRADE_SANDBOX = savedAllow;
        if (savedUrl === undefined) delete process.env.AUTOGRADE_RUNNER_URL;
        else process.env.AUTOGRADE_RUNNER_URL = savedUrl;
      }
    });
  });

  describe('TelemetryRollupProcessor', () => {
    it('aggregates credited lesson telemetry into CourseEnrollment.attendanceRate', async () => {
      const sectionId = '11111111-1111-4111-8111-111111111111';
      const studentId = '22222222-2222-4222-8222-222222222222';
      const updateEnrollMock = jest.fn().mockResolvedValue({});

      const mockPrisma = {
        courseEnrollment: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'enroll-1',
              sectionId,
              userId: studentId,
              attendanceRate: 0,
            },
          ]),
          update: updateEnrollMock,
        },
        lesson: {
          findMany: jest.fn().mockResolvedValue([
            { id: 'lesson-1', module: { sectionId } },
            { id: 'lesson-2', module: { sectionId } },
            { id: 'lesson-3', module: { sectionId } },
            { id: 'lesson-4', module: { sectionId } },
          ]),
        },
        learningTelemetry: {
          findMany: jest.fn().mockResolvedValue([
            { sectionId, studentId, lessonId: 'lesson-1' },
            { sectionId, studentId, lessonId: 'lesson-2' },
            { sectionId, studentId, lessonId: 'lesson-3' },
          ]),
        },
      } as unknown as PrismaService;

      const processor = new TelemetryRollupProcessor(mockPrisma);
      const res = await processor.process({
        name: 'rollup-telemetry',
        attemptsMade: 0,
        data: {
          mode: TelemetryRollupMode.SECTION_SWEEP,
          sectionId,
          triggeredAtIso: new Date().toISOString(),
        },
      } as unknown as Job<never>);

      expect(res).toMatchObject({
        processedEnrollments: 1,
        updatedAttendanceCount: 1,
      });
      expect(updateEnrollMock).toHaveBeenCalledWith({
        where: { id: 'enroll-1' },
        data: { attendanceRate: 75 },
      });
    });
  });

  describe('WorkerHealthService', () => {
    it('reports degraded status cleanly when database query rejects', async () => {
      const mockPrisma = {
        $queryRaw: jest.fn().mockRejectedValue(new Error('DB offline')),
      } as unknown as PrismaService;

      const prevHost = process.env.REDIS_HOST;
      const prevPort = process.env.REDIS_PORT;
      process.env.REDIS_HOST = '127.0.0.1';
      process.env.REDIS_PORT = '1'; // unreachable port

      const healthService = new WorkerHealthService(mockPrisma);
      const internalClient = (
        healthService as unknown as { redisProbeClient: { connect: () => Promise<void>; disconnect: () => void; status: string } }
      ).redisProbeClient;
      jest.spyOn(internalClient, 'connect').mockRejectedValue(new Error('Redis offline'));

      const report = await healthService.checkHealth();
      await healthService.onModuleDestroy();

      process.env.REDIS_HOST = prevHost;
      process.env.REDIS_PORT = prevPort;

      expect(report.status).toBe('degraded');
      expect(report.checks.database).toBe('down');
      expect(report.checks.redis).toBe('down');
      expect(report.autogradeEnabled).toBe(false);
      expect(report.activeQueues).toHaveLength(4);
      expect(report.disabledQueues).toEqual(['gitea-autograde']);
      expect(report.queues).toHaveLength(4);
    });
  });
});
