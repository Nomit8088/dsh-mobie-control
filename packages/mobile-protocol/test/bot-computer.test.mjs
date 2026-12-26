import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, test } from "node:test";
import {
  BOT_CAP_AUTO_REVIEW,
  BOT_CAP_REVIEW_ROUTING,
  BOT_CAP_COMPUTER,
  BOT_CAP_CORE,
  BOT_CAP_PRIVATE_APPROVAL,
  BOT_CAP_PRIVATE_RECORDS,
  BOT_CAP_THREADS,
  BOT_DEFAULT_LIMITS,
  BOT_ERROR_CODES,
  BOT_ERROR_DEFINITIONS,
  BOT_PROTOCOL_VERSION,
  b64urlEncode,
  encodeBotFrame,
  parseBotAccountPermissions,
  parseBotClientFrame,
  parseBotComputerContext,
  parseBotComputerControlArgs,
  parseBotComputerControlResult,
  parseBotComputerSettings,
  parseBotComputerSettingsSetArgs,
  parseBotComputerStateFrame,
  parseBotComputerStatusResult,
  parseBotComputerStreamCloseArgs,
  parseBotComputerStreamCloseResult,
  parseBotComputerStreamOpenResult,
  parseBotNodeCapabilitiesReport,
  parseBotServerFrame,
  parseMacBrowserAction,
  parseMacBrowserEvidence,
  parseMacHostProfile,
} from "../lib/index.js";

const VALID_SPKI_B64URL = b64urlEncode(randomBytes(32)); // 43-char unpadded base64url
const STD_B64_44 = randomBytes(32).toString("base64"); // 44-char standard base64 with '='

function sampleComputerContext(overrides = {}) {
  return {
    enabled: true,
    daemonOnline: true,
    displayReady: true,
    screenLocked: false,
    tccReady: true,
    execEnabled: true,
    controlMode: "idle",
    display: { width: 1280, height: 800 },
    ...overrides,
  };
}

function sampleHostProfile(overrides = {}) {
  return {
    collectedAt: 1_900_000_000_000,
    osVersion: "macOS 15.4.1 (24E263)",
    chip: "Apple M4",
    cpuCores: 10,
    memoryGb: 16.0,
    memoryFreeGb: 7.4,
    disks: [
      { mountPoint: "/", totalGb: 460.4, freeGb: 211.8 },
      { mountPoint: "/Volumes/EXT-1TB", totalGb: 931.5, freeGb: 512.3 },
    ],
    display: {
      width: 1280,
      height: 800,
      scale: 2.0,
      virtualReady: true,
      screenLocked: false,
    },
    tcc: {
      screenCapture: true,
      accessibility: true,
      postEvent: true,
    },
    frontmostApp: "Safari",
    botDisplayWindows: [
      { app: "Safari", title: "Example" },
    ],
    installedApps: ["Safari", "Finder", "Terminal"],
    availableClis: ["git", "node", "python3"],
    ...overrides,
  };
}

function sampleAcceptedContext(overrides = {}) {
  const accountId = `acc_${b64urlEncode(randomBytes(16))}`;
  const botId = "bot_0123456789abcdef";
  return {
    schemaVersion: 1,
    protocolVersion: BOT_PROTOCOL_VERSION,
    nodeId: "bn_0123456789abcdef0123456789abcdef",
    botId,
    accountId,
    registrationId: `reg_${b64urlEncode(randomBytes(16))}`,
    deviceId: "d_0123456789abcdef0123456789abcdef",
    leaseId: `lease_${b64urlEncode(randomBytes(16))}`,
    bindingId: `bb_${"0".repeat(32)}`,
    threadId: `main:${botId}:${accountId}`,
    negotiatedCaps: [BOT_CAP_CORE],
    limits: {
      maxFrameBytes: BOT_DEFAULT_LIMITS.maxFrameBytes,
      maxAttachmentBytes: BOT_DEFAULT_LIMITS.maxAttachmentBytes,
      maxAttachmentChunkBytes: BOT_DEFAULT_LIMITS.maxAttachmentChunkBytes,
      maxDeliverableChunkBytes: BOT_DEFAULT_LIMITS.maxDeliverableChunkBytes,
      confirmationTtlMs: BOT_DEFAULT_LIMITS.confirmationTtlMs,
    },
    authEpoch: { node: 1, account: 1, botGrant: 1, registration: 1 },
    policyRevision: 1,
    leaseExpiresAt: 2_000_000_000_000,
    policyExpiresAt: 2_000_000_000_000,
    selectedModel: "openai/gpt-4.1",
    modelCatalog: ["openai/gpt-4.1"],
    capabilityPacks: ["core"],
    activeTurn: null,
    pendingConfirmations: [],
    ...overrides,
  };
}

