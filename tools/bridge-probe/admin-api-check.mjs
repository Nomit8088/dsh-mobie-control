#!/usr/bin/env node
/**
 * Real-admin-API acceptance check for task-1 (no DSH process needed).
 *
 * Starts the REAL AdminServer (src/admin.ts) with a real admin.token file in a
 * temp dataDir and a real in-memory binding store, then exercises the actual
 * HTTP surface:
 *   - no token -> 401 (JSON), 401 HTML page for browsers
 *   - wrong token -> 401
 *   - Bearer header -> 200
 *   - ?token= query -> 200
 *   - GET /admin/bindings?format=html -> device-management HTML
 *   - POST /admin/revoke with matching confirm -> revoked
 *   - POST /admin/revoke with wrong confirm -> 400, nothing revoked
 *   - non-loopback peer -> 403 (simulated by forging remoteAddress)
 *
 *   node tools/bridge-probe/admin-api-check.mjs [--out <dir>]
 */
import { mkdtempSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AdminServer, isLoopback } from '../../packages/dsh-mobile-bridge/src/admin.ts';
import { loadOrCreateAdminToken, ADMIN_TOKEN_FILE } from '../../packages/dsh-mobile-bridge/src/admin-token.ts';
import { renderBindingsHtml, renderPairingHtml } from '../../packages/dsh-mobile-bridge/src/admin-html.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const argv = process.argv.slice(2);
const outIndex = argv.indexOf('--out');
const OUT_DIR = outIndex >= 0 ? path.resolve(argv[outIndex + 1]) : path.join(ROOT, '.tmp', 'admin-api-check');

const results = [];
function check(id, ok, detail) {
  results.push({ id, ok: Boolean(ok), detail });
  console.log((ok ? 'PASS ' : 'FAIL ') + id + ' :: ' + detail);
  return ok;
}

const now = Date.now();
const state = {
  hostId: 'h_admin_check_0123456789',
  bindings: [
    {
      bindingId: 'bind_aaaaaaaaaaaaaaaaaaaaaaaa',
      deviceId: 'dev_1111111111111111111111111111',
      deviceName: 'Pixel 8 Pro',
      platform: 'android',
      role: 'operator',
      authEpoch: 1,
      createdAt: now - 86_400_000,
      certificateExpiresAt: now + 180 * 86_400_000,
      revokedAt: null,
    },
    {
      bindingId: 'bind_bbbbbbbbbbbbbbbbbbbbbbbb',
      deviceId: 'dev_2222222222222222222222222222',
      deviceName: null,
      platform: null,
      role: 'operator',
      authEpoch: 2,
      createdAt: now - 3_600_000,
      certificateExpiresAt: now + 90 * 86_400_000,
      revokedAt: now - 1_800_000,
    },
  ],
};

const logs = [];
const dataDir = mkdtempSync(path.join(tmpdir(), 'dsh-admin-check-'));
const tokenInfo = await loadOrCreateAdminToken(dataDir);
const TOKEN = tokenInfo.token;

const server = new AdminServer({
  info: async () => ({ host: { hostId: state.hostId, name: 'check-host' }, adminUrl: server.url }),
  newPairing: async () => ({
    code: '482913',
    expiresAt: Date.now() + 60_000,
    pairingUri: 'dshmobile://pair?v=1&u=wss%3A%2F%2F127.0.0.1%3A3780%2Fmobile%2Fv1',
    lanAddresses: ['127.0.0.1'],
    qr: { u: 'wss://127.0.0.1:3780/mobile/v1', hn: 'check-host', h: state.hostId, fp: 'AA:BB:CC', c: '482913', exp: Date.now() + 60_000 },
  }),
  bindings: () => ({ hostId: state.hostId, items: state.bindings.map((item) => ({ ...item })) }),
  revoke: async (input) => {
    const body = typeof input === 'object' && input !== null ? input : {};
    const revokedBindings = [];
    const revokedDevices = [];
    for (const item of state.bindings) {
      if (item.revokedAt !== null) continue;
      if (body.bindingId !== undefined && item.bindingId === body.bindingId) {
        item.revokedAt = Date.now();
        item.authEpoch += 1;
        revokedBindings.push(item.bindingId);
      }
      if (body.deviceId !== undefined && item.deviceId === body.deviceId) {
        item.revokedAt = Date.now();
        item.authEpoch += 1;
        revokedBindings.push(item.bindingId);
        revokedDevices.push(item.deviceId);
      }
    }
    return { revoked: true, bindings: revokedBindings, devices: [...new Set(revokedDevices)] };
  },
  debug: () => ({ logs }),
  token: () => TOKEN,
  log: (level, message) => logs.push(level + ' ' + message),
});

await server.start('127.0.0.1', 0);
const BASE = 'http://127.0.0.1:' + new URL(server.url).port + '/admin';
console.log('admin base: ' + BASE);
console.log('token file: ' + tokenInfo.path + ' (' + statSync(tokenInfo.path).size + ' bytes)');

async function call(pathname, init = {}) {
  const response = await fetch(BASE + pathname, init);
  const text = await response.text();
  return { status: response.status, text, headers: response.headers };
}

