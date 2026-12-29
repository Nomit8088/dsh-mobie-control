import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import {
  BOT_CAP_CONNECTOR_ACCESS,
  BotError,
} from "@dsh-mobile/protocol";
import { BotLedger } from "../lib/ledger.js";
import { ConnectorAccessService } from "../lib/connector-access.js";
import { BotGoogleConnections, GOOGLE_DEFAULT_TARGET } from "../lib/google-connections.js";
import { BotMailConnections, QQ_MAIL_DEFAULT_TARGET } from "../lib/mail-connections.js";
import {
  GOOGLE_SCOPE_CALENDAR_READONLY,
  GOOGLE_SCOPE_CALENDAR_WRITE,
  GOOGLE_SCOPE_GMAIL_READONLY,
  GOOGLE_SCOPE_DRIVE_READONLY,
} from "../lib/google-api.js";
import { createGoogleConnectionTool } from "../lib/capabilities/search.js";

const opId = (tag) => `op_${Buffer.from(tag.padEnd(16, "0")).subarray(0, 16).toString("base64url")}`;
const FULL_PERMS = { search: true, browser: false, schedules: true, connectors: true };

function makeSession(overrides = {}) {
  return {
    nodeId: "bn_1",
    botId: "bot_A",
    accountId: "acc_1",
    registrationId: "reg_1",
    deviceId: "d_1",
    loginSessionId: "login_1",
    deviceKeyFingerprint: "fp_1",
    leaseId: "lease_1",
    bindingId: "bb_1",
    authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
    leaseExpiresAt: 10_000_000,
    loginAbsoluteExpiresAt: 10_000_000,
    scope: {
      nodeId: "bn_1", botId: "bot_A", accountId: "acc_1", threadId: "main:bot_A:acc_1",
      botGrantEpoch: 1, permissions: FULL_PERMS, quotas: { maxDailySearches: 100 },
    },
    context: { negotiatedCaps: [BOT_CAP_CONNECTOR_ACCESS], connectorAccess: true },
    ...overrides,
  };
}

function createHarness() {
  const ledger = new BotLedger(":memory:");
  const key = randomBytes(32);
  ledger.connectorAccess.setEncryptionKey(key);
  let now = 100_000;
  let subject = "google-sub-1";
  let email = "lin@example.com";
  const botsByAccount = new Map([
    ["acc_1", [
      { botId: "bot_A", displayName: "日程助手" },
      { botId: "bot_B", displayName: "研发助手" },
    ]],
    ["acc_2", [
      { botId: "bot_A", displayName: "日程助手" },
    ]],
  ]);
  const changedEvents = [];
  const upstreamCalls = { oauth: 0, calendarRead: 0, calendarWrite: 0, gmail: 0, drive: 0, other: 0 };
  let nextTokenScope = null;
  let nextRefreshResponse = null;

  const access = new ConnectorAccessService({
    store: ledger.connectorAccess,
    platformId: "plat_1",
    platformOrigin: "https://platform.example.com",
    now: () => now,
    assertSessionAccess: () => FULL_PERMS,
    listEligibleBots: (accountId) => botsByAccount.get(accountId) ?? [],
    isBotEligible: (accountId, botId) => (botsByAccount.get(accountId) ?? []).some(b => b.botId === botId),
    onChanged: (accountId, nodeId, frame) => changedEvents.push({ accountId, nodeId, frame }),
  });

  const google = new BotGoogleConnections(
    {
      clientId: "cid-1",
      clientSecret: "csecret-1",
      publicOrigin: "https://bot.example.com",
      encryptionKey: key,
      fetch: async (input, init) => {
        const url = new URL(typeof input === "string" ? input : input.url);
        if (url.hostname === "oauth2.googleapis.com") {
          upstreamCalls.oauth++;
          const body = new URLSearchParams(String(init?.body ?? ""));
          if (body.get("grant_type") === "refresh_token") {
            if (nextRefreshResponse) return nextRefreshResponse();
            return Response.json({ access_token: "fresh-tok", expires_in: 3600 });
          }
          const scope = nextTokenScope ?? GOOGLE_SCOPE_CALENDAR_READONLY;
          return Response.json({
            access_token: "acc-tok-1",
            refresh_token: "ref-tok-1",
            expires_in: 3600,
            token_type: "Bearer",
            ...(scope !== null ? { scope } : {}),
          });
        }
        if (url.hostname === "openidconnect.googleapis.com") {
          upstreamCalls.oauth++;
          return Response.json({ sub: subject, email, email_verified: true });
        }
        if (url.hostname === "www.googleapis.com" && url.pathname.startsWith("/calendar/v3/calendars/primary/events")) {
          if ((init?.method ?? "GET") === "GET") {
            upstreamCalls.calendarRead++;
            return Response.json({
              items: [{ id: "evt1", summary: "设计周会", start: { dateTime: "2026-12-29T10:00:00+08:00" }, status: "confirmed" }],
            });
          }
          upstreamCalls.calendarWrite++;
          return Response.json({ id: "evt1", summary: "updated" });
        }
        if (url.hostname === "gmail.googleapis.com") {
          upstreamCalls.gmail++;
          return Response.json({ messages: [] });
        }
        if (url.hostname === "www.googleapis.com" && url.pathname.startsWith("/drive/v3/")) {
          upstreamCalls.drive++;
          return Response.json({ files: [] });
        }
        upstreamCalls.other++;
        return Response.json({});
      },
    },
    ledger.google,
    "plat_1",
    "https://platform.example.com",
    () => {},
    () => now,
    access,
  );

  // Also wire QQ Mail adapter to test cross-app isolation (G05)
  const mail = new BotMailConnections(
    { encryptionKey: key, providers: ["qq"] },
    ledger.mail,
    "plat_1",
    "https://platform.example.com",
    () => {},
    () => now,
    access,
  );

  return {
    ledger, access, google, mail, botsByAccount, changedEvents, upstreamCalls,
    setNow: (t) => { now = t; },
    setSubject: (s) => { subject = s; },
    setEmail: (e) => { email = e; },
    setNextTokenScope: (s) => { nextTokenScope = s; },
    setNextRefreshResponse: (fn) => { nextRefreshResponse = fn; },
  };
}

