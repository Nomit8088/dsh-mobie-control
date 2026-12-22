import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import {
  ControlStateMachine,
  ExecRunner,
  HelperStreamParser,
  ReverseBridgeClient,
  SensitiveAppPolicy,
  StreamServer,
  loadOrGenerateTlsMaterial,
  validateLoopbackWsUrl,
} from "../lib/index.js";

test("blacklist: blocks Keychain, Passwords, 1Password, Bitwarden, and System Settings privacy/security panels", () => {
  const policy = new SensitiveAppPolicy();

  const blockedTargets = [
    { bundleId: "com.apple.keychainaccess", appName: "Keychain Access" },
    { bundleId: "com.apple.Passwords", appName: "Passwords" },
    { bundleId: "com.1password.1password", appName: "1Password" },
    { bundleId: "com.agilebits.onepassword7", appName: "1Password 7" },
    { bundleId: "com.bitwarden.desktop", appName: "Bitwarden" },
    { bundleId: "org.keepassxc.keepassxc", appName: "KeePassXC" },
    { bundleId: "com.apple.systempreferences", appName: "System Settings", title: "Privacy & Security" },
    { bundleId: "com.apple.Settings", appName: "系统设置", title: "隐私与安全性" },
    { bundleId: "", appName: "钥匙串访问" },
    { bundleId: "", appName: "1Password" },
  ];
  for (const target of blockedTargets) {
    assert.equal(policy.matchApp(target).blocked, true, `Expected blocked: ${JSON.stringify(target)}`);
  }

  // Harmless apps and non-sensitive settings panes are allowed.
  assert.equal(policy.matchApp({ bundleId: "com.apple.TextEdit", appName: "TextEdit", title: "Untitled" }).blocked, false);
  assert.equal(
    policy.matchApp({ bundleId: "com.apple.systempreferences", appName: "System Settings", title: "Appearance" }).blocked,
    false,
  );
});

test("helper-stream-parser: reassembles interleaved NDJSON and binary frames split across 1-byte chunks", () => {
  const jsons = [];
  const frames = [];
  const parser = new HelperStreamParser({
    onJson: (obj) => jsons.push(obj),
    onFrame: (f) => frames.push(f),
  });

  const line1 = Buffer.from(JSON.stringify({ id: 1, ok: true, result: { pong: true } }) + "\n", "utf8");
  const jpeg = Buffer.from([0xff, 0xd8, 0x01, 0x02, 0x03, 0xff, 0xd9]);
  const binFrame = Buffer.alloc(21 + jpeg.length);
  binFrame.writeUInt8(0x01, 0);
  binFrame.writeUInt32BE(7, 1);
  binFrame.writeDoubleBE(1700000001234.25, 5);
  binFrame.writeUInt16BE(1280, 13);
  binFrame.writeUInt16BE(800, 15);
  binFrame.writeUInt32BE(jpeg.length, 17);
  jpeg.copy(binFrame, 21);
  const line2 = Buffer.from(JSON.stringify({ id: 2, ok: true, result: { stopped: true } }) + "\n", "utf8");

  const combined = Buffer.concat([line1, binFrame, line2]);
  // Feed 1 byte at a time to stress-test arbitrary chunk boundaries.
  for (let i = 0; i < combined.length; i += 1) {
    parser.push(combined.subarray(i, i + 1));
  }

  assert.equal(jsons.length, 2);
  assert.equal(jsons[0].id, 1);
  assert.equal(jsons[1].id, 2);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].seq, 7);
  assert.equal(frames[0].width, 1280);
  assert.equal(frames[0].height, 800);
  assert.deepEqual(frames[0].jpeg, jpeg);
});