describe("bot-computer protocol contracts and backward compatibility", () => {
  test("auto-review requires explicit stage, private approval, threads and computer access", () => {
    const caps = [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_COMPUTER, BOT_CAP_AUTO_REVIEW];
    const legacy = sampleAcceptedContext({ negotiatedCaps: caps });
    const parse = context => parseBotServerFrame(encodeBotFrame({ t: "bot/accepted", context })).context;
    assert.deepEqual(parse(legacy), legacy, "mere capability echo adds no privileges");
    const accepted = { ...legacy, computer: sampleComputerContext(), autoReview: "shadow", privateApproval: true,
      privateRecords: true, threadsSummary: { activeThreadId: legacy.threadId, totalCount: 1 } };
    assert.deepEqual(parse(accepted), accepted);
    const routed = { ...accepted, negotiatedCaps: [...caps, BOT_CAP_REVIEW_ROUTING] };
    assert.equal(parse(routed).reviewRouting, undefined);
    assert.equal(parse({ ...routed, reviewRouting: true }).reviewRouting, true);
    assert.throws(() => parse({ ...accepted, reviewRouting: true }));
    assert.throws(() => parse({ ...routed, autoReview: undefined, reviewRouting: true }));
    assert.throws(() => parse({ ...routed, reviewRouting: false }));
    assert.equal(parse({ ...accepted, autoReview: "enforce" }).autoReview, "enforce");
    for (const autoReview of [true, false, null, "smart", "off"]) assert.throws(() => parse({ ...accepted, autoReview }));
    for (const cap of caps.slice(1)) assert.throws(() => parse({ ...accepted, negotiatedCaps: caps.filter(c => c !== cap) }));
    for (const key of ["computer", "privateApproval", "privateRecords", "threadsSummary"]) {
      const partial = { ...accepted };
      delete partial[key];
      assert.throws(() => parse(partial));
    }
  });

  test("auto-review preferences require revision and cannot persist a trust grant", () => {
    const legacy = { enabled: true, revision: 2, execPolicy: "always_ask" };
    assert.deepEqual(parseBotComputerSettings(legacy), legacy);
    for (const autoReview of [{ mode: "manual" }, { mode: "smart" }, { mode: "smart", reviewModelId: "authorized/model" }]) {
      const value = { ...legacy, autoReview };
      assert.deepEqual(parseBotComputerSettings(value), value);
      const req = { t: "req", id: "review", method: "bot/computer/settings/set", args: { autoReview, expectedRevision: 2 } };
      assert.deepEqual(parseBotClientFrame(encodeBotFrame(req)), req);
      assert.equal(parseBotComputerSettingsSetArgs({ autoReview }), null);
      assert.equal(parseBotComputerSettingsSetArgs({ autoReview, expectedRevision: 0 }), null);
    }
    for (const autoReview of [null, {}, { mode: "trust" }, { mode: "smart", scopeId: "scope" },
      { mode: "manual", stage: "enforce" }, ...["", "a b", "a".repeat(161), null].map(reviewModelId => ({ mode: "smart", reviewModelId }))]) {
      assert.equal(parseBotComputerSettings({ ...legacy, autoReview }), null);
      assert.equal(parseBotComputerSettingsSetArgs({ autoReview, expectedRevision: 1 }), null);
    }
  });

  test("browser evidence has a closed target vocabulary, exact fields and an accessor-safe snapshot", () => {
    const evidence = { action: "click", kind: "paginate", field: "page", value: "2", origin: "https://gitlab.com",
      project: "group/team/project", projectHash: "d".repeat(64), targetHash: "a".repeat(64), ref: "e3",
      tabId: "01234567-89ab-4cde-8012-3456789abcde", token: "11234567-89ab-4cde-8012-3456789abcde", expiresAt: 1_900_000_030_000 };
    const parse = patch => parseMacBrowserEvidence({ ...evidence, ...patch });
    assert.deepEqual(parse({}), evidence);
    for (const [kind, field, value] of [["filter", "state", "opened"], ["filter", "sort", "updated_desc"], ["query", "scope", "all"]]) {
      assert.ok(parse({ action: "select", kind, field, value }));
      assert.equal(parse({ action: "select", kind, field, value: "delete" }), null);
      assert.equal(parse({ kind: "paginate", field, value }), null);
    }
    for (const patch of [{ value: "01" }, { value: "10000" }, { value: "0" }, { field: "token" }, { action: "select" },
      { origin: "http://gitlab.com" }, { origin: "https://gitlab.com/" }, { origin: "https://a:b@example.com" },
      { project: "a/../b" }, { project: "a/b?token=secret" }, { projectHash: "missing" }, { targetHash: "A".repeat(64) },
      { tabId: "wrong" }, { token: "invalid" }, { ref: "#submit" }, { expiresAt: 0 }, { approved: true }, { rawText: "leak" }]) {
      assert.equal(parse(patch), null);
    }
    let touched = false;
    assert.equal(parseMacBrowserEvidence({ ...evidence, get token() { touched = true; return evidence.token; } }), null);
    assert.equal(touched, false);
    const click = { action: "click", ref: evidence.ref, approved: true };
    assert.deepEqual(parseMacBrowserAction(click, "runtime"), click, "legacy manual approval");
    const approved = { ...click, approvalToken: evidence.token };
    assert.deepEqual(parseMacBrowserAction(approved, "runtime"), approved);
    assert.ok(parseMacBrowserAction({ ...approved, action: "select", text: "opened" }, "runtime"));
    assert.equal(parseMacBrowserAction(approved, "model"), null);
    for (const patch of [{ approved: false }, { action: "select" }, { action: "select", text: "delete" }, { action: "upload" }, { approvalToken: "fake" },
      { x: 2, y: 4 }, { url: "https://gitlab.com" }, { ref: "#submit" }, { evidence }]) {
      assert.equal(parseMacBrowserAction({ ...approved, ...patch }, "runtime"), null);
    }
    assert.equal(parseMacBrowserAction({ action: "open", approvalToken: evidence.token }, "phone"), null);
  });

  test("exports BOT_CAP_COMPUTER and all 9 structured computer/* error codes", () => {
    assert.equal(BOT_CAP_COMPUTER, "bot/v1/computer");
    const expectedCodes = [
      "computer/unavailable",
      "computer/permission-missing",
      "computer/screen-locked",
      "computer/host-busy",
      "computer/blocked-app",
      "computer/takeover-active",
      "computer/model-no-vision",
      "computer/exec-denied",
      "computer/exec-timeout",
    ];
    for (const code of expectedCodes) {
      assert.equal(BOT_ERROR_CODES.includes(code), true, `missing error code ${code}`);
      assert.ok(BOT_ERROR_DEFINITIONS[code], `missing error definition ${code}`);
    }
  });

  test("validates BotComputerContext, MacHostProfile (with float GB), and BotComputerStatusResult", () => {
    const ctx = sampleComputerContext();
    assert.deepEqual(parseBotComputerContext(ctx), ctx);
    assert.equal(parseBotComputerContext({ ...ctx, controlMode: "estop" }), null);
    assert.equal(parseBotComputerContext({ ...ctx, extra: 1 }), null);
    assert.equal(parseBotComputerContext({ ...ctx, display: { width: 0, height: 800 } }), null);

    const profile = sampleHostProfile();
    assert.deepEqual(parseMacHostProfile(profile), profile);
    assert.equal(parseMacHostProfile({ ...profile, memoryGb: -1 }), null);
    assert.equal(parseMacHostProfile({ ...profile, memoryGb: Number.NaN }), null);
    assert.equal(parseMacHostProfile({ ...profile, display: { ...profile.display, scale: 0 } }), null);

    assert.deepEqual(parseBotComputerStatusResult({ context: ctx, profile: null }), { context: ctx, profile: null });
    assert.deepEqual(parseBotComputerStatusResult({ context: ctx, profile }), { context: ctx, profile });
    assert.equal(parseBotComputerStatusResult({ context: ctx }), null);
  });

  test("enforces 43-char base64url SPKI and canonical wss://<tailnet-host>:<port>/computer/v1/stream", () => {
    assert.equal(VALID_SPKI_B64URL.length, 43);
    assert.equal(STD_B64_44.length, 44);

    const base = {
      sessionId: "cs_0123456789abcdef",
      ticket: "tk_" + b64urlEncode(randomBytes(24)),
      expiresAt: 1_900_000_030_000,
      tailnetUrl: "wss://100.102.47.126:18790/computer/v1/stream",
      tlsSpkiSha256B64: VALID_SPKI_B64URL,
      display: { width: 1280, height: 800 },
      controlMode: "idle",
    };

    // Valid tailnet IPv4, MagicDNS, and Tailscale ULA IPv6
    assert.deepEqual(parseBotComputerStreamOpenResult(base), base);
    assert.ok(parseBotComputerStreamOpenResult({
      ...base,
      tailnetUrl: "wss://mac-mini.tail9a8b7c.ts.net:18790/computer/v1/stream",
    }));
    assert.ok(parseBotComputerStreamOpenResult({
      ...base,
      tailnetUrl: "wss://[fd7a:115c:a1e0::42]:18790/computer/v1/stream",
    }));

    // SPKI pin rejections: 44-char standard base64, padding, '+', '/', wrong length
    assert.equal(parseBotComputerStreamOpenResult({ ...base, tlsSpkiSha256B64: STD_B64_44 }), null);
    assert.equal(parseBotComputerStreamOpenResult({ ...base, tlsSpkiSha256B64: `${VALID_SPKI_B64URL}=` }), null);
    assert.equal(parseBotComputerStreamOpenResult({ ...base, tlsSpkiSha256B64: `+${VALID_SPKI_B64URL.slice(1)}` }), null);
    assert.equal(parseBotComputerStreamOpenResult({ ...base, tlsSpkiSha256B64: `/${VALID_SPKI_B64URL.slice(1)}` }), null);
    assert.equal(parseBotComputerStreamOpenResult({ ...base, tlsSpkiSha256B64: VALID_SPKI_B64URL.slice(0, 42) }), null);

    // Non-tailnet / malformed URL rejections
    for (const badUrl of [
      "wss://127.0.0.1:18790/computer/v1/stream",
      "wss://192.168.1.10:18790/computer/v1/stream",
      "wss://example.com:18790/computer/v1/stream",
      "ws://100.102.47.126:18790/computer/v1/stream",
      "wss://100.102.47.126/computer/v1/stream",
      "wss://100.102.47.126:18790/wrong/path",
      "wss://100.102.47.126:18790/computer/v1/stream?token=1",
      "wss://100.102.47.126:18790/computer/v1/stream#frag",
      "wss://user:pass@100.102.47.126:18790/computer/v1/stream",
    ]) {
      assert.equal(parseBotComputerStreamOpenResult({ ...base, tailnetUrl: badUrl }), null, `should reject ${badUrl}`);
    }
  });

  test("validates stream close, control, and state push frames", () => {
    assert.deepEqual(parseBotComputerStreamCloseArgs({ sessionId: "cs_abc" }), { sessionId: "cs_abc" });
    assert.equal(parseBotComputerStreamCloseArgs({ sessionId: "" }), null);
    assert.deepEqual(parseBotComputerStreamCloseResult({ closed: true, sessionId: "cs_abc" }), {
      closed: true,
      sessionId: "cs_abc",
    });

    for (const action of ["takeover", "release", "estop"]) {
      assert.deepEqual(parseBotComputerControlArgs({ action }), { action });
    }
    assert.equal(parseBotComputerControlArgs({ action: "clear_estop" }), null);
    assert.equal(parseBotComputerControlArgs({ action: "takeover", extra: true }), null);

    assert.deepEqual(
      parseBotComputerControlResult({ ok: true, action: "estop", controlMode: "estop", abortedExecs: 1, releasedModifiers: 2 }),
      { ok: true, action: "estop", controlMode: "estop", abortedExecs: 1, releasedModifiers: 2 },
    );

    const stateFrame = {
      t: "bot/computer/state",
      daemonOnline: true,
      displayReady: true,
      screenLocked: false,
      tccReady: true,
      execEnabled: true,
      controlMode: "human_takeover",
      display: { width: 1280, height: 800 },
      reason: "admin-takeover",
      at: 1_900_000_000_000,
    };
    assert.deepEqual(parseBotComputerStateFrame(stateFrame), stateFrame);
    assert.deepEqual(parseBotServerFrame(encodeBotFrame(stateFrame)), stateFrame);
  });

  test("preserves backward compatibility for capabilities, permissions, BotContextV1, and RPC frames", () => {
    const legacyCaps = {
      webSearch: true,
      webRead: true,
      browser: false,
      schedules: true,
      googleConnector: false,
    };
    assert.deepEqual(parseBotNodeCapabilitiesReport(legacyCaps), legacyCaps);
    assert.deepEqual(parseBotNodeCapabilitiesReport({ ...legacyCaps, computer: true }), {
      ...legacyCaps,
      computer: true,
    });
    assert.equal(parseBotNodeCapabilitiesReport({ ...legacyCaps, computer: "yes" }), null);

    const legacyPerms = { search: true, browser: false, schedules: true, connectors: false };
    assert.deepEqual(parseBotAccountPermissions(legacyPerms), legacyPerms);
    assert.deepEqual(parseBotAccountPermissions({ ...legacyPerms, computer: true }), {
      ...legacyPerms,
      computer: true,
    });
    assert.equal(parseBotAccountPermissions({ ...legacyPerms, computer: 1 }), null);

    // Old App context (no BOT_CAP_COMPUTER, no computer field) parses identically
    const oldAccepted = { t: "bot/accepted", context: sampleAcceptedContext() };
    assert.deepEqual(parseBotServerFrame(encodeBotFrame(oldAccepted)), oldAccepted);

    // Negotiated BOT_CAP_COMPUTER + context.computer parses cleanly
    const newAccepted = {
      t: "bot/accepted",
      context: sampleAcceptedContext({
        negotiatedCaps: [BOT_CAP_CORE, BOT_CAP_COMPUTER],
        computer: sampleComputerContext(),
      }),
    };
    assert.deepEqual(parseBotServerFrame(encodeBotFrame(newAccepted)), newAccepted);

    // context.computer WITHOUT BOT_CAP_COMPUTER in negotiatedCaps MUST be rejected
    assert.throws(() =>
      parseBotServerFrame(encodeBotFrame({
        t: "bot/accepted",
        context: sampleAcceptedContext({
          negotiatedCaps: [BOT_CAP_CORE],
          computer: sampleComputerContext(),
        }),
      })),
    );

    // Client RPC frames
    for (const req of [
      { t: "req", id: "r1", method: "bot/computer/status", args: {} },
      { t: "req", id: "r2", method: "bot/computer/stream/open", args: {} },
      { t: "req", id: "r3", method: "bot/computer/stream/close", args: { sessionId: "cs_123" } },
      { t: "req", id: "r4", method: "bot/computer/control", args: { action: "takeover" } },
    ]) {
      assert.deepEqual(parseBotClientFrame(encodeBotFrame(req)), req);
    }
    assert.throws(() =>
      parseBotClientFrame(encodeBotFrame({ t: "req", id: "r5", method: "bot/computer/status", args: { extra: 1 } })),
    );
    assert.throws(() =>
      parseBotClientFrame(encodeBotFrame({ t: "req", id: "r6", method: "bot/computer/control", args: { action: "invalid" } })),
    );
  });

  test("M4.1: validates per-Bot computer settings, grantScope/allowTurnGrant, activeOwner fields, and busy-by-other-bot error", () => {
    // computer/busy-by-other-bot error code
    assert.ok(BOT_ERROR_CODES.includes("computer/busy-by-other-bot"));
    assert.equal(BOT_ERROR_DEFINITIONS["computer/busy-by-other-bot"].retryable, true);

    // BotComputerSettings & RPCs
    const settings = { enabled: true, execPolicy: "smart", revision: 1 };
    assert.deepEqual(parseBotComputerSettings(settings), settings);
    assert.deepEqual(parseBotComputerSettings({ enabled: false, execPolicy: "always_ask", revision: 3 }), {
      enabled: false,
      execPolicy: "always_ask",
      revision: 3,
    });
    assert.equal(parseBotComputerSettings({ enabled: true, execPolicy: "yolo", revision: 1 }), null);
    assert.equal(parseBotComputerSettings({ enabled: true, execPolicy: "smart", revision: 0 }), null);

    assert.deepEqual(parseBotComputerSettingsSetArgs({ enabled: false }), { enabled: false });
    assert.deepEqual(parseBotComputerSettingsSetArgs({ execPolicy: "auto_safe" }), { execPolicy: "auto_safe" });
    assert.deepEqual(parseBotComputerSettingsSetArgs({ enabled: true, execPolicy: "smart" }), {
      enabled: true,
      execPolicy: "smart",
    });
    assert.equal(parseBotComputerSettingsSetArgs({}), null, "empty patch must be rejected");
    assert.equal(parseBotComputerSettingsSetArgs({ execPolicy: "invalid" }), null);

    for (const req of [
      { t: "req", id: "cs1", method: "bot/computer/settings/get", args: {} },
      { t: "req", id: "cs2", method: "bot/computer/settings/set", args: { enabled: false } },
      { t: "req", id: "cs3", method: "bot/computer/settings/set", args: { execPolicy: "auto_safe" } },
      { t: "req", id: "cs4", method: "bot/computer/settings/set", args: { enabled: true, execPolicy: "always_ask" } },
    ]) {
      assert.deepEqual(parseBotClientFrame(encodeBotFrame(req)), req);
    }
    assert.throws(() =>
      parseBotClientFrame(encodeBotFrame({ t: "req", id: "cs5", method: "bot/computer/settings/set", args: {} })),
    );

    // BotComputerContext optional M4.1 fields (legacy without them still valid)
    const legacyCtx = sampleComputerContext();
    assert.deepEqual(parseBotComputerContext(legacyCtx), legacyCtx);
    const enrichedCtx = sampleComputerContext({
      botEnabled: false,
      execPolicy: "auto_safe",
      activeOwnerBotId: "bot_alpha",
      activeOwnerBotName: "Alpha Bot",
    });
    assert.deepEqual(parseBotComputerContext(enrichedCtx), enrichedCtx);
    assert.equal(parseBotComputerContext(sampleComputerContext({ execPolicy: "bad" })), null);
    assert.equal(parseBotComputerContext(sampleComputerContext({ botEnabled: "no" })), null);

    // BotComputerStateFrame optional activeOwner fields
    const stateWithOwner = {
      t: "bot/computer/state",
      daemonOnline: true,
      displayReady: true,
      screenLocked: false,
      tccReady: true,
      execEnabled: true,
      controlMode: "bot_active",
      display: { width: 1280, height: 800 },
      activeOwnerBotId: "bot_alpha",
      activeOwnerBotName: "Alpha Bot",
      at: 1_900_000_000_000,
    };
    assert.deepEqual(parseBotComputerStateFrame(stateWithOwner), stateWithOwner);
    assert.deepEqual(parseBotServerFrame(encodeBotFrame(stateWithOwner)), stateWithOwner);

    // BotConfirmDecision optional grantScope (once / turn / omitted) and rejection of invalid/denied grantScope
    const baseConfirm = {
      confirmId: "cfm_1",
      turnId: "turn_1",
      toolCallId: "tc_1",
      argsDigest: "a".repeat(64),
    };
    for (const decision of [
      { approved: true },
      { approved: true, grantScope: "once" },
      { approved: true, grantScope: "turn" },
      { approved: false },
      { approved: false, reason: "no thanks" },
    ]) {
      const frame = { t: "req", id: "cf1", method: "bot/confirm/respond", args: { ...baseConfirm, decision } };
      assert.deepEqual(parseBotClientFrame(encodeBotFrame(frame)), frame);
    }
    assert.throws(() =>
      parseBotClientFrame(encodeBotFrame({
        t: "req",
        id: "cf_bad1",
        method: "bot/confirm/respond",
        args: { ...baseConfirm, decision: { approved: true, grantScope: "forever" } },
      })),
    );
    assert.throws(() =>
      parseBotClientFrame(encodeBotFrame({
        t: "req",
        id: "cf_bad2",
        method: "bot/confirm/respond",
        args: { ...baseConfirm, decision: { approved: false, grantScope: "turn" } },
      })),
    );

    // BotPendingConfirmation optional allowTurnGrant
    const confirmReqFrame = {
      t: "bot/confirm/request",
      turnId: "turn_1",
      threadId: "main:bot_1:acc_1",
      seq: 2,
      confirmation: {
        confirmId: "cfm_2",
        turnId: "turn_1",
        toolCallId: "tc_2",
        toolName: "bot_computer_exec",
        title: "确认执行 Mac 本机命令",
        summary: "git commit -m hi",
        argsPreview: { bin: "git", args: ["commit", "-m", "hi"] },
        argsDigest: "b".repeat(64),
        allowTurnGrant: true,
        expiresAt: 1_900_000_120_000,
        createdAt: 1_900_000_000_000,
      },
    };
    assert.deepEqual(parseBotServerFrame(encodeBotFrame(confirmReqFrame)), confirmReqFrame);
    assert.throws(() =>
      parseBotServerFrame(encodeBotFrame({
        ...confirmReqFrame,
        confirmation: { ...confirmReqFrame.confirmation, allowTurnGrant: "yes" },
      })),
    );
  });
});
