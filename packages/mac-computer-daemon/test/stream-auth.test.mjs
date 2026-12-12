import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { Agent as HttpsAgent } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as tlsConnect } from "node:tls";
import { WebSocket } from "ws";
import {
  ControlStateMachine,
  StreamServer,
  decodeStreamVideoFrame,
  loadOrGenerateTlsMaterial,
  spkiB64UrlToStandard,
  spkiFingerprint,
} from "../lib/index.js";

function createFakeHelper() {
  const frameListeners = new Set();
  const calls = { startStream: [], updateStream: [], stopStream: 0, mouse: [], keyboard: [] };
  return {
    isConnected: true,
    calls,
    emitFrame(frame) {
      for (const fn of frameListeners) fn(frame);
    },
    async start() {},
    async stop() {},
    onFrame(fn) {
      frameListeners.add(fn);
      return () => frameListeners.delete(fn);
    },
    async getStatus() {
      return {
        pid: 1234,
        bundleId: "dev.cetus.computer-helper",
        screenLocked: false,
        tcc: { screenCapture: true, accessibility: true, postEvent: true },
        hidIdleSeconds: 15,
        humanIdleSeconds: 15,
        humanActive: false,
        display: {
          virtualReady: true,
          physicalDisplayCount: 0,
          primaryDisplayId: 1,
          primaryOriginX: 0,
          primaryOriginY: 0,
          primaryWidth: 1920,
          primaryHeight: 1080,
          botDisplayId: 2,
          originX: 1920,
          originY: 0,
          width: 1280,
          height: 800,
          scale: 1,
          screenLocked: false,
        },
        frontmostApp: null,
        botDisplayWindows: [],
      };
    },
    async captureFrame() {
      return {
        frameSeq: 1,
        timestampMs: Date.now(),
        width: 1280,
        height: 800,
        mimeType: "image/jpeg",
        byteLength: 4,
        jpegBase64: Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64"),
      };
    },
    async startStream(fps, quality) {
      calls.startStream.push({ fps, quality });
      return { ok: true, fps, width: 1280, height: 800 };
    },
    async updateStream(fps, quality) {
      calls.updateStream.push({ fps, quality });
      return { ok: true, fps, width: 1280, height: 800 };
    },
    async requestKeyframe() {
      return { ok: true, byteLength: 4 };
    },
    async stopStream() {
      calls.stopStream += 1;
      return { ok: true };
    },
    async mouse(params) {
      calls.mouse.push(params);
      return { ok: true };
    },
    async keyboard(params) {
      calls.keyboard.push(params);
      return { ok: true };
    },
    async releaseModifiers() {
      return { ok: true, releasedModifiers: 8 };
    },
    async openApp() {
      return { ok: true };
    },
  };
}

function nextMessage(ws, timeoutMs = 3_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out waiting for ws message")), timeoutMs);
    ws.once("message", (data, isBinary) => {
      clearTimeout(timer);
      resolve({ data: Buffer.isBuffer(data) ? data : Buffer.from(data), isBinary });
    });
    ws.once("close", (code, reason) => {
      clearTimeout(timer);
      reject(new Error(`socket closed early: code=${code} reason=${reason.toString("utf8")}`));
    });
  });
}

function connectPinnedWs(url, expectedSpkiB64Url) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const agent = new HttpsAgent({ rejectUnauthorized: false });
    agent.createConnection = () => {
      const sock = tlsConnect({
        host: parsed.hostname,
        port: Number(parsed.port),
        rejectUnauthorized: false,
      });
      sock.once("secureConnect", () => {
        const x509 = sock.getPeerX509Certificate();
        if (!x509) {
          sock.destroy(new Error("missing peer certificate"));
          return;
        }
        const spkiDer = x509.publicKey.export({ type: "spki", format: "der" });
        const actual = createHash("sha256").update(spkiDer).digest().toString("base64url");
        if (actual !== expectedSpkiB64Url) {
          sock.destroy(new Error(`SPKI mismatch: expected ${expectedSpkiB64Url}, got ${actual}`));
        }
      });
      return sock;
    };
    const ws = new WebSocket(url, { agent });
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

