#!/usr/bin/env node
/**
 * bridge-probe - P1 acceptance client for the mobile/v2 Host bridge.
 *
 * The probe is the "fake phone": it pairs over pinned system-tailnet TLS, authenticates the
 * bridge with an Ed25519 device key and drives real DSH sessions through the
 * bridge. It spawns its own temporary dsh web instance with the bridge plugin,
 * records evidence, and prints a R1-R6 acceptance matrix.
 *
 * Usage:
 *   node tools/bridge-probe/bridge-probe.mjs [--port 3999] [--bridge-port 3780]
 *        [--admin-port 3781] [--only r1,r4] [--keep]
 *
 * Evidence: .tmp/bridge-probe/evidence.log, progress.log, result.json
 * Exit code 0 only when every executed scenario PASSes.
 */
import { spawn, execFile } from 'node:child_process';
import { createServer, connect as netConnect } from 'node:net';
import { createWriteStream, existsSync, mkdirSync, writeFileSync, appendFileSync, readFileSync } from 'node:fs';
import crypto, { randomUUID } from 'node:crypto';
import https from 'node:https';
import tls from 'node:tls';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { extractDshWebUrl } from '../mobile-e2e/lib/dsh.mjs';
import { resolveTailnetHost, tailnetWsUrl, pairClaimUrl } from '../mobile-e2e/lib/tailnet.mjs';
import WebSocket from 'ws';
import {
  PROTOCOL_VERSION,
  b64urlDecode,
  b64urlEncode,
  deriveDeviceId,
  generateEd25519Identity,
  pairClaimContext,
  authProofContext,
  hostProofContext,
  signText,
  verifyText,
  verifyBindingCertificate,
  encodePairingUri,
  parsePairingUri,
  constantTimeEqual,
} from '../../packages/mobile-protocol/src/index.ts';

const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const OUT_DIR = path.join(ROOT, '.tmp', 'bridge-probe');
const WORKSPACE = path.join(OUT_DIR, 'workspace');
/** R9: dedicated default Workspace for sessions the probe creates. */
const DEFAULT_WORKSPACE = path.join(OUT_DIR, 'default-workspace');
/**
 * Isolated DSH_HOME for the probe's dsh process. Uses a real profile directory
 * (created below) so the probe never writes into the user's ~/.dsh registry.
 */
const PROBE_HOME = path.join(OUT_DIR, 'dsh-home');
const PATCH_PATH = path.join(OUT_DIR, 'bridge.patch.yml');
const BRIDGE_DATA_DIR = path.join(OUT_DIR, 'bridge-data');
const PROGRESS_PATH = path.join(OUT_DIR, 'progress.log');
const EVIDENCE_PATH = path.join(OUT_DIR, 'evidence.log');
const RESULT_PATH = path.join(OUT_DIR, 'result.json');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const nowIso = () => new Date().toISOString();

const argv = process.argv.slice(2);
function flagValue(name, fallback) {
  const index = argv.indexOf(name);
  if (index === -1) return fallback;
  const value = argv[index + 1];
  return value === undefined || value.startsWith('--') ? fallback : value;
}
const OPT = {
  port: Number(flagValue('--port', '3999')),
  bridgePort: Number(flagValue('--bridge-port', '3780')),
  adminPort: Number(flagValue('--admin-port', '3781')),
  tailnetHost: resolveTailnetHost(flagValue('--tailnet-host', process.env.CETUS_TAILNET_HOST)),
  only: flagValue('--only', 'all'),
  keep: argv.includes('--keep'),
  timeoutMs: Number(flagValue('--timeout', '180000')),
};
const ADMIN = 'http://127.0.0.1:' + OPT.adminPort + '/admin';

mkdirSync(OUT_DIR, { recursive: true });
mkdirSync(WORKSPACE, { recursive: true });
mkdirSync(PROBE_HOME, { recursive: true });
writeFileSync(PROGRESS_PATH, '');
writeFileSync(EVIDENCE_PATH, '');

function progress(line) {
  const text = '[' + nowIso() + '] ' + line;
  console.log(text);
  appendFileSync(PROGRESS_PATH, text + '\n');
}
function redactDeep(value) {
  if (typeof value === 'string') return redact(value);
  if (Array.isArray(value)) return value.map(redactDeep);
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) out[key] = redactDeep(value[key]);
    return out;
  }
  return value;
}
function evidence(label, data) {
  const payload = typeof data === 'string' ? redact(data) : JSON.stringify(redactDeep(data), null, 2);
  appendFileSync(EVIDENCE_PATH, '\n===== ' + nowIso() + ' | ' + label + ' =====\n' + payload + '\n');
  progress('EVIDENCE ' + label);
}
function redact(text) {
  return String(text).replace(/([?&]token=)([^&\s"']+)/g, (m, p, v) => p + v.slice(0, 6) + '...(redacted)');
}
function truncate(value, max) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text === undefined) return undefined;
  return text.length <= max ? text : text.slice(0, max) + '...[+' + (text.length - max) + ']';
}

const STEPS = [];
function step(id, status, detail, extra) {
  const entry = { id, status, detail, extra: extra || {}, at: nowIso() };
  STEPS.push(entry);
  progress('STEP ' + status.toUpperCase() + ' ' + id + ': ' + detail);
  return entry;
}
function assertStep(id, condition, detail, extra) {
  if (!condition) {
    step(id, 'fail', detail, extra);
    throw new Error('STEP FAILED ' + id + ': ' + detail);
  }
  return step(id, 'pass', detail, extra);
}

// ---------------------------------------------------------------------------
// ports and dsh process
// ---------------------------------------------------------------------------
function isPortOpen(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const socket = netConnect({ port, host });
    let settled = false;
    const done = (open) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(750);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}
async function waitPortClosed(port, timeoutMs, host = '127.0.0.1') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await isPortOpen(port, host))) return true;
    await sleep(200);
  }
  return !(await isPortOpen(port, host));
}
function resolveDshBin() {
  const candidates = [];
  if (process.env.DSH_BIN) candidates.push(process.env.DSH_BIN);
  if (process.env.APPDATA) candidates.push(path.join(process.env.APPDATA, 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'));
  candidates.push('C:/Users/nomit/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/lib/bin.js');
  for (const candidate of candidates) if (candidate && existsSync(candidate)) return candidate;
  throw new Error('cannot locate dsh lib/bin.js');
}
function buildChildEnv() {
  const env = Object.assign({}, process.env);
  for (const key of ['DSH_WEB_URL', 'DSH_SESSION_ID', 'DSH_SHELL', 'DSH_PROFILE', 'DSH_PROFILE_DIR']) delete env[key];
  env.NO_COLOR = '1';
  // R9: keep the probe's sessions and Workspaces out of the user's real DSH
  // home. Without this the probe would register its temporary directories in the
  // user's permanent workspace registry.
  env.DSH_HOME = PROBE_HOME;
  return env;
}
async function killTree(pid) {
  if (!pid) return { skipped: true };
  try {
    const result = await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    return { pid, ok: true, stdout: result.stdout.trim() };
  } catch (error) {
    return { pid, ok: false, stderr: String(error.message || error).trim() };
  }
}

function installedStandardPresetPath() {
  const dshRoot = path.dirname(path.dirname(resolveDshBin()));
  return path.join(dshRoot, 'node_modules', '@deepseek-ai', 'dsh-web-app', 'presets', 'standard.patch.yml');
}
/**
 * Build a profile patch overlay that replaces preset-standard with the shipped
 * standard preset plus tool-ask-user mode: timed. The timed variant is required
 * to exercise the open -> continued question path against real DSH; the
 * shipped preset file is used verbatim (except that one config block) so the
 * probe does not fork the locked agent preset.
 */
function buildStandardPresetOverride() {
  const file = installedStandardPresetPath();
  if (!existsSync(file)) throw new Error('cannot locate shipped standard preset at ' + file);
  const lines = readFileSync(file, 'utf8').split('\n');
  const presetIdLine = lines.findIndex((line) => line.trim() === '- id: preset-standard');
  const configLine = lines.findIndex((line, index) => index > presetIdLine && line.trim() === 'config:');
  if (presetIdLine < 0 || configLine < 0) throw new Error('unexpected standard preset layout in ' + file);
  const configLines = lines.slice(configLine + 1).map((line) => (line.startsWith('    ') ? line.slice(4) : line));
  const askUserLine = configLines.findIndex((line) => line.startsWith('      - id: tool-ask-user'));
  if (askUserLine < 0) throw new Error('standard preset does not contain tool-ask-user');
  let insertLine = askUserLine + 1;
  while (insertLine < configLines.length && !configLines[insertLine].startsWith('      - id: ')) insertLine += 1;
  configLines.splice(insertLine, 0, '        config:', '          mode: timed', '          timeout: 30');
  return ['- id: preset-standard', '  config:', ...configLines].join('\n');
}
function writePatchFile() {
  const configLines = [
    '- insert:',
    '    - id: dsh-mobile-bridge',
    '      name: "' + path.join(ROOT, 'packages', 'dsh-mobile-bridge', 'src', 'index.ts').replace(/\\/g, '/') + '"',
    '      config:',
    '        host: "' + OPT.tailnetHost + '"',
    '        port: ' + OPT.bridgePort,
    '        adminHost: "127.0.0.1"',
    '        adminPort: ' + OPT.adminPort,
    '        hostName: "P1 Probe Host"',
    '        dataDir: "' + BRIDGE_DATA_DIR.replace(/\\/g, '/') + '"',
    '        dshVersion: "0.2.1-rc.2"',
    '        maxMessages: 50',
    // R9: a dedicated default Workspace for probe-created sessions, so the
    // "new session joins the configured default" path is exercised for real.
    '        ensureDefaultWorkspace: true',
    '        defaultWorkspacePath: "' + DEFAULT_WORKSPACE.replace(/\\/g, '/') + '"',
  ];
  const presetOverride = buildStandardPresetOverride();
  const yaml = configLines.concat(['', presetOverride, '']).join('\n');
  writeFileSync(PATCH_PATH, yaml);
  evidence('bridge patch used by the probe (standard preset overridden with tool-ask-user mode=timed)', { path: PATCH_PATH, yaml });
}

class DshProcess {
  constructor(child, outFile, errFile) {
    this.child = child;
    this.pid = child.pid;
    this.tokenUrl = undefined;
    this.launchToken = undefined;
    this.httpBase = undefined;
    this.outFile = outFile;
    this.errFile = errFile;
    this.stdout = '';
    this.stderr = '';
  }
  static async launch(label) {
    const dshBin = resolveDshBin();
    const outFile = path.join(OUT_DIR, 'dsh-' + label + '-stdout.log');
    const errFile = path.join(OUT_DIR, 'dsh-' + label + '-stderr.log');
    const child = spawn(process.execPath, [dshBin, '--profile', 'web', '--patch', PATCH_PATH, '--port', String(OPT.port), '--no-open'], {
      cwd: ROOT,
      env: buildChildEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const outStream = createWriteStream(outFile, { flags: 'w' });
    const errStream = createWriteStream(errFile, { flags: 'w' });
    const instance = new DshProcess(child, outFile, errFile);
    const urlPromise = new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error('timed out waiting for dsh web URL'));
      }, OPT.timeoutMs);
      child.stdout.on('data', (chunk) => {
        instance.stdout += chunk;
        outStream.write(chunk);
        const webUrl = extractDshWebUrl(instance.stdout, OPT.port);
        if (webUrl !== undefined && !settled) {
          settled = true;
          clearTimeout(timer);
          resolve(webUrl);
        }
      });
      child.stderr.on('data', (chunk) => {
        instance.stderr += chunk;
        errStream.write(chunk);
      });
      child.once('error', (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      });
      child.once('exit', (code, signal) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error('dsh exited before URL (code=' + code + ' signal=' + signal + ') stderr=' + instance.stderr.slice(-2000)));
      });
    });
    const tokenUrl = await urlPromise;
    instance.tokenUrl = tokenUrl;
    instance.launchToken = new URL(tokenUrl).searchParams.get('token');
    instance.httpBase = new URL(tokenUrl).origin;
    instance['outStream'] = outStream;
    instance['errStream'] = errStream;
    progress('dsh web started pid=' + instance.pid + ' ' + redact(tokenUrl));
    return instance;
  }
  async kill() {
    const result = await killTree(this.pid);
    try { this['outStream'].end(); this['errStream'].end(); } catch {}
    await waitPortClosed(OPT.port, 15000);
    progress('dsh killed: ' + JSON.stringify(result));
    return result;
  }
}

/**
 * Admin token (docs/archive/design/security-v1-draft.md §17.2): the bridge writes `<dataDir>/admin.token`
 * on first start. Read it lazily and retry, because `waitAdminReady()` may poll
 * before the file exists; after ADMIN_TOKEN_WAIT_MS we fail with a clear error
 * instead of looping forever.
 */
