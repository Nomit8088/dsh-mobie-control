import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, sign, verify, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { Server as HttpsServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WebSocket } from "ws";
import {
  BOT_DSH_PATH, BOT_DSH_LEASE_MAX_MS, CLOSE_CODES, botDshProofSigningBytes, deriveHostId, parseBotDshChallenge,
  platformCanonicalJson, platformSigningBytes, botTaskSigningBytes, botTaskProofSigningBytes,
} from "@dsh-mobile/protocol";
import { BotDshTransport, botDshEndpointFor } from "../src/bot-dsh-transport.ts";
import { Bridge } from "../src/bridge.ts";
import { ControlSettingsService } from "../src/control-settings.ts";
import { PendingManager } from "../src/pending.ts";
import { PlatformPlane } from "../src/platform-plane.ts";
import { sha256Hex, verifyEd25519 } from "../src/platform-http.ts";
import { SessionService } from "../src/sessions.ts";
import { generateTlsMaterial, spkiFingerprint } from "../src/tls.ts";
import { MobileTransport } from "../src/transport.ts";
import { WorkspaceService } from "../src/workspaces.ts";
import { trustBundleFor } from "./trust-fixture.mjs";

const origin = "https://gateway.bot-dsh.example.com";
const issuer = "bot_dsh_test";
const id = prefix => prefix + randomBytes(16).toString("base64url");
const nonce = () => randomBytes(32).toString("base64url");

function keypair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  return { publicKey, privateKey, raw, b64: raw.toString("base64url"), fingerprint: sha256Hex(raw) };
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

async function fixture(t, taskDiscovery = false) {
  const dataDir = mkdtempSync(join(tmpdir(), "bridge-bot-dsh-"));
  const host = keypair();
  const node = keypair();
  const gateway = keypair();
  const hostId = await deriveHostId(host.raw);
  const nodeId = `bn_${node.fingerprint.slice(0, 32)}`;
  const accountId = id("acc_");
  const anotherAccount = id("acc_");
  const authEpoch = { account: 3, host: 2, membership: 1, node: 4 };
  const now = Date.now();
  let trustedNow = now;
  let trusted = true;
  let verified = true;
  class FixturePlane extends PlatformPlane {
    hasDomainAuthority() { return verified; }
    time() { return { now: trustedNow, lastTrustedNow: now - 5000, trusted }; }
  }
  const plane = new FixturePlane({
    hostId, hostName: "Fixture", hostIdentity: { publicKey: host.raw, privateKey: host.privateKey.export({ type: "pkcs8", format: "der" }) },
    origin, platformId: issuer, dataDir, dshVersion: "fixture", bridgeVersion: "fixture", taskDiscovery,
  });
  t.after(async () => {
    await plane.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });
  plane.trust.load();
  assert.equal(plane.trust.bootstrap(trustBundleFor(issuer, gateway.b64), verifyEd25519).ok, true);
  plane.authority.load({ freshOk: true });
  plane.healthy = true;
  const policy = {
    schemaVersion: 1, hostId, policyRevision: 1, mode: "exclusive", hostEpoch: authEpoch.host,
    hostStatus: "enabled", hostApproval: "approved", exclusiveOwnerAccountId: accountId,
    issuedAt: now - 1000, expiresAt: now + 60_000,
    members: [accountId, anotherAccount].map(accountId => ({ accountId, status: "enabled", membershipEpoch: authEpoch.membership })),
    phoneGrants: [], subjectEpochs: [], revokedLoginSessions: [],
    botHostGrants: [{ accountId, nodeId, nodePublicKey: node.b64, nodeKeyFingerprint: node.fingerprint, grantEpoch: 8, authEpoch }],
  };
  function install(change = original => original) {
    plane.authority.mutate(draft => {
      const revision = draft.policyRevision + 1;
      draft.policy = { ...change(structuredClone(policy)), policyRevision: revision };
      draft.policyRevision = revision;
    });
  }
  install();
  const audience = { kind: "host", hostId };
  function lease(patch = {}, outer = {}, signing = gateway.privateKey) {
    const payload = { schemaVersion: 1, leaseId: id("lease_"), accountId, nodeId, nodeKeyFingerprint: node.fingerprint,
      hostId, hostPublicKey: host.b64, authEpoch, botHostGrantEpoch: 8, issuedAt: now - 100,
      expiresAt: now - 100 + BOT_DSH_LEASE_MAX_MS, ...patch };
    const unsigned = { schemaVersion: 1, issuer, purpose: "bot-dsh-lease", audience, kid: gateway.fingerprint, payload, ...outer };
    return { ...unsigned, signature: sign(null, platformSigningBytes(unsigned), signing).toString("base64url") };
  }
  function offer(signed = lease()) {
    return { t: "platform/bot-offer", schemaVersion: 1, lease: signed, connectionNonce: nonce() };
  }
  return { plane, host, node, gateway, now, hostId, accountId, anotherAccount, authEpoch, install, lease, offer,
    setTime: time => { trustedNow = time; }, setTrusted: current => { trusted = current; }, setVerified: current => { verified = current; } };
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
});

