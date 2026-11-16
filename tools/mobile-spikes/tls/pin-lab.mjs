/**
 * P2 spike — Node reference lab for "pin-before-any-frame" TLS/SPKI behaviour.
 *
 * What this proves (docs/archive/reports/p2-spikes.md §1):
 *  1. A client can complete a TLS 1.2+ handshake without chain/hostname
 *     validation and then enforce `sha256(peer SPKI) == QR fp` itself, and it
 *     must abort BEFORE any HTTP request bytes or WebSocket upgrade are sent.
 *  2. Wrong pin ⇒ zero HTTP requests, zero WS upgrades, zero device frames.
 *  3. `rejectUnauthorized: false` used WITHOUT the SPKI check is a fake
 *     check: it accepts a self-signed attacker cert. We only use it to build
 *     the chain, then verify the SPKI ourselves — exactly what an Android
 *     custom X509TrustManager.checkServerTrusted() does (throw ⇒ handshake
 *     aborted ⇒ OkHttp never writes the HTTP/1.1 request or WS upgrade).
 *  4. Default Node verification still rejects the self-signed bridge cert,
 *     i.e. verification is not disabled globally.
 *
 * Lab only: certificate is generated in memory and never persisted; the
 * "device identity frame" sent on success is a dummy JSON object.
 *
 * Run from repo root (uses existing root devDependencies ws@8 + selfsigned@5):
 *   node tools/mobile-spikes/tls/pin-lab.mjs
 * Exit code 0 = all checks PASS. Writes out/pin-lab-report.json.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import { generate } from 'selfsigned';
import { WebSocket, WebSocketServer } from 'ws';
import { resolveTailnetHost, tailnetWsUrl } from '../../mobile-e2e/lib/tailnet.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..', '..');
const OUT_DIR = path.join(REPO_ROOT, 'tools', 'mobile-spikes', 'out');
const OUT_FILE = path.join(OUT_DIR, 'pin-lab-report.json');

const args = process.argv.slice(2);
const hostFlag = args.indexOf('--tailnet-host');
const HOST = resolveTailnetHost(hostFlag < 0 ? process.env.CETUS_TAILNET_HOST : args[hostFlag + 1]);
const DEVICE_IDENTITY_FRAME =
  '{"t":"hello","v":"mobile/v2","nonce":"lab-nonce","hostId":"h_lab","deviceId":"d_lab","bindingId":"b_lab","authEpoch":1,"proof":{"alg":"Ed25519","sig":"lab"}}';

/** base64url(sha256(SPKI DER)) — the canonical value in QR `fp` (protocol §3.2.1). */
function spkiPinFromCertDer(rawDer) {
  const cert = new crypto.X509Certificate(Buffer.from(rawDer));
  const spki = cert.publicKey.export({ type: 'spki', format: 'der' });
  return crypto.createHash('sha256').update(spki).digest('base64url');
}

function pinsEqual(a, b) {
  const left = Buffer.from(String(a ?? ''));
  const right = Buffer.from(String(b ?? ''));
  return left.length > 0 && left.length === right.length && crypto.timingSafeEqual(left, right);
}

async function buildCertificate() {
  const plan = {
    attrs: [{ name: 'commonName', value: 'DSH Mobile Bridge (spike lab)' }],
    options: {
      keyType: 'rsa',
      keySize: 2048,
      algorithm: 'sha256',
      days: 365,
      extensions: [
        { name: 'basicConstraints', cA: false, critical: true },
        { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
        { name: 'extKeyUsage', serverAuth: true },
        {
          name: 'subjectAltName',
          altNames: [{ type: 7, ip: HOST }],
        },
      ],
    },
  };
  const pems = await generate(plan.attrs, plan.options);
  if (!pems || !pems.cert || !pems.private) throw new Error('selfsigned returned no cert/key');
  return pems;
}

/**
 * Manual TLS handshake with a post-handshake SPKI check. Nothing is written by
 * this function; the caller only gets a socket after the pin passed.
 */
function pinnedTlsSocket({ port, expectedPin, servername = undefined }) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host: HOST,
      port,
      servername,
      // Chain/hostname validation is intentionally replaced by the SPKI pin.
      // This is NOT "skip verification": the secureConnect handler below
      // verifies sha256(SPKI) and destroys the socket on mismatch, before the
      // caller can write a single application byte.
      rejectUnauthorized: false,
      minVersion: 'TLSv1.2',
    });
    socket.once('secureConnect', () => {
      const peer = socket.getPeerCertificate(true);
      const actualPin = spkiPinFromCertDer(peer.raw);
      const info = {
        protocol: socket.getProtocol(),
        cipher: socket.getCipher()?.name ?? null,
        peerPin: actualPin,
        peerSubject: peer.subject?.CN ?? null,
      };
      if (!pinsEqual(actualPin, expectedPin)) {
        const error = new Error('TLS SPKI pin mismatch (expected ' + expectedPin + ', got ' + actualPin + ')');
        error.code = 'ERR_TLS_SPKI_PIN_MISMATCH';
        error.expectedPin = expectedPin;
        error.actualPin = actualPin;
        socket.destroy();
        reject(Object.assign(error, info));
        return;
      }
      resolve({ socket, info });
    });
    socket.once('error', reject);
  });
}