async function connectCalendarReadOnly(h, sessionA, expectedRev = 1, opTag = "cal_ro") {
  const calReadPolicy = {
    service: "calendar",
    actions: ["search", "read"],
    resource: { kind: "primary" },
    groupRead: false,
    scheduleRead: false,
  };
  const preview = await h.access.rpc(sessionA, {
    schemaVersion: 1, action: "preview", target: GOOGLE_DEFAULT_TARGET,
    expectedRevision: expectedRev,
    change: { kind: "service", policy: calReadPolicy },
  });
  assert.equal(preview.requiresAuth, true);
  assert.deepEqual(preview.upstreamAdded, ["calendar.events.owned.readonly"]);
  const applied = await h.access.rpc(sessionA, {
    schemaVersion: 1, action: "apply", previewId: preview.previewId,
    expectedRevision: expectedRev, operationId: opId(opTag),
  });
  assert.equal(applied.state, "needs_auth");

  const start = h.google.request(sessionA, { action: "start", changeOperationId: opId(opTag) });
  assert.equal(start.action, "start");
  const authUrl = new URL(start.authorizationUrl);
  const scopes = authUrl.searchParams.get("scope").split(" ");
  assert.deepEqual(scopes, ["openid", "email", GOOGLE_SCOPE_CALENDAR_READONLY]);
  // Verify NO Gmail, NO Drive, NO Calendar write requested!
  assert.equal(scopes.some(s => s.includes("gmail") || s.includes("drive")), false);
  assert.equal(scopes.includes(GOOGLE_SCOPE_CALENDAR_WRITE), false);

  h.setNextTokenScope(GOOGLE_SCOPE_CALENDAR_READONLY);
  const ok = await h.google.callback(new URLSearchParams({
    state: authUrl.searchParams.get("state"),
    code: "auth-code-1",
  }));
  assert.equal(ok, true);
  const status = await h.access.rpc(sessionA, { schemaVersion: 1, action: "status", operationId: opId(opTag) });
  assert.equal(status.state, "applied");
  return status.revision;
}

test("cancel before a lost apply arrives releases the client and rejects the late operation", async () => {
  const h = createHarness();
  try {
    const session = makeSession({ botId: "bot_A" });
    const op = { schemaVersion: 1, operationId: opId("late") };
    const preview = await h.access.rpc(session, {
      schemaVersion: 1, action: "preview", target: GOOGLE_DEFAULT_TARGET, expectedRevision: 1,
      change: { kind: "service", policy: { service: "calendar", actions: ["read"], resource: { kind: "primary" }, groupRead: false, scheduleRead: false } },
    });
    assert.equal((await h.access.rpc(session, { ...op, action: "status" })).state, "unknown");
    assert.equal((await h.access.rpc(session, { ...op, action: "cancel" })).state, "cancelled");
    assert.equal((await h.access.rpc(session, { ...op, action: "status" })).state, "cancelled");
    await assert.rejects(h.access.rpc(session, { ...op, action: "apply", previewId: preview.previewId, expectedRevision: 1 }), { code: "connector/conflict" });
    const other = makeSession({ botId: "bot_A", accountId: "acc_2" });
    assert.equal((await h.access.rpc(other, { ...op, action: "status" })).state, "unknown");
    await connectCalendarReadOnly(h, session, 1, "normal");
    assert.equal((await h.access.rpc(session, { ...op, operationId: opId("normal"), action: "cancel" })).state, "applied");
  } finally { h.ledger.close(); }
});

