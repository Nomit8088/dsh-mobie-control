#!/usr/bin/env node
/**
 * DSH mobile — P1 LAN TLS + SPKI pinning verification lab (real run, no mocks).
 *
 * Verifies, against real Node 24 TLS sockets and a real ws WebSocketServer:
 *   1. selfsigned@5.5.0 certificate: CN=DSH Mobile Bridge, SAN = 127.0.0.1 + LAN
 *      IPv4 + localhost + ::1, 365 days, persisted as PEM in .tmp/tls-lab/
 *   2. canonical pin = base64url(sha256(SPKI DER)): host side (PEM) and client
 *      side (peer certificate from the live handshake) derive the same value
 *   3. HTTPS server + WebSocketServer on /api/mobile; ws client with
 *      (a) manual SPKI pin -> success + app ping/pong + protocol ping/pong
 *      (b) wrong pin     -> failure, exact Node/ws error shape recorded
 *      (c) ca = pinned cert + rejectUnauthorized:true comparison
 *   4. TLS 1.2+ evidence (negotiated version/cipher) and certificate rotation
 *      (new key -> new pin -> old pin rejected)
 *   5. cleanup: servers closed, sockets destroyed, port free
 *
 * Usage:
 *   node tools/tls-lab/lab.mjs [--port 3996] [--json]
 *
 * Exit code 0 = every required check passed; 1 = a check failed.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';
import {
  CERT_DIR,
  LAB_PORT,
  REPO_ROOT,
  certFacts,
  createPinnedConnection,
  decodePin,
  ensureCertificate,
  errorShape,
  fingerprintFromPeerCertRaw,
  lanIPv4Addresses,
  once,
  pinsEqual,
} from './lib.mjs';

const args = process.argv.slice(2);
const PORT = (() => {
  const at = args.indexOf('--port');
  return at >= 0 ? Number(args[at + 1]) : LAB_PORT;
})();
const JSON_ONLY = args.includes('--json');
const HOST = '0.0.0.0';

const checks = [];
const startedAt = new Date().toISOString();
const log = (...parts) => { if (!JSON_ONLY) console.log(...parts); };

function recordCheck({ id, title, pass, skipped = false, ms = null, evidence = null, expected = null }) {
  const entry = { id, title, pass: Boolean(pass), skipped, ms, expected, evidence };
  checks.push(entry);
  const icon = skipped ? 'SKIP' : pass ? 'PASS' : 'FAIL';
  log('[' + icon + '] ' + id + ' — ' + title + (ms !== null ? ' (' + ms + ' ms)' : ''));
  if (evidence !== null && !JSON_ONLY) {
    const text = JSON.stringify(evidence);
    log('       evidence: ' + (text.length > 1400 ? text.slice(0, 1400) + '…' : text));
  }
  return entry;
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

// ── ws client helpers ───────────────────────────────────────────────────────
function connectWs(url, options = {}, { timeoutMs = 6000 } = {}) {
  return new Promise((resolve) => {
    const startedMs = Date.now();
    const events = [];
    let settled = false;
    let ws = null;
    let timer = null;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // let a pending close/error event land before resolving
      setTimeout(() => {
        resolve({
          ok: Boolean(outcome.ok),
          ms: Date.now() - startedMs,
          timedOut: Boolean(outcome.timedOut),
          error: outcome.error ?? null,
          events,
          ws,
        });
      }, 150);
    };
    try {
      ws = new WebSocket(url, options);
    } catch (error) {
      resolve({ ok: false, ms: 0, error, events, ws: null });
      return;
    }
    timer = setTimeout(() => {
      try { ws.terminate(); } catch { /* ignore */ }
      finish({ ok: false, timedOut: true, error: new Error('connect timeout after ' + timeoutMs + 'ms') });
    }, timeoutMs);
    ws.on('open', () => finish({ ok: true }));
    ws.on('error', (error) => finish({ ok: false, error }));
    ws.on('close', (code, reason) => events.push({ event: 'close', code, reason: reason.toString() }));
    ws.on('unexpected-response', (req, res) => events.push({ event: 'unexpected-response', statusCode: res.statusCode }));
  });
}

async function closeWs(ws) {
  if (!ws) return;
  try {
    if (ws.readyState === WebSocket.OPEN) {
      ws.close(1000, 'lab done');
      await Promise.race([new Promise((resolve) => ws.once('close', resolve)), sleep(2000)]);
    } else if (ws.readyState !== WebSocket.CLOSED) {
      ws.terminate();
    }
  } catch { /* ignore */ }
}

