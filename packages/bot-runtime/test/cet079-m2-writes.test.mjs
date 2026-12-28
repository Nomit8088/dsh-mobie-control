import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  BOT_CAP_CONNECTOR_ACCESS,
  BOT_CAP_GOOGLE_CONNECTION,
  BOT_CAP_PRIVATE_APPROVAL,
  BOT_CAP_PRIVATE_RECORDS,
  BotError,
} from "@dsh-mobile/protocol";
import { BotLedger } from "../lib/ledger.js";
import { ConnectorAccessService } from "../lib/connector-access.js";
import { BotGoogleConnections } from "../lib/google-connections.js";
import {
  createGoogleCalendarWriteTool,
  isCet079ConnectorWriteTool,
} from "../lib/capabilities/google-writes.js";
import { createConnectorTools } from "../lib/engine/connector-tools.js";
import { liveRecord } from "../lib/engine/private-approvals.js";
import {
  canSeeConnectorWriteCard,
  parseConnectorWriteBinding,
  reconcileConnectorWrite,
} from "../lib/private-connectors.js";

const TARGET = { app: "google", instance: "default" };
const makeOpId = () => `op_${randomBytes(16).toString("base64url")}`;

function makeSession(botId, accountId = "acc_alice", nodeId = "bn_node1") {
  return {
    nodeId,
    botId,
    accountId,
    registrationId: "reg_1",
    deviceId: "d_1",
    loginSessionId: "ls_1",
    deviceKeyFingerprint: "fp_1",
    bindingId: "bb_1",
    leaseId: "lease_1",
    authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
    leaseExpiresAt: 1_700_100_000_000,
    loginAbsoluteExpiresAt: 1_700_100_000_000,
    scope: {
      nodeId,
      botId,
      accountId,
      threadId: "thr_main",
      botGrantEpoch: 1,
      allowedModels: ["gpt-5"],
      capabilityPacks: [],
      permissions: { search: true, browser: false, schedules: true, connectors: true, computer: false },
      quotas: { maxDailyTurns: 100, maxDailyTokens: 100000, maxDailySearches: 100, maxSchedules: 10 },
    },
    context: {
      connectorAccess: true,
      googleConnection: true,
      privateRecords: true,
      privateApproval: true,
      negotiatedCaps: [
        BOT_CAP_CONNECTOR_ACCESS,
        BOT_CAP_GOOGLE_CONNECTION,
        BOT_CAP_PRIVATE_RECORDS,
        BOT_CAP_PRIVATE_APPROVAL,
      ],
    },
  };
}

