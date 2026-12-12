import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { BOT_CAP_DSH_DISPATCH, BOT_CAP_MANAGED_SKILLS, BOT_NODE_PROOF_HEADER } from "@dsh-mobile/protocol";
import { generateBotEd25519KeyPair } from "../lib/admission.js";
import { BotPlatformSync } from "../lib/platform-sync.js";
import { createEnvironmentTools } from "../lib/capabilities/environments.js";

const nodeId = `bn_${"1".repeat(32)}`, hostId = `h_${"2".repeat(32)}`;
const identity = { nodeId, accountId: `acc_${Buffer.alloc(16, 1).toString("base64url")}`, botId: "dev" };
const path = "/api/v1/bot-nodes/resources/environments/list";
const header = "x-cetus-environments", cap = "environments/v1";
const filter = { hostId, projectId: "demo-v4", limit: 2 };
const result = { items: [{ projectId: "demo-v4", versionFamily: "4.5.x", missing: [],
  readiness: { inspect: "ready", test: "ready", deliver: "ready", overall: "ready" } }] };

function fixture(gatewayLoopbackUrl) {
  const config = { nodeId, platformId: "test-platform", platformOrigin: "https://example.test" };
  const session = { ...identity, authEpoch: { botGrant: 5 },
    scope: { ...identity, botGrantEpoch: 5, accountPolicyRevision: 6, permissions: { dshDispatch: true } },
    context: { ...identity, dshDispatch: true, managedSkillSpaceId: "personal", negotiatedCaps: [BOT_CAP_DSH_DISPATCH, BOT_CAP_MANAGED_SKILLS] } };
  const settings = { enabled: true, revision: 1 };
  const account = { accountId: identity.accountId, status: "enabled", permissions: { dshDispatch: true }, policyRevision: 6,
    dshHosts: [{ hostId, grantEpoch: 12 }] };
  const access = { allowed: true, policy: { nodeId, policyRevision: 9 } };
  const space = { ...identity, spaceId: "personal" };
  const sync = new BotPlatformSync({ config, gatewayLoopbackUrl, nodeKeyPair: generateBotEd25519KeyPair(),
    ledger: { getDshDispatchSettings: () => settings }, admission: { checkRuntimeAccess: () => access,
      managedSkillSpace: () => space, getAccountPolicy: () => account } });
  const query = (args = filter) => sync.listEnvironments(session, args, new AbortController().signal);
  return { query, sync, session, account, settings, access, space };
}

test("interactive environment tool exposes only a read filter and never accepts scope or execution", async () => {
  const { session } = fixture();
  const signal = new AbortController().signal;
  const calls = [];
  const tools = () => createEnvironmentTools(session, signal, async (...args) => { calls.push(args); return result; });
  const map = tools();
  assert.deepEqual(Object.keys(map), ["bot_dsh_environments"]);
  const tool = map.bot_dsh_environments;
  for (const bad of [{ accountId: "another" }, { action: "execute" }, { spaceId: "other" }, { command: "test" }]) {
    assert.equal(tool.inputSchema.safeParse({ ...filter, ...bad }).success, false);
  }
  assert.deepEqual(await tool.execute(filter), result);
  assert.deepEqual(calls, [[session, filter, signal]]);
  session.context.managedSkillSpaceId = undefined;
  assert.deepEqual(tools(), {});
});

test("environment list derives all authority from a live personal session and rejects injected fields", async () => {
  const f = fixture();
  const calls = [];
  f.sync.authenticatedNodeRequest = async opts => { calls.push(opts); return { status: 200, body: result }; };
  assert.deepEqual(await f.query(), result);
  assert.equal(calls[0].path, path);
  assert.equal(calls[0].purpose, "bot-node-control");
  assert.deepEqual(calls[0].body, { ...filter, accountId: identity.accountId, botId: "dev", spaceId: "personal", grantEpoch: 12 });
  for (const bad of [{ accountId: "other" }, { spaceId: "other" }, { botId: "other" }, { grantEpoch: 1 }, { cwd: "/private" },
    { projectId: "../escape" }, { hostId: `h_${"3".repeat(32)}` }, { limit: 51 }]) {
    await assert.rejects(f.query({ ...filter, ...bad }));
  }
  assert.equal(calls.length, 1);
});

