import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { platformShareTargetBytes, platformSigningBytes } from '@dsh-mobile/protocol';
import { Bridge } from '../src/bridge.ts';
import { CommandCatalogService } from '../src/command-catalog.ts';
import { ControlSettingsService } from '../src/control-settings.ts';
import { FileService } from '../src/files.ts';
import { PendingManager } from '../src/pending.ts';
import { AuthorityStore } from '../src/platform-authority.ts';
import { sha256Hex, verifyEd25519 } from '../src/platform-http.ts';
import { PlatformSessionService } from '../src/platform-session-service.ts';
import { newPlatformSessionState } from '../src/platform-session-state.ts';
import { SessionService } from '../src/sessions.ts';
import { MobileConnection, MobileTransport } from '../src/transport.ts';
import { trustBundleFor, trustLeaf } from './trust-fixture.mjs';

const id = (prefix, n) => `${prefix}${Buffer.alloc(16, n).toString('base64url')}`;
const operationId = (n) => id('bop_', n);
const hostId = `h_${'1'.repeat(32)}`;
const now = 1_780_000_000_000;
const identities = { A: 1, B: 2, C: 3, M: 4 };
const account = (name) => id('acc_', identities[name]);
const inventory = [
  ['parent', 'A', ['B']], ['a-private', 'A', []], ['b-private', 'B', []], ['c-private', 'C', []],
  ['child', 'A', ['B']], ['unassigned', null, []],
];
const rows = inventory.map(([sessionId]) => ({ sessionId, title: `Fixture ${sessionId}`, cwd: '/workspace', blank: false }));
const page = () => ({ cursor: 1, records: [{ type: 'event', event: { type: 'subagent/descriptor', seq: 0, time: now, data: {} } },
  { type: 'event', event: { type: 'assistant/message', seq: 1, time: now, data: { text: 'fixture content' } } }], hasMore: false });