/** Minimal raw HTTP/1.1 exchange over an already-pinned TLS socket. */
function rawHttpsRequest(socket, { method = 'GET', pathName = '/', body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const payload = Buffer.from(body, 'utf8');
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.once('error', reject);
    socket.once('close', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const statusLine = text.split('\r\n', 1)[0] || '';
      const match = /^HTTP\/1\.[01] (\d{3})/.exec(statusLine);
      resolve({ status: match ? Number(match[1]) : null, statusLine, text });
    });
    const head = [
      method + ' ' + pathName + ' HTTP/1.1',
      'Host: ' + HOST + ':' + socket.remotePort,
      'Content-Type: application/json',
      'Content-Length: ' + payload.length,
      'Connection: close',
      '',
      '',
    ].join('\r\n');
    socket.write(Buffer.concat([Buffer.from(head, 'utf8'), payload]));
  });
}

function openPinnedSocket(url, expectedPin, handlers = {}) {
  let opened = false;
  const ws = new WebSocket(url, {
    createConnection: (options) => {
      const socket = tls.connect({
        ...options,
        host: HOST,
        servername: undefined,
        rejectUnauthorized: false,
        minVersion: 'TLSv1.2',
      });
      socket.once('secureConnect', () => {
        const actual = spkiPinFromCertDer(socket.getPeerCertificate(true).raw);
        const info = { protocol: socket.getProtocol(), cipher: socket.getCipher()?.name ?? null, peerPin: actual };
        if (!pinsEqual(actual, expectedPin)) {
          const error = new Error('TLS SPKI pin mismatch on WSS upgrade path');
          error.code = 'ERR_TLS_SPKI_PIN_MISMATCH';
          error.expectedPin = expectedPin;
          error.actualPin = actual;
          handlers.onPinInfo?.(info);
          // Surface the pin failure to the caller before the low-level socket
          // teardown turns it into ECONNRESET; then abort the handshake.
          handlers.onPinMismatch?.(error);
          socket.destroy();
          return;
        }
        handlers.onPinInfo?.(info);
        handlers.onVerified?.();
      });
      return socket;
    },
  });
  ws.on('open', () => {
    opened = true;
    handlers.onOpen?.();
  });
  ws.on('message', (data) => handlers.onText?.(String(data)));
  ws.on('close', (code, reason) => handlers.onClose?.(code, String(reason)));
  ws.on('error', (err) => {
    if (err?.code === 'ERR_TLS_SPKI_PIN_MISMATCH') handlers.onPinMismatch?.(err);
    handlers.onError?.(err);
  });
  return {
    /** Contract guard: sending before the pinned handshake opened is a bug. */
    send(text) {
      if (!opened) throw new Error('PinnedSocket.send called before open');
      ws.send(text);
    },
    close() {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    },
  };
}

function waitFor(predicate, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error('timeout after ' + timeoutMs + 'ms'));
      }
    }, 20);
  });
}

