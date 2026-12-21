import { spawn } from 'child_process';
import * as crypto from 'crypto';
import * as fsSync from 'fs';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import {
  AutogradeSandboxMode,
  resolveAutogradeSandboxMode,
} from '../queues.constants';

/**
 * Mandatory Constraint #5: Secret & infrastructure environment variable keys
 * that MUST NEVER exist in any child process spawned by worker/autograder tasks.
 */
export const FORBIDDEN_SECRET_ENV_KEYS = [
  'DATABASE_URL',
  'POSTGRES_PASSWORD',
  'POSTGRES_USER',
  'REDIS_PASSWORD',
  'REDIS_URL',
  'REDIS_HOST',
  'JWT_SECRET',
  'JWT_PRE_AUTH_SECRET',
  'TOTP_ENCRYPTION_KEY',
  'SETTINGS_ENCRYPTION_KEY',
  'MINIO_ROOT_PASSWORD',
  'MINIO_ROOT_USER',
  'MINIO_SECRET_KEY',
  'MINIO_ACCESS_KEY',
  'GITEA_ADMIN_TOKEN',
  'GITEA_ADMIN_PASSWORD',
  'GITEA_WEBHOOK_SECRET',
  'GOOGLE_CLIENT_SECRET',
  'GITEA_OAUTH_CLIENT_SECRET',
  'OIDC_CLIENT_SECRET',
] as const;

export type ForbiddenSecretEnvKey = (typeof FORBIDDEN_SECRET_ENV_KEYS)[number];

const FORBIDDEN_KEY_SET: ReadonlySet<string> = new Set<string>(FORBIDDEN_SECRET_ENV_KEYS);
const SENSITIVE_ENV_NAME_PATTERN =
  /(SECRET|TOKEN|PASSWORD|PASSWD|KEY|DATABASE_URL|REDIS|MINIO|GITEA_ADMIN|CREDENTIAL|PRIVATE|COOKIE|AUTH_)/i;

const DEFAULT_POSIX_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_OUTPUT_BYTES = 256 * 1024; // 256 KiB cap per stream
export const STUDENT_SANDBOX_MAX_OLD_SPACE_MB = 128;
export const TRUSTED_HARNESS_VERDICT_PREFIX = '__SMARTLMS_VERDICT__:';
export const TRUSTED_HARNESS_NONCE_ENV_KEY = '__SMARTLMS_RESULT_NONCE';

export interface TrustedHarnessVerdict {
  readonly verified: boolean;
  readonly passed: boolean;
  readonly score: number;
  readonly totalAssertions: number;
  readonly passedAssertions: number;
  readonly failureReason?: string;
}

/**
 * Enforces the OS/container isolation policy before executing untrusted student code.
 * Node.js `--permission` and preload scripts are strictly defense-in-depth — NEVER
 * treated as a standalone security boundary inside a credential-bearing production worker.
 */
export function assertAutogradeSandboxAllowed(
  env: NodeJS.ProcessEnv = process.env,
): AutogradeSandboxMode {
  const mode = resolveAutogradeSandboxMode(env);
  if (mode === 'disabled') {
    throw new Error(
      'AUTOGRADE_SANDBOX_DISABLED: gitea-autograde execution is disabled until an OS/container-isolated runner is configured',
    );
  }
  if (mode === 'in-process-dev') {
    if (env.NODE_ENV === 'production') {
      throw new Error(
        'OS_ISOLATION_REQUIRED: refusing to execute untrusted student code in-process inside a credential-bearing production worker container',
      );
    }
    if (env.ALLOW_IN_PROCESS_AUTOGRADE_SANDBOX !== 'true') {
      throw new Error(
        'OS_ISOLATION_REQUIRED: in-process-dev mode requires ALLOW_IN_PROCESS_AUTOGRADE_SANDBOX=true outside production',
      );
    }
  }
  if (mode === 'external-runner' && !env.AUTOGRADE_RUNNER_URL?.trim()) {
    throw new Error(
      'AUTOGRADE_RUNNER_UNCONFIGURED: external-runner mode requires AUTOGRADE_RUNNER_URL pointing to a zero-credential isolated runner service',
    );
  }
  if (
    mode === 'isolated-container' &&
    env.AUTOGRADE_USE_ISOLATED_CLI !== 'true' &&
    !env.AUTOGRADE_RUNNER_SOCKET?.trim()
  ) {
    throw new Error(
      'AUTOGRADE_RUNNER_UNCONFIGURED: isolated-container mode requires AUTOGRADE_USE_ISOLATED_CLI=true or AUTOGRADE_RUNNER_SOCKET on a dedicated sandbox host',
    );
  }
  return mode;
}

