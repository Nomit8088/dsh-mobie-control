/**
 * Real Mac mini host end-to-end smoke verification (M1).
 * Uses a fake loopback bot-runtime reverse WS server and exercises:
 *  1. Dual virtual display creation pinned at (primaryWidth, 0) + out-of-bounds rejection
 *  2. Real macOS app (TextEdit) moved onto Bot secondary display via AXUIElement
 *  3. Precise click with cursor restoration + dual-mode Unicode & clipboard Chinese/English input (with pasteboard restore)
 *  4. ScreenCaptureKit Bot-display-only single-frame JPEG observe
 *  5. Real Tailscale utun TLS + SPKI 10 FPS binary JPEG stream, watch-only drop, human_takeover mutex, and E-Stop modifier release
 *  6. Clean shutdown & virtual display teardown
 *
 * Run AFTER granting Screen Recording + Accessibility TCC permissions to CetusComputerHelper.app:
 *   source /Volumes/EXT-1TB/toolchain/env.sh
 *   node packages/mac-computer-daemon/test/e2e-host-smoke.mjs
 */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { Agent as HttpsAgent } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as tlsConnect } from "node:tls";
import { promisify } from "node:util";
import { WebSocket, WebSocketServer } from "ws";
import {
  MacComputerDaemon,
  decodeStreamVideoFrame,
  localTailnetIpv4Addresses,
  resolveDaemonConfig,
} from "../lib/index.js";

const execFileAsync = promisify(execFile);

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function connectPinnedWs(url, expectedSpkiB64Url) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    let verifiedSpki = "";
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
        verifiedSpki = createHash("sha256").update(spkiDer).digest().toString("base64url");
        if (verifiedSpki !== expectedSpkiB64Url) {
          sock.destroy(new Error(`SPKI mismatch: expected ${expectedSpkiB64Url}, got ${verifiedSpki}`));
        }
      });
      return sock;
    };
    const ws = new WebSocket(url, { agent });
    ws.once("open", () => resolve({ ws, verifiedSpki }));
    ws.once("error", reject);
  });
}

function writeClipboard(text) {
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/pbcopy", [], { stdio: ["pipe", "ignore", "ignore"] });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`pbcopy exited with ${code}`));
    });
    child.stdin.end(text, "utf8");
  });
}