async function main() {
  const startedAt = new Date().toISOString();
  const pems = await buildCertificate();
  const cert = new crypto.X509Certificate(pems.cert);
  const correctPin = spkiPinFromCertDer(cert.raw);
  const wrongPin = crypto.createHash('sha256').update('lab-wrong-pin-input').digest('base64url');

  const counters = { httpRequests: 0, wsUpgrades: 0, wsFrames: 0 };
  const server = https.createServer({ cert: pems.cert, key: pems.private, minVersion: 'TLSv1.2' }, (req, res) => {
    counters.httpRequests += 1;
    if (req.method === 'POST' && req.url === '/mobile/v2/pair/claim') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true,"lab":"pair-claim"}');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true,"lab":"health"}');
  });
  const wss = new WebSocketServer({ noServer: true });
  wss.on('connection', (socket) => {
    socket.on('message', (data) => {
      counters.wsFrames += 1;
      socket.send('{"t":"pong","echo":' + JSON.stringify(String(data).slice(0, 40)) + '}');
    });
  });
  server.on('upgrade', (req, socket, head) => {
    counters.wsUpgrades += 1;
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });
  await new Promise((resolve) => server.listen(0, HOST, resolve));
  const port = server.address().port;
  const url = tailnetWsUrl(HOST, port);

  const checks = [];
  const record = (id, passed, detail) => {
    checks.push({ id, passed: Boolean(passed), detail });
    console.log((passed ? '[PASS] ' : '[FAIL] ') + id + (detail === undefined ? '' : ' — ' + JSON.stringify(detail)));
  };

  try {
    // 1) correct pin: handshake, then pair/claim with the device identity body.
    let httpsInfo = null;
    try {
      const pinned = await pinnedTlsSocket({ port, expectedPin: correctPin });
      httpsInfo = pinned.info;
      const response = await rawHttpsRequest(pinned.socket, {
        method: 'POST',
        pathName: '/mobile/v2/pair/claim',
        body: DEVICE_IDENTITY_FRAME,
      });
      record('https.correctPin', response.status === 200, { status: response.status, tls: pinned.info });
    } catch (error) {
      record('https.correctPin', false, { error: error.message, code: error.code });
    }

    // 2) wrong pin: must abort before any HTTP request reaches the server.
    const beforeWrong = { ...counters };
    let wrongHttpsError = null;
    try {
      const pinned = await pinnedTlsSocket({ port, expectedPin: wrongPin });
      // Should never reach here; if it does, stop before writing any byte.
      pinned.socket.destroy();
      record('https.wrongPinAborts', false, { note: 'handshake accepted a wrong pin' });
    } catch (error) {
      wrongHttpsError = error;
      record('https.wrongPinAborts', error.code === 'ERR_TLS_SPKI_PIN_MISMATCH', { code: error.code });
    }
    record('https.wrongPinNoRequestBytes', counters.httpRequests === beforeWrong.httpRequests, {
      httpRequestsBefore: beforeWrong.httpRequests,
      httpRequestsAfter: counters.httpRequests,
      note: 'device identity body was never written',
    });

    // 3) WSS correct pin: upgrade with the pinned socket, send one frame.
    const beforeWs = { ...counters };
    let wsInfo = null;
    let wsReply = null;
    try {
      const result = await new Promise((resolve, reject) => {
        const socket = openPinnedSocket(url, correctPin, {
          onPinInfo: (info) => {
            wsInfo = info;
          },
          onOpen: () => {
            try {
              socket.send(DEVICE_IDENTITY_FRAME);
            } catch (error) {
              reject(error);
            }
          },
          onText: (text) => {
            wsReply = text;
            socket.close();
            resolve();
          },
          onError: reject,
        });
        // Guard: sending immediately (before open) must fail, so a caller can
        // never buffer/emit an identity frame before the pin is verified.
        let guardThrew = false;
        try {
          socket.send(DEVICE_IDENTITY_FRAME);
        } catch {
          guardThrew = true;
        }
        record('wss.sendBeforeOpenGuarded', guardThrew, null);
      });
      record('wss.correctPin', true, {
        tls: wsInfo,
        serverUpgrades: counters.wsUpgrades - beforeWs.wsUpgrades,
        serverFrames: counters.wsFrames - beforeWs.wsFrames,
        reply: wsReply,
      });
    } catch (error) {
      record('wss.correctPin', false, { error: error.message, code: error.code });
    }

    // 4) WSS wrong pin: zero upgrades, zero frames.
    const beforeWrongWs = { ...counters };
    let wrongWsError = null;
    try {
      await new Promise((resolve, reject) => {
        const socket = openPinnedSocket(url, wrongPin, {
          onOpen: () => reject(new Error('WSS opened despite a wrong pin')),
          onPinMismatch: (error) => {
            wrongWsError = error;
            reject(error);
          },
          onError: (error) => {
            if (error?.code === 'ERR_TLS_SPKI_PIN_MISMATCH') return; // already routed to onPinMismatch
            reject(error);
          },
        });
        setTimeout(() => {
          try {
            socket.close();
          } catch {
            /* ignore */
          }
          reject(new Error('timeout: wrong-pin WSS neither opened nor failed'));
        }, 2500).unref?.();
      });
      record('wss.wrongPinAborts', false, { error: 'connection unexpectedly succeeded' });
    } catch (error) {
      record('wss.wrongPinAborts', error?.code === 'ERR_TLS_SPKI_PIN_MISMATCH', { code: error?.code ?? null });
    }
    // Give the server a moment to reject/observe nothing.
    await new Promise((resolve) => setTimeout(resolve, 200));
    record('wss.wrongPinNoUpgradeNoFrames', counters.wsUpgrades === beforeWrongWs.wsUpgrades && counters.wsFrames === beforeWrongWs.wsFrames, {
      upgradesBefore: beforeWrongWs.wsUpgrades,
      upgradesAfter: counters.wsUpgrades,
      framesBefore: beforeWrongWs.wsFrames,
      framesAfter: counters.wsFrames,
    });

    // 5) default chain verification still rejects the self-signed bridge cert.
    let defaultVerifyError = null;
    try {
      await new Promise((resolve, reject) => {
        const socket = tls.connect({ host: HOST, port, servername: undefined, rejectUnauthorized: true, minVersion: 'TLSv1.2' });
        socket.once('secureConnect', () => {
          socket.destroy();
          resolve();
        });
        socket.once('error', reject);
      });
      record('tls.defaultVerifyRejectsSelfSigned', false, { note: 'self-signed cert was accepted by default verification' });
    } catch (error) {
      defaultVerifyError = error;
      record('tls.defaultVerifyRejectsSelfSigned', true, { code: error.code ?? null, message: error.message });
    }

    // 6) anti-pattern: rejectUnauthorized:false alone accepts ANY cert.
    try {
      const socket = tls.connect({ host: HOST, port, servername: undefined, rejectUnauthorized: false, minVersion: 'TLSv1.2' });
      await new Promise((resolve, reject) => {
        socket.once('secureConnect', resolve);
        socket.once('error', reject);
      });
      socket.destroy();
      record('tls.skipVerifyAloneAcceptsAnyCert', true, {
        meaning: 'proof that rejectUnauthorized:false is only acceptable when followed by the explicit SPKI check',
      });
    } catch (error) {
      record('tls.skipVerifyAloneAcceptsAnyCert', false, { note: 'unexpected: ' + error.message });
    }

    const failed = checks.filter((check) => !check.passed);
    const report = {
      name: 'mobile-spikes/tls/pin-lab',
      startedAt,
      finishedAt: new Date().toISOString(),
      node: process.version,
      server: { url, port, pin: correctPin, certSubject: cert.subject, certSan: cert.subjectAltName, validTo: cert.validTo },
      counters,
      checks,
      httpsInfo,
      tlsDefaultVerifyError: defaultVerifyError ? { code: defaultVerifyError.code ?? null, message: defaultVerifyError.message } : null,
      verdict: failed.length === 0 ? 'PASS' : 'FAIL',
      failedChecks: failed.map((check) => check.id),
      notes: [
        'rejectUnauthorized:false is used only to establish the TLS chain; sha256(SPKI) is then checked and the socket destroyed on mismatch before any HTTP/WS bytes are written.',
        'Android equivalence: a custom X509TrustManager.checkServerTrusted() that throws on pin mismatch aborts the handshake inside the platform TLS stack, so OkHttp never sends the HTTP request or the WS upgrade; it cannot be bypassed from JS.',
        'This lab covers the Node reference transport only; the Android OkHttp implementation must prove the same zero-frame property on-device (⏳ P2 native build).',
      ],
    };
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(OUT_FILE, JSON.stringify(report, null, 2) + '\n');
    console.log('=== SUMMARY === ' + JSON.stringify({ verdict: report.verdict, pass: checks.length - failed.length, fail: failed.length, report: path.relative(REPO_ROOT, OUT_FILE) }));
    process.exitCode = failed.length === 0 ? 0 : 1;
  } finally {
    for (const client of wss.clients) {
      try {
        client.terminate();
      } catch {
        /* ignore */
      }
    }
    await new Promise((resolve) => wss.close(resolve));
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
