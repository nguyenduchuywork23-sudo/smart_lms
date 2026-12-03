import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Job } from 'bullmq';
import * as fs from 'fs/promises';
import * as path from 'path';
import {
  AutogradeConfigSchema,
  AutogradeStatus,
  AutogradeTeacherFileOverlay,
  GiteaAutogradeJobPayload,
  GiteaAutogradeJobPayloadSchema,
  GiteaAutogradeJobResult,
  SubmissionStatus,
} from '@smart-lms/shared';
import { GiteaApiService } from '../../modules/gitea/gitea-api.service';
import { applyLatePenaltyToScore } from '../../modules/submissions/late-penalty.calculator';
import { PrismaService } from '../../prisma';
import {
  LMS_BULLMQ_CONFIG_KEY,
  QUEUE_CONCURRENCY,
  QUEUE_NAMES,
} from '../queues.constants';
import {
  runSandboxedCommand,
  withIsolatedSandboxDir,
} from '../sandbox/sandbox-exec.util';

interface SyntheticProbePayload {
  readonly healthProbe?: boolean;
  readonly testProbe?: boolean;
  readonly simulateFailure?: boolean;
  readonly failOnFirstAttempt?: boolean;
}

/**
 * Overlays authoritative teacher test files onto the cloned student workspace,
 * preventing student commits from deleting or tampering with grading assertions.
 */
export async function applyTeacherTestOverlay(
  workDir: string,
  teacherFiles: readonly AutogradeTeacherFileOverlay[],
): Promise<string[]> {
  if (teacherFiles.length === 0) {
    return [];
  }

  const resolvedRoot = path.resolve(workDir);
  const writtenRelativePaths: string[] = [];

  for (const file of teacherFiles) {
    const cleanRel = file.path.trim().replace(/\\/g, '/');
    if (
      !cleanRel ||
      cleanRel.startsWith('/') ||
      cleanRel.includes('..') ||
      cleanRel === '.git' ||
      cleanRel.startsWith('.git/')
    ) {
      throw new Error(`Invalid teacher overlay file path: ${file.path}`);
    }

    const destAbs = path.resolve(resolvedRoot, cleanRel);
    const rootWithSep = resolvedRoot.endsWith(path.sep)
      ? resolvedRoot
      : `${resolvedRoot}${path.sep}`;
    if (!destAbs.startsWith(rootWithSep)) {
      throw new Error(`Overlay path traversal blocked: ${file.path}`);
    }

    await fs.mkdir(path.dirname(destAbs), { recursive: true });
    // Remove existing writable/symlinked student file first so symlinks cannot redirect writes
    await fs.rm(destAbs, { force: true });
    await fs.writeFile(destAbs, file.content, { encoding: 'utf8', mode: 0o444 });
    writtenRelativePaths.push(cleanRel);
  }

  return writtenRelativePaths;
}

/**
 * Resolves the sandboxed test command (`shell: false`), mapping `node` to `process.execPath`
 * and resolving simple `npm test` -> `node <script>` scripts from `package.json` cleanly across OSes.
 */
