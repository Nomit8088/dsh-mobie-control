import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  generateEd25519Identity, platformCanonicalJson, platformShareTargetBytes, PLATFORM_SHARE_AUTHORIZATIONS_PATH,
} from '@dsh-mobile/protocol';
import { createPlatformBusinessHandshakeClient } from '../../../apps/mobile/src/contracts/platform-handshake.ts';
import { platformControlFixtureBytes, verifyPlatformControlFixtures } from '../../gateway/src/platform-control-test-capability.ts';
import { platformServices, startPlatform } from '../../gateway/src/platform-server.ts';
import { PlatformSigning } from '../../gateway/src/platform-signing.ts';
import { PlatformStore } from '../../gateway/src/platform-store.ts';
import {
  createNodePlatformTransport, ed25519SignerFromIdentity, sha256Hex, signPlatformRequest, verifyEd25519,
} from '../src/platform-http.ts';
import { PlatformPlane } from '../src/platform-plane.ts';
import { supportedDsh } from '../src/host-version.ts';
import { BRIDGE_VERSION } from '../src/types.ts';
import { attachPlatformApp } from '../../../tools/bridge-probe/platform-app-rpc-fixture.mjs';

const origin = 'https://gateway.phase-d.example.com';
const hostId = `h_${'3'.repeat(32)}`;
const bytes = value => Buffer.from(value).toString('base64url');
const controlId = () => `op_${bytes(randomBytes(16))}`;
const businessId = () => `bop_${bytes(randomBytes(16))}`;
const endpoint = { socketUrl: 'wss://100.64.17.24:8443/mobile/v3', tlsSpkiSha256B64: Buffer.alloc(32, 7).toString('base64') };

function json(response, status) {
  assert.equal(response.status, status, response.text);
  return response.json();
}