async function runSmoke() {
  const tailnetIps = localTailnetIpv4Addresses();
  assert.ok(tailnetIps.length > 0, "Tailscale IPv4 interface must be active on this Mac mini");
  const tailnetIp = tailnetIps[0];

  const workDir = await mkdtemp(join(tmpdir(), "cetus-m1-e2e-"));
  const authToken = randomBytes(32).toString("hex");
  const testDocPath = join(workDir, "cetus-m1-smoke.txt");
  await writeFile(testDocPath, "", "utf8");

  // 1. Start fake loopback bot-runtime reverse WS server.
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0, path: "/internal/computer/v1" });
  await new Promise((r) => wss.once("listening", r));
  const bridgePort = wss.address().port;

  let bridgeConn = null;
  let helloMsg = null;
  const pendingRpc = new Map();
  let rpcSeq = 1;
  const pushedStates = [];

  const helloReady = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out waiting for daemon hello")), 15_000);
    wss.on("connection", (ws, req) => {
      if (req.headers.authorization !== `Bearer ${authToken}`) {
        ws.close(4003, "unauthorized");
        return;
      }
      bridgeConn = ws;
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString("utf8"));
        if (msg.t === "hello") {
          helloMsg = msg;
          clearTimeout(timer);
          resolve(msg);
        } else if (msg.t === "state") {
          pushedStates.push(msg);
        } else if (msg.t === "rpc_result" && pendingRpc.has(msg.id)) {
          const fn = pendingRpc.get(msg.id);
          pendingRpc.delete(msg.id);
          fn(msg);
        }
      });
    });
  });

  const rpc = (method, params = {}, timeoutMs = 15_000) =>
    new Promise((resolve, reject) => {
      const id = rpcSeq++;
      const timer = setTimeout(() => {
        pendingRpc.delete(id);
        reject(new Error(`RPC ${method} timed out`));
      }, timeoutMs);
      pendingRpc.set(id, (res) => {
        clearTimeout(timer);
        resolve(res);
      });
      bridgeConn.send(JSON.stringify({ t: "rpc", id, method, params }));
    });

  const config = await resolveDaemonConfig({
    dataDir: workDir,
    socketPath: join(workDir, "h.sock"),
    authToken,
    reverseBridgeUrl: `ws://127.0.0.1:${bridgePort}/internal/computer/v1`,
    streamBindHost: tailnetIp,
    streamPort: 0,
    control: { hidYieldSeconds: 3, hidWaitTimeoutMs: 5_000 },
  });

  const daemon = new MacComputerDaemon({ config });
  let viewerWs = null;
  let openedTextEdit = false;

  try {
    console.log("[E2E] Starting MacComputerDaemon (launching CetusComputerHelper.app)...");
    const started = await daemon.start();
    const hello = await helloReady;

    // Verify Unix socket 0600 permissions.
    const sockStat = await stat(config.socketPath);
    assert.equal(sockStat.mode & 0o777, 0o600, "Helper Unix socket must be 0600");

    // 2. Verify TCC, dual virtual display layout, and right-side origin pinning.
    const helperStatus = await daemon.helper.getStatus();
    console.log("[E2E] Helper status:", JSON.stringify({
      pid: helperStatus.pid,
      bundleId: helperStatus.bundleId,
      screenLocked: helperStatus.screenLocked,
      tcc: helperStatus.tcc,
      display: helperStatus.display,
      hidIdleSeconds: helperStatus.hidIdleSeconds,
    }));

    assert.equal(helperStatus.screenLocked, false, "Mac screen must be unlocked for Layer 2 smoke test");
    assert.equal(helperStatus.tcc.screenCapture, true, "Screen Recording TCC must be granted");
    assert.equal(helperStatus.tcc.accessibility, true, "Accessibility TCC must be granted");
    assert.equal(helperStatus.tcc.postEvent, true, "PostEvent TCC must be granted");
    assert.equal(helperStatus.display.virtualReady, true, "Bot virtual display must be ready");
    assert.equal(helperStatus.display.width, 1280);
    assert.equal(helperStatus.display.height, 800);
    assert.equal(
      helperStatus.display.originX,
      helperStatus.display.primaryWidth,
      `Bot display originX (${helperStatus.display.originX}) must equal primaryWidth (${helperStatus.display.primaryWidth})`,
    );
    assert.equal(helperStatus.display.originY, 0, "Bot display originY must be 0");

    // Verify out-of-bounds coordinate rejection (physically impossible to click main screen).
    const oobNeg = await rpc("computer/mouse", { action: "click", x: -10, y: 100 });
    assert.equal(oobNeg.ok, false);
    assert.equal(oobNeg.error.code, "computer/invalid-argument");
    const oobOver = await rpc("computer/mouse", { action: "click", x: 1400, y: 100 });
    assert.equal(oobOver.ok, false);
    assert.equal(oobOver.error.code, "computer/invalid-argument");

    // 3. Verify MacHostProfile.
    const profileRes = await rpc("computer/profile");
    assert.equal(profileRes.ok, true);
    assert.ok(profileRes.result.osVersion.includes("macOS"));
    assert.equal(profileRes.result.display.virtualReady, true);
    assert.equal(profileRes.result.tcc.screenCapture, true);
    console.log("[E2E] Host profile OK:", profileRes.result.osVersion, profileRes.result.chip, "disks:", profileRes.result.disks.map((d) => d.mountPoint));

    // 4. Verify real app (TextEdit) moved onto Bot secondary display, precise click + cursor restore, and dual-mode Chinese/English input.
    await execFileAsync("/usr/bin/open", ["-a", "TextEdit", testDocPath]);
    openedTextEdit = true;
    await sleep(900);
    const appRes = await rpc("computer/app", {
      action: "focus",
      bundleId: "com.apple.TextEdit",
      moveToBotDisplay: true,
    });
    assert.equal(appRes.ok, true, `focus TextEdit failed: ${JSON.stringify(appRes)}`);
    assert.equal(appRes.result.movedToBotDisplay, true, "TextEdit window must move onto Bot display");
    console.log("[E2E] TextEdit moved to Bot display:", JSON.stringify(appRes.result.window));

    // Confirm TextEdit appears in botDisplayWindows.
    const stAfterMove = await daemon.helper.getStatus();
    const teWin = stAfterMove.botDisplayWindows.find((w) => w.bundleId === "com.apple.TextEdit");
    assert.ok(teWin, "TextEdit window must be visible on Bot secondary display");
    const clickX = Math.max(40, Math.min(1240, Math.round(teWin.x + teWin.width / 2)));
    const clickY = Math.max(80, Math.min(760, Math.round(teWin.y + teWin.height / 2)));

    // Set a clipboard sentinel so we prove clipboard mode restores the original clipboard cleanly.
    const sentinel = `CETUS_CLIPBOARD_SENTINEL_${Date.now()}`;
    await writeClipboard(sentinel);

    const clickRes = await rpc("computer/mouse", { action: "click", x: clickX, y: clickY, restoreCursor: true });
    assert.equal(clickRes.ok, true);
    assert.equal(clickRes.result.cursorRestored, true);

    const unicodeText = "Hello 鲸鱼座 Unicode";
    const uniRes = await rpc("computer/keyboard", { action: "type", mode: "unicode", text: unicodeText });
    assert.equal(uniRes.ok, true);
    assert.equal(uniRes.result.mode, "unicode");
    await sleep(150);

    const clipboardText = "\n第二行 Clipboard 中英文双模测试 OK";
    const clipRes = await rpc("computer/keyboard", { action: "type", mode: "clipboard", text: clipboardText });
    assert.equal(clipRes.ok, true);
    assert.equal(clipRes.result.mode, "clipboard");
    await sleep(250);

    // Save TextEdit document (Cmd+S) and verify disk contents + clipboard restoration.
    const saveRes = await rpc("computer/keyboard", { action: "hotkey", key: "s", modifiers: ["cmd"] });
    assert.equal(saveRes.ok, true);
    await sleep(400);

    const savedText = await readFile(testDocPath, "utf8");
    const { stdout: restoredClipboard } = await execFileAsync("/usr/bin/pbpaste", []);
    console.log("[E2E] TextEdit saved content:", JSON.stringify(savedText));
    assert.ok(savedText.includes(unicodeText), `Expected Unicode text in TextEdit file, got: ${JSON.stringify(savedText)}`);
    assert.ok(savedText.includes("第二行 Clipboard 中英文双模测试 OK"), `Expected clipboard text in TextEdit file, got: ${JSON.stringify(savedText)}`);
    assert.equal(restoredClipboard, sentinel, "Original clipboard contents must be restored after clipboard paste");

    // 5. Verify ScreenCaptureKit Bot-display-only single-frame JPEG observe.
    const obsRes = await rpc("computer/observe", { quality: 0.65 });
    assert.equal(obsRes.ok, true);
    const obsBuf = Buffer.from(obsRes.result.jpegBase64, "base64");
    assert.equal(obsRes.result.width, 1280);
    assert.equal(obsRes.result.height, 800);
    assert.equal(obsBuf[0], 0xff);
    assert.equal(obsBuf[1], 0xd8);
    assert.equal(obsBuf[obsBuf.length - 2], 0xff);
    assert.equal(obsBuf[obsBuf.length - 1], 0xd9);
    console.log(`[E2E] Observe snapshot OK: ${obsRes.result.width}x${obsRes.result.height}, ${obsBuf.length} bytes JPEG`);

    // 6. Verify real Tailscale utun TLS + SPKI 10 FPS binary stream, takeover mutex, and E-Stop modifier release.
    const openStreamRes = await rpc("computer/stream/open", {
      accountId: "acc_admin_smoke",
      deviceId: "dev_smoke_1",
      registrationId: "reg_smoke_1",
      authEpoch: { account: 1, node: 1 },
    });
    assert.equal(openStreamRes.ok, true);
    assert.equal(openStreamRes.result.spkiFingerprint, started.spkiFingerprint);
    assert.equal(openStreamRes.result.tlsSpkiSha256B64, started.tlsSpkiSha256B64);
    assert.ok(openStreamRes.result.tailnetUrl.startsWith(`wss://${tailnetIp}:`));

    const { ws, verifiedSpki } = await connectPinnedWs(
      openStreamRes.result.tailnetUrl,
      openStreamRes.result.spkiFingerprint,
    );
    viewerWs = ws;
    assert.equal(verifiedSpki, started.spkiFingerprint);

    const receivedFrames = [];
    const receivedTexts = [];
    ws.on("message", (data, isBinary) => {
      if (isBinary) {
        const frame = decodeStreamVideoFrame(Buffer.isBuffer(data) ? data : Buffer.from(data));
        receivedFrames.push(frame);
      } else {
        receivedTexts.push(JSON.parse(data.toString("utf8")));
      }
    });

    ws.send(JSON.stringify({
      t: "auth",
      sessionId: openStreamRes.result.sessionId,
      ticket: openStreamRes.result.ticket,
    }));
    await sleep(400);
    assert.ok(receivedTexts.some((m) => m.t === "ready"), "Viewer must receive ready message");
    assert.ok(receivedFrames.length >= 1, "Viewer must receive initial keyframe immediately");

    // Watch-only input must be silently dropped.
    const droppedBefore = daemon.streamServer.droppedInputsCount;
    ws.send(JSON.stringify({ t: "mouse", action: "move", x: 200, y: 200 }));
    await sleep(100);
    assert.equal(daemon.streamServer.droppedInputsCount, droppedBefore + 1);

    // Acquire human_takeover -> raises FPS to 10 & locks out Bot GUI actions!
    const takeoverRes = await rpc("computer/control", { action: "takeover", actor: "admin" });
    assert.equal(takeoverRes.ok, true);
    assert.equal(takeoverRes.result.controlMode, "human_takeover");

    const botBlockedRes = await rpc("computer/mouse", { action: "click", x: clickX, y: clickY });
    assert.equal(botBlockedRes.ok, false);
    assert.equal(botBlockedRes.error.code, "computer/takeover-active");

    // Generate continuous visual updates on Bot display over ~1.4s while streaming at 10 FPS.
    const framesBeforeTakeover = receivedFrames.length;
    const tStart = Date.now();
    for (let i = 0; i < 14; i += 1) {
      ws.send(JSON.stringify({
        t: "mouse",
        action: "move",
        x: Math.min(1200, clickX + (i % 2 === 0 ? i * 15 : -i * 15)),
        y: Math.min(750, clickY + (i % 3) * 20),
      }));
      ws.send(JSON.stringify({ t: "key", action: "type", mode: "unicode", text: String(i % 10) }));
      await sleep(95);
    }
    const elapsedSec = (Date.now() - tStart) / 1000;
    const takeoverFrames = receivedFrames.length - framesBeforeTakeover;
    const effectiveFps = takeoverFrames / elapsedSec;
    console.log(
      `[E2E] Tailnet utun (${tailnetIp}) 10 FPS stream: ${takeoverFrames} frames in ${elapsedSec.toFixed(2)}s (${effectiveFps.toFixed(1)} FPS), latest JPEG=${receivedFrames[receivedFrames.length - 1].jpeg.length}B`,
    );
    assert.ok(takeoverFrames >= 6, `Expected >= 6 frames during active 10 FPS takeover stream, got ${takeoverFrames}`);
    const lastF = receivedFrames[receivedFrames.length - 1];
    assert.equal(lastF.width, 1280);
    assert.equal(lastF.height, 800);
    assert.equal(lastF.jpeg[0], 0xff);
    assert.equal(lastF.jpeg[1], 0xd8);

    // E-Stop: releases all 8 modifiers, downgrades takeover to read-only.
    const estopRes = await rpc("computer/control", { action: "estop", actor: "admin" });
    assert.equal(estopRes.ok, true);
    assert.equal(estopRes.result.controlMode, "estop");
    assert.equal(estopRes.result.releasedModifiers, 8);

    // Release back to idle & receive fresh post-release observe snapshot.
    const releaseRes = await rpc("computer/control", { action: "release", actor: "admin" });
    assert.equal(releaseRes.ok, true);
    assert.equal(releaseRes.result.controlMode, "idle");
    assert.ok(releaseRes.result.observe && releaseRes.result.observe.ok === true);

    console.log("[E2E] ALL M1 HOST END-TO-END CHECKS PASSED!", {
      tailnetUrl: hello.stream.tailnetUrl,
      spkiFingerprint: hello.stream.spkiFingerprint,
      tlsSpkiSha256B64: hello.stream.tlsSpkiSha256B64,
      totalStreamFrames: receivedFrames.length,
      statePushes: pushedStates.length,
    });
  } finally {
    try {
      viewerWs?.close();
    } catch {}
    // Close our temporary TextEdit document cleanly via Helper Cmd+W (avoids AppleEvents Automation prompt).
    if (openedTextEdit && daemon.helper.isConnected) {
      try {
        await daemon.helper.keyboard({ action: "hotkey", key: "s", modifiers: ["cmd"] });
        await sleep(150);
        await daemon.helper.keyboard({ action: "hotkey", key: "w", modifiers: ["cmd"] });
        await sleep(150);
      } catch {}
    }
    await daemon.stop();
    await new Promise((r) => wss.close(() => r()));
    await rm(workDir, { recursive: true, force: true });
  }
}

runSmoke().catch((err) => {
  console.error("[E2E] FAILED:", err);
  process.exit(1);
});