const errorCode = (response, code) => {
  assert.equal(response.ok, false);
  assert.equal(response.error.code, code);
  assert.equal(Object.hasOwn(response, 'value'), false);
};

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function fixture(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'phase-d-dispatcher-'));
  const sessionRoot = join(dir, 'sessions');
  mkdirSync(sessionRoot);
  const authority = new AuthorityStore({ filePath: join(dir, 'authority.json'), hostId, fault: options.authorityFault });
  authority.load({ freshOk: true });
  authority.mutate((draft) => {
    draft.policyRevision = 1;
    draft.policy = { schemaVersion: 1, hostId, policyRevision: 1, mode: 'shared', hostEpoch: 1, hostStatus: 'enabled',
      hostApproval: 'approved', exclusiveOwnerAccountId: null, issuedAt: now - 1_000, expiresAt: now + 60_000,
      members: Object.keys(identities).map((name) => ({ accountId: account(name), status: 'enabled', membershipEpoch: 1 })),
      phoneGrants: [], subjectEpochs: [], revokedLoginSessions: [] };
    const state = newPlatformSessionState(sha256Hex(realpathSync.native(sessionRoot)));
    for (const [sessionId, owner, sharedWith] of inventory) {
      const grants = owner ? Object.fromEntries([owner, ...sharedWith].map((name) => [account(name), ++state.sequence])) : {};
      state.catalog.push({ acl: { schemaVersion: 1, hostId, sessionId, ownerAccountId: owner ? account(owner) : null,
        visibility: sharedWith.length ? 'shared' : 'private', sharedWithAccountIds: sharedWith.map(account), aclRevision: 1 },
      grants, workspaceId: null, createdAt: now });
    }
    draft.sessions = state;
  });
  const keys = generateKeyPairSync('ed25519');
  const publicKey = keys.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const issuer = 'platform_dispatcher_fixture';
  const kid = sha256Hex(publicKey);
  const keyset = trustBundleFor(issuer, trustLeaf(publicKey.toString('base64url'), { notBefore: now - 1_000 }), { now, expiresAt: now + 60_000 }).keyset.payload;
  const envelope = (purpose, payload) => {
    const unsigned = { schemaVersion: 1, issuer, audience: { kind: 'host', hostId }, kid, purpose, payload };
    return { ...unsigned, signature: sign(null, platformSigningBytes(unsigned), keys.privateKey).toString('base64url') };
  };
  const hostRows = [...rows];
  const creationRecords = new Map();
  const createOnHost = (action, sessionId, sourceSessionId) => {
    const original = authority.current.sessions.operations.find((row) => row.action === action && row.status === 'host_dispatched');
    assert.ok(original);
    assert.equal(original.sourceSessionId, sourceSessionId);
    options.onHostCreation?.();
    hostRows.push({ sessionId, title: `Fixture ${sessionId}`, cwd: '/workspace', blank: false });
    creationRecords.set(original.operationId, { kind: 'host-record', completed: true, provenance: 'new', sessionId, hostId,
      operationId: original.operationId, creatorAccountId: original.actor.accountId, requestDigest: original.requestDigest,
      sourceSessionId, requestId: `host-${sessionId}` });
    return { sessionId };
  };
  const reads = [];
  const prompts = [];
  const commandCalls = [];
  const settingsCalls = [];
  const choices = new Map();
  const route = { provider: 'p', model: 'm' };
  const command = { name: 'compact', description: 'Summarize the session', input: { hint: 'Instructions' } };
  const commands = {
    list: () => [command], find: (_agent, name) => name === command.name ? command : undefined,
    async execute(agent, line) {
      commandCalls.push({ sessionId: agent.session.id, line });
      options.onHostCommand?.();
      if (line.endsWith('uncertain')) throw new Error('lost host result');
      return { commandId: 'cmd-fixture', result: { kind: line.endsWith('rejected') ? 'error' : 'success', text: 'Host result' } };
    },
  };
  const controller = {
    prompt: async (request) => { prompts.push(request); return { accepted: true }; },
    list: async () => ({ items: hostRows }),
    create: async () => createOnHost('session.create', 'created', null),
    fork: async ({ sessionId }) => createOnHost('session.fork', 'forked', sessionId),
    resolveAgent: async (sessionId) => ({ agent: { status: 'idle', session: { id: sessionId } } }),
    selectModel: async ({ sessionId, ...selection }) => {
      settingsCalls.push({ sessionId, ...selection });
      if (!options.staleSettings) choices.set(sessionId, selection);
      return { selected: selection };
    },
    projections: async ({ sessionId }) => ({ kind: 'sequenced', asOfSeq: 1, values: { sessionListMetadata: { blank: false }, modelSelection: { next: choices.get(sessionId) ?? route },
      ...(sessionId === 'child' && { subagent: { mode: 'continuable', seq: 0 } }) } }),
    events: async (request) => {
      reads.push(request);
      if (request.address?.kind === 'subagent') await options.onChildRead?.();
      return page();
    },
  };
  const subagents = { listDescendants: async () => [{ kind: 'child', id: 'child', parentId: 'parent', depth: 1, mode: 'continuable' }] };
  const skills = { list: async () => [{ name: 'review', description: 'Review changes', invocation: { userInvocable: true } }] };
  const services = { subagents, commands, skills, modelController: {
    catalog: async () => ({ groups: [{ id: 'p', models: [{ id: 'm', reasoning: { efforts: [{ id: 'high' }] } }] }] }),
  } };
  const ctx = { sessionController: controller, get: (name) => services[name] };
  const bridge = new Bridge(ctx, { dataDir: dir });
  bridge.store = { current: { devices: {}, bindings: {} } };
  bridge.controls = new ControlSettingsService(ctx, controller);
  bridge.commandCatalog = new CommandCatalogService(ctx, controller);
  bridge.workspaces = { available: true, captureSessionEnvironment: async () => ({ identity: 'env', path: '/workspace' }),
    environmentCurrent: () => true, archivedSessionIds: () => [] };
  bridge.sessions = new SessionService(controller, { scopedSearch: () => ({
    capabilities: () => ({ enabled: true }),
    async *stream({ includeSessionIds }) {
      yield { type: 'matches', items: includeSessionIds.map(sessionId => ({ sessionId })) };
      yield { type: 'done', complete: true, hasMore: false };
    },
  }) });
  const fileReads = [];
  bridge.files = new FileService({
    workspaceRoot: async () => '/workspace',
    sessions: {
      list: controller.list,
      page: async ({ sessionId }) => ({ records: [{ event: { type: 'deliverables/presented', seq: 1, time: now,
        data: { callId: 'present', turn: 1, files: [{ path: `/workspace/${sessionId}.txt` }] } } }], hasMore: false }),
    },
    fs: { resolve: async (path) => path, processPath: (path) => path, contains: () => !options.outside,
      stat: async () => ({ type: 'file', version: 'fixture-1', size: 5 }),
      readByteRange: async (path, window) => {
        fileReads.push({ path, offset: window.offset });
        await options.onFileRead?.(path, window);
        return Buffer.from('hello').subarray(window.offset, window.offset + window.length);
      },
    },
  });
  const effects = [];
  const pending = new PendingManager({ owner: { respond: async (...args) => { effects.push(args); return { ok: true }; } },
    userQuestions: { answer: () => true }, sessions: controller, broadcast: () => {}, sendTo: () => {}, log: () => {} });
  bridge.pending = pending;
  let receiptCount = 0;
  const sessions = new PlatformSessionService({ authority, sessionRoot, now: () => now, adapter: {
    kind: 'coordinated-test', root: sessionRoot,
    acquireCreationFence: () => ({ scope: { root: sessionRoot, allWritersFenced: true, completeInventory: true,
      watermark: 'dispatcher-fixture', sessions: hostRows, creationEvidence: (intent) => creationRecords.get(intent.operationId) ?? null }, release() {} }),
  }, onRecipientRetired: (sessionId, accountId) => bridge.retireSessionRecipient(accountId, sessionId),
  receiptVerification: () => ({ issuer, keyset, time: { now, lastTrustedNow: now, trusted: true }, verify: verifyEd25519 }),
  requestShareReceipt: async (request) => envelope('session-share-receipt', {
    schemaVersion: 1, hostId, ownerAccountId: request.ownerLease.payload.accountId, operationId: request.operationId,
    sessionId: request.sessionId, expectedAclRevision: request.expectedAclRevision,
    sharedWithDigest: sha256Hex(platformShareTargetBytes(request.sharedWithAccountIds)),
    nonce: Buffer.alloc(32, ++receiptCount).toString('base64url'), issuedAt: now - 1_000, expiresAt: now + 1_000,
  }) });
  // Fixture admission begins at the verified principal boundary. The dispatcher,
  // authority, pending manager and transport's final publication guard run normally.
  const admission = { recheckConnection: ({ principal }) => ({ admit: authority.current.policy.members.some(
    ({ accountId, status }) => accountId === principal.accountId && status === 'enabled'), code: 'permission/denied' }) };
  bridge.platformPlane = { admission, sessions };
  const transport = new MobileTransport({ platformTransport: { admission, createSession: () => undefined,
    capabilities: ({ mode }) => bridge.platformCapabilities(mode === 'shared') } }, {
    onRequest: async (connection, frame) => {
      const response = await bridge.handleRequest(connection, frame);
      await options.beforePublication?.(frame, response);
      return response;
    },
    authorizeResponse: (_connection, frame) => bridge.responseFences.get(frame)?.(),
    onClose: () => {},
  }, () => {});
  bridge.transport = transport;
  const connections = new Map();
  for (const [name, n] of Object.entries(identities)) {
    const frames = [];
    const socket = { readyState: 1, on() { return this; }, close() {},
      send(data, done) { frames.push(JSON.parse(data)); done?.(); } };
    const connection = new MobileConnection(transport, socket, '127.0.0.1', () => now);
    transport.connections.add(connection);
    const principal = { schemaVersion: 1, hostId, accountId: account(name), deviceId: `d_${String(n).repeat(32)}`,
      registrationId: id('reg_', n), leaseId: id('lease_', n), loginSessionId: id('ls_', n), bindingId: `b_${String(n).repeat(32)}`,
      deviceKeyFingerprint: 'a'.repeat(64), authEpoch: { account: 1, host: 1, registration: 1, membership: 1, grant: 1 }, policyRevision: 1 };
    const { bindingId: _bindingId, ...leaseSubject } = principal;
    const signedLease = envelope('business-lease', { ...leaseSubject, issuedAt: now - 1_000,
      expiresAt: now + 60_000, loginAbsoluteExpiresAt: now + 60_000 });
    assert.equal(connection.acceptPlatform(principal, { mode: 'shared' }, { principal, mode: 'shared', signedLease }), true);
    connections.set(name, { connection, frames });
  }
  t.after(() => {
    for (const { connection } of connections.values()) connection.close(1000, 'fixture complete', false);
    pending.dispose();
    rmSync(dir, { recursive: true, force: true });
  });
  let requestId = 0;
  const rpc = async (name, method, args = {}) => {
    const { connection, frames } = connections.get(name);
    const id = `req-${++requestId}`;
    await connection.handleRequest({ t: 'req', id, method, args });
    const responses = frames.filter((frame) => frame.t === 'res' && frame.id === id);
    assert.equal(responses.length, 1);
    return responses[0];
  };
  const setSharedWith = (sessionId, names) => {
    const next = names.map(account).sort();
    const previous = authority.current.sessions.catalog.find((item) => item.acl.sessionId === sessionId).acl.sharedWithAccountIds;
    const removed = previous.filter((accountId) => !next.includes(accountId));
    authority.mutate((draft) => {
      const row = draft.sessions.catalog.find((item) => item.acl.sessionId === sessionId);
      for (const accountId of removed) delete row.grants[accountId];
      for (const accountId of next) row.grants[accountId] ??= ++draft.sessions.sequence;
      row.acl = { ...row.acl, aclRevision: row.acl.aclRevision + 1, sharedWithAccountIds: next, visibility: next.length ? 'shared' : 'private' };
    });
    for (const accountId of removed) bridge.retireSessionRecipient(accountId, sessionId);
  };
  const disableMember = (name) => authority.mutate((draft) => {
    const member = draft.policy.members.find(({ accountId }) => accountId === account(name));
    member.status = 'disabled';
    member.membershipEpoch += 1;
    draft.policy.policyRevision = ++draft.policyRevision;
  });
  return { rpc, pending, effects, reads, fileReads, prompts, commandCalls, settingsCalls, connections, setSharedWith, disableMember, authority, sessions };
}