/**
 * Builds hardened zero-credential, zero-network ephemeral Docker container arguments
 * for OS-level student code execution (`--network=none`, `--read-only`, `--cap-drop=ALL`,
 * `--user 65534:65534`, `--pids-limit 64`, `--memory 192m`, `--ipc=none`).
 */
export function buildIsolatedContainerRunArgs(options: {
  readonly workDir: string;
  readonly nodeArgs: readonly string[];
  readonly image?: string;
  readonly preloadHostPath?: string;
  readonly memoryMb?: number;
  readonly pidsLimit?: number;
  readonly cpus?: string;
  readonly resultNonce?: string;
}): string[] {
  const image = options.image?.trim() || 'node:22-alpine';
  const memMb = Math.min(Math.max(options.memoryMb ?? 192, 64), 512);
  const pids = Math.min(Math.max(options.pidsLimit ?? 64, 16), 128);
  const cpus = options.cpus?.trim() || '0.50';
  const resolvedWorkDir = path.resolve(options.workDir);

  const args = [
    'run',
    '--rm',
    '--init',
    '--network=none',
    '--ipc=none',
    '--read-only',
    '--user',
    '65534:65534',
    '--cap-drop=ALL',
    '--security-opt',
    'no-new-privileges:true',
    '--pids-limit',
    String(pids),
    '--memory',
    `${memMb}m`,
    '--memory-swap',
    `${memMb}m`,
    '--cpus',
    cpus,
    '--tmpfs',
    '/tmp:rw,noexec,nosuid,nodev,size=32m',
    '--workdir',
    '/workspace',
    '-v',
    `${resolvedWorkDir}:/workspace:ro`,
    '-e',
    'HOME=/tmp',
    '-e',
    'TMPDIR=/tmp',
    '-e',
    'NODE_ENV=test',
    '-e',
    'CI=true',
    '-e',
    'LANG=C.UTF-8',
  ];

  if (options.preloadHostPath) {
    args.push('-v', `${path.resolve(options.preloadHostPath)}:/opt/sandbox-preload.cjs:ro`);
  }
  if (options.resultNonce) {
    args.push('-e', `${TRUSTED_HARNESS_NONCE_ENV_KEY}=${options.resultNonce}`);
  }

  args.push(image, 'node', ...options.nodeArgs);
  return args;
}

/**
 * Generates an authoritative CommonJS harness wrapper executed by Node.js before
 * any student module is loaded. It:
 *  1. Captures & immediately deletes `process.env.__SMARTLMS_RESULT_NONCE` on line 1.
 *  2. Captures original `fs.writeSync` so student monkey-patching of `console.log` or
 *     `process.stdout.write` cannot forge or corrupt the structured verdict line.
 *  3. Loads the verified teacher test file; emits a nonce-authenticated JSON verdict
 *     only if the teacher test file completes (never solely from student `process.exit(0)`).
 */