test("reverse-bridge: rejects non-loopback URL, serves RPCs, enforces blacklist, and revokes streams on prolonged disconnect", async () => {
  assert.throws(() => validateLoopbackWsUrl("ws://192.168.1.20:8789/internal/computer/v1"), /loopback/);
  assert.throws(() => validateLoopbackWsUrl("wss://100.102.47.126:8789/internal/computer/v1"), /ws:\/\//);

  const dir = await mkdtemp(join(tmpdir(), "cetus-rev-bridge-"));
  const sharedToken = randomBytes(32).toString("hex");
  let mockStatus = {
    pid: 999,
    bundleId: "dev.cetus.computer-helper",
    screenLocked: false,
    tcc: { screenCapture: true, accessibility: true, postEvent: true },
    hidIdleSeconds: 20,
    humanIdleSeconds: 20,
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
    frontmostApp: { bundleId: "com.apple.TextEdit", name: "TextEdit", pid: 400 },
    botDisplayWindows: [
      { windowId: 10, pid: 400, bundleId: "com.apple.TextEdit", app: "TextEdit", title: "Draft.txt", x: 20, y: 30, width: 800, height: 600 },
    ],
  };

  let releaseModifiersCalls = 0;
  const helper = {
    isConnected: true,
    async start() {},
    async stop() {},
    onFrame() {
      return () => {};
    },
    async getStatus() {
      return mockStatus;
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
    async startStream(fps) {
      return { ok: true, fps, width: 1280, height: 800 };
    },
    async updateStream(fps) {
      return { ok: true, fps, width: 1280, height: 800 };
    },
    async requestKeyframe() {
      return { ok: true, byteLength: 4 };
    },
    async stopStream() {
      return { ok: true };
    },
    async mouse() {
      return { ok: true, cursorRestored: true };
    },
    async keyboard() {
      return { ok: true };
    },
    async releaseModifiers() {
      releaseModifiersCalls += 1;
      return { ok: true, releasedModifiers: 8 };
    },
    async openApp() {
      return { ok: true, movedToBotDisplay: true };
    },
  };

  const sm = new ControlStateMachine({
    bridgeDisconnectGraceMs: 120,
    onEmergencyCleanup: () => {
      execRunner.abortAll("cleanup");
      void helper.releaseModifiers();
    },
  });
  const execRunner = new ExecRunner({ defaultTimeoutMs: 5_000 });
  const policy = new SensitiveAppPolicy();
  const tls = await loadOrGenerateTlsMaterial({
    certPath: join(dir, "cert.pem"),
    keyPath: join(dir, "key.pem"),
    metaPath: join(dir, "meta.json"),
    tailnetAddresses: ["100.102.47.126"],
  });
  const streamServer = new StreamServer({
    bindHost: "127.0.0.1",
    port: 0,
    tls,
    controlState: sm,
    helper,
    displayWidth: 1280,
    displayHeight: 800,
    allowTestLoopback: true,
  });
  await streamServer.start();

  // Mock bot-runtime loopback internal WS server.
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0, path: "/internal/computer/v1" });
  await new Promise((r) => wss.once("listening", r));
  const port = wss.address().port;

  let serverConn = null;
  let receivedHello = null;
  const pendingRpc = new Map();
  let rpcSeq = 1;

  const waitConnected = new Promise((resolve) => {
    wss.on("connection", (ws, req) => {
      assert.equal(req.headers.authorization, `Bearer ${sharedToken}`);
      serverConn = ws;
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString("utf8"));
        if (msg.t === "hello") {
          receivedHello = msg;
          resolve();
        } else if (msg.t === "rpc_result" && pendingRpc.has(msg.id)) {
          const fn = pendingRpc.get(msg.id);
          pendingRpc.delete(msg.id);
          fn(msg);
        }
      });
    });
  });

  const sendRpc = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = rpcSeq++;
      const timer = setTimeout(() => reject(new Error(`RPC ${method} timed out`)), 3_000);
      pendingRpc.set(id, (res) => {
        clearTimeout(timer);
        resolve(res);
      });
      serverConn.send(JSON.stringify({ t: "rpc", id, method, params }));
    });

  const bridge = new ReverseBridgeClient({
    url: `ws://127.0.0.1:${port}/internal/computer/v1`,
    authToken: sharedToken,
    execEnabled: true,
    displayWidth: 1280,
    displayHeight: 800,
    controlState: sm,
    helper,
    sensitiveAppPolicy: policy,
    execRunner,
    streamServer,
    tls,
    initialReconnectMs: 5_000, // stay disconnected during grace-expiry check below
  });

  try {
    bridge.start();
    await waitConnected;
    assert.equal(receivedHello.protocolVersion, 1);
    assert.equal(receivedHello.stream.spkiFingerprint, tls.spkiFingerprint);
    assert.equal(receivedHello.stream.tlsSpkiSha256B64, tls.tlsSpkiSha256B64);

    // 1. Open stream ticket via RPC and authenticate a real viewer WebSocket.
    const openRes = await sendRpc("computer/stream/open", {
      accountId: "acc_admin",
      deviceId: "dev_1",
      registrationId: "reg_1",
      authEpoch: { account: 1 },
    });
    assert.equal(openRes.ok, true);
    const { sessionId, ticket, tailnetUrl } = openRes.result;

    const viewer = new WebSocket(tailnetUrl, { rejectUnauthorized: false });
    await new Promise((r) => viewer.once("open", r));
    const viewerReady = new Promise((r) => viewer.once("message", (d) => r(JSON.parse(d.toString("utf8")))));
    viewer.send(JSON.stringify({ t: "auth", sessionId, ticket }));
    assert.equal((await viewerReady).t, "ready");
    assert.equal(streamServer.activeClientCount, 1);

    // 2. Sensitive app blacklist blocks computer/observe, computer/mouse, and computer/app.
    const openBlockedRes = await sendRpc("computer/app", { action: "open", bundleId: "com.apple.keychainaccess" });
    assert.equal(openBlockedRes.ok, false);
    assert.equal(openBlockedRes.error.code, "computer/blocked-app");

    mockStatus = {
      ...mockStatus,
      frontmostApp: { bundleId: "com.1password.1password", name: "1Password", pid: 777 },
      botDisplayWindows: [
        { windowId: 11, pid: 777, bundleId: "com.1password.1password", app: "1Password", title: "Vault", x: 10, y: 10, width: 500, height: 400 },
      ],
    };
    const obsBlocked = await sendRpc("computer/observe");
    assert.equal(obsBlocked.ok, false);
    assert.equal(obsBlocked.error.code, "computer/blocked-app");

    const mouseBlocked = await sendRpc("computer/mouse", { action: "click", x: 100, y: 100 });
    assert.equal(mouseBlocked.ok, false);
    assert.equal(mouseBlocked.error.code, "computer/blocked-app");

    // Profile redacts blacklisted frontmost app to "<protected>" and omits its window.
    const profRes = await sendRpc("computer/profile");
    assert.equal(profRes.ok, true);
    assert.equal(profRes.result.frontmostApp, "<protected>");
    assert.deepEqual(profRes.result.botDisplayWindows, []);

    // 3. E-Stop control RPC releases modifiers and enters estop.
    const estopRes = await sendRpc("computer/control", { action: "estop" });
    assert.equal(estopRes.ok, true);
    assert.equal(estopRes.result.controlMode, "estop");
    assert.ok(releaseModifiersCalls >= 1);

    // 4. Reverse bridge disconnect exceeding grace period revokes active stream viewer automatically!
    const viewerClosed = new Promise((resolve) => viewer.once("close", (code) => resolve(code)));
    wss.close();
    serverConn.terminate();
    assert.equal(await viewerClosed, 4008);
    assert.equal(streamServer.activeClientCount, 0);
  } finally {
    await bridge.stop();
    await streamServer.stop();
    sm.dispose();
    await new Promise((r) => wss.close(() => r()));
    await rm(dir, { recursive: true, force: true });
  }
});