test("G01/G02/G03: minimal primary calendar connect shares A/B and new C, isolates accounts/nodes, zero unauthorized calls", async () => {
  const h = createHarness();
  try {
    const sessionA = makeSession({ botId: "bot_A" });
    const sessionB = makeSession({ botId: "bot_B" });
    const sessionOtherAcc = makeSession({ accountId: "acc_2", botId: "bot_A" });
    const sessionOtherNode = makeSession({ nodeId: "bn_2", botId: "bot_A" });

    // G01: Cancel/deny OAuth grants zero access
    const pCancel = await h.access.rpc(sessionA, {
      schemaVersion: 1, action: "preview", target: GOOGLE_DEFAULT_TARGET, expectedRevision: 1,
      change: { kind: "service", policy: { service: "calendar", actions: ["search", "read"], resource: { kind: "primary" }, groupRead: false, scheduleRead: false } },
    });
    await h.access.rpc(sessionA, { schemaVersion: 1, action: "apply", previewId: pCancel.previewId, expectedRevision: 1, operationId: opId("deny1") });
    const startDeny = h.google.request(sessionA, { action: "start", changeOperationId: opId("deny1") });
    const denyState = new URL(startDeny.authorizationUrl).searchParams.get("state");
    assert.equal(await h.google.callback(new URLSearchParams({ state: denyState, error: "access_denied" })), false);
    assert.deepEqual(h.google.availableServices(sessionA), []);
    assert.equal((await h.access.rpc(sessionA, { schemaVersion: 1, action: "status", operationId: opId("deny1") })).state, "cancelled");

    // G01: Connect primary calendar read-only from A
    const rev = await connectCalendarReadOnly(h, sessionA, 1, "cal1");
    assert.equal(rev, 2);

    // A and B can read calendar immediately
    assert.deepEqual(h.google.availableServices(sessionA), ["calendar"]);
    assert.deepEqual(h.google.availableServices(sessionB), ["calendar"]);
    const resA = await h.google.execute(sessionA, { action: "search", service: "calendar", query: "" }, new AbortController().signal);
    const resB = await h.google.execute(sessionB, { action: "search", service: "calendar", query: "" }, new AbortController().signal);
    assert.equal(resA.length, 1);
    assert.equal(resB.length, 1);

    // G02: Create brand-new Bot C -> immediately follows without re-auth!
    h.botsByAccount.get("acc_1").push({ botId: "bot_C", displayName: "旅行助手" });
    const sessionC = makeSession({ botId: "bot_C" });
    assert.deepEqual(h.google.availableServices(sessionC), ["calendar"]);
    const resC = await h.google.execute(sessionC, { action: "search", service: "calendar", query: "" }, new AbortController().signal);
    assert.equal(resC.length, 1);

    // Other account & other node cannot read
    assert.deepEqual(h.google.availableServices(sessionOtherAcc), []);
    assert.deepEqual(h.google.availableServices(sessionOtherNode), []);
    await assert.rejects(
      () => h.google.execute(sessionOtherAcc, { action: "search", service: "calendar", query: "" }, new AbortController().signal),
      { code: "capability/unavailable" },
    );

    // G03: Zero upstream calls for Gmail, Drive, other calendar, or unapproved write
    await assert.rejects(
      () => h.google.execute(sessionA, { action: "search", service: "gmail", query: "test" }, new AbortController().signal),
      { code: "capability/unavailable" },
    );
    await assert.rejects(
      () => h.google.execute(sessionA, { action: "search", service: "drive", query: "test" }, new AbortController().signal),
      { code: "capability/unavailable" },
    );
    await assert.rejects(
      () => h.google.executeForActor(sessionA, { action: "search", service: "calendar", query: "" }, () => {}, { resourceId: "other-calendar-id" }),
      { code: "capability/unavailable" },
    );
    await assert.rejects(
      () => h.google.execute(sessionA, { action: "create_event", service: "calendar", summary: "x", start: "2026-12-29", end: "2026-12-30" }, new AbortController().signal),
      { code: "permission/denied" },
    );
    assert.equal(h.upstreamCalls.gmail, 0);
    assert.equal(h.upstreamCalls.drive, 0);
    assert.equal(h.upstreamCalls.calendarWrite, 0);

    // M1.6: bot_google_workspace tool only exposes read-only actions (search/read)
    const tool = createGoogleConnectionTool({
      scope: sessionA.scope,
      ledger: h.ledger,
      google: {
        services: ["calendar"],
        isAvailable: s => h.google.availableServices(sessionA).includes(s),
        execute: (req, sig) => h.google.execute(sessionA, req, sig),
      },
      signal: new AbortController().signal,
      now: () => 100_000,
    });
    assert.equal(tool.inputSchema.safeParse({ action: "create_event", service: "calendar", summary: "x" }).success, false);
    assert.equal(tool.inputSchema.safeParse({ action: "search", service: "calendar", query: "" }).success, true);
  } finally {
    h.ledger.close();
  }
});