export function buildTrustedTeacherHarnessSource(teacherTestRelPath: string): string {
  const safeLiteral = JSON.stringify(teacherTestRelPath);
  return `'use strict';
const __fs = require('fs');
const __path = require('path');
const __nonce = process.env[${JSON.stringify(TRUSTED_HARNESS_NONCE_ENV_KEY)}] || '';
delete process.env[${JSON.stringify(TRUSTED_HARNESS_NONCE_ENV_KEY)}];
const __rawWriteSync = __fs.writeSync.bind(__fs);
const __teacherRel = ${safeLiteral};
const __teacherAbs = __path.resolve(process.cwd(), __teacherRel);
let __emitted = false;
function __emit(payload) {
  if (__emitted || !__nonce) return;
  __emitted = true;
  const line = ${JSON.stringify(TRUSTED_HARNESS_VERDICT_PREFIX)} + JSON.stringify(Object.assign({
    nonce: __nonce,
    teacherTestFile: __teacherRel,
  }, payload)) + '\\n';
  try {
    __rawWriteSync(1, Buffer.from(line, 'utf8'));
  } catch (_) {}
}
let __reportedScore = null;
let __totalAssertions = 0;
let __passedAssertions = 0;
let __failedCount = 0;
Object.defineProperty(globalThis, '__SMARTLMS_TEST_CONTEXT__', {
  configurable: false,
  enumerable: false,
  writable: false,
  value: Object.freeze({
    pass(n = 1) { __totalAssertions += n; __passedAssertions += n; },
    fail(n = 1) { __totalAssertions += n; __failedCount += n; },
    setScore(s) {
      if (typeof s === 'number' && Number.isFinite(s) && s >= 0) {
        __reportedScore = s;
      }
    },
  }),
});
(async () => {
  try {
    const mod = require(__teacherAbs);
    if (typeof mod === 'function') {
      await mod(globalThis.__SMARTLMS_TEST_CONTEXT__);
    } else if (mod && typeof mod.then === 'function') {
      await mod;
    }
    const passed = __failedCount === 0 && (__reportedScore === null || __reportedScore > 0);
    __emit({
      passed,
      score: __reportedScore,
      totalAssertions: __totalAssertions,
      passedAssertions: __passedAssertions,
      failedCount: __failedCount,
    });
    process.exitCode = passed ? 0 : 1;
  } catch (err) {
    const msg = err && err.message ? String(err.message).slice(0, 500) : String(err).slice(0, 500);
    try { __rawWriteSync(2, Buffer.from(msg + '\\n', 'utf8')); } catch (_) {}
    __emit({
      passed: false,
      score: 0,
      totalAssertions: __totalAssertions,
      passedAssertions: __passedAssertions,
      failedCount: __failedCount + 1,
      error: msg,
    });
    process.exitCode = 1;
  }
})();
`;
}

/**
 * Verifies the nonce-authenticated verdict emitted by the trusted teacher harness.
 * Rejects bare `exitCode === 0` or spoofed `AUTOGRADE_SCORE: 100` stdout strings!
 */
