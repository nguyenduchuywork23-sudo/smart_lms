import { spawn } from 'child_process';
import * as fsSync from 'fs';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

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
 * Wraps student Node.js execution arguments with:
 *  1. `--max-old-space-size=128` V8 heap limit
 *  2. Node.js 22 native Permission Model (`--permission`) restricting filesystem reads/writes
 *     strictly to the ephemeral `workDir` (plus read-only access to the single preload shield file),
 *     implicitly blocking `child_process`, `worker_threads`, native addons, WASI, `/proc/1/environ`,
 *     `/gitea-bootstrap`, and `/app/apps/api`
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

/**
 * Resolves the parent sandbox root directory, preferring `/tmp/autograde-work` on Linux
 * containers when writable, and falling back to an OS temp subdirectory.
 */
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

/**
 * Creates a fresh, isolated working directory for a single sandboxed task.
 */
export async function createIsolatedSandboxDir(
  prefix = 'autograde-',
  preferredRootDir?: string,
): Promise<string> {
  const sanitizedPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'autograde-';
  const rootDir = await resolveSandboxRootDir(preferredRootDir);
  return fs.mkdtemp(path.join(rootDir, `${sanitizedPrefix}-`));
}

/**
 * Safely deletes an isolated working directory and all artifacts inside it.
 */
export async function cleanupIsolatedSandboxDir(workDir: string): Promise<void> {
  const resolved = path.resolve(workDir);
  const rootParsed = path.parse(resolved).root;
  const sysTmpResolved = path.resolve(os.tmpdir());

  if (resolved === rootParsed || resolved === sysTmpResolved) {
    throw new Error(`Refusing to delete unsafe root directory: ${resolved}`);
  }

  await fs.rm(resolved, { recursive: true, force: true });
}

/**
 * Helper to execute an async workflow inside an ephemeral isolated directory
 * with guaranteed cleanup in `finally`.
 */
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

/**
 * Executes an external command inside an isolated working directory with:
 * 1. Strictly scrubbed allowlist `env` (zero `process.env` inheritance)
 * 2. Hard timeout kill (`SIGKILL`)
 * 3. Bounded stdout/stderr memory buffers
 * 4. Automatic temporary directory cleanup
 */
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
