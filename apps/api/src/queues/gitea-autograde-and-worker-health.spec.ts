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