/** Application-level ping/pong frame (mobile/v1 §2.5 style). */
async function appPing(ws, id = 'c_1') {
  const t0 = Date.now();
  ws.send(JSON.stringify({ t: 'ping', id, ts: Date.now() }));
  const [raw] = await once(ws, 'message', 3000);
  return { roundTripMs: Date.now() - t0, frame: JSON.parse(raw.toString()) };
}

/** WebSocket protocol-level ping/pong (ws ping() / pong event). */
async function protocolPing(ws) {
  const t0 = Date.now();
  const payload = crypto.randomBytes(6).toString('hex');
  const pong = new Promise((resolve) => ws.once('pong', (data) => resolve(data)));
  ws.ping(payload);
  const data = await pong;
  return {
    roundTripMs: Date.now() - t0,
    sentPayloadHex: Buffer.from(payload).toString('hex'),
    pongPayloadHex: Buffer.isBuffer(data) ? data.toString('hex') : String(data),
  };
}

/** TLS facts from the client side of the live socket (uses private ws._socket: lab only). */
function clientTlsFacts(ws) {
  const socket = ws._socket;
  const peer = socket.getPeerCertificate(true);
  const derived = fingerprintFromPeerCertRaw(peer.raw);
  let pinViaX509Api = null;
  if (typeof socket.getPeerX509Certificate === 'function') {
    const x509 = socket.getPeerX509Certificate();
    if (x509) {
      pinViaX509Api = crypto.createHash('sha256')
        .update(Buffer.from(x509.publicKey.export({ type: 'spki', format: 'der' })))
        .digest('base64url');
    }
  }
  return {
    protocol: socket.getProtocol(),
    cipher: socket.getCipher(),
    authorized: socket.authorized,
    authorizationError: socket.authorizationError ?? null,
    servername: socket.servername ?? null,
    sessionReused: socket.isSessionReused(),
    peerSubject: derived.subject,
    peerSubjectAltName: derived.subjectAltName,
    peerCertDerSha256: derived.certDerSha256Base64url,
    peerPin: derived.spkiSha256Base64url,
    pinViaX509Api,
  };
}

// ── bridge-side server (reusable snippet) ───────────────────────────────────
async function startBridgeServer({ port, certPem, keyPem, label }) {
  const sockets = new Set();
  const stats = {
    label,
    tcpConnections: 0,
    tlsSecureConnections: 0,
    wsConnections: 0,
    wsAppPings: 0,
    tlsClientErrors: [],
    tlsSessions: [],
    httpRequests: [],
  };
  const httpsServer = https.createServer(
    { key: keyPem, cert: certPem, minVersion: 'TLSv1.2' },
    (req, res) => {
      stats.httpRequests.push({ method: req.method, url: req.url });
      if (req.url === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, service: 'dsh-mobile-bridge-tls-lab' }));
        return;
      }
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
    },
  );
  httpsServer.on('connection', (socket) => {
    stats.tcpConnections += 1;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  httpsServer.on('secureConnection', (socket) => {
    stats.tlsSecureConnections += 1;
    stats.tlsSessions.push({ protocol: socket.getProtocol(), cipher: socket.getCipher(), servername: socket.servername ?? null });
  });
  httpsServer.on('tlsClientError', (err, socket) => {
    stats.tlsClientErrors.push({ code: err.code ?? null, message: err.message });
  });

  const wss = new WebSocketServer({ server: httpsServer, path: '/api/mobile' });
  wss.on('connection', (ws, req) => {
    stats.wsConnections += 1;
    ws.on('error', () => { /* client resets are expected in negative tests */ });
    ws.on('message', (data) => {
      let frame = null;
      try { frame = JSON.parse(data.toString()); } catch { return; }
      if (frame && frame.t === 'ping') {
        stats.wsAppPings += 1;
        ws.send(JSON.stringify({ t: 'pong', id: frame.id ?? null, ts: frame.ts ?? null, serverTs: Date.now() }));
      }
    });
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => { httpsServer.off('listening', onListening); reject(error); };
    const onListening = () => { httpsServer.off('error', onError); resolve(); };
    httpsServer.once('error', onError);
    httpsServer.once('listening', onListening);
    httpsServer.listen(port, HOST);
  });

  return {
    port,
    stats,
    address: httpsServer.address(),
    async close() {
      for (const client of wss.clients) { try { client.terminate(); } catch { /* ignore */ } }
      await new Promise((resolve) => wss.close(() => resolve()));
      for (const socket of sockets) { try { socket.destroy(); } catch { /* ignore */ } }
      await new Promise((resolve) => httpsServer.close(() => resolve()));
      await sleep(100);
    },
  };
}

/** Port-free assertion (cleanup proof). */
function canListen(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, HOST, () => probe.close(() => resolve(true)));
  });
}

