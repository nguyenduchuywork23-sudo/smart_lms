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
  buildStudentNodeSandboxArgs,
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

const ALLOWED_JS_TEST_EXTENSION = /\.(?:c|m)?js$/i;
const SHELL_METACHAR_PATTERN = /[;&|`$<>\0\r\n]/;

async function validateWorkspaceJsEntrypoint(
  workDir: string,
  candidateRelPath: string,
): Promise<string | null> {
  const trimmed = candidateRelPath.trim().replace(/\\/g, '/');
  if (
    !trimmed ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('-') ||
    /^[a-zA-Z]:/.test(trimmed) ||
    SHELL_METACHAR_PATTERN.test(trimmed) ||
    !ALLOWED_JS_TEST_EXTENSION.test(trimmed)
  ) {
    return null;
  }

  const segments = trimmed.split('/');
  if (
    segments.some(
      (seg) => seg.length === 0 || seg === '.' || seg === '..' || seg === '.git',
    )
  ) {
    return null;
  }

  const resolvedRoot = path.resolve(workDir);
  const rootWithSep = resolvedRoot.endsWith(path.sep)
    ? resolvedRoot
    : `${resolvedRoot}${path.sep}`;
  const candidateAbs = path.resolve(resolvedRoot, trimmed);
  if (!candidateAbs.startsWith(rootWithSep)) {
    return null;
  }

  try {
    const stat = await fs.lstat(candidateAbs);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      return null;
    }
    const [realRoot, realCandidate] = await Promise.all([
      fs.realpath(resolvedRoot),
      fs.realpath(candidateAbs),
    ]);
    const realRootWithSep = realRoot.endsWith(path.sep)
      ? realRoot
      : `${realRoot}${path.sep}`;
    if (!realCandidate.startsWith(realRootWithSep)) {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

async function parseSafeNodeExecutionTokens(
  workDir: string,
  tokens: readonly string[],
): Promise<string[] | null> {
  if (tokens.length === 0) {
    return null;
  }
  const safeFlags: string[] = [];
  const validatedScripts: string[] = [];

  for (const rawTok of tokens) {
    const tok = rawTok.trim();
    if (!tok || SHELL_METACHAR_PATTERN.test(tok)) {
      return null;
    }
    if (tok.startsWith('-')) {
      if (tok === '--test') {
        safeFlags.push('--test');
        continue;
      }
      // Reject all other CLI flags (-e, --eval, -r, --require, --import, --allow-*, --permission, --inspect, etc.)
      return null;
    }
    const validated = await validateWorkspaceJsEntrypoint(workDir, tok);
    if (!validated) {
      return null;
    }
    validatedScripts.push(validated);
  }

  if (validatedScripts.length === 0) {
    return null;
  }

  return [...safeFlags, ...validatedScripts];
}

/**
 * Resolves the sandboxed student test command (`shell: false`), strictly enforcing:
 *  1. NEVER spawns `npm`, `sh`, `bash`, or non-Node binaries — ALWAYS executes `process.execPath` (`node`)
 *     wrapped in `buildStudentNodeSandboxArgs` (`--max-old-space-size=128`, `--permission`, `--require <preload>`).
 *  2. Teacher-overlay priority: when `overlaidRelativePaths` includes a `.js`/`.mjs`/`.cjs` test file
 *     (or a read-only `0o444` overlaid default `test.js`/`test.mjs`/`test.cjs` exists in `workDir`)
 *     and `configuredCommand` is omitted or `['npm', 'test']`, ALWAYS runs the teacher's test file directly,
 *     completely ignoring student `package.json` `scripts.test`!
 */
export async function resolveSandboxTestCommand(
  workDir: string,
  configuredCommand?: readonly string[],
  overlaidRelativePaths: readonly string[] = [],
): Promise<{ readonly binary: string; readonly args: string[] }> {
  const cmdParts =
    configuredCommand && configuredCommand.length > 0 ? [...configuredCommand] : ['npm', 'test'];

  const [rawBin, ...rawArgs] = cmdParts;

  if (rawBin === 'node') {
    const parsedNodeArgs = await parseSafeNodeExecutionTokens(workDir, rawArgs);
    if (!parsedNodeArgs) {
      throw new Error(
        'Invalid or disallowed Node.js test command arguments: expected relative .js/.mjs/.cjs file inside workspace without unsafe flags',
      );
    }
    return {
      binary: process.execPath,
      args: buildStudentNodeSandboxArgs(workDir, parsedNodeArgs),
    };
  }

  const isDefaultNpmTest = rawBin === 'npm' && rawArgs.length === 1 && rawArgs[0] === 'test';
  if (!isDefaultNpmTest) {
    throw new Error(
      `Unsupported or disallowed autograder binary '${rawBin}': only Node.js (.js/.mjs/.cjs) test entrypoints are permitted inside sandbox`,
    );
  }

  // 1. Prioritize teacher-overlaid .js/.mjs/.cjs test files over student package.json scripts.test
  const preferredDefaults = ['test.js', 'test.mjs', 'test.cjs'];
  const normalizedOverlays = overlaidRelativePaths
    .map((p) => p.trim().replace(/\\/g, '/'))
    .filter((p) => ALLOWED_JS_TEST_EXTENSION.test(p));

  const prioritizedOverlayCandidates = [
    ...preferredDefaults.filter((d) =>
      normalizedOverlays.some((o) => o.toLowerCase() === d),
    ),
    ...normalizedOverlays,
  ];

  for (const overlayCandidate of prioritizedOverlayCandidates) {
    const validatedOverlay = await validateWorkspaceJsEntrypoint(workDir, overlayCandidate);
    if (validatedOverlay) {
      return {
        binary: process.execPath,
        args: buildStudentNodeSandboxArgs(workDir, [validatedOverlay]),
      };
    }
  }

  // Defense-in-depth when caller applied applyTeacherTestOverlay (mode 0o444) without passing overlaidRelativePaths
  for (const defaultTestFile of preferredDefaults) {
    try {
      const st = await fs.lstat(path.join(workDir, defaultTestFile));
      if (!st.isSymbolicLink() && st.isFile() && (st.mode & 0o200) === 0) {
        const validatedReadOnly = await validateWorkspaceJsEntrypoint(workDir, defaultTestFile);
        if (validatedReadOnly) {
          return {
            binary: process.execPath,
            args: buildStudentNodeSandboxArgs(workDir, [validatedReadOnly]),
          };
        }
      }
    } catch {
      // File not present
    }
  }

  // 2. Fallback to validated `node <relative-script.js>` in package.json scripts.test when no teacher JS overlay exists
  try {
    const pkgPath = path.join(workDir, 'package.json');
    const pkgStat = await fs.lstat(pkgPath);
    if (!pkgStat.isSymbolicLink() && pkgStat.isFile()) {
      const pkgRaw = await fs.readFile(pkgPath, 'utf8');
      const pkg = JSON.parse(pkgRaw) as { scripts?: Record<string, unknown> };
      const testScript =
        typeof pkg.scripts?.test === 'string' ? pkg.scripts.test.trim() : '';
      if (testScript.startsWith('node ') && !SHELL_METACHAR_PATTERN.test(testScript)) {
        const scriptParts = testScript
          .slice(5)
          .trim()
          .split(/\s+/)
          .filter(Boolean);
        const parsedPkgArgs = await parseSafeNodeExecutionTokens(workDir, scriptParts);
        if (parsedPkgArgs) {
          return {
            binary: process.execPath,
            args: buildStudentNodeSandboxArgs(workDir, parsedPkgArgs),
          };
        }
      }
    }
  } catch {
    // Fall through to default test.js / test.mjs / test.cjs probe
  }

  // 3. Fallback to standard test.js / test.mjs / test.cjs inside workspace
  for (const defaultFile of preferredDefaults) {
    const validatedDefault = await validateWorkspaceJsEntrypoint(workDir, defaultFile);
    if (validatedDefault) {
      return {
        binary: process.execPath,
        args: buildStudentNodeSandboxArgs(workDir, [validatedDefault]),
      };
    }
  }

  throw new Error(
    'No valid Node.js test entrypoint (.js/.mjs/.cjs) found inside workspace for sandboxed execution',
  );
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

        const resolvedCmd = await resolveSandboxTestCommand(
          workDir,
          effectiveTestCommand,
          overlaidPaths,
        );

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