test('dedicated browser respects cancellation, takeover, screen lock, bot identity and management boundaries', async t => {
  const sm = new ControlStateMachine();
  t.after(() => sm.dispose());
  let locked = false;
  const helper = { getStatus: async () => ({ screenLocked: locked, tcc: { screenCapture: true }, hidIdleSeconds: 0 }) };
  const calls = [];
  let started;
  const browser = {
    async run(owner, input, signal) {
      calls.push({ owner, input });
      if (input.action === 'wait') {
        started();
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      }
      return { ok: true };
    },
    async close() {},
  };
  const bridge = new ReverseBridgeClient({ url: 'ws://127.0.0.1:8789/internal/computer/v1',
    authToken: randomBytes(32).toString('hex'), controlState: sm, helper, browser });
  const owner = { botId: 'bot1', accountId: 'owner', threadId: 'thread' };
  const run = (input, id) => bridge.dispatchRpc('computer/browser', { ...owner, input }, id);
  for (const action of ['clear', 'settings', 'restart', 'evaluate']) {
    await assert.rejects(run({ action }), { code: 'computer/invalid-argument' });
  }
  await assert.rejects(run({ action: 'open', arbitrary: 'script' }), { code: 'computer/invalid-argument' });
  await assert.rejects(bridge.dispatchRpc('computer/browser', { input: { action: 'tabs' } }), { code: 'computer/invalid-argument' });
  locked = true;
  await assert.rejects(run({ action: 'tabs' }), { code: 'computer/screen-locked' });
  locked = false;
  assert.deepEqual(await run({ action: 'tabs' }), { ok: true });
  assert.deepEqual(calls, [{ owner, input: { action: 'tabs' } }]);
  for (const cancel of ['takeover', 'rpc_cancel', 'revoke']) {
    const ready = new Promise(resolve => { started = resolve; });
    const pending = run({ action: 'wait' }, 'op');
    await ready;
    if (cancel === 'takeover') sm.requestTakeover('owner');
    else await bridge.handleIncomingMessage({}, JSON.stringify({ t: cancel, id: 'op', ...owner }));
    await assert.rejects(pending, { code: cancel === 'takeover' ? 'computer/takeover-active' : 'computer/unavailable' });
    if (cancel === 'takeover') {
      await assert.rejects(run({ action: 'snapshot' }), { code: 'computer/takeover-active' });
      sm.releaseTakeover('owner');
    }
  }
});