// ── main ────────────────────────────────────────────────────────────────────
async function main() {
  const env = {
    node: process.version,
    platform: process.platform + ' ' + process.arch,
    repoRoot: REPO_ROOT,
    certDir: path.relative(REPO_ROOT, CERT_DIR),
    port: PORT,
    lanIPv4: lanIPv4Addresses(),
  };
  log('=== DSH mobile P1 LAN TLS lab ===');
  log(JSON.stringify(env));
  log('');

  let activeServer = null;
  const report = { startedAt, env, steps: {}, checks, artifacts: {}, cleanup: null };

  try {
    // ── 1. certificate generation / persistence ────────────────────────────
    const cert1 = await ensureCertificate();
    const facts1 = certFacts(cert1.certPem);
    const hostPin1 = facts1.spkiSha256Base64url;
    const decoded1 = decodePin(hostPin1);
    report.steps['1.certificate'] = {
      generated: !cert1.reused,
      reused: cert1.reused,
      files: { crt: cert1.crtPath, key: cert1.keyPath, meta: cert1.metaPath },
      selfsignedOptions: cert1.plan ?? cert1.meta?.plan ?? null,
      certificate: facts1,
      pemOnDisk: {
        crtBytes: fs.statSync(cert1.crtPath).size,
        keyBytes: fs.statSync(cert1.keyPath).size,
        crtStartsWith: fs.readFileSync(cert1.crtPath, 'utf8').slice(0, 27),
      },
    };
    report.artifacts = { crt: cert1.crtPath, key: cert1.keyPath, meta: cert1.metaPath };

    const lanAddresses = env.lanIPv4;
    const sanText = facts1.subjectAltName ?? '';
    const sanHasLoopback = sanText.includes('IP Address:127.0.0.1');
    const sanHasLan = lanAddresses.length > 0 && lanAddresses.every((entry) => sanText.includes('IP Address:' + entry.address));
    const cnMatch = /CN=DSH Mobile Bridge/.test(facts1.subject);
    const validityOk = facts1.validityDays === 365;
    recordCheck({
      id: 'cert.generate',
      title: 'selfsigned@5.5.0 证书：CN/SAN/365 天，PEM 持久化',
      pass: cnMatch && sanHasLoopback && sanHasLan && validityOk && fs.existsSync(cert1.crtPath) && fs.existsSync(cert1.keyPath),
      evidence: {
        generated: !cert1.reused,
        subject: facts1.subject,
        issuer: facts1.issuer,
        serialNumber: facts1.serialNumber,
        validFrom: facts1.validFrom,
        validTo: facts1.validTo,
        validityDays: facts1.validityDays,
        subjectAltName: facts1.subjectAltName,
        sanHasLoopback,
        sanHasLan,
        files: report.artifacts,
        selfsignedOptions: report.steps['1.certificate'].selfsignedOptions,
      },
    });

    // ── 2. host-side pin + QR format ───────────────────────────────────────
    const fpRegex = /^[A-Za-z0-9_-]{43}$/;
    recordCheck({
      id: 'fp.hostSide',
      title: 'host 侧从 PEM 计算 SPKI SHA-256 base64url（二维码 fp 格式）',
      pass: fpRegex.test(hostPin1) && decoded1.bytes === 32 && decoded1.chars === 43,
      evidence: {
        fp: hostPin1,
        chars: decoded1.chars,
        bytes: decoded1.bytes,
        algorithm: 'sha256(SPKI DER) -> base64url (no padding)',
        spkiDerBytes: facts1.spkiDerBytes,
        spkiSha256Hex: facts1.spkiSha256Hex,
        certDerSha256Base64url: facts1.certDerSha256Base64url,
        note: 'certDER sha256 is a different value (whole-cert hash, changes on reissue)',
      },
    });

    // ── 3. start HTTPS + WSS bridge listener ───────────────────────────────
    activeServer = await startBridgeServer({ port: PORT, certPem: cert1.certPem, keyPem: cert1.keyPem, label: 'primary' });
    report.steps['3.server'] = {
      listening: activeServer.address,
      wssPath: '/api/mobile',
      minVersion: 'TLSv1.2',
      httpsRoutes: ['/health'],
    };
    recordCheck({
      id: 'server.start',
      title: 'https.createServer + WebSocketServer(/api/mobile) 监听 ' + HOST + ':' + PORT,
      pass: Boolean(activeServer.address) && activeServer.address.port === PORT,
      evidence: activeServer.address,
    });

    // HTTPS health check with pinned ca (proves the HTTPS half works too)
    {
      const t0 = Date.now();
      const health = await new Promise((resolve, reject) => {
        const req = https.request(
          { host: '127.0.0.1', port: PORT, path: '/health', method: 'GET', ca: cert1.certPem, timeout: 5000 },
          (res) => {
            const socket = res.socket; // detaches after 'end' — capture while the response is live
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => resolve({
              status: res.statusCode,
              body: Buffer.concat(chunks).toString(),
              protocol: socket && typeof socket.getProtocol === 'function' ? socket.getProtocol() : null,
              cipher: socket && typeof socket.getCipher === 'function' ? socket.getCipher() : null,
              authorized: socket ? socket.authorized : null,
              servername: socket ? socket.servername : null,
            }));
          },
        );
        req.on('timeout', () => req.destroy(new Error('https health timeout')));
        req.on('error', reject);
        req.end();
      });
      recordCheck({
        id: 'https.health',
        title: 'HTTPS GET /health（ca=证书 + rejectUnauthorized=true）',
        pass: health.status === 200 && JSON.parse(health.body).ok === true && health.authorized === true,
        ms: Date.now() - t0,
        evidence: health,
      });
    }

    const urlLoopback = 'wss://127.0.0.1:' + PORT + '/api/mobile';
    const lanIp = lanAddresses.length > 0 ? lanAddresses[0].address : null;
    const urlLan = lanIp ? 'wss://' + lanIp + ':' + PORT + '/api/mobile' : null;

    // ── 4a. correct pin: wrong-pin counterfactual + success ────────────────
    let pinSuccess = null;
    {
      const onSecure = [];
      const t0 = Date.now();
      const before = { ...activeServer.stats, tlsClientErrors: activeServer.stats.tlsClientErrors.length };
      const result = await connectWs(urlLoopback, {
        createConnection: createPinnedConnection({ expectedFp: hostPin1, onSecure: (info) => onSecure.push(info) }),
      });
      let pong = null;
      let wsPong = null;
      let tls = null;
      let pinCheck = null;
      if (result.ok) {
        tls = clientTlsFacts(result.ws);
        pong = await appPing(result.ws, 'c_correct');
        wsPong = await protocolPing(result.ws);
        pinCheck = {
          expected: hostPin1,
          clientDerived: tls.peerPin,
          viaX509Api: tls.pinViaX509Api,
          equal: pinsEqual(tls.peerPin, hostPin1) && tls.peerPin === hostPin1,
          equalViaX509Api: tls.pinViaX509Api === hostPin1,
        };
        await closeWs(result.ws);
      }
      pinSuccess = {
        ms: result.ms || Date.now() - t0,
        serverOnSecure: onSecure,
        clientTls: tls,
        appPing: pong,
        protocolPing: wsPong,
        pinCheck,
        serverStatsDelta: {
          tlsSecureConnections: activeServer.stats.tlsSecureConnections - before.tlsSecureConnections,
          wsConnections: activeServer.stats.wsConnections - before.wsConnections,
          wsAppPings: activeServer.stats.wsAppPings - before.wsAppPings,
        },
      };
      recordCheck({
        id: 'pin.correct',
        title: 'ws 客户端手动 SPKI pin（createConnection + secureConnect 校验）→ 连接成功 + ping/pong',
        pass: result.ok === true && pong?.frame?.t === 'pong' && wsPong?.sentPayloadHex === wsPong?.pongPayloadHex && pinCheck?.equal === true,
        ms: pinSuccess.ms,
        evidence: pinSuccess,
      });
      recordCheck({
        id: 'pin.crosscheck',
        title: 'host 侧（PEM）与客户端（握手对端证书）派生同一指纹；二维码 fp 即该字符串',
        pass: pinCheck?.equal === true && pinCheck?.equalViaX509Api === true,
        evidence: pinCheck,
      });
    }

    // ── 4b. wrong pin must fail (and server must not see a WS handshake) ───
    {
      const wrongPin = Buffer.alloc(32, 0x07).toString('base64url');
      const before = {
        tlsSecure: activeServer.stats.tlsSecureConnections,
        ws: activeServer.stats.wsConnections,
        tlsClientErrors: activeServer.stats.tlsClientErrors.length,
      };
      const result = await connectWs(urlLoopback, {
        createConnection: createPinnedConnection({ expectedFp: wrongPin }),
      });
      const delta = {
        tlsSecureConnections: activeServer.stats.tlsSecureConnections - before.tlsSecure,
        wsConnections: activeServer.stats.wsConnections - before.ws,
        newTlsClientErrors: activeServer.stats.tlsClientErrors.slice(before.tlsClientErrors),
      };
      const error = errorShape(result.error);
      recordCheck({
        id: 'pin.wrong',
        title: '错误 pin 必须失败，并记录 Node/ws 精确错误形态',
        pass: result.ok === false && result.error?.code === 'ERR_TLS_SPKI_PIN_MISMATCH' && delta.wsConnections === 0,
        ms: result.ms,
        evidence: {
          opened: result.ok,
          error,
          clientEvents: result.events,
          serverDelta: delta,
          note: 'pin mismatch destroys the TLS socket before any WebSocket HTTP upgrade / hello frame',
        },
      });
    }

    // ── 4b2. no ca, default verification (self-signed) ─────────────────────
    {
      const result = await connectWs(urlLoopback, {});
      recordCheck({
        id: 'tls.defaultVerify',
        title: '不提供 ca 且不 pin（默认 rejectUnauthorized）→ 自签证书被拒绝',
        pass: result.ok === false && errorShape(result.error)?.code === 'DEPTH_ZERO_SELF_SIGNED_CERT',
        ms: result.ms,
        evidence: { opened: result.ok, error: errorShape(result.error), clientEvents: result.events },
      });
    }

    // ── 4c. ca = pinned cert + rejectUnauthorized comparison ───────────────
    {
      const result = await connectWs(urlLoopback, { ca: cert1.certPem, rejectUnauthorized: true });
      let tls = null;
      let pong = null;
      if (result.ok) {
        tls = clientTlsFacts(result.ws);
        pong = await appPing(result.ws, 'c_ca');
        await closeWs(result.ws);
      }
      recordCheck({
        id: 'ca.correct',
        title: 'ca=证书 + rejectUnauthorized=true → 成功（自签证书作为信任根）',
        pass: result.ok === true && tls?.authorized === true && pong?.frame?.t === 'pong',
        ms: result.ms,
        evidence: { opened: result.ok, error: errorShape(result.error), clientTls: tls, appPing: pong },
      });
    }
    {
      const wrongResult = await connectWs(urlLoopback, { ca: cert1.certPem, servername: 'wrong.invalid' });
      const wrongError = errorShape(wrongResult.error);
      const overrideResult = await connectWs(urlLoopback, { ca: cert1.certPem, servername: 'wrong.invalid', checkServerIdentity: () => undefined });
      if (overrideResult.ok) await closeWs(overrideResult.ws);
      recordCheck({
        id: 'ca.hostname',
        title: 'ca 模式的默认主机名校验：SAN 不含的名字失败；checkServerIdentity 去掉主机名校验后可连',
        pass: wrongResult.ok === false && wrongError?.code === 'ERR_TLS_CERT_ALTNAME_INVALID' && overrideResult.ok === true,
        ms: wrongResult.ms,
        evidence: {
          hostnameMismatchError: wrongError,
          hostnameMismatchEvents: wrongResult.events,
          overrideConnected: overrideResult.ok,
          note: 'ca 模式仅在 cert SAN 覆盖所连 IP/主机名时可用；LAN IP 变化时需 checkServerIdentity 覆盖',
        },
      });
    }
    {
      const other = await ensureCertificate({ baseName: 'server-rotated', force: true });
      const otherFacts = certFacts(other.certPem);
      const otherPin = otherFacts.spkiSha256Base64url;
      const result = await connectWs(urlLoopback, { ca: other.certPem, rejectUnauthorized: true });
      recordCheck({
        id: 'ca.wrongCert',
        title: 'ca=另一张自签证书 + rejectUnauthorized=true → 失败（错误形态记录）',
        pass: result.ok === false && errorShape(result.error)?.code === 'DEPTH_ZERO_SELF_SIGNED_CERT',
        ms: result.ms,
        evidence: {
          opened: result.ok,
          error: errorShape(result.error),
          clientEvents: result.events,
          otherPin,
          note: 'trust store holds only the rotated cert; server presents the primary cert',
        },
      });
    }

    // ── 4d. LAN IP: pin mode + ca mode ─────────────────────────────────────
    if (!urlLan) {
      recordCheck({ id: 'lan.connect', title: 'LAN IPv4 连接', pass: true, skipped: true, evidence: { reason: 'no non-internal LAN IPv4 on this host' } });
    } else {
      const pinResult = await connectWs(urlLan, { createConnection: createPinnedConnection({ expectedFp: hostPin1 }) });
      let pinTls = null;
      let pinPong = null;
      if (pinResult.ok) {
        pinTls = clientTlsFacts(pinResult.ws);
        pinPong = await appPing(pinResult.ws, 'c_lan_pin');
        await closeWs(pinResult.ws);
      }
      const caResult = await connectWs(urlLan, { ca: cert1.certPem, rejectUnauthorized: true });
      let caTls = null;
      if (caResult.ok) {
        caTls = clientTlsFacts(caResult.ws);
        await closeWs(caResult.ws);
      }
      recordCheck({
        id: 'lan.connect',
        title: 'LAN IPv4 (' + lanIp + ') 连接：pin 模式与 ca 模式都成功（SAN 覆盖 LAN IP）',
        pass: pinResult.ok === true && pinPong?.frame?.t === 'pong' && pinTls?.peerPin === hostPin1 && caResult.ok === true,
        ms: pinResult.ms,
        evidence: {
          url: urlLan,
          pinMode: { opened: pinResult.ok, error: errorShape(pinResult.error), clientTls: pinTls, appPing: pinPong },
          caMode: { opened: caResult.ok, error: errorShape(caResult.error), clientTls: caTls },
          note: 'INADDR_ANY listener accepts the LAN interface address; firewall state is host-dependent (localhost self-connect tested here)',
        },
      });
    }

    // ── 4e. TLS 1.2+ evidence ──────────────────────────────────────────────
    {
      const result = await connectWs(urlLoopback, { createConnection: createPinnedConnection({ expectedFp: hostPin1 }) });
      let tls = null;
      if (result.ok) { tls = clientTlsFacts(result.ws); await closeWs(result.ws); }
      recordCheck({
        id: 'tls.version.default',
        title: '默认协商版本/密码套件（期望 TLS 1.3，且 >= TLS 1.2）',
        pass: result.ok === true && (tls?.protocol === 'TLSv1.3' || tls?.protocol === 'TLSv1.2'),
        ms: result.ms,
        evidence: { opened: result.ok, tls },
      });
    }
    {
      const result = await connectWs(urlLoopback, { ca: cert1.certPem, minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' });
      let tls = null;
      if (result.ok) { tls = clientTlsFacts(result.ws); await closeWs(result.ws); }
      recordCheck({
        id: 'tls.version.forced12',
        title: '强制 TLS 1.2 可成功（服务端 minVersion=TLSv1.2）',
        pass: result.ok === true && tls?.protocol === 'TLSv1.2',
        ms: result.ms,
        evidence: { opened: result.ok, error: errorShape(result.error), tls },
      });
    }
    {
      const beforeErrors = activeServer.stats.tlsClientErrors.length;
      const result = await connectWs(urlLoopback, { ca: cert1.certPem, maxVersion: 'TLSv1.1' });
      recordCheck({
        id: 'tls.version.legacy',
        title: 'TLS 1.1 及以下被拒绝（Node 24/OpenSSL 3 默认下限 TLS 1.2 + 服务端 minVersion）',
        pass: result.ok === false && errorShape(result.error)?.code === 'ERR_SSL_NO_PROTOCOLS_AVAILABLE',
        ms: result.ms,
        evidence: {
          opened: result.ok,
          error: errorShape(result.error),
          serverTlsClientErrors: activeServer.stats.tlsClientErrors.slice(beforeErrors),
          note: 'stock Node 24 client cannot offer TLS <=1.1; server-side minVersion is the second gate (a TLS<=1.1-capable client was not available here)',
        },
      });
    }

    // ── 4f. checkServerIdentity is NOT called when chain validation fails ──
    {
      let called = 0;
      const result = await connectWs(urlLoopback, {
        rejectUnauthorized: false,
        checkServerIdentity: () => { called += 1; return undefined; },
      });
      let authorizationError = null;
      if (result.ok) {
        authorizationError = clientTlsFacts(result.ws).authorizationError; // must read before close
        await closeWs(result.ws);
      }
      recordCheck({
        id: 'tls.checkServerIdentity',
        title: 'rejectUnauthorized=false + 自签证书时 checkServerIdentity 不被调用（不能作为 pin 钩子）',
        pass: result.ok === true && called === 0,
        ms: result.ms,
        evidence: {
          connected: result.ok,
          checkServerIdentityCalls: called,
          authorizationError,
          note: 'manual SPKI check must run on secureConnect (or use ca=), because Node skips identity checks when chain verification already failed',
        },
      });
    }

    // ── 4g. plain ws:// against the TLS port ───────────────────────────────
    {
      const result = await connectWs('ws://127.0.0.1:' + PORT + '/api/mobile', {}, { timeoutMs: 4000 });
      recordCheck({
        id: 'transport.plaintext',
        title: '明文 ws:// 连 TLS 端口 → 失败（客户端 ECONNRESET；服务端 ERR_SSL_HTTP_REQUEST）',
        pass: result.ok === false,
        ms: result.ms,
        evidence: { opened: result.ok, error: errorShape(result.error), clientEvents: result.events },
      });
    }

    // ── 5. certificate rotation ────────────────────────────────────────────
    const rotated = await ensureCertificate({ baseName: 'server-rotated', force: true });
    const rotatedFacts = certFacts(rotated.certPem);
    const rotatedPin = rotatedFacts.spkiSha256Base64url;
    report.artifacts.rotatedCrt = rotated.crtPath;
    report.artifacts.rotatedKey = rotated.keyPath;
    recordCheck({
      id: 'rotation.regenerate',
      title: '重新生成证书：SPKI 指纹变化（新 key），旧 pin 与新 pin 不同',
      pass: rotatedPin !== hostPin1 && decoded1.bytes === decodePin(rotatedPin).bytes,
      evidence: {
        oldPin: hostPin1,
        newPin: rotatedPin,
        sameKey: hostPin1 === rotatedPin,
        oldSubject: facts1.subject,
        newSubject: rotatedFacts.subject,
        oldValidTo: facts1.validTo,
        newValidTo: rotatedFacts.validTo,
        rotatedFiles: { crt: rotated.crtPath, key: rotated.keyPath },
      },
    });

    // restart the listener on the SAME port with the rotated certificate
    await activeServer.close();
    const portFreeAfterPrimary = await canListen(PORT);
    activeServer = await startBridgeServer({ port: PORT, certPem: rotated.certPem, keyPem: rotated.keyPem, label: 'rotated' });
    report.steps['5.rotationServer'] = { listening: activeServer.address, portReused: portFreeAfterPrimary, minVersion: 'TLSv1.2' };

    {
      const result = await connectWs(urlLoopback, { createConnection: createPinnedConnection({ expectedFp: hostPin1 }) });
      const error = errorShape(result.error);
      recordCheck({
        id: 'rotation.oldPin',
        title: '轮换后旧 pin 必须被拒绝（ERR_TLS_SPKI_PIN_MISMATCH）',
        pass: result.ok === false && error?.code === 'ERR_TLS_SPKI_PIN_MISMATCH' && error?.own?.actualPin === rotatedPin,
        ms: result.ms,
        evidence: { opened: result.ok, error, expectedOldPin: hostPin1, actualNewPin: rotatedPin },
      });
    }
    {
      const result = await connectWs(urlLoopback, { ca: cert1.certPem });
      recordCheck({
        id: 'rotation.oldCa',
        title: '轮换后旧 ca（旧证书）必须被拒绝（DEPTH_ZERO_SELF_SIGNED_CERT）',
        pass: result.ok === false && errorShape(result.error)?.code === 'DEPTH_ZERO_SELF_SIGNED_CERT',
        ms: result.ms,
        evidence: { opened: result.ok, error: errorShape(result.error) },
      });
    }
    {
      const result = await connectWs(urlLoopback, { createConnection: createPinnedConnection({ expectedFp: rotatedPin }) });
      let tls = null;
      let pong = null;
      if (result.ok) {
        tls = clientTlsFacts(result.ws);
        pong = await appPing(result.ws, 'c_rotated');
        await closeWs(result.ws);
      }
      recordCheck({
        id: 'rotation.newPin',
        title: '轮换后新 pin（重新配对后下发）可连接并收到 ping/pong',
        pass: result.ok === true && tls?.peerPin === rotatedPin && pong?.frame?.t === 'pong',
        ms: result.ms,
        evidence: { opened: result.ok, error: errorShape(result.error), clientTls: tls, appPing: pong },
      });
    }
    {
      // client-side cross-check after rotation: peer cert => new pin == host PEM => new pin
      const result = await connectWs(urlLoopback, { createConnection: createPinnedConnection({ expectedFp: rotatedPin }) });
      let equal = false;
      let peerPin = null;
      if (result.ok) {
        const tls = clientTlsFacts(result.ws);
        peerPin = tls.peerPin;
        equal = peerPin === rotatedPin && tls.pinViaX509Api === rotatedPin;
        await closeWs(result.ws);
      }
      recordCheck({
        id: 'rotation.crosscheck',
        title: '轮换后客户端派生指纹 == host 侧新证书指纹',
        pass: equal,
        ms: result.ms,
        evidence: { opened: result.ok, peerPin, expected: rotatedPin },
      });
    }

    // ── 6. QR payload shape (protocol.md §3.2.1) ───────────────────────────
    {
      const qrPayload = {
        v: 'mobile/v1',
        u: 'wss://' + (lanIp ?? '127.0.0.1') + ':' + PORT + '/mobile/v1',
        h: 'h_example',
        hn: 'lab host',
        hk: '<base64url hostPubKey>',
        fp: hostPin1,
        c: 'K7Q2-M4XZ',
        exp: Date.now() + 60000,
      };
      const encoded = new URLSearchParams(Object.entries(qrPayload).map(([key, value]) => [key, String(value)])).toString();
      recordCheck({
        id: 'qr.fpFormat',
        title: '二维码 fp 字段：base64url(sha256(SPKI DER))，43 字符、无 padding、URL 安全',
        pass: fpRegex.test(hostPin1) && !encoded.includes('%3D') && encoded.includes('fp=' + hostPin1),
        evidence: {
          fp: hostPin1,
          fpFieldInQrPayload: qrPayload.fp,
          urlEncodedSample: encoded.slice(0, 260),
          wrongAlternatives: {
            certDerSha256Base64url: facts1.certDerSha256Base64url,
            spkiSha256Hex: facts1.spkiSha256Hex,
            note: 'do NOT put the whole-cert SHA-256 or hex/colon form in the QR fp field',
          },
        },
      });
    }
  } finally {
    // ── cleanup: always close servers/sockets and re-check the port ────────
    if (activeServer) {
      try { await activeServer.close(); } catch (closeError) { log('cleanup close error: ' + closeError.message); }
      activeServer = null;
    }
    const portFree = await canListen(PORT);
    report.cleanup = {
      serversClosed: true,
      port: PORT,
      portFreeAfterClose: portFree,
      checkedAt: new Date().toISOString(),
    };
    log('');
    log('=== cleanup ===');
    log(JSON.stringify(report.cleanup));
    if (!portFree) {
      checks.push({ id: 'cleanup.portFree', title: '端口释放', pass: false, skipped: false, ms: null, expected: true, evidence: report.cleanup });
      log('[FAIL] cleanup.portFree');
    } else {
      log('[PASS] cleanup.portFree — port ' + PORT + ' is free');
    }
  }

  const required = checks.filter((check) => !check.skipped);
  const failed = required.filter((check) => !check.pass);
  const summary = {
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - new Date(startedAt).getTime(),
    env: report.env,
    totalChecks: checks.length,
    requiredChecks: required.length,
    pass: required.length - failed.length,
    fail: failed.length,
    skipped: checks.filter((check) => check.skipped).length,
    failedChecks: failed.map((check) => check.id),
    verdict: failed.length === 0 ? 'PASS' : 'FAIL',
    cleanup: report.cleanup,
  };
  report.summary = summary;
  const reportPath = path.join(CERT_DIR, 'lab-report.json');
  try {
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  } catch (writeError) {
    log('WARNING: could not write report: ' + writeError.message);
  }
  log('');
  log('=== SUMMARY ===');
  log(JSON.stringify(summary, null, 2));
  log('report: ' + reportPath);
  if (failed.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error('LAB FAILED:', error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
