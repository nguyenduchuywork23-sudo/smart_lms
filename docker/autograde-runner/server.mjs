import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

/**
 * Smart LMS — Standalone Zero-Credential Auto-Grader Runner Service
 *
 * Security boundary:
 *  - Runs as a dedicated helper outside the credential-bearing Worker container.
 *  - Exposes ONLY POST /execute and GET /health.
 *  - Accepts ONLY validated workspace file maps, a whitelisted relative JS entrypoint,
 *    and a bounded timeout (max 30s). Rejects arbitrary commands, Docker flags,
 *    symlinks, path traversal, and oversized payloads.
 *  - Executes untrusted student code in a hardened ephemeral container:
 *      --rm --init --network=none --ipc=none --read-only --user 65534:65534
 *      --cap-drop=ALL --security-opt no-new-privileges:true
 *      --pids-limit 64 --memory 192m --memory-swap 192m --cpus 0.50
 *  - Always cleans up both temp workspace and container name on exit/timeout.
 */

const LISTEN_HOST = process.env.RUNNER_HOST || '127.0.0.1';
const LISTEN_PORT = Number.parseInt(process.env.RUNNER_PORT || '4100', 10);
const RUNNER_AUTH_TOKEN = (process.env.AUTOGRADE_RUNNER_AUTH_TOKEN || '').trim();
const SANDBOX_IMAGE = (process.env.AUTOGRADE_SANDBOX_IMAGE || 'node:22-alpine').trim();
const SANDBOX_MEMORY_MB = Math.min(Math.max(Number.parseInt(process.env.AUTOGRADE_MEMORY_MB || '192', 10) || 192, 64), 512);
const SANDBOX_PIDS_LIMIT = Math.min(Math.max(Number.parseInt(process.env.AUTOGRADE_PIDS_LIMIT || '64', 10) || 64, 16), 128);
const SANDBOX_CPUS = (process.env.AUTOGRADE_CPUS || '0.50').trim();
const MAX_TIMEOUT_MS = 30_000;
const MAX_REQUEST_BYTES = 2 * 1024 * 1024; // 2 MiB max payload
const MAX_FILES = 128;
const MAX_OUTPUT_BYTES = 256 * 1024; // 256 KiB per stream
const MAX_CONCURRENT = Math.max(1, Number.parseInt(process.env.RUNNER_MAX_CONCURRENT || '1', 10) || 1);

let activeExecutions = 0;

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload, 'utf8'),
  });
  res.end(payload);
}

function isSafeRelPath(rel) {
  if (typeof rel !== 'string') return false;
  const norm = rel.trim().replace(/\\/g, '/');
  if (!norm || norm.startsWith('/') || /^[a-zA-Z]:/.test(norm)) return false;
  const segs = norm.split('/');
  return !segs.some((s) => !s || s === '.' || s === '..' || s === '.git');
}

function verifyAuth(req) {
  if (!RUNNER_AUTH_TOKEN) return false;
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) return false;
  const actual = Buffer.from(auth.slice(7).trim(), 'utf8');
  const expected = Buffer.from(RUNNER_AUTH_TOKEN, 'utf8');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