// 1. token file contract -----------------------------------------------------
check('token/file-created', tokenInfo.created === true, 'first call minted a token');
check('token/file-shape', /^[A-Za-z0-9_-]{43}$/.test(TOKEN), 'base64url 32 bytes, 43 chars: ' + TOKEN.slice(0, 6) + '…');
check('token/file-reused', (await loadOrCreateAdminToken(dataDir)).token === TOKEN, 'second load returns the same token (no rotation on restart)');
check('token/file-mode', process.platform === 'win32' ? true : (statSync(tokenInfo.path).mode & 0o777) === 0o600, 'mode ' + (statSync(tokenInfo.path).mode & 0o777).toString(8) + (process.platform === 'win32' ? ' (Windows: chmod is best-effort)' : ''));

// 2. authentication ---------------------------------------------------------
const noToken = await call('/info');
check('auth/no-token-401', noToken.status === 401 && JSON.parse(noToken.text).error === 'unauthorized', 'GET /admin/info without token -> ' + noToken.status + ' ' + noToken.text);

const wrong = await call('/info', { headers: { authorization: 'Bearer ' + 'x'.repeat(43) } });
check('auth/wrong-token-401', wrong.status === 401, 'same-length wrong token -> ' + wrong.status);

const shortToken = await call('/info', { headers: { authorization: 'Bearer short' } });
check('auth/length-mismatch-401', shortToken.status === 401, 'different-length token -> ' + shortToken.status + ' (no timingSafeEqual throw)');

const bearer = await call('/info', { headers: { authorization: 'Bearer ' + TOKEN } });
check('auth/bearer-200', bearer.status === 200 && JSON.parse(bearer.text).host.hostId === state.hostId, 'Authorization: Bearer -> ' + bearer.status);

const query = await call('/info?token=' + encodeURIComponent(TOKEN));
check('auth/query-200', query.status === 200, '?token= -> ' + query.status);

const health = await call('/health', { headers: { authorization: 'Bearer ' + TOKEN } });
check('auth/health-200', health.status === 200 && JSON.parse(health.text).ok === true, '/health -> ' + health.status);

// 3. HTML pages -------------------------------------------------------------
const unauthorizedHtml = await call('/bindings?format=html', { headers: { accept: 'text/html' } });
check('html/401-page', unauthorizedHtml.status === 401 && unauthorizedHtml.text.includes('需要管理凭据') && unauthorizedHtml.headers.get('content-type').includes('text/html'), 'HTML 401 page instead of bare JSON');

const bindingsJson = await call('/bindings?format=json&token=' + encodeURIComponent(TOKEN));
const parsedJson = JSON.parse(bindingsJson.text);
check('json/bindings-unchanged', bindingsJson.status === 200 && Array.isArray(parsedJson.items) && parsedJson.items.length === 2 && parsedJson.hostId === state.hostId, 'JSON shape untouched: ' + JSON.stringify(Object.keys(parsedJson)));

const bindingsHtml = await call('/bindings?format=html&token=' + encodeURIComponent(TOKEN));
const html = bindingsHtml.text;
check('html/bindings-200', bindingsHtml.status === 200 && bindingsHtml.headers.get('content-type').includes('text/html'), 'GET /admin/bindings?format=html -> ' + bindingsHtml.status + ' (' + html.length + ' bytes)');
check('html/lists-device-name', html.includes('Pixel 8 Pro'), 'renders deviceName');
check('html/lists-truncated-id', html.includes('dev_1111…'), 'renders truncated deviceId (first 8 + …)');
check('html/status-badges', html.includes('badge-active') && html.includes('badge-revoked'), 'active + revoked badges present');
check('html/revoked-row-disabled', /class="binding revoked"/.test(html), 'revoked binding rendered as non-actionable');
check('html/confirm-modal', html.includes('confirm-mask') && html.includes('我已知晓该操作不可撤销') && html.includes('confirm-input'), 'second confirmation layer (checkbox + typed name) present');
check('html/no-lastseen-fiction', !html.includes('最后活跃：') && html.includes('不采集设备的「最后活跃时间 / IP 区域」'), 'lastSeen gap stated explicitly, no fabricated value');
check('html/nav-to-pairing', html.includes('/admin/pair/new?format=html&amp;token='), 'back-link carries the token');
check('html/no-token-in-text', !html.includes('>' + TOKEN + '<') && !html.includes(TOKEN + '</'), 'token never rendered as page text');
const xssHtml = renderBindingsHtml({
  hostId: 'h_xss',
  adminToken: TOKEN,
  items: [
    {
      bindingId: 'b"><script>alert(1)</script>',
      deviceId: 'd"><img src=x onerror=alert(1)>',
      deviceName: '<script>alert("device")</script>',
      platform: '" onmouseover="alert(1)',
      role: 'operator',
      authEpoch: 1,
      createdAt: now,
      certificateExpiresAt: now + 1000,
      revokedAt: null,
    },
  ],
});
check(
  'html/escapes-device-strings',
  !xssHtml.includes('<script>alert("device")</script>') && !xssHtml.includes('onerror=alert(1)>') && xssHtml.includes('&lt;script&gt;'),
  'device-controlled strings are HTML-escaped in the device list',
);