test('confirmed deletion retires only matching active grants and retains operation evidence', async t => {
  const { sessions, authority, rpc } = fixture(t);
  const state = () => authority.current.sessions;
  const operation = operationId(94);
  assert.equal((await rpc('A', 'session/send', { sessionId: 'parent', requestId: 'shared-client-id', operationId: operation,
    mode: 'queue', content: [{ type: 'text', text: 'one' }] })).ok, true);
  const before = structuredClone(state().operations);
  assert.ok(before.some(row => row.operationId === operation));
  sessions.retireDeletedSessions(['parent']);
  assert.deepEqual(state().operations, before);
  assert.equal(state().catalog.some(row => row.acl.sessionId === 'parent'), false);
  assert.ok(state().catalog.some(row => row.acl.sessionId === 'child'));
  errorCode(await rpc('B', 'session/history', { sessionId: 'parent', throughSeq: 1 }), 'session/not-found');
});

const listIds = (response) => {
  assert.equal(response.ok, true, JSON.stringify(response.error));
  return response.value.items.map((item) => item.sessionId).sort();
};

// M represents an admitted administrator who has no session ACL grants.
test('shared RPC denies raw deliverable bytes outside the verified directory even without an App precheck', async t => {
  const { rpc, fileReads } = fixture(t, { outside:true });
  errorCode(await rpc('B', 'file/read', { sessionId:'parent', target:{ seq:1, index:0 } }), 'permission/denied');
  assert.deepEqual(fileReads, []);
});