function createHarness(t, opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), "cet079-m2-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let clock = 1_700_000_000_000;
  const now = () => clock;
  const advance = ms => { clock += ms; };

  const encKey = randomBytes(32);
  const ledger = new BotLedger(join(dir, "bot.sqlite"));
  ledger.connectorAccess.setEncryptionKey(encKey);
  t.after(() => ledger.close());

  const bots = [
    { botId: "bot_a", displayName: "Bot A" },
    { botId: "bot_b", displayName: "Bot B" },
  ];

  // Mock Google upstream state + call ledger
  const events = new Map();
  let postCount = 0;
  let patchCount = 0;
  let deleteCount = 0;
  let getCount = 0;
  let forcePatchStatus = null;
  let forcePostError = null;
  let forceDeleteError = null;

  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    const method = (init.method ?? "GET").toUpperCase();
    if (u.startsWith("https://oauth2.googleapis.com/token")) {
      const body = String(init.body ?? "");
      const params = new URLSearchParams(body);
      const scope = params.get("code") === "code_write"
        ? "openid email https://www.googleapis.com/auth/calendar.events.owned"
        : "openid email https://www.googleapis.com/auth/calendar.events.owned.readonly";
      return new Response(JSON.stringify({
        access_token: "ya29.mock_token",
        refresh_token: "1//mock_refresh",
        expires_in: 3600,
        token_type: "Bearer",
        scope,
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.startsWith("https://openidconnect.googleapis.com/v1/userinfo")) {
      return new Response(JSON.stringify({
        sub: "google-sub-alice",
        email: "alice@example.com",
        email_verified: true,
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.startsWith("https://www.googleapis.com/calendar/v3/calendars/primary/events")) {
      const parsedUrl = new URL(u);
      const parts = parsedUrl.pathname.split("/").filter(Boolean);
      const eventId = parts.length > 5 ? decodeURIComponent(parts[5]) : undefined;

      if (method === "POST") {
        postCount++;
        if (forcePostError) throw forcePostError;
        const body = JSON.parse(String(init.body ?? "{}"));
        const id = body.id ?? `evt_${postCount}`;
        const saved = {
          id,
          etag: `"etag-${postCount}-v1"`,
          summary: body.summary ?? "",
          start: body.start ?? {},
          end: body.end ?? {},
          attendees: body.attendees ?? [],
          organizer: { email: "alice@example.com" },
          htmlLink: `https://calendar.google.com/calendar/event?eid=${id}`,
        };
        events.set(id, saved);
        return new Response(JSON.stringify(saved), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (method === "GET" && eventId) {
        getCount++;
        const ev = events.get(eventId);
        if (!ev) return new Response(JSON.stringify({ error: { code: 404 } }), { status: 404 });
        return new Response(JSON.stringify(ev), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (method === "GET") {
        getCount++;
        return new Response(JSON.stringify({ items: [...events.values()] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (method === "PATCH" && eventId) {
        patchCount++;
        const ifMatch = init.headers?.["If-Match"] ?? init.headers?.["if-match"];
        if (forcePatchStatus === 412) {
          return new Response(JSON.stringify({ error: { code: 412 } }), { status: 412 });
        }
        const ev = events.get(eventId);
        if (!ev) return new Response(JSON.stringify({ error: { code: 404 } }), { status: 404 });
        if (ifMatch && ifMatch !== ev.etag) {
          return new Response(JSON.stringify({ error: { code: 412 } }), { status: 412 });
        }
        const patch = JSON.parse(String(init.body ?? "{}"));
        const updated = {
          ...ev,
          ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
          ...(patch.start !== undefined ? { start: patch.start } : {}),
          ...(patch.end !== undefined ? { end: patch.end } : {}),
          etag: `"etag-patched-${patchCount}"`,
        };
        events.set(eventId, updated);
        return new Response(JSON.stringify(updated), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (method === "DELETE" && eventId) {
        deleteCount++;
        if (forceDeleteError) throw forceDeleteError;
        const ev = events.get(eventId);
        if (!ev) return new Response("", { status: 404 });
        const ifMatch = init.headers?.["If-Match"] ?? init.headers?.["if-match"];
        if (ifMatch && ifMatch !== ev.etag) {
          return new Response("", { status: 412 });
        }
        events.delete(eventId);
        return new Response("", { status: 204 });
      }
    }
    throw new Error(`Unexpected fetch ${method} ${u}`);
  };

  const access = new ConnectorAccessService({
    store: ledger.connectorAccess,
    platformId: "plat_1",
    platformOrigin: "https://cetus.example",
    now,
    assertSessionAccess: s => s.scope.permissions,
    isBotEligible: (_accountId, botId) => bots.some(b => b.botId === botId),
    listEligibleBots: () => bots,
    onRevoked: ({ accountId, target, service, botId }) => {
      ledger.privateRecords.revokePendingByConnector(accountId, target, { service, botId }, now());
    },
  });

  const google = new BotGoogleConnections(
    {
      clientId: "cid.apps.googleusercontent.com",
      clientSecret: "csecret",
      publicOrigin: "https://node.example",
      encryptionKey: randomBytes(32),
      fetch: mockFetch,
    },
    ledger.google,
    "plat_1",
    "https://cetus.example",
    () => {},
    now,
    access,
  );

  const sessionA = makeSession("bot_a");
  const sessionB = makeSession("bot_b");

  async function applyPolicy(session, policy, oauthCode = "code_write") {
    const listed = await access.rpc(session, { schemaVersion: 1, action: "list", view: "apps" });
    const row = listed.items.find(i => i.target.app === "google" && i.service === policy.service);
    const rev = row?.revision ?? 1;
    const prev = await access.rpc(session, {
      schemaVersion: 1,
      action: "preview",
      target: TARGET,
      expectedRevision: rev,
      change: { kind: "service", policy },
    });
    const opId = makeOpId();
    const applied = await access.rpc(session, {
      schemaVersion: 1,
      action: "apply",
      previewId: prev.previewId,
      expectedRevision: prev.revision,
      operationId: opId,
    });
    if (applied.state === "needs_auth") {
      const started = google.request(session, { action: "start", changeOperationId: opId });
      const state = new URL(started.authorizationUrl).searchParams.get("state");
      const ok = await google.callback(new URLSearchParams({ code: oauthCode, state }));
      assert.equal(ok, true, "OAuth callback should succeed");
    }
  }

  function registerTurnAndCard(session, turnId, callId, approval, argsDigest, ttlMs = 120_000, settlePrevious = true) {
    const reqId = `req_${turnId}`;
    const res = ledger.beginTurnIntent({
      turnId,
      requestId: reqId,
      botId: session.botId,
      accountId: session.accountId,
      threadId: session.scope.threadId,
      argsDigest,
      now: now(),
    });
    if (res.kind === "busy" && settlePrevious) {
      ledger.settleTurn(res.activeTurnId, "completed", { estimatedTokens: 0 }, now());
      const retry = ledger.beginTurnIntent({
        turnId,
        requestId: reqId,
        botId: session.botId,
        accountId: session.accountId,
        threadId: session.scope.threadId,
        argsDigest,
        now: now(),
      });
      assert.equal(retry.kind, "created");
    } else {
      assert.equal(res.kind, "created");
    }
    const op = ledger.privateRecords.begin(session.scope, turnId, reqId, now());
    assert.ok(op);
    const confirmId = `cfm_${randomBytes(8).toString("base64url")}`;
    const row = ledger.createConfirmation({
      confirmId,
      nodeId: session.nodeId,
      botId: session.botId,
      accountId: session.accountId,
      turnId,
      toolCallId: callId,
      toolName: "bot_google_calendar_write",
      title: approval.title,
      summary: approval.summary,
      argsDigest,
      argsPreview: approval.preview,
      allowTurnGrant: true, // Even if caller tries to pass true, liveRecord MUST force false!
      ttlMs,
      now: now(),
    });
    const record = liveRecord(row, op.source, JSON.stringify(approval.connectorBinding));
    assert.equal(record.card.allowTurnGrant, false, "CET-079 write card MUST forbid turn grant");
    assert.equal(record.card.needsSecondCheck, true, "CET-079 write card MUST require second check");
    ledger.privateRecords.register(record);
    return { confirmId, op, card: record.card };
  }

  return {
    ledger, access, google, sessionA, sessionB, events, now, advance, applyPolicy, registerTurnAndCard,
    counts: () => ({ postCount, patchCount, deleteCount, getCount }),
    resetCounts: () => { postCount = 0; patchCount = 0; deleteCount = 0; getCount = 0; },
    setForcePatchStatus: s => { forcePatchStatus = s; },
    setForcePostError: e => { forcePostError = e; },
    setForceDeleteError: e => { forceDeleteError = e; },
  };
}

test("G08/G09/G10: Calendar write enforces split actions, If-Match 412, recurrence guard, no turn-grant, and single outbound claim", async t => {
  const h = createHarness(t);
  await h.applyPolicy(h.sessionA, {
    service: "calendar",
    actions: ["search", "read", "create_event", "update_event"],
    resource: { kind: "primary" },
    groupRead: false,
    scheduleRead: false,
  });

  const allowedActions = h.google.availableActionsForActor(h.sessionA, "calendar", () => {}, "private")
    .filter(a => a === "create_event" || a === "update_event" || a === "delete_event");
  assert.deepEqual(allowedActions, ["create_event", "update_event"]);
  assert.equal(isCet079ConnectorWriteTool("bot_google_calendar_write"), true);

  const signal = new AbortController().signal;
  const tool = createGoogleCalendarWriteTool({
    scope: h.sessionA.scope,
    ledger: h.ledger,
    signal,
    now: h.now,
    calendarWrite: {
      allowedActions,
      resolveSnapshot: action => h.google.resolveSnapshotForActor(h.sessionA, "calendar", action, () => {}, "primary", "private"),
      inspectEvent: (eventId, sig) => h.google.inspectCalendarEvent(h.sessionA, eventId, () => {}, { signal: sig }),
      executeWrite: (req, opts) => h.google.executeForActor(h.sessionA, req, () => {}, {
        signal: opts.signal,
        scene: "private",
        resourceId: "primary",
        approvedSnapshot: opts.approvedSnapshot,
        beforeOutbound: opts.beforeOutbound,
      }),
    },
  });
  assert.ok(tool);

  // delete_event is NOT enabled in policy -> rejected before approval!
  await assert.rejects(
    tool.prepareConnectorApproval({ action: "delete_event", calendarId: "primary", eventId: "evt_12345" }, "call_del"),
    /不完整或超出允许范围|不允许/,
  );
  assert.equal(h.counts().deleteCount, 0);

  // 1) create_event -> pre-assigned base32hex ID, single-use approve, no turn grant, dual-phone race!
  const createArgs = {
    action: "create_event",
    calendarId: "primary",
    summary: "项目同步会",
    start: "2026-05-01T10:00:00+08:00",
    end: "2026-05-01T11:00:00+08:00",
    attendees: ["bob@example.com"],
    sendUpdates: "all",
  };
  const prepared = await tool.prepareConnectorApproval(createArgs, "call_create_1");
  assert.match(prepared.binding.eventId, /^cetus[0-9a-v]+$/);
  assert.match(String(prepared.preview["通知影响"]), /所有参会人/);

  const argsDigest = "a".repeat(64);
  const { confirmId, card } = h.registerTurnAndCard(h.sessionA, "turn_1", "call_create_1", prepared, argsDigest);

  // G10: turn grant MUST be rejected!
  assert.throws(() => {
    h.ledger.privateRecords.decide(h.sessionA.scope, {
      schemaVersion: 1,
      threadId: "thr_main",
      confirmId,
      turnId: "turn_1",
      toolCallId: "call_create_1",
      argsDigest,
      expectedRevision: card.revision,
      operationId: makeOpId(),
      decision: { approved: true, grantScope: "turn" },
    }, h.now(), () => {});
  }, { code: "confirm/mismatch" });

  // G09: Dual-phone concurrent approve race -> first approves, second sees decided card, outbound claim succeeds AT MOST ONCE!
  const opPhone1 = makeOpId();
  const opPhone2 = makeOpId();
  let liveConsumed = 0;
  h.ledger.privateRecords.decide(h.sessionA.scope, {
    schemaVersion: 1, threadId: "thr_main", confirmId, turnId: "turn_1", toolCallId: "call_create_1",
    argsDigest, expectedRevision: card.revision, operationId: opPhone1, decision: { approved: true, grantScope: "once" },
  }, h.now(), () => {
    liveConsumed++;
    h.ledger.privateRecords.liveDecision(confirmId, "approved", h.now(), "once");
  });
  h.ledger.privateRecords.decide(h.sessionA.scope, {
    schemaVersion: 1, threadId: "thr_main", confirmId, turnId: "turn_1", toolCallId: "call_create_1",
    argsDigest, expectedRevision: card.revision, operationId: opPhone2, decision: { approved: true, grantScope: "once" },
  }, h.now(), () => {
    liveConsumed++;
    h.ledger.privateRecords.liveDecision(confirmId, "approved", h.now(), "once");
  });
  assert.equal(liveConsumed, 1, "Only one phone may consume the pending live card");

  const execRes = await tool.execute(createArgs, {
    agent: { toolCallId: "call_create_1" },
    claimOutbound: rec => h.ledger.privateRecords.claimLiveOutbound("turn_1", "call_create_1", h.now(), rec),
  });
  assert.equal(execRes.ok, true);
  assert.equal(h.counts().postCount, 1);
  // Attempting to claim outbound a second time MUST fail closed!
  assert.throws(
    () => h.ledger.privateRecords.claimLiveOutbound("turn_1", "call_create_1", h.now()),
    { code: "confirm/already-consumed" },
  );
  h.ledger.privateRecords.liveExecution("turn_1", "call_create_1", "succeeded", h.now());

  // 2) Recurrence guard: master recurring series MUST be rejected before approval!
  h.events.set("evt_recurring_master", {
    id: "evt_recurring_master",
    etag: '"etag-rec-1"',
    summary: "每周站会",
    start: { dateTime: "2026-05-02T09:00:00+08:00" },
    end: { dateTime: "2026-05-02T09:30:00+08:00" },
    recurrence: ["RRULE:FREQ=WEEKLY"],
  });
  await assert.rejects(
    tool.prepareConnectorApproval({
      action: "update_event",
      calendarId: "primary",
      eventId: "evt_recurring_master",
      summary: "改名",
    }, "call_rec"),
    /周期日程系列/,
  );

  // 3) update_event with If-Match HTTP 412 -> fails cleanly without retry!
  const createdId = prepared.binding.eventId;
  const updateArgs = {
    action: "update_event",
    calendarId: "primary",
    eventId: createdId,
    summary: "项目同步会（改期）",
  };
  const updPrep = await tool.prepareConnectorApproval(updateArgs, "call_upd_1");
  const { confirmId: updCfm } = h.registerTurnAndCard(h.sessionA, "turn_2", "call_upd_1", updPrep, "b".repeat(64));
  h.ledger.privateRecords.liveDecision(updCfm, "approved", h.now(), "once");
  h.setForcePatchStatus(412);
  await assert.rejects(
    tool.execute(updateArgs, {
      agent: { toolCallId: "call_upd_1" },
      claimOutbound: rec => h.ledger.privateRecords.claimLiveOutbound("turn_2", "call_upd_1", h.now(), rec),
    }),
    { code: "connector/conflict" },
  );
  assert.equal(h.counts().patchCount, 1, "HTTP 412 MUST NOT retry");
  h.setForcePatchStatus(null);
});

test("G11/G12: Revocation invalidates pending & waiting cards, crash recovery separates waiting vs running, and pure-read reconcile handles create/update/delete", async t => {
  const h = createHarness(t);
  await h.applyPolicy(h.sessionA, {
    service: "calendar",
    actions: ["search", "read", "create_event", "update_event", "delete_event"],
    resource: { kind: "primary" },
    groupRead: false,
    scheduleRead: false,
  });

  const signal = new AbortController().signal;
  const makeTool = () => createGoogleCalendarWriteTool({
    scope: h.sessionA.scope,
    ledger: h.ledger,
    signal,
    now: h.now,
    calendarWrite: {
      allowedActions: ["create_event", "update_event", "delete_event"],
      resolveSnapshot: action => h.google.resolveSnapshotForActor(h.sessionA, "calendar", action, () => {}, "primary", "private"),
      inspectEvent: (eventId, sig) => h.google.inspectCalendarEvent(h.sessionA, eventId, () => {}, { signal: sig }),
      executeWrite: (req, opts) => h.google.executeForActor(h.sessionA, req, () => {}, {
        signal: opts.signal,
        scene: "private",
        resourceId: "primary",
        approvedSnapshot: opts.approvedSnapshot,
        beforeOutbound: opts.beforeOutbound,
      }),
    },
  });

  // Scenario A: Crash while `waiting` (pre-outbound) -> recovers to `not_executed`; `running` -> recovers to `unknown`!
  const tool1 = makeTool();
  const cArgs1 = {
    action: "create_event", calendarId: "primary", summary: "重启前未发",
    start: "2026-05-03T10:00:00+08:00", end: "2026-05-03T11:00:00+08:00",
  };
  const p1 = await tool1.prepareConnectorApproval(cArgs1, "call_wait");
  const { confirmId: cfmWait } = h.registerTurnAndCard(h.sessionA, "turn_wait", "call_wait", p1, "c".repeat(64));
  h.ledger.privateRecords.liveDecision(cfmWait, "approved", h.now(), "once");

  const cArgs2 = {
    action: "create_event", calendarId: "primary", summary: "发后断网",
    start: "2026-05-04T10:00:00+08:00", end: "2026-05-04T11:00:00+08:00",
  };
  const p2 = await tool1.prepareConnectorApproval(cArgs2, "call_run");
  const { confirmId: cfmRun } = h.registerTurnAndCard(h.sessionA, "turn_run", "call_run", p2, "d".repeat(64));
  h.ledger.privateRecords.liveDecision(cfmRun, "approved", h.now(), "once");
  h.ledger.privateRecords.claimLiveOutbound("turn_run", "call_run", h.now(), p2.connectorBinding.reconcile);

  h.ledger.privateRecords.recover(h.now());
  assert.equal(h.ledger.privateRecords.card(h.sessionA.scope, cfmWait).execution, "not_executed");
  assert.equal(h.ledger.privateRecords.card(h.sessionA.scope, cfmRun).execution, "unknown");

  // Scenario B: Pure-read reconciliation for `create_event`: when server actually stored event -> `succeeded`, 0 POSTs!
  h.resetCounts();
  h.events.set(p2.binding.eventId, {
    id: p2.binding.eventId,
    etag: '"etag-created-after-drop"',
    summary: "发后断网",
    start: { dateTime: "2026-05-04T10:00:00+08:00" },
    end: { dateTime: "2026-05-04T11:00:00+08:00" },
  });
  const outcomeCreate = await reconcileConnectorWrite(
    { connectorAccess: h.access, google: h.google },
    h.sessionA,
    p2.connectorBinding,
    () => {},
    signal,
  );
  assert.equal(outcomeCreate, "succeeded");
  assert.equal(h.counts().postCount, 0, "Reconciliation MUST be pure read");
  assert.equal(h.counts().getCount, 1);

  // Scenario C: Pure-read reconciliation for `delete_event`: even when GET returns 404, MUST stay `unknown`!
  h.events.set("evt_to_del", {
    id: "evt_to_del", etag: '"etag-del-1"', summary: "待删日程",
    start: { dateTime: "2026-05-05T10:00:00+08:00" }, end: { dateTime: "2026-05-05T11:00:00+08:00" },
  });
  const delPrep = await tool1.prepareConnectorApproval({ action: "delete_event", calendarId: "primary", eventId: "evt_to_del" }, "call_del_rec");
  h.events.delete("evt_to_del"); // simulate 404 on upstream
  h.resetCounts();
  const outcomeDel = await reconcileConnectorWrite(
    { connectorAccess: h.access, google: h.google },
    h.sessionA,
    delPrep.connectorBinding,
    () => {},
    signal,
  );
  assert.equal(outcomeDel, "unknown", "Delete 404 alone MUST NOT mark succeeded");
  assert.equal(h.counts().deleteCount, 0);

  // Scenario D: Revocation (narrowing policy to read-only) immediately revokes pending card, hides details, and blocks reconcile with 0 upstream calls!
  const p3 = await tool1.prepareConnectorApproval({
    action: "create_event", calendarId: "primary", summary: "将被撤权",
    start: "2026-05-06T10:00:00+08:00", end: "2026-05-06T11:00:00+08:00",
  }, "call_rev");
  const { confirmId: cfmRev } = h.registerTurnAndCard(h.sessionA, "turn_rev", "call_rev", p3, "e".repeat(64));
  assert.equal(canSeeConnectorWriteCard(h.access, h.sessionA, JSON.stringify(p3.connectorBinding)), true);

  await h.applyPolicy(h.sessionA, {
    service: "calendar",
    actions: ["search", "read"],
    resource: { kind: "primary" },
    groupRead: false,
    scheduleRead: false,
  });

  const revokedCard = h.ledger.privateRecords.card(h.sessionA.scope, cfmRev);
  assert.equal(revokedCard.decision, "revoked");
  assert.equal(revokedCard.execution, "not_executed");
  assert.equal(canSeeConnectorWriteCard(h.access, h.sessionA, JSON.stringify(p3.connectorBinding)), false);

  h.resetCounts();
  const outcomeAfterRevoke = await reconcileConnectorWrite(
    { connectorAccess: h.access, google: h.google },
    h.sessionA,
    p2.connectorBinding,
    () => {},
    signal,
  );
  assert.equal(outcomeAfterRevoke, "revoked");
  assert.equal(h.counts().getCount, 0, "Revoked card MUST NOT touch upstream");
});

test("G13/G14: Personal group, schedule, Bot exception, and dependency version isolation", async t => {
  const h = createHarness(t);
  await h.applyPolicy(h.sessionA, {
    service: "calendar",
    actions: ["search", "read", "create_event"],
    resource: { kind: "primary" },
    groupRead: false,
    scheduleRead: false,
  });

  // By default groupRead & scheduleRead are OFF!
  assert.deepEqual(h.google.availableServices(h.sessionA, "private"), ["calendar"]);
  assert.deepEqual(h.google.availableServices(h.sessionA, "personal_group"), []);
  assert.deepEqual(h.google.availableServices(h.sessionA, "schedule"), []);

  const vBefore = JSON.stringify(h.google.turnVersion(h.sessionA));

  // Enable groupRead & scheduleRead -> still strictly read-only in both scenes!
  await h.applyPolicy(h.sessionA, {
    service: "calendar",
    actions: ["search", "read", "create_event"],
    resource: { kind: "primary" },
    groupRead: true,
    scheduleRead: true,
  });
  assert.deepEqual(h.google.availableServices(h.sessionA, "personal_group"), ["calendar"]);
  assert.deepEqual(h.google.availableServices(h.sessionA, "schedule"), ["calendar"]);
  assert.deepEqual(h.google.availableActionsForActor(h.sessionA, "calendar", () => {}, "personal_group"), ["search", "read"]);
  assert.deepEqual(h.google.availableActionsForActor(h.sessionA, "calendar", () => {}, "schedule"), ["search", "read"]);

  // Group and unattended createConnectorTools NEVER mount bot_google_calendar_write!
  const dummyWriteAdapter = {
    allowedActions: ["create_event"],
    resolveSnapshot: () => h.google.resolveSnapshotForActor(h.sessionA, "calendar", "create_event", () => {}, "primary", "private"),
    inspectEvent: async () => null,
    executeWrite: async () => [],
  };
  const groupTools = createConnectorTools({
    scope: h.sessionA.scope, ledger: h.ledger, signal: new AbortController().signal, now: h.now,
    assertAccess: () => {}, unattended: false, isGroup: true, privateApproval: true,
    google: { services: ["calendar"], isAvailable: () => true, execute: async () => [], calendarWrite: dummyWriteAdapter },
  });
  assert.equal(Boolean(groupTools.bot_google_workspace), true);
  assert.equal(Boolean(groupTools.bot_google_calendar_write), false, "Personal group MUST NEVER mount write tool");

  const scheduleTools = createConnectorTools({
    scope: h.sessionA.scope, ledger: h.ledger, signal: new AbortController().signal, now: h.now,
    assertAccess: () => {}, unattended: true, isGroup: false, privateApproval: true,
    google: { services: ["calendar"], isAvailable: () => true, execute: async () => [], calendarWrite: dummyWriteAdapter },
  });
  assert.equal(Boolean(scheduleTools.bot_google_workspace), true);
  assert.equal(Boolean(scheduleTools.bot_google_calendar_write), false, "Schedule MUST NEVER mount write tool");

  // Block Bot B -> Bot B loses group & schedule & private access, while Bot A keeps it, AND Bot B's turnVersion changes (historyScope isolation)!
  const vB_before = JSON.stringify(h.google.turnVersion(h.sessionB));
  const listed = await h.access.rpc(h.sessionA, { schemaVersion: 1, action: "list", view: "apps" });
  const rev = listed.items.find(i => i.target.app === "google" && i.service === "calendar").revision;
  const prev = await h.access.rpc(h.sessionA, {
    schemaVersion: 1, action: "preview", target: TARGET, expectedRevision: rev,
    change: { kind: "exception", service: "calendar", botId: "bot_b", blocked: true },
  });
  await h.access.rpc(h.sessionA, {
    schemaVersion: 1, action: "apply", previewId: prev.previewId, expectedRevision: prev.revision, operationId: makeOpId(),
  });

  assert.deepEqual(h.google.availableServices(h.sessionB, "private"), []);
  assert.deepEqual(h.google.availableServices(h.sessionB, "personal_group"), []);
  assert.deepEqual(h.google.availableServices(h.sessionB, "schedule"), []);
  assert.deepEqual(h.google.availableServices(h.sessionA, "personal_group"), ["calendar"]);
  const vB_after = JSON.stringify(h.google.turnVersion(h.sessionB));
  assert.notEqual(vB_before, vB_after, "Blocking Bot B MUST rotate turnVersion / historyScope");
  assert.notEqual(vBefore, JSON.stringify(h.google.turnVersion(h.sessionA)));
});
