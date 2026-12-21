import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Job } from 'bullmq';
import * as crypto from 'crypto';
import { constants as fsConstants } from 'fs';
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
  assertAutogradeSandboxAllowed,
  AUTOGRADE_MAX_TIMEOUT_SEC,
  buildStudentNodeSandboxArgs,
  buildTrustedTeacherHarnessSource,
  computeBufferSha256,
  executeViaExternalRunner,
  executeViaIsolatedContainer,
  parseTrustedHarnessVerdict,
  rejectWorkspaceSymlinksAndHardlinks,
  runSandboxedCommand,
  withIsolatedSandboxDir,
} from '../sandbox/sandbox-exec.util';

interface SyntheticProbePayload {
  readonly healthProbe?: boolean;
  readonly testProbe?: boolean;
  readonly simulateFailure?: boolean;
  readonly failOnFirstAttempt?: boolean;
}

export interface AppliedTeacherOverlayResult {
  readonly relativePaths: readonly string[];
  readonly fileSha256ByPath: Readonly<Record<string, string>>;
}

/**
 * Overlays authoritative teacher test files onto the cloned student workspace.
 * Strictly blocks:
 *  - Path traversal (`..`, absolute paths, `.git`)
 *  - Symlinks in ANY intermediate parent directory segment or target file
 *  - Hardlinks (`nlink > 1`) via `O_NOFOLLOW` open + unlink-before-create
 * Returns written relative paths and SHA-256 digests for pre-execution tamper verification.
 */
export async function applyTeacherTestOverlay(
  workDir: string,
  teacherFiles: readonly AutogradeTeacherFileOverlay[],
): Promise<string[]> {
  const result = await applyTeacherTestOverlayWithHashes(workDir, teacherFiles);
  return [...result.relativePaths];
}

export async function applyTeacherTestOverlayWithHashes(
  workDir: string,
  teacherFiles: readonly AutogradeTeacherFileOverlay[],
): Promise<AppliedTeacherOverlayResult> {
  if (teacherFiles.length === 0) {
    return { relativePaths: [], fileSha256ByPath: {} };
  }

  const resolvedRoot = path.resolve(workDir);
  const realRoot = await fs.realpath(resolvedRoot);
  const realRootWithSep = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
  const writtenRelativePaths: string[] = [];
  const fileSha256ByPath: Record<string, string> = {};

  for (const file of teacherFiles) {
    const cleanRel = file.path.trim().replace(/\\/g, '/');
    const segments = cleanRel.split('/');
    if (
      !cleanRel ||
      cleanRel.startsWith('/') ||
      /^[a-zA-Z]:/.test(cleanRel) ||
      segments.some(
        (seg) =>
          seg.length === 0 || seg === '.' || seg === '..' || seg === '.git',
      )
    ) {
      throw new Error(`Invalid teacher overlay file path: ${file.path}`);
    }

    // Walk every parent directory segment using lstat to defeat symlinked parent dirs
    let currentDir = realRoot;
    for (let i = 0; i < segments.length - 1; i += 1) {
      const nextDir = path.join(currentDir, segments[i]);
      try {
        const st = await fs.lstat(nextDir);
        if (st.isSymbolicLink()) {
          throw new Error(
            `SYMLINK_TRAVERSAL_BLOCKED: Parent directory '${segments.slice(0, i + 1).join('/')}' is a symlink`,
          );
        }
        if (!st.isDirectory()) {
          throw new Error(
            `Overlay parent path '${segments.slice(0, i + 1).join('/')}' is not a directory`,
          );
        }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if (code === 'ENOENT') {
          await fs.mkdir(nextDir, { mode: 0o755 });
        } else {
          throw err;
        }
      }
      const nextReal = await fs.realpath(nextDir);
      if (!nextReal.startsWith(realRootWithSep)) {
        throw new Error(`Overlay parent path traversal blocked: ${file.path}`);
      }
      currentDir = nextReal;
    }

    const destAbs = path.join(currentDir, segments[segments.length - 1]);
    if (!destAbs.startsWith(realRootWithSep)) {
      throw new Error(`Overlay path traversal blocked: ${file.path}`);
    }

    // Inspect & remove any existing file/symlink at target path
    try {
      const existingStat = await fs.lstat(destAbs);
      if (existingStat.isDirectory() && !existingStat.isSymbolicLink()) {
        throw new Error(`Cannot overlay teacher file onto existing directory: ${cleanRel}`);
      }
      await fs.rm(destAbs, { force: true });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code !== 'ENOENT') {
        throw err;
      }
    }

    // Write fresh inode with O_NOFOLLOW (never follow symlinks) and mark read-only (0o444)
    const contentBuf = Buffer.from(file.content, 'utf8');
    const openFlags =
      fsConstants.O_WRONLY |
      fsConstants.O_CREAT |
      fsConstants.O_TRUNC |
      (fsConstants.O_NOFOLLOW ?? 0);
    const handle = await fs.open(destAbs, openFlags, 0o444);
    try {
      await handle.writeFile(contentBuf);
      await handle.chmod(0o444);
    } finally {
      await handle.close();
    }

    const writtenSha = computeBufferSha256(contentBuf);
    writtenRelativePaths.push(cleanRel);
    fileSha256ByPath[cleanRel] = writtenSha;
  }

  return { relativePaths: writtenRelativePaths, fileSha256ByPath };
}

