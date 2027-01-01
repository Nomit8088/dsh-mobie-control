import assert from "node:assert/strict";
import { randomBytes, sign, verify } from "node:crypto";
import { once } from "node:events";
import { realpathSync } from 'node:fs';
import test from "node:test";
import { WebSocket } from "ws";
import {
  BOT_DSH_PATH, BOT_DSH_LEASE_MAX_MS, BOT_DSH_CONFIG, BOT_DSH_CONFIG_HEADER, BOT_DSH_CONFIG_ROUTE_HEADER, CLOSE_CODES, botDshProofSigningBytes, parseBotDshChallenge,
  BOT_DSH_KNOWLEDGE_METHOD, platformCanonicalJson, platformSigningBytes, botTaskSigningBytes, botTaskProofSigningBytes,
} from "@dsh-mobile/protocol";
import { botDshEndpointFor } from "../src/bot-dsh-transport.ts";
import { Bridge } from "../src/bridge.ts";
import { ControlSettingsService } from "../src/control-settings.ts";
import { PendingManager } from "../src/pending.ts";
import { sha256Hex } from "../src/platform-http.ts";
import { SessionService } from "../src/sessions.ts";
import { WorkspaceService } from "../src/workspaces.ts";
import { fixture, listener, send, rpc, id, origin, issuer, nonce } from "./bot-dsh-fixture.mjs";

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function hello(f, offer, challenge, { key = f.node.privateKey, transcript = offer, role = "bot-node-proof" } = {}) {
  const bytes = botDshProofSigningBytes(role, sha256Hex(platformCanonicalJson(transcript)), challenge.nonce);
  return { t: "platform/bot-hello", schemaVersion: 1, botNodeProof: sign(null, bytes, key).toString("base64url") };
}

function checkChallenge(f, offer, response) {
  const challenge = parseBotDshChallenge(response);
  assert.ok(challenge, JSON.stringify(response));
  assert.equal(verify(null, botDshProofSigningBytes("host-proof", sha256Hex(platformCanonicalJson(offer)), challenge.nonce),
    f.host.publicKey, Buffer.from(challenge.hostProof, "base64url")), true);
  return challenge;
}

test("Bot leases require live persisted exclusive membership, exact grant epochs, host trust and both Ed25519 proofs", async t => {
  const f = await fixture(t);
  f.plane.authority.reload();
  const signed = f.lease();
  const offer = f.offer(signed);
  const handshakes = () => f.plane.createBotDshHandshake();
  const first = handshakes();
  const challenge = checkChallenge(f, offer, first.offer(offer));
  const proof = hello(f, offer, challenge);
  assert.deepEqual(first.hello(proof), { lease: signed });
  assert.equal(first.hello(proof).code, "protocol/bad-frame");
  const second = handshakes();
  const fresh = checkChallenge(f, offer, second.offer(offer));
  assert.notEqual(fresh.nonce, challenge.nonce);
  assert.equal(second.hello(proof).code, "auth/invalid");
  for (const options of [{ key: f.host.privateKey }, { role: "host-proof" }, { transcript: f.offer(signed) }]) {
    const session = handshakes();
    const current = checkChallenge(f, offer, session.offer(offer));
    assert.equal(session.hello(hello(f, offer, current, options)).code, "auth/invalid");
  }

  for (const [overrides, envelope, signing, code] of [
    [{}, {}, f.node.privateKey, "auth/invalid"],
    [{}, { issuer: "other" }, undefined, "auth/issuer"],
    [{ hostId: `h_${"a".repeat(32)}` }, { audience: { kind: "host", hostId: `h_${"a".repeat(32)}` } }, undefined, "auth/audience"],
    [{ hostPublicKey: f.node.b64 }, {}, undefined, "auth/invalid"],
    [{ accountId: f.anotherAccount }, {}, undefined, "permission/denied"],
    [{ nodeId: `bn_${"a".repeat(32)}` }, {}, undefined, "permission/denied"],
    [{ authEpoch: { ...f.authEpoch, membership: 2 } }, {}, undefined, "permission/denied"],
    [{ botHostGrantEpoch: 9 }, {}, undefined, "permission/denied"],
  ]) {
    const response = handshakes().offer(f.offer(f.lease(overrides, envelope, signing)));
    assert.equal(response.code, code);
  }
  const inFlight = handshakes();
  const current = checkChallenge(f, offer, inFlight.offer(offer));
  f.install(policy => ({ ...policy, botHostGrants: [] }));
  assert.equal(inFlight.hello(hello(f, offer, current)).code, "permission/denied");
  for (const [change, code] of [
    [policy => ({ ...policy, botHostGrants: undefined }), "permission/denied"],
    [policy => ({ ...policy, mode: "shared", exclusiveOwnerAccountId: null, botHostGrants: [] }), "instance/mode-blocked"],
    [policy => ({ ...policy, hostStatus: "disabled" }), "permission/denied"],
    [policy => ({ ...policy, members: [{ ...policy.members[0], status: "disabled" }, policy.members[1]] }), "permission/denied"],
  ]) {
    f.install(change);
    assert.equal(handshakes().offer(offer).code, code);
  }
  f.install();
  f.setVerified(false);
  assert.equal(handshakes().offer(offer).code, "authority/unavailable");
  f.setVerified(true);
  f.setTrusted(false);
  assert.equal(handshakes().offer(offer).code, "auth/time-untrusted");
  f.setTrusted(true);
  f.setTime(signed.payload.expiresAt);
  assert.equal(handshakes().offer(offer).code, "auth/expired");
  f.setTime(f.now);
  assert.equal(handshakes().offer({ ...offer, lease: { ...signed, payload: { ...signed.payload, expiresAt: f.now + BOT_DSH_LEASE_MAX_MS + 1 } } }).code,
    "protocol/bad-frame");
  f.install();
  assert.equal(handshakes().offer(f.offer(f.lease({ policyRevision: 1 }))).t, "platform/bot-challenge");
});