test("stream-auth: rejects wildcard/LAN bind addresses", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cetus-stream-bind-"));
  try {
    const tls = await loadOrGenerateTlsMaterial({
      certPath: join(dir, "cert.pem"),
      keyPath: join(dir, "key.pem"),
      metaPath: join(dir, "meta.json"),
      tailnetAddresses: ["100.102.47.126"],
    });
    const sm = new ControlStateMachine();
    const helper = createFakeHelper();

    for (const badHost of ["0.0.0.0", "::", "192.168.1.50", "10.0.0.5", "127.0.0.1"]) {
      assert.throws(
        () =>
          new StreamServer({
            bindHost: badHost,
            port: 0,
            tls,
            controlState: sm,
            helper,
            displayWidth: 1280,
            displayHeight: 800,
          }),
        /refuses non-Tailscale bind address/,
      );
    }
    sm.dispose();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("stream-auth: TLS SPKI pinning, single-use ticket auth, binary frames, size bounds, takeover input gate, and authEpoch revocation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cetus-stream-auth-"));
  const sm = new ControlStateMachine();
  const helper = createFakeHelper();
  let server;
  try {
    const tls = await loadOrGenerateTlsMaterial({
      certPath: join(dir, "cert.pem"),
      keyPath: join(dir, "key.pem"),
      metaPath: join(dir, "meta.json"),
      tailnetAddresses: ["100.102.47.126"],
    });
    assert.equal(spkiFingerprint(tls.certPem), tls.spkiFingerprint);
    assert.equal(spkiB64UrlToStandard(tls.spkiFingerprint), tls.tlsSpkiSha256B64);

    // Reloading persisted TLS material reuses the identical SPKI pin.
    const reloaded = await loadOrGenerateTlsMaterial({
      certPath: join(dir, "cert.pem"),
      keyPath: join(dir, "key.pem"),
      metaPath: join(dir, "meta.json"),
      tailnetAddresses: ["100.102.47.126"],
    });
    assert.equal(reloaded.spkiFingerprint, tls.spkiFingerprint);

    server = new StreamServer({
      bindHost: "127.0.0.1",
      port: 0,
      tls,
      controlState: sm,
      helper,
      displayWidth: 1280,
      displayHeight: 800,
      maxFrameBytes: 1024,
      allowTestLoopback: true,
    });
    const bound = await server.start();

    // 1. Mismatched SPKI pin fails TLS handshake.
    await assert.rejects(
      () => connectPinnedWs(bound.tailnetUrl, "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"),
      /SPKI mismatch/,
    );

    // 2. Valid ticket connects, authenticates once, receives ready + binary video frames.
    const t1 = sm.issueStreamTicket({
      accountId: "acc_admin",
      deviceId: "dev_1",
      registrationId: "reg_1",
      authEpoch: { account: 1, node: 1 },
    });
    const ws1 = await connectPinnedWs(bound.tailnetUrl, tls.spkiFingerprint);
    const readyPromise = nextMessage(ws1);
    ws1.send(JSON.stringify({ t: "auth", sessionId: t1.sessionId, ticket: t1.ticket }));
    const readyMsg = await readyPromise;
    assert.equal(readyMsg.isBinary, false);
    const ready = JSON.parse(readyMsg.data.toString("utf8"));
    assert.equal(ready.t, "ready");
    assert.equal(ready.width, 1280);
    assert.equal(ready.height, 800);
    assert.equal(ready.mode, "idle");
    assert.equal(ready.fps, 4);

    // 3. Replaying the same ticket on a second socket fails with 4003.
    const wsReplay = await connectPinnedWs(bound.tailnetUrl, tls.spkiFingerprint);
    const replayClose = new Promise((resolve) => wsReplay.once("close", (code) => resolve(code)));
    wsReplay.send(JSON.stringify({ t: "auth", sessionId: t1.sessionId, ticket: t1.ticket }));
    assert.equal(await replayClose, 4003);

    // 4. Binary video frame framing ([1B 0x01][4B seq][8B ts][2B w][2B h][JPEG]) + oversize drop.
    const sampleJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x11, 0x22, 0xff, 0xd9]);
    const framePromise = nextMessage(ws1);
    helper.emitFrame({
      seq: 42,
      timestampMs: 1700000000123.5,
      width: 1280,
      height: 800,
      jpeg: sampleJpeg,
    });
    const frameMsg = await framePromise;
    assert.equal(frameMsg.isBinary, true);
    const decoded = decodeStreamVideoFrame(frameMsg.data);
    assert.equal(decoded.seq, 42);
    assert.equal(decoded.timestampMs, 1700000000123.5);
    assert.equal(decoded.width, 1280);
    assert.equal(decoded.height, 800);
    assert.deepEqual(decoded.jpeg, sampleJpeg);

    // Oversized frame (> maxFrameBytes=1024) is dropped cleanly.
    const okOversize = server.broadcastFrame({
      seq: 43,
      timestampMs: Date.now(),
      width: 1280,
      height: 800,
      jpeg: Buffer.alloc(2048, 0xaa),
    });
    assert.equal(okOversize, false);
    assert.equal(server.droppedFramesCount, 1);

    // 5. Watch-only mode silently drops mouse/key inputs; human_takeover accepts them.
    ws1.send(JSON.stringify({ t: "mouse", action: "click", x: 100, y: 200 }));
    ws1.send(JSON.stringify({ t: "key", action: "type", text: "secret" }));
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(helper.calls.mouse.length, 0);
    assert.equal(helper.calls.keyboard.length, 0);
    assert.equal(server.droppedInputsCount, 2);

    const stateMsgPromise = nextMessage(ws1);
    sm.requestTakeover("acc_admin");
    const stateMsg = JSON.parse((await stateMsgPromise).data.toString("utf8"));
    assert.equal(stateMsg.t, "state");
    assert.equal(stateMsg.mode, "human_takeover");
    assert.equal(stateMsg.fps, 10);

    // Valid takeover click & text forwarded; out-of-bounds click dropped.
    ws1.send(JSON.stringify({ t: "mouse", action: "click", x: 320, y: 240 }));
    ws1.send(JSON.stringify({ t: "mouse", action: "click", x: 1500, y: 240 }));
    ws1.send(JSON.stringify({ t: "key", action: "type", text: "你好" }));
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(helper.calls.mouse.length, 1);
    assert.equal(helper.calls.mouse[0].x, 320);
    assert.equal(helper.calls.mouse[0].restoreCursor, false);
    assert.equal(helper.calls.keyboard.length, 1);
    assert.equal(helper.calls.keyboard[0].text, "你好");

    // 6. authEpoch bump immediately closes stale stream with 4008 while keeping fresh epoch open.
    const t2 = sm.issueStreamTicket({
      accountId: "acc_admin",
      deviceId: "dev_2",
      registrationId: "reg_2",
      authEpoch: { account: 2, node: 1 },
    });
    const ws2 = await connectPinnedWs(bound.tailnetUrl, tls.spkiFingerprint);
    const ready2 = nextMessage(ws2);
    ws2.send(JSON.stringify({ t: "auth", sessionId: t2.sessionId, ticket: t2.ticket }));
    await ready2;

    const ws1Closed = new Promise((resolve) => ws1.once("close", (code) => resolve(code)));
    sm.revokeStaleAuthEpoch({ account: 2, node: 1 }, { accountId: "acc_admin", reason: "epoch-rotated" });
    assert.equal(await ws1Closed, 4008);
    assert.equal(server.activeClientCount, 1);

    ws2.close();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(server.activeClientCount, 0);
    assert.ok(helper.calls.stopStream >= 1);
  } finally {
    if (server) await server.stop();
    sm.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test('browser stream binds ticket identity, isolates video and rejects stale desktop or browser input', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cetus-stream-browser-'));
  const sm = new ControlStateMachine();
  const helper = createFakeHelper();
  const calls = [];
  const frame = { seq: 9, timestampMs: 1, width: 1280, height: 800, jpeg: Buffer.from('browser') };
  const browser = {
    async frame() { return frame; },
    async run(owner, input) { calls.push({ owner, input }); return { tabs: [] }; },
    async keyboard(owner, input) { calls.push({ owner, input }); },
  };
  const tls = await loadOrGenerateTlsMaterial({
    certPath: join(dir, 'cert.pem'), keyPath: join(dir, 'key.pem'), metaPath: join(dir, 'meta.json'),
    tailnetAddresses: ['100.102.47.126'],
  });
  const server = new StreamServer({ bindHost: '127.0.0.1', port: 0, tls, controlState: sm, helper, browser,
    displayWidth: 1280, displayHeight: 800, allowTestLoopback: true });
  t.after(async () => { await server.stop(); sm.dispose(); await rm(dir, { recursive: true, force: true }); });
  const bound = await server.start();
  const binding = { accountId: 'owner', deviceId: 'device', registrationId: 'reg', authEpoch: 1, botId: 'myBot' };
  const ticket = sm.issueStreamTicket(binding);
  const other = sm.issueStreamTicket({ ...binding, botId: 'other' });
  const ws = await connectPinnedWs(bound.tailnetUrl, tls.spkiFingerprint);
  const send = msg => ws.send(JSON.stringify(msg));
  const receive = kind => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`missing ${kind}`)), 5000);
    function listener(data, binary) {
      const msg = binary ? { t: 'frame', ...decodeStreamVideoFrame(data) } : JSON.parse(data);
      if (msg.t !== kind) return;
      clearTimeout(timer);
      ws.off('message', listener);
      resolve(msg);
    }
    ws.on('message', listener);
  });
  send({ t: 'auth', sessionId: ticket.sessionId, ticket: ticket.ticket });
  assert.equal((await receive('ready')).browserReady, true);
  const firstFrame = receive('frame');
  send({ t: 'source', source: 'browser', botId: 'other' });
  assert.equal((await receive('source')).source, 'browser');
  assert.deepEqual((await firstFrame).jpeg, frame.jpeg);
  assert.equal(server.broadcastFrame(frame), false);
  send({ t: 'browser', input: { action: 'clear' } });
  send({ t: 'browser', input: { action: 'status' } });
  assert.deepEqual((await receive('browser')).status, { tabs: [] });
  assert.deepEqual(calls, [{ owner: { accountId: 'owner', botId: 'myBot' }, input: { action: 'status' } }]);
  sm.requestTakeover('owner');
  await receive('state');
  send({ t: 'key', action: 'type', text: 'stale desktop' });
  send({ t: 'key', source: 'browser', action: 'type', text: 'right page' });
  send({ t: 'source', source: 'desktop' });
  assert.equal((await receive('source')).source, 'desktop');
  send({ t: 'key', source: 'browser', action: 'type', text: 'stale browser' });
  send({ t: 'ping' });
  await receive('pong');
  assert.deepEqual(calls.map(c => c.input.action), ['status', 'type']);
  assert.equal(calls[1].input.text, 'right page');
  assert.equal(helper.calls.keyboard.length, 0);
  assert.deepEqual(sm.revokeStreams({ botId: 'myBot', accountId: 'owner' }), [ticket.sessionId]);
  assert.equal(sm.consumeStreamTicket(other.sessionId, other.ticket).botId, 'other');
});
