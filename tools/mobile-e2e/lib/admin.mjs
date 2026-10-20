#!/usr/bin/env node
/**
 * Loopback bridge admin API helpers (protocol §14.2):
 *   GET  /admin/info        host descriptor + hostPubKey + tlsFp + wsUrl + caps
 *   GET|POST /admin/pair/new  one-time pairing code + dshmobile:// pairing URI
 *   GET  /admin/bindings    JSON list, or the device-management HTML page
 *   POST /admin/revoke      {bindingId|deviceId, closeConnections?, confirm?}
 *   GET  /admin/debug       owner/pending/subscription diagnostics
 *   GET  /admin/health
 *
 * Every helper accepts either the admin port number (127.0.0.1) or a full
 * `http://127.0.0.1:<port>/admin` base string so two hosts can be addressed
 * unambiguously (R7).
 *
 * Auth (docs/security.md §17.2): every route requires the bridge admin token.
 * The harness calls `registerAdminToken(dataDir)` right after writing the bridge
 * patch, and this module reads `<dataDir>/admin.token` lazily with retry, because
 * `waitAdminReady()` polls before the bridge has necessarily written the file.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { evidence, sleep, redactDeep } from './evidence.mjs';

const ADMIN_TOKEN_WAIT_MS = 30000;

/** normalized admin base -> bridge dataDir holding admin.token */
const TOKEN_SOURCES = new Map();
/** normalized admin base -> resolved token */
const TOKEN_CACHE = new Map();

export function adminBase(adminPort) {
  return 'http://127.0.0.1:' + adminPort + '/admin';
}

function normalizeBase(base) {
  if (typeof base === 'number') return adminBase(base);
  if (typeof base === 'string' && base.length > 0) return base.replace(/\/+$/, '');
  throw new Error('invalid admin base: ' + String(base));
}

/** Point one admin base at the bridge dataDir that owns its admin.token. */
export function registerAdminToken(base, dataDir) {
  if (typeof dataDir !== 'string' || dataDir.length === 0) throw new Error('registerAdminToken: dataDir required');
  TOKEN_SOURCES.set(normalizeBase(base), dataDir);
}

/** Test/relaunch helper: forget a cached token so the next call re-reads it. */
export function forgetAdminToken(base) {
  TOKEN_CACHE.delete(normalizeBase(base));
}

export async function readAdminToken(base) {
  const normalized = normalizeBase(base);
  const cached = TOKEN_CACHE.get(normalized);
  if (cached !== undefined) return cached;
  const dataDir = TOKEN_SOURCES.get(normalized);
  if (dataDir === undefined) {
    throw new Error('no admin token source registered for ' + normalized + ' (call registerAdminToken(base, dataDir) first)');
  }
  const tokenPath = path.join(dataDir, 'admin.token');
  const deadline = Date.now() + ADMIN_TOKEN_WAIT_MS;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const token = readFileSync(tokenPath, 'utf8').trim();
      if (token.length > 0) {
        TOKEN_CACHE.set(normalized, token);
        return token;
      }
      lastError = new Error('admin token file is empty: ' + tokenPath);
    } catch (error) {
      lastError = error;
    }
    await sleep(150);
  }
  throw new Error('admin token not available at ' + tokenPath + ' after ' + ADMIN_TOKEN_WAIT_MS + 'ms: ' + (lastError && lastError.message));
}

export async function adminRequest(base, pathname, options = {}) {
  const normalized = normalizeBase(base);
  const token = await readAdminToken(normalized);
  const headers = Object.assign({}, options.headers || {}, { authorization: 'Bearer ' + token });
  const response = await fetch(normalized + pathname, Object.assign({}, options, { headers }));
  const text = await response.text();
  let json;
  try { json = JSON.parse(text); } catch { json = undefined; }
  if (!response.ok) {
    throw new Error('admin ' + pathname + ' HTTP ' + response.status + ': ' + text.slice(0, 800));
  }
  return json;
}

export async function adminGet(base, pathname) {
  return adminRequest(base, pathname, { method: 'GET' });
}

export async function adminPost(base, pathname, body) {
  return adminRequest(base, pathname, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
}

/** Poll /admin/health until the bridge admin becomes reachable. */
export async function waitAdminReady(base, timeoutMs = 90000, label = 'bridge admin') {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      return await adminGet(base, '/health');
    } catch (error) {
      lastError = error;
      await sleep(300);
    }
  }
  throw new Error(label + ' did not become ready within ' + timeoutMs + 'ms: ' + (lastError && lastError.message));
}

export async function adminInfo(base) {
  return adminGet(base, '/info');
}

export async function adminPairNew(base) {
  return adminRequest(base, '/pair/new', { method: 'GET' });
}

export async function adminBindings(base) {
  return adminGet(base, '/bindings');
}

export async function adminDebug(base) {
  return adminGet(base, '/debug');
}

export async function adminHealth(base) {
  return adminGet(base, '/health');
}

export async function adminRevoke(base, body) {
  return adminPost(base, '/revoke', body);
}

/** Evidence-friendly projection of /admin/pair/new (pair code + URI redacted). */
export function describePairingIssue(issued) {
  const qr = issued && issued.qr ? Object.assign({}, issued.qr) : undefined;
  if (qr !== undefined) delete qr.c;
  return {
    expiresAt: issued && issued.expiresAt,
    pairingUri: '[redacted one-time pairing URI]',
    qr,
  };
}

/** Evidence-friendly projection of a binding list. */
export function describeBindings(list) {
  return redactDeep(list);
}

/** Record admin info as evidence (public material only; no tokens involved). */
export async function evidenceAdminInfo(base, label) {
  const info = await adminInfo(base);
  evidence(label + ': bridge admin info', {
    host: info.host,
    hostPubKey: info.hostPubKey,
    tlsFp: info.tlsFp,
    wsUrl: info.wsUrl,
    adminUrl: info.adminUrl,
    caps: info.caps,
    pending: info.pending,
  });
  return info;
}