test("environment list refuses stale permissions before sending and after receiving", async () => {
  for (const change of [f => f.settings.enabled = false, f => f.account.permissions.dshDispatch = false,
    f => f.session.scope.permissions.dshDispatch = false, f => f.space.spaceId = "other", f => f.session.groupScope = {},
    f => f.session.context.negotiatedCaps = [], f => f.access.allowed = false, f => f.account.dshHosts = [],
    f => f.session.authEpoch.botGrant++, f => f.account.policyRevision++, f => f.session.scope.botId = "other",
    f => f.session.context.accountId = "other", f => f.access.policy.nodeId = "other"]) {
    const f = fixture();
    let calls = 0;
    f.sync.authenticatedNodeRequest = async () => { calls++; change(f); return { status: 200, body: result }; };
    await assert.rejects(f.query());
    await assert.rejects(f.query());
    assert.equal(calls, 1);
  }
  for (const change of [f => f.settings.revision++, f => f.account.dshHosts[0].grantEpoch++, f => f.access.policy.policyRevision++]) {
    const f = fixture();
    f.sync.authenticatedNodeRequest = async () => { change(f); return { status: 200, body: result }; };
    await assert.rejects(f.query());
  }
});

test("environment paging passes only validated cursors, caps response length and respects cancellation", async () => {
  const f = fixture();
  const cursor = "a".repeat(64), nextCursor = "b".repeat(64);
  let calls = 0;
  f.sync.authenticatedNodeRequest = async ({ body }) => {
    calls++;
    assert.equal(body.cursor, cursor);
    return { status: 200, body: { items: [...result.items, ...result.items], nextCursor } };
  };
  assert.equal((await f.query({ ...filter, cursor })).nextCursor, nextCursor);
  await assert.rejects(f.query({ ...filter, cursor, limit: 1 }));
  await assert.rejects(f.query({ ...filter, cursor: "../private" }));
  await assert.rejects(f.sync.listEnvironments(f.session, filter, AbortSignal.abort()));
  assert.equal(calls, 2);
});

test("environment list rejects unexpected fields, wrong projects and unsafe errors", async () => {
  const f = fixture();
  for (const extra of [{ root: "/private" }, { projectId: "other" }, { missing: ["/private"] }]) {
    f.sync.authenticatedNodeRequest = async () => ({ status: 200, body: { items: [{ ...result.items[0], ...extra }] } });
    await assert.rejects(f.query(), error => !String(error).includes("/private"));
  }
  f.sync.authenticatedNodeRequest = async () => { throw new Error("/private"); };
  await assert.rejects(f.query(), error => !String(error).includes("/private"));
});

test("environment challenge and signed POST both require the environment echo and stop on revocation", async t => {
  let mode, f;
  const calls = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    calls.push({ path: req.url, method: req.method, headers: req.headers });
    const challenge = req.url === "/api/v1/bot-nodes/challenges";
    if (mode !== (challenge ? "no-challenge-echo" : "no-list-echo")) res.setHeader(header, cap);
    if (mode === "revoke" && challenge) f.settings.enabled = false;
    const now = Date.now();
    res.end(JSON.stringify(challenge ? { schemaVersion: 1, challengeId: `ch_${randomBytes(16).toString("base64url")}`,
      nonce: randomBytes(32).toString("base64url"), purpose: "bot-node-control", issuer: nodeId,
      audience: { kind: "platform", platformId: "test-platform" }, origin: "https://example.test", method: "POST",
      path: body.path, bodyDigest: body.bodyDigest, issuedAt: now, expiresAt: now + 10000 } : result));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  f = fixture(`http://127.0.0.1:${server.address().port}`);
  for (mode of ["ok", "no-challenge-echo", "no-list-echo", "revoke"]) {
    calls.length = 0;
    if (mode === "ok") assert.deepEqual(await f.query(), result);
    else await assert.rejects(f.query());
    assert.deepEqual(calls.map(c => c.path), ["/api/v1/bot-nodes/challenges", ...(["ok", "no-list-echo"].includes(mode) ? [path] : [])]);
    for (const call of calls) {
      assert.equal(call.method, "POST");
      assert.equal(call.headers[header], cap);
      assert.equal(call.headers["x-cetus-resources"], undefined);
    }
    if (calls.length === 2) assert.ok(calls[1].headers[BOT_NODE_PROOF_HEADER]);
  }
});
