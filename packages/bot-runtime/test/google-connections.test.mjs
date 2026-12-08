import assert from "node:assert/strict";
import { test } from "node:test";
import { BotError } from "@dsh-mobile/protocol";
import { BotGoogleConnections } from "../lib/google-connections.js";
import { BotLedger } from "../lib/ledger.js";

const account = {
  nodeId: "node", botId: "first", accountId: "alice", loginSessionId: "login",
  registrationId: "registration", deviceId: "device", deviceKeyFingerprint: "fingerprint",
  authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
  leaseExpiresAt: 2_000_000, loginAbsoluteExpiresAt: 2_000_000,
};
const otherBot = { ...account, botId: "second" };
const otherAccount = { ...account, accountId: "bob" };

function fixture(t) {
  const ledger = new BotLedger(":memory:");
  let now = 1000;
  let subject = "google-user";
  let revoked = false;
  let checkIdentity = () => {};
  let onRefresh = () => Response.json({ access_token: "fresh-access", expires_in: 3600 });
  let onQuery = () => Response.json({ files: [{ id: "resource", name: "Private document" }] });
  const requests = [];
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
  }, () => now);
  t.after(() => { service.close(); ledger.close(); });
  const start = (session = account) => service.request(session, { action: "start", services: ["drive"] });
  const callback = attempt => new URLSearchParams({ code: "fixture-code", state: new URL(attempt.authorizationUrl).searchParams.get("state") });
  return { service, requests, start, callback,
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
const grant = (fx, session, services) => fx.service.request(session, { action: "grant", revision: view(fx, session).revision, services }).connection;

test("account-level Google login auto-enables across Bots, supports per-Bot opt-out, and isolates accounts and epochs", async t => {
  const fx = fixture(t);
  const attempt = fx.start();
  for (const foreignOwner of [otherBot, otherAccount, { ...account, loginSessionId: "other-login" }]) {
    assert.equal(fx.service.request(foreignOwner, { action: "cancel", attemptId: attempt.attemptId }).state, "expired");
  }
  assert.equal(await fx.service.callback(fx.callback(attempt)), true);
  assert.equal(fx.service.request({ ...account, leaseId: "refreshed-lease" }, { action: "status", attemptId: attempt.attemptId }).state, "connected");
  assert.equal(view(fx, otherAccount), null);
  // Immediately enabled for ALL Bots of this account on connect
  assert.deepEqual(view(fx, account).grantedServices, ["drive"]);
  assert.deepEqual(view(fx, otherBot).grantedServices, ["drive"]);
  // Account epoch bump requires reauthorization
  const newAccount = { ...account, authEpoch: { ...account.authEpoch, account: 2 } };
  assert.equal(view(fx, newAccount).state, "reauthorize");
  for (const scope of [otherAccount, newAccount]) {
    await assert.rejects(fx.service.execute(scope, search, new AbortController().signal), { code: "capability/unavailable" });
  }
  assert.equal(fx.requests.length, 2);
  // Per-Bot opt-out disables only `account`, leaving `otherBot` active
  assert.deepEqual(grant(fx, account, []).grantedServices, []);
  assert.deepEqual(view(fx, otherBot).grantedServices, ["drive"]);
  await assert.rejects(fx.service.execute(account, search, new AbortController().signal), { code: "capability/unavailable" });
  const res = await fx.service.execute(otherBot, search, new AbortController().signal);
  assert.equal(res[0].title, "Private document");
});

test("the callback fails closed after identity revocation and rejects replay", async t => {
  const fx = fixture(t);
  const attempt = fx.start();
  fx.afterIdentity(fx.revoke);
  assert.equal(await fx.service.callback(fx.callback(attempt)), false);
  assert.equal(await fx.service.callback(fx.callback(attempt)), false);
  assert.equal(fx.requests.length, 2);
  assert.throws(() => view(fx), { code: "permission/denied" });
});

test("cancel, expiry and denied consent do not exchange an authorization code", async t => {
  const fx = fixture(t);
  const cancelled = fx.start();
  assert.equal(fx.service.request(account, { action: "cancel", attemptId: cancelled.attemptId }).state, "cancelled");
  assert.equal(await fx.service.callback(fx.callback(cancelled)), false);
  const denied = fx.start();
  const denial = fx.callback(denied);
  denial.delete("code");
  denial.set("error", "access_denied");
  assert.equal(await fx.service.callback(denial), false);
  assert.equal(fx.service.request(account, { action: "status", attemptId: denied.attemptId }).state, "cancelled");
  const expired = fx.start();
  fx.elapsed(expired.expiresAt);
  assert.equal(await fx.service.callback(fx.callback(expired)), false);
  assert.equal(fx.service.request(account, { action: "status", attemptId: expired.attemptId }).state, "expired");
  assert.equal(fx.requests.length, 0);
  assert.equal(view(fx), null);
});

test("disconnect fences the old attempt and forbids stale account replacement mutations", async t => {
  const fx = fixture(t);
  assert.equal(await fx.service.callback(fx.callback(fx.start())), true);
  const original = grant(fx, account, []);
  fx.changeSubject("other-google-user");
  assert.equal(await fx.service.callback(fx.callback(fx.start())), false);
  assert.equal(view(fx).revision, original.revision);
  const pending = fx.start();
  fx.service.request(account, { action: "disconnect", revision: original.revision });
  assert.equal(await fx.service.callback(fx.callback(pending)), false);
  assert.equal(await fx.service.callback(fx.callback(fx.start())), true);
  assert.throws(() => fx.service.request(account, { action: "disconnect", revision: original.revision }), { code: "google/connection-conflict" });
  assert.deepEqual(view(fx).grantedServices, ["drive"]);
});

test("parallel searches share one refresh and a refused refresh preserves revocation controls", async t => {
  const fx = fixture(t);
  assert.equal(await fx.service.callback(fx.callback(fx.start())), true);
  grant(fx, account, ["drive"]);
  grant(fx, otherBot, ["drive"]);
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
  assert.deepEqual(grant(fx, account, []).grantedServices, []);
  assert.equal(refreshes().length, 2);
});

test("Google account actors read with live policy and current connector grants, while scheduled writes never dispatch", async t => {
  const fx = fixture(t);
  const { service } = fx;
  assert.equal(await service.callback(fx.callback(fx.start())), true);
  const actor = { nodeId: "node", botId: "first", accountId: "alice", authEpoch: { account: 1, node: 1, botGrant: 1 } };
  let allowed = true;
  const assertAccess = () => {
    if (!allowed) throw new BotError("permission/denied");
  };
  const options = { readOnlyOnly: true };
  assert.deepEqual(service.availableServicesForActor(actor, assertAccess), ["drive"]);
  assert.deepEqual(service.availableServicesForActor({ ...actor, accountId: "bob" }, assertAccess), []);
  assert.deepEqual(service.availableServicesForActor({ ...actor, authEpoch: { ...actor.authEpoch, node: 2 } }, assertAccess), []);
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
  assert.throws(() => service.availableServicesForActor(actor, assertAccess), { code: "permission/denied" });

  allowed = true;
  fx.onQuery(() => {
    grant(fx, account, []);
    return Response.json({ files: [{ id: "resource", name: "Disallowed document" }] });
  });
  await assert.rejects(service.executeForActor(actor, search, assertAccess, options), { code: "capability/unavailable" });
  assert.deepEqual(service.availableServicesForActor(actor, assertAccess), []);
  assert.deepEqual(service.availableServicesForActor({ ...actor, botId: "second" }, assertAccess), ["drive"]);
});