async function fixture(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'phase-d-plane-gateway-')));
  const sessionRoot = join(root, 'sessions');
  const dataDir = join(root, 'bridge');
  mkdirSync(sessionRoot);
  mkdirSync(dataDir);
  let server;
  let plane;
  t.after(async () => {
    try { await plane?.stop(); } finally {
      try { await server?.close(); } finally { rmSync(root, { recursive: true, force: true }); }
    }
  });
  const hostIdentity = await generateEd25519Identity();
  const hostSigner = ed25519SignerFromIdentity(hostIdentity);
  const pin = { hostId, publicKey: bytes(hostIdentity.publicKey) };
  const verifiedFixture = verifyPlatformControlFixtures([pin], [{ ...pin, signature: bytes(hostSigner.sign(platformControlFixtureBytes(pin))) }]);
  const signingKey = generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' });
  const options = { origin, dbPath: join(root, 'authority', 'platform.sqlite'), witnessPath: join(root, 'witness', 'platform.sqlite') };
  const store = new PlatformStore({ ...options, initialize: true });
  let invite;
  let platformId;
  try {
    new PlatformSigning(store, signingKey).initialize();
    platformId = store.issuer;
    invite = platformServices(store).auth.bootstrap('fixture.operator', 'Fixture operator');
  } finally { store.close(); }
  server = await startPlatform({ ...options, signingKey, port: 0, fixture: verifiedFixture });
  const requests = createNodePlatformTransport({ baseUrl: `http://127.0.0.1:${server.port}`, origin });
  const post = (path, body, headers) => requests.send({ method: 'POST', path, headers, body: platformCanonicalJson(body) });
  const get = (path, headers) => requests.send({ method: 'GET', path, headers });
  const password = bytes(randomBytes(32));
  const csrf = async cookie => {
    const response = await get('/api/v1/auth/web-csrf', cookie ? { Cookie: cookie } : undefined);
    return { Cookie: cookie ?? response.headers['set-cookie'][0].split(';')[0], Origin: origin,
      'X-CSRF-Token': json(response, 200).csrf };
  };
  const activate = async token => {
    json(await post('/api/v1/auth/activate', { token, password }, await csrf()), 200);
  };
  const web = async username => {
    const response = await post('/api/v1/auth/login', { clientType: 'web', username, password }, await csrf());
    const principal = json(response, 200);
    return { principal, headers: await csrf(response.headers['set-cookie'].find(value => !value.includes('Max-Age=0')).split(';')[0]) };
  };
  await activate(invite.token);
  const operator = await web('fixture.operator');
  const submit = (type, payload, expectedRevision, admin = operator) => post('/api/v1/admin/control-operations', {
    type, payload, expectedRevision, operationId: controlId(),
  }, admin.headers);
  const addAdmin = async () => {
    const username = 'fixture.second-admin';
    const activation = json(await post('/api/v1/admin/users', {
      username, displayName: 'Second admin', role: 'admin', operationId: controlId(),
    }, operator.headers), 201);
    await activate(activation.token);
    return { ...await web(username), accountId: activation.account.accountId };
  };
  const appProof = async (key, path, payload, identity, token) => {
    const signed = await signPlatformRequest(requests, key, { method: 'POST', path, payload,
      identity: { deviceId: null, publicKey: null, hostId: null, registrationId: null, ...identity }, bearer: token });
    return requests.send({ method: 'POST', path, body: signed.body,
      headers: token === undefined ? signed.headers : { ...signed.headers, Authorization: `Bearer ${token}` } });
  };
  const inventory = new Map();
  const created = new Map();
  let fenced = false;
  const put = sessionId => inventory.set(sessionId, { sessionId, workspaceId: 'workspace-fixture', createdAt: 17 });
  put('unowned-history');
  const adapter = {
    kind: 'coordinated-test', root: sessionRoot,
    acquireCreationFence() {
      assert.equal(fenced, false);
      fenced = true;
      return {
        scope: { root: sessionRoot, watermark: 'fixture-inventory', allWritersFenced: true, completeInventory: true,
          sessions: [...inventory.values()], creationEvidence(intent) {
            assert.equal(fenced, true);
            const row = created.get(intent.operationId);
            if (!row) return null;
            return { kind: 'host-record', completed: true, provenance: 'new', hostId, ...row,
              operationId: intent.operationId, requestDigest: intent.requestDigest, requestId: 'fixture-controller-result' };
          } },
        release() { fenced = false; },
      };
    },
  };
  const receiptResponses = [];
  let receiptBarrier;
  let lostAck;
  const transport = { origin, async send(request) {
    const response = await requests.send(request);
    if (request.path === '/api/v1/bridge/control-acks' && response.status === 200
        && JSON.parse(request.body).operationId === lostAck) {
      lostAck = undefined;
      throw new Error('fixture lost assignment ACK response');
    }
    if (request.path === PLATFORM_SHARE_AUTHORIZATIONS_PATH) {
      const body = JSON.parse(request.body);
      receiptResponses.push({ body, response: response.json(), status: response.status });
      if (receiptBarrier) await receiptBarrier(body.operationId);
    }
    return response;
  } };
  plane = new PlatformPlane({ hostId, hostName: 'Phase D fixture', hostIdentity, origin, platformId, dataDir,
    dshVersion: supportedDsh, bridgeVersion: BRIDGE_VERSION, transport, coordinatedTest: { adapter, sessionRoot }, verify: verifyEd25519 });
  await plane.start({ registerHost: false });
  // Plane.start() already performed the single online time exchange production
  // does; assert that exchange was accepted instead of issuing a second one.
  // The bridge derives its trusted "now" from the response server time plus its
  // own round-trip elapsed (conservative, never extends), so two exchanges a few
  // milliseconds apart can legitimately be refused by the gateway high-water
  // rule. Production refreshes on a timer and tolerates a refused refresh.
  assert.equal(plane.time().trusted, true);
  await plane.reportBusinessEndpoint(endpoint);
  assert.equal((await plane.registerHost()).approval, 'pending');
  let revision = 0;
  const apply = async (type, fields, beforePoll) => {
    const operation = json(await submit(type, { hostId, ...fields }, revision), 202);
    if (beforePoll) await beforePoll();
    await plane.pollOnce();
    const local = plane.authority.current.policy;
    assert.equal(local?.policyRevision, operation.desiredRevision, `Bridge must apply ${type}`);
    revision = operation.desiredRevision;
    return operation;
  };
  json(await submit('instance.approval.set', { hostId, approved: true }, revision), 200);
  revision++;
  await apply('instance.mode.set', { mode: 'shared', exclusiveOwnerAccountId: null });
  assert.equal(plane.authority.current.policy.mode, 'shared');
  assert.equal(plane.authority.current.policy.fixedOwnerDomainId, undefined);

  const enroll = async name => {
    const username = `fixture.${name}`;
    const activation = json(await post('/api/v1/admin/users', {
      username, displayName: `Fixture ${name}`, role: 'user', operationId: controlId(),
    }, operator.headers), 201);
    await activate(activation.token);
    const keys = await generateEd25519Identity();
    const key = ed25519SignerFromIdentity(keys);
    const deviceId = `d_${randomBytes(16).toString('hex')}`;
    const publicKey = bytes(keys.publicKey);
    const login = json(await appProof(key, '/api/v1/auth/login', { clientType: 'app', username, password }, { deviceId, publicKey }), 200);
    const { accountId } = activation.account;
    const { registrationId } = json(await appProof(key, '/api/v1/registrations/phones', { deviceId, publicKey },
      { deviceId }, login.accessToken), 202);
    json(await submit('registration.approval.set', { registrationId, approved: true }, 0), 200);
    await apply('instance.member.set', { accountId, status: 'enabled' });
    await apply('instance.phone-grant.set', { accountId, deviceId, registrationId, status: 'enabled' });
    const business = path => appProof(key, path, { hostId, registrationId }, { hostId, deviceId, registrationId }, login.accessToken);
    return { accountId, deviceId, key, username, registrationId, business };
  };
  const connect = async phone => {
    const { binding } = json(await phone.business('/api/v1/business-bindings'), 200);
    const lease = json(await phone.business('/api/v1/business-leases'), 200);
    const client = createPlatformBusinessHandshakeClient({ lease, bindingId: binding.bindingId,
      connectionNonce: bytes(randomBytes(32)), deviceId: phone.deviceId, deviceKeyFingerprint: phone.key.fingerprint,
      hostId, hostKeyFingerprint: hostSigner.fingerprint, hostPublicKey: pin.publicKey,
      platformId, keyset: () => plane.trust.keyset, origin,
      capabilities: ['account/context/v2', 'platform/lease/v1', 'session/access/v1'],
      sign: async message => bytes(phone.key.sign(message)), verify: verifyEd25519,
      sha256Hex, time: () => plane.time(), isCurrent: () => true,
    });
    const serverHandshake = plane.createHandshakeSession();
    const challenge = await serverHandshake.offer(client.offer(), { origin, method: 'POST', path: '/mobile/v3' });
    assert.equal(challenge.state, 'awaiting-hello', JSON.stringify(challenge));
    const hello = await client.handleChallenge(challenge.frame);
    assert.equal(hello.kind, 'hello', JSON.stringify(hello));
    const accepted = serverHandshake.hello(hello.frame);
    assert.equal(accepted.state, 'accepted', JSON.stringify(accepted));
    assert.equal(client.handleResponse(accepted.frame).kind, 'accepted');
    return { principal: accepted.principal, lease, validate: () => plane.admission.recheckConnection(accepted.authorization).admit };
  };
  const create = (actor, sessionId, sourceSessionId) => {
    const operationId = businessId();
    return plane.sessions.create(actor, { operationId, kind: sourceSessionId ? 'fork' : 'create', sourceSessionId,
      input: { workspaceId: 'workspace-fixture' } }, () => {
      put(sessionId);
      created.set(operationId, { sessionId, sourceSessionId: sourceSessionId ?? null, creatorAccountId: actor.principal.accountId });
      return { id: sessionId };
    });
  };
  return { plane, dataDir, apply, submit, get, web, operator, enroll, connect, create, receiptResponses,
    revision: () => revision, addAdmin,
    loseAck: (operationId) => { lostAck = operationId; },
    adoptRevision: (operation) => { revision = operation.desiredRevision; },
    interceptReceipts: handler => { receiptBarrier = handler; } };
}

