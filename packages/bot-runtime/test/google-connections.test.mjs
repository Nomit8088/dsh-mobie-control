import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { BOT_CAP_CONNECTOR_ACCESS, BotError } from "@dsh-mobile/protocol";
import { ConnectorAccessService } from "../lib/connector-access.js";
import { BotGoogleConnections, GOOGLE_DEFAULT_TARGET } from "../lib/google-connections.js";
import { BotLedger } from "../lib/ledger.js";

const makeOpId = () => `op_${randomBytes(16).toString("base64url")}`;
const account = {
  nodeId: "node", botId: "first", accountId: "alice", loginSessionId: "login",
  registrationId: "registration", deviceId: "device", deviceKeyFingerprint: "fingerprint",
  leaseId: "lease_1", bindingId: "bb_1",
  authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
  leaseExpiresAt: 20_000_000, loginAbsoluteExpiresAt: 20_000_000,
  scope: { nodeId: "node", botId: "first", accountId: "alice", threadId: "thr_1", botGrantEpoch: 1, permissions: { search: true, browser: false, schedules: true, connectors: true } },
  context: { negotiatedCaps: [BOT_CAP_CONNECTOR_ACCESS], connectorAccess: true },
};
const otherBot = { ...account, botId: "second", scope: { ...account.scope, botId: "second" } };
const otherAccount = { ...account, accountId: "bob", scope: { ...account.scope, accountId: "bob" } };

function fixture(t) {
  const ledger = new BotLedger(":memory:");
  ledger.connectorAccess.setEncryptionKey(Buffer.alloc(32, 2));
  let now = 1000;
  let subject = "google-user";
  let revoked = false;
  let checkIdentity = () => {};
  let onRefresh = () => Response.json({ access_token: "fresh-access", expires_in: 3600 });
  let onQuery = () => Response.json({ files: [{ id: "resource", name: "Private document" }] });
  const requests = [];
  const access = new ConnectorAccessService({
    store: ledger.connectorAccess, platformId: "platform", platformOrigin: "https://cetus.example", now: () => now,
    assertSessionAccess: s => { if (revoked) throw new BotError("permission/denied"); return s.scope.permissions; },
    isBotEligible: (_acc, botId) => botId === "first" || botId === "second",
    listEligibleBots: () => [{ botId: "first", displayName: "First" }, { botId: "second", displayName: "Second" }],
  });
  const service = new BotGoogleConnections({ clientId: "fixture-client", clientSecret: "fixture-secret",
    publicOrigin: "https://bot.cetus.example", encryptionKey: Buffer.alloc(32, 1),
    fetch: async (input, init) => {
      const url = new URL(input);
      requests.push({ url, init });
      if (url.hostname === "openidconnect.googleapis.com") {
        checkIdentity();
        return Response.json({ sub: subject, email: "user@example.com", email_verified: true });
      }
      if (url.hostname === "oauth2.googleapis.com") {
        if (init.body.get("grant_type") === "refresh_token") return onRefresh();
        return Response.json({ access_token: "initial-access", refresh_token: "refresh-secret", expires_in: 120,
          scope: "openid email https://www.googleapis.com/auth/drive.readonly" });
      }
      return onQuery();
    },
  }, ledger.google, "platform", "https://cetus.example", () => {
    if (revoked) throw new BotError("permission/denied");
  }, () => now, access);
  t.after(() => { service.close(); ledger.close(); });
  const slotRev = async (session = account) => {
    const list = await access.rpc(session, { schemaVersion: 1, action: "list", view: "apps" });
    return list.items.find(i => i.target.app === "google" && i.service === "drive")?.revision ?? 1;
  };
  const start = async (session = account, { scheduleRead = false } = {}) => {
    const rev = await slotRev(session);
    const prev = await access.rpc(session, {
      schemaVersion: 1, action: "preview", target: GOOGLE_DEFAULT_TARGET, expectedRevision: rev,
      change: { kind: "service", policy: { service: "drive", actions: ["search", "read"], resource: { kind: "account" }, groupRead: false, scheduleRead } },
    });
    const opId = makeOpId();
    const applied = await access.rpc(session, {
      schemaVersion: 1, action: "apply", previewId: prev.previewId, expectedRevision: prev.revision, operationId: opId,
    });
    assert.equal(applied.state, "needs_auth");
    return service.request(session, { action: "start", changeOperationId: opId });
  };
  const setBlocked = async (session, botId, blocked) => {
    const rev = await slotRev(session);
    const prev = await access.rpc(session, {
      schemaVersion: 1, action: "preview", target: GOOGLE_DEFAULT_TARGET, expectedRevision: rev,
      change: { kind: "exception", service: "drive", botId, blocked },
    });
    return access.rpc(session, {
      schemaVersion: 1, action: "apply", previewId: prev.previewId, expectedRevision: prev.revision, operationId: makeOpId(),
    });
  };
  const disconnect = async (session = account, expectedRev) => {
    const rev = expectedRev ?? await slotRev(session);
    const prev = await access.rpc(session, {
      schemaVersion: 1, action: "preview", target: GOOGLE_DEFAULT_TARGET, expectedRevision: rev,
      change: { kind: "disconnect" },
    });
    return access.rpc(session, {
      schemaVersion: 1, action: "apply", previewId: prev.previewId, expectedRevision: prev.revision, operationId: makeOpId(),
    });
  };
  const callback = attempt => new URLSearchParams({ code: "fixture-code", state: new URL(attempt.authorizationUrl).searchParams.get("state") });
  return { service, access, requests, start, setBlocked, disconnect, slotRev, callback,
    elapsed: milliseconds => { now += milliseconds; },
    changeSubject: value => { subject = value; },
    afterIdentity: handler => { checkIdentity = handler; },
    revoke: () => { revoked = true; },
    onRefresh: handler => { onRefresh = handler; },
    onQuery: handler => { onQuery = handler; },
  };
}