const ADMIN_TOKEN_WAIT_MS = 30000;
let adminTokenCache;
async function adminToken() {
  if (adminTokenCache) return adminTokenCache;
  const tokenPath = path.join(BRIDGE_DATA_DIR, 'admin.token');
  const deadline = Date.now() + ADMIN_TOKEN_WAIT_MS;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const token = readFileSync(tokenPath, 'utf8').trim();
      if (token.length > 0) {
        adminTokenCache = token;
        return token;
      }
      lastError = new Error('admin token file is empty');
    } catch (error) {
      lastError = error;
    }
    await sleep(150);
  }
  throw new Error('admin token not available at ' + tokenPath + ' after ' + ADMIN_TOKEN_WAIT_MS + 'ms: ' + (lastError && lastError.message));
}
async function adminFetch(pathname, options) {
  const token = await adminToken();
  const headers = Object.assign({}, (options && options.headers) || {}, { authorization: 'Bearer ' + token });
  return fetch(ADMIN + pathname, Object.assign({}, options || {}, { headers }));
}

async function adminJson(pathname, options) {
  const response = await adminFetch(pathname, options);
  const text = await response.text();
  if (!response.ok) throw new Error('admin ' + pathname + ' HTTP ' + response.status + ': ' + text.slice(0, 500));
  return JSON.parse(text);
}
async function waitAdminReady(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      return await adminJson('/info');
    } catch (error) {
      lastError = error;
      await sleep(300);
    }
  }
  throw new Error('bridge admin did not become ready: ' + (lastError && lastError.message));
}

// ---------------------------------------------------------------------------
// pinned TLS + HTTP
// ---------------------------------------------------------------------------
function fpFromPeerCertificate(peer) {
  const cert = new crypto.X509Certificate(Buffer.from(peer.raw));
  return crypto.createHash('sha256').update(cert.publicKey.export({ type: 'spki', format: 'der' })).digest('base64url');
}

class TlsPinMismatchError extends Error {
  constructor(expected, actual) {
    super('TLS SPKI pin mismatch: expected ' + expected + ', got ' + actual);
    this.name = 'TlsPinMismatchError';
    this.code = 'ERR_TLS_SPKI_PIN_MISMATCH';
    this.expectedPin = expected;
    this.actualPin = actual;
  }
}

async function connectPinned(host, port, expectedFp) {
  const socket = tls.connect({ host, port, rejectUnauthorized: false, minVersion: 'TLSv1.2' });
  await new Promise((resolve, reject) => {
    socket.once('secureConnect', resolve);
    socket.once('error', reject);
  });
  const peer = socket.getPeerCertificate(true);
  const actual = fpFromPeerCertificate(peer);
  if (!expectedFp || actual !== expectedFp) {
    socket.destroy();
    throw new TlsPinMismatchError(expectedFp, actual);
  }
  return { socket, protocol: socket.getProtocol(), cipher: socket.getCipher(), peerPin: actual };
}

async function pinnedHttpsJson(urlStr, expectedFp, options) {
  const u = new URL(urlStr);
  const port = Number(u.port || 443);
  const pinned = await connectPinned(u.hostname, port, expectedFp);
  const bodyText = options && options.body !== undefined ? JSON.stringify(options.body) : undefined;
  const headers = Object.assign({ accept: 'application/json' }, (options && options.headers) || {});
  if (bodyText !== undefined) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = Buffer.byteLength(bodyText);
  }
  const response = await new Promise((resolve, reject) => {
    const request = https.request({
      host: u.hostname,
      port,
      path: u.pathname + u.search,
      method: (options && options.method) || 'GET',
      headers,
      createConnection: () => pinned.socket,
      agent: false,
      rejectUnauthorized: false,
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: data }));
    });
    request.on('error', reject);
    if (bodyText !== undefined) request.write(bodyText);
    request.end();
  });
  let json;
  try { json = JSON.parse(response.text); } catch { json = undefined; }
  return Object.assign({}, response, { json, pin: pinned.peerPin, tls: { protocol: pinned.protocol, cipher: pinned.cipher } });
}


// ---------------------------------------------------------------------------
// ws pinned connection for the mobile/v2 socket
// ---------------------------------------------------------------------------
function pinnedCreateConnection(expectedFp) {
  return function createConnection(options) {
    const socket = tls.connect(Object.assign({}, options, { rejectUnauthorized: false, minVersion: 'TLSv1.2' }));
    socket.once('secureConnect', () => {
      const peer = socket.getPeerCertificate(true);
      const actual = fpFromPeerCertificate(peer);
      socket.__probeTls = { protocol: socket.getProtocol(), cipher: socket.getCipher(), peerPin: actual };
      if (actual !== expectedFp) socket.destroy(new TlsPinMismatchError(expectedFp, actual));
    });
    return socket;
  };
}

// ---------------------------------------------------------------------------
// pairing
// ---------------------------------------------------------------------------
async function pairDevice(adminInfo) {
  const issued = await adminJson('/pair/new');
  const pairing = parsePairingUri(issued.pairingUri);
  if (pairing.h !== adminInfo.host.hostId) throw new Error('pairing QR hostId does not match admin hostId');
  if (pairing.fp !== adminInfo.tlsFp) throw new Error('pairing QR fp does not match admin tlsFp');
  if (pairing.u !== adminInfo.wsUrl || pairing.u !== tailnetWsUrl(OPT.tailnetHost, OPT.bridgePort)) throw new Error('pairing QR wsUrl does not match the configured tailnet listener');
  const device = await generateEd25519Identity();
  const devicePubKey = b64urlEncode(device.publicKey);
  const deviceId = await deriveDeviceId(device.publicKey);
  const claimProof = await signText(device.privateKey, pairClaimContext(pairing.c, pairing.h, deviceId));
  const claimUrl = pairClaimUrl(pairing.u);
  const response = await pinnedHttpsJson(claimUrl, pairing.fp, {
    method: 'POST',
    body: {
      v: PROTOCOL_VERSION,
      code: pairing.c,
      device: { deviceId, pubKey: devicePubKey, platform: 'probe', appVersion: '0.1.0' },
      claimProof: { alg: 'Ed25519', sig: claimProof },
    },
  });
  evidence('pair/claim response (TLS pinned; certificate redacted)', {
    httpStatus: response.status,
    tls: response.tls,
    host: response.json && response.json.host,
    binding: response.json && response.json.binding,
    duplicate: response.json && response.json.duplicate,
    endpoints: response.json && response.json.endpoints,
    certificate: response.json && response.json.certificate ? { bindingId: response.json.certificate.bindingId, authEpoch: response.json.certificate.authEpoch, tlsFp: response.json.certificate.tlsFp, sigAlg: response.json.certificate.sig && response.json.certificate.sig.alg } : null,
  });
  if (response.status !== 200 || response.json === undefined) throw new Error('pair/claim failed: HTTP ' + response.status + ' ' + response.text.slice(0, 500));
  const certificate = response.json.certificate;
  if (certificate === undefined) throw new Error('pair/claim returned no certificate');
  const hostPubKeyRaw = b64urlDecode(pairing.hk);
  const verification = await verifyBindingCertificate(hostPubKeyRaw, certificate, {
    hostId: pairing.h,
    deviceId,
    devicePubKey: device.publicKey,
    tlsFp: pairing.fp,
  });
  if (!verification.ok) throw new Error('binding certificate verification failed: ' + verification.reason);
  assertStep('pairing', true, 'pair/claim over pinned TLS; binding ' + response.json.binding.bindingId + ' authEpoch=' + response.json.binding.authEpoch);
  return { device, devicePubKey, deviceId, pairing, certificate, claim: response.json };
}

async function pairAgain(pairingState) {
  const issued = await adminJson('/pair/new');
  const pairing = parsePairingUri(issued.pairingUri);
  const device = pairingState.device;
  const deviceId = pairingState.deviceId;
  const devicePubKey = pairingState.devicePubKey;
  const claimProof = await signText(device.privateKey, pairClaimContext(pairing.c, pairing.h, deviceId));
  const claimUrl = pairClaimUrl(pairing.u);
  const response = await pinnedHttpsJson(claimUrl, pairing.fp, {
    method: 'POST',
    body: { v: PROTOCOL_VERSION, code: pairing.c, device: { deviceId, pubKey: devicePubKey, platform: 'probe', appVersion: '0.1.0' }, claimProof: { alg: 'Ed25519', sig: claimProof } },
  });
  if (response.status !== 200 || response.json === undefined) throw new Error('second pairing failed: HTTP ' + response.status);
  return { pairing, binding: response.json.binding, certificate: response.json.certificate, claim: response.json };
}

async function waitAfter(client, mark, predicate, timeoutMs, label) {
  const check = (frame) => frame.__idx !== undefined && frame.__idx >= mark && predicate(frame);
  for (const frame of client.frames.slice(mark)) if (predicate(frame)) return frame;
  return client.waitFor(check, timeoutMs, label);
}

// ---------------------------------------------------------------------------
// mobile/v2 client (fake phone)
// ---------------------------------------------------------------------------
const REQUIRED_CAPS = [
  'host/info',
  'session/list',
  'session/create',
  'session/history',
  'session/send',
  'session/stop',
  'session/subscribe',
  'session/projections',
  'pending/list',
  'approval',
  'question',
];

class MobileClient {
  constructor(pairingState, label) {
    this.pairingState = pairingState;
    this.label = label || 'phone-A';
    this.ws = undefined;
    this.frames = [];
    this.waiters = [];
    this.subs = new Map();
    this.reqSeq = 0;
    this.reqPending = new Map();
    this.helloOk = undefined;
    this.closedInfo = undefined;
    this.lastError = undefined;
  }