// This scenario enrolls five accounts with real password hashing and SQLite commits.
test('Phase D loopback Gateway and Bridge enforce session assignment, share CAS, fork and revocation', { timeout: 90000 }, async t => {
  const f = await fixture(t);
  const a = await f.enroll('alice');
  const b = await f.enroll('bob');
  const c = await f.enroll('carol');
  const listing = `/api/v1/admin/instances/${hostId}/unassigned-sessions`;
  const ordinary = await f.web(b.username);
  assert.deepEqual(json(await f.get(listing, ordinary.headers), 403), { error: 'permission/denied' });
  const report = json(await f.get(listing, f.operator.headers), 200);
  assert.equal(report.fresh, true);
  assert.equal(report.policyRevision, f.revision());
  assert.deepEqual(report.sessions, [{ sessionId: 'unowned-history', workspaceId: 'workspace-fixture', createdAt: 17,
    status: 'unassigned', aclRevision: report.sessions[0]?.aclRevision }]);
  const assignment = { sessionId: 'unowned-history', ownerAccountId: a.accountId, expectedAclRevision: report.sessions[0].aclRevision };
  assert.deepEqual(json(await f.submit('session.owner.assign', { hostId, ...assignment,
    expectedAclRevision: assignment.expectedAclRevision + 1 }, f.revision()), 409), { error: 'revision/conflict' });
  const secondAdmin = await f.addAdmin();
  const candidates = [f.operator.principal.account.accountId, secondAdmin.accountId];
  const owners = [a.accountId, b.accountId];
  const adminResults = await Promise.all([f.operator, secondAdmin].map((admin, i) =>
    f.submit('session.owner.assign', { hostId, ...assignment, ownerAccountId: owners[i] }, f.revision(), admin)));
  assert.deepEqual(adminResults.map(result => result.status).sort(), [202, 409]);
  const winner = adminResults.findIndex(result => result.status === 202);
  const accepted = json(adminResults[winner], 202);
  assert.equal(accepted.requestedBy, candidates[winner]);
  assert.deepEqual(json(adminResults[1 - winner], 409), { error: 'revision/conflict' });
  const cursor = f.plane.authority.current.controlCursor;
  f.loseAck(accepted.operationId);
  await assert.rejects(f.plane.pollOnce(), /fixture lost assignment ACK response/);
  assert.equal(f.plane.authority.current.controlCursor, cursor);
  await f.plane.pollOnce();
  assert.ok(f.plane.authority.current.controlCursor > cursor);
  f.adoptRevision(accepted);
  assert.deepEqual(json(await f.get(listing, f.operator.headers), 200).sessions, []);
  // Read the newly applied binding roster before opening business handshakes.
  await f.plane.pollOnce();
  const [alice, bob, carol] = await Promise.all([a, b, c].map(f.connect));
  const actors = [alice, bob];
  const assigned = f.plane.sessions.getAccess(actors[winner], assignment.sessionId);
  assert.equal(assigned.ownerAccountId, owners[winner]);
  assert.equal(assigned.accessRevision, assignment.expectedAclRevision + 1);
  assert.equal(f.plane.sessions.view(actors[1 - winner], assignment.sessionId), null);
  const assignmentAudit = f.plane.authority.current.audit.filter(entry => entry.event === 'session.owner.assign');
  assert.equal(assignmentAudit.length, 1);
  assert.equal(assignmentAudit[0].operationId, accepted.operationId);
  assert.deepEqual(assignmentAudit[0].detail, {
    hostId, sessionId: assignment.sessionId, ownerAccountId: owners[winner],
    requestedBy: candidates[winner], accessRevision: assigned.accessRevision,
  });

  const source = 'alice-private';
  assert.equal((await f.create(alice, source)).status, 'committed');
  const access = f.plane.sessions.getAccess(alice, source);
  const share = (actor, sharedWithAccountIds, expectedAclRevision, operationId = businessId()) =>
    f.plane.sessions.setAccess(actor, { sessionId: source, operationId, expectedRevision: expectedAclRevision, sharedWith: sharedWithAccountIds });
  assert.equal(f.plane.sessions.view(bob, source), null);
  assert.equal(f.plane.sessions.view(carol, source), null);
  const grantId = businessId();
  const granted = await share(alice, [b.accountId], access.accessRevision, grantId);
  assert.deepEqual(granted.sharedWith, [b.accountId]);
  const grantReceipt = f.receiptResponses[0];
  assert.equal(grantReceipt.status, 200);
  assert.equal(grantReceipt.response.receipt.purpose, 'session-share-receipt');
  assert.equal(grantReceipt.response.receipt.payload.sharedWithDigest, sha256Hex(platformShareTargetBytes([b.accountId])));
  assert.equal(grantReceipt.body.ownerLease.signature, alice.lease.signature);
  assert.deepEqual(await share(alice, [b.accountId], access.accessRevision, grantId), granted);
  assert.ok(f.plane.sessions.view(bob, source));
  assert.equal(f.plane.sessions.view(carol, source), null);
  await assert.rejects(share(alice, [c.accountId], access.accessRevision), { code: 'revision/conflict' });
  assert.equal(f.receiptResponses.length, 1);
  await assert.rejects(share(bob, [], granted.accessRevision), { code: 'permission/denied' });
  await assert.rejects(f.create(carol, 'denied-fork', source), { code: 'resource/not-found' });
  const fork = 'bob-private-fork';
  assert.equal((await f.create(bob, fork, source)).status, 'committed');
  assert.deepEqual(f.plane.sessions.getAccess(bob, fork).sharedWith, []);
  assert.equal(f.plane.sessions.view(alice, fork), null);

  const { binding: bobBinding } = json(await b.business('/api/v1/business-bindings'), 200);
  const app = attachPlatformApp(t, { plane: f.plane, dataDir: f.dataDir, binding: bobBinding, lease: json(await b.business('/api/v1/business-leases'), 200),
    signText: async text => bytes(b.key.sign(Buffer.from(text))), sessionId: source });
  assert.deepEqual(await app.store.connect({ hostId, registrationId: b.registrationId }), { ok: true });
  assert.equal(app.store.getSnapshot().mode, 'shared');
  await app.store.loadCapabilities();
  await app.store.listSessions();
  assert.deepEqual(app.store.getSnapshot().sessions.map(s => s.sessionId), [source]);
  await app.store.openHistory(source);
  await app.store.refreshHistory();
  assert.deepEqual(app.historyRequests, [{ address: { kind: 'session', sessionId: source }, maxMessages: 40 }]);
  assert.equal((await app.store.getSessionAccess()).canManageSharing, false);
  await app.store.sendMessage('shared fixture message');
  assert.equal(app.prompts.length, 1);
  await app.rejectNoncanonicalRequest();

  // Both signed responses reach Bridge before either local CAS can complete.
  // Release the removal first to make the winning receipt deterministic.
  const removalId = businessId();
  const contenderId = businessId();
  const barrier = new Map([removalId, contenderId].map(id => [id, {
    arrived: Promise.withResolvers(), forward: Promise.withResolvers(),
  }]));
  f.interceptReceipts(id => {
    const step = barrier.get(id);
    step.arrived.resolve();
    return step.forward.promise;
  });
  const removal = share(alice, [], granted.accessRevision, removalId);
  const contender = share(alice, [c.accountId], granted.accessRevision, contenderId);
  // Attach handlers immediately, including when an assertion aborts while a receipt is held.
  const outcomes = Promise.allSettled([removal, contender]);
  let removed;
  try {
    await Promise.race([Promise.all([...barrier.values()].map(step => step.arrived.promise)),
      removal.then(() => assert.fail('removal bypassed the receipt barrier')),
      contender.then(() => assert.fail('contender bypassed the receipt barrier'))]);
    assert.deepEqual(f.receiptResponses.slice(1).map(row => row.status), [200, 200]);
    barrier.get(removalId).forward.resolve();
    removed = await removal;
    barrier.get(contenderId).forward.resolve();
    await assert.rejects(contender, { code: 'revision/conflict' });
  } finally {
    f.interceptReceipts(undefined);
    for (const { forward } of barrier.values()) forward.resolve();
    await outcomes;
  }
  assert.deepEqual(removed.sharedWith, []);
  assert.equal(f.plane.sessions.view(bob, source), null);
  await assert.rejects(app.store.refreshHistory());
  assert.equal(app.historyRequests.length, 1, 'revoked reader must not reach sessionController.events');
  assert.equal(f.plane.sessions.view(carol, source), null);
  assert.ok(f.plane.sessions.view(bob, fork));

  await f.apply('instance.phone-grant.set', { accountId: a.accountId, deviceId: a.deviceId,
    registrationId: a.registrationId, status: 'revoked' }, async () => {
    assert.equal(alice.validate(), true);
    await assert.rejects(share(alice, [b.accountId], removed.accessRevision), { code: 'permission/denied' });
    assert.deepEqual(f.receiptResponses.at(-1).response, { error: 'permission/denied' });
    assert.deepEqual(f.plane.sessions.getAccess(alice, source), removed);
  });
  assert.equal(alice.validate(), false);
  assert.equal(f.plane.sessions.view(alice, source), null);
  const forkApp = attachPlatformApp(t, { plane: f.plane, dataDir: f.dataDir, binding: bobBinding,
    lease: json(await b.business('/api/v1/business-leases'), 200),
    signText: async text => bytes(b.key.sign(Buffer.from(text))), sessionId: fork });
  assert.deepEqual(await forkApp.store.connect({ hostId, registrationId: b.registrationId }), { ok: true });
  await forkApp.store.loadCapabilities();
  await forkApp.store.listSessions();
  await forkApp.store.openHistory(fork);
  await forkApp.store.refreshHistory();
  assert.deepEqual(forkApp.historyRequests, [{ address: { kind: 'session', sessionId: fork }, maxMessages: 40 }]);
  await f.apply('instance.status.set', { status: 'disabled' });
  await assert.rejects(forkApp.store.listSessions());
  assert.equal(forkApp.store.getSnapshot().sessionId, null);
  assert.equal(forkApp.store.getSnapshot().sessions, null);
  assert.equal(bob.validate(), false);
  assert.equal(carol.validate(), false);
  assert.equal(f.plane.sessions.view(bob, fork), null);
});
