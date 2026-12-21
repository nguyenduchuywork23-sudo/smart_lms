'use strict';

const dgram = require('node:dgram');
const dns = require('node:dns');
const dnsPromises = require('node:dns/promises');
const http = require('node:http');
const http2 = require('node:http2');
const https = require('node:https');
const { syncBuiltinESMExports } = require('node:module');
const net = require('node:net');
const tls = require('node:tls');

function createNetworkBlockedError(apiName) {
  const err = new Error(
    `EACCES: Network access is disabled inside Smart LMS Auto-Grader sandbox (${apiName})`,
  );
  err.code = 'EACCES';
  return err;
}

function createSignalBlockedError(targetPid) {
  const err = new Error(
    `EPERM: Signaling protected process/group (${targetPid}) is forbidden inside Smart LMS Auto-Grader sandbox`,
  );
  err.code = 'EPERM';
  return err;
}

function blockSyncNetworkCall(apiName) {
  return function blockedNetworkCall() {
    throw createNetworkBlockedError(apiName);
  };
}

function blockAsyncNetworkCall(apiName) {
  return function blockedAsyncNetworkCall() {
    return Promise.reject(createNetworkBlockedError(apiName));
  };
}

function patchMethod(target, key, replacement) {
  try {
    Object.defineProperty(target, key, {
      value: replacement,
      writable: false,
      configurable: false,
      enumerable: true,
    });
  } catch {
    try {
      target[key] = replacement;
    } catch {
      // Ignore non-configurable property
    }
  }
}

(function installSmartLmsSandboxShield() {
  patchMethod(globalThis, 'fetch', blockAsyncNetworkCall('fetch'));
  patchMethod(globalThis, 'WebSocket', function BlockedWebSocket() {
    throw createNetworkBlockedError('WebSocket');
  });

  patchMethod(net, 'connect', blockSyncNetworkCall('net.connect'));
  patchMethod(net, 'createConnection', blockSyncNetworkCall('net.createConnection'));
  patchMethod(net, 'createServer', blockSyncNetworkCall('net.createServer'));
  if (net.Socket && net.Socket.prototype) {
    patchMethod(net.Socket.prototype, 'connect', blockSyncNetworkCall('net.Socket.connect'));
  }
  if (net.Server && net.Server.prototype) {
    patchMethod(net.Server.prototype, 'listen', blockSyncNetworkCall('net.Server.listen'));
  }

  patchMethod(tls, 'connect', blockSyncNetworkCall('tls.connect'));
  patchMethod(tls, 'createServer', blockSyncNetworkCall('tls.createServer'));

  patchMethod(http, 'request', blockSyncNetworkCall('http.request'));
  patchMethod(http, 'get', blockSyncNetworkCall('http.get'));
  patchMethod(http, 'createServer', blockSyncNetworkCall('http.createServer'));
  if (http.Agent && http.Agent.prototype) {
    patchMethod(
      http.Agent.prototype,
      'createConnection',
      blockSyncNetworkCall('http.Agent.createConnection'),
    );
  }

  patchMethod(https, 'request', blockSyncNetworkCall('https.request'));
  patchMethod(https, 'get', blockSyncNetworkCall('https.get'));
  patchMethod(https, 'createServer', blockSyncNetworkCall('https.createServer'));
  if (https.Agent && https.Agent.prototype) {
    patchMethod(
      https.Agent.prototype,
      'createConnection',
      blockSyncNetworkCall('https.Agent.createConnection'),
    );
  }

  patchMethod(http2, 'connect', blockSyncNetworkCall('http2.connect'));
  patchMethod(http2, 'createServer', blockSyncNetworkCall('http2.createServer'));
  patchMethod(http2, 'createSecureServer', blockSyncNetworkCall('http2.createSecureServer'));

  patchMethod(dgram, 'createSocket', blockSyncNetworkCall('dgram.createSocket'));
  if (dgram.Socket && dgram.Socket.prototype) {
    patchMethod(dgram.Socket.prototype, 'send', blockSyncNetworkCall('dgram.Socket.send'));
    patchMethod(dgram.Socket.prototype, 'bind', blockSyncNetworkCall('dgram.Socket.bind'));
    patchMethod(dgram.Socket.prototype, 'connect', blockSyncNetworkCall('dgram.Socket.connect'));
  }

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
  ];

  for (const fnName of dnsMethods) {
    patchMethod(dns, fnName, blockSyncNetworkCall(`dns.${fnName}`));
    patchMethod(dnsPromises, fnName, blockAsyncNetworkCall(`dns.promises.${fnName}`));
    if (dns.promises) {
      patchMethod(dns.promises, fnName, blockAsyncNetworkCall(`dns.promises.${fnName}`));
    }
    if (dns.Resolver && dns.Resolver.prototype && fnName in dns.Resolver.prototype) {
      patchMethod(
        dns.Resolver.prototype,
        fnName,
        blockSyncNetworkCall(`dns.Resolver.${fnName}`),
      );
    }
    if (
      dnsPromises.Resolver &&
      dnsPromises.Resolver.prototype &&
      fnName in dnsPromises.Resolver.prototype
    ) {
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
    // Ignore if unavailable
  }

  const originalKill = process.kill.bind(process);
  patchMethod(process, 'kill', function guardedProcessKill(pid, signal) {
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
  });
})();