  async connect() {
    const url = this.pairingState.pairing.u;
    const expectedFp = this.pairingState.pairing.fp;
    const ws = new WebSocket(url, { createConnection: pinnedCreateConnection(expectedFp) });
    this.ws = ws;
    ws.on('message', (raw) => this.onMessage(raw));
    ws.on('close', (code, reason) => {
      this.closedInfo = { code, reason: reason ? reason.toString() : '' };
      for (const pending of this.reqPending.values()) pending.reject(new Error('mobile WS closed (code=' + code + ')'));
      this.reqPending.clear();
    });
    ws.on('error', (error) => { this.lastError = error; progress('mobile WS error: ' + error.message); });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('mobile WS open timed out')), 15000);
      ws.once('open', () => { clearTimeout(timer); resolve(); });
      ws.once('error', (error) => { clearTimeout(timer); reject(error); });
      ws.once('unexpected-response', (request, response) => { clearTimeout(timer); reject(new Error('mobile WS upgrade rejected HTTP ' + response.statusCode)); });
    });
    const challenge = await this.waitFor((frame) => frame.t === 'challenge', 10000, 'challenge');
    const hostPubKeyRaw = b64urlDecode(this.pairingState.pairing.hk);
    if (challenge.hostId !== this.pairingState.pairing.h) throw new Error('challenge hostId mismatch');
    const certCheck = await verifyBindingCertificate(hostPubKeyRaw, this.pairingState.certificate, {
      hostId: this.pairingState.pairing.h,
      deviceId: this.pairingState.deviceId,
      devicePubKey: this.pairingState.device.publicKey,
      tlsFp: this.pairingState.pairing.fp,
    });
    if (!certCheck.ok) throw new Error('binding certificate invalid at connect: ' + certCheck.reason);
    const proofOk = await verifyText(hostPubKeyRaw, hostProofContext(challenge.nonce, challenge.hostId, challenge.transport.kind), challenge.hostProof.sig);
    if (!proofOk) throw new Error('challenge hostProof did not verify against paired hostPubKey');
    if (challenge.transport.kind !== 'tailnet') throw new Error('unexpected transport kind ' + challenge.transport.kind);
    const authEpoch = this.pairingState.certificate.authEpoch;
    const helloProof = await signText(this.pairingState.device.privateKey, authProofContext(challenge.nonce, this.pairingState.pairing.h, this.pairingState.deviceId, this.pairingState.certificate.bindingId, authEpoch));
    this.send({
      t: 'hello',
      v: PROTOCOL_VERSION,
      nonce: challenge.nonce,
      hostId: this.pairingState.pairing.h,
      deviceId: this.pairingState.deviceId,
      bindingId: this.pairingState.certificate.bindingId,
      authEpoch,
      proof: { alg: 'Ed25519', sig: helloProof },
      app: { name: 'bridge-probe', version: '0.1.0', platform: 'node' },
      caps: REQUIRED_CAPS,
    });
    const helloResult = await Promise.race([
      this.waitFor((frame) => frame.t === 'hello_ok', 15000, 'hello_ok').then((value) => ({ ok: value })),
      this.waitFor((frame) => frame.t === 'error' || frame.t === 'bye', 15000, 'hello rejection').then((value) => ({ failure: value }), () => null),
    ]);
    if (helloResult.failure !== undefined) {
      const failure = helloResult.failure;
      const error = new Error('bridge rejected hello: ' + JSON.stringify(failure).slice(0, 800));
      error.code = failure.error && failure.error.code;
      error.wire = failure;
      throw error;
    }
    const helloOk = helloResult.ok;
    if (helloOk.host.hostId !== this.pairingState.pairing.h) throw new Error('hello_ok host mismatch');
    if (helloOk.binding.bindingId !== this.pairingState.certificate.bindingId) throw new Error('hello_ok binding mismatch');
    if (helloOk.binding.authEpoch !== authEpoch) throw new Error('hello_ok authEpoch mismatch');
    for (const cap of REQUIRED_CAPS) {
      if (!helloOk.caps.includes(cap)) throw new Error('bridge does not advertise required capability ' + cap);
    }
    this.helloOk = helloOk;
    evidence(this.label + ' hello_ok', {
      generation: helloOk.generation,
      hostBootId: helloOk.hostBootId,
      host: helloOk.host,
      binding: helloOk.binding,
      limits: helloOk.limits,
      caps: helloOk.caps,
    });
    return helloOk;
  }

  onMessage(raw) {
    let frame;
    try { frame = JSON.parse(raw.toString()); } catch { return; }
    frame.__at = Date.now();
    frame.__idx = this.frames.length;
    this.frames.push(frame);
    if (this.frames.length > 8000) this.frames.shift();
    if (frame.t === 'res' && this.reqPending.has(frame.id)) {
      const pending = this.reqPending.get(frame.id);
      this.reqPending.delete(frame.id);
      if (frame.ok) pending.resolve(frame.value);
      else pending.reject(Object.assign(new Error(frame.error.message || frame.error.code), { code: frame.error.code, retryable: frame.error.retryable, details: frame.error.details }));
    }
    if ((frame.t === 'event' || frame.t === 'assistant' || frame.t === 'sub_end') && this.subs.has(frame.subId)) {
      const sub = this.subs.get(frame.subId);
      sub.frames.push(frame);
      if (frame.t === 'event') {
        if (sub.lastSeq !== null && frame.seq !== sub.lastSeq + 1) sub.gapSeen = { expected: sub.lastSeq + 1, got: frame.seq };
        sub.lastSeq = frame.seq;
      }
      for (const waiter of sub.waiters.slice()) {
        if (waiter.predicate(frame)) {
          sub.waiters.splice(sub.waiters.indexOf(waiter), 1);
          clearTimeout(waiter.timer);
          waiter.resolve(frame);
        }
      }
    }
    for (const waiter of this.waiters.slice()) {
      if (waiter.predicate(frame)) {
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        clearTimeout(waiter.timer);
        waiter.resolve(frame);
      }
    }
  }

  send(frame) {
    if (this.ws === undefined || this.ws.readyState !== WebSocket.OPEN) throw new Error('mobile WS is not open');
    this.ws.send(JSON.stringify(frame));
  }

  waitFor(predicate, timeoutMs, label) {
    for (let index = 0; index < this.frames.length; index += 1) {
      if (predicate(this.frames[index])) return Promise.resolve(this.frames[index]);
    }
    return new Promise((resolve, reject) => {
      const waiter = { predicate, resolve, reject, timer: undefined };
      waiter.timer = setTimeout(() => {
        const position = this.waiters.indexOf(waiter);
        if (position >= 0) this.waiters.splice(position, 1);
        reject(new Error('timeout ' + timeoutMs + 'ms waiting for ' + (label || 'frame') + '; recent frames: ' + JSON.stringify(this.frames.slice(-8)).slice(0, 800)));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  async req(method, args, timeoutMs) {
    this.reqSeq += 1;
    const id = 'p' + this.reqSeq;
    let timer;
    const responsePromise = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        this.reqPending.delete(id);
        reject(new Error('req ' + method + ' timed out after ' + (timeoutMs || 30000) + 'ms'));
      }, timeoutMs || 30000);
      this.reqPending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
    });
    try {
      this.send({ t: 'req', id, method, args: args || {} });
    } catch (error) {
      clearTimeout(timer);
      this.reqPending.delete(id);
      return Promise.reject(error);
    }
    return responsePromise;
  }

  async subscribe(sessionId, options) {
    const value = await this.req('session/subscribe', Object.assign({ sessionId, assistantStream: true }, options || {}), 60000);
    const sub = { subId: value.subId, sessionId, snapshot: value.snapshot, frames: [], waiters: [], lastSeq: value.snapshot.cursor, gapSeen: undefined, assistant: { baselineRevision: value.snapshot.assistantStream ? value.snapshot.assistantStream.revision : 0, attempts: new Map() } };
    this.subs.set(sub.subId, sub);
    evidence(this.label + ' subscribe snapshot', {
      subId: sub.subId,
      cursor: value.snapshot.cursor,
      records: value.snapshot.records.length,
      hasMore: value.snapshot.hasMore,
      assistantStream: value.snapshot.assistantStream || null,
    });
    return sub;
  }

  unsubscribe(sub) {
    return this.req('session/unsubscribe', { subId: sub.subId }, 5000).catch(() => undefined);
  }

  waitSub(sub, predicate, timeoutMs, label) {
    for (let index = 0; index < sub.frames.length; index += 1) {
      if (predicate(sub.frames[index])) return Promise.resolve(sub.frames[index]);
    }
    return new Promise((resolve, reject) => {
      const waiter = { predicate, resolve, timer: undefined };
      waiter.timer = setTimeout(() => {
        const position = sub.waiters.indexOf(waiter);
        if (position >= 0) sub.waiters.splice(position, 1);
        reject(new Error('timeout ' + timeoutMs + 'ms waiting for ' + (label || 'subscription frame')));
      }, timeoutMs);
      sub.waiters.push(waiter);
    });
  }

  collectUntil(sub, predicate, timeoutMs) {
    const collected = sub.frames.slice();
    if (predicate(collected)) return Promise.resolve(collected);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = sub.waiters.indexOf(waiter);
        if (index >= 0) sub.waiters.splice(index, 1);
        reject(new Error('timeout ' + timeoutMs + 'ms collecting subscription frames'));
      }, timeoutMs);
      const waiter = {
        predicate: (frame) => {
          if (frame.t === 'event' || frame.t === 'assistant') collected.push(frame);
          if (predicate(collected)) {
            clearTimeout(timer);
            const index = sub.waiters.indexOf(waiter);
            if (index >= 0) sub.waiters.splice(index, 1);
            resolve(collected);
            return false;
          }
          return false;
        },
        resolve: () => undefined,
        timer,
      };
      sub.waiters.push(waiter);
    });
  }

  close() {
    if (this.ws !== undefined) {
      try { this.ws.close(1000, 'probe done'); } catch {}
      this.ws = undefined;
    }
  }
}

// ---------------------------------------------------------------------------
// desktop-like official owner client (v1 browser peer) for arbitration tests
// ---------------------------------------------------------------------------
function getSetCookies(response) {
  if (typeof response.headers.getSetCookie === 'function') return response.headers.getSetCookie();
  const single = response.headers.get('set-cookie');
  return single ? [single] : [];
}
async function v1Cookie(tokenUrl) {
  const response = await fetch(tokenUrl, { redirect: 'manual' });
  const cookie = getSetCookies(response).map((raw) => raw.split(';')[0].trim()).filter(Boolean).join('; ');
  if (!cookie) throw new Error('v1 cookie exchange returned no Set-Cookie (HTTP ' + response.status + ')');
  return { cookie, status: response.status };
}

let desktopRpcSeq = 0;
async function ownerRpc(httpBase, cookie, method, args) {
  desktopRpcSeq += 1;
  const rpcId = 'probe-desktop-' + desktopRpcSeq;
  const response = await fetch(httpBase + '/api/' + method, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args: args || {} } }),
  });
  const text = await response.text();
  let message;
  try { message = JSON.parse(text); } catch { throw new Error('owner RPC ' + method + ' non-JSON: ' + text.slice(0, 300)); }
  if (message.type !== 'server-response' || message.rpcId !== rpcId) throw new Error('owner RPC envelope mismatch');
  if (!message.result || message.result.ok !== true) throw new Error('owner RPC failed: ' + JSON.stringify(message.result && message.result.error));
  return message.result.value;
}

