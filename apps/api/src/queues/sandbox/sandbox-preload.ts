import * as dgram from 'dgram';
import * as dns from 'dns';
import * as dnsPromises from 'dns/promises';
import * as http from 'http';
import * as http2 from 'http2';
import * as https from 'https';
import { syncBuiltinESMExports } from 'module';
import * as net from 'net';
import * as tls from 'tls';

/**
 * Smart LMS Multi-Layer Auto-Grader Preload Shield (`--require`).
 *
 * Executes inside the isolated student Node.js 22 `--permission` process BEFORE
 * any student or test code runs:
 *  1. Disables all outbound/inbound TCP, TLS, HTTP/1.1, HTTP/2, HTTPS, UDP, DNS,
 *     WHATWG `fetch`, and `WebSocket` APIs (`EACCES`) to block AWS IMDS
 *     (`169.254.169.254`), internal Docker services (`postgres`, `redis`, `minio`,
 *     `gitea`, `:4001/worker/health`), and external network exfiltration.
 *  2. Guards `process.kill` to forbid signaling PID <= 1 (init / process groups)
 *     or `process.ppid` (the parent BullMQ worker process) (`EPERM`).
 */
function createNetworkBlockedError(apiName: string): NodeJS.ErrnoException {
  const err = new Error(
    `EACCES: Network access is disabled inside Smart LMS Auto-Grader sandbox (${apiName})`,
  ) as NodeJS.ErrnoException;
  err.code = 'EACCES';
  return err;
}

function createSignalBlockedError(targetPid: number): NodeJS.ErrnoException {
  const err = new Error(
    `EPERM: Signaling protected process/group (${targetPid}) is forbidden inside Smart LMS Auto-Grader sandbox`,
  ) as NodeJS.ErrnoException;
  err.code = 'EPERM';
  return err;
}

function blockSyncNetworkCall(apiName: string): () => never {
  return (): never => {
    throw createNetworkBlockedError(apiName);
  };
}

function blockAsyncNetworkCall(apiName: string): () => Promise<never> {
  return (): Promise<never> => Promise.reject(createNetworkBlockedError(apiName));
}

function patchMethod(target: object, key: string, replacement: unknown): void {
  try {
    Object.defineProperty(target, key, {
      value: replacement,
      writable: false,
      configurable: false,
      enumerable: true,
    });
  } catch {
    try {
      (target as Record<string, unknown>)[key] = replacement;
    } catch {
      // Ignore non-configurable built-in property
    }
  }
}