export async function resolveSandboxTestCommand(
  workDir: string,
  configuredCommand?: readonly string[],
): Promise<{ readonly binary: string; readonly args: string[] }> {
  const cmdParts =
    configuredCommand && configuredCommand.length > 0 ? [...configuredCommand] : ['npm', 'test'];

  const [rawBin, ...rawArgs] = cmdParts;

  if (rawBin === 'node') {
    return {
      binary: process.execPath,
      args: rawArgs,
    };
  }

  if (rawBin === 'npm' && rawArgs.length === 1 && rawArgs[0] === 'test') {
    try {
      const pkgRaw = await fs.readFile(path.join(workDir, 'package.json'), 'utf8');
      const pkg = JSON.parse(pkgRaw) as { scripts?: Record<string, unknown> };
      const testScript =
        typeof pkg.scripts?.test === 'string' ? pkg.scripts.test.trim() : '';
      if (testScript.startsWith('node ')) {
        const scriptParts = testScript
          .slice(5)
          .trim()
          .split(/\s+/)
          .filter(Boolean);
        if (scriptParts.length > 0 && !scriptParts.some((p) => /[;&|`$<>]/.test(p))) {
          return {
            binary: process.execPath,
            args: scriptParts,
          };
        }
      }
    } catch {
      // Fall back to test.js check or raw command
    }

    try {
      await fs.access(path.join(workDir, 'test.js'));
      return {
        binary: process.execPath,
        args: ['test.js'],
      };
    } catch {
      // Fall through to rawBin
    }
  }

  return {
    binary: rawBin,
    args: rawArgs,
  };
}

@Processor(
  { name: QUEUE_NAMES.GITEA_AUTOGRADE, configKey: LMS_BULLMQ_CONFIG_KEY },
  { concurrency: QUEUE_CONCURRENCY[QUEUE_NAMES.GITEA_AUTOGRADE] },
)
export class GiteaAutogradeProcessor extends WorkerHost {
  private readonly logger = new Logger(GiteaAutogradeProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly giteaApi: GiteaApiService,
  ) {
    super();
  }

  async process(
    job: Job<GiteaAutogradeJobPayload | SyntheticProbePayload>,
  ): Promise<GiteaAutogradeJobResult | { readonly probe: string }> {
    const rawData = (job.data ?? {}) as Record<string, unknown>;

    if (rawData.simulateFailure === true) {
      throw new Error('Simulated gitea-autograde failure');
    }
    if (rawData.failOnFirstAttempt === true && job.attemptsMade < 1) {
      throw new Error('Simulated transient first-attempt failure');
    }
    if (
      job.name === 'health-probe' ||
      rawData.healthProbe === true ||
      rawData.testProbe === true
    ) {
      return { probe: 'ok' };
    }

    const payload = GiteaAutogradeJobPayloadSchema.parse(job.data);
    return this.executeAutograde(payload);
  }

  private async executeAutograde(
    payload: GiteaAutogradeJobPayload,
  ): Promise<GiteaAutogradeJobResult> {
    await this.prisma.submissionAttempt.update({
      where: { id: payload.attemptId },
      data: { autogradeStatus: AutogradeStatus.RUNNING },
    });

    let effectiveTestCommand = payload.testCommand;
    let effectiveOverlayFiles: readonly AutogradeTeacherFileOverlay[] =
      payload.teacherTestFiles ?? [];
    let effectiveTimeoutSec = payload.timeoutSec;

    if (
      (!effectiveTestCommand || effectiveOverlayFiles.length === 0) &&
      typeof this.prisma.assignment?.findUnique === 'function'
    ) {
      const assignmentRow = await this.prisma.assignment
        .findUnique({
          where: { id: payload.assignmentId },
          select: { autogradeConfigJson: true },
        })
        .catch(() => null);

      if (assignmentRow?.autogradeConfigJson) {
        const parsed = AutogradeConfigSchema.safeParse(assignmentRow.autogradeConfigJson);
        if (parsed.success) {
          if (!effectiveTestCommand && parsed.data.testCommand) {
            effectiveTestCommand = parsed.data.testCommand;
          }
          if (effectiveOverlayFiles.length === 0 && parsed.data.teacherTestFiles) {
            effectiveOverlayFiles = parsed.data.teacherTestFiles;
          }
          if (!payload.timeoutSec && parsed.data.timeoutSec) {
            effectiveTimeoutSec = parsed.data.timeoutSec;
          }
        }
      }
    }

    const timeoutMs = Math.min(Math.max(effectiveTimeoutSec, 1), 120) * 1000;

    try {
      let overlaidPaths: string[] = [];

      const execResult = await withIsolatedSandboxDir(async (workDir) => {
        const authCloneUrl = await this.giteaApi.buildInternalAuthenticatedCloneUrl(
          payload.repoOwner,
          payload.repoName,
        );

        await runSandboxedCommand({
          command: 'git',
          args: ['init', '--quiet'],
          workDir,
          cleanupWorkDir: false,
          timeoutMs: 15_000,
        });

        await runSandboxedCommand({
          command: 'git',
          args: ['remote', 'add', 'origin', authCloneUrl],
          workDir,
          cleanupWorkDir: false,
          timeoutMs: 10_000,
        });

        const fetchRes = await runSandboxedCommand({
          command: 'git',
          args: ['fetch', '--depth', '1', 'origin', payload.commitSha],
          workDir,
          cleanupWorkDir: false,
          timeoutMs: 25_000,
        });

        if (fetchRes.exitCode !== 0 || fetchRes.timedOut) {
          throw new Error(
            `Git fetch failed for commit ${payload.commitSha}: ${this.giteaApi.redactCredentialsFromText(fetchRes.stderr)}`,
          );
        }

        const checkoutRes = await runSandboxedCommand({
          command: 'git',
          args: ['checkout', '--quiet', 'FETCH_HEAD'],
          workDir,
          cleanupWorkDir: false,
          timeoutMs: 10_000,
        });

        if (checkoutRes.exitCode !== 0) {
          throw new Error(
            `Git checkout failed: ${this.giteaApi.redactCredentialsFromText(checkoutRes.stderr)}`,
          );
        }

        // Remove .git directory BEFORE running student code so `.git/config` clone URLs are inaccessible
        await fs.rm(path.join(workDir, '.git'), { recursive: true, force: true });

        // Overlay immutable teacher test files (prevents student tampering with test assertions)
        overlaidPaths = await applyTeacherTestOverlay(workDir, effectiveOverlayFiles);

        const resolvedCmd = await resolveSandboxTestCommand(workDir, effectiveTestCommand);

        return runSandboxedCommand({
          command: resolvedCmd.binary,
          args: resolvedCmd.args,
          workDir,
          cleanupWorkDir: false,
          timeoutMs,
        });
      }, `autograde-${payload.attemptId.slice(0, 8)}`);

      const stdoutExcerpt = this.giteaApi
        .redactCredentialsFromText(execResult.stdout)
        .slice(0, 8000);
      const stderrExcerpt = this.giteaApi
        .redactCredentialsFromText(execResult.stderr)
        .slice(0, 8000);

      const passed = !execResult.timedOut && execResult.exitCode === 0;
      const autogradeStatus = passed ? AutogradeStatus.PASSED : AutogradeStatus.FAILED;
      const autogradeScore = passed
        ? payload.maxScore
        : this.extractPartialScoreFromStdout(stdoutExcerpt, payload.maxScore);
      const finalScore = applyLatePenaltyToScore(autogradeScore, payload.latePenaltyPercent);

      const logJson: Prisma.InputJsonObject = {
        exitCode: execResult.exitCode,
        signal: execResult.signal,
        timedOut: execResult.timedOut,
        durationMs: execResult.durationMs,
        overlaidTeacherFiles: overlaidPaths,
        stdoutTruncated: execResult.stdoutTruncated,
        stderrTruncated: execResult.stderrTruncated,
        stdout: stdoutExcerpt,
        stderr: stderrExcerpt,
      };

      await this.prisma.$transaction(async (tx) => {
        await tx.submissionAttempt.update({
          where: { id: payload.attemptId },
          data: {
            autogradeStatus,
            autogradeScore,
            autogradeLogJson: logJson,
          },
        });

        await tx.gradeRecord.upsert({
          where: { submissionId: payload.submissionId },
          create: {
            submissionId: payload.submissionId,
            attemptId: payload.attemptId,
            graderId: null,
            rawScore: autogradeScore,
            latePenaltyApplied: payload.latePenaltyPercent,
            finalScore,
            feedbackMarkdown: passed
              ? 'Automated Gitea test suite passed.'
              : execResult.timedOut
                ? 'Automated test execution timed out.'
                : 'Automated Gitea test suite reported failures.',
            isPublished: true,
          },
          update: {
            attemptId: payload.attemptId,
            rawScore: autogradeScore,
            latePenaltyApplied: payload.latePenaltyPercent,
            finalScore,
          },
        });

        await tx.submission.update({
          where: { id: payload.submissionId },
          data: { status: SubmissionStatus.GRADED },
        });
      });

      return {
        attemptId: payload.attemptId,
        autogradeStatus,
        autogradeScore,
        finalScore,
        exitCode: execResult.exitCode,
        timedOut: execResult.timedOut,
        durationMs: execResult.durationMs,
        stdoutExcerpt,
        stderrExcerpt,
      };
    } catch (err) {
      const safeMessage = this.giteaApi.redactCredentialsFromText(
        err instanceof Error ? err.message : 'Unexpected autograder system error',
      );
      this.logger.error(`Autograde error on attempt ${payload.attemptId}: ${safeMessage}`);

      await this.prisma.submissionAttempt
        .update({
          where: { id: payload.attemptId },
          data: {
            autogradeStatus: AutogradeStatus.SYSTEM_ERROR,
            autogradeScore: 0,
            autogradeLogJson: {
              systemError: safeMessage,
            },
          },
        })
        .catch(() => undefined);

      throw new Error(safeMessage);
    }
  }

  private extractPartialScoreFromStdout(stdout: string, maxScore: number): number {
    const scoreTagMatch = stdout.match(/AUTOGRADE_SCORE\s*:\s*(\d+(?:\.\d+)?)/i);
    if (scoreTagMatch && scoreTagMatch[1]) {
      const parsed = Number.parseFloat(scoreTagMatch[1]);
      if (Number.isFinite(parsed) && parsed >= 0) {
        return Math.min(maxScore, Number(parsed.toFixed(2)));
      }
    }
    return 0;
  }
}