async function readBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_REQUEST_BYTES) {
      const err = new Error('PAYLOAD_TOO_LARGE');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function executeInContainer({ files, entrypoint, timeoutMs, harnessNonce }) {
  const runId = crypto.randomBytes(8).toString('hex');
  const containerName = `smartlms-ag-${runId}`;
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'smartlms-runner-'));
  const startMs = Date.now();
  let timedOut = false;

  try {
    // Ensure non-root sandbox user (65534:65534) can traverse read-only bind mount on Linux
    await fs.chmod(workDir, 0o755).catch(() => {});
    for (const file of files) {
      const rel = file.path.trim().replace(/\\/g, '/');
      if (!isSafeRelPath(rel)) {
        throw Object.assign(new Error(`INVALID_FILE_PATH: ${rel}`), { statusCode: 400 });
      }
      const abs = path.join(workDir, rel);
      await fs.mkdir(path.dirname(abs), { recursive: true, mode: 0o755 });
      const buf = Buffer.from(String(file.content ?? ''), 'utf8');
      await fs.writeFile(abs, buf, { mode: file.readOnly ? 0o444 : 0o644 });
      await fs.chmod(abs, file.readOnly ? 0o444 : 0o644).catch(() => {});
    }

    const dockerArgs = [
      'run',
      '--rm',
      ...(harnessNonce ? ['-i'] : []),
      '--name',
      containerName,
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
      String(SANDBOX_PIDS_LIMIT),
      '--memory',
      `${SANDBOX_MEMORY_MB}m`,
      '--memory-swap',
      `${SANDBOX_MEMORY_MB}m`,
      '--cpus',
      SANDBOX_CPUS,
      '--tmpfs',
      '/tmp:rw,noexec,nosuid,nodev,size=32m',
      '--workdir',
      '/workspace',
      '-v',
      `${path.resolve(workDir)}:/workspace:ro`,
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
      SANDBOX_IMAGE,
      'node',
      `--max-old-space-size=${Math.min(128, SANDBOX_MEMORY_MB - 32)}`,
      entrypoint,
    ];

    const result = await new Promise((resolve) => {
      const child = spawn('docker', dockerArgs, {
        stdio: [harnessNonce ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      });
      if (harnessNonce && child.stdin) {
        child.stdin.on('error', () => {});
        child.stdin.end(`${harnessNonce}\n`, 'utf8');
      }
      const outChunks = [];
      const errChunks = [];
      let outBytes = 0;
      let errBytes = 0;
      let stdoutTruncated = false;
      let stderrTruncated = false;

      child.stdout.on('data', (chunk) => {
        if (outBytes >= MAX_OUTPUT_BYTES) {
          stdoutTruncated = true;
          return;
        }
        const remaining = MAX_OUTPUT_BYTES - outBytes;
        if (chunk.length > remaining) {
          outChunks.push(chunk.subarray(0, remaining));
          outBytes += remaining;
          stdoutTruncated = true;
        } else {
          outChunks.push(chunk);
          outBytes += chunk.length;
        }
      });

      child.stderr.on('data', (chunk) => {
        if (errBytes >= MAX_OUTPUT_BYTES) {
          stderrTruncated = true;
          return;
        }
        const remaining = MAX_OUTPUT_BYTES - errBytes;
        if (chunk.length > remaining) {
          errChunks.push(chunk.subarray(0, remaining));
          errBytes += remaining;
          stderrTruncated = true;
        } else {
          errChunks.push(chunk);
          errBytes += chunk.length;
        }
      });

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
        const killer = spawn('docker', ['rm', '-f', containerName], { stdio: 'ignore' });
        killer.on('error', () => {});
      }, timeoutMs);

      child.on('error', (err) => {
        clearTimeout(timer);
        resolve({
          exitCode: null,
          signal: null,
          timedOut: false,
          stdout: '',
          stderr: err.message,
          stdoutTruncated: false,
          stderrTruncated: false,
        });
      });

      child.on('close', (code, signal) => {
        clearTimeout(timer);
        resolve({
          exitCode: typeof code === 'number' ? code : null,
          signal: signal || null,
          timedOut,
          stdout: Buffer.concat(outChunks).toString('utf8'),
          stderr: Buffer.concat(errChunks).toString('utf8'),
          stdoutTruncated,
          stderrTruncated,
        });
      });
    });

    return {
      ...result,
      durationMs: Date.now() - startMs,
    };
  } finally {
    // Best-effort container cleanup & guaranteed temp dir cleanup
    await new Promise((resolve) => {
      const rm = spawn('docker', ['rm', '-f', containerName], { stdio: 'ignore' });
      rm.on('close', () => resolve());
      rm.on('error', () => resolve());
    });
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/health') {
      return sendJson(res, 200, {
        status: 'ok',
        service: 'smart-lms-autograde-runner',
        sandboxImage: SANDBOX_IMAGE,
        authConfigured: Boolean(RUNNER_AUTH_TOKEN),
        activeExecutions,
        maxConcurrent: MAX_CONCURRENT,
      });
    }

    if (req.method !== 'POST' || req.url !== '/execute') {
      return sendJson(res, 404, { error: 'NOT_FOUND' });
    }

    if (!RUNNER_AUTH_TOKEN) {
      return sendJson(res, 503, { error: 'RUNNER_AUTH_TOKEN_REQUIRED' });
    }

    if (!verifyAuth(req)) {
      return sendJson(res, 401, { error: 'UNAUTHORIZED' });
    }

    // Reserve concurrency slot SYNCHRONOUSLY before any `await` (e.g. readBody)
    // so two simultaneous requests can never both bypass MAX_CONCURRENT.
    if (activeExecutions >= MAX_CONCURRENT) {
      return sendJson(res, 429, { error: 'RUNNER_BUSY' });
    }
    activeExecutions += 1;

    try {
      const raw = await readBody(req);
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        return sendJson(res, 400, { error: 'INVALID_JSON' });
      }

      if (!body || !Array.isArray(body.files) || body.files.length === 0 || body.files.length > MAX_FILES) {
        return sendJson(res, 400, { error: 'INVALID_FILES' });
      }
      if (!isSafeRelPath(body.entrypoint) || !/\.(cjs|mjs|js)$/i.test(body.entrypoint)) {
        return sendJson(res, 400, { error: 'INVALID_ENTRYPOINT' });
      }
      const timeoutMs = Math.min(Math.max(Number(body.timeoutMs) || 10_000, 500), MAX_TIMEOUT_MS);
      let harnessNonce = null;
      if (body.harnessNonce !== undefined && body.harnessNonce !== null) {
        if (typeof body.harnessNonce !== 'string' || !/^[0-9a-f]{32,64}$/.test(body.harnessNonce)) {
          return sendJson(res, 400, { error: 'INVALID_HARNESS_NONCE' });
        }
        harnessNonce = body.harnessNonce;
      }

      const outcome = await executeInContainer({
        files: body.files,
        entrypoint: body.entrypoint.trim().replace(/\\/g, '/'),
        timeoutMs,
        harnessNonce,
      });
      return sendJson(res, 200, outcome);
    } finally {
      activeExecutions -= 1;
    }
  } catch (err) {
    const code = err && Number.isInteger(err.statusCode) ? err.statusCode : 500;
    return sendJson(res, code, {
      error: err instanceof Error ? err.message : 'RUNNER_ERROR',
    });
  }
});

server.listen(LISTEN_PORT, LISTEN_HOST, () => {
  process.stdout.write(
    `[smart-lms-autograde-runner] listening on http://${LISTEN_HOST}:${LISTEN_PORT} (image=${SANDBOX_IMAGE}, maxConcurrent=${MAX_CONCURRENT})\n`,
  );
});