export async function verifyTrustedTeacherOverlayIntegrity(
  workDir: string,
  expectedHashes: Readonly<Record<string, string>>,
): Promise<void> {
  const realRoot = await fs.realpath(path.resolve(workDir));
  const realRootWithSep = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;

  for (const [relPath, expectedSha] of Object.entries(expectedHashes)) {
    const absPath = path.resolve(realRoot, relPath);
    if (!absPath.startsWith(realRootWithSep)) {
      throw new Error(`Overlay integrity path traversal blocked: ${relPath}`);
    }
    const st = await fs.lstat(absPath);
    if (st.isSymbolicLink() || !st.isFile() || st.nlink > 1) {
      throw new Error(`TEACHER_TEST_TAMPERED: Unexpected link/file type on '${relPath}'`);
    }
    const content = await fs.readFile(absPath);
    const actualSha = computeBufferSha256(content);
    if (actualSha !== expectedSha) {
      throw new Error(`TEACHER_TEST_TAMPERED: SHA-256 mismatch on '${relPath}'`);
    }
  }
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
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1) {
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

/**
 * Selects the authoritative trusted teacher test entrypoint strictly from `overlaidRelativePaths`.
 * NEVER falls back to student `package.json` `scripts.test` or student-committed `test.js`!
 */
export async function resolveTrustedTeacherTestEntrypoint(
  workDir: string,
  configuredCommand: readonly string[] | undefined,
  overlaidRelativePaths: readonly string[],
): Promise<string> {
  const trustedJsPaths = overlaidRelativePaths
    .map((p) => p.trim().replace(/\\/g, '/'))
    .filter((p) => ALLOWED_JS_TEST_EXTENSION.test(p));

  if (trustedJsPaths.length === 0) {
    throw new Error(
      'TRUSTED_TEACHER_TESTS_REQUIRED: Refusing to grade without authoritative teacherTestFiles (.js/.mjs/.cjs)',
    );
  }

  const trustedSet = new Set(trustedJsPaths);

  if (configuredCommand && configuredCommand.length > 0) {
    const [rawBin, ...rawArgs] = configuredCommand;
    const isDefaultNpmTest = rawBin === 'npm' && rawArgs.length === 1 && rawArgs[0] === 'test';
    if (!isDefaultNpmTest) {
      if (rawBin !== 'node') {
        throw new Error(
          `Unsupported or disallowed autograder binary '${rawBin}': only Node.js (.js/.mjs/.cjs) trusted teacher test entrypoints are permitted`,
        );
      }
      if (rawArgs.length !== 1) {
        throw new Error(
          'Invalid or disallowed Node.js test command arguments: expected a single trusted teacher test file path without flags',
        );
      }
      const requested = rawArgs[0].trim().replace(/\\/g, '/');
      if (
        requested.startsWith('-') ||
        SHELL_METACHAR_PATTERN.test(requested) ||
        !trustedSet.has(requested)
      ) {
        throw new Error(
          `UNTRUSTED_TEST_ENTRYPOINT: Requested entrypoint '${requested}' is not in authoritative teacherTestFiles`,
        );
      }
      const validated = await validateWorkspaceJsEntrypoint(workDir, requested);
      if (!validated) {
        throw new Error(`Invalid trusted teacher test entrypoint: '${requested}'`);
      }
      return validated;
    }
  }

  const preferredDefaults = ['test.js', 'test.mjs', 'test.cjs'];
  const prioritized = [
    ...preferredDefaults.filter((d) => trustedJsPaths.some((o) => o.toLowerCase() === d)),
    ...trustedJsPaths,
  ];

  for (const candidate of prioritized) {
    const validated = await validateWorkspaceJsEntrypoint(workDir, candidate);
    if (validated) {
      return validated;
    }
  }

  throw new Error(
    'TRUSTED_TEACHER_TESTS_REQUIRED: No valid trusted teacher test entrypoint found inside workspace',
  );
}

/**
 * Legacy helper preserved for unit tests & direct callers: strictly delegates to
 * trusted teacher test selection (never executes student-controlled `npm` / `package.json`).
 */
export async function resolveSandboxTestCommand(
  workDir: string,
  configuredCommand?: readonly string[],
  overlaidRelativePaths: readonly string[] = [],
): Promise<{ readonly binary: string; readonly args: string[] }> {
  const effectiveOverlays =
    overlaidRelativePaths.length > 0
      ? overlaidRelativePaths
      : await discoverReadOnlyTeacherFiles(workDir);
  const teacherEntry = await resolveTrustedTeacherTestEntrypoint(
    workDir,
    configuredCommand,
    effectiveOverlays,
  );
  return {
    binary: process.execPath,
    args: buildStudentNodeSandboxArgs(workDir, [teacherEntry]),
  };
}

async function discoverReadOnlyTeacherFiles(workDir: string): Promise<string[]> {
  const defaults = ['test.js', 'test.mjs', 'test.cjs'];
  const found: string[] = [];
  for (const rel of defaults) {
    try {
      const st = await fs.lstat(path.join(workDir, rel));
      if (!st.isSymbolicLink() && st.isFile() && st.nlink === 1 && (st.mode & 0o200) === 0) {
        found.push(rel);
      }
    } catch {
      // Not present
    }
  }
  return found;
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
    // 1. Fail-closed OS/container isolation check BEFORE touching DB status or running student code
    const sandboxMode = assertAutogradeSandboxAllowed(process.env);

    // 2. Guard RUNNING transition so retries/duplicates never clobber finalized attempts
    const claimAttempt = await this.prisma.submissionAttempt.findUnique?.({
      where: { id: payload.attemptId },
      select: { id: true, attemptNumber: true, autogradeStatus: true },
    });

    if (
      claimAttempt &&
      (claimAttempt.autogradeStatus === AutogradeStatus.PASSED ||
        claimAttempt.autogradeStatus === AutogradeStatus.FAILED)
    ) {
      this.logger.warn(
        `Skipping duplicate autograde job for already-finalized attempt ${payload.attemptId} (${claimAttempt.autogradeStatus})`,
      );
      return {
        attemptId: payload.attemptId,
        autogradeStatus: claimAttempt.autogradeStatus as AutogradeStatus,
        autogradeScore: 0,
        finalScore: 0,
        exitCode: null,
        timedOut: false,
        durationMs: 0,
        stdoutExcerpt: '',
        stderrExcerpt: 'Skipped: attempt already finalized',
      };
    }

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

    const timeoutMs =
      Math.min(Math.max(effectiveTimeoutSec, 1), AUTOGRADE_MAX_TIMEOUT_SEC) * 1000;

    try {
      if (effectiveOverlayFiles.length === 0) {
        throw new Error(
          'TRUSTED_TEACHER_TESTS_REQUIRED: Assignment must configure authoritative teacherTestFiles before automated grading can run',
        );
      }

      let overlaidPaths: string[] = [];
      let teacherEntryRel = '';
      const resultNonce = crypto.randomBytes(32).toString('hex');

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

        // Remove .git directory BEFORE checking links & running student code
        await fs.rm(path.join(workDir, '.git'), { recursive: true, force: true });

        // Reject ANY symlink or hardlink anywhere in the cloned student workspace
        await rejectWorkspaceSymlinksAndHardlinks(workDir);

        // Overlay immutable teacher test files (no parent/target symlink allowed, O_NOFOLLOW, 0o444)
        const overlayResult = await applyTeacherTestOverlayWithHashes(
          workDir,
          effectiveOverlayFiles,
        );
        overlaidPaths = [...overlayResult.relativePaths];

        // Resolve entrypoint strictly from trusted teacher overlay files (never student package.json)
        teacherEntryRel = await resolveTrustedTeacherTestEntrypoint(
          workDir,
          effectiveTestCommand,
          overlaidPaths,
        );

        // Write nonce-authenticated trusted teacher harness (0o444, O_NOFOLLOW)
        const harnessName = `__smartlms_harness_${crypto.randomBytes(6).toString('hex')}.cjs`;
        const harnessAbs = path.join(workDir, harnessName);
        const harnessHandle = await fs.open(
          harnessAbs,
          fsConstants.O_WRONLY |
            fsConstants.O_CREAT |
            fsConstants.O_TRUNC |
            (fsConstants.O_NOFOLLOW ?? 0),
          0o444,
        );
        try {
          await harnessHandle.writeFile(
            Buffer.from(buildTrustedTeacherHarnessSource(teacherEntryRel), 'utf8'),
          );
          await harnessHandle.chmod(0o444);
        } finally {
          await harnessHandle.close();
        }

        // Re-verify SHA-256 of every teacher overlay file right before spawning sandbox
        await verifyTrustedTeacherOverlayIntegrity(workDir, overlayResult.fileSha256ByPath);

        if (sandboxMode === 'external-runner') {
          return executeViaExternalRunner({
            workDir,
            entrypoint: harnessName,
            readOnlyPaths: [...overlaidPaths, harnessName],
            timeoutMs,
            harnessNonce: resultNonce,
          });
        }

        if (sandboxMode === 'isolated-container') {
          return executeViaIsolatedContainer({
            workDir,
            entrypoint: harnessName,
            timeoutMs,
            resultNonce,
          });
        }

        return runSandboxedCommand({
          command: process.execPath,
          args: buildStudentNodeSandboxArgs(workDir, [harnessName]),
          workDir,
          cleanupWorkDir: false,
          timeoutMs,
          internalHarnessNonce: resultNonce,
        });
      }, `autograde-${payload.attemptId.slice(0, 8)}`);

      // Strip internal verdict lines from student-visible stdout excerpt
      const cleanStdoutRaw = execResult.stdout
        .split(/\r?\n/)
        .filter((line) => !line.startsWith('__SMARTLMS_VERDICT__:'))
        .join('\n');
      const stdoutExcerpt = this.giteaApi
        .redactCredentialsFromText(cleanStdoutRaw)
        .slice(0, 8000);
      const stderrExcerpt = this.giteaApi
        .redactCredentialsFromText(execResult.stderr)
        .slice(0, 8000);

      // Score strictly from the nonce-authenticated trusted teacher harness verdict
      // (NEVER from bare exitCode === 0 or stdout `AUTOGRADE_SCORE:` strings!)
      const verdict = parseTrustedHarnessVerdict({
        stdout: execResult.stdout,
        exitCode: execResult.exitCode,
        timedOut: execResult.timedOut,
        expectedNonce: resultNonce,
        expectedTeacherTestFile: teacherEntryRel,
        maxScore: payload.maxScore,
      });

      const passed = verdict.verified && verdict.passed;
      const autogradeStatus = passed ? AutogradeStatus.PASSED : AutogradeStatus.FAILED;
      const autogradeScore = verdict.verified ? verdict.score : 0;
      const finalScore = applyLatePenaltyToScore(autogradeScore, payload.latePenaltyPercent);

      let skippedGradeUpdateReason:
        | 'STALE_ATTEMPT'
        | 'TEACHER_GRADED'
        | 'ALREADY_FINALIZED'
        | null = null;
      let duplicateFinalized = false;

      await this.prisma.$transaction(async (tx) => {
        const subRow = await tx.submission.findUnique?.({
          where: { id: payload.submissionId },
          select: {
            id: true,
            latestAttemptNumber: true,
            status: true,
            gradeRecord: {
              select: {
                id: true,
                attemptId: true,
                graderId: true,
                isPublished: true,
              },
            },
          },
        });

        const currentAttemptRow = await tx.submissionAttempt.findUnique?.({
          where: { id: payload.attemptId },
          select: { id: true, attemptNumber: true, autogradeStatus: true },
        });

        // Guard inside transaction against duplicate/retry races on an already-finalized attempt
        if (
          currentAttemptRow &&
          (currentAttemptRow.autogradeStatus === AutogradeStatus.PASSED ||
            currentAttemptRow.autogradeStatus === AutogradeStatus.FAILED)
        ) {
          skippedGradeUpdateReason = 'ALREADY_FINALIZED';
          duplicateFinalized = true;
          return;
        }

        if (
          subRow &&
          currentAttemptRow &&
          subRow.latestAttemptNumber > currentAttemptRow.attemptNumber
        ) {
          skippedGradeUpdateReason = 'STALE_ATTEMPT';
        } else if (subRow?.gradeRecord && subRow.gradeRecord.graderId !== null) {
          skippedGradeUpdateReason = 'TEACHER_GRADED';
        }

        const feedbackMarkdown = passed
          ? 'Automated Gitea test suite passed.'
          : execResult.timedOut
            ? 'Automated test execution timed out.'
            : !verdict.verified
              ? `Automated test verdict rejected (${verdict.failureReason ?? 'missing trusted verdict'}).`
              : 'Automated Gitea test suite reported failures.';

        const logJson: Prisma.InputJsonObject = {
          exitCode: execResult.exitCode,
          signal: execResult.signal,
          timedOut: execResult.timedOut,
          durationMs: execResult.durationMs,
          verdictVerified: verdict.verified,
          verdictFailureReason: verdict.failureReason ?? null,
          totalAssertions: verdict.totalAssertions,
          passedAssertions: verdict.passedAssertions,
          overlaidTeacherFiles: overlaidPaths,
          trustedTeacherEntrypoint: teacherEntryRel,
          skippedGradeUpdateReason,
          stdoutTruncated: execResult.stdoutTruncated,
          stderrTruncated: execResult.stderrTruncated,
          stdout: stdoutExcerpt,
          stderr: stderrExcerpt,
        };

        // Atomically finalize this attempt only if still non-finalized
        if (typeof tx.submissionAttempt.updateMany === 'function') {
          const finalizeAttempt = await tx.submissionAttempt.updateMany({
            where: {
              id: payload.attemptId,
              autogradeStatus: {
                in: [
                  AutogradeStatus.NOT_APPLICABLE,
                  AutogradeStatus.QUEUED,
                  AutogradeStatus.RUNNING,
                ],
              },
            },
            data: {
              autogradeStatus,
              autogradeScore,
              autogradeLogJson: logJson,
            },
          });
          if (finalizeAttempt.count === 0) {
            skippedGradeUpdateReason = 'ALREADY_FINALIZED';
            duplicateFinalized = true;
            return;
          }
        } else {
          await tx.submissionAttempt.update({
            where: { id: payload.attemptId },
            data: {
              autogradeStatus,
              autogradeScore,
              autogradeLogJson: logJson,
            },
          });
        }

        if (skippedGradeUpdateReason !== null) {
          return;
        }

        // Write/update GradeRecord ONLY when:
        //  - no newer attempt exists (STALE_ATTEMPT already skipped)
        //  - no teacher grade exists (graderId === null — auto-graded published grades CAN be superseded by a newer valid attempt!)
        // Use conditional updateMany(where: { submissionId, graderId: null }) to prevent
        // race conditions with concurrent teacher grading.
        let gradeUpdated = false;
        if (subRow?.gradeRecord) {
          if (typeof tx.gradeRecord.updateMany === 'function') {
            const res = await tx.gradeRecord.updateMany({
              where: {
                submissionId: payload.submissionId,
                graderId: null,
              },
              data: {
                attemptId: payload.attemptId,
                rawScore: autogradeScore,
                latePenaltyApplied: payload.latePenaltyPercent,
                finalScore,
                feedbackMarkdown,
                isPublished: true,
              },
            });
            if (res.count === 0) {
              // Teacher graded concurrently during transaction!
              skippedGradeUpdateReason = 'TEACHER_GRADED';
              return;
            }
            gradeUpdated = true;
          } else {
            await tx.gradeRecord.upsert({
              where: { submissionId: payload.submissionId },
              create: {
                submissionId: payload.submissionId,
                attemptId: payload.attemptId,
                graderId: null,
                rawScore: autogradeScore,
                latePenaltyApplied: payload.latePenaltyPercent,
                finalScore,
                feedbackMarkdown,
                isPublished: true,
              },
              update: {
                attemptId: payload.attemptId,
                rawScore: autogradeScore,
                latePenaltyApplied: payload.latePenaltyPercent,
                finalScore,
                feedbackMarkdown,
                isPublished: true,
              },
            });
            gradeUpdated = true;
          }
        } else {
          await tx.gradeRecord.upsert({
            where: { submissionId: payload.submissionId },
            create: {
              submissionId: payload.submissionId,
              attemptId: payload.attemptId,
              graderId: null,
              rawScore: autogradeScore,
              latePenaltyApplied: payload.latePenaltyPercent,
              finalScore,
              feedbackMarkdown,
              isPublished: true,
            },
            update: {
              attemptId: payload.attemptId,
              rawScore: autogradeScore,
              latePenaltyApplied: payload.latePenaltyPercent,
              finalScore,
              feedbackMarkdown,
              isPublished: true,
            },
          });
          gradeUpdated = true;
        }

        if (!gradeUpdated) {
          return;
        }

        if (currentAttemptRow && typeof tx.submission.updateMany === 'function') {
          await tx.submission.updateMany({
            where: {
              id: payload.submissionId,
              latestAttemptNumber: currentAttemptRow.attemptNumber,
            },
            data: { status: SubmissionStatus.GRADED },
          });
        } else {
          await tx.submission.update({
            where: { id: payload.submissionId },
            data: { status: SubmissionStatus.GRADED },
          });
        }
      });

      if (duplicateFinalized) {
        this.logger.warn(
          `Skipped concurrent duplicate finalization for attempt ${payload.attemptId}`,
        );
      }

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

      // Never overwrite an already finalized PASSED/FAILED attempt with a late retry error
      if (typeof this.prisma.submissionAttempt.updateMany === 'function') {
        await this.prisma.submissionAttempt
          .updateMany({
            where: {
              id: payload.attemptId,
              autogradeStatus: {
                in: [
                  AutogradeStatus.NOT_APPLICABLE,
                  AutogradeStatus.QUEUED,
                  AutogradeStatus.RUNNING,
                ],
              },
            },
            data: {
              autogradeStatus: AutogradeStatus.SYSTEM_ERROR,
              autogradeScore: 0,
              autogradeLogJson: {
                systemError: safeMessage,
              },
            },
          })
          .catch(() => undefined);
      } else {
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
      }

      throw new Error(safeMessage);
    }
  }
}