const search = { action: "search", service: "drive", query: "document" };
const view = (fx, session = account) => fx.service.request(session, { action: "view" }).connection;

test("account-level Google login auto-enables across Bots, supports per-Bot opt-out, and isolates accounts and epochs", async t => {
  const fx = fixture(t);
  const attempt = await fx.start();
  for (const foreignOwner of [otherBot, otherAccount, { ...account, loginSessionId: "other-login" }]) {
    assert.equal(fx.service.request(foreignOwner, { action: "cancel", attemptId: attempt.attemptId }).state, "expired");
  }
  assert.equal(await fx.service.callback(fx.callback(attempt)), true);
  assert.equal(fx.service.request({ ...account, leaseId: "refreshed-lease" }, { action: "status", attemptId: attempt.attemptId }).state, "connected");
  assert.equal(view(fx, otherAccount), null);
  assert.deepEqual(view(fx, account).grantedServices, ["drive"]);
  assert.deepEqual(view(fx, otherBot).grantedServices, ["drive"]);
  const newAccount = { ...account, authEpoch: { ...account.authEpoch, account: 2 } };
  assert.equal(view(fx, newAccount).state, "reauthorize");
  for (const scope of [otherAccount, newAccount]) {
    await assert.rejects(fx.service.execute(scope, search, new AbortController().signal), { code: "capability/unavailable" });
  }
  assert.equal(fx.requests.length, 2);
  // Per-Bot exception disables only `account`, leaving `otherBot` active
  await fx.setBlocked(account, "first", true);
  assert.deepEqual(view(fx, account).grantedServices, []);
  assert.deepEqual(view(fx, otherBot).grantedServices, ["drive"]);
  await assert.rejects(fx.service.execute(account, search, new AbortController().signal), { code: "capability/unavailable" });
  const res = await fx.service.execute(otherBot, search, new AbortController().signal);
  assert.equal(res[0].title, "Private document");
});

test("the callback fails closed after identity revocation and rejects replay", async t => {
  const fx = fixture(t);
  const attempt = await fx.start();
  fx.afterIdentity(fx.revoke);
  assert.equal(await fx.service.callback(fx.callback(attempt)), false);
  assert.equal(await fx.service.callback(fx.callback(attempt)), false);
  assert.equal(fx.requests.length, 2);
  assert.throws(() => view(fx), { code: "permission/denied" });
});

test("cancel, expiry and denied consent do not exchange an authorization code", async t => {
  const fx = fixture(t);
  const cancelled = await fx.start();
  assert.equal(fx.service.request(account, { action: "cancel", attemptId: cancelled.attemptId }).state, "cancelled");
  assert.equal(await fx.service.callback(fx.callback(cancelled)), false);
  const denied = await fx.start();
  const denial = fx.callback(denied);
  denial.delete("code");
  denial.set("error", "access_denied");
  assert.equal(await fx.service.callback(denial), false);
  assert.equal(fx.service.request(account, { action: "status", attemptId: denied.attemptId }).state, "cancelled");
  const expired = await fx.start();
  fx.elapsed(expired.expiresAt);
  assert.equal(await fx.service.callback(fx.callback(expired)), false);
  assert.equal(fx.service.request(account, { action: "status", attemptId: expired.attemptId }).state, "expired");
  assert.equal(fx.requests.length, 0);
  assert.equal(view(fx), null);
});