test('shared Bridge dispatch scopes collections and direct reads for A, B, C and M', async (t) => {
  const { rpc, reads } = fixture(t);
  const expected = { A: ['a-private', 'child', 'parent'], B: ['b-private', 'child', 'parent'], C: ['c-private'], M: [] };
  for (const [name, ids] of Object.entries(expected)) {
    assert.deepEqual(listIds(await rpc(name, 'session/list')), ids);
    assert.deepEqual(listIds(await rpc(name, 'session/search', { query: 'fixture' })), ids);
    const page = await rpc(name, 'session/list/page', { limit: 1 });
    assert.equal(page.ok, true, JSON.stringify(page.error));
    assert.equal(page.value.total, ids.length);
    assert.equal(Boolean(page.value.nextCursor), ids.length > 1);
  }
  for (const name of ['C', 'M']) {
    const denied = await rpc(name, 'session/history', { sessionId: 'parent', throughSeq: 1 });
    errorCode(denied, 'session/not-found');
    const unknown = await rpc(name, 'session/history', { sessionId: 'missing', throughSeq: 1 });
    assert.deepEqual(denied.error, unknown.error);
  }
  for (const name of ['A', 'B']) {
    const access = await rpc(name, 'session/access/get', { sessionId: 'parent' });
    assert.equal(access.value.canManageSharing, name === 'A');
    assert.equal((await rpc(name, 'session/history', { sessionId: 'parent', throughSeq: 1 })).ok, true);
  }
  errorCode(await rpc('A', 'session/history', { sessionId: 'unassigned', throughSeq: 1 }), 'session/not-found');
  errorCode(await rpc('B', 'session/access/set', { sessionId: 'parent', sharedWith: [], expectedRevision: 1, operationId: operationId(1) }), 'permission/denied');
  assert.equal(reads.length, 2);
});