export function parseTrustedHarnessVerdict(params: {
  readonly stdout: string;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly expectedNonce: string;
  readonly expectedTeacherTestFile: string;
  readonly maxScore: number;
}): TrustedHarnessVerdict {
  const {
    stdout,
    exitCode,
    timedOut,
    expectedNonce,
    expectedTeacherTestFile,
    maxScore,
  } = params;

  if (timedOut) {
    return {
      verified: false,
      passed: false,
      score: 0,
      totalAssertions: 0,
      passedAssertions: 0,
      failureReason: 'EXECUTION_TIMED_OUT',
    };
  }

  const expectedBuf = Buffer.from(expectedNonce, 'utf8');
  if (expectedBuf.byteLength < 16) {
    return {
      verified: false,
      passed: false,
      score: 0,
      totalAssertions: 0,
      passedAssertions: 0,
      failureReason: 'INVALID_EXPECTED_NONCE',
    };
  }

  const lines = stdout.split(/\r?\n/);
  let matchedVerdict: Record<string, unknown> | null = null;
  let matchCount = 0;

  for (const line of lines) {
    if (!line.startsWith(TRUSTED_HARNESS_VERDICT_PREFIX)) {
      continue;
    }
    const rawJson = line.slice(TRUSTED_HARNESS_VERDICT_PREFIX.length);
    try {
      const parsed = JSON.parse(rawJson) as Record<string, unknown>;
      if (typeof parsed.nonce !== 'string') {
        continue;
      }
      const actualBuf = Buffer.from(parsed.nonce, 'utf8');
      if (
        actualBuf.byteLength === expectedBuf.byteLength &&
        crypto.timingSafeEqual(actualBuf, expectedBuf)
      ) {
        matchedVerdict = parsed;
        matchCount += 1;
      }
    } catch {
      // Ignore malformed lines
    }
  }

  // Require exactly ONE valid nonce-authenticated verdict from the exact teacher test file
  if (matchCount !== 1 || !matchedVerdict) {
    return {
      verified: false,
      passed: false,
      score: 0,
      totalAssertions: 0,
      passedAssertions: 0,
      failureReason:
        matchCount > 1
          ? 'DUPLICATE_VERDICT_TAMPERING'
          : 'MISSING_TRUSTED_VERDICT',
    };
  }

  if (matchedVerdict.teacherTestFile !== expectedTeacherTestFile) {
    return {
      verified: false,
      passed: false,
      score: 0,
      totalAssertions: 0,
      passedAssertions: 0,
      failureReason: 'TEACHER_TEST_FILE_MISMATCH',
    };
  }

  const totalAssertions =
    typeof matchedVerdict.totalAssertions === 'number' &&
    Number.isFinite(matchedVerdict.totalAssertions) &&
    matchedVerdict.totalAssertions >= 0
      ? Math.floor(matchedVerdict.totalAssertions)
      : 0;
  const passedAssertions =
    typeof matchedVerdict.passedAssertions === 'number' &&
    Number.isFinite(matchedVerdict.passedAssertions) &&
    matchedVerdict.passedAssertions >= 0
      ? Math.floor(matchedVerdict.passedAssertions)
      : 0;

  const passed =
    matchedVerdict.passed === true && exitCode === 0 && !timedOut;

  let score = 0;
  if (
    typeof matchedVerdict.score === 'number' &&
    Number.isFinite(matchedVerdict.score) &&
    matchedVerdict.score >= 0
  ) {
    score = Math.min(maxScore, Number(matchedVerdict.score.toFixed(2)));
  } else if (passed) {
    score = maxScore;
  }

  return {
    verified: true,
    passed,
    score,
    totalAssertions,
    passedAssertions,
    failureReason: passed
      ? undefined
      : typeof matchedVerdict.error === 'string'
        ? matchedVerdict.error
        : 'TEACHER_ASSERTIONS_FAILED',
  };
}

/**
 * Recursively walks a cloned student workspace using `lstat` (never following symlinks)
 * and rejects any symbolic link or hardlink (`nlink > 1`) before teacher test overlay.
 */
export async function rejectWorkspaceSymlinksAndHardlinks(
  workDir: string,
): Promise<void> {
  const rootAbs = path.resolve(workDir);
  const stack: string[] = [rootAbs];

  while (stack.length > 0) {
    const currentDir = stack.pop() as string;
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const st = await fs.lstat(fullPath);
      if (st.isSymbolicLink()) {
        const rel = path.relative(rootAbs, fullPath).replace(/\\/g, '/');
        throw new Error(`SYMLINK_FORBIDDEN: Repository contains disallowed symlink '${rel}'`);
      }
      if (st.isDirectory()) {
        stack.push(fullPath);
      } else if (st.isFile()) {
        if (st.nlink > 1) {
          const rel = path.relative(rootAbs, fullPath).replace(/\\/g, '/');
          throw new Error(`HARDLINK_FORBIDDEN: Repository contains disallowed hardlink '${rel}'`);
        }
      } else {
        const rel = path.relative(rootAbs, fullPath).replace(/\\/g, '/');
        throw new Error(`SPECIAL_FILE_FORBIDDEN: Disallowed file type '${rel}' in workspace`);
      }
    }
  }
}