test("disconnect fences the old attempt and preserves per-Bot exception across reconnect", async t => {
  const fx = fixture(t);
  assert.equal(await fx.service.callback(fx.callback(await fx.start())), true);
  await fx.setBlocked(account, "first", true);
  const revBefore = await fx.slotRev(account);
  await fx.disconnect(account, revBefore);
  assert.equal(view(fx), null);
  assert.equal(await fx.service.callback(fx.callback(await fx.start())), true);
  // Stale revision rejected!
  await assert.rejects(fx.disconnect(account, revBefore), { code: "connector/conflict" });
  // Exception on Bot `first` MUST survive disconnect + reconnect!
  assert.deepEqual(view(fx, account).grantedServices, []);
  assert.deepEqual(view(fx, otherBot).grantedServices, ["drive"]);
});

test("parallel searches share one refresh and a refused refresh preserves revocation controls", async t => {
  const fx = fixture(t);
  assert.equal(await fx.service.callback(fx.callback(await fx.start())), true);
  fx.elapsed(100_000);
  const queries = [account, otherBot].map(session => fx.service.execute(session, search, new AbortController().signal));
  const results = await Promise.all(queries);
  assert.equal(results[0][0].title, "Private document");
  const refreshes = () => fx.requests.filter(request => request.init.body?.get("grant_type") === "refresh_token");
  assert.equal(refreshes().length, 1);
  assert.equal(fx.requests.filter(request => request.init.headers?.authorization === "Bearer fresh-access").length, 2);
  fx.elapsed(3_600_000);
  fx.onRefresh(() => Response.json({ error: "invalid_grant" }, { status: 400 }));
  await assert.rejects(fx.service.execute(otherBot, search, new AbortController().signal), { code: "capability/unavailable" });
  assert.equal(view(fx).state, "reauthorize");
  await fx.setBlocked(account, "first", true);
  assert.deepEqual(view(fx, account).grantedServices, []);
  assert.equal(refreshes().length, 2);
});

test("Google account actors read with live policy and current connector grants, while scheduled writes never dispatch", async t => {
  const fx = fixture(t);
  const { service } = fx;
  assert.equal(await service.callback(fx.callback(await fx.start(account, { scheduleRead: true }))), true);
  const actor = { nodeId: "node", botId: "first", accountId: "alice", authEpoch: { account: 1, node: 1, botGrant: 1 } };
  let allowed = true;
  const assertAccess = () => {
    if (!allowed) throw new BotError("permission/denied");
  };
  const options = { readOnlyOnly: true, scene: "schedule" };
  assert.deepEqual(service.availableServicesForActor(actor, assertAccess, "schedule"), ["drive"]);
  assert.deepEqual(service.availableServicesForActor({ ...actor, accountId: "bob" }, assertAccess, "schedule"), []);
  assert.deepEqual(service.availableServicesForActor({ ...actor, authEpoch: { ...actor.authEpoch, node: 2 } }, assertAccess, "schedule"), []);
  for (const action of ["send", "create_draft", "create_event", "update_event", "delete_event", "create_file", "update_file"]) {
    await assert.rejects(service.executeForActor(actor, { action, service: "drive" }, assertAccess, options), { code: "permission/denied" });
  }
  assert.equal(fx.requests.length, 2);
  assert.equal((await service.executeForActor(actor, search, assertAccess, options))[0].title, "Private document");

  fx.onQuery(() => {
    allowed = false;
    return Response.json({ files: [{ id: "resource", name: "Revoked document" }] });
  });
  await assert.rejects(service.executeForActor(actor, search, assertAccess, options), { code: "permission/denied" });
  assert.throws(() => service.availableServicesForActor(actor, assertAccess, "schedule"), { code: "permission/denied" });

  allowed = true;
  fx.onQuery(async () => {
    await fx.setBlocked(account, "first", true);
    return Response.json({ files: [{ id: "resource", name: "Disallowed document" }] });
  });
  await assert.rejects(service.executeForActor(actor, search, assertAccess, options), { code: "capability/unavailable" });
  assert.deepEqual(service.availableServicesForActor(actor, assertAccess, "schedule"), []);
  assert.deepEqual(service.availableServicesForActor({ ...actor, botId: "second" }, assertAccess, "schedule"), ["drive"]);
});
