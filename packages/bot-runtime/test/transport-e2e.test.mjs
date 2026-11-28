import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { WebSocket } from "ws";
import {
  BOT_CAP_CORE,
  BOT_CAP_SEARCH,
  b64urlEncode,
  base64Decode,
  base64Encode,
  computeBotBindingId,
  encodeBotFrame,
  parseBotServerFrame,
} from "@dsh-mobile/protocol";
import {
  BotAppHandshakeClient,
  createBotRuntimeServer,
  generateBotEd25519KeyPair,
  nodeSha256Hex,
  signBotEnvelope,
} from "../lib/index.js";

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function createWsTestClient(url) {
  const ws = new WebSocket(url);
  const queue = [];
  const waiters = [];
  let closed = false;
  let closeInfo = null;

  const pushFrame = frame => {
    const idx = waiters.findIndex(w => w.predicate(frame));
    if (idx !== -1) {
      const [w] = waiters.splice(idx, 1);
      clearTimeout(w.timer);
      w.resolve(frame);
    } else {
      queue.push(frame);
    }
  };

  ws.on("message", raw => {
    const frame = parseBotServerFrame(raw.toString("utf8"));
    pushFrame(frame);
  });

  ws.on("close", (code, reason) => {
    closed = true;
    closeInfo = { code, reason: reason.toString("utf8") };
    for (const w of waiters.splice(0)) {
      clearTimeout(w.timer);
      w.reject(new Error(`WebSocket closed (${code}) while waiting for frame`));
    }
  });

  const openPromise = new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });

  let rpcSeq = 0;

  return {
    ws,
    async waitOpen() {
      await openPromise;
    },
    send(frame) {
      ws.send(encodeBotFrame(frame));
    },
    waitForFrame(predicate, timeoutMs = 8_000) {
      const idx = queue.findIndex(predicate);
      if (idx !== -1) {
        return Promise.resolve(queue.splice(idx, 1)[0]);
      }
      if (closed) {
        return Promise.reject(new Error(`WebSocket already closed (${closeInfo?.code})`));
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const pos = waiters.findIndex(w => w.resolve === resolve);
          if (pos !== -1) waiters.splice(pos, 1);
          reject(new Error(`Timed out waiting for frame after ${timeoutMs}ms; queued=${JSON.stringify(queue.map(f => f.t))}`));
        }, timeoutMs);
        waiters.push({ predicate, resolve, reject, timer });
      });
    },
    async rpc(method, args = {}) {
      const id = `rpc_${++rpcSeq}`;
      this.send({ t: "req", id, method, args });
      return this.waitForFrame(f => f.t === "res" && f.id === id);
    },
    async handshake(appClient, caps = [BOT_CAP_CORE, BOT_CAP_SEARCH]) {
      const offer = appClient.createOffer(caps);
      this.send(offer);
      const challengeOrReject = await this.waitForFrame(
        f => f.t === "bot/challenge" || f.t === "bot/rejected",
      );
      if (challengeOrReject.t === "bot/rejected") return challengeOrReject;
      const appResp = appClient.respondToChallenge(challengeOrReject);
      assert.equal(appResp.ok, true, `App challenge check failed: ${JSON.stringify(appResp)}`);
      this.send(appResp.hello);
      return this.waitForFrame(f => f.t === "bot/accepted" || f.t === "bot/rejected");
    },
    drainQueued() {
      return queue.splice(0);
    },
    async waitClose(timeoutMs = 5_000) {
      if (closed) return closeInfo;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("waitClose timed out")), timeoutMs);
        ws.once("close", (code, reason) => {
          clearTimeout(timer);
          resolve({ code, reason: reason.toString("utf8") });
        });
      });
    },
    close() {
      if (!closed && ws.readyState === WebSocket.OPEN) {
        ws.close();
      } else if (!closed) {
        ws.terminate();
      }
    },
  };
}

