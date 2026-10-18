#!/usr/bin/env node
/**
 * Loopback bridge admin API helpers (protocol §14.2):
 *   GET  /admin/info        host descriptor + hostPubKey + tlsFp + wsUrl + caps
 *   GET|POST /admin/pair/new  one-time pairing code + dshmobile:// pairing URI
 *   GET  /admin/bindings
 *   POST /admin/revoke      {bindingId|deviceId, closeConnections?}
 *   GET  /admin/debug       owner/pending/subscription diagnostics
 *   GET  /admin/health
 *
 * Every helper accepts either the admin port number (127.0.0.1) or a full
 * `http://127.0.0.1:<port>/admin` base string so two hosts can be addressed
 * unambiguously (R7).
 */
import { evidence, sleep, redactDeep } from './evidence.mjs';

export function adminBase(adminPort) {
  return 'http://127.0.0.1:' + adminPort + '/admin';
}

function normalizeBase(base) {
  if (typeof base === 'number') return adminBase(base);
  if (typeof base === 'string' && base.length > 0) return base.replace(/\/+$/, '');
  throw new Error('invalid admin base: ' + String(base));
}

export async function adminRequest(base, pathname, options = {}) {
  const normalized = normalizeBase(base);
  const response = await fetch(normalized + pathname, options);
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