test("Timeline read is negotiated independently from the legacy observe capability", async t => {
  const f = await fixture(t);
  const signed = f.lease();
  const base = f.offer(signed);
  const offer = { ...base, timeline: { capability: "bot/v1/dsh-timeline-read", scopeDigest: "c".repeat(64) } };
  assert.equal(f.plane.createBotDshHandshake().offer(offer, true).code, 'protocol/bad-frame', 'observe alone cannot grant Timeline');
  const handshake = f.plane.createBotDshHandshake();
  const challenge = checkChallenge(f, offer, handshake.offer(offer, true, false, false, true));
  const accepted = handshake.hello(hello(f, offer, challenge));
  assert.deepEqual(accepted, { lease: signed });

  // A legacy Gateway lease without policyRevision remains valid for standard Bot DSH handshakes,
  // while Timeline read negotiation fails closed without a signed policyRevision.
  const { policyRevision: _omitted, ...legacyPayload } = signed.payload;
  const legacyUnsigned = { ...signed, payload: legacyPayload };
  delete legacyUnsigned.signature;
  const legacySigned = {
    ...legacyUnsigned,
    signature: sign(null, platformSigningBytes(legacyUnsigned), f.gateway.privateKey).toString("base64url"),
  };
  const legacyOffer = f.offer(legacySigned);
  const legacyHandshake = f.plane.createBotDshHandshake();
  const legacyChallenge = checkChallenge(f, legacyOffer, legacyHandshake.offer(legacyOffer, true));
  assert.deepEqual(legacyHandshake.hello(hello(f, legacyOffer, legacyChallenge)), { lease: legacySigned });
  const legacyTimelineOffer = { ...legacyOffer, timeline: { capability: "bot/v1/dsh-timeline-read", scopeDigest: "c".repeat(64) } };
  assert.equal(f.plane.createBotDshHandshake().offer(legacyTimelineOffer, true).code, "protocol/bad-frame");
});

async function accept(f, socket, signed) {
  const offer = f.offer(signed);
  const challenge = checkChallenge(f, offer, await send(socket, offer));
  assert.deepEqual(await send(socket, hello(f, offer, challenge)), { t: "platform/bot-accepted", schemaVersion: 1 });
}