test('creation wire error keeps the original ID after the host return cannot be recorded', async (t) => {
  let calls = 0;
  const { rpc } = fixture(t, {
    onHostCreation: () => { calls++; },
    authorityFault: { beforeRename() { if (calls) throw Error('fixture recordHost interruption'); } },
  });
  const original = operationId(45);
  const reply = await rpc('A', 'session/create', { allowUngrouped: true, operationId: original });
  errorCode(reply, 'operation/unknown');
  assert.deepEqual(reply.error.details, { operationId: original });
  assert.equal(calls, 1);
});

test('shared prompts with the same original ID dispatch once per actor', async (t) => {
  const { rpc, prompts, authority } = fixture(t);
  const original = operationId(42);
  const args = { sessionId: 'parent', operationId: original, requestId: 'shared-client-id',
    mode: 'queue', content: [{ type: 'text', text: 'same input' }] };
  const [a, b] = await Promise.all(['A', 'B'].map(name => rpc(name, 'session/send', args)));
  assert.equal(a.ok, true, JSON.stringify(a.error));
  assert.equal(b.ok, true, JSON.stringify(b.error));
  assert.equal(prompts.length, 2);
  assert.equal(new Set(prompts.map(({ requestId }) => requestId)).size, 2);
  for (const [name, result] of [['A', a], ['B', b]]) {
    assert.deepEqual((await rpc(name, 'session/send', args)).value, result.value);
    errorCode(await rpc(name, 'session/send', { ...args, content: [{ type: 'text', text: 'changed' }] }), 'operation/conflict');
    const record = authority.current.sessions.operations.find(row => row.operationId === original && row.actor.accountId === account(name));
    assert.equal(record.status, 'committed');
    assert.equal(record.requestId, result.value.requestId);
  }
  assert.equal(prompts.length, 2);
});

test('shared controls read visible sessions and durably deduplicate only owner writes', async (t) => {
  const { rpc, commandCalls, settingsCalls } = fixture(t);
  const settingsArgs = { sessionId: 'parent', model: { provider: 'p', model: 'm', reasoningEffort: 'high' }, operationId: operationId(60) };
  const commandArgs = { sessionId: 'parent', requestId: 'request-compact', name: 'compact', operationId: operationId(61) };
  const info = await rpc('B', 'host/info');
  for (const cap of ['control/catalog', 'session/settings/get', 'session/settings/update', 'command/list', 'command/execute', 'skill/list']) {
    assert.ok(info.value.caps.includes(cap));
  }
  assert.equal((await rpc('B', 'control/catalog')).value.canSelectModel, true);
  assert.equal((await rpc('B', 'session/settings/get', { sessionId: 'parent' })).value.model.model, 'm');
  assert.equal((await rpc('B', 'command/list', { sessionId: 'parent' })).value.commands[0].name, 'compact');
  assert.equal((await rpc('B', 'skill/list', { sessionId: 'parent' })).value.skills[0].name, 'review');
  errorCode(await rpc('C', 'session/settings/update', settingsArgs), 'session/not-found');
  errorCode(await rpc('B', 'session/settings/update', settingsArgs), 'permission/denied');
  errorCode(await rpc('B', 'command/execute', commandArgs), 'permission/denied');
  errorCode(await rpc('A', 'command/execute', { ...commandArgs, operationId: undefined }), 'request/invalid');
  assert.deepEqual(settingsCalls, []);
  assert.deepEqual(commandCalls, []);

  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await rpc('A', 'session/settings/update', settingsArgs);
    assert.deepEqual(response.value.model, settingsArgs.model);
  }
  assert.equal(settingsCalls.length, 1);
  assert.equal((await rpc('A', 'session/operation/get', { operationId: settingsArgs.operationId })).value.status, 'committed');
  assert.deepEqual((await rpc('A', 'command/execute', commandArgs)).value, { kind: 'success', text: 'Host result', commandId: 'cmd-fixture' });
  assert.deepEqual((await rpc('A', 'command/execute', commandArgs)).value, { kind: 'success', duplicate: true });
  errorCode(await rpc('A', 'command/execute', { ...commandArgs, args: 'different' }), 'operation/conflict');
  assert.equal(commandCalls.length, 1);
});