test("G04/G05/G06/G07: Bot B exception persists across expand/reconnect/epoch, app-wide block dominates, two-way views match, refresh narrows without widening", async () => {
  const h = createHarness();
  try {
    const sessionA = makeSession({ botId: "bot_A" });
    const sessionB = makeSession({ botId: "bot_B" });
    h.botsByAccount.get("acc_1").push({ botId: "bot_C", displayName: "旅行助手" });
    const sessionC = makeSession({ botId: "bot_C" });

    let rev = await connectCalendarReadOnly(h, sessionA, 1, "init");

    // G04: Block bot_B on calendar
    const pBlock = await h.access.rpc(sessionA, {
      schemaVersion: 1, action: "preview", target: GOOGLE_DEFAULT_TARGET, expectedRevision: rev,
      change: { kind: "exception", service: "calendar", botId: "bot_B", blocked: true },
    });
    const aBlock = await h.access.rpc(sessionA, {
      schemaVersion: 1, action: "apply", previewId: pBlock.previewId, expectedRevision: rev, operationId: opId("blkB"),
    });
    rev = aBlock.revision;

    // Two-way consistency: members view & bot view agree
    const members = await h.access.rpc(sessionA, {
      schemaVersion: 1, action: "list", view: "members", target: GOOGLE_DEFAULT_TARGET, service: "calendar",
    });
    const memberB = members.items.find(m => m.botId === "bot_B");
    assert.equal(memberB.blocked, true);
    assert.equal(memberB.blockedBy, "service");
    assert.deepEqual(memberB.effectiveActions, []);
    assert.equal(memberB.reason, "blocked");

    const botBView = await h.access.rpc(sessionA, { schemaVersion: 1, action: "list", view: "bot", botId: "bot_B" });
    const botBCal = botBView.items.find(r => r.target.app === "google" && r.service === "calendar");
    assert.equal(botBCal.blocked, true);
    assert.equal(botBCal.blockedBy, "service");
    assert.equal(botBCal.reason, "blocked");

    // Expand calendar to create_event/update_event -> B stays blocked even with updated botGrant epoch!
    const pExpand = await h.access.rpc(sessionA, {
      schemaVersion: 1, action: "preview", target: GOOGLE_DEFAULT_TARGET, expectedRevision: rev,
      change: {
        kind: "service",
        policy: { service: "calendar", actions: ["search", "read", "create_event", "update_event"], resource: { kind: "primary" }, groupRead: false, scheduleRead: false },
      },
    });
    assert.equal(pExpand.affected.following, 2);
    assert.equal(pExpand.affected.excluded, 1);
    assert.equal(pExpand.requiresAuth, true);
    assert.deepEqual(pExpand.upstreamAdded, ["calendar.events.owned"]);
    await h.access.rpc(sessionA, { schemaVersion: 1, action: "apply", previewId: pExpand.previewId, expectedRevision: rev, operationId: opId("exp1") });
    const startExp = h.google.request(sessionA, { action: "start", changeOperationId: opId("exp1") });
    h.setNextTokenScope(GOOGLE_SCOPE_CALENDAR_WRITE);
    assert.equal(await h.google.callback(new URLSearchParams({
      state: new URL(startExp.authorizationUrl).searchParams.get("state"),
      code: "code-write",
    })), true);
    rev = (await h.access.rpc(sessionA, { schemaVersion: 1, action: "status", operationId: opId("exp1") })).revision;

    const sessionBNewEpoch = makeSession({ botId: "bot_B", authEpoch: { account: 1, node: 1, registration: 1, botGrant: 99 } });
    assert.deepEqual(h.google.availableServices(sessionBNewEpoch), []);
    assert.deepEqual(h.google.availableActionsForActor(sessionA, "calendar", () => {}), ["search", "read", "create_event", "update_event"]);
    assert.deepEqual(h.google.availableActionsForActor(sessionC, "calendar", () => {}), ["search", "read", "create_event", "update_event"]);

    // G05: App-wide block "*" on B overrides single-service restore!
    const pAppBlock = await h.access.rpc(sessionA, {
      schemaVersion: 1, action: "preview", target: GOOGLE_DEFAULT_TARGET, expectedRevision: rev,
      change: { kind: "exception", service: "*", botId: "bot_B", blocked: true },
    });
    rev = (await h.access.rpc(sessionA, {
      schemaVersion: 1, action: "apply", previewId: pAppBlock.previewId, expectedRevision: rev, operationId: opId("appBlkB"),
    })).revision;
    // Restore calendar service exception on B -> still blocked by app!
    const pUnblockCal = await h.access.rpc(sessionA, {
      schemaVersion: 1, action: "preview", target: GOOGLE_DEFAULT_TARGET, expectedRevision: rev,
      change: { kind: "exception", service: "calendar", botId: "bot_B", blocked: false },
    });
    rev = (await h.access.rpc(sessionA, {
      schemaVersion: 1, action: "apply", previewId: pUnblockCal.previewId, expectedRevision: rev, operationId: opId("unblkCalB"),
    })).revision;
    const mAfter = (await h.access.rpc(sessionA, {
      schemaVersion: 1, action: "list", view: "members", target: GOOGLE_DEFAULT_TARGET, service: "calendar",
    })).items.find(m => m.botId === "bot_B");
    assert.equal(mAfter.blocked, true);
    assert.equal(mAfter.blockedBy, "app");

    // G06: Stale concurrent preview rejected after another device changes revision
    const pPhone1 = await h.access.rpc(sessionA, {
      schemaVersion: 1, action: "preview", target: GOOGLE_DEFAULT_TARGET, expectedRevision: rev,
      change: { kind: "exception", service: "*", botId: "bot_B", blocked: false },
    });
    const pPhone2 = await h.access.rpc(sessionA, {
      schemaVersion: 1, action: "preview", target: GOOGLE_DEFAULT_TARGET, expectedRevision: rev,
      change: { kind: "service", policy: { service: "calendar", actions: ["search", "read"], resource: { kind: "primary" }, groupRead: false, scheduleRead: false } },
    });
    const applied2 = await h.access.rpc(sessionA, {
      schemaVersion: 1, action: "apply", previewId: pPhone2.previewId, expectedRevision: rev, operationId: opId("phone2"),
    });
    assert.equal(applied2.state, "applied");
    rev = applied2.revision;
    await assert.rejects(
      () => h.access.rpc(sessionA, { schemaVersion: 1, action: "apply", previewId: pPhone1.previewId, expectedRevision: rev - 1, operationId: opId("phone1") }),
      { code: "connector/conflict" },
    );

    // G07: Token refresh returning broader scopes does NOT widen local policy; returning narrower scopes immediately shrinks!
    h.setNow(100_000 + 3600_000); // force refresh
    h.setNextRefreshResponse(() => Response.json({
      access_token: "broad-tok",
      expires_in: 3600,
      scope: `${GOOGLE_SCOPE_CALENDAR_WRITE} ${GOOGLE_SCOPE_GMAIL_READONLY} ${GOOGLE_SCOPE_DRIVE_READONLY}`,
    }));
    await h.google.execute(sessionA, { action: "search", service: "calendar", query: "" }, new AbortController().signal);
    // Gmail & Drive still disabled; calendar still read-only!
    assert.deepEqual(h.google.availableServices(sessionA), ["calendar"]);
    assert.deepEqual(h.google.availableActionsForActor(sessionA, "calendar", () => {}), ["search", "read"]);

    // Upstream shrinks calendar scope completely during refresh -> immediately denied!
    h.setNow(100_000 + 2 * 3600_000);
    h.setNextRefreshResponse(() => Response.json({
      access_token: "shrunk-tok",
      expires_in: 3600,
      scope: GOOGLE_SCOPE_GMAIL_READONLY,
    }));
    await assert.rejects(
      () => h.google.execute(sessionA, { action: "search", service: "calendar", query: "" }, new AbortController().signal),
      { code: "capability/unavailable" },
    );
    assert.deepEqual(h.google.availableServices(sessionA), []);
  } finally {
    h.ledger.close();
  }
});