function bridgeFixture(f, t) {
  const calls = [];
  const createStarted = deferred();
  const createComplete = deferred();
  let delayCreate = false;
  const project = realpathSync.native(process.cwd());
  const rows = [1, 2].map(number => ({ sessionId: `s${number}`, title: `Project ${number}`, cwd: project, blank: false,
    projections: { values: { secret: "private projection" } } }));
  const records = [
    ["assistant/message", { message: { content: [{ type: "text", text: "answer" }, { type: "image", data: "private image" }] } }],
    ["tool/call", { arguments: "private tool arguments" }],
    ["approval/asked", { commandText: "private approval" }],
  ].map(([type, data], seq) => ({ type: "event", event: { type, data, seq, time: f.now } }));
  const workspace = { id: "w1", defaultEnvironmentId: 'env', title: "Project", sessionIds: ["s1", "s2"], createdAt: "today", updatedAt: "today" };
  const controller = {
    async list() { return { items: rows }; },
    async *searchStream() { yield { type: 'matches', items: rows }; yield { type: 'done', complete: true, available: true, hasMore: false }; },
    async events(request) { calls.push(["events", request]); return { cursor: records.length - 1, records, hasMore: false }; },
    async projections() { return { values: { sessionListMetadata: { blank: false } } }; },
    async resolveAgent() { return { agent: { session: {}, status: "idle", options: {} } }; },
    async create(request) {
      calls.push(["create", request]);
      if (delayCreate) {
        createStarted.resolve();
        await createComplete.promise;
      }
      return { sessionId: "created" };
    },
    async rename(request) { calls.push(["rename", request]); return { title: request.title, seq: 1 }; },
    async prompt(request) {
      calls.push(["prompt", request]);
      if (request.content[0].text === "lose reply") throw new Error("private host diagnostics");
      return { accepted: true };
    },
    cancel(request) { calls.push(["cancel", request]); return { accepted: true }; },
  };
  const ctx = { sessionController: controller, get: () => undefined };
  const bridge = new Bridge(ctx, {});
  bridge.sessions = new SessionService(controller, { workspaceOwnership: () => new Map([["s1", "w1"], ["s2", "w1"]]) });
  bridge.controls = new ControlSettingsService(ctx, controller);
  bridge.workspaces = new WorkspaceService({ list: () => [workspace], get: id => id === 'w1' ? workspace : undefined,
    resolveBySession: () => workspace, environments: { mainDirectory: () => project,
      get: () => ({ id: 'env', resources: [{ kind: 'dir', path: project }] }) }, archivedSessionIds: [] }, undefined);
  const environment = bridge.workspaces.localWorkspaceEnvironment('w1');
  assert.equal(environment.path, project);
  bridge.workspaces.captureSessionEnvironment = async () => environment;
  bridge.workspaces.environmentCurrent = () => true;
  bridge.pending = new PendingManager({ sessions: bridge.sessions });
  bridge.pending.live.set("private pending ID", { sessionId: "s1", kind: "approval", commandText: "private command" });
  t.after(() => { bridge.pending.dispose(); bridge.sessions.dispose(); });
  return { bridge, project, calls, createStarted, createComplete, delayCreate: () => { delayCreate = true; } };
}

test('paired mandatory connections keep Bot reads and refuse legacy writes, bare leases and missing grants', async t => {
  const { bridge, calls } = bridgeFixture({ now: 1 }, t);
  const scope = { connectionId: 'read', authorize() {}, configScope: 'paired', configLease: { payload: { route: 'ordinary' } } };
  const rpc = (method, args = {}, context = scope) => bridge.handleBotDshRequest(context, { id: 'r1', method, args });
  await assert.rejects(rpc('dispatch/catalog', {}, { authorize() {} }), { code: 'capability/unavailable' });
  for (const local of [true, false]) {
    bridge.config.dispatchConfigMandatory = local;
    scope.configMandatory = !local;
    for (const method of ['workspace/list', 'session/list', 'session/list/page', 'pending/snapshot']) {
      assert.equal((await rpc(method)).ok, true);
      await assert.rejects(rpc(method, {}, { ...scope, configLease: undefined }), { code: 'permission/denied' });
    }
    await assert.rejects(rpc('pending/list'), { code: 'protocol/unknown-method' });
    await assert.rejects(rpc('session/send', { sessionId: 's1', requestId: 'bot-original-id', content: [{type:'text', text:'test'}] }), { code: 'permission/denied' });
    await assert.rejects(rpc('session/create', { workspaceId: 'w1' }), { code: 'permission/denied' });
    await assert.rejects(rpc('personal/control', { action: 'discover', botId: 'bot' }), { code: 'permission/denied' });
  }
  bridge.config.dispatchConfigEnabled = false;
  await assert.rejects(rpc('workspace/list'), { code: 'permission/denied' });
  scope.configMandatory = false;
  await assert.rejects(rpc('dispatch/catalog'), { code: 'capability/unavailable' });
  assert.equal((await rpc('workspace/list', {}, { authorize() {} })).ok, true);
  assert.equal(calls.length, 0);
});