test('shared controls preserve failed and unknown originals without dispatching them again', async (t) => {
  const { rpc, commandCalls, settingsCalls } = fixture(t, { staleSettings: true });
  const settingsArgs = { sessionId: 'parent', model: { provider: 'p', model: 'm', reasoningEffort: 'high' }, operationId: operationId(62) };
  const commandArgs = { sessionId: 'parent', requestId: 'request-uncertain', name: 'compact', args: 'uncertain', operationId: operationId(63) };
  for (const [method, args] of [['session/settings/update', settingsArgs], ['command/execute', commandArgs]]) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await rpc('A', method, args);
      errorCode(response, 'operation/unknown');
      assert.equal(response.error.details.operationId, args.operationId);
    }
    assert.equal((await rpc('A', 'session/operation/get', { operationId: args.operationId })).value.status, 'unknown');
  }
  const failed = { ...commandArgs, requestId: 'request-rejected', args: 'rejected', operationId: operationId(64) };
  assert.equal((await rpc('A', 'command/execute', failed)).value.kind, 'error');
  assert.equal((await rpc('A', 'session/operation/get', { operationId: failed.operationId })).value.status, 'failed');
  errorCode(await rpc('A', 'command/execute', failed), 'command/failed');
  assert.equal(settingsCalls.length, 1);
  assert.equal(commandCalls.length, 2);
});

test('shared command commit interruption fences publication and recovers the original intent without replay', async (t) => {
  let interrupt = false;
  const { rpc, commandCalls, authority } = fixture(t, {
    onHostCommand: () => { interrupt = true; },
    authorityFault: { beforeRename() { if (interrupt) throw new Error('fixture interruption recording the host return'); } },
  });
  const args = { sessionId: 'parent', requestId: 'request-interrupted', name: 'compact', operationId: operationId(65) };
  errorCode(await rpc('A', 'command/execute', args), 'session/not-found');
  interrupt = false;
  authority.load();
  assert.equal((await rpc('A', 'session/operation/get', { operationId: args.operationId })).value.status, 'unknown');
  const duplicate = await rpc('A', 'command/execute', args);
  errorCode(duplicate, 'operation/unknown');
  assert.equal(duplicate.error.details.operationId, args.operationId);
  assert.equal(commandCalls.length, 1);
});

test('pending dispatcher binds one host effect and later durable evidence to the original operation', async (t) => {
  const { rpc, pending, effects } = fixture(t);
  pending.onWaterfall({ type: 'waterfall', event: 'approval/request', eventId: 'approval-event', agentId: 'parent',
    request: { toolName: 'fixture-tool', callId: 'fixture-call' } });
  const { pendingId } = pending.list().items[0];
  const operation = operationId(2);
  const args = { pendingId, sessionId: 'parent', value: 'allowed-once', operationId: operation };
  for (const method of ['approval/respond', 'question/respond']) {
    const invalid = await rpc('B', method, { ...args, value: 'always', answers: {} });
    errorCode(invalid, 'protocol/args-invalid');
    assert.equal(invalid.error.message, 'invalid arguments');
  }
  errorCode(await rpc('B', 'session/operation/get', { operationId: operation }), 'session/not-found');
  errorCode(await rpc('C', 'approval/respond', args), 'session/not-found');
  errorCode(await rpc('B', 'approval/respond', { ...args, sessionId: 'b-private' }), 'session/not-found');
  assert.equal(effects.length, 0);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const submitted = await rpc('B', 'approval/respond', args);
    errorCode(submitted, 'operation/unknown');
    assert.equal(submitted.error.details.operationId, operation);
  }
  errorCode(await rpc('B', 'approval/respond', { ...args, value: 'rejected' }), 'operation/conflict');
  errorCode(await rpc('A', 'session/operation/get', { operationId: operation }), 'session/not-found');
  assert.equal((await rpc('B', 'session/operation/get', { operationId: operation })).value.status, 'unknown');
  assert.equal(effects.length, 1);
  pending.onSessionEvent('parent', { type: 'approval/asked', seq: 2, time: now, data: { id: 'durable', callId: 'fixture-call' } });
  pending.onSessionEvent('parent', { type: 'approval/decided', seq: 3, time: now, data: { id: 'durable', outcome: args.value } });
  const evidence = await rpc('B', 'session/operation/get', { operationId: operation });
  assert.equal(evidence.value.status, 'committed');
  assert.equal(evidence.value.operationId, operation);
  assert.deepEqual((await rpc('B', 'approval/respond', args)).value, { submitted: true, settleState: 'settled' });
  assert.equal(effects.length, 1);
});

