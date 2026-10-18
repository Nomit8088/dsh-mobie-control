#!/usr/bin/env node
/**
 * Adapter between the e2e harness and the REAL App protocol client
 * (apps/mobile/src/protocol/** + apps/mobile/src/transport/node.ts).
 *
 * Design rule: stage-2 scenarios must exercise the App client code path, not a
 * copy of the P1 probe client. This module therefore imports the App modules
 * directly (Node 24 type stripping) and only supplies e2e wiring: admin pairing
 * URI -> pairOverTransport -> HostBinding, and an in-memory KeyValueStore.
 *
 * Availability is probed at runtime:
 *   status "missing" -> protocol-dev has not delivered the files yet: app
 *                       scenarios are SKIPped (never fake-passed);
 *   status "error"   -> files exist but cannot be imported / lack exports:
 *                       app scenarios FAIL so a broken client is visible;
 *   status "ready"   -> scenarios run against the real client.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { adminPairNew } from './admin.mjs';
import { evidence, progress } from './evidence.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..', '..', '..');
const PROTOCOL_DIR = path.join(ROOT, 'apps', 'mobile', 'src', 'protocol');
const NODE_TRANSPORT_PATH = path.join(ROOT, 'apps', 'mobile', 'src', 'transport', 'node.ts');
const REQUIRED_PROTOCOL_FILES = ['index.ts', 'app-client.ts', 'connection.ts', 'pairing.ts'];

function fileUrl(filePath) {
  return new URL('file:///' + filePath.replace(/\\/g, '/')).href;
}

export async function loadAppRuntime() {
  const files = {};
  for (const file of REQUIRED_PROTOCOL_FILES) files[file] = existsSync(path.join(PROTOCOL_DIR, file));
  files['transport/node.ts'] = existsSync(NODE_TRANSPORT_PATH);
  const missing = Object.keys(files).filter((file) => files[file] === false);
  const base = { files, protocolDir: PROTOCOL_DIR, nodeTransportPath: NODE_TRANSPORT_PATH };
  if (missing.length > 0) {
    return Object.assign(base, {
      status: 'missing',
      available: false,
      reason: 'App protocol client not delivered yet (missing: ' + missing.join(', ') + ')',
    });
  }
  try {
    const [protocol, appClientModule, connectionModule, pairingModule, nodeModule] = await Promise.all([
      import(fileUrl(path.join(PROTOCOL_DIR, 'index.ts'))),
      import(fileUrl(path.join(PROTOCOL_DIR, 'app-client.ts'))),
      import(fileUrl(path.join(PROTOCOL_DIR, 'connection.ts'))),
      import(fileUrl(path.join(PROTOCOL_DIR, 'pairing.ts'))),
      import(fileUrl(NODE_TRANSPORT_PATH)),
    ]);
    const pairFn = pairingModule.pairOverTransport ?? pairingModule.pairWithQr;
    const createNodeCrypto = nodeModule.createNodeCrypto ?? nodeModule.createNodeDeviceCrypto;
    const missingFns = [];
    if (typeof appClientModule.createAppClient !== 'function') missingFns.push('app-client.ts:createAppClient');
    if (typeof connectionModule.createConnection !== 'function') missingFns.push('connection.ts:createConnection');
    if (typeof createNodeCrypto !== 'function') missingFns.push('node.ts:createNodeCrypto|createNodeDeviceCrypto');
    if (typeof nodeModule.createNodeTransport !== 'function') missingFns.push('node.ts:createNodeTransport');
    if (typeof pairFn !== 'function') missingFns.push('pairing.ts:pairOverTransport|pairWithQr');
    if (missingFns.length > 0) {
      return Object.assign(base, { status: 'error', available: false, reason: 'App protocol client exports missing: ' + missingFns.join(', ') });
    }
    const transport = nodeModule.createNodeTransport();
    const api = {
      protocol,
      appClient: appClientModule,
      connection: connectionModule,
      pairing: pairingModule,
      node: nodeModule,
      createAppClient: appClientModule.createAppClient,
      AppClientImpl: appClientModule.AppClientImpl,
      createConnection: connectionModule.createConnection,
      ProtocolConnection: connectionModule.ProtocolConnection,
      createNodeTransport: nodeModule.createNodeTransport,
      createNodeCrypto,
      pair: pairFn,
    };
    return Object.assign(base, { status: 'ready', available: true, reason: 'ready', api, transport });
  } catch (error) {
    return Object.assign(base, {
      status: 'error',
      available: false,
      reason: 'App protocol client import failed: ' + String(error && error.stack ? error.stack : error).slice(0, 3000),
    });
  }
}

/** A fake phone: one Node DeviceCrypto identity + (after pairing) one HostBinding. */
export function createPhone(runtime, label) {
  if (!runtime || runtime.available !== true) throw new Error('App runtime unavailable: ' + (runtime && runtime.reason));
  const device = runtime.api.createNodeCrypto();
  return { label: label || 'phone', device, binding: null, connections: [] };
}