class DesktopOwner {
  constructor(httpBase, tokenUrl, label) {
    this.httpBase = httpBase;
    this.tokenUrl = tokenUrl;
    this.label = label || 'desktop';
    this.cookie = undefined;
    this.ws = undefined;
    this.frames = [];
    this.waiters = [];
    this.clientId = undefined;
    this.streamId = 'events';
  }
  async connect() {
    const cookieInfo = await v1Cookie(this.tokenUrl);
    this.cookie = cookieInfo.cookie;
    const wsUrl = this.httpBase.replace(/^http/, 'ws') + '/api/remote.mux';
    const ws = new WebSocket(wsUrl, { headers: { cookie: this.cookie } });
    this.ws = ws;
    ws.on('message', (raw) => this.onMessage(raw));
    ws.on('close', (code, reason) => {
      this.closed = { code, reason: reason ? reason.toString() : '' };
      progress(this.label + ' owner WS closed code=' + code + ' reason=' + (reason ? reason.toString() : ''));
      for (const waiter of this.waiters.splice(0)) { clearTimeout(waiter.timer); if (typeof waiter.reject === 'function') waiter.reject(new Error(this.label + ' owner WS closed code=' + code)); }
    });
    ws.on('error', (error) => progress(this.label + ' owner WS error: ' + error.message));
    ws.on('unexpected-response', (request, response) => progress(this.label + ' owner WS upgrade rejected HTTP ' + response.statusCode));
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(this.label + ' owner WS open timeout')), 15000);
      ws.once('open', () => { clearTimeout(timer); progress(this.label + ' owner WS open'); resolve(); });
      ws.once('error', (error) => { clearTimeout(timer); reject(error); });
      ws.once('unexpected-response', (request, response) => { clearTimeout(timer); reject(new Error(this.label + ' owner WS upgrade rejected HTTP ' + response.statusCode)); });
    });
    ws.send(JSON.stringify({ type: 'open', streamId: this.streamId, endpoint: '$events', payload: { args: {} } }));
    progress(this.label + ' owner sent $events open');
    const readyResult = await Promise.race([
      this.waitFor((value) => value.type === 'ready', 15000, 'ready').then((value) => ({ ready: value })),
      this.waitFor((value) => value.type === 'error', 15000, 'stream failure').then((value) => ({ failure: value }), () => null),
    ]);
    if (readyResult.failure !== undefined) throw new Error(this.label + ' owner $events failed: ' + JSON.stringify(readyResult.failure).slice(0, 600));
    const ready = readyResult.ready;
    this.clientId = ready.clientId;
    progress(this.label + ' owner $events ready clientId=' + this.clientId);
    return this;
  }
  onMessage(raw) {
    let frame;
    try { frame = JSON.parse(raw.toString()); } catch { return; }
    if (this.rawCount === undefined) this.rawCount = 0;
    this.rawCount += 1;
    if (this.rawCount <= 5) progress(this.label + ' owner raw frame #' + this.rawCount + ': ' + JSON.stringify(frame).slice(0, 500));
    if (frame.type === 'error') {
      this.lastStreamError = frame.error || frame;
      progress(this.label + ' owner stream error: ' + JSON.stringify(frame).slice(0, 600));
      for (const waiter of this.waiters.splice(0)) { clearTimeout(waiter.timer); waiter.reject(new Error(this.label + ' owner stream error: ' + JSON.stringify(frame).slice(0, 300))); }
      return;
    }
    if (frame.streamId !== this.streamId) return;
    if (frame.type === 'item') {
      frame.value.__at = Date.now();
      frame.value.__idx = this.frames.length;
      this.frames.push(frame.value);
      if (this.frames.length > 2000) this.frames.shift();
      for (const waiter of this.waiters.slice()) {
        if (waiter.predicate(frame.value)) {
          this.waiters.splice(this.waiters.indexOf(waiter), 1);
          clearTimeout(waiter.timer);
          waiter.resolve(frame.value);
        }
      }
    }
  }
  waitFor(predicate, timeoutMs, label) {
    for (let index = 0; index < this.frames.length; index += 1) if (predicate(this.frames[index])) return Promise.resolve(this.frames[index]);
    return new Promise((resolve, reject) => {
      const waiter = { predicate, resolve, reject, timer: undefined };
      waiter.timer = setTimeout(() => {
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) this.waiters.splice(index, 1);
        reject(new Error('timeout ' + timeoutMs + 'ms waiting for ' + (label || 'desktop frame')));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }
  async answer(eventId, value) {
    const body = { type: 'client-request', rpcId: 'probe-desktop-answer-' + (++desktopRpcSeq), method: '$events/result', payload: { args: { clientId: this.clientId, eventId, outcome: { kind: 'result', value } } } };
    const response = await fetch(this.httpBase + '/api/$events/result', {
      method: 'POST',
      headers: { cookie: this.cookie, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, text: text.slice(0, 300) };
  }
  close() {
    if (this.ws !== undefined) { try { this.ws.close(1000, 'probe done'); } catch {} this.ws = undefined; }
  }
}

// ---------------------------------------------------------------------------
// session helpers
// ---------------------------------------------------------------------------
const PROMPT_APPROVAL = 'This is an automated wire-protocol test, not a real task. Please do exactly one thing: call the shell tool once, and this call MUST carry all three parameters below (do not omit any): command (pwsh): "Write-Output bridge-probe-ok", sandbox_permissions: "danger-full-access", justification: "bridge probe: verify one approval round-trip". sandbox_permissions requests a one-shot sandbox escalation and therefore produces a real approval request; do not omit it or change its value. After the approval grants it, run the command and reply with the output in one sentence.';
const PROMPT_APPROVAL_RETRY = 'The previous turn did not produce a sandbox-escalation approval. Please call the shell tool again NOW with sandbox_permissions: "danger-full-access" and justification: "bridge probe: verify one approval round-trip" (required), command "Write-Output bridge-probe-ok". Then reply with the output.';
const PROMPT_STREAM = 'This is an automated wire-protocol test, not a real task. Please reply with a numbered list from 1 to 40, one item per line, then the single word DONE on its own line. Do not call any tools.';
const PROMPT_QUESTION_DEFAULT = 'This is an automated wire-protocol test, not a real task. Call the ask_user_question tool exactly once with questions = [{"id":"q1","question":"bridge probe: choose A or B?","header":"Probe test","options":[{"label":"A","description":"option A"},{"label":"B","description":"option B"}]}]. Do not pass a timeout parameter; use the default foreground wait. Do not answer the question yourself; wait for the human answer, then reply with what was chosen in one sentence.';
const PROMPT_QUESTION_DEFAULT_RETRY = 'The previous turn did not ask a question. Call the ask_user_question tool now with questions = [{"id":"q1","question":"bridge probe: choose A or B?","header":"Probe test","options":[{"label":"A"},{"label":"B"}]}], then wait for the human answer.';
const PROMPT_QUESTION_TIMEOUT1 = 'This is an automated wire-protocol test, not a real task. Call the ask_user_question tool exactly once with questions = [{"id":"q1","question":"bridge probe timed question: choose A or B?","header":"Probe test","options":[{"label":"A"},{"label":"B"}]}] AND the parameter timeout: 1 (a one second foreground wait; the parameter name is timeout). Do not answer the question yourself. If the tool returns a pending result, reply exactly "waiting for user" and stop.';
const PROMPT_QUESTION_TIMEOUT1_RETRY = 'The previous turn did not ask a timed question. Call the ask_user_question tool now with questions = [{"id":"q1","question":"bridge probe timed question: choose A or B?","header":"Probe test","options":[{"label":"A"},{"label":"B"}]}] and timeout: 1 (the parameter is required this time). Do not answer it yourself; if it returns pending, reply exactly "waiting for user".';
const PROMPT_QUESTION = 'This is an automated wire-protocol test, not a real task. Call the ask_user_question tool with questions = [{"id":"probe-q1","question":"bridge probe: choose A or B?","header":"Probe test","options":[{"label":"OptionA","description":"test option A"},{"label":"OptionB","description":"test option B"}]}]. Do not answer the question yourself; wait for my choice. After I answer, tell me in one sentence what I chose.';

function newRequestId(prefix) {
  return (prefix || 'probe') + '-' + randomUUID();
}
async function createSession(mobile, label) {
  const value = await mobile.req('session/create', { cwd: WORKSPACE }, 30000);
  evidence('session/create (' + label + ')', value);
  return value.sessionId;
}
async function sendPrompt(mobile, sessionId, text, requestId) {
  return mobile.req('session/send', {
    sessionId,
    requestId: requestId || newRequestId('send'),
    mode: 'queue',
    content: [{ type: 'text', text }],
    clientTimeZone: 'Asia/Shanghai',
  }, 60000);
}
async function getHistory(mobile, sessionId, throughSeq, beforeSeq) {
  const args = { sessionId, throughSeq };
  if (beforeSeq !== undefined) args.beforeSeq = beforeSeq;
  args.maxMessages = 100;
  return mobile.req('session/history', args, 30000);
}
async function waitTurnEnd(sub, timeoutMs) {
  return subOwnerWait(sub, (frames) => frames.some((frame) => frame.t === 'event' && frame.event && frame.event.type === 'turn/end'), timeoutMs || 120000);
}
function subOwnerWait(sub, predicate, timeoutMs) {
  const collected = sub.frames.slice();
  if (predicate(collected)) return Promise.resolve(collected);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const index = sub.waiters.indexOf(waiter);
      if (index >= 0) sub.waiters.splice(index, 1);
      reject(new Error('timeout ' + timeoutMs + 'ms waiting for turn/end; last frames: ' + JSON.stringify(collected.slice(-6)).slice(0, 600)));
    }, timeoutMs);
    const waiter = {
      predicate: (frame) => {
        collected.push(frame);
        if (predicate(collected)) {
          clearTimeout(timer);
          const index = sub.waiters.indexOf(waiter);
          if (index >= 0) sub.waiters.splice(index, 1);
          resolve(collected);
        }
        return false;
      },
      resolve: () => undefined,
      timer,
    };
    sub.waiters.push(waiter);
  });
}
function eventFrames(sub) {
  return sub.frames.filter((frame) => frame.t === 'event');
}
function assistantFrames(sub) {
  return sub.frames.filter((frame) => frame.t === 'assistant');
}
function describeEvent(frame) {
  const event = frame.event || {};
  return { seq: event.seq, type: event.type, surfaceOp: event.surfaceOp === undefined ? undefined : event.surfaceOp, dataKeys: event.data && typeof event.data === 'object' ? Object.keys(event.data).slice(0, 12) : undefined };
}


// ---------------------------------------------------------------------------
// scenario helpers
// ---------------------------------------------------------------------------
async function adminDebug() {
  return adminJson('/debug');
}
async function adminBindings() {
  return adminJson('/bindings');
}
async function adminPost(pathname, body) {
  const response = await adminFetch(pathname, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  const text = await response.text();
  if (!response.ok) throw new Error('admin POST ' + pathname + ' HTTP ' + response.status + ': ' + text.slice(0, 400));
  return JSON.parse(text);
}

async function waitApprovalFrame(mobile, mark, timeoutMs) {
  const frame = await waitAfter(mobile, mark, (value) => value.t === 'approval/request', timeoutMs || 120000, 'mobile approval/request');
  return frame;
}

async function sendApprovalPrompt(mobile, sessionId, retryFlag) {
  const text = retryFlag ? PROMPT_APPROVAL_RETRY : PROMPT_APPROVAL;
  return sendPrompt(mobile, sessionId, text, newRequestId('approval'));
}

function approvalOf(sub) {
  return sub.frames.filter((frame) => frame.t === 'event' && frame.event && (frame.event.type === 'approval/asked' || frame.event.type === 'approval/decided'));
}

function turnEnded(frames) {
  return frames.some((frame) => frame.t === 'event' && frame.event && frame.event.type === 'turn/end');
}

async function collectUntil(framesProvider, predicateOrTimeout, maybeTimeout) {
  const pred = typeof predicateOrTimeout === 'function' ? predicateOrTimeout : ((frames) => frames.some((frame) => frame.t === 'event' && frame.event && frame.event.type === 'turn/end'));
  const timeout = typeof predicateOrTimeout === 'function' ? maybeTimeout : predicateOrTimeout;
  const source = framesProvider();
  if (pred(source)) return source;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('collect timeout ' + timeout + 'ms')), timeout);
    const interval = setInterval(() => {
      const frames = framesProvider();
      if (pred(frames)) {
        clearTimeout(timer);
        clearInterval(interval);
        resolve(frames);
      }
    }, 100);
    interval.unref?.();
  });
}

function validateAssistantFrames(frames, baselineRevision, label, baselineAttempt) {
  let expected = (baselineRevision || 0) + 1;
  const chunkCounts = new Map();
  if (baselineAttempt && baselineAttempt.attemptId) chunkCounts.set(baselineAttempt.attemptId, baselineAttempt.nextIndex || 0);
  let sawEnd = false;
  for (const entry of frames) {
    const frame = entry.frame;
    if (frame.revision !== expected) {
      return { ok: false, reason: label + ': revision expected ' + expected + ' got ' + frame.revision + ' (attempt ' + frame.attemptId + ')' };
    }
    expected += 1;
    if (frame.type === 'start') {
      if (chunkCounts.has(frame.attemptId) && chunkCounts.get(frame.attemptId) > 0) {
        // Resume of an attempt already seeded by the opening snapshot: keep the count.
      } else {
        chunkCounts.set(frame.attemptId, 0);
      }
    } else if (frame.type === 'chunk') {
      const current = chunkCounts.get(frame.attemptId);
      if (current === undefined) return { ok: false, reason: label + ': chunk before start for ' + frame.attemptId };
      if (frame.index !== current) return { ok: false, reason: label + ': dense index expected ' + current + ' got ' + frame.index + ' for ' + frame.attemptId };
      chunkCounts.set(frame.attemptId, current + 1);
    } else if (frame.type === 'end') {
      const count = chunkCounts.get(frame.attemptId);
      if (count === undefined) return { ok: false, reason: label + ': end before start for ' + frame.attemptId };
      if (frame.index !== count) return { ok: false, reason: label + ': end.index should equal chunk count ' + count + ' got ' + frame.index };
      sawEnd = true;
    } else {
      return { ok: false, reason: label + ': unknown assistant frame type ' + frame.type };
    }
  }
  return { ok: true, frames: frames.length, sawEnd };
}

function assistantPayload(entries) {
  return entries.map((entry) => entry.frame);
}

// ---------------------------------------------------------------------------
// scenarios
// ---------------------------------------------------------------------------

async function claimWithDevice(adminInfo, device, issued) {
  const pairing = parsePairingUri(issued.pairingUri);
  const deviceId = await deriveDeviceId(device.publicKey);
  const sig = await signText(device.privateKey, pairClaimContext(pairing.c, pairing.h, deviceId));
  const claimUrl = pairClaimUrl(pairing.u);
  return pinnedHttpsJson(claimUrl, pairing.fp, {
    method: 'POST',
    body: {
      v: PROTOCOL_VERSION,
      code: pairing.c,
      device: { deviceId, pubKey: b64urlEncode(device.publicKey), platform: 'probe', appVersion: '0.1.0' },
      claimProof: { alg: 'Ed25519', sig },
    },
  });
}
async function waitQuestionFrame(mobile, mark, timeoutMs) {
  return waitAfter(mobile, mark, (frame) => frame.t === 'question/request', timeoutMs || 120000, 'question/request');
}
async function waitSocketClosed(client, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (client.closedInfo !== undefined) return client.closedInfo;
    await sleep(50);
  }
  return undefined;
}

const SCENARIOS = [];
function scenario(id, name, fn) {
  SCENARIOS.push({ id, name, fn, status: 'pending', error: undefined, detail: undefined });
}

scenario('basic', 'pairing + pinned TLS + handshake + host/info + session/list', async (ctx) => {
  const info = await ctx.mobile.req('host/info', {});
  assertStep('basic/host-info', info && info.host && info.host.hostId === ctx.pairingState.pairing.h && Array.isArray(info.caps), 'host/info hostId+caps', { host: info && info.host, caps: info && info.caps.length });
  const list = await ctx.mobile.req('session/list', {});
  assertStep('basic/session-list', list && Array.isArray(list.items), 'session/list returned ' + (list && list.items ? list.items.length : '?') + ' items');
  return { caps: info.caps.length };
});