test('paired and legacy personal dispatch use the same live approval policy and scope', async t => {
  const { bridge } = bridgeFixture({ now: 1 }, t);
  const owner = { accountId: 'account', nodeId: 'node', hostId: 'host', grantEpoch: 5, botId: 'bot' };
  const identity = JSON.stringify(['account', 'node', 'host', 5]);
  bridge.config.personalBot = owner;
  let granted = true, approval = 'ask';
  bridge.personalAuthorized = (key, botId) => granted && key === identity && botId === owner.botId;
  const services = {
    permissionPresets: { current: () => 'workspace-write', resolve: sandbox => ({ sandbox, approval }) },
    approval: { request() { assert.fail('dispatch must not answer an approval'); } },
  };
  bridge.ctx.get = name => services[name];
  const scope = { ...owner, authorize() {}, configScope: 'paired', configLease: { payload: { route: 'personal', botId: owner.botId } } };
  const dispatch = (method, args = {}) => bridge.handleBotDshRequest(scope, { id: 'r', method, args });
  const checks = [];
  bridge.personalHost = { async control(key, _grant, request, deps) {
    assert.equal(key, identity);
    assert.equal(request.action, 'observe');
    checks.push(deps);
    return { observation: { state: 'idle', cursor: 'current' } };
  } };
  bridge.dispatchConfig = { async send(s, _args, deps) {
    checks.push(deps);
    return deps.readPersonalCursor(s, 's1');
  } };
  assert.equal((await dispatch('dispatch/send')).value, 'current');
  await dispatch('personal/control', { action: 'observe', sessionId: 's1', botId: owner.botId });
  assert.equal(checks.length, 3);
  for (const dep of checks) {
    dep.authorize();
    assert.equal(dep.approval({}), true);
  }
  approval = 'never';
  for (const dep of checks) assert.equal(dep.approval({}), false);
  approval = 'ask';
  delete services.approval;
  granted = false;
  for (const dep of checks) {
    assert.equal(dep.approval({}), false);
    assert.throws(() => dep.authorize(), { code: 'permission/denied' });
  }
  await assert.rejects(dispatch('dispatch/send'), { code: 'permission/denied' });
  assert.equal(checks.length, 3);
});

test('watch and knowledge routes check the paired owner before reaching their service', async t => {
  const { bridge } = bridgeFixture({ now: 1 }, t);
  bridge.config.personalBot = { botId: 'owner' };
  bridge.personalAuthorized = (_key, bot) => bot === 'owner';
  bridge.dispatchWatch = { unregister: () => 'unwatched' };
  bridge.knowledgeHost = { handle: () => 'verified' };
  const payload = { route: 'personal', botId: 'owner', allowedMethods: ['dispatch/inspect'] };
  for (const [method, expected] of [['dispatch/unwatch', 'unwatched'], [BOT_DSH_KNOWLEDGE_METHOD, 'verified']]) {
    const invoke = patch => bridge.handleBotDshRequest({ authorize() {}, configScope: 'paired',
      knowledgeScope: method === BOT_DSH_KNOWLEDGE_METHOD ? 'verified' : undefined,
      configLease: { payload: { ...payload, ...patch } } }, { id: 'r', method, args: {} });
    await assert.rejects(invoke({ route: 'ordinary' }), { code: 'permission/denied' });
    await assert.rejects(invoke({ botId: 'other' }), { code: 'permission/denied' });
    if (method === 'dispatch/unwatch') await assert.rejects(invoke({ allowedMethods: [] }), { code: 'permission/denied' });
    assert.equal((await invoke({})).value, expected);
  }
});