test('the same four principals keep independent session access through create, share, answer, fork and revoke', async (t) => {
  const reading = deferred();
  const finished = deferred();
  const { rpc, pending, effects, fileReads, connections, disableMember } = fixture(t, {
    onFileRead: (path, { offset }) => {
      if (path.endsWith('/created.txt') && offset === 1) {
        reading.resolve();
        return finished.promise;
      }
    },
  });
  const ok = (response) => {
    assert.equal(response.ok, true, JSON.stringify(response.error));
    return response.value;
  };
  const { sessionId: source } = ok(await rpc('A', 'session/create', { operationId: operationId(10) }));
  const history = (name, sessionId) => rpc(name, 'session/history', { sessionId, throughSeq: 1 });
  const share = (names, expectedRevision, operation) => rpc('A', 'session/access/set', {
    sessionId: source, sharedWith: names.map(account), expectedRevision, operationId: operationId(operation),
  });
  const scenarioList = async (name) => listIds(await rpc(name, 'session/list')).filter((id) => id === source || id === 'forked');
  for (const name of ['B', 'C', 'M']) errorCode(await history(name, source), 'session/not-found');
  assert.deepEqual(await scenarioList('A'), [source]);
  const shared = ok(await share(['B', 'C'], 1, 11));
  assert.equal(shared.accessRevision, 2);
  assert.deepEqual(shared.sharedWith, [account('B'), account('C')].sort());
  assert.deepEqual(ok(await history('B', source)).records, page().records);
  assert.deepEqual(ok(await history('C', source)).records, page().records);
  errorCode(await history('M', source), 'session/not-found');

  const callId = 'shared-approval-call';
  pending.onWaterfall({ type: 'waterfall', event: 'approval/request', eventId: 'shared-approval-event', agentId: source,
    request: { toolName: 'fixture-tool', callId } });
  const [{ pendingId }] = ok(await rpc('B', 'pending/list')).items;
  assert.deepEqual(ok(await rpc('A', 'pending/list')).items.map((item) => item.pendingId), [pendingId]);
  assert.deepEqual(ok(await rpc('C', 'pending/list')).items.map((item) => item.pendingId), [pendingId]);
  assert.deepEqual(ok(await rpc('M', 'pending/list')).items, []);
  const answer = { sessionId: source, pendingId, value: 'allowed-once', operationId: operationId(12) };
  errorCode(await rpc('M', 'approval/respond', answer), 'session/not-found');
  errorCode(await rpc('B', 'approval/respond', answer), 'operation/unknown');
  assert.equal(effects.length, 1);
  pending.onSessionEvent(source, { type: 'approval/asked', seq: 2, time: now, data: { id: 'shared-durable-answer', callId } });
  pending.onSessionEvent(source, { type: 'approval/decided', seq: 3, time: now, data: { id: 'shared-durable-answer', outcome: answer.value } });
  assert.equal(ok(await rpc('B', 'session/operation/get', { operationId: answer.operationId })).status, 'committed');
  assert.equal(ok(await rpc('B', 'approval/respond', answer)).settleState, 'settled');
  assert.equal(effects.length, 1);

  const { sessionId: fork } = ok(await rpc('B', 'session/fork', { sessionId: source, atSeq: 1, operationId: operationId(13) }));
  assert.equal(ok(await rpc('B', 'session/access/get', { sessionId: fork })).ownerAccountId, account('B'));
  assert.deepEqual(ok(await history('B', fork)).records, page().records);
  assert.deepEqual(await scenarioList('B'), [source, fork].sort());
  for (const name of ['A', 'C', 'M']) errorCode(await history(name, fork), 'session/not-found');

  const file = (name, sessionId, offset) => rpc(name, 'file/read', { sessionId, target: { seq: 1, index: 0 }, offset, length: 2 });
  const inflight = file('B', source, 1);
  try {
    await Promise.race([reading.promise, inflight.then((response) => assert.fail(`file read did not reach host: ${JSON.stringify(response)}`))]);
    assert.equal(ok(await share(['C'], 2, 14)).accessRevision, 3);
  } finally { finished.resolve(); }
  errorCode(await inflight, 'session/not-found');
  const sourcePath = `/workspace/${source}.txt`;
  assert.deepEqual(fileReads, [{ path: sourcePath, offset: 0 }, { path: sourcePath, offset: 1 }]);
  const retired = (name) => connections.get(name).frames.filter(({ t }) => t === 'session/access/revoked');
  assert.deepEqual(retired('B'), [{ t: 'session/access/revoked', sessionId: source }]);
  for (const name of ['A', 'C', 'M']) assert.deepEqual(retired(name), []);
  errorCode(await file('B', source, 0), 'session/not-found');
  errorCode(await history('B', source), 'session/not-found');
  errorCode(await rpc('B', 'session/operation/get', { operationId: answer.operationId }), 'session/not-found');
  assert.deepEqual(await scenarioList('B'), [fork]);
  assert.deepEqual(ok(await history('B', fork)).records, page().records);
  assert.equal(Buffer.from(ok(await file('B', fork, 1)).data, 'base64').toString(), 'el');
  assert.deepEqual(await scenarioList('A'), [source]);
  errorCode(await history('A', fork), 'session/not-found');
  assert.deepEqual(await scenarioList('C'), [source]);
  assert.equal(Buffer.from(ok(await file('C', source, 0)).data, 'base64').toString(), 'he');
  assert.deepEqual(await scenarioList('M'), []);

  disableMember('A');
  errorCode(await history('A', source), 'auth/binding-revoked');
  assert.deepEqual(ok(await history('C', source)).records, page().records);
  assert.deepEqual(await scenarioList('C'), [source]);
  assert.deepEqual(await scenarioList('B'), [fork]);
  assert.deepEqual(await scenarioList('M'), []);
});

