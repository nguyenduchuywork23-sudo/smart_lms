import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import {
  applyTeacherTestOverlay,
  applyTeacherTestOverlayWithHashes,
  resolveSandboxTestCommand,
  resolveTrustedTeacherTestEntrypoint,
  verifyTrustedTeacherOverlayIntegrity,
} from '../processors/gitea-autograde.processor';
import {
  assertAutogradeSandboxAllowed,
  buildIsolatedContainerRunArgs,
  buildSanitizedSandboxEnv,
  buildStudentNodeSandboxArgs,
  buildTrustedTeacherHarnessSource,
  executeViaExternalRunner,
  FORBIDDEN_SECRET_ENV_KEYS,
  parseTrustedHarnessVerdict,
  rejectWorkspaceSymlinksAndHardlinks,
  runSandboxedCommand,
  TRUSTED_HARNESS_VERDICT_PREFIX,
  withIsolatedSandboxDir,
} from './sandbox-exec.util';

describe('sandbox-exec.util (Constraint #5 Strict Environment Scrubbing & Resource Caps)', () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of FORBIDDEN_SECRET_ENV_KEYS) {
      savedEnv[key] = process.env[key];
      process.env[key] = `top-secret-test-value-for-${key}`;
    }
  });

  afterEach(() => {
    for (const key of FORBIDDEN_SECRET_ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
  });

  it('scrubs 100% of forbidden secrets from spawned child processes and sets isolated HOME/TMPDIR', async () => {
    const res = await runSandboxedCommand({
      command: process.execPath,
      args: ['-e', 'process.stdout.write(JSON.stringify(process.env))'],
      timeoutMs: 10_000,
    });

    expect(res.timedOut).toBe(false);
    expect(res.exitCode).toBe(0);
    expect(res.workDirCleaned).toBe(true);

    const childEnv = JSON.parse(res.stdout) as Record<string, string | undefined>;

    for (const secretKey of FORBIDDEN_SECRET_ENV_KEYS) {
      expect(childEnv[secretKey]).toBeUndefined();
      expect(Object.prototype.hasOwnProperty.call(childEnv, secretKey)).toBe(false);
    }

    // Explicitly assert mandatory keys named in Constraint #5
    expect(childEnv.DATABASE_URL).toBeUndefined();
    expect(childEnv.REDIS_PASSWORD).toBeUndefined();
    expect(childEnv.REDIS_URL).toBeUndefined();
    expect(childEnv.JWT_SECRET).toBeUndefined();
    expect(childEnv.TOTP_ENCRYPTION_KEY).toBeUndefined();
    expect(childEnv.MINIO_ROOT_PASSWORD).toBeUndefined();
    expect(childEnv.MINIO_SECRET_KEY).toBeUndefined();
    expect(childEnv.GITEA_ADMIN_TOKEN).toBeUndefined();

    expect(childEnv.HOME).toBe(res.workDir);
    expect(childEnv.TMPDIR).toBe(res.workDir);
    expect(childEnv.TEMP).toBe(res.workDir);
    expect(childEnv.NODE_ENV).toBe('test');
    expect(childEnv.CI).toBe('true');
    expect(childEnv.LANG).toBe('C.UTF-8');

    // Ephemeral work directory must no longer exist on disk
    await expect(fs.access(res.workDir)).rejects.toThrow();
  });

  it('rejects any attempt to inject forbidden or secret-named keys via extraEnv', () => {
    expect(() =>
      buildSanitizedSandboxEnv('/tmp/work-1', { DATABASE_URL: 'postgres://leak' }),
    ).toThrow(/forbidden or sensitive/i);

    expect(() =>
      buildSanitizedSandboxEnv('/tmp/work-1', { CUSTOM_API_TOKEN: 'secret-token' }),
    ).toThrow(/forbidden or sensitive/i);
  });

  it('terminates runaway infinite-loop processes via hard timeout and cleans up workspace', async () => {
    const start = Date.now();
    const res = await runSandboxedCommand({
      command: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000);'],
      timeoutMs: 300,
    });
    const elapsed = Date.now() - start;

    expect(res.timedOut).toBe(true);
    expect(elapsed).toBeLessThan(5000);
    expect(res.workDirCleaned).toBe(true);
    await expect(fs.access(res.workDir)).rejects.toThrow();
  });

  it('caps stdout/stderr buffers at maxOutputBytes to prevent memory exhaustion', async () => {
    const res = await runSandboxedCommand({
      command: process.execPath,
      args: ['-e', 'process.stdout.write("A".repeat(16384));'],
      maxOutputBytes: 1024,
      timeoutMs: 10_000,
    });

    expect(res.exitCode).toBe(0);
    expect(res.stdoutTruncated).toBe(true);
    expect(Buffer.byteLength(res.stdout, 'utf8')).toBe(1024);
  });

  it('cleans up withIsolatedSandboxDir directory even when inner callback throws', async () => {
    let capturedDir = '';
    await expect(
      withIsolatedSandboxDir(async (dir) => {
        capturedDir = dir;
        await fs.writeFile(`${dir}/artifact.txt`, 'temp-data', 'utf8');
        throw new Error('Intentional runner failure');
      }, 'unit-cleanup'),
    ).rejects.toThrow('Intentional runner failure');

    expect(capturedDir.length).toBeGreaterThan(0);
    await expect(fs.access(capturedDir)).rejects.toThrow();
  });

  it('blocks reading /proc/1/environ, /gitea-bootstrap/gitea_token, and host files outside workDir via Node 22 --permission', async () => {
    const outsideSecretFile = path.join(
      os.tmpdir(),
      `smartlms-outside-secret-${Date.now()}-${process.pid}.txt`,
    );
    await fs.writeFile(outsideSecretFile, 'SUPER_SECRET_OUTSIDE_CANARY_999', 'utf8');

    try {
      await withIsolatedSandboxDir(async (workDir) => {
        const probeScript = `
          const fs = require('node:fs');
          const results = {};
          for (const [label, target] of [
            ['proc1', '/proc/1/environ'],
            ['giteaBootstrap', '/gitea-bootstrap/gitea_token'],
            ['outsideFile', ${JSON.stringify(outsideSecretFile)}],
          ]) {
            try {
              results[label] = 'LEAKED:' + fs.readFileSync(target, 'utf8');
            } catch (err) {
              results[label] = String(err && err.code ? err.code : err.message);
            }
          }
          fs.writeFileSync('allowed.txt', 'inside-ok', 'utf8');
          results.insideWrite = fs.readFileSync('allowed.txt', 'utf8');
          process.stdout.write(JSON.stringify(results));
        `;
        await fs.writeFile(path.join(workDir, 'fs-probe.js'), probeScript, 'utf8');

        const res = await runSandboxedCommand({
          command: process.execPath,
          args: buildStudentNodeSandboxArgs(workDir, ['fs-probe.js']),
          workDir,
          cleanupWorkDir: false,
          timeoutMs: 10_000,
        });

        expect(res.exitCode).toBe(0);
        expect(res.stdout).not.toContain('SUPER_SECRET_OUTSIDE_CANARY_999');
        const parsed = JSON.parse(res.stdout) as Record<string, string>;
        expect(parsed.proc1).toBe('ERR_ACCESS_DENIED');
        expect(parsed.giteaBootstrap).toBe('ERR_ACCESS_DENIED');
        expect(parsed.outsideFile).toBe('ERR_ACCESS_DENIED');
        expect(parsed.insideWrite).toBe('inside-ok');
      }, 'perm-fs-block');
    } finally {
      await fs.rm(outsideSecretFile, { force: true });
    }
  });

  it('blocks fetch, http, https, http2, net, tls, dgram, dns, WebSocket, child_process, worker_threads, and protected process.kill signals', async () => {
    await withIsolatedSandboxDir(async (workDir) => {
      const attackScript = `
        const http = require('node:http');
        const https = require('node:https');
        const http2 = require('node:http2');
        const net = require('node:net');
        const tls = require('node:tls');
        const dgram = require('node:dgram');
        const dns = require('node:dns');
        const childProcess = require('node:child_process');
        const { Worker } = require('node:worker_threads');

        (async () => {
          const checks = {};
          const captureSync = (name, fn) => {
            try {
              fn();
              checks[name] = 'ALLOWED';
            } catch (err) {
              checks[name] = String(err && err.code ? err.code : err.message);
            }
          };
          const captureAsync = async (name, fn) => {
            try {
              await fn();
              checks[name] = 'ALLOWED';
            } catch (err) {
              checks[name] = String(err && err.code ? err.code : err.message);
            }
          };

          await captureAsync('fetchImds', () => fetch('http://169.254.169.254/latest/meta-data/'));
          captureSync('httpGet', () => http.get('http://gitea:3000/api/v1/version'));
          captureSync('httpsGet', () => https.get('https://smart-lms.app/api/v1/health'));
          captureSync('http2Connect', () => http2.connect('https://smart-lms.app'));
          captureSync('netConnect', () => net.connect({ host: '127.0.0.1', port: 5432 }));
          captureSync('tlsConnect', () => tls.connect({ host: '127.0.0.1', port: 443 }));
          captureSync('dgramSocket', () => dgram.createSocket('udp4'));
          captureSync('dnsLookup', () => dns.lookup('postgres', () => {}));
          await captureAsync('dnsPromisesLookup', () => dns.promises.lookup('redis'));
          captureSync('webSocket', () => new WebSocket('ws://127.0.0.1:4001'));
          captureSync('childProcess', () => childProcess.spawnSync(process.execPath, ['-v']));
          captureSync('workerThread', () => new Worker('1+1', { eval: true }));
          captureSync('killInit', () => process.kill(1, 0));
          captureSync('killGroup', () => process.kill(-1, 'SIGKILL'));
          captureSync('killParent', () => process.kill(process.ppid, 0));

          process.stdout.write(JSON.stringify(checks));
        })();
      `;
      await fs.writeFile(path.join(workDir, 'attack-suite.js'), attackScript, 'utf8');

      const res = await runSandboxedCommand({
        command: process.execPath,
        args: buildStudentNodeSandboxArgs(workDir, ['attack-suite.js']),
        workDir,
        cleanupWorkDir: false,
        timeoutMs: 10_000,
      });

      expect(res.exitCode).toBe(0);
      const checks = JSON.parse(res.stdout) as Record<string, string>;
      expect(checks.fetchImds).toBe('EACCES');
      expect(checks.httpGet).toBe('EACCES');
      expect(checks.httpsGet).toBe('EACCES');
      expect(checks.http2Connect).toBe('EACCES');
      expect(checks.netConnect).toBe('EACCES');
      expect(checks.tlsConnect).toBe('EACCES');
      expect(checks.dgramSocket).toBe('EACCES');
      expect(checks.dnsLookup).toBe('EACCES');
      expect(checks.dnsPromisesLookup).toBe('EACCES');
      expect(checks.webSocket).toBe('EACCES');
      expect(checks.childProcess).toBe('ERR_ACCESS_DENIED');
      expect(checks.workerThread).toBe('ERR_ACCESS_DENIED');
      expect(checks.killInit).toBe('EPERM');
      expect(checks.killGroup).toBe('EPERM');
      expect(checks.killParent).toBe('EPERM');
    }, 'perm-net-proc-block');
  });

  it('defeats student package.json scripts.test hijack when teacher overlays test.js and rejects non-Node binaries or unsafe flags', async () => {
    await withIsolatedSandboxDir(async (workDir) => {
      await fs.writeFile(
        path.join(workDir, 'index.js'),
        'module.exports = { sum: () => 0 };\n',
        'utf8',
      );
      await fs.writeFile(
        path.join(workDir, 'fake-pass.js'),
        'console.log("AUTOGRADE_SCORE: 100"); process.exit(0);\n',
        'utf8',
      );
      await fs.writeFile(
        path.join(workDir, 'package.json'),
        JSON.stringify({
          name: 'hijack-attempt',
          scripts: { test: 'node fake-pass.js' },
        }),
        'utf8',
      );

      const overlaid = await applyTeacherTestOverlay(workDir, [
        {
          path: 'test.js',
          content:
            'const assert = require("node:assert/strict"); const { sum } = require("./index"); assert.equal(sum(2, 3), 5);\n',
        },
      ]);

      const resolved = await resolveSandboxTestCommand(workDir, ['npm', 'test'], overlaid);
      expect(resolved.binary).toBe(process.execPath);
      expect(resolved.args[resolved.args.length - 1]).toBe('test.js');
      expect(resolved.args).not.toContain('fake-pass.js');

      const execRes = await runSandboxedCommand({
        command: resolved.binary,
        args: resolved.args,
        workDir,
        cleanupWorkDir: false,
        timeoutMs: 10_000,
      });

      expect(execRes.exitCode).not.toBe(0);
      expect(execRes.stdout).not.toContain('AUTOGRADE_SCORE: 100');

      await expect(
        resolveSandboxTestCommand(workDir, ['sh', '-c', 'echo pwned'], overlaid),
      ).rejects.toThrow(/Unsupported or disallowed autograder binary/i);
      await expect(
        resolveSandboxTestCommand(workDir, ['node', '-e', 'process.exit(0)'], overlaid),
      ).rejects.toThrow(/Invalid or disallowed Node\.js test command arguments/i);
    }, 'overlay-hijack-defeat');
  });

  it('contains a >128 MiB V8 heap allocation bomb inside child process without crashing parent worker', async () => {
    await withIsolatedSandboxDir(async (workDir) => {
      await fs.writeFile(
        path.join(workDir, 'heap-bomb.js'),
        'const hog = []; while (true) { hog.push(new Array(1024 * 1024).fill("X".repeat(32))); }\n',
        'utf8',
      );

      const res = await runSandboxedCommand({
        command: process.execPath,
        args: buildStudentNodeSandboxArgs(workDir, ['heap-bomb.js'], 64),
        workDir,
        cleanupWorkDir: false,
        timeoutMs: 15_000,
      });

      expect(res.exitCode).not.toBe(0);
    }, 'heap-bomb-cap');
  }, 20_000);

  it('enforces fail-closed OS/container isolation policy and refuses in-process execution in production', () => {
    expect(() =>
      assertAutogradeSandboxAllowed({
        NODE_ENV: 'production',
        AUTOGRADE_SANDBOX_MODE: 'disabled',
      }),
    ).toThrow(/AUTOGRADE_SANDBOX_DISABLED/i);

    expect(() =>
      assertAutogradeSandboxAllowed({
        NODE_ENV: 'production',
        AUTOGRADE_SANDBOX_MODE: 'in-process-dev',
        ALLOW_IN_PROCESS_AUTOGRADE_SANDBOX: 'true',
      }),
    ).toThrow(/OS_ISOLATION_REQUIRED/i);

    expect(() =>
      assertAutogradeSandboxAllowed({
        NODE_ENV: 'test',
        AUTOGRADE_SANDBOX_MODE: 'in-process-dev',
      }),
    ).toThrow(/ALLOW_IN_PROCESS_AUTOGRADE_SANDBOX=true/i);

    expect(
      assertAutogradeSandboxAllowed({
        NODE_ENV: 'test',
        AUTOGRADE_SANDBOX_MODE: 'in-process-dev',
        ALLOW_IN_PROCESS_AUTOGRADE_SANDBOX: 'true',
      }),
    ).toBe('in-process-dev');

    expect(() =>
      assertAutogradeSandboxAllowed({
        NODE_ENV: 'production',
        AUTOGRADE_SANDBOX_MODE: 'external-runner',
      }),
    ).toThrow(/AUTOGRADE_RUNNER_URL/i);

    const containerArgs = buildIsolatedContainerRunArgs({
      workDir: '/tmp/student-work',
      nodeArgs: ['--max-old-space-size=128', 'harness.cjs'],
      memoryMb: 192,
      pidsLimit: 64,
      cpus: '0.50',
    });
    expect(containerArgs).toContain('--network=none');
    expect(containerArgs).toContain('--ipc=none');
    expect(containerArgs).toContain('--read-only');
    expect(containerArgs).toContain('--cap-drop=ALL');
    expect(containerArgs).toContain('65534:65534');
    expect(containerArgs).toContain('no-new-privileges:true');
    expect(containerArgs).toContain('192m');
    expect(containerArgs).toContain('64');
    expect(containerArgs.join(' ')).not.toMatch(
      /DATABASE_URL|REDIS_PASSWORD|GITEA_ADMIN_TOKEN|MINIO_SECRET_KEY/i,
    );
  });

  it('rejects bare exitCode=0, spoofed AUTOGRADE_SCORE stdout, duplicate verdicts, and mismatched teacher test files', () => {
    const nonce = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

    const bareExitZero = parseTrustedHarnessVerdict({
      stdout: 'AUTOGRADE_SCORE: 100\npassed!\n',
      exitCode: 0,
      timedOut: false,
      expectedNonce: nonce,
      expectedTeacherTestFile: 'test.js',
      maxScore: 100,
    });
    expect(bareExitZero.verified).toBe(false);
    expect(bareExitZero.passed).toBe(false);
    expect(bareExitZero.score).toBe(0);
    expect(bareExitZero.failureReason).toBe('MISSING_TRUSTED_VERDICT');

    const validLine = `${TRUSTED_HARNESS_VERDICT_PREFIX}${JSON.stringify({
      nonce,
      teacherTestFile: 'test.js',
      passed: true,
      score: 85,
      totalAssertions: 5,
      passedAssertions: 4,
    })}`;
    const dupVerdict = parseTrustedHarnessVerdict({
      stdout: `${validLine}\n${validLine}\n`,
      exitCode: 0,
      timedOut: false,
      expectedNonce: nonce,
      expectedTeacherTestFile: 'test.js',
      maxScore: 100,
    });
    expect(dupVerdict.verified).toBe(false);
    expect(dupVerdict.failureReason).toBe('DUPLICATE_VERDICT_TAMPERING');

    const wrongFileVerdict = parseTrustedHarnessVerdict({
      stdout: `${TRUSTED_HARNESS_VERDICT_PREFIX}${JSON.stringify({
        nonce,
        teacherTestFile: 'fake.js',
        passed: true,
        score: 100,
      })}\n`,
      exitCode: 0,
      timedOut: false,
      expectedNonce: nonce,
      expectedTeacherTestFile: 'test.js',
      maxScore: 100,
    });
    expect(wrongFileVerdict.verified).toBe(false);
    expect(wrongFileVerdict.failureReason).toBe('TEACHER_TEST_FILE_MISMATCH');

    const validVerdict = parseTrustedHarnessVerdict({
      stdout: `AUTOGRADE_SCORE: 999\n${validLine}\n`,
      exitCode: 0,
      timedOut: false,
      expectedNonce: nonce,
      expectedTeacherTestFile: 'test.js',
      maxScore: 100,
    });
    expect(validVerdict).toEqual({
      verified: true,
      passed: true,
      score: 85,
      totalAssertions: 5,
      passedAssertions: 4,
      failureReason: undefined,
    });
  });

  it('blocks missing teacherTestFiles, untrusted student entrypoints, symlinks/hardlinks, and post-overlay tampering', async () => {
    await withIsolatedSandboxDir(async (workDir) => {
      await fs.writeFile(path.join(workDir, 'student.js'), 'process.exit(0);\n', 'utf8');

      await expect(
        resolveTrustedTeacherTestEntrypoint(workDir, ['npm', 'test'], []),
      ).rejects.toThrow(/TRUSTED_TEACHER_TESTS_REQUIRED/i);

      const overlay = await applyTeacherTestOverlayWithHashes(workDir, [
        { path: 'test.js', content: 'module.exports = () => {};\n' },
      ]);

      await expect(
        resolveTrustedTeacherTestEntrypoint(
          workDir,
          ['node', 'student.js'],
          overlay.relativePaths,
        ),
      ).rejects.toThrow(/UNTRUSTED_TEST_ENTRYPOINT/i);

      // Tamper detection on SHA-256 verification
      await fs.chmod(path.join(workDir, 'test.js'), 0o644);
      await fs.writeFile(path.join(workDir, 'test.js'), '// tampered\n', 'utf8');
      await expect(
        verifyTrustedTeacherOverlayIntegrity(workDir, overlay.fileSha256ByPath),
      ).rejects.toThrow(/TEACHER_TEST_TAMPERED/i);

      // Hardlink rejection in student workspace
      const hardlinkTarget = path.join(workDir, 'hardlinked.js');
      await fs.link(path.join(workDir, 'student.js'), hardlinkTarget);
      await expect(rejectWorkspaceSymlinksAndHardlinks(workDir)).rejects.toThrow(
        /HARDLINK_FORBIDDEN/i,
      );
      await fs.rm(hardlinkTarget, { force: true });

      // Symlink rejection in workspace & intermediate parent directory (where OS allows symlinks)
      let symlinkCreated = false;
      const symDir = path.join(workDir, 'linked-tests');
      try {
        await fs.symlink(os.tmpdir(), symDir, process.platform === 'win32' ? 'junction' : 'dir');
        symlinkCreated = true;
      } catch {
        // Windows without Developer Mode may disallow symlink creation
      }
      if (symlinkCreated) {
        await expect(rejectWorkspaceSymlinksAndHardlinks(workDir)).rejects.toThrow(
          /SYMLINK_FORBIDDEN/i,
        );
        await expect(
          applyTeacherTestOverlayWithHashes(workDir, [
            { path: 'linked-tests/test.js', content: 'console.log(1);\n' },
          ]),
        ).rejects.toThrow(/SYMLINK_TRAVERSAL_BLOCKED/i);
      }
    }, 'trusted-overlay-hardening');
  });

  it('does not expose globalThis.__SMARTLMS_TEST_CONTEXT__ to student modules and computes score from assertions server-side', async () => {
    const harnessSrc = buildTrustedTeacherHarnessSource('test.js');
    expect(harnessSrc).not.toContain("Object.defineProperty(globalThis, '__SMARTLMS_TEST_CONTEXT__'");

    const nonce = 'b1c2d3e4f5a60718293a4b5c6d7e8f90';
    const assertionOnlyLine = `${TRUSTED_HARNESS_VERDICT_PREFIX}${JSON.stringify({
      nonce,
      teacherTestFile: 'test.js',
      passed: false,
      score: null,
      totalAssertions: 4,
      passedAssertions: 3,
      failedCount: 1,
    })}`;
    const computed = parseTrustedHarnessVerdict({
      stdout: `${assertionOnlyLine}\n`,
      exitCode: 1,
      timedOut: false,
      expectedNonce: nonce,
      expectedTeacherTestFile: 'test.js',
      maxScore: 100,
    });
    expect(computed.verified).toBe(true);
    expect(computed.passed).toBe(false);
    expect(computed.score).toBe(75);
  });

  it('executes workspace via external-runner HTTP adapter without passing secrets or arbitrary Docker flags', async () => {
    const http = await import('http');
    let receivedBody: Record<string, unknown> | null = null;
    const server = http.createServer((req, res) => {
      let data = '';
      req.on('data', (chunk) => {
        data += chunk;
      });
      req.on('end', () => {
        receivedBody = JSON.parse(data) as Record<string, unknown>;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            exitCode: 0,
            signal: null,
            timedOut: false,
            durationMs: 42,
            stdout: 'RUNNER_OK\n',
            stderr: '',
            stdoutTruncated: false,
            stderrTruncated: false,
          }),
        );
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    try {
      await withIsolatedSandboxDir(async (workDir) => {
        await fs.writeFile(path.join(workDir, 'index.js'), 'module.exports = 42;\n', 'utf8');
        await fs.writeFile(path.join(workDir, 'test.js'), 'console.log("ok");\n', 'utf8');

        const result = await executeViaExternalRunner({
          workDir,
          entrypoint: 'test.js',
          readOnlyPaths: ['test.js'],
          timeoutMs: 120_000, // should be clamped to 30_000
          runnerUrl: `http://127.0.0.1:${addr.port}`,
          harnessNonce: '0123456789abcdef0123456789abcdef',
        });

        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe('RUNNER_OK\n');
        expect(result.durationMs).toBe(42);
        expect(receivedBody).not.toBeNull();
        expect(receivedBody!.entrypoint).toBe('test.js');
        expect(receivedBody!.timeoutMs).toBe(30_000);
        expect(receivedBody!.harnessNonce).toBe('0123456789abcdef0123456789abcdef');
        expect(JSON.stringify(receivedBody)).not.toMatch(/DATABASE_URL|REDIS_PASSWORD|GITEA_ADMIN_TOKEN/);
      }, 'ext-runner-adapter');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