scenario('r2', 'R2 send idempotency: concurrent same requestId persisted once; different content rejected', async (ctx) => {
  const mobile = ctx.mobile;
  const text = 'This is an automated wire-protocol test, not a real task. Reply with exactly PROBE-R2-OK and nothing else. Do not call any tools.';

  // --- same requestId, same content, concurrent ------------------------------
  const sessionA = await createSession(mobile, 'r2-a');
  const subA = await mobile.subscribe(sessionA);
  const requestIdA = newRequestId('r2-a');
  const settled = await Promise.allSettled([
    sendPrompt(mobile, sessionA, text, requestIdA),
    sendPrompt(mobile, sessionA, text, requestIdA),
  ]);
  const acceptedA = settled.filter((entry) => entry.status === 'fulfilled').length;
  assertStep('r2/concurrent-same-id', acceptedA === 2, 'both concurrent sends with the same requestId returned ok (' + acceptedA + '/2); duplicate=' + JSON.stringify(settled.map((entry) => entry.status === 'fulfilled' ? entry.value : String(entry.reason))));
  try { await collectUntil(() => subA.frames, (frames) => turnEnded(frames), 150000); } catch { progress('r2: first turn/end not observed within timeout'); }
  const historyA = await getHistory(mobile, sessionA, subA.lastSeq);
  const userMessagesA = historyA.records.filter((record) => record.event && record.event.type === 'user/message');
  const countA = userMessagesA.filter((record) => record.event.data && record.event.data.source && record.event.data.source.rpcId === requestIdA).length;
  assertStep('r2/persisted-once', countA === 1, 'durable user/message count with concurrent same requestId=' + countA + ' (must be 1)');
  await mobile.unsubscribe(subA);

  // --- same requestId, different content -------------------------------------
  const sessionB = await createSession(mobile, 'r2-b');
  const subB = await mobile.subscribe(sessionB);
  const requestIdB = newRequestId('r2-b');
  const results = await Promise.all([
    sendPrompt(mobile, sessionB, text + ' Variant A.', requestIdB).then((value) => ({ ok: true, value }), (error) => ({ ok: false, code: error.code, message: error.message })),
    sendPrompt(mobile, sessionB, text + ' Variant B.', requestIdB).then((value) => ({ ok: true, value }), (error) => ({ ok: false, code: error.code, message: error.message })),
  ]);
  const acceptedB = results.filter((entry) => entry.ok).length;
  const conflicts = results.filter((entry) => !entry.ok && entry.code === 'session/request-id-conflict').length;
  assertStep('r2/request-id-conflict', acceptedB === 1 && conflicts === 1, 'different content on the same requestId: ok=' + acceptedB + ' conflict=' + conflicts);
  try { await collectUntil(() => subB.frames, (frames) => turnEnded(frames), 150000); } catch { progress('r2: second turn/end not observed within timeout'); }
  const historyB = await getHistory(mobile, sessionB, subB.lastSeq);
  const userMessagesB = historyB.records.filter((record) => record.event && record.event.type === 'user/message');
  const countB = userMessagesB.filter((record) => record.event.data && record.event.data.source && record.event.data.source.rpcId === requestIdB).length;
  assertStep('r2/conflict-not-enqueued', countB === 1, 'durable user/message count for the conflicting requestId=' + countB + ' (only the accepted variant)');
  await mobile.unsubscribe(subB);
  return { requestIdA, requestIdB, countA, countB };
});

scenario('r1', 'R1 stream continuity across disconnect: snapshot+assistant baseline, no duplicate/lost final message', async (ctx) => {
  const mobile = ctx.mobile;
  const sessionId = await createSession(mobile, 'r1');
  const sub = await mobile.subscribe(sessionId);
  await sendPrompt(mobile, sessionId, PROMPT_STREAM, newRequestId('r1'));
  let firstChunkSeen = false;
  let phase1;
  try {
    phase1 = await collectUntil(() => sub.frames, (frames) => frames.some((frame) => frame.t === 'assistant' && frame.frame && frame.frame.type === 'chunk'), 150000);
    firstChunkSeen = true;
  } catch {
    firstChunkSeen = false;
  }
  const beforeSeq = sub.lastSeq;
  const phase1Assistant = sub.frames.filter((frame) => frame.t === 'assistant');
  const phase1Baseline = sub.snapshot.assistantStream ? sub.snapshot.assistantStream.revision : 0;
  const phase1Validation = validateAssistantFrames(phase1Assistant, phase1Baseline, 'phase1', sub.snapshot.assistantStream && sub.snapshot.assistantStream.activeAttempt);

  evidence('r1: disconnecting mid-stream', { firstChunkSeen, beforeSeq, assistantFramesBeforeDisconnect: phase1Assistant.length });
  mobile.close();
  await sleep(900);

  const phone2 = new MobileClient(ctx.pairingState, 'phone-A2');
  await phone2.connect();
  ctx.mobile = phone2;
  const sub2 = await phone2.subscribe(sessionId);
  assertStep('r1/reconnect-subscribe', sub2.snapshot.cursor >= beforeSeq, 're-subscribe after disconnect: new cursor=' + sub2.snapshot.cursor + ' >= pre-disconnect lastSeq=' + beforeSeq);
  const snapshotEvents = sub2.snapshot.records
    .filter((record) => record && record.event && typeof record.event.seq === 'number')
    .map((record) => ({ t: 'event', seq: record.event.seq, event: record.event }));
  const snapshotAlreadyEnded = snapshotEvents.some((frame) => frame.event && frame.event.type === 'turn/end');
  if (!snapshotAlreadyEnded) {
    try {
      await collectUntil(() => sub2.frames, (frames) => turnEnded(frames), 60000);
    } catch {
      progress('r1: turn/end not observed live within timeout; evaluating snapshot + live frames');
    }
  } else {
    progress('r1: turn already ended before reconnect snapshot; validating durable snapshot instead of live frames');
  }
  const phase2Assistant = sub2.frames.filter((frame) => frame.t === 'assistant');
  const phase2Baseline = sub2.snapshot.assistantStream ? sub2.snapshot.assistantStream.revision : 0;
  const phase2Validation = validateAssistantFrames(phase2Assistant, phase2Baseline, 'phase2', sub2.snapshot.assistantStream && sub2.snapshot.assistantStream.activeAttempt);
  const liveEvents = sub2.frames.filter((frame) => frame.t === 'event');
  const snapshotAssistantMessages = snapshotEvents.filter((frame) => frame.event.type === 'assistant/message');
  const liveAssistantMessages = liveEvents.filter((frame) => frame.event.type === 'assistant/message');
  const assistantMessages = snapshotAssistantMessages.concat(liveAssistantMessages);
  const finalMessage = assistantMessages.length > 0 ? assistantMessages[assistantMessages.length - 1].event : undefined;
  const messageContent = finalMessage && finalMessage.data && finalMessage.data.message && Array.isArray(finalMessage.data.message.content) ? finalMessage.data.message.content : undefined;
  const finalText = messageContent !== undefined ? messageContent.filter((part) => part && part.type === 'text').map((part) => part.text).join(' ') : String(JSON.stringify(finalMessage && finalMessage.data) || '').slice(0, 400);
  const liveSeqs = liveEvents.map((frame) => frame.seq);
  const uniqueLiveSeqs = new Set(liveSeqs);
  const snapshotSeqs = snapshotEvents.map((frame) => frame.seq);
  const boundaryOk = snapshotSeqs.every((seq) => seq <= sub2.snapshot.cursor) && liveSeqs.every((seq) => seq > sub2.snapshot.cursor);
  const liveContiguous =
    liveSeqs.length === 0 ||
    (liveSeqs[0] === sub2.snapshot.cursor + 1 && liveSeqs.every((seq, index) => index === 0 || seq === liveSeqs[index - 1] + 1));

  assertStep('r1/seq-contiguous', sub2.gapSeen === undefined, 'durable live event seq contiguous after reconnect; gap=' + JSON.stringify(sub2.gapSeen || null));
  assertStep('r1/live-contiguous-from-cursor', liveContiguous, 'live events start at cursor+1 and are gap-free; cursor=' + sub2.snapshot.cursor + ' live=' + JSON.stringify(liveSeqs.slice(0, 8)) + (liveSeqs.length > 8 ? '…' : ''));
  assertStep('r1/snapshot-live-boundary', boundaryOk, 'snapshot records all <= cursor and live events all > cursor; snapshotSeqs=' + snapshotSeqs.length + ' live=' + liveSeqs.length);
  assertStep('r1/no-duplicate-live-events', uniqueLiveSeqs.size === liveSeqs.length, 'no duplicate live durable event seq after reconnect (' + liveSeqs.length + ' events)');
  assertStep('r1/assistant-phase1', phase1Validation.ok, 'pre-disconnect assistant frames valid: ' + JSON.stringify(phase1Validation));
  assertStep('r1/assistant-phase2', phase2Validation.ok, 'post-reconnect assistant frames valid: ' + JSON.stringify(phase2Validation));
  assertStep('r1/final-message-once', assistantMessages.length === 1, 'assistant/message appears exactly once across snapshot+live (raw count, no pre-dedupe): ' + snapshotAssistantMessages.length + ' snapshot + ' + liveAssistantMessages.length + ' live');
  assertStep('r1/final-content', String(finalText).includes('DONE'), 'final assistant text contains DONE: ' + String(finalText).slice(0, 160));
  await phone2.unsubscribe(sub2);
  return { beforeSeq, cursor: sub2.snapshot.cursor, snapshotEvents: snapshotEvents.length, liveEvents: liveEvents.length, assistantMessages: assistantMessages.length, firstChunkSeen, snapshotAlreadyEnded };
});

scenario('r3', 'R3 pending survives phone disconnect: pending/list + redelivery, then answer and settle', async (ctx) => {
  const mobile = ctx.mobile;
  const sessionId = await createSession(mobile, 'r3');
  const sub = await mobile.subscribe(sessionId);
  const mark = mobile.frames.length;
  await sendApprovalPrompt(mobile, sessionId, false);
  let approval;
  try {
    approval = await waitApprovalFrame(mobile, mark, 120000);
  } catch {
    await sendApprovalPrompt(mobile, sessionId, true);
    approval = await waitApprovalFrame(mobile, mobile.frames.length - 1, 120000);
  }
  evidence('r3: pending before disconnect', { pendingId: approval.pendingId, toolName: approval.toolName, sessionId: approval.sessionId });
  mobile.close();
  await sleep(600);

  const phone2 = new MobileClient(ctx.pairingState, 'phone-A3');
  await phone2.connect();
  ctx.mobile = phone2;
  const sub2 = await phone2.subscribe(sessionId);
  const pendingList = await phone2.req('pending/list', {});
  const listed = pendingList.items.some((item) => item.pendingId === approval.pendingId);
  assertStep('r3/pending-list', listed, 'pending/list after reconnect contains the still-live pending (' + pendingList.items.length + ' items)');
  const redelivered = await phone2.waitFor((frame) => frame.t === 'approval/request' && frame.pendingId === approval.pendingId, 10000, 'redelivered approval').then(() => true, () => false);
  assertStep('r3/redelivered-frame', redelivered === true, 'approval/request for the still-live pending re-delivered on the new connection');
  const respond = await phone2.req('approval/respond', { pendingId: approval.pendingId, value: 'allowed-once' }, 20000);
  assertStep('r3/respond-submitted', respond && respond.submitted === true, 'approval/respond after reconnect returned ' + JSON.stringify(respond));
  const closed = await phone2.waitFor((frame) => frame.t === 'interaction/closed' && frame.pendingId === approval.pendingId, 25000).catch(() => undefined);
  assertStep('r3/settled-by-durable-evidence', closed !== undefined && closed.reason === 'settled', 'interaction/closed reason=' + (closed && closed.reason) + ' outcome=' + JSON.stringify(closed && closed.outcome));
  try { await collectUntil(() => sub2.frames, (frames) => turnEnded(frames), 120000); } catch { progress('r3: turn/end not observed within timeout'); }
  await phone2.unsubscribe(sub2);
  ctx.mobile = phone2;
  return { pendingId: approval.pendingId, redelivered, closedReason: closed && closed.reason };
});