export function computeBufferSha256(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function tryRealpathVariantsSync(targetPath: string): string[] {
  const variants = new Set<string>([path.resolve(targetPath)]);
  try {
    variants.add(fsSync.realpathSync(targetPath));
  } catch {
    // Path may not exist yet
  }
  try {
    if (typeof fsSync.realpathSync.native === 'function') {
      variants.add(fsSync.realpathSync.native(targetPath));
    }
  } catch {
    // Ignore native realpath errors
  }
  return Array.from(variants);
}

/**
 * Resolves the compiled (`dist/.../sandbox-preload.js`) or CJS (`src/.../sandbox-preload.cjs`)
 * preload network/signal shield script executed via `--require` before student code.
 */
export function resolveSandboxPreloadPath(): string {
  const candidates = [
    path.join(__dirname, 'sandbox-preload.js'),
    path.join(__dirname, 'sandbox-preload.cjs'),
    path.resolve(__dirname, '../../../dist/queues/sandbox/sandbox-preload.js'),
  ];
  for (const candidate of candidates) {
    if (fsSync.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(
    'Smart LMS sandbox preload shield (sandbox-preload.js / sandbox-preload.cjs) not found',
  );
}

/**
 * Returns the active Node.js 22 native permission model CLI flag (`--permission` or `--experimental-permission`).
 */
export function resolveNodePermissionFlag(): string {
  return process.allowedNodeEnvironmentFlags.has('--permission')
    ? '--permission'
    : '--experimental-permission';
}

/**
 * Wraps student Node.js execution arguments with defense-in-depth protections:
 *  1. `--max-old-space-size=128` V8 heap limit
 *  2. Node.js 22 native Permission Model (`--permission`) restricting filesystem reads/writes
 *     strictly to the ephemeral `workDir` (plus read-only access to the single preload shield file)
 *  3. `--require <sandbox-preload>` disabling all network/DNS/socket APIs and protecting `process.kill`
 */
export function buildStudentNodeSandboxArgs(
  workDir: string,
  scriptArgs: readonly string[],
  maxOldSpaceMb: number = STUDENT_SANDBOX_MAX_OLD_SPACE_MB,
): string[] {
  if (!workDir || workDir.trim().length === 0) {
    throw new Error('workDir must be a non-empty path for student Node sandbox');
  }
  const safeHeapMb =
    Number.isInteger(maxOldSpaceMb) && maxOldSpaceMb >= 32 && maxOldSpaceMb <= 512
      ? maxOldSpaceMb
      : STUDENT_SANDBOX_MAX_OLD_SPACE_MB;

  const workDirVariants = tryRealpathVariantsSync(workDir);
  const preloadPath = resolveSandboxPreloadPath();
  const preloadVariants = tryRealpathVariantsSync(preloadPath);
  const effectivePreload = preloadVariants[preloadVariants.length - 1] ?? preloadPath;

  const allowReadPaths = Array.from(new Set<string>([...workDirVariants, ...preloadVariants]));
  const allowWritePaths = Array.from(new Set<string>(workDirVariants));

  return [
    `--max-old-space-size=${safeHeapMb}`,
    resolveNodePermissionFlag(),
    ...allowReadPaths.map((p) => `--allow-fs-read=${p}`),
    ...allowWritePaths.map((p) => `--allow-fs-write=${p}`),
    '--require',
    effectivePreload,
    ...scriptArgs,
  ];
}

export interface SandboxExecOptions {
  readonly command: string;
  readonly args?: readonly string[];
  readonly workDir?: string;
  readonly cleanupWorkDir?: boolean;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly extraEnv?: Readonly<Record<string, string>>;
  readonly internalHarnessNonce?: string;
}

export interface SandboxExecResult {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
  readonly timedOut: boolean;
  readonly durationMs: number;
  readonly workDir: string;
  readonly workDirCleaned: boolean;
}

/**
 * Builds a strictly allowlisted environment dictionary from scratch.
 * NEVER spreads or inherits `process.env`.
 */
export function buildSanitizedSandboxEnv(
  isolatedWorkDir: string,
  extraEnv?: Readonly<Record<string, string>>,
): NodeJS.ProcessEnv {
  if (!isolatedWorkDir || isolatedWorkDir.trim().length === 0) {
    throw new Error('isolatedWorkDir must be a non-empty path');
  }

  const resolvedWorkDir = path.resolve(isolatedWorkDir);
  const safePath =
    typeof process.env.PATH === 'string' && process.env.PATH.length > 0
      ? process.env.PATH
      : DEFAULT_POSIX_PATH;

  const cleanEnv: NodeJS.ProcessEnv = {
    PATH: safePath,
    HOME: resolvedWorkDir,
    TMPDIR: resolvedWorkDir,
    TEMP: resolvedWorkDir,
    NODE_ENV: 'test',
    CI: 'true',
    LANG: 'C.UTF-8',
  };

  if (extraEnv) {
    for (const [key, value] of Object.entries(extraEnv)) {
      if (FORBIDDEN_KEY_SET.has(key) || SENSITIVE_ENV_NAME_PATTERN.test(key)) {
        throw new Error(`Refusing to inject forbidden or sensitive env key into sandbox: ${key}`);
      }
      cleanEnv[key] = value;
    }
  }

  for (const forbiddenKey of FORBIDDEN_SECRET_ENV_KEYS) {
    if (forbiddenKey in cleanEnv || cleanEnv[forbiddenKey] !== undefined) {
      delete cleanEnv[forbiddenKey];
      throw new Error(`Security invariant violation: ${forbiddenKey} leaked into sandbox env`);
    }
  }

  return cleanEnv;
}

export async function resolveSandboxRootDir(preferredRootDir?: string): Promise<string> {
  const candidates: string[] = [];
  if (preferredRootDir && preferredRootDir.trim().length > 0) {
    candidates.push(path.resolve(preferredRootDir));
  }
  if (process.platform !== 'win32') {
    candidates.push('/tmp/autograde-work');
  }
  candidates.push(path.join(os.tmpdir(), 'smart-lms-sandbox'));

  for (const candidate of candidates) {
    try {
      await fs.mkdir(candidate, { recursive: true, mode: 0o700 });
      await fs.access(candidate);
      return candidate;
    } catch {
      // Try next candidate
    }
  }

  const fallback = path.join(os.tmpdir(), 'smart-lms-sandbox-fallback');
  await fs.mkdir(fallback, { recursive: true });
  return fallback;
}

export async function createIsolatedSandboxDir(
  prefix = 'autograde-',
  preferredRootDir?: string,
): Promise<string> {
  const sanitizedPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'autograde-';
  const rootDir = await resolveSandboxRootDir(preferredRootDir);
  return fs.mkdtemp(path.join(rootDir, `${sanitizedPrefix}-`));
}

export async function cleanupIsolatedSandboxDir(workDir: string): Promise<void> {
  const resolved = path.resolve(workDir);
  const rootParsed = path.parse(resolved).root;
  const sysTmpResolved = path.resolve(os.tmpdir());

  if (resolved === rootParsed || resolved === sysTmpResolved) {
    throw new Error(`Refusing to delete unsafe root directory: ${resolved}`);
  }

  await fs.rm(resolved, { recursive: true, force: true });
}

export async function withIsolatedSandboxDir<T>(
  fn: (workDir: string) => Promise<T>,
  prefix = 'autograde-',
  preferredRootDir?: string,
): Promise<T> {
  const workDir = await createIsolatedSandboxDir(prefix, preferredRootDir);
  try {
    return await fn(workDir);
  } finally {
    await cleanupIsolatedSandboxDir(workDir);
  }
}

interface BoundedStreamCollector {
  append(chunk: Buffer): void;
  toStringUtf8(): string;
  isTruncated(): boolean;
}

function createBoundedCollector(maxBytes: number): BoundedStreamCollector {
  const chunks: Buffer[] = [];
  let collectedBytes = 0;
  let truncated = false;

  return {
    append(chunk: Buffer): void {
      if (collectedBytes >= maxBytes) {
        truncated = true;
        return;
      }
      const remaining = maxBytes - collectedBytes;
      if (chunk.byteLength <= remaining) {
        chunks.push(chunk);
        collectedBytes += chunk.byteLength;
      } else {
        chunks.push(chunk.subarray(0, remaining));
        collectedBytes += remaining;
        truncated = true;
      }
    },
    toStringUtf8(): string {
      return Buffer.concat(chunks, collectedBytes).toString('utf8');
    },
    isTruncated(): boolean {
      return truncated;
    },
  };
}

export async function runSandboxedCommand(
  options: SandboxExecOptions,
): Promise<SandboxExecResult> {
  const timeoutMs =
    options.timeoutMs !== undefined && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TIMEOUT_MS;
  const maxOutputBytes =
    options.maxOutputBytes !== undefined && options.maxOutputBytes > 0
      ? options.maxOutputBytes
      : DEFAULT_MAX_OUTPUT_BYTES;

  if (!options.command || options.command.trim().length === 0) {
    throw new Error('Sandbox command must not be empty');
  }

  const createdEphemeralDir = options.workDir === undefined;
  const workDir = options.workDir
    ? path.resolve(options.workDir)
    : await createIsolatedSandboxDir('sandbox-exec');
  const shouldCleanup = options.cleanupWorkDir ?? createdEphemeralDir;

  if (!createdEphemeralDir) {
    await fs.mkdir(workDir, { recursive: true });
  }

  const sanitizedEnv = buildSanitizedSandboxEnv(workDir, options.extraEnv);
  if (options.internalHarnessNonce) {
    sanitizedEnv[TRUSTED_HARNESS_NONCE_ENV_KEY] = options.internalHarnessNonce;
  }

  const stdoutCollector = createBoundedCollector(maxOutputBytes);
  const stderrCollector = createBoundedCollector(maxOutputBytes);
  const startedAt = Date.now();

  let workDirCleaned = false;

  try {
    const executionOutcome = await new Promise<{
      exitCode: number | null;
      signal: NodeJS.Signals | null;
      timedOut: boolean;
    }>((resolve, reject) => {
      let settled = false;
      let timedOut = false;
      let forceReapTimer: NodeJS.Timeout | undefined;

      const usePosixProcessGroup = process.platform !== 'win32';

      const child = spawn(options.command, [...(options.args ?? [])], {
        cwd: workDir,
        env: sanitizedEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        detached: usePosixProcessGroup,
        windowsHide: true,
      });

      const reapChildProcessGroup = (): void => {
        if (usePosixProcessGroup && typeof child.pid === 'number' && child.pid > 1) {
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch {
            // Process group may have already exited
          }
        }
        try {
          child.kill('SIGKILL');
        } catch {
          // Child may have already exited
        }
      };

      const finish = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timeoutTimer);
        if (forceReapTimer) {
          clearTimeout(forceReapTimer);
        }
        if (usePosixProcessGroup && typeof child.pid === 'number' && child.pid > 1) {
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch {
            // Ensure no backgrounded process-group members survive
          }
        }
        resolve({ exitCode, signal, timedOut });
      };

      const timeoutTimer = setTimeout(() => {
        timedOut = true;
        reapChildProcessGroup();
        forceReapTimer = setTimeout(() => {
          reapChildProcessGroup();
          child.stdout?.destroy();
          child.stderr?.destroy();
          finish(null, 'SIGKILL');
        }, 300);
        forceReapTimer.unref();
      }, timeoutMs);
      timeoutTimer.unref();

      child.stdout?.on('data', (chunk: Buffer | string) => {
        stdoutCollector.append(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });

      child.stderr?.on('data', (chunk: Buffer | string) => {
        stderrCollector.append(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });

      child.on('error', (err: Error) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timeoutTimer);
        if (forceReapTimer) {
          clearTimeout(forceReapTimer);
        }
        reapChildProcessGroup();
        reject(err);
      });

      child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
        finish(code, signal);
      });
    });

    if (shouldCleanup) {
      await cleanupIsolatedSandboxDir(workDir);
      workDirCleaned = true;
    }

    return {
      exitCode: executionOutcome.exitCode,
      signal: executionOutcome.signal,
      stdout: stdoutCollector.toStringUtf8(),
      stderr: stderrCollector.toStringUtf8(),
      stdoutTruncated: stdoutCollector.isTruncated(),
      stderrTruncated: stderrCollector.isTruncated(),
      timedOut: executionOutcome.timedOut,
      durationMs: Math.max(0, Date.now() - startedAt),
      workDir,
      workDirCleaned,
    };
  } catch (err) {
    if (shouldCleanup) {
      await cleanupIsolatedSandboxDir(workDir).catch(() => undefined);
    }
    throw err;
  }
}