async function listener(t, f, callbacks) {
  const { material: tls } = await generateTlsMaterial("Fixture", ["100.64.0.1"]);
  const sockets = new Set();
  const botDshTransport = new BotDshTransport({
    admission: f.plane.admission, available: () => f.plane.businessAvailable,
    createHandshake: () => f.plane.createBotDshHandshake(callbacks.tasks), maxFrameBytes: 1024 * 1024,
    onRequest: callbacks.onRequest, onClose: callbacks.onClose ?? (() => {}),
  });
  const unsubscribe = f.plane.authority.onPolicyChange(() => botDshTransport.recheckConnections());
  const transport = new MobileTransport({ tls, bindHost: "100.64.0.1", port: 0, isPlatformAvailable: () => true,
    ...(callbacks.tasks ? {botTaskTransport:botDshTransport} : {botDshTransport}) },
    { onRequest() { assert.fail("unexpected mobile dispatch"); }, onClose() {} }, () => {});
  // Exercise the original HTTPS upgrade router without requiring a Tailnet device.
  const listen = HttpsServer.prototype.listen;
  const shim = t.mock.method(HttpsServer.prototype, "listen", function (port, host, callback) {
    assert.equal(host, "100.64.0.1");
    return listen.call(this, port, "127.0.0.1", callback);
  });
  const { port } = await transport.start();
  shim.mock.restore();
  t.after(async () => {
    unsubscribe();
    for (const socket of sockets) socket.terminate();
    await transport.stop();
  });
  async function open(path = BOT_DSH_PATH, pin = tls.spkiFingerprint) {
    const socket = new WebSocket(`wss://127.0.0.1:${port}${path}`, {
      ca: tls.certPem,
      checkServerIdentity: (_hostname, cert) => {
        if (spkiFingerprint(new X509Certificate(cert.raw).toString()) !== pin) return new Error("fixture SPKI mismatch");
      },
    });
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    await once(socket, "open");
    return socket;
  }
  return { transport, open };
}

async function send(socket, frame) {
  const next = once(socket, "message");
  socket.send(platformCanonicalJson(frame));
  const [message] = await next;
  return JSON.parse(message.toString());
}

async function accept(f, socket, signed) {
  const offer = f.offer(signed);
  const challenge = checkChallenge(f, offer, await send(socket, offer));
  assert.deepEqual(await send(socket, hello(f, offer, challenge)), { t: "platform/bot-accepted", schemaVersion: 1 });
}

const rpc = (socket, method, args = {}) => send(socket, { t: "req", id: id("req_"), method, args });

function bridgeFixture(f, t) {
  const calls = [];
  const createStarted = deferred();
  const createComplete = deferred();
  let delayCreate = false;
  const rows = [1, 2].map(number => ({ sessionId: `s${number}`, title: `Project ${number}`, cwd: "/work/project", blank: false,
    projections: { values: { secret: "private projection" } } }));
  const records = [
    ["assistant/message", { message: { content: [{ type: "text", text: "answer" }, { type: "image", data: "private image" }] } }],
    ["tool/call", { arguments: "private tool arguments" }],
    ["approval/asked", { commandText: "private approval" }],
  ].map(([type, data], seq) => ({ type: "event", event: { type, data, seq, time: f.now } }));
  const workspace = { id: "w1", path: "/work/project", title: "Project", sessionIds: ["s1", "s2"], createdAt: "today", updatedAt: "today" };
  const controller = {
    async list() { return { items: rows }; },
    async search() { return { items: rows, hasMore: false }; },
    async page(request) { calls.push(["page", request]); return { records, hasMore: false }; },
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
  bridge.workspaces = new WorkspaceService({ list: () => [workspace], get: () => workspace, archivedSessionIds: [] }, undefined);
  bridge.pending = new PendingManager({ sessions: bridge.sessions });
  bridge.pending.live.set("private pending ID", { sessionId: "s1", kind: "approval", commandText: "private command" });
  t.after(() => { bridge.pending.dispose(); bridge.sessions.dispose(); });
  return { bridge, calls, createStarted, createComplete, delayCreate: () => { delayCreate = true; } };
}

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
  assert.equal((await rpc(client, "workspace/list")).value.items[0].path, "/work/project");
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
    "file/read", "attachment/begin", "dev-preview/start", "approval/respond", "question/respond", "workspace/create", "device/fs/read",
    "dev-preview/open", "device/capabilities", "session/access/get", "session/access/update", "workspace/rename", "workspace/remove",
    "workspace/file/read", "workspace/tree", "workspace/git-diff/summary", "workspace/git-diff/patch", "session/turn-diff/summary",
    "session/turn-diff/patch", "session/job/kill", "session/fork", "session/archive"];
  for (const method of unsupported) assert.equal((await rpc(client, method)).error.code, "protocol/unknown-method", method);
  assert.equal((await rpc(client, "session/create", { cwd: "/work/project/../project" })).error.code, "workspace/not-found");
  assert.equal((await rpc(client, "session/create", { workspaceId: "w1", cwd: "/work/project" })).error.code, "protocol/args-invalid");
  assert.equal((await rpc(client, "session/create", { workspaceId: "w1", agentPreset: "overridden" })).error.code, "protocol/args-invalid");
  const created = await rpc(client, "session/create", { cwd: "/work/project", title: "Follow up" });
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
  assert.equal((await rpc(client, "session/stop", { sessionId: "created" })).value.accepted, true);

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