test("TLS Bot route has separate slots, a hard dispatcher whitelist, and fenced async host completion", { timeout: 10_000 }, async t => {
  const f = await fixture(t);
  const b = bridgeFixture(f, t);
  const { transport, open } = await listener(t, f, { onRequest: (scope, frame) => b.bridge.handleBotDshRequest(scope, frame) });
  await assert.rejects(open(BOT_DSH_PATH, nonce()), /SPKI mismatch/);
  await assert.rejects(open(`${BOT_DSH_PATH}?extra=1`), /404/);
  await assert.rejects(open("/mobile/bot-v2"), /404/);
  const early = await open();
  const earlyReply = await send(early, { t: "req", id: "early", method: "session/list", args: {} });
  assert.equal(earlyReply.t, "platform/bot-rejected");
  const client = await open();
  await accept(f, client);
  const pending = await Promise.all(Array.from({ length: 8 }, () => open()));
  await assert.rejects(open(), /429/);
  const mobile = await open("/mobile/v3");
  assert.equal(mobile.readyState, WebSocket.OPEN);
  assert.equal(transport.readyConnections().length, 0);
  for (const socket of pending) socket.close();
  mobile.close();
  assert.equal((await rpc(client, "workspace/list")).value.items[0].path, b.project);
  for (const method of ["session/list", "session/list/page", "session/search"]) {
    const result = await rpc(client, method, method === "session/search" ? { query: "Project" } : {});
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(result.value.items[0].workspaceId, "w1");
    assert.equal(Object.hasOwn(result.value.items[0], "projections"), false);
    assert.equal(Object.hasOwn(result.value.items[0], "cwd"), false);
  }
  const history = await rpc(client, "session/history", { sessionId: "s1", maxMessages: 8 });
  assert.equal(b.calls.at(-1)[1].throughSeq, undefined);
  assert.deepEqual(history.value.records.map(row => row.event.data.message.content), [[{ type: "text", text: "answer" }]]);
  assert.equal((await rpc(client, "session/activity", { sessionId: "s1" })).value.support.jobKill, false);
  assert.equal((await rpc(client, "session/settings/get", { sessionId: "s1" })).value.running, false);
  assert.deepEqual((await rpc(client, "pending/snapshot")).value, { items: [{ sessionId: "s1", kind: "approval" }] });
  const unsupported = ["skill/list", "pending/list", "task/discover", "task/bind", "task/submit", "task/status",
    "host/info", "command/execute", "session/subscribe", "session/queue/update", "session/settings/update",
    "file/list", "file/stat", "file/read", "attachment/begin", "dev-preview/start", "approval/respond", "question/respond", "workspace/create", "device/fs/read",
    "dev-preview/open", "device/capabilities", "session/access/get", "session/access/update", "workspace/rename", "workspace/remove",
    "workspace/file/read", "workspace/tree", "workspace/git-diff/summary", "workspace/git-diff/patch", "session/turn-diff/summary",
    "session/turn-diff/patch", "session/job/kill", "session/fork", "session/archive"];
  for (const method of unsupported) assert.equal((await rpc(client, method)).error.code, "protocol/unknown-method", method);
  assert.equal((await rpc(client, "session/create", { cwd: b.project + '/nested/..' })).error.code, "workspace/not-found");
  assert.equal((await rpc(client, "session/create", { workspaceId: "w1", cwd: b.project })).error.code, "protocol/args-invalid");
  assert.equal((await rpc(client, "session/create", { workspaceId: "w1", agentPreset: "overridden" })).error.code, "protocol/args-invalid");
  const created = await rpc(client, "session/create", { cwd: b.project, title: "Follow up" });
  assert.deepEqual(created.value, { sessionId: "created", workspaceId: "w1", title: "Follow up" });
  assert.deepEqual(b.calls.slice(-2), [["create", { workspaceId: "w1" }], ["rename", { sessionId: "created", title: "Follow up" }]]);
  const validSend = { sessionId: "created", requestId: "bot-original-id", content: [{ type: "text", text: "hello" }] };
  for (const args of [
    { ...validSend, mode: "steer" },
    { ...validSend, taskId: "fixture-task" },
    { ...validSend, content: [{ type: "file", attachmentId: "att_attachment" }] },
    { ...validSend, content: [{ type: "text", text: "hello", filePath: "/not/a/receipt" }] },
  ]) assert.equal((await rpc(client, "session/send", args)).error.code, "protocol/args-invalid");
  assert.equal((await rpc(client, "session/send", validSend)).value.accepted, true);
  assert.equal((await rpc(client, "session/send", validSend)).value.duplicate, true);
  const changed = { ...validSend, content: [{ type: "text", text: "changed" }] };
  assert.equal((await rpc(client, "session/send", changed)).error.code, "session/request-id-conflict");
  const prompts = b.calls.filter(([method]) => method === "prompt");
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0][1].mode, "queue");
  assert.match(prompts[0][1].requestId, /^bot_dsh_[0-9a-f]{64}$/);
  const lost = await rpc(client, "session/send", { ...validSend, requestId: "lose-reply-id", content: [{ type: "text", text: "lose reply" }] });
  assert.equal(lost.error.code, "operation/unknown");
  assert.doesNotMatch(JSON.stringify(lost), /private host diagnostics/);
  assert.equal((await rpc(client, "session/stop", { sessionId: "created", runId: "K1" })).error.code, "protocol/args-invalid");
  assert.equal((await rpc(client, "session/stop", { sessionId: "created" })).value.accepted, true);
  assert.deepEqual(b.calls.filter(([method]) => method === "cancel"), [["cancel", { sessionId: "created" }]]);

  b.delayCreate();
  const replies = [];
  client.on("message", message => replies.push(JSON.parse(message.toString())));
  const closed = once(client, "close");
  client.send(platformCanonicalJson({ t: "req", id: "delayed", method: "session/create", args: { workspaceId: "w1", title: "Late title" } }));
  await b.createStarted.promise;
  f.install(policy => ({ ...policy, botHostGrants: [] }));
  assert.equal((await closed)[0], CLOSE_CODES.revoked);
  b.createComplete.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(replies, []);
  assert.equal(b.calls.filter(([method]) => method === "rename").length, 1);
  assert.equal(b.calls.filter(([method]) => method === "cancel").length, 1);
});