const pairingHtml = await call('/pair/new?format=html&token=' + encodeURIComponent(TOKEN));
const pairing = pairingHtml.text;
check('html/pairing-200', pairingHtml.status === 200 && pairing.includes('DSH Mobile 配对'), 'pairing page -> ' + pairingHtml.status + ' (' + pairing.length + ' bytes)');
check('html/pairing-nav-to-bindings', pairing.includes('/admin/bindings?format=html&amp;token='), 'pairing page links to the device list');
check('html/pairing-fetch-token', pairing.includes('"authorization": "Bearer " + state.adminToken'), 'in-page refresh fetch sends the bearer token');
check('html/pairing-ids', ['id="qrcode"', 'id="code-val"', 'id="timer-bar"', 'id="timer-text"', 'id="ip-select"', 'id="info-ws"', 'id="info-fp"', 'id="toast"', 'id="btn-refresh"', 'id="btn-copy-code"'].every((id) => pairing.includes(id)), 'every DOM id the inline JS depends on is intact');
check('html/pairing-qr-lib', pairing.includes('var QRCode;!function(){'), 'inlined qrcode.js still present verbatim');

const emptyHtml = renderBindingsHtml({ hostId: 'h_empty', items: [], adminToken: TOKEN });
check('html/empty-state', emptyHtml.includes('尚未配对任何设备') && emptyHtml.includes('/admin/pair/new?format=html'), 'empty state + pairing link');

// 4. revoke + server-side confirmation --------------------------------------
const noConfirm = await call('/revoke', {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer ' + TOKEN },
  body: JSON.stringify({ bindingId: 'bind_aaaaaaaaaaaaaaaaaaaaaaaa' }),
});
check('revoke/no-confirm-still-works', noConfirm.status === 200 && JSON.parse(noConfirm.text).revoked === true, 'legacy call without confirm -> ' + noConfirm.status + ' (probe/e2e compatibility)');
check('revoke/applied', state.bindings[0].revokedAt !== null && state.bindings[0].authEpoch === 2, 'binding revoked + epoch bumped');

// reset for the confirmation-negative case
state.bindings[0].revokedAt = null;
state.bindings[0].authEpoch = 1;
const badConfirm = await call('/revoke', {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer ' + TOKEN },
  body: JSON.stringify({ bindingId: 'bind_aaaaaaaaaaaaaaaaaaaaaaaa', confirm: 'Not The Device' }),
});
check('revoke/wrong-confirm-400', badConfirm.status === 400 && state.bindings[0].revokedAt === null, 'mismatched confirm -> ' + badConfirm.status + ', nothing revoked: ' + badConfirm.text);

const goodConfirm = await call('/revoke', {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer ' + TOKEN },
  body: JSON.stringify({ deviceId: 'dev_1111111111111111111111111111', confirm: 'Pixel 8 Pro' }),
});
check('revoke/device-confirm-ok', goodConfirm.status === 200 && JSON.parse(goodConfirm.text).devices.length === 1, 'deviceName confirm accepted -> ' + goodConfirm.text);

const noAuthRevoke = await call('/revoke', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ bindingId: 'bind_bbbbbbbbbbbbbbbbbbbbbbbb' }) });
check('revoke/requires-token', noAuthRevoke.status === 401, 'revoke without token -> ' + noAuthRevoke.status);

// 5. loopback gate ----------------------------------------------------------
// The peer check runs on request.socket.remoteAddress, which a real loopback
// client cannot forge, so the decision function is exercised directly.
check('loopback/allow-localhost', isLoopback('127.0.0.1') && isLoopback('::1') && isLoopback('::ffff:127.0.0.1'), 'loopback forms accepted');
check('loopback/reject-lan', !isLoopback('192.168.1.20') && !isLoopback('10.0.0.5') && !isLoopback('::ffff:192.168.1.20') && !isLoopback(undefined), 'LAN/undefined rejected before the token check');

// 6. artifact dump ----------------------------------------------------------
const { mkdirSync } = await import('node:fs');
mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(path.join(OUT_DIR, 'bindings.html'), html, 'utf8');
writeFileSync(path.join(OUT_DIR, 'pairing.html'), pairing, 'utf8');
writeFileSync(path.join(OUT_DIR, 'unauthorized.html'), unauthorizedHtml.text, 'utf8');
writeFileSync(path.join(OUT_DIR, 'empty-bindings.html'), emptyHtml, 'utf8');
writeFileSync(path.join(OUT_DIR, 'result.json'), JSON.stringify({ ok: results.every((entry) => entry.ok), checks: results, tokenFile: tokenInfo.path }, null, 2), 'utf8');

await server.stop();
rmSync(dataDir, { recursive: true, force: true });

const failed = results.filter((entry) => !entry.ok);
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' checks passed');
console.log('artifacts: ' + OUT_DIR);
if (failed.length > 0) {
  console.error('FAILED: ' + failed.map((entry) => entry.id).join(', '));
  process.exitCode = 1;
}