function createSlowOrScriptedModel(handler) {
  return {
    specificationVersion: "v2",
    provider: "m1-e2e-mock",
    modelId: "m1-e2e",
    supportedUrls: {},
    async doStream(options) {
      const stream = new ReadableStream({
        async start(controller) {
          try {
            await handler(controller, options);
            controller.close();
          } catch (err) {
            controller.error(err);
          }
        },
      });
      return { stream };
    },
    async doGenerate() {
      return {
        finishReason: "stop",
        usage: { inputTokens: 2, outputTokens: 2, totalTokens: 4 },
        content: [{ type: "text", text: "ok" }],
        warnings: [],
      };
    },
  };
}

function createE2eHarness(modelHandler) {
  const dir = mkdtempSync(join(tmpdir(), "cetus-m1-e2e-"));
  const baseNow = Date.now();
  let currentNow = baseNow;

  const gatewayKey = generateBotEd25519KeyPair();
  const nodeKey = generateBotEd25519KeyPair();
  const deviceKey = generateBotEd25519KeyPair();

  const platformId = "plat_cetus_e2e";
  const platformOrigin = "https://platform.example.com";
  const nodeId = "bn_0123456789abcdef0123456789abcdef";
  const botId = "bot_assistant";
  const accountId = `acc_${b64urlEncode(randomBytes(16))}`;
  const registrationId = `reg_${b64urlEncode(randomBytes(16))}`;
  const deviceId = "d_0123456789abcdef0123456789abcdef";
  const loginSessionId = `ls_${b64urlEncode(randomBytes(16))}`;
  const leaseId = `lease_${b64urlEncode(randomBytes(16))}`;

  const keyset = {
    schemaVersion: 1,
    issuer: platformId,
    version: 1,
    issuedAt: baseNow - 60_000,
    expiresAt: baseNow + 6 * 86_400_000,
    keys: [
      {
        kid: "gw_e2e_k1",
        algorithm: "Ed25519",
        publicKey: gatewayKey.publicKeyB64Url,
        purposes: ["bot-lease", "bot-policy", "bot-login-revocation"],
        notBefore: baseNow - 60_000,
        expiresAt: baseNow + 6 * 86_400_000,
      },
    ],
  };

  const authEpoch = { account: 1, node: 1, registration: 1, botGrant: 1 };
  const bindingId = computeBotBindingId(
    {
      platformId,
      platformOrigin,
      nodeId,
      botId,
      accountId,
      registrationId,
      deviceId,
      deviceKeyFingerprint: deviceKey.fingerprint,
    },
    nodeSha256Hex,
  );

  const binding = {
    schemaVersion: 1,
    platformId,
    platformOrigin,
    nodeId,
    botId,
    accountId,
    registrationId,
    deviceId,
    deviceKeyFingerprint: deviceKey.fingerprint,
    bindingId,
    transport: "public-wss",
    socketUrl: "wss://bots.example.com/bot/v1",
    tlsSpkiSha256B64: null,
    nodePublicKey: nodeKey.publicKeyB64Url,
    nodeKeyFingerprint: nodeKey.fingerprint,
    definitionRevision: 1,
    grantEpoch: 1,
    leaseId,
    expiresAt: baseNow + 3_600_000,
  };

  const signedLease = signBotEnvelope(
    {
      schemaVersion: 1,
      purpose: "bot-lease",
      issuer: platformId,
      audience: { kind: "bot-node", nodeId },
      kid: "gw_e2e_k1",
      payload: {
        schemaVersion: 1,
        nodeId,
        botId,
        accountId,
        registrationId,
        deviceId,
        leaseId,
        loginSessionId,
        deviceKeyFingerprint: deviceKey.fingerprint,
        authEpoch,
        policyRevision: 1,
        issuedAt: baseNow - 1_000,
        expiresAt: baseNow + 3_600_000,
        loginAbsoluteExpiresAt: baseNow + 7 * 86_400_000,
      },
    },
    gatewayKey.privateKey,
  );

  let policyRev = 1;
  const makePolicy = (patch = {}) =>
    signBotEnvelope(
      {
        schemaVersion: 1,
        purpose: "bot-policy",
        issuer: platformId,
        audience: { kind: "bot-node", nodeId },
        kid: "gw_e2e_k1",
        payload: {
          schemaVersion: 1,
          nodeId,
          policyRevision: policyRev++,
          nodeEpoch: 1,
          nodeStatus: "enabled",
          nodeApproval: "approved",
          issuedAt: baseNow - 1_000,
          expiresAt: baseNow + 3_600_000,
          bots: [
            {
              botId,
              status: "enabled",
              definitionRevision: 1,
              allowedModels: ["mock/model-a", "mock/model-b"],
              capabilityPacks: ["core", "search"],
            },
          ],
          grants: [
            {
              botId,
              accountId,
              role: "user",
              status: "enabled",
              grantEpoch: 1,
            },
          ],
          subjectEpochs: [
            {
              nodeId,
              botId,
              accountId,
              registrationId,
              deviceId,
              devicePublicKey: deviceKey.publicKeyB64Url,
              deviceKeyFingerprint: deviceKey.fingerprint,
              authEpoch,
              accountStatus: "active",
              registrationStatus: "enabled",
              registrationApproval: "approved",
            },
          ],
          revokedLoginSessions: [],
          ...patch,
        },
      },
      gatewayKey.privateKey,
    );

  const model = createSlowOrScriptedModel(modelHandler);
  const getTime = () => ({
    now: currentNow,
    lastTrustedNow: baseNow,
    trusted: true,
  });

  const runtime = createBotRuntimeServer({
    config: {
      nodeId,
      platformId,
      platformOrigin,
      dataDir: dir,
      listenHost: "127.0.0.1",
      listenPort: 0,
      bots: [
        {
          botId,
          displayName: "E2E Assistant",
          description: "End-to-end test bot",
          definitionRevision: 1,
          systemPrompt: "Helpful assistant",
          defaultModel: "mock/model-a",
          allowedModels: ["mock/model-a", "mock/model-b"],
          capabilityPacks: ["core", "search"],
        },
      ],
    },
    nodeKeyPair: nodeKey,
    getTime,
    modelResolver: () => model,
    accessCheckIntervalMs: 100,
    schedulerTickIntervalMs: 500,
  });

  runtime.ledger.advanceTrustedClock(baseNow, baseNow);
  runtime.ledger.saveKeyset(keyset, baseNow);
  runtime.admission.applySignedPolicy(makePolicy());

  const makeAppClient = () =>
    new BotAppHandshakeClient({
      binding,
      lease: signedLease,
      deviceKeyPair: deviceKey,
      time: getTime,
    });

  return {
    dir,
    runtime,
    botId,
    accountId,
    makePolicy,
    makeAppClient,
    advanceNow: ms => {
      currentNow += ms;
    },
    async cleanup() {
      await runtime.stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe("M1 /bot/v1 WebSocket E2E closed loop", () => {
  test(
    "handshake -> streaming -> cancel -> disconnect/afterSeq recovery -> tool approval -> schedule CRUD -> attachments/deliverables -> in-flight revocation",
    { timeout: 45_000 },
    async () => {
      let releaseSlowTurn = null;
      let releaseRevokeTurn = null;
      let approvalCallSeq = 0;

      const fx = createE2eHarness(async (controller, options) => {
        const msgs = Array.isArray(options?.prompt) ? options.prompt : [];
        const lastMsg = msgs[msgs.length - 1];
        const isAfterToolResult = lastMsg?.role === "tool";
        const lastUserMsg = [...msgs].reverse().find(m => m.role === "user");
        const prompt = JSON.stringify(lastUserMsg ?? lastMsg ?? "");
        const lastToolText = isAfterToolResult ? JSON.stringify(lastMsg) : "";

        // 1. Streaming hello turn
        if (!isAfterToolResult && prompt.includes("CASE_STREAM_HELLO")) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          controller.enqueue({ type: "text-start", id: "t1" });
          controller.enqueue({ type: "text-delta", id: "t1", delta: "Hello " });
          await sleep(15);
          controller.enqueue({ type: "text-delta", id: "t1", delta: "Cetus!" });
          controller.enqueue({ type: "text-end", id: "t1" });
          controller.enqueue({
            type: "finish",
            finishReason: "stop",
            usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
          });
          return;
        }

        // 2. Cancellable turn
        if (!isAfterToolResult && prompt.includes("CASE_CANCEL_ME")) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          controller.enqueue({ type: "text-start", id: "t1" });
          controller.enqueue({ type: "text-delta", id: "t1", delta: "Working..." });
          for (let i = 0; i < 60; i++) {
            if (options?.abortSignal?.aborted) return;
            await sleep(25);
          }
          controller.enqueue({ type: "text-delta", id: "t1", delta: "never reached" });
          controller.enqueue({ type: "text-end", id: "t1" });
          controller.enqueue({
            type: "finish",
            finishReason: "stop",
            usage: { inputTokens: 2, outputTokens: 2, totalTokens: 4 },
          });
          return;
        }

        // 3. Reconnect & afterSeq recovery turn
        if (!isAfterToolResult && prompt.includes("CASE_RECONNECT_STREAM")) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          controller.enqueue({ type: "text-start", id: "t1" });
          controller.enqueue({ type: "text-delta", id: "t1", delta: "chunk-1|" });
          await new Promise(resolve => {
            releaseSlowTurn = resolve;
          });
          controller.enqueue({ type: "text-delta", id: "t1", delta: "chunk-2|" });
          await sleep(20);
          controller.enqueue({ type: "text-delta", id: "t1", delta: "chunk-3" });
          controller.enqueue({ type: "text-end", id: "t1" });
          controller.enqueue({
            type: "finish",
            finishReason: "stop",
            usage: { inputTokens: 6, outputTokens: 6, totalTokens: 12 },
          });
          return;
        }

        // 4. Tool confirmation card (decline & approve)
        if (prompt.includes("CASE_APPROVAL_TOOL")) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          if (!isAfterToolResult) {
            approvalCallSeq++;
            controller.enqueue({
              type: "tool-call",
              toolCallId: `tc_e2e_${approvalCallSeq}`,
              toolName: "bot_schedule_create",
              input: JSON.stringify({
                name: "e2e-sched",
                cron: "0 8 * * *",
                prompt: "Daily E2E digest",
              }),
              providerExecuted: false,
            });
            controller.enqueue({
              type: "finish",
              finishReason: "tool-calls",
              usage: { inputTokens: 5, outputTokens: 4, totalTokens: 9 },
            });
            return;
          }
          const declined = lastToolText.includes("declined") || lastToolText.includes("not approved");
          controller.enqueue({ type: "text-start", id: "t1" });
          controller.enqueue({
            type: "text-delta",
            id: "t1",
            delta: declined ? "Tool declined by user." : "Tool approved and schedule saved.",
          });
          controller.enqueue({ type: "text-end", id: "t1" });
          controller.enqueue({
            type: "finish",
            finishReason: "stop",
            usage: { inputTokens: 6, outputTokens: 5, totalTokens: 11 },
          });
          return;
        }

        // 5. In-flight revocation turn
        if (!isAfterToolResult && prompt.includes("CASE_REVOKE_IN_FLIGHT")) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          controller.enqueue({ type: "text-start", id: "t1" });
          controller.enqueue({ type: "text-delta", id: "t1", delta: "part-before-revoke" });
          await new Promise(resolve => {
            releaseRevokeTurn = resolve;
          });
          for (let i = 0; i < 40; i++) {
            if (options?.abortSignal?.aborted) return;
            await sleep(25);
            controller.enqueue({ type: "text-delta", id: "t1", delta: "." });
          }
          controller.enqueue({ type: "text-end", id: "t1" });
          controller.enqueue({
            type: "finish",
            finishReason: "stop",
            usage: { inputTokens: 2, outputTokens: 2, totalTokens: 4 },
          });
          return;
        }

        // Default quick response (e.g. attachment turn)
        controller.enqueue({ type: "stream-start", warnings: [] });
        controller.enqueue({ type: "text-start", id: "t1" });
        controller.enqueue({
          type: "text-delta",
          id: "t1",
          delta: prompt.includes("hello-att.txt") ? "Received attachment hello-att.txt" : "ok",
        });
        controller.enqueue({ type: "text-end", id: "t1" });
        controller.enqueue({
          type: "finish",
          finishReason: "stop",
          usage: { inputTokens: 3, outputTokens: 3, totalTokens: 6 },
        });
      });

      const clients = [];
      const openClient = async url => {
        const c = createWsTestClient(url);
        clients.push(c);
        await c.waitOpen();
        return c;
      };

      try {
        const { host, port, url } = await fx.runtime.start();

        // Check /healthz
        const healthResp = await fetch(`http://${host}:${port}/healthz`);
        assert.equal(healthResp.status, 200);
        const healthBody = await healthResp.json();
        assert.equal(healthBody.ok, true);
        assert.equal(healthBody.protocol, "bot/v1");

        // Unauthenticated RPC is rejected
        const unauthClient = await openClient(url);
        unauthClient.send({ t: "req", id: "u1", method: "bot/history", args: {} });
        const unauthErr = await unauthClient.waitForFrame(f => f.t === "error");
        assert.equal(unauthErr.error.code, "protocol/not-authenticated");
        await unauthClient.waitClose();

        // --- 1. Handshake + ping/pong + model preference ---
        const c1 = await openClient(url);
        const accepted = await c1.handshake(fx.makeAppClient());
        assert.equal(accepted.t, "bot/accepted");
        assert.deepEqual(accepted.context.modelCatalog, ["mock/model-a", "mock/model-b"]);

        c1.send({ t: "ping", at: Date.now() });
        const pong = await c1.waitForFrame(f => f.t === "pong");
        assert.equal(pong.t, "pong");

        const badModelRes = await c1.rpc("bot/model/set", { model: "evil/unlisted" });
        assert.equal(badModelRes.ok, false);
        assert.equal(badModelRes.error.code, "turn/model-not-allowed");

        const goodModelRes = await c1.rpc("bot/model/set", { model: "mock/model-b" });
        assert.equal(goodModelRes.ok, true);
        assert.equal(goodModelRes.value.model, "mock/model-b");

        // --- 2. Streaming send + monotonic (turnId, seq) + history ---
        const sendRes = await c1.rpc("bot/turn/send", {
          requestId: "req_stream_1",
          text: "CASE_STREAM_HELLO",
        });
        assert.equal(sendRes.ok, true);
        const started = await c1.waitForFrame(f => f.t === "bot/turn/started");
        assert.equal(started.seq, 1);
        assert.equal(started.model, "mock/model-b");

        const deltas = [];
        let lastSeq = started.seq;
        while (true) {
          const ev = await c1.waitForFrame(
            f => f.t === "bot/turn/delta" || f.t === "bot/turn/terminal",
          );
          assert.ok(ev.seq > lastSeq, "seq must strictly increase");
          lastSeq = ev.seq;
          if (ev.t === "bot/turn/delta") {
            deltas.push(ev.delta);
          } else {
            assert.equal(ev.status, "completed");
            assert.equal(ev.text, "Hello Cetus!");
            break;
          }
        }
        assert.equal(deltas.join(""), "Hello Cetus!");

        const histRes = await c1.rpc("bot/history", { limit: 10 });
        assert.equal(histRes.ok, true);
        assert.ok(histRes.value.items.length >= 2);

        // --- 3. Turn cancellation ---
        const cancelSend = await c1.rpc("bot/turn/send", {
          requestId: "req_cancel_1",
          text: "CASE_CANCEL_ME",
        });
        assert.equal(cancelSend.ok, true);
        const cancelTurnId = cancelSend.value.turnId;
        await c1.waitForFrame(f => f.t === "bot/turn/delta" && f.turnId === cancelTurnId);
        const cancelRes = await c1.rpc("bot/turn/cancel", { turnId: cancelTurnId });
        assert.equal(cancelRes.ok, true);
        const cancelTerm = await c1.waitForFrame(
          f => f.t === "bot/turn/terminal" && f.turnId === cancelTurnId,
        );
        assert.equal(cancelTerm.status, "cancelled");

        // --- 4. Disconnect mid-turn + reconnect + afterSeq recovery ---
        const slowSend = await c1.rpc("bot/turn/send", {
          requestId: "req_reconnect_1",
          text: "CASE_RECONNECT_STREAM",
        });
        assert.equal(slowSend.ok, true);
        const slowTurnId = slowSend.value.turnId;
        const firstDelta = await c1.waitForFrame(
          f => f.t === "bot/turn/delta" && f.turnId === slowTurnId,
        );
        assert.equal(firstDelta.delta, "chunk-1|");
        const seenSeqBeforeDisconnect = firstDelta.seq;

        // Disconnect client 1 mid-turn, then let the turn finish emitting chunk-2 & chunk-3!
        c1.close();
        await c1.waitClose();
        releaseSlowTurn?.();
        await sleep(80);

        // Reconnect client 2 and subscribe from afterSeq = seenSeqBeforeDisconnect
        const c2 = await openClient(url);
        const accepted2 = await c2.handshake(fx.makeAppClient());
        assert.equal(accepted2.t, "bot/accepted");

        const subRes = await c2.rpc("bot/turn/subscribe", {
          turnId: slowTurnId,
          afterSeq: seenSeqBeforeDisconnect,
        });
        assert.equal(subRes.ok, true);
        assert.equal(subRes.value.gap, false);
        assert.ok(subRes.value.replayed >= 3);

        const replayedDeltas = [];
        let replaySeq = seenSeqBeforeDisconnect;
        while (true) {
          const ev = await c2.waitForFrame(
            f => (f.t === "bot/turn/delta" || f.t === "bot/turn/terminal") && f.turnId === slowTurnId,
          );
          assert.ok(ev.seq > replaySeq);
          replaySeq = ev.seq;
          if (ev.t === "bot/turn/delta") {
            replayedDeltas.push(ev.delta);
          } else {
            assert.equal(ev.status, "completed");
            break;
          }
        }
        assert.equal(replayedDeltas.join(""), "chunk-2|chunk-3");

        // --- 5. Tool confirmation card: decline then approve (with mismatch & replay rejection) ---
        const declineSend = await c2.rpc("bot/turn/send", {
          requestId: "req_confirm_decline",
          text: "CASE_APPROVAL_TOOL please create schedule",
        });
        assert.equal(declineSend.ok, true);
        const cfmReq1 = await c2.waitForFrame(f => f.t === "bot/confirm/request");
        const declineRpc = await c2.rpc("bot/confirm/respond", {
          confirmId: cfmReq1.confirmation.confirmId,
          turnId: cfmReq1.confirmation.turnId,
          toolCallId: cfmReq1.confirmation.toolCallId,
          argsDigest: cfmReq1.confirmation.argsDigest,
          decision: { approved: false, reason: "user declined in e2e" },
        });
        assert.equal(declineRpc.ok, true);
        const cfmClosed1 = await c2.waitForFrame(f => f.t === "bot/confirm/closed");
        assert.equal(cfmClosed1.reason, "declined");
        const declineTerm = await c2.waitForFrame(
          f => f.t === "bot/turn/terminal" && f.turnId === declineSend.value.turnId,
        );
        assert.equal(declineTerm.status, "completed");
        assert.equal((await c2.rpc("bot/schedule/list", {})).value.schedules.length, 0);

        // Approve path
        const approveSend = await c2.rpc("bot/turn/send", {
          requestId: "req_confirm_approve",
          text: "CASE_APPROVAL_TOOL yes create it",
        });
        assert.equal(approveSend.ok, true);
        const cfmReq2 = await c2.waitForFrame(f => f.t === "bot/confirm/request");

        // Tampered argsDigest rejected without consuming
        const badDigestRpc = await c2.rpc("bot/confirm/respond", {
          confirmId: cfmReq2.confirmation.confirmId,
          turnId: cfmReq2.confirmation.turnId,
          toolCallId: cfmReq2.confirmation.toolCallId,
          argsDigest: "0".repeat(64),
          decision: { approved: true },
        });
        assert.equal(badDigestRpc.ok, false);
        assert.equal(badDigestRpc.error.code, "confirm/mismatch");

        // Valid approval succeeds
        const okApproveRpc = await c2.rpc("bot/confirm/respond", {
          confirmId: cfmReq2.confirmation.confirmId,
          turnId: cfmReq2.confirmation.turnId,
          toolCallId: cfmReq2.confirmation.toolCallId,
          argsDigest: cfmReq2.confirmation.argsDigest,
          decision: { approved: true },
        });
        assert.equal(okApproveRpc.ok, true);

        // Replay rejected (single-use)
        const replayConfirmRpc = await c2.rpc("bot/confirm/respond", {
          confirmId: cfmReq2.confirmation.confirmId,
          turnId: cfmReq2.confirmation.turnId,
          toolCallId: cfmReq2.confirmation.toolCallId,
          argsDigest: cfmReq2.confirmation.argsDigest,
          decision: { approved: true },
        });
        assert.equal(replayConfirmRpc.ok, false);
        assert.equal(replayConfirmRpc.error.code, "confirm/already-consumed");

        const cfmClosed2 = await c2.waitForFrame(
          f => f.t === "bot/confirm/closed" && f.confirmId === cfmReq2.confirmation.confirmId,
        );
        assert.equal(cfmClosed2.reason, "approved");
        const approveTerm = await c2.waitForFrame(
          f => f.t === "bot/turn/terminal" && f.turnId === approveSend.value.turnId,
        );
        assert.equal(approveTerm.status, "completed");

        // --- 6. Schedule CRUD over WS ---
        const listAfterApprove = await c2.rpc("bot/schedule/list", {});
        assert.equal(listAfterApprove.ok, true);
        assert.equal(listAfterApprove.value.schedules.length, 1);

        const createdSched = await c2.rpc("bot/schedule/create", {
          name: "rpc-created",
          cron: "0 12 * * *",
          prompt: "Noon check",
        });
        assert.equal(createdSched.ok, true);
        const rpcSchedId = createdSched.value.schedule.scheduleId;

        const updatedSched = await c2.rpc("bot/schedule/update", {
          scheduleId: rpcSchedId,
          prompt: "Noon check updated",
        });
        assert.equal(updatedSched.ok, true);
        assert.equal(updatedSched.value.schedule.prompt, "Noon check updated");

        const pausedSched = await c2.rpc("bot/schedule/pause", { scheduleId: rpcSchedId });
        assert.equal(pausedSched.ok, true);

        const deletedSched = await c2.rpc("bot/schedule/delete", { scheduleId: rpcSchedId });
        assert.equal(deletedSched.ok, true);

        // --- 7. Attachment chunked upload + turn with attachment + deliverable chunked read ---
        const attBytes = Buffer.from("Line 1 of attachment\nLine 2 of attachment", "utf8");
        const attSha = createHash("sha256").update(attBytes).digest("hex");
        const beginRes = await c2.rpc("bot/attachment/begin", {
          uploadId: "up_e2e_1",
          fileName: "hello-att.txt",
          mimeType: "text/plain",
          totalBytes: attBytes.length,
          sha256: attSha,
        });
        assert.equal(beginRes.ok, true);
        assert.equal(
          (
            await c2.rpc("bot/attachment/chunk", {
              uploadId: "up_e2e_1",
              seq: 0,
              data: base64Encode(attBytes.subarray(0, 15)),
            })
          ).ok,
          true,
        );
        assert.equal(
          (
            await c2.rpc("bot/attachment/chunk", {
              uploadId: "up_e2e_1",
              seq: 1,
              data: base64Encode(attBytes.subarray(15)),
            })
          ).ok,
          true,
        );
        const commitRes = await c2.rpc("bot/attachment/commit", {
          uploadId: "up_e2e_1",
          sha256: attSha,
        });
        assert.equal(commitRes.ok, true);
        const attRef = commitRes.value.attachment;

        const attTurnRes = await c2.rpc("bot/turn/send", {
          requestId: "req_with_att",
          text: "Summarize attachment",
          attachments: [attRef],
        });
        assert.equal(attTurnRes.ok, true);
        const attTerm = await c2.waitForFrame(
          f => f.t === "bot/turn/terminal" && f.turnId === attTurnRes.value.turnId,
        );
        assert.equal(attTerm.status, "completed");
        assert.match(attTerm.text, /hello-att\.txt/);

        // Register a deliverable in user sandbox and read it in chunks over WS
        const dlvPayload = Buffer.from("DELIVERABLE-BYTES-".repeat(20), "utf8");
        const dlvSummary = await fx.runtime.sandbox.registerDeliverable(
          { botId: fx.botId, accountId: fx.accountId },
          { fileName: "output.txt", mimeType: "text/plain", data: dlvPayload },
        );
        const dlvBufs = [];
        let dlvOffset = 0;
        while (true) {
          const chunkRes = await c2.rpc("bot/deliverable/read", {
            deliverableId: dlvSummary.deliverableId,
            offset: dlvOffset,
            length: 100,
          });
          assert.equal(chunkRes.ok, true);
          dlvBufs.push(Buffer.from(base64Decode(chunkRes.value.data)));
          dlvOffset += chunkRes.value.length;
          if (chunkRes.value.eof) break;
        }
        assert.deepEqual(Buffer.concat(dlvBufs), dlvPayload);

        // --- 8. In-flight access revocation pushes bot/access/revoked, aborts turn, closes socket ---
        const revSend = await c2.rpc("bot/turn/send", {
          requestId: "req_revoke_mid_stream",
          text: "CASE_REVOKE_IN_FLIGHT",
        });
        assert.equal(revSend.ok, true);
        await c2.waitForFrame(f => f.t === "bot/turn/delta" && f.delta === "part-before-revoke");

        // Apply revoked BotGrant policy & enforce immediately!
        fx.runtime.admission.applySignedPolicy(
          fx.makePolicy({
            grants: [
              {
                botId: fx.botId,
                accountId: fx.accountId,
                role: "user",
                status: "revoked",
                grantEpoch: 2,
              },
            ],
          }),
        );
        releaseRevokeTurn?.();
        const revokedCount = await fx.runtime.server.enforcePolicyNow();
        assert.ok(revokedCount >= 1);

        const revokedFrame = await c2.waitForFrame(f => f.t === "bot/access/revoked");
        assert.equal(revokedFrame.botId, fx.botId);
        assert.equal(revokedFrame.accountId, fx.accountId);
        assert.equal(revokedFrame.reason, "grant_revoked");
        await c2.waitClose();

        // Reconnect attempt after revocation MUST be rejected with permission/denied
        const c3 = await openClient(url);
        const rejected = await c3.handshake(fx.makeAppClient());
        assert.equal(rejected.t, "bot/rejected");
        assert.equal(rejected.code, "permission/denied");
        await c3.waitClose();
      } finally {
        for (const c of clients) c.close();
        await fx.cleanup();
      }
    },
  );
});