test("idle Bot sockets fence loss of provider evidence within one second and close at lease expiry", { timeout: 5000 }, async t => {
  const f = await fixture(t);
  const { open } = await listener(t, f, { onRequest() { assert.fail("unexpected request"); } });
  const idle = await open();
  await accept(f, idle);
  const lost = once(idle, "close");
  f.setVerified(false);
  assert.equal((await lost)[0], CLOSE_CODES.revoked);

  f.setVerified(true);
  f.plane.time = () => ({ now: Date.now(), lastTrustedNow: f.now - 5000, trusted: true });
  const short = await open();
  const now = Date.now();
  await accept(f, short, f.lease({ issuedAt: now - 100, expiresAt: now + 250 }));
  const [code, reason] = await once(short, "close");
  assert.equal(code, CLOSE_CODES.revoked);
  assert.equal(reason.toString(), "auth/expired");
});

test("legacy Gateway registration retry makes a fresh proof for the unchanged mobile endpoint", async t => {
  const f = await fixture(t);
  const endpoint = { socketUrl: "wss://100.64.1.20:8443/mobile/v3", tlsSpkiSha256B64: randomBytes(32).toString("base64") };
  const botEndpoint = botDshEndpointFor(endpoint.socketUrl, "box.ts.net");
  const signedBodies = [];
  const response = (status, body) => ({ status, text: JSON.stringify(body), json: () => body });
  f.plane.control.transport = { origin, async send(request) {
    if (request.path === "/api/v1/auth/challenges") {
      const { bodyDigest, path } = JSON.parse(request.body);
      return response(201, {
        schemaVersion: 1, challengeId: id("ch_"), nonce: nonce(), purpose: "host-register", issuer: f.hostId,
        audience: { kind: "platform", platformId: issuer }, subject: null, loginSessionId: null, leaseId: null, bindingId: null,
        origin, method: "POST", path, bodyDigest, connectionNonce: null, issuedAt: f.now - 100, expiresAt: f.now + 10_000,
      });
    }
    const body = JSON.parse(request.body);
    const proof = JSON.parse(Buffer.from(request.headers["X-Platform-Proof"], "base64url").toString());
    assert.equal(proof.payload.challenge.bodyDigest, sha256Hex(request.body));
    assert.equal(verify(null, platformSigningBytes(proof), f.host.publicKey, Buffer.from(proof.signature, "base64url")), true);
    signedBodies.push({ body, challengeId: proof.payload.challenge.challengeId });
    return body.botDshEndpoint ? response(400, { error: "request/invalid" }) : response(202, { approval: "approved", hostId: f.hostId });
  } };
  const registration = {
    displayName: "Fixture", description: "DSH Mobile bridge", osVersion: "fixture", bridgeVersion: "fixture", dshVersion: "fixture",
    fixedOwnerDomainId: "a".repeat(64), endpoint, botDshEndpoint: botEndpoint,
  };
  assert.equal((await f.plane.control.registerHost(registration)).approval, "approved");
  assert.equal(signedBodies.length, 2);
  assert.notEqual(signedBodies[0].challengeId, signedBodies[1].challengeId);
  assert.deepEqual(signedBodies[1].body.endpoint, endpoint);
  const { botDshEndpoint: advertised, ...legacyFields } = signedBodies[0].body;
  assert.equal(advertised, botEndpoint);
  assert.deepEqual(signedBodies[1].body, legacyFields);
});