scenario('r4', 'R4 approval arbitration: desktop-first -> durable outcome; mobile-first -> desktop cancel + settled', async (ctx) => {
  const mobile = ctx.mobile;
  const desktop = ctx.desktop;
  const sessionId = await createSession(mobile, 'r4');
  const sub = await mobile.subscribe(sessionId);

  // --- desktop answers first -------------------------------------------------
  const mobileMark = mobile.frames.length;
  const desktopMark = desktop.frames.length;
  await sendApprovalPrompt(mobile, sessionId, false);
  let approvalA;
  try {
    approvalA = await waitApprovalFrame(mobile, mobileMark, 120000);
  } catch {
    await sendApprovalPrompt(mobile, sessionId, true);
    approvalA = await waitApprovalFrame(mobile, mobileMark, 120000);
  }
  const waterfallA = await waitAfter(desktop, desktopMark, (frame) => frame.type === 'waterfall' && frame.event === 'approval/request', 30000, 'desktop approval waterfall');
  const debugA = await adminDebug();
  const liveA = (debugA.pending && debugA.pending.live ? debugA.pending.live : []).find((entry) => entry.pendingId === approvalA.pendingId);
  assertStep('r4/same-event-both-clients', liveA !== undefined && liveA.eventId === waterfallA.eventId, 'mobile pendingId=' + approvalA.pendingId + ' maps to eventId=' + (liveA && liveA.eventId) + '; desktop waterfall eventId=' + waterfallA.eventId);
  const desktopAnswerA = await desktop.answer(waterfallA.eventId, 'allowed-once');
  evidence('r4: desktop answered first', { eventId: waterfallA.eventId, desktopHttp: desktopAnswerA });
  const closedA = await mobile.waitFor((frame) => frame.t === 'interaction/closed' && frame.pendingId === approvalA.pendingId, 20000).catch(() => undefined);
  assertStep('r4/desktop-first-settled', closedA !== undefined && closedA.reason === 'settled', 'desktop answered first: mobile must get a durable settled, not a guessed outcome; reason=' + (closedA && closedA.reason));
  assertStep('r4/desktop-first-durable-value', closedA !== undefined && closedA.outcome && closedA.outcome.value === 'allowed-once', 'settled outcome=' + JSON.stringify(closedA && closedA.outcome));
  try { await collectUntil(() => sub.frames, (frames) => turnEnded(frames), 150000); } catch { progress('r4: first turn/end not observed'); }

  // --- mobile answers first --------------------------------------------------
  const desktopMark2 = desktop.frames.length;
  const mobileMark2 = mobile.frames.length;
  await sendApprovalPrompt(mobile, sessionId, false);
  let approvalB;
  try {
    approvalB = await waitApprovalFrame(mobile, mobileMark2, 120000);
  } catch {
    await sendApprovalPrompt(mobile, sessionId, true);
    approvalB = await waitApprovalFrame(mobile, mobileMark2, 120000);
  }
  const waterfallB = await waitAfter(desktop, desktopMark2, (frame) => frame.type === 'waterfall' && frame.event === 'approval/request', 30000, 'desktop second approval waterfall');
  const respondB = await mobile.req('approval/respond', { pendingId: approvalB.pendingId, value: 'allowed-once' }, 20000);
  assertStep('r4/mobile-first-submitted', respondB && respondB.submitted === true, 'mobile answered first: ' + JSON.stringify(respondB));
  const desktopCancel = await waitAfter(desktop, desktopMark2, (frame) => frame.type === 'cancel' && frame.eventId === waterfallB.eventId, 15000, 'desktop cancel frame').catch(() => undefined);
  assertStep('r4/desktop-receives-cancel', desktopCancel !== undefined, 'desktop owner received cancel for the winning eventId=' + waterfallB.eventId);
  const closedB = await mobile.waitFor((frame) => frame.t === 'interaction/closed' && frame.pendingId === approvalB.pendingId, 25000).catch(() => undefined);
  assertStep('r4/mobile-first-settled', closedB !== undefined && closedB.reason === 'settled' && closedB.outcome && closedB.outcome.value === 'allowed-once', 'mobile-first final outcome: reason=' + (closedB && closedB.reason) + ' outcome=' + JSON.stringify(closedB && closedB.outcome));
  const duplicate = await mobile.req('approval/respond', { pendingId: approvalB.pendingId, value: 'allowed-once' }, 15000).catch((error) => ({ error: error.code }));
  assertStep('r4/duplicate-idempotent', duplicate && duplicate.submitted === true && duplicate.duplicate === true, 'duplicate same-value answer: ' + JSON.stringify(duplicate));
  const conflict = await mobile.req('approval/respond', { pendingId: approvalB.pendingId, value: 'rejected' }, 15000).then(() => ({ ok: true }), (error) => ({ code: error.code }));
  assertStep('r4/different-value-conflict', conflict && conflict.code === 'interaction/conflict', 'different-value answer rejected: ' + JSON.stringify(conflict));

  const audit = approvalOf(sub);
  const asked = audit.filter((frame) => frame.event.type === 'approval/asked');
  const decided = audit.filter((frame) => frame.event.type === 'approval/decided');
  evidence('r4: durable approval audit events', { asked: asked.length, decided: decided.length, askedData: asked.map((frame) => frame.event.data), decidedData: decided.map((frame) => frame.event.data) });
  await mobile.unsubscribe(sub);
  return { eventIdA: waterfallA.eventId, eventIdB: waterfallB.eventId, closedAReason: closedA && closedA.reason, closedBReason: closedB && closedB.reason };
});

scenario('q1-open', 'q1 open question: waterfall answer -> durable settled, pending/list cleared', async (ctx) => {
  const mobile = ctx.mobile;
  const sessionId = await createSession(mobile, 'q1-open');
  const sub = await mobile.subscribe(sessionId);
  let mark = mobile.frames.length;
  await sendPrompt(mobile, sessionId, PROMPT_QUESTION_DEFAULT, newRequestId('q1-open'));
  let question;
  try {
    question = await waitQuestionFrame(mobile, mark, 120000);
  } catch {
    mark = mobile.frames.length;
    await sendPrompt(mobile, sessionId, PROMPT_QUESTION_DEFAULT_RETRY, newRequestId('q1-open-retry'));
    question = await waitQuestionFrame(mobile, mark, 120000);
  }
  evidence('q1-open: question/request', { pendingId: question.pendingId, callId: question.callId, phase: question.phase, answerPath: question.answerPath, questions: question.questions });
  assertStep('q1-open/frame', question.phase === 'open' && question.answerPath === 'waterfall' && typeof question.callId === 'string' && question.callId.length > 0, 'open watermark question with callId=' + question.callId);
  const respond = await mobile.req('question/respond', { pendingId: question.pendingId, answers: [{ id: 'q1', selected: ['A'] }] }, 20000);
  assertStep('q1-open/submitted', respond && respond.submitted === true, 'question/respond returned ' + JSON.stringify(respond));
  const closed = await mobile.waitFor((frame) => frame.t === 'interaction/closed' && frame.pendingId === question.pendingId, 30000).catch(() => undefined);
  assertStep('q1-open/settled', closed !== undefined && closed.reason === 'settled', 'question closed with reason=' + (closed && closed.reason));
  const answerValues = closed && closed.outcome && closed.outcome.value && Array.isArray(closed.outcome.value.answers) ? closed.outcome.value.answers : [];
  assertStep('q1-open/durable-answers', answerValues.length === 1 && answerValues[0].id === 'q1' && answerValues[0].selected[0] === 'A', 'settled outcome carries the durable answer batch: ' + JSON.stringify(answerValues));
  const pendingList = await mobile.req('pending/list', {});
  assertStep('q1-open/not-listed', !pendingList.items.some((item) => item.pendingId === question.pendingId), 'settled question no longer appears in pending/list (' + pendingList.items.length + ' items)');
  try { await collectUntil(() => sub.frames, (frames) => turnEnded(frames), 120000); } catch { progress('q1-open: turn/end not observed within timeout'); }
  await mobile.unsubscribe(sub);
  return { pendingId: question.pendingId, callId: question.callId, closedReason: closed.reason, answers: answerValues };
});

scenario('q1-continued', 'q1 timed question: open -> continued migration, answer via userQuestions.answer, durable settled', async (ctx) => {
  const mobile = ctx.mobile;
  const sessionId = await createSession(mobile, 'q1-continued');
  const sub = await mobile.subscribe(sessionId);
  let mark = mobile.frames.length;
  await sendPrompt(mobile, sessionId, PROMPT_QUESTION_TIMEOUT1, newRequestId('q1-continued'));
  let question;
  try {
    question = await waitQuestionFrame(mobile, mark, 120000);
  } catch {
    mark = mobile.frames.length;
    await sendPrompt(mobile, sessionId, PROMPT_QUESTION_TIMEOUT1_RETRY, newRequestId('q1-continued-retry'));
    question = await waitQuestionFrame(mobile, mark, 120000);
  }
  assertStep('q1-continued/frame-open', question.phase === 'open' && typeof question.callId === 'string', 'timed question opened with wait.callId=' + question.callId);
  const continued = await mobile.waitFor((frame) => frame.t === 'question/request' && frame.pendingId === question.pendingId && frame.phase === 'continued', 120000).catch(() => undefined);
  assertStep('q1-continued/migrated', continued !== undefined && continued.answerPath === 'answer', 'same pendingId migrated open -> continued after the 1s timed wait expired');
  const pendingList = await mobile.req('pending/list', {});
  const listed = pendingList.items.find((item) => item.pendingId === question.pendingId);
  assertStep('q1-continued/listed-as-continued', listed !== undefined && listed.phase === 'continued' && listed.answerPath === 'answer', 'pending/list reports phase=continued/answerPath=answer');
  const respond = await mobile.req('question/respond', { pendingId: question.pendingId, answers: [{ id: 'q1', selected: ['B'] }] }, 20000);
  assertStep('q1-continued/queued', respond && respond.submitted === true && (respond.settleState === 'queued' || respond.settleState === 'settled'), 'continued answer accepted: ' + JSON.stringify(respond));
  const closed = await mobile.waitFor((frame) => frame.t === 'interaction/closed' && frame.pendingId === question.pendingId, 40000).catch(() => undefined);
  assertStep('q1-continued/settled', closed !== undefined && closed.reason === 'settled', 'continued answer eventually settled from durable evidence; reason=' + (closed && closed.reason));
  const after = await mobile.req('pending/list', {});
  assertStep('q1-continued/not-listed', !after.items.some((item) => item.pendingId === question.pendingId), 'settled continued question removed from pending/list');
  try { await collectUntil(() => sub.frames, (frames) => turnEnded(frames), 120000); } catch { progress('q1-continued: turn/end not observed within timeout'); }
  await mobile.unsubscribe(sub);
  return { pendingId: question.pendingId, callId: question.callId, closedReason: closed.reason };
});

scenario('q1-nosub', 'q1 question without session subscription: projection polling settles it', async (ctx) => {
  const mobile = ctx.mobile;
  const sessionId = await createSession(mobile, 'q1-nosub');
  // Deliberately no session/subscribe: the bridge must settle from userQuestions projection polling.
  let mark = mobile.frames.length;
  await sendPrompt(mobile, sessionId, PROMPT_QUESTION_TIMEOUT1, newRequestId('q1-nosub'));
  let question;
  try {
    question = await waitQuestionFrame(mobile, mark, 120000);
  } catch {
    mark = mobile.frames.length;
    await sendPrompt(mobile, sessionId, PROMPT_QUESTION_TIMEOUT1_RETRY, newRequestId('q1-nosub-retry'));
    question = await waitQuestionFrame(mobile, mark, 120000);
  }
  assertStep('q1-nosub/frame', question.phase === 'open' && typeof question.callId === 'string', 'question opened without any subscription');
  let continuedItem;
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    const list = await mobile.req('pending/list', {});
    continuedItem = list.items.find((item) => item.pendingId === question.pendingId);
    if (continuedItem !== undefined && continuedItem.phase === 'continued') break;
    await sleep(300);
  }
  assertStep('q1-nosub/projection-migration', continuedItem !== undefined && continuedItem.phase === 'continued', 'bridge projection polling migrated open -> continued without session events (phase=' + (continuedItem && continuedItem.phase) + ')');
  const respond = await mobile.req('question/respond', { pendingId: question.pendingId, answers: [{ id: 'q1', selected: ['B'] }] }, 20000);
  assertStep('q1-nosub/queued', respond && respond.submitted === true, 'continued answer without subscription: ' + JSON.stringify(respond));
  const closed = await mobile.waitFor((frame) => frame.t === 'interaction/closed' && frame.pendingId === question.pendingId, 60000).catch(() => undefined);
  assertStep('q1-nosub/projection-settled', closed !== undefined && closed.reason === 'settled', 'bridge projection polling settled the continued answer without session events; reason=' + (closed && closed.reason));
  const finalList = await mobile.req('pending/list', {});
  assertStep('q1-nosub/not-listed', !finalList.items.some((item) => item.pendingId === question.pendingId), 'settled question removed from pending/list');
  return { pendingId: question.pendingId, closedReason: closed.reason };
});

scenario('pair-race', 'concurrent pairing: 8 same-device claims -> one binding/certificate; two devices -> one winner', async (ctx) => {
  const adminInfo = await adminJson('/info');
  const issued = await adminJson('/pair/new');
  const device = await generateEd25519Identity();
  const deviceId = await deriveDeviceId(device.publicKey);
  const responses = await Promise.all(Array.from({ length: 8 }, () => claimWithDevice(adminInfo, device, issued)));
  const successes = responses.filter((response) => response.status === 200 && response.json && response.json.certificate);
  assertStep('pair-race/same-device-all-succeed', successes.length === 8, '8 concurrent same-device claims: HTTP 200 count=' + successes.length + ' statuses=' + JSON.stringify(responses.map((response) => response.status)));
  const bindingIds = new Set(successes.map((response) => response.json.binding.bindingId));
  const signatures = new Set(successes.map((response) => response.json.certificate.sig.sig));
  assertStep('pair-race/same-device-one-binding', bindingIds.size === 1, 'all responses returned one bindingId (' + [...bindingIds].join(',') + ')');
  assertStep('pair-race/same-device-one-certificate', signatures.size === 1, 'all responses returned the same certificate signature');
  const bindingsAfterSame = await adminBindings();
  const deviceBindings = bindingsAfterSame.items.filter((item) => item.deviceId === deviceId);
  assertStep('pair-race/store-one-binding', deviceBindings.length === 1, 'admin/bindings shows exactly one binding for the device (got ' + deviceBindings.length + ')');

  const issued2 = await adminJson('/pair/new');
  const deviceA = await generateEd25519Identity();
  const deviceB = await generateEd25519Identity();
  const [responseA, responseB] = await Promise.all([claimWithDevice(adminInfo, deviceA, issued2), claimWithDevice(adminInfo, deviceB, issued2)]);
  const winnerCount = [responseA, responseB].filter((response) => response.status === 200).length;
  const loser = responseA.status === 200 ? responseB : responseA;
  const loserCode = loser.json && loser.json.error ? loser.json.error.code : undefined;
  assertStep('pair-race/different-devices-one-winner', winnerCount === 1, 'two devices racing one code: winners=' + winnerCount + '; loser HTTP=' + loser.status + ' code=' + loserCode);
  const bindingsAfterRace = await adminBindings();
  const winnerDeviceId = responseA.status === 200 ? await deriveDeviceId(deviceA.publicKey) : await deriveDeviceId(deviceB.publicKey);
  const winnerBindings = bindingsAfterRace.items.filter((item) => item.deviceId === winnerDeviceId);
  assertStep('pair-race/different-devices-one-binding', winnerBindings.length === 1, 'the winning device has exactly one binding');
  return { sameDeviceResponses: responses.length, bindingId: [...bindingIds][0], differentDeviceLoser: loserCode ?? loser.status };
});

