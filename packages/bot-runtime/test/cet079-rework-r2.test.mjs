import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  BotError,
  BOT_CAP_CONNECTOR_ACCESS,
  BOT_CAP_MCP_CONNECTIONS,
  BOT_CAP_PRIVATE_APPROVAL,
  BOT_CAP_PRIVATE_RECORDS,
} from "@dsh-mobile/protocol";
import { BotLedger } from "../lib/ledger.js";
import { ConnectorAccessService } from "../lib/connector-access.js";
import { BotGoogleConnections } from "../lib/google-connections.js";
import { GoogleApi, GoogleApiError } from "../lib/google-api.js";
import {
  classifyConnectorWriteResult,
  createGoogleCalendarWriteTool,
  createGoogleDriveWriteTool,
  createGoogleGmailWriteTool,
} from "../lib/capabilities/google-writes.js";
import { reconcileConnectorWrite } from "../lib/private-connectors.js";
import { BotMcpConnections } from "../lib/mcp-connections.js";
import { setup } from "./p2-engine-fixture.mjs";
import { IDS } from "./p7-fixture.mjs";

const PLATFORM_ID = "plat_r2";
const PLATFORM_ORIGIN = "https://platform.example";
const ENC_KEY = randomBytes(32);
const NODE = "bn_0123456789abcdef0123456789abcdef";
const makeOpId = () => `op_${randomBytes(16).toString("base64url")}`;

function makeActor(accountId = IDS.accountId, botId = IDS.botId) {
  return {
    nodeId: NODE,
    accountId,
    botId,
    loginSessionId: `ls_${accountId}`,
    registrationId: `reg_${accountId}`,
    deviceId: `dev_${accountId}`,
    deviceKeyFingerprint: `fp_${accountId}`,
    bindingId: "bb_1",
    leaseId: "lease_1",
    leaseExpiresAt: Date.now() + 600_000,
    loginAbsoluteExpiresAt: Date.now() + 3_600_000,
    authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
    permissions: { bot: true, connectors: true, dshDispatch: false },
    negotiatedCaps: [BOT_CAP_CONNECTOR_ACCESS, BOT_CAP_MCP_CONNECTIONS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_PRIVATE_RECORDS],
  };
}

function makeMemoryStore() {
  const rows = new Map();
  return {
    get: key => rows.get(key) ?? { revision: 0, sealed: null },
    write: (key, expected, next) => {
      const cur = rows.get(key) ?? { revision: 0, sealed: null };
      if (cur.revision !== expected.revision) throw new Error("conflict");
      rows.set(key, next);
    },
  };
}

async function setupConnectedGoogle(dir, actor, fakeFetch, policies) {
  let nowMs = 1_750_000_000_000;
  const ledger = new BotLedger(join(dir, "access.sqlite"));
  ledger.connectorAccess.setEncryptionKey(ENC_KEY);
  const access = new ConnectorAccessService({
    store: ledger.connectorAccess,
    platformId: PLATFORM_ID,
    platformOrigin: PLATFORM_ORIGIN,
    assertSessionAccess: () => ({ bot: true, connectors: true, dshDispatch: false }),
    isBotEligible: () => true,
    listEligibleBots: () => [{ botId: actor.botId, displayName: actor.botId }],
    now: () => nowMs,
  });
  const google = new BotGoogleConnections(
    {
      clientId: "cid",
      clientSecret: "csec",
      publicOrigin: "https://bot.example",
      encryptionKey: ENC_KEY,
      fetch: fakeFetch,
    },
    makeMemoryStore(),
    PLATFORM_ID,
    PLATFORM_ORIGIN,
    () => {},
    () => nowMs,
    access,
  );

  let rev = 1;
  for (const policy of policies) {
    const prev = await access.rpc(actor, {
      schemaVersion: 1,
      action: "preview",
      target: { app: "google", instance: "default" },
      expectedRevision: rev,
      change: { kind: "service", policy },
    });
    const applied = await access.rpc(actor, {
      schemaVersion: 1,
      action: "apply",
      previewId: prev.previewId,
      expectedRevision: rev,
      operationId: makeOpId(),
    });
    if (applied.state === "needs_auth") {
      const started = await google.request(actor, { action: "start", changeOperationId: applied.operationId });
      const stateParam = new URL(started.authorizationUrl).searchParams.get("state");
      const ok = await google.callback(new URLSearchParams({ code: "ok_code", state: stateParam }));
      assert.equal(ok, true);
    }
    rev = (await access.rpc(actor, { schemaVersion: 1, action: "list", view: "apps" })).items[0].revision;
  }

  return {
    access,
    google,
    close: () => { google.close(); ledger.close(); },
  };
}