test("the Bot registration endpoint retains the original TLS port and requires a Tailnet address", () => {
  assert.equal(botDshEndpointFor("wss://100.64.1.20:8443/mobile/v3"), "wss://100.64.1.20:8443/mobile/bot-v1");
  assert.equal(botDshEndpointFor("wss://100.64.1.20:8443/mobile/v3", "box.net-name.ts.net"), "wss://box.net-name.ts.net:8443/mobile/bot-v1");
  assert.equal(botDshEndpointFor("wss://[fd7a:115c:a1e0::1]:443/mobile/v3"), "wss://[fd7a:115c:a1e0::1]/mobile/bot-v1");
  for (const host of ["", "127.0.0.1", "public.example.com", "box.ts.net:13", "box.ts.net/path"]) {
    assert.equal(botDshEndpointFor("wss://100.64.1.20:8443/mobile/v3", host), null);
  }
});

test('task-only Bridge requires a v2 proof and rechecks the exact discovery target and applied policy', async t => {
  const f = await fixture(t,true);
  const pin = randomBytes(32);
  const origin = 'wss://fixture.ts.net:8877';
  await f.plane.reportBusinessEndpoint({socketUrl:origin+'/mobile/v3',tlsSpkiSha256B64:pin.toString('base64')},origin+BOT_DSH_PATH);
  const legacy = f.lease();
  const makeOffer = patch => {
    const {signature, ...base} = legacy;
    const unsigned = {...base,purpose:'bot-task-lease',payload:{...legacy.payload,policyRevision:1,
      tlsSpkiSha256B64:pin.toString('base64url'),tailnetEndpoint:origin+'/mobile/bot-v2',capabilities:['task/discover'],
      requestedCaps:['task/discover'],purpose:'discover',scopeDigest:'a'.repeat(64),...patch}};
    return {t:'platform/task-offer',schemaVersion:2,connectionNonce:nonce(),lease:{...unsigned,
      signature:sign(null,botTaskSigningBytes(unsigned),f.gateway.privateKey).toString('base64url')}};
  };
  assert.equal(f.plane.createBotDshHandshake().offer(f.offer()).code,'permission/denied');
  const handshake = () => f.plane.createBotDshHandshake(true);
  assert.equal(handshake().offer(f.offer()).code,'protocol/bad-frame');
  for (const patch of [{policyRevision:2},{tlsSpkiSha256B64:nonce()},{tailnetEndpoint:'wss://other.ts.net/mobile/bot-v2'},
    {purpose:'task',taskId:'task_1',capabilities:['task/submit'],requestedCaps:['task/submit']}]) {
    assert.equal(handshake().offer(makeOffer(patch)).code,'permission/denied');
  }
  const h = handshake(), offer = makeOffer({}), challenge = h.offer(offer);
  assert.equal(challenge.t,'platform/task-challenge');
  const digest = sha256Hex(platformCanonicalJson(offer));
  const proof = botTaskProofSigningBytes('bot-node-proof',digest,challenge.nonce);
  const hello = {t:'platform/task-hello',schemaVersion:2,botNodeProof:sign(null,proof,f.node.privateKey).toString('base64url')};
  assert.deepEqual(h.hello(hello),{lease:offer.lease});
  assert.equal(h.hello(hello).code,'protocol/bad-frame');
  const actor = {platformId:issuer,nodeId:legacy.payload.nodeId,accountId:f.accountId,threadId:'main',botId:'demo',spaceId:'space',deviceId:'device',deviceEpoch:1,
    accountEpoch:f.authEpoch.account,nodeEpoch:f.authEpoch.node,botGrantEpoch:1};
  const wireOffer = makeOffer({scopeDigest:sha256Hex(platformCanonicalJson(actor))});
  let calls = 0;
  const bridge = new Bridge({get:()=>undefined},{},undefined,async () => { calls++; return {items:[]}; });
  const {open} = await listener(t,f,{tasks:true,onRequest:(scope,frame)=>bridge.handleTaskRequest(scope,frame)});
  const socket = await open('/mobile/bot-v2');
  const response = await send(socket,wireOffer);
  const transcript = sha256Hex(platformCanonicalJson(wireOffer));
  assert.ok(verify(null,botTaskProofSigningBytes('host-proof',transcript,response.nonce),f.host.publicKey,Buffer.from(response.hostProof,'base64url')));
  const bytes = botTaskProofSigningBytes('bot-node-proof',transcript,response.nonce);
  assert.deepEqual(await send(socket,{...hello,botNodeProof:sign(null,bytes,f.node.privateKey).toString('base64url')}),
    {t:'platform/task-accepted',schemaVersion:2});
  const args = {scope:actor,filter:{},limit:50};
  assert.deepEqual((await rpc(socket,'task/discover',args)).value,{items:[]});
  for (const method of ['task/bind','task/submit','session/prompt','session/stop']) {
    assert.equal((await rpc(socket,method,args)).ok,false);
  }
  assert.equal((await rpc(socket,'task/discover',{...args,scope:{...actor,botId:'other'}})).ok,false);
  assert.equal(calls,1);
  const closed = once(socket,'close');
  f.install();
  await closed;
  assert.equal(f.plane.admission.recheckBotDsh(offer.lease).admit,false);
});