(function installSmartLmsSandboxShield(): void {
  // 1. Block global WHATWG fetch & WebSocket
  patchMethod(globalThis, 'fetch', blockAsyncNetworkCall('fetch'));
  patchMethod(
    globalThis,
    'WebSocket',
    function BlockedWebSocket(): never {
      throw createNetworkBlockedError('WebSocket');
    },
  );

  // 2. Block TCP / IPC sockets & listeners (`node:net`)
  patchMethod(net, 'connect', blockSyncNetworkCall('net.connect'));
  patchMethod(net, 'createConnection', blockSyncNetworkCall('net.createConnection'));
  patchMethod(net, 'createServer', blockSyncNetworkCall('net.createServer'));
  if (net.Socket?.prototype) {
    patchMethod(net.Socket.prototype, 'connect', blockSyncNetworkCall('net.Socket.connect'));
  }
  if (net.Server?.prototype) {
    patchMethod(net.Server.prototype, 'listen', blockSyncNetworkCall('net.Server.listen'));
  }

  // 3. Block TLS (`node:tls`)
  patchMethod(tls, 'connect', blockSyncNetworkCall('tls.connect'));
  patchMethod(tls, 'createServer', blockSyncNetworkCall('tls.createServer'));

  // 4. Block HTTP / HTTPS / HTTP2 (`node:http`, `node:https`, `node:http2`)
  patchMethod(http, 'request', blockSyncNetworkCall('http.request'));
  patchMethod(http, 'get', blockSyncNetworkCall('http.get'));
  patchMethod(http, 'createServer', blockSyncNetworkCall('http.createServer'));
  if (http.Agent?.prototype) {
    patchMethod(
      http.Agent.prototype,
      'createConnection',
      blockSyncNetworkCall('http.Agent.createConnection'),
    );
  }

  patchMethod(https, 'request', blockSyncNetworkCall('https.request'));
  patchMethod(https, 'get', blockSyncNetworkCall('https.get'));
  patchMethod(https, 'createServer', blockSyncNetworkCall('https.createServer'));
  if (https.Agent?.prototype) {
    patchMethod(
      https.Agent.prototype,
      'createConnection',
      blockSyncNetworkCall('https.Agent.createConnection'),
    );
  }

  patchMethod(http2, 'connect', blockSyncNetworkCall('http2.connect'));
  patchMethod(http2, 'createServer', blockSyncNetworkCall('http2.createServer'));
  patchMethod(http2, 'createSecureServer', blockSyncNetworkCall('http2.createSecureServer'));

  // 5. Block UDP datagrams (`node:dgram`)
  patchMethod(dgram, 'createSocket', blockSyncNetworkCall('dgram.createSocket'));
  if (dgram.Socket?.prototype) {
    patchMethod(dgram.Socket.prototype, 'send', blockSyncNetworkCall('dgram.Socket.send'));
    patchMethod(dgram.Socket.prototype, 'bind', blockSyncNetworkCall('dgram.Socket.bind'));
    patchMethod(dgram.Socket.prototype, 'connect', blockSyncNetworkCall('dgram.Socket.connect'));
  }

  // 6. Block DNS resolution (`node:dns` & `node:dns/promises`)
  const dnsMethods = [
    'lookup',
    'lookupService',
    'resolve',
    'resolve4',
    'resolve6',
    'resolveAny',
    'resolveCaa',
    'resolveCname',
    'resolveMx',
    'resolveNaptr',
    'resolveNs',
    'resolvePtr',
    'resolveSoa',
    'resolveSrv',
    'resolveTxt',
    'reverse',
  ] as const;

  for (const fnName of dnsMethods) {
    patchMethod(dns, fnName, blockSyncNetworkCall(`dns.${fnName}`));
    patchMethod(dnsPromises, fnName, blockAsyncNetworkCall(`dns.promises.${fnName}`));
    if (dns.promises) {
      patchMethod(dns.promises, fnName, blockAsyncNetworkCall(`dns.promises.${fnName}`));
    }
    if (dns.Resolver?.prototype && fnName in dns.Resolver.prototype) {
      patchMethod(
        dns.Resolver.prototype,
        fnName,
        blockSyncNetworkCall(`dns.Resolver.${fnName}`),
      );
    }
    if (dnsPromises.Resolver?.prototype && fnName in dnsPromises.Resolver.prototype) {
      patchMethod(
        dnsPromises.Resolver.prototype,
        fnName,
        blockAsyncNetworkCall(`dns.promises.Resolver.${fnName}`),
      );
    }
  }

  try {
    syncBuiltinESMExports();
  } catch {
    // Ignore if ESM sync unavailable
  }

  // 7. Guard process.kill against init/process-group (pid <= 1) and parent worker (ppid)
  const originalKill = process.kill.bind(process);
  const guardedKill = ((pid: number, signal?: string | number): true => {
    const numericPid = Number(pid);
    if (
      !Number.isInteger(numericPid) ||
      numericPid <= 1 ||
      numericPid === process.ppid ||
      Math.abs(numericPid) === process.ppid
    ) {
      throw createSignalBlockedError(numericPid);
    }
    return originalKill(numericPid, signal);
  }) as typeof process.kill;

  patchMethod(process, 'kill', guardedKill);
})();