test('old child activity response is retired across loss and regrant while the parent stays readable', async (t) => {
  const started = deferred();
  const finish = deferred();
  const { rpc, setSharedWith, connections } = fixture(t, { onChildRead: () => { started.resolve(); return finish.promise; } });
  const args = { sessionId: 'parent', childSessionId: 'child', throughSeq: 1 };
  const inflight = rpc('B', 'session/activity/history', args);
  try {
    await Promise.race([started.promise, inflight.then(() => assert.fail('child read did not reach host'))]);
    setSharedWith('child', []);
    setSharedWith('child', ['B']);
  } finally { finish.resolve(); }
  errorCode(await inflight, 'session/not-found');
  const retired = (name) => connections.get(name).frames.filter(({ t }) => t === 'session/access/revoked');
  assert.deepEqual(retired('B'), [{ t: 'session/access/revoked', sessionId: 'child' }]);
  assert.deepEqual(retired('A'), []);
  assert.equal((await rpc('B', 'session/history', { sessionId: 'parent', throughSeq: 1 })).ok, true);
  const current = await rpc('B', 'session/activity/history', args);
  assert.equal(current.ok, true, JSON.stringify(current.error));
  assert.equal(current.value.records.length, 1);
});

test('owner can recover a historical ACL result without publishing it as the current revision', async (t) => {
  const { rpc, authority } = fixture(t);
  const initial = { sessionId: 'parent', sharedWith: [account('B'), account('C')], expectedRevision: 1, operationId: operationId(43) };
  const first = await rpc('A', 'session/access/set', initial);
  assert.equal(first.ok, true, JSON.stringify(first.error));
  const second = await rpc('A', 'session/access/set', { ...initial, sharedWith: [account('C')],
    expectedRevision: first.value.accessRevision, operationId: operationId(44) });
  assert.equal(second.ok, true, JSON.stringify(second.error));
  const before = structuredClone(authority.current);
  assert.deepEqual((await rpc('A', 'session/access/set', initial)).value, first.value);
  assert.deepEqual(authority.current, before);
  assert.deepEqual((await rpc('A', 'session/access/get', { sessionId: 'parent' })).value, second.value);
  errorCode(await rpc('A', 'session/access/set', { ...initial, sharedWith: [] }), 'operation/conflict');
  errorCode(await rpc('B', 'session/access/get', { sessionId: 'parent' }), 'session/not-found');
});

test('transport rejects stale ACL and collection replies after Bridge already returned success', async (t) => {
  let beforePublication;
  const { rpc, setSharedWith } = fixture(t, { beforePublication: (...args) => beforePublication?.(...args) });
  beforePublication = (frame, response) => {
    assert.equal(frame.method, 'session/access/get');
    assert.equal(response.value.accessRevision, 1);
    setSharedWith('parent', ['B', 'C']);
  };
  errorCode(await rpc('A', 'session/access/get', { sessionId: 'parent' }), 'revision/conflict');
  beforePublication = (frame, response) => {
    assert.equal(frame.method, 'session/list');
    assert.ok(listIds(response).includes('parent'));
    setSharedWith('parent', ['B']);
  };
  errorCode(await rpc('C', 'session/list'), 'session/not-found');
  beforePublication = undefined;
  assert.equal((await rpc('A', 'session/access/get', { sessionId: 'parent' })).value.accessRevision, 3);
  assert.deepEqual(listIds(await rpc('C', 'session/list')), ['c-private']);
});