test('Bot v1 TLS upgrade advertises the configured route only with dispatch negotiation', async t => {
  const f = await fixture(t);
  for (const configRoute of ['ordinary', 'personal']) {
    for (const allowConfig of [true, false]) {
      const { open } = await listener(t, f, { allowConfig, configRoute, allowObserve: true, onRequest: assert.fail });
      const socket = await open();
      assert.equal(socket.upgradeHeaders[BOT_DSH_CONFIG_HEADER], allowConfig ? BOT_DSH_CONFIG : undefined);
      assert.equal(socket.upgradeHeaders[BOT_DSH_CONFIG_ROUTE_HEADER], allowConfig ? configRoute : undefined);
      socket.close();
    }
  }
});

test('default Bridge and plane retain ordinary Bot v1 session listing', {timeout:10000}, async t => {
  const f = await fixture(t);
  const {bridge} = bridgeFixture(f,t);
  const {open} = await listener(t,f,{allowConfig:true,configRoute:'ordinary',onRequest:(scope,frame) => {
    assert.equal(scope.taskWrites,false);
    assert.equal(scope.taskLease,undefined);
    return bridge.handleBotDshRequest(scope,frame);
  }});
  const client = await open(BOT_DSH_PATH);
  await accept(f,client);
  const result = await rpc(client,'session/list',{});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.value.items[0].workspaceId,'w1');
});

test('Timeline summary and locate fail closed without negotiated capability or trusted binding authority', async t => {
  const f = await fixture(t);
  const {bridge} = bridgeFixture(f,t);
  const baseScope = { taskWrites:false, connectionId:'test', accountId:f.accountId, nodeId:'node', hostId:f.hostId, grantEpoch:8, authorize() {} };
  const args = { schemaVersion:1, taskId:'task', attemptId:'attempt', sourceRef:'session/timeline/summary', binding:{
    accountId:f.accountId, nodeId:'node', botId:'bot', spaceId:'space', threadId:'thread', hostId:f.hostId,
    workspaceId:'w1', sessionId:'s1', treeId:'tree', grantEpoch:8, policyRevision:1, bindingRevision:1,
  }};
  const { treeId: _omitted, ...locateBinding } = args.binding;
  const locateArgs = { schemaVersion:1, binding: locateBinding };
  await assert.rejects(() => bridge.handleBotDshRequest(baseScope, { t:'req', id:'a', method:'session/timeline/summary', args }),
    error => error.code === 'capability/unavailable');
  await assert.rejects(() => bridge.handleBotDshRequest(baseScope, { t:'req', id:'a2', method:'session/timeline/locate', args: locateArgs }),
    error => error.code === 'capability/unavailable');
  await assert.rejects(() => bridge.handleBotDshRequest({ ...baseScope, timelineScope:'a'.repeat(64), timelineLeaseId:'lease',
    timelineAuthEpoch:f.authEpoch, timelinePolicyRevision:1 }, { t:'req', id:'b', method:'session/timeline/summary', args }),
    error => error.code === 'permission/denied');
  await assert.rejects(() => bridge.handleBotDshRequest({ ...baseScope, timelineScope:'a'.repeat(64), timelineLeaseId:'lease',
    timelineAuthEpoch:f.authEpoch, timelinePolicyRevision:1 }, { t:'req', id:'b2', method:'session/timeline/locate', args: locateArgs }),
    error => error.code === 'permission/denied');
});