test("CET-079 R2 P0-01: Calendar update_event attendees (replace + clear), no silent truncation on Calendar/Drive/Gmail, and reconcile verifies all changed fields", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cet079-r2-p0-01-"));
  const actor = makeActor("acc_p0_01", "bot_a");
  const outbound = [];
  let remoteEvent = {
    id: "evt_r2_100",
    etag: "\"etag-v1\"",
    summary: "设计周会",
    description: "原说明",
    location: "会议室A",
    start: { dateTime: "2026-06-01T10:00:00+08:00", timeZone: "Asia/Shanghai" },
    end: { dateTime: "2026-06-01T11:00:00+08:00", timeZone: "Asia/Shanghai" },
    attendees: [{ email: "old@example.com" }],
    status: "confirmed",
    updated: "2026-06-01T01:00:00Z",
    extendedProperties: { private: {} },
  };

  const fakeFetch = async (url, init = {}) => {
    const u = String(url);
    const method = (init.method ?? "GET").toUpperCase();
    if (u.startsWith("https://oauth2.googleapis.com/token")) {
      return new Response(JSON.stringify({
        access_token: "ya29.r2_token",
        refresh_token: "1//r2_refresh",
        expires_in: 3600,
        scope: [
          "openid",
          "email",
          "https://www.googleapis.com/auth/calendar.events.owned",
          "https://www.googleapis.com/auth/gmail.send",
          "https://www.googleapis.com/auth/gmail.compose",
          "https://www.googleapis.com/auth/drive.file",
        ].join(" "),
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.startsWith("https://openidconnect.googleapis.com/v1/userinfo")) {
      return new Response(JSON.stringify({ sub: "sub_r2", email: "owner@example.com", email_verified: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    outbound.push({ method, url: u, headers: init.headers, body: typeof init.body === "string" ? init.body : "" });
    if (u.includes("/calendar/v3/calendars/primary/events/evt_r2_100") && method === "GET") {
      return new Response(JSON.stringify(remoteEvent), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.includes("/calendar/v3/calendars/primary/events/evt_r2_100") && method === "PATCH") {
      const body = JSON.parse(String(init.body));
      remoteEvent = {
        ...remoteEvent,
        etag: `"etag-v${outbound.length + 1}"`,
        ...(body.summary !== undefined ? { summary: body.summary } : {}),
        ...(body.location !== undefined ? { location: body.location } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.start !== undefined ? { start: body.start } : {}),
        ...(body.end !== undefined ? { end: body.end } : {}),
        ...(body.attendees !== undefined ? { attendees: body.attendees } : {}),
        ...(body.extendedProperties ? { extendedProperties: body.extendedProperties } : {}),
      };
      return new Response(JSON.stringify(remoteEvent), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.includes("/calendar/v3/calendars/primary/events") && method === "POST") {
      const body = JSON.parse(String(init.body));
      return new Response(JSON.stringify({
        id: body.id,
        etag: "\"etag-created\"",
        summary: body.summary,
        start: body.start,
        end: body.end,
        status: "confirmed",
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.includes("/upload/drive/v3/files") && method === "POST") {
      return new Response(JSON.stringify({ id: "drv_created_1", name: "spec.txt", mimeType: "text/plain", version: "1" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (u.includes("/gmail/v1/users/me/messages/send") && method === "POST") {
      return new Response(JSON.stringify({ id: "gmail_msg_100" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`unexpected fetch ${method} ${u}`);
  };

  const env = await setupConnectedGoogle(dir, actor, fakeFetch, [
    { service: "calendar", actions: ["search", "read", "create_event", "update_event"], resource: { kind: "primary" }, groupRead: false, scheduleRead: false },
    { service: "gmail", actions: ["send", "create_draft"], resource: { kind: "account" }, groupRead: false, scheduleRead: false },
    { service: "drive", actions: ["create_file"], resource: { kind: "account" }, groupRead: false, scheduleRead: false },
  ]);

  try {
    const ac = new AbortController();
    const fakeLedger = { appendAudit: () => {} };
    const calTool = createGoogleCalendarWriteTool({
      scope: { nodeId: actor.nodeId, accountId: actor.accountId, botId: actor.botId },
      ledger: fakeLedger,
      signal: ac.signal,
      now: () => 1_750_000_000_000,
      calendarWrite: {
        allowedActions: ["create_event", "update_event"],
        resolveSnapshot: action => env.google.resolveSnapshotForActor(actor, "calendar", action, () => {}),
        inspectEvent: (id, signal) => env.google.inspectCalendarEvent(actor, id, () => {}, signal),
        executeWrite: (request, opts) => env.google.executeForActor(actor, request, () => {}, opts),
      },
    });
    const driveTool = createGoogleDriveWriteTool({
      scope: { nodeId: actor.nodeId, accountId: actor.accountId, botId: actor.botId },
      ledger: fakeLedger,
      signal: ac.signal,
      now: () => 1_750_000_000_000,
      driveWrite: {
        allowedActions: ["create_file"],
        resolveSnapshot: (action, resourceId) => env.google.resolveSnapshotForActor(actor, "drive", action, () => {}, resourceId),
        inspectFile: (id, signal) => env.google.inspectDriveFile(actor, id, () => {}, { signal }),
        executeWrite: (request, opts) => env.google.executeForActor(actor, request, () => {}, opts),
      },
    });
    const gmailTool = createGoogleGmailWriteTool({
      scope: { nodeId: actor.nodeId, accountId: actor.accountId, botId: actor.botId },
      ledger: fakeLedger,
      signal: ac.signal,
      now: () => 1_750_000_000_000,
      gmailWrite: {
        allowedActions: ["send", "create_draft"],
        resolveSnapshot: action => env.google.resolveSnapshotForActor(actor, "gmail", action, () => {}),
        executeWrite: (request, opts) => env.google.executeForActor(actor, request, () => {}, opts),
      },
    });

    // 1a. Calendar update_event modifying ONLY attendees must include `attendees` in actual PATCH!
    const updateAttendeesArgs = {
      action: "update_event",
      calendarId: "primary",
      eventId: "evt_r2_100",
      attendees: ["new1@example.com", "new2@example.com"],
      sendUpdates: "none",
    };
    const prepUpdate = await calTool.prepareConnectorApproval(updateAttendeesArgs, "call_att_1");
    await calTool.execute(updateAttendeesArgs, { agent: { toolCallId: "call_att_1" }, claimOutbound: () => {} });
    const patch1 = outbound.filter(r => r.method === "PATCH").at(-1);
    const patch1Body = JSON.parse(patch1.body);
    assert.deepEqual(patch1Body.attendees, [{ email: "new1@example.com" }, { email: "new2@example.com" }]);

    // 1b. Reconcile must verify attendees too! If remote still has old attendees, reconcile MUST stay "unknown".
    const savedAttendees = remoteEvent.attendees;
    remoteEvent = { ...remoteEvent, attendees: [{ email: "old@example.com" }] };
    const mismatchRec = await reconcileConnectorWrite(
      { connectorAccess: env.access, google: env.google },
      actor,
      prepUpdate.connectorBinding,
      () => {},
      ac.signal,
    );
    assert.equal(mismatchRec, "unknown", "reconcile must return unknown when attendees did not actually change");
    remoteEvent = { ...remoteEvent, attendees: savedAttendees };
    const matchedRec = await reconcileConnectorWrite(
      { connectorAccess: env.access, google: env.google },
      actor,
      prepUpdate.connectorBinding,
      () => {},
      ac.signal,
    );
    assert.equal(matchedRec, "succeeded", "reconcile succeeds when writeToken and all changed fields match");

    // 1c. Clearing attendees (`attendees: []`) must send `attendees: []` in PATCH and reconcile!
    const clearAttendeesArgs = {
      action: "update_event",
      calendarId: "primary",
      eventId: "evt_r2_100",
      attendees: [],
      sendUpdates: "none",
    };
    const prepClear = await calTool.prepareConnectorApproval(clearAttendeesArgs, "call_att_clear");
    await calTool.execute(clearAttendeesArgs, { agent: { toolCallId: "call_att_clear" }, claimOutbound: () => {} });
    const patchClear = outbound.filter(r => r.method === "PATCH").at(-1);
    const patchClearBody = JSON.parse(patchClear.body);
    assert.deepEqual(patchClearBody.attendees, [], "clearing attendees must explicitly send attendees: []");
    const clearedRec = await reconcileConnectorWrite(
      { connectorAccess: env.access, google: env.google },
      actor,
      prepClear.connectorBinding,
      () => {},
      ac.signal,
    );
    assert.equal(clearedRec, "succeeded");

    // 2. Calendar create_event: 21 attendees, 250-char summary, 450-char location MUST be rejected BEFORE approval!
    const countBeforeRejects = outbound.length;
    await assert.rejects(
      () => calTool.prepareConnectorApproval({
        action: "create_event",
        calendarId: "primary",
        summary: "ok",
        start: "2026-06-02T10:00:00+08:00",
        end: "2026-06-02T11:00:00+08:00",
        attendees: Array.from({ length: 21 }, (_, i) => `u${i}@example.com`),
        sendUpdates: "none",
      }),
      err => err instanceof BotError && err.code === "protocol/args-invalid",
    );
    await assert.rejects(
      () => calTool.prepareConnectorApproval({
        action: "create_event",
        calendarId: "primary",
        summary: "S".repeat(250),
        start: "2026-06-02T10:00:00+08:00",
        end: "2026-06-02T11:00:00+08:00",
        sendUpdates: "none",
      }),
      err => err instanceof BotError && err.code === "protocol/args-invalid",
    );
    await assert.rejects(
      () => calTool.prepareConnectorApproval({
        action: "create_event",
        calendarId: "primary",
        summary: "ok",
        location: "L".repeat(450),
        start: "2026-06-02T10:00:00+08:00",
        end: "2026-06-02T11:00:00+08:00",
        sendUpdates: "none",
      }),
      err => err instanceof BotError && err.code === "protocol/args-invalid",
    );

    // 3. Drive create_file: 40000-char content MUST be rejected BEFORE approval!
    await assert.rejects(
      () => driveTool.prepareConnectorApproval({
        action: "create_file",
        name: "huge.txt",
        content: "A".repeat(40_000),
      }),
      err => err instanceof BotError && err.code === "protocol/args-invalid",
    );

    // 4. Gmail send: 250-char subject MUST be rejected BEFORE approval!
    await assert.rejects(
      () => gmailTool.prepareConnectorApproval({
        action: "send",
        to: "bob@example.com",
        subject: "X".repeat(250),
        body: "Hello",
      }),
      err => err instanceof BotError && err.code === "protocol/args-invalid",
    );
    assert.equal(outbound.length, countBeforeRejects, "rejected over-limit approvals must send zero HTTP requests");

    // Valid exact boundary payloads must be transmitted verbatim with ZERO truncation!
    const boundaryCalArgs = {
      action: "create_event",
      calendarId: "primary",
      summary: "S".repeat(240),
      location: "L".repeat(400),
      start: "2026-06-02T10:00:00+08:00",
      end: "2026-06-02T11:00:00+08:00",
      attendees: Array.from({ length: 20 }, (_, i) => `u${i}@example.com`),
      sendUpdates: "none",
    };
    await calTool.prepareConnectorApproval(boundaryCalArgs, "call_cal_exact");
    await calTool.execute(boundaryCalArgs, { agent: { toolCallId: "call_cal_exact" }, claimOutbound: () => {} });
    const postCal = JSON.parse(outbound.at(-1).body);
    assert.equal(postCal.summary.length, 240);
    assert.equal(postCal.location.length, 400);
    assert.equal(postCal.attendees.length, 20);

    const exactDriveContent = "D".repeat(32_768);
    await driveTool.prepareConnectorApproval({ action: "create_file", name: "exact.txt", content: exactDriveContent }, "call_drv_exact");
    await driveTool.execute({ action: "create_file", name: "exact.txt", content: exactDriveContent }, { agent: { toolCallId: "call_drv_exact" }, claimOutbound: () => {} });
    assert.ok(outbound.at(-1).body.includes(exactDriveContent), "Drive multipart body must carry all 32768 approved chars");

    const exactSubject = "M".repeat(240);
    await gmailTool.prepareConnectorApproval({ action: "send", to: "bob@example.com", subject: exactSubject, body: "Exact body" }, "call_gm_exact");
    await gmailTool.execute({ action: "send", to: "bob@example.com", subject: exactSubject, body: "Exact body" }, { agent: { toolCallId: "call_gm_exact" }, claimOutbound: () => {} });
    const rawMime = Buffer.from(JSON.parse(outbound.at(-1).body).raw, "base64url").toString("utf8");
    assert.ok(rawMime.includes(`Subject: ${exactSubject}\r\n`), "Gmail MIME subject must match exact 240-char approved subject");
  } finally {
    env.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CET-079 R3: unrecognised, empty and contradictory receipts never settle as successful", () => {
  for (const receipt of [null, {}, [], { ignored: true }, { exitCode: 0 }, { ok: true }, { ok: true, items: [] },
    { content: [] }, { content: [{ type: "text", text: "" }] }, { truncated: true, preview: "..." }]) {
    assert.equal(classifyConnectorWriteResult(receipt).outcome, "unknown", JSON.stringify(receipt));
  }
  assert.equal(classifyConnectorWriteResult({ ok: false, outcome: "succeeded" }).outcome, "failed");
  assert.equal(classifyConnectorWriteResult({ isError: true, outcome: "succeeded" }).outcome, "failed");
  assert.equal(classifyConnectorWriteResult({ ok: false, outcome: "unknown", exitCode: 1 }).outcome, "unknown");
  assert.equal(classifyConnectorWriteResult({ ok: true, action: "send", items: [{ id: "sent_123" }] }).outcome, "succeeded");
  assert.equal(classifyConnectorWriteResult({ ok: true, result: { action: "send", accepted: 0 } }).outcome, "unknown");
  assert.equal(classifyConnectorWriteResult({ ok: true, result: { action: "send", accepted: 1 } }).outcome, "succeeded");
  assert.equal(classifyConnectorWriteResult({ content: [{ type: "text", text: "ok" }], isError: false }).outcome, "succeeded");
});

test("CET-079 R2 P1-01: real MastraEngine records unknown (NOT succeeded) when GitHub/Feishu CLI exits 0 with empty stdout or Gmail/Calendar/Drive returns HTTP 200 {}", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cet079-r2-p1-01-"));
  const actor = makeActor();

  const emptyReceiptFetch = async (url, init = {}) => {
    const u = String(url);
    const method = (init.method ?? "GET").toUpperCase();
    if (u.startsWith("https://oauth2.googleapis.com/token")) {
      return new Response(JSON.stringify({
        access_token: "ya29.empty_receipt",
        refresh_token: "1//empty_refresh",
        expires_in: 3600,
        scope: "openid email https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.compose",
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.startsWith("https://openidconnect.googleapis.com/v1/userinfo")) {
      return new Response(JSON.stringify({ sub: "sub_empty", email: "owner@example.com", email_verified: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (method === "POST" || method === "PATCH") {
      return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error(`unexpected ${method} ${u}`);
  };

  // Direct GoogleApi receipt checks: NO synthetic fallback IDs ("sent", "draft", "event", "file")
  const api = new GoogleApi({
    clientId: "cid",
    clientSecret: "csec",
    redirectUri: `${PLATFORM_ORIGIN}/bot/google/callback`,
  }, emptyReceiptFetch);
  await assert.rejects(
    () => api.sendMail("ya29.tok", { to: "bob@example.com", subject: "Hi", body: "Hello" }),
    err => err instanceof GoogleApiError && err.code === "invalid-response",
  );
  await assert.rejects(
    () => api.createDraft("ya29.tok", { to: "bob@example.com", subject: "Hi", body: "Hello" }),
    err => err instanceof GoogleApiError && err.code === "invalid-response",
  );
  await assert.rejects(
    () => api.createCalendarEvent("ya29.tok", { summary: "S", start: "2026-06-01T10:00:00Z", end: "2026-06-01T11:00:00Z" }),
    err => err instanceof GoogleApiError && err.code === "invalid-response",
  );
  await assert.rejects(
    () => api.updateCalendarEvent("ya29.tok", { id: "evt_1", summary: "S" }),
    err => err instanceof GoogleApiError && err.code === "invalid-response",
  );
  await assert.rejects(
    () => api.createDriveFile("ya29.tok", { name: "a.txt", content: "hello" }),
    err => err instanceof GoogleApiError && err.code === "invalid-response",
  );

  const googleEnv = await setupConnectedGoogle(dir, actor, emptyReceiptFetch, [
    { service: "gmail", actions: ["send"], resource: { kind: "account" }, groupRead: false, scheduleRead: false },
  ]);

  let cliResult = { exitCode: 0, stdout: "", stderr: "", truncated: false, urls: [] };
  let gmailSendCount = 0;
  const fakeCliSnap = (service, action) => ({
    slotRevision: 1, generation: "gen_1", service, policyRev: 1, exceptionRev: 0, appExceptionRev: 0,
    accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1, effectiveActions: [action], resource: { kind: "account" },
  });

  try {
    const state = await setup(t, {
      spaces: false,
      engineOptions: { mastraDbPath: ":memory:", connectorAccess: googleEnv.access },
      scopeOptions: { permissions: { connectors: true } },
      turnOptions: {
        assertAccess() {},
        privateRecords: true,
        privateApproval: true,
        cli: {
          connectors: ["github", "feishu"],
          isAvailable: () => true,
          execute: async () => ({ exitCode: 0, stdout: "", stderr: "", truncated: false, urls: [] }),
          githubWrite: {
            allowedActions: ["create_issue"],
            resolveSnapshot: () => fakeCliSnap("github", "create_issue"),
            executeWrite: async (_args, opts) => { opts.beforeOutbound(); return cliResult; },
          },
          feishuWrite: {
            allowedCalendarActions: [],
            allowedImActions: ["send"],
            resolveSnapshot: () => fakeCliSnap("im", "send"),
            executeWrite: async (_args, opts) => { opts.beforeOutbound(); return cliResult; },
          },
        },
        google: {
          services: ["gmail"],
          isAvailable: () => true,
          execute: async () => [],
          gmailWrite: {
            allowedActions: ["send"],
            resolveSnapshot: action => googleEnv.google.resolveSnapshotForActor(actor, "gmail", action, () => {}),
            executeWrite: async (request, opts) => {
              gmailSendCount += 1;
              return googleEnv.google.executeForActor(actor, request, () => {}, opts);
            },
          },
        },
      },
    });

    async function runAndApprove(text, toolName, args) {
      const threadId = state.f.ledger.threads.createThread(IDS.botId, IDS.accountId, toolName).threadId;
      const scope = state.scope(threadId);
      let cardId = null;
      await state.turn(threadId, text, {
        steps: [[[toolName, args]]],
        onApproval: async (event, engine) => {
          const page = state.f.ledger.privateRecords.records(scope, { schemaVersion: 1, threadId, filter: "pending" }, () => true, "peer1", Date.now());
          const card = page.cards.find(c => c.confirmId === event.confirmation.confirmId);
          assert.ok(card, `expected approval card for ${toolName}`);
          cardId = card.confirmId;
          await engine.decidePrivate(
            { actor, scope, signal: new AbortController().signal, assertAccess() {} },
            {
              schemaVersion: 1, threadId, confirmId: card.confirmId, turnId: card.turnId,
              toolCallId: card.toolCallId, argsDigest: card.argsDigest, expectedRevision: card.revision,
              operationId: makeOpId(),
              decision: { approved: true, grantScope: "once" },
            },
          );
          return true;
        },
      });
      assert.ok(cardId);
      return state.f.ledger.privateRecords.card(scope, cardId);
    }

    // 1. GitHub exitCode=0, stdout="", urls=[] -> MUST be unknown (NOT succeeded)
    cliResult = { exitCode: 0, stdout: "", stderr: "", truncated: false, urls: [] };
    const ghEmpty = await runAndApprove("在 GitHub acme/cetus 创建 issue", "bot_github_write", {
      action: "create_issue", repo: "acme/cetus", title: "Empty", body: "Body",
    });
    assert.equal(ghEmpty?.execution, "unknown", `GitHub empty stdout must be unknown, got ${ghEmpty?.execution}`);

    // 2. GitHub exitCode=0 with valid matching issue URL -> succeeded
    cliResult = {
      exitCode: 0,
      stdout: "https://github.com/acme/cetus/issues/42\n",
      stderr: "",
      truncated: false,
      urls: ["https://github.com/acme/cetus/issues/42"],
    };
    const ghOk = await runAndApprove("在 GitHub acme/cetus 创建 issue", "bot_github_write", {
      action: "create_issue", repo: "acme/cetus", title: "Real", body: "Body",
    });
    assert.equal(ghOk?.execution, "succeeded");

    // 3. Feishu exitCode=0, stdout="" -> MUST be unknown
    cliResult = { exitCode: 0, stdout: "", stderr: "", truncated: false, urls: [] };
    const fsEmpty = await runAndApprove("在飞书发送消息", "bot_feishu_write", {
      action: "im_send", receiveId: "ou_123", text: "hello",
    });
    assert.equal(fsEmpty?.execution, "unknown", `Feishu empty stdout must be unknown, got ${fsEmpty?.execution}`);

    // 4. Gmail HTTP 200 {} -> MUST be unknown, NEVER fallback "sent", NEVER auto-retry
    const gmEmpty = await runAndApprove("发邮件给 bob@example.com", "bot_google_gmail_write", {
      action: "send", to: "bob@example.com", subject: "Test", body: "Body",
    });
    assert.equal(gmEmpty?.execution, "unknown", `Gmail HTTP 200 {} must be unknown, got ${gmEmpty?.execution}`);
    assert.equal(gmailSendCount, 1);
  } finally {
    googleEnv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CET-079 R2 P1-03: static non-OAuth MCP (bearer and none) stays unauthorized (enabledForBot=false, resolve=false) until explicit preview+apply", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cet079-r2-p1-03-"));
  let nowMs = 1_750_000_000_000;
  const actor = makeActor("acc_p1_03", "bot_mcp");
  const accessLedger = new BotLedger(join(dir, "access.sqlite"));
  accessLedger.connectorAccess.setEncryptionKey(ENC_KEY);
  const access = new ConnectorAccessService({
    store: accessLedger.connectorAccess,
    platformId: PLATFORM_ID,
    platformOrigin: PLATFORM_ORIGIN,
    assertSessionAccess: () => ({ bot: true, connectors: true, dshDispatch: false }),
    isBotEligible: () => true,
    listEligibleBots: () => [{ botId: actor.botId, displayName: actor.botId }],
    now: () => nowMs,
  });

  const calls = [];
  let failDiscovery = false;
  let duringDiscovery;
  const mcp = new BotMcpConnections(
    {
      encryptionKey: ENC_KEY,
      allowPrivateHosts: true,
      fetch: async (url, init) => {
        const { id, method, params } = JSON.parse(init.body);
        const headers = new Headers(init.headers);
        calls.push({ method, auth: headers.get("authorization"), custom: headers.get("x-test") });
        if (method === "notifications/initialized") return new Response(null, { status: 202 });
        if (method === "tools/list") {
          await duringDiscovery?.();
          if (failDiscovery) return Response.json({ jsonrpc: "2.0", id, error: { code: -32603, message: "No access" } });
        }
        const result = method === "initialize"
          ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } }
          : { tools: [{ name: "read_doc", inputSchema: { type: "object" } }] };
        return Response.json({ jsonrpc: "2.0", id, result });
      },
    },
    makeMemoryStore(),
    PLATFORM_ID,
    PLATFORM_ORIGIN,
    () => {},
    () => nowMs,
    access,
  );

  try {
    const createdNone = await mcp.request(actor, {
      action: "create",
      name: "Context7",
      url: "https://mcp.context7.com/mcp",
      authMode: "none",
    });
    const createdBearer = await mcp.request(actor, {
      action: "create",
      name: "Internal Static",
      url: "https://mcp.internal.example/mcp",
      authMode: "bearer",
      bearerToken: "secret-tok-123",
    });

    const createdHeaders = await mcp.request(actor, {
      action: "create", name: "Headers", url: "https://headers.example/mcp", authMode: "headers",
      headers: [{ name: "X-Test", value: "test-header" }],
    });
    assert.equal(calls.length, 0, "registration must not contact an MCP endpoint");
    for (const created of [createdNone, createdBearer, createdHeaders]) {
      const server = created.server;
      calls.length = 0;
      assert.equal(server.state, "needs_auth");
      assert.equal(server.toolCount, null);
      await assert.rejects(mcp.request(actor, { action: "test", serverId: server.serverId }), { code: "permission/denied" });
      assert.equal(server.enabledForBot, false, `${server.name} must have enabledForBot=false before preview/apply`);
      assert.equal(
        access.resolve({ actor, target: { app: "mcp", instance: server.serverId }, service: "mcp", action: "read", scene: "private" }).allowed,
        false,
        `${server.name} must not be allowed to read before preview/apply`,
      );
      assert.deepEqual(mcp.listServersForTurn(actor).filter(s => s.serverId === server.serverId), []);

      // Preview WITHOUT apply (simulating cancel) must leave Bot unauthorized!
      const prev = await access.rpc(actor, {
        schemaVersion: 1,
        action: "preview",
        target: { app: "mcp", instance: server.serverId },
        expectedRevision: 1,
        change: {
          kind: "service",
          policy: { service: "mcp", actions: ["read"], resource: { kind: "account" }, groupRead: false, scheduleRead: false },
        },
      });
      assert.equal(prev.requiresAuth, false);
      assert.equal(
        access.resolve({ actor, target: { app: "mcp", instance: server.serverId }, service: "mcp", action: "read", scene: "private" }).allowed,
        false,
      );

      // Explicit apply enables read and makes server callable!
      assert.equal(calls.length, 0, "manual test and unconfirmed preview must not send credentials");
      const applied = await access.rpc(actor, {
        schemaVersion: 1,
        action: "apply",
        previewId: prev.previewId,
        expectedRevision: prev.revision,
        operationId: makeOpId(),
      });
      assert.equal(applied.state, "applied");
      assert.equal(calls.filter(c => c.method === "tools/list").length, 1);
      assert.ok(calls.some(c => c.method === "initialize"));
      for (const call of calls) {
        assert.equal(call.auth, server.authMode === "bearer" ? "Bearer secret-tok-123" : null);
        assert.equal(call.custom, server.authMode === "headers" ? "test-header" : null);
      }
      const count = calls.length;
      const replay = await access.rpc(actor, { schemaVersion: 1, action: "apply", previewId: prev.previewId,
        expectedRevision: prev.revision, operationId: applied.operationId });
      assert.equal(replay.state, "applied");
      assert.equal(calls.length, count);
      assert.equal(
        access.resolve({ actor, target: { app: "mcp", instance: server.serverId }, service: "mcp", action: "read", scene: "private" }).allowed,
        true,
      );
      const listed = await mcp.request(actor, { action: "list" });
      const found = listed.servers.find(s => s.serverId === server.serverId);
      assert.equal(found?.enabledForBot, true);
      assert.equal(found.state, "ready");
      assert.deepEqual(found.toolNames, ["read_doc"]);
      assert.equal(mcp.listServersForTurn(actor).some(s => s.serverId === server.serverId), true);
    }

    const beforeEdit = (await mcp.request(actor, { action: "list" })).servers.find(s => s.authMode === "bearer");
    calls.length = 0;
    const { server } = await mcp.request(actor, { action: "update", serverId: beforeEdit.serverId,
      revision: beforeEdit.revision, bearerToken: "replacement" });
    assert.equal(server.state, "needs_auth");
    assert.equal(server.enabledForBot, false);
    assert.equal(server.toolCount, null);
    assert.equal(calls.length, 0);
    const target = { app: "mcp", instance: server.serverId };
    const settings = await access.rpc(actor, { schemaVersion: 1, action: "list", view: "apps" });
    const expectedRevision = settings.items.find(row => row.target.instance === server.serverId).revision;
    for (const scenario of ["cancelled", "failed", "applied"]) {
      const operationId = makeOpId();
      const prev = await access.rpc(actor, { schemaVersion: 1, action: "preview", target, expectedRevision,
        change: { kind: "service", policy: { service: "mcp", actions: ["read"], resource: { kind: "account" }, groupRead: false, scheduleRead: false } } });
      failDiscovery = scenario === "failed";
      duringDiscovery = scenario === "cancelled" ? async () => {
        assert.equal((await access.rpc(actor, { schemaVersion: 1, action: "status", operationId })).state, "pending");
        await access.rpc(actor, { schemaVersion: 1, action: "cancel", operationId });
      } : undefined;
      const applied = await access.rpc(actor, { schemaVersion: 1, action: "apply", previewId: prev.previewId, operationId, expectedRevision });
      assert.equal(applied.state, scenario);
      assert.equal((await access.rpc(actor, { schemaVersion: 1, action: "status", operationId })).state, scenario);
      assert.equal(mcp.listServersForTurn(actor).some(s => s.serverId === server.serverId), scenario === "applied");
    }
    assert.ok(calls.length && calls.every(c => c.auth === "Bearer replacement"));
  } finally {
    mcp.close();
    accessLedger.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