test('CET-16: reverse-bridge mouse compares pre/post frame hashes and surfaces post-action capture errors', async t => {
  const sm = new ControlStateMachine();
  t.after(() => sm.dispose());
  const frameA = Buffer.from([0xff, 0xd8, 0x01, 0x01, 0xff, 0xd9]).toString('base64');
  const frameB = Buffer.from([0xff, 0xd8, 0x02, 0x02, 0xff, 0xd9]).toString('base64');
  let frames = [frameA, frameA];
  const capturedQualities = [];
  const helper = {
    isConnected: true,
    async getStatus() {
      return {
        pid: 1,
        bundleId: 'dev.cetus.computer-helper',
        screenLocked: false,
        tcc: { screenCapture: true, accessibility: true, postEvent: true },
        hidIdleSeconds: 20,
        humanIdleSeconds: 20,
        humanActive: false,
        display: {
          virtualReady: true, physicalDisplayCount: 0,
          primaryDisplayId: 1, primaryOriginX: 0, primaryOriginY: 0, primaryWidth: 1920, primaryHeight: 1080,
          botDisplayId: 2, originX: 1920, originY: 0, width: 1280, height: 800, scale: 1, screenLocked: false,
        },
        frontmostApp: { bundleId: 'com.apple.TextEdit', name: 'TextEdit', pid: 42 },
        botDisplayWindows: [],
      };
    },
    async captureFrame(quality) {
      capturedQualities.push(quality);
      const jpegBase64 = frames.shift() ?? frameA;
      return { frameSeq: 1, timestampMs: Date.now(), width: 1280, height: 800, mimeType: 'image/jpeg', byteLength: 6, jpegBase64 };
    },
    async mouse() {
      return { ok: true, delivered: true, deliveryMethod: 'post_to_pid', stateChanged: false };
    },
  };
  const bridge = new ReverseBridgeClient({
    url: 'ws://127.0.0.1:8789/internal/computer/v1',
    authToken: randomBytes(32).toString('hex'),
    controlState: sm,
    helper,
    sensitiveAppPolicy: new SensitiveAppPolicy(),
    execRunner: new ExecRunner(),
    streamServer: { activeClientCount: 0, tailnetUrl: 'wss://100.102.47.126:18790/computer/v1/stream' },
    tls: { spkiFingerprint: 'x', tlsSpkiSha256B64: 'x' },
    postActionCaptureDelayMs: 0,
  });

  // 1. Identical pre/post frames (captured at the exact same JPEG quality) -> frameChanged: false
  frames = [frameA, frameA];
  capturedQualities.length = 0;
  const rSame = await bridge.dispatchRpc('computer/mouse', { action: 'click', x: 100, y: 100, captureAfter: true });
  assert.equal(capturedQualities.length, 2);
  assert.equal(capturedQualities[0], capturedQualities[1], 'pre and post capture must use identical JPEG quality');
  assert.equal(rSame.frameChanged, false);
  assert.equal(rSame.stateChanged, false);

  // 2. Changed post frame -> frameChanged: true
  frames = [frameA, frameB];
  const rDiff = await bridge.dispatchRpc('computer/mouse', { action: 'click', x: 100, y: 100, captureAfter: true });
  assert.equal(rDiff.frameChanged, true);

  // 3. Post-action capture failure is surfaced instead of swallowed
  frames = [frameA];
  const origCapture = helper.captureFrame;
  let calls = 0;
  helper.captureFrame = async () => {
    calls += 1;
    if (calls === 2) {
      const err = new Error('capture failed');
      err.code = 'computer/permission-missing';
      throw err;
    }
    return origCapture();
  };
  const rErr = await bridge.dispatchRpc('computer/mouse', { action: 'click', x: 100, y: 100, captureAfter: true });
  assert.equal(rErr.postActionCaptureError, 'computer/unavailable');
});