scenario('multi-device', 'multi-device pending: broadcast to two phones, one answer settles both; revoke notifies only that device', async (ctx) => {
  const mobileA = ctx.mobile;
  const adminInfo = await adminJson('/info');
  const second = await pairDevice(adminInfo);
  const phoneB = new MobileClient(second, 'phone-B');
  await phoneB.connect();
  const sessionId = await createSession(mobileA, 'multi-device');
  const subA = await mobileA.subscribe(sessionId);
  const subB = await phoneB.subscribe(sessionId);
  let markA = mobileA.frames.length;
  let markB = phoneB.frames.length;
  await sendApprovalPrompt(mobileA, sessionId, false);
  let approval;
  try {
    approval = await waitApprovalFrame(mobileA, markA, 120000);
  } catch {
    markA = mobileA.frames.length;
    markB = phoneB.frames.length;
    await sendApprovalPrompt(mobileA, sessionId, true);
    approval = await waitApprovalFrame(mobileA, markA, 120000);
  }
  const frameB = await waitAfter(phoneB, markB, (frame) => frame.t === 'approval/request' && frame.pendingId === approval.pendingId, 15000, 'phone-B approval').catch(() => undefined);
  assertStep('multi-device/broadcast-to-both', frameB !== undefined, 'same pendingId broadcast to both online devices');
  const answered = await phoneB.req('approval/respond', { pendingId: approval.pendingId, value: 'allowed-once' }, 20000);
  assertStep('multi-device/one-answer-submitted', answered && answered.submitted === true, 'phone-B answer submitted: ' + JSON.stringify(answered));
  const closedA = await mobileA.waitFor((frame) => frame.t === 'interaction/closed' && frame.pendingId === approval.pendingId, 25000).catch(() => undefined);
  const closedB = await phoneB.waitFor((frame) => frame.t === 'interaction/closed' && frame.pendingId === approval.pendingId, 25000).catch(() => undefined);
  assertStep('multi-device/both-settled', closedA !== undefined && closedA.reason === 'settled' && closedB !== undefined && closedB.reason === 'settled', 'both devices see the durable settled outcome (A=' + (closedA && closedA.reason) + ', B=' + (closedB && closedB.reason) + ')');

  // Second pending: revoke B (keep sockets open for the check) -> only B gets interaction/closed revoked; A can still answer.
  markA = mobileA.frames.length;
  markB = phoneB.frames.length;
  await sendApprovalPrompt(mobileA, sessionId, false);
  let approval2;
  try {
    approval2 = await waitApprovalFrame(mobileA, markA, 120000);
  } catch {
    markA = mobileA.frames.length;
    markB = phoneB.frames.length;
    await sendApprovalPrompt(mobileA, sessionId, true);
    approval2 = await waitApprovalFrame(mobileA, markA, 120000);
  }
  await waitAfter(phoneB, markB, (frame) => frame.t === 'approval/request' && frame.pendingId === approval2.pendingId, 15000, 'phone-B second approval').catch(() => undefined);
  await adminPost('/revoke', { bindingId: second.certificate.bindingId, closeConnections: false });
  const revokedNotice = await waitAfter(phoneB, markB, (frame) => frame.t === 'interaction/closed' && frame.pendingId === approval2.pendingId, 15000, 'phone-B revoked notice').catch(() => undefined);
  assertStep('multi-device/revoked-device-notified', revokedNotice !== undefined && revokedNotice.reason === 'revoked', 'revoked device got interaction/closed revoked for its pending');
  const listA = await mobileA.req('pending/list', {});
  assertStep('multi-device/pending-kept-for-other-device', listA.items.some((item) => item.pendingId === approval2.pendingId), 'pending stays live for the other device');
  const perRequest = await phoneB.req('session/list', {}, 15000).then((value) => ({ ok: true, value }), (error) => ({ code: error.code }));
  assertStep('multi-device/revoked-per-request', perRequest.code === 'auth/binding-revoked', 'revoked device request rejected before execution: ' + JSON.stringify(perRequest.code));
  const closedB2 = await waitSocketClosed(phoneB, 10000);
  assertStep('multi-device/revoked-socket-closed', closedB2 !== undefined && closedB2.code === 4001, 'revoked socket closed with 4001: ' + JSON.stringify(closedB2));
  const answeredByA = await mobileA.req('approval/respond', { pendingId: approval2.pendingId, value: 'allowed-once' }, 20000);
  assertStep('multi-device/other-device-can-answer', answeredByA && answeredByA.submitted === true, 'device A answered the pending the revoked device lost');
  const closedA2 = await mobileA.waitFor((frame) => frame.t === 'interaction/closed' && frame.pendingId === approval2.pendingId, 25000).catch(() => undefined);
  assertStep('multi-device/other-device-settled', closedA2 !== undefined && closedA2.reason === 'settled', 'device A got the durable settled outcome');
  await mobileA.unsubscribe(subA);
  await phoneB.unsubscribe(subB).catch(() => undefined);
  phoneB.close();
  return { firstPending: approval.pendingId, secondPending: approval2.pendingId };
});

scenario('device-revoke', 'device-level revocation: all bindings revoked, active WS closed, reconnect rejected', async (ctx) => {
  const mobile = ctx.mobile;
  const adminInfo = await adminJson('/info');
  const device = await pairDevice(adminInfo);
  const phone = new MobileClient(device, 'phone-device');
  await phone.connect();
  const before = await adminBindings();
  const beforeBinding = before.items.find((item) => item.bindingId === device.certificate.bindingId);
  assertStep('device-revoke/binding-before', beforeBinding !== undefined && beforeBinding.revokedAt === null, 'device binding live before revoke');
  const mark = phone.frames.length;
  await adminPost('/revoke', { deviceId: device.deviceId });
  const revokedFrame = await waitAfter(phone, mark, (frame) => frame.t === 'binding/revoked', 10000, 'device binding/revoked').catch(() => undefined);
  assertStep('device-revoke/frame', revokedFrame !== undefined && revokedFrame.reason === 'device-revoked' && revokedFrame.authEpoch === beforeBinding.authEpoch + 1, 'device-level binding/revoked carries reason+authEpoch: ' + JSON.stringify(revokedFrame));
  const closed = await waitSocketClosed(phone, 10000);
  assertStep('device-revoke/closed', closed !== undefined && closed.code === 4001, 'device revoked socket closed 4001: ' + JSON.stringify(closed));
  const reconnectError = await new MobileClient(device, 'phone-device-2').connect().then(() => undefined, (error) => error);
  assertStep('device-revoke/reconnect', reconnectError !== undefined && reconnectError.code === 'auth/binding-revoked', 'reconnect rejected with auth/binding-revoked');
  const after = await adminBindings();
  const afterBinding = after.items.find((item) => item.bindingId === device.certificate.bindingId);
  assertStep('device-revoke/record', afterBinding !== undefined && afterBinding.revokedAt !== null && afterBinding.authEpoch === beforeBinding.authEpoch + 1, 'binding record revoked with incremented epoch');
  const otherList = await mobile.req('session/list', {}, 20000);
  assertStep('device-revoke/other-device', otherList && Array.isArray(otherList.items), 'the primary device is unaffected');
  phone.close();
  return { bindingId: device.certificate.bindingId, deviceId: device.deviceId, closeCode: closed && closed.code };
});

scenario('r6', 'R6 LAN revocation: protocol §8.5 P1 conditions 1-5 (+ client behavior note)', async (ctx) => {
  const mobile = ctx.mobile;
  const adminInfo = await adminJson('/info');
  const second = await pairDevice(adminInfo);
  const phoneB = new MobileClient(second, 'phone-B');
  await phoneB.connect();
  const sessionId = await createSession(mobile, 'r6');
  const sub = await mobile.subscribe(sessionId);
  let markA = mobile.frames.length;
  await sendApprovalPrompt(mobile, sessionId, false);
  let approval;
  try {
    approval = await waitApprovalFrame(mobile, markA, 120000);
  } catch {
    markA = mobile.frames.length;
    await sendApprovalPrompt(mobile, sessionId, true);
    approval = await waitApprovalFrame(mobile, markA, 120000);
  }

  // §8.5 #1: record is live before revocation.
  const before = await adminBindings();
  const beforeBinding = before.items.find((item) => item.bindingId === second.certificate.bindingId);
  assertStep('r6/binding-live-before', beforeBinding !== undefined && beforeBinding.revokedAt === null && beforeBinding.authEpoch === 1, 'binding before revoke: ' + JSON.stringify(beforeBinding));

  // Revoke B without closing its socket (diagnostic flag) to exercise #4/#5 deterministically.
  const markB = phoneB.frames.length;
  const revoked = await adminPost('/revoke', { bindingId: second.certificate.bindingId, closeConnections: false });
  evidence('r6: revoke response', revoked);
  const revokedFrame = await waitAfter(phoneB, markB, (frame) => frame.t === 'binding/revoked', 10000, 'binding/revoked').catch(() => undefined);
  assertStep('r6/binding-revoked-frame', revokedFrame !== undefined && revokedFrame.bindingId === second.certificate.bindingId, 'revoked phone received binding/revoked');
  assertStep('r6/frame-auth-epoch', revokedFrame !== undefined && revokedFrame.authEpoch === beforeBinding.authEpoch + 1, 'binding/revoked carries the new authEpoch=' + (revokedFrame && revokedFrame.authEpoch) + ' (was ' + beforeBinding.authEpoch + ')');

  // §8.5 #4 and #5: a still-open revoked socket cannot execute anything; an
  // interaction answer returns interaction/revoked, other reqs get auth/binding-revoked.
  const answerAfterRevoke = await phoneB.req('approval/respond', { pendingId: approval.pendingId, value: 'allowed-once' }, 15000).then((value) => ({ ok: true, value }), (error) => ({ code: error.code }));
  assertStep('r6/revoked-answer-interaction-revoked', answerAfterRevoke.code === 'interaction/revoked', 'answer attempt after revocation: ' + JSON.stringify(answerAfterRevoke));
  const closedByPerRequest = await waitSocketClosed(phoneB, 10000);
  assertStep('r6/per-request-check-closes', closedByPerRequest !== undefined && closedByPerRequest.code === 4001, 'revoked still-open socket was closed by the per-request check: ' + JSON.stringify(closedByPerRequest));

  // §8.5 #2: reconnect is rejected with auth/binding-revoked.
  const phoneB2 = new MobileClient(second, 'phone-B2');
  const reconnectError = await phoneB2.connect().then(() => undefined, (error) => error);
  assertStep('r6/reconnect-rejected', reconnectError !== undefined && reconnectError.code === 'auth/binding-revoked', 'reconnect error code=' + (reconnectError && reconnectError.code));

  // §8.5 #1: the record reflects revocation + incremented epoch.
  const after = await adminBindings();
  const afterBinding = after.items.find((item) => item.bindingId === second.certificate.bindingId);
  assertStep('r6/binding-record-updated', afterBinding !== undefined && afterBinding.revokedAt !== null && afterBinding.authEpoch === beforeBinding.authEpoch + 1, 'binding after revoke: ' + JSON.stringify(afterBinding));

  // §8.5 #3 + #5: a second device with a live pending gets the pending revoked
  // notice and a proactive 4001 close; the pending stays valid for other devices.
  const third = await pairDevice(adminInfo);
  const phoneC = new MobileClient(third, 'phone-C');
  await phoneC.connect();
  const frameC = await phoneC.waitFor((frame) => frame.t === 'approval/request' && frame.pendingId === approval.pendingId, 15000, 'phone-C pending snapshot').catch(() => undefined);
  assertStep('r6/pending-delivered-to-C', frameC !== undefined, 'second device received the live pending on connect');
  const markC = phoneC.frames.length;
  await adminPost('/revoke', { bindingId: third.certificate.bindingId });
  const noticeC = await waitAfter(phoneC, markC, (frame) => frame.t === 'interaction/closed' && frame.pendingId === approval.pendingId, 10000, 'phone-C revoked notice').catch(() => undefined);
  assertStep('r6/pending-revoked-notice', noticeC !== undefined && noticeC.reason === 'revoked', 'revoked device received interaction/closed revoked for its pending');
  const closeC = await waitSocketClosed(phoneC, 10000);
  assertStep('r6/revoked-socket-closed-4001', closeC !== undefined && closeC.code === 4001, 'proactive close of the revoked socket: ' + JSON.stringify(closeC));

  // Other devices keep their pending and can still answer/settle.
  const listA = await mobile.req('pending/list', {});
  assertStep('r6/other-device-pending-kept', listA.items.some((item) => item.pendingId === approval.pendingId), 'pending remains for device A');
  const answerA = await mobile.req('approval/respond', { pendingId: approval.pendingId, value: 'allowed-once' }, 20000);
  assertStep('r6/other-device-answer', answerA && answerA.submitted === true, 'device A answer submitted');
  const closedA = await mobile.waitFor((frame) => frame.t === 'interaction/closed' && frame.pendingId === approval.pendingId, 25000).catch(() => undefined);
  assertStep('r6/other-device-settled', closedA !== undefined && closedA.reason === 'settled', 'device A got the durable settled outcome');

  const evidenceTable = {
    condition1_record_revoked_epoch_incremented: { revokedAt: afterBinding && afterBinding.revokedAt, authEpoch: afterBinding && afterBinding.authEpoch },
    condition2_reconnect_rejected: reconnectError && reconnectError.code,
    condition3_active_ws_closed: closeC,
    condition4_per_request_denied: { answerCode: answerAfterRevoke.code, socketCode: closedByPerRequest && closedByPerRequest.code },
    condition5_pending_revoked: { notice: noticeC && noticeC.reason, answerAfterRevoke: answerAfterRevoke.code },
    tailnetHost: OPT.tailnetHost,
    condition8_client_behavior: 'simulated phone received binding/revoked + 4001 and did not auto-reconnect; App-side credential clearing is P2',
  };
  evidence('r6: protocol §8.5 P1 evidence table', evidenceTable);
  await mobile.unsubscribe(sub);
  phoneB.close();
  phoneB2.close();
  phoneC.close();
  return evidenceTable;
});