/**
 * Real pairing code path: bridge /admin/pair/new -> Pairing URI -> pinned TLS
 * claim through the App pairing module -> HostBinding (certificate verified).
 */
export async function pairPhone(runtime, phone, adminBase, options = {}) {
  const issued = await adminPairNew(adminBase);
  if (!issued || typeof issued.pairingUri !== 'string') throw new Error('admin /pair/new did not return a pairingUri');
  const outcome = await runtime.api.pair({
    pairingUri: issued.pairingUri,
    transport: runtime.transport,
    crypto: phone.device,
    platform: options.platform || 'node-e2e',
    appVersion: options.appVersion || '0.1.0',
  });
  const binding = outcome && outcome.host ? outcome.host : outcome;
  if (!binding || typeof binding.hostId !== 'string') throw new Error('App pairing returned no HostBinding');
  phone.binding = binding;
  evidence(phone.label + ' paired via App client', {
    hostId: binding.hostId,
    hostName: binding.hostName,
    bindingId: binding.bindingId,
    authEpoch: binding.authEpoch,
    tlsFp: binding.tlsFp,
    certificateVerified: outcome && typeof outcome.hostFingerprint === 'string',
    duplicate: outcome && outcome.duplicate,
  });
  return { issued, outcome, binding };
}

/** Open a ProtocolConnection (real App client lower layer, raw frames exposed). */
export function openProtocolConnection(runtime, phone, hooks = {}) {
  if (!runtime || runtime.available !== true) throw new Error('App runtime unavailable');
  const callbacks = Object.assign({}, hooks.callbacks || {});
  if (hooks.onFrame !== undefined) callbacks.onFrame = hooks.onFrame;
  const options = {
    transport: runtime.transport,
    crypto: phone.device,
    binding: phone.binding,
    platform: 'node-e2e',
    appVersion: '0.1.0',
    appName: 'mobile-e2e',
    logger: hooks.logger === null ? undefined : hooks.logger || ((line) => progress('[' + phone.label + '] ' + line)),
    callbacks,
  };
  const connection = runtime.api.createConnection(options);
  phone.connections.push(connection);
  return connection;
}

/**
 * In-memory KeyValueStore (contracts/storage.ts) for createAppClient in Node.
 * One store per fake phone keeps host partitions logically separate.
 */
export function createMemoryStore() {
  const data = new Map();
  return {
    async get(key) { return data.has(key) ? data.get(key) : null; },
    async set(key, value) { data.set(key, String(value)); },
    async delete(key) { data.delete(key); },
    async keys(prefix) {
      const all = [...data.keys()];
      return prefix === undefined ? all : all.filter((key) => key.startsWith(prefix));
    },
  };
}

function appClientOptions(runtime, phone, events, extra) {
  return {
    transport: runtime.transport,
    crypto: phone.device,
    store: extra.store || createMemoryStore(),
    events,
    appVersion: '0.1.0',
    platform: 'node-e2e',
    logger: extra.logger || ((line) => progress('[' + phone.label + '] ' + line)),
    backoff: extra.backoff || { minMs: 20, maxMs: 80 },
  };
}

/** High-level AppClient facade for a paired fake phone (contracts/client.ts). */
export function createAppClientFor(runtime, phone, events, extra = {}) {
  if (!runtime || runtime.available !== true) throw new Error('App runtime unavailable');
  return runtime.api.createAppClient(appClientOptions(runtime, phone, events, extra));
}

/**
 * AppClientImpl: same real client as createAppClient, but the additive helpers
 * (`hostInfo()`, `createSession()`, `rpc()`, `sessions`) are reachable for
 * e2e assertions that the UI-facing AppClient interface does not expose.
 */
export function createAppClientImplFor(runtime, phone, events, extra = {}) {
  if (!runtime || runtime.available !== true) throw new Error('App runtime unavailable');
  if (typeof runtime.api.AppClientImpl !== 'function') throw new Error('AppClientImpl is not exported by the App client');
  return new runtime.api.AppClientImpl(appClientOptions(runtime, phone, events, extra));
}

/** Close every connection opened for this fake phone (idempotent, never throws). */
export function closePhone(phone) {
  for (const connection of phone.connections.splice(0)) {
    try { connection.close(); } catch { /* ignore */ }
  }
}