scenario('r9', 'R9 workspace grouping: list/default/grouped create/mutual exclusion/ungrouped escape', async (ctx) => {
  const mobile = ctx.mobile;
  const info = await mobile.req('host/info', {});
  const caps = Array.isArray(info.caps) ? info.caps : [];
  assertStep('r9/cap-advertised', caps.includes('workspace/list'), 'host/info advertises workspace/list (host composes a workspace controller)', { caps });

  const list = await mobile.req('workspace/list', {}, 20000);
  assertStep('r9/list-shape', list && Array.isArray(list.items) && Array.isArray(list.archivedSessionIds), 'workspace/list returns items + archivedSessionIds', {
    itemCount: list && list.items ? list.items.length : null,
  });
  const defaultId = list && list.defaultWorkspaceId;
  assertStep('r9/default-configured', typeof defaultId === 'string' && defaultId.length > 0, 'bridge-configured default workspace is reported', { defaultId });
  const defaultRow = list && defaultId !== undefined ? list.items.find((item) => item.workspaceId === defaultId) : undefined;
  assertStep('r9/default-registered', defaultRow !== undefined, 'the default workspace is registered in the registry', {
    title: defaultRow && defaultRow.title,
    path: defaultRow && defaultRow.path,
  });

  // Creating WITHOUT any location must join the configured default, not Ungrouped.
  const created = await mobile.req('session/create', {}, 60000);
  assertStep('r9/create-joins-default', created.workspaceId === defaultId, 'session/create with no workspace joins the configured default', {
    sessionId: created.sessionId,
    workspaceId: created.workspaceId,
    defaultId,
  });

  // The session list must agree with the create response (bridge-derived id).
  const sessions = await mobile.req('session/list', {});
  const row = sessions.items.find((item) => item.sessionId === created.sessionId);
  assertStep('r9/list-carries-workspace', row !== undefined && row.workspaceId === defaultId, 'session/list carries the derived workspaceId', {
    workspaceId: row && row.workspaceId,
  });

  // workspaceId and cwd are mutually exclusive (§5.9.1) and rejected locally.
  let exclusivityCode;
  try {
    await mobile.req('session/create', { workspaceId: defaultId, cwd: WORKSPACE }, 20000);
  } catch (error) {
    exclusivityCode = error && error.code;
  }
  assertStep('r9/mutual-exclusion', exclusivityCode === 'protocol/args-invalid', 'workspaceId + cwd rejected as protocol/args-invalid', { code: exclusivityCode });

  // An unknown Workspace surfaces the dedicated error, not a generic failure.
  let notFoundCode;
  try {
    await mobile.req('session/create', { workspaceId: 'workspace-does-not-exist' }, 20000);
  } catch (error) {
    notFoundCode = error && error.code;
  }
  assertStep('r9/unknown-workspace', notFoundCode === 'workspace/not-found', 'unknown workspaceId maps to workspace/not-found', { code: notFoundCode });

  // The explicit Ungrouped escape hatch still works (§5.9.2 step 2).
  const ungrouped = await mobile.req('session/create', { allowUngrouped: true }, 60000);
  assertStep('r9/ungrouped-escape', ungrouped.workspaceId === undefined, 'allowUngrouped creates a session with no workspace', {
    sessionId: ungrouped.sessionId,
    workspaceId: ungrouped.workspaceId ?? null,
  });

  // Counts in workspace/list must match the visible sessions (same filter).
  const after = await mobile.req('workspace/list', {}, 20000);
  const afterDefault = after.items.find((item) => item.workspaceId === defaultId);
  const visibleInDefault = after.items.length > 0
    ? (await mobile.req('session/list', {})).items.filter((item) => item.workspaceId === defaultId).length
    : 0;
  assertStep('r9/counts-match', afterDefault !== undefined && afterDefault.sessionCount === visibleInDefault, 'workspace/list sessionCount equals the visible grouped sessions', {
    sessionCount: afterDefault && afterDefault.sessionCount,
    visibleInDefault,
  });

  return { defaultId, createdSession: created.sessionId };
});

scenario('r5', 'R5 DSH restart: hostBootId changes, persisted identity survives, stale pending ids invalid', async (ctx) => {
  const mobile = ctx.mobile;
  const sessionId = await createSession(mobile, 'r5');
  const sub = await mobile.subscribe(sessionId);
  const mark = mobile.frames.length;
  await sendApprovalPrompt(mobile, sessionId, false);
  let approval;
  try {
    approval = await waitApprovalFrame(mobile, mark, 120000);
  } catch {
    await sendApprovalPrompt(mobile, sessionId, true);
    approval = await waitApprovalFrame(mobile, mark, 120000);
  }
  const oldBootId = mobile.helloOk.hostBootId;
  const oldTlsFp = ctx.adminInfo.tlsFp;
  evidence('r5: pending before DSH restart', { pendingId: approval.pendingId, sessionId, oldBootId });
  mobile.close();
  await ctx.dsh.kill();
  await sleep(800);
  const dsh2 = await DshProcess.launch('restart');
  ctx.dsh = dsh2;
  const adminInfo2 = await waitAdminReady(60000);
  assertStep('r5/tls-identity-persisted', adminInfo2.tlsFp === oldTlsFp, 'TLS pin persisted across restart (tlsFp unchanged)');
  const phone2 = new MobileClient(ctx.pairingState, 'phone-A5');
  await phone2.connect();
  ctx.mobile = phone2;
  assertStep('r5/host-boot-id-rotated', phone2.helloOk.hostBootId !== oldBootId, 'hostBootId changed across DSH restart');
  const pendingList = await phone2.req('pending/list', {});
  const stale = pendingList.items.some((item) => item.pendingId === approval.pendingId);
  assertStep('r5/stale-pending-absent', stale === false, 'old pendingId is gone after DSH restart (' + pendingList.items.length + ' items)');
  const staleAnswer = await phone2.req('approval/respond', { pendingId: approval.pendingId, value: 'allowed-once' }, 15000).then(() => ({ ok: true }), (error) => ({ code: error.code }));
  assertStep('r5/stale-answer-invalid', staleAnswer && staleAnswer.code === 'interaction/unknown-pending', 'answering the pre-restart pendingId failed with ' + JSON.stringify(staleAnswer));
  const list = await phone2.req('session/list', {});
  assertStep('r5/sessions-usable', list && Array.isArray(list.items), 'session/list works against the restarted DSH');
  await phone2.unsubscribe(sub).catch(() => undefined);
  ctx.mobile = phone2;
  return { oldBootId, newBootId: phone2.helloOk.hostBootId, oldPending: approval.pendingId };
});

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
async function main() {
  progress('bridge-probe starting; dsh port=' + OPT.port + ' bridge=' + OPT.bridgePort + ' admin=' + OPT.adminPort);
  writePatchFile();
  const result = { startedAt: nowIso(), scenarios: null, steps: STEPS, cleanup: null, ok: false };
  let dsh;
  let mobile;
  let desktop;
  let ctx;
  try {
    dsh = await DshProcess.launch('main');
    const adminInfo = await waitAdminReady(90000);
    evidence('bridge admin info', { host: adminInfo.host, wsUrl: adminInfo.wsUrl, tlsFp: adminInfo.tlsFp, caps: adminInfo.caps });
    const pairingState = await pairDevice(adminInfo);
    mobile = new MobileClient(pairingState, 'phone-A');
    const helloOk = await mobile.connect();
    desktop = new DesktopOwner(dsh.httpBase, dsh.tokenUrl, 'desktop-like');
    await desktop.connect();
    ctx = { dsh, mobile, desktop, pairingState, adminInfo };
    const requested = OPT.only === 'all' ? SCENARIOS.map((entry) => entry.id) : OPT.only.split(',').map((id) => id.trim());
    for (const entry of SCENARIOS) {
      if (!requested.includes(entry.id)) {
        entry.status = 'skip';
        continue;
      }
      progress('=== scenario ' + entry.id + ' start ===');
      try {
        const detail = await entry.fn(ctx);
        entry.status = 'pass';
        entry.detail = detail;
        progress('=== scenario ' + entry.id + ' PASS ===');
      } catch (error) {
        entry.status = 'fail';
        entry.error = String(error && error.stack ? error.stack : error).slice(0, 4000);
        progress('=== scenario ' + entry.id + ' FAIL: ' + String(error && error.message ? error.message : error) + ' ===');
      }
    }
    result.scenarios = SCENARIOS.map((entry) => ({ id: entry.id, name: entry.name, status: entry.status, error: entry.error, detail: entry.detail }));
    result.ok = SCENARIOS.filter((entry) => entry.status !== 'skip').every((entry) => entry.status === 'pass');
    evidence('dsh stdout tail', dsh.stdout.slice(-2500));
    if (dsh.stderr.trim() !== '') evidence('dsh stderr tail', dsh.stderr.slice(-2500));
  } catch (error) {
    result.error = String(error && error.stack ? error.stack : error).slice(0, 6000);
    progress('FATAL: ' + String(error && error.message ? error.message : error));
  } finally {
    try { mobile && mobile.close(); } catch {}
    try { desktop && desktop.close(); } catch {}
    let cleanup = { skipped: OPT.keep };
    if (!OPT.keep) {
      const activeDsh = (ctx && ctx.dsh) || dsh;
      if (activeDsh) {
        const killing = await activeDsh.kill();
        cleanup.dshKilled = killing;
      }
      cleanup.port3999Closed = await waitPortClosed(OPT.port, 30000);
      cleanup.bridgePortClosed = await waitPortClosed(OPT.bridgePort, 15000, OPT.tailnetHost);
      cleanup.adminPortClosed = await waitPortClosed(OPT.adminPort, 15000);
    }
    result.cleanup = cleanup;
    progress('cleanup: ' + JSON.stringify(cleanup));
    result.finishedAt = nowIso();
    writeFileSync(RESULT_PATH, JSON.stringify(result, null, 2));
    console.log('');
    console.log('scenario matrix:');
    for (const entry of SCENARIOS) console.log('  ' + entry.id + '  ' + entry.status.toUpperCase() + (entry.error ? '  ' + entry.error.split('\n')[0] : ''));
    const failed = SCENARIOS.filter((entry) => entry.status === 'fail').length;
    console.log('result: ' + (result.ok ? 'PASS' : 'FAIL') + ' (failed=' + failed + ')');
    console.log('evidence: ' + EVIDENCE_PATH);
    console.log('result.json: ' + RESULT_PATH);
    if (!result.ok) process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error('bridge-probe crashed:', error);
  process.exitCode = 1;
});
