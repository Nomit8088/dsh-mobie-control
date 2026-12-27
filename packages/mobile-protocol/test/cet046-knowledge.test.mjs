import assert from 'node:assert/strict';
import test from 'node:test';
import * as p from '../lib/index.js';

const threadId = 'main:bot_1:acc_1';
const spaceId = 'space_1';
const libraryId = 'lib_1';
const hostId = `h_${'b'.repeat(32)}`;
const previewId = 'preview_1';
const commit = 'f'.repeat(40);
const scope = { threadId, spaceId, libraryId };
const draft = { ref: '笔记/2026.md', title: '周报', text: '\n\t原文  \r\n' };
const git = { threadId, label: '工作', provider: 'obsidian', remoteUrl: 'https://git.example.com/user/vault.git', branch: 'notes/main' };
const settings = { mode: 'read', autoSync: false, suggest: true };
const taskThread = `t:bot_1:acc_1:ct_${'a'.repeat(32)}`;

test('hub requires knowledge and spaces plus explicit acceptance on a private connection', () => {
  assert.equal(p.BOT_CAP_KNOWLEDGE_HUB, 'bot/v1/knowledge-hub');
  const { maxFrameBytes, maxAttachmentBytes, maxAttachmentChunkBytes, maxDeliverableChunkBytes, confirmationTtlMs } = p.BOT_DEFAULT_LIMITS;
  const legacy = {
    schemaVersion: 1, protocolVersion: p.BOT_PROTOCOL_VERSION, threadId,
    nodeId: `bn_${'1'.repeat(32)}`, botId: 'bot_1', accountId: `acc_${'A'.repeat(22)}`,
    registrationId: `reg_${'A'.repeat(22)}`, deviceId: `d_${'2'.repeat(32)}`,
    leaseId: `lease_${'A'.repeat(22)}`, bindingId: `bb_${'d'.repeat(32)}`,
    negotiatedCaps: [p.BOT_CAP_CORE, p.BOT_CAP_SPACES, p.BOT_CAP_KNOWLEDGE], knowledge: true, spaces: true,
    limits: { maxFrameBytes, maxAttachmentBytes, maxAttachmentChunkBytes, maxDeliverableChunkBytes, confirmationTtlMs },
    authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
    policyRevision: 1, leaseExpiresAt: 2000, policyExpiresAt: 2000,
    selectedModel: 'mock/a', modelCatalog: ['mock/a'], capabilityPacks: ['core'], activeTurn: null, pendingConfirmations: [],
  };
  const echo = { ...legacy, negotiatedCaps: [...legacy.negotiatedCaps, p.BOT_CAP_KNOWLEDGE_HUB] };
  const active = { ...echo, knowledgeHub: true };
  for (const context of [legacy, echo, active]) {
    assert.deepEqual(p.parseBotHandshakeFrame({ t: 'bot/accepted', context })?.context, context);
  }
  const { knowledge, ...noKnowledge } = active;
  const { spaces, ...noSpaces } = active;
  for (const bad of [noKnowledge, noSpaces, { ...active, knowledgeHub: false }, { ...legacy, knowledgeHub: true },
    { ...active, threadId: 'group:g' }, { ...active, threadId: taskThread }, { ...active, botId: p.BOT_SHARED_GROUP_ANCHOR },
    { ...active, negotiatedCaps: [p.BOT_CAP_CORE, p.BOT_CAP_KNOWLEDGE_HUB] }]) assert.equal(p.parseBotContextV1(bad), null);
});

test('node report and signed Obsidian grants keep legacy reads and enforce write prerequisites', () => {
  const base = { webSearch: false, webRead: false, browser: false, schedules: false, googleConnector: false };
  for (const capabilities of [base, { ...base, knowledgeHub: false }, { ...base, spaces: true, knowledgeHub: true }]) {
    assert.deepEqual(p.parseBotNodeCapabilitiesReport(capabilities), capabilities);
  }
  assert.equal(p.parseBotNodeCapabilitiesReport({ ...base, knowledgeHub: true }), null);
  assert.equal(p.parseBotNodeCapabilitiesReport({ ...base, spaces: true, knowledgeHub: 1 }), null);
  const resource = { resourceType: 'knowledge-library', resourceId: libraryId, provider: 'obsidian' };
  const policy = { nodeId: 'bn_1', botId: 'bot_1', spaceId, kind: 'technical', enabled: true, egress: false, expectedRevision: 0 };
  for (const [actions, valid] of [
    [['read', 'sync'], true], [['sync'], true], [['read', 'manage'], true], [['read', 'sync', 'write', 'manage'], true],
    [['write'], false], [['manage'], false], [['read', 'write'], false], [['write', 'manage'], false], [['read', 'read'], false],
  ]) {
    const input = { ...resource, actions };
    assert.equal(p.checkBotSpacePolicyResource({ ...input, revision: 1 }), valid);
    assert.equal(!!p.parsePlatformBotSpacePolicyRequest({ ...policy, resources: [input] }), valid);
  }
  assert.equal(p.checkBotSpacePolicyResource({ ...resource, revision: 1, provider: 'notion', actions: ['read', 'sync'] }), false);
  assert.equal(p.parsePlatformBotSpacePolicyRequest({ ...policy, resources: [{ ...resource, actions: ['read'], token: 'secret' }] }), null);
});

test('hub methods join the RPC whitelist with exact owner, space and operation coordinates', () => {
  const requests = {
    catalog: { threadId }, register: git, default: { threadId, defaultSpaceId: null },
    forget: { threadId, libraryId, expectedRevision: 1 },
    settings: { ...scope, ...settings, expectedRevision: 1 }, browse: { ...scope, prefix: '笔记', cursor: '50.abc-_' }, status: scope,
    pull: { ...scope, hostId, baseVersion: commit }, preview: { ...scope, ...draft, hostId },
    confirm: { ...scope, previewId, decision: 'approve' }, receipt: { ...scope, previewId },
  };
  assert.deepEqual([...p.BOT_KNOWLEDGE_HUB_RPC_METHODS].sort(), Object.keys(requests).map(k => `bot/knowledge/${k}`).sort());
  for (const [name, args] of Object.entries(requests)) {
    const method = `bot/knowledge/${name}`;
    assert.ok(p.isBotKnowledgeHubRpcMethod(method) && p.isBotKnowledgeRpcMethod(method) && p.isBotRpcMethod(method));
    assert.deepEqual(p.parseBotRpcArgs(method, args), args);
    assert.deepEqual(p.parseBotRpcArgs(method, { ...args, spaceId }), { ...args, spaceId });
    const { threadId: omittedThread, ...noThread } = args;
    for (const bad of [noThread, { ...args, accountId: 'other' }, { ...args, spaceId: '' },
      { ...args, threadId: 'group:g_1' }, { ...args, threadId: taskThread }]) {
      assert.equal(p.parseBotKnowledgeRpcArgs(method, bad), null, method);
      assert.throws(() => p.parseBotRpcArgs(method, bad), { code: 'protocol/args-invalid' });
    }
    if (args.spaceId) {
      const { spaceId: omittedSpace, ...unbound } = args;
      assert.equal(p.parseBotKnowledgeRpcArgs(method, unbound), null, method);
    }
  }
  assert.equal(p.isBotKnowledgeHubRpcMethod('bot/knowledge/connection'), false);
  assert.equal(p.parseBotRpcArgs('bot/knowledge/connection', { ...scope, action: 'disconnect' }).action, 'disconnect');
  assert.equal(p.isBotKnowledgeRpcMethod('bot/knowledge/write'), false);
  assert.equal(p.parseBotKnowledgeForgetResponse({ removed: false }), null);
  assert.deepEqual(p.parseBotKnowledgeForgetResponse({ removed: true }), { removed: true });
});

test('registration distinguishes providers and rejects unsafe targets, secrets in URLs and getters', () => {
  const parse = input => p.parseBotKnowledgeRpcArgs('bot/knowledge/register', input);
  const notion = { threadId, provider: 'notion', label: '工作' };
  const full = { ...git, notesSubdir: '工作/草稿', token: 'private', intranet: true };
  for (const value of [git, full, notion]) assert.deepEqual(parse(value), value);
  for (const patch of [{ token: 'secret' }, { remoteUrl: git.remoteUrl }, { provider: 'other' }, { branch: 'main' }]) {
    assert.equal(parse({ ...notion, ...patch }), null);
  }
  for (const patch of [
    { label: '' }, { label: ' '.repeat(5) }, { label: 'x'.repeat(257) }, { branch: 'HEAD' }, { branch: '../main' },
    { branch: 'a.lock' }, { branch: '-c' }, { token: 'a\nb' }, { token: 'x'.repeat(2049) }, { intranet: 1 },
    { notesSubdir: '../secret' }, { notesSubdir: '.git' }, { notesSubdir: 'C:/notes' },
    ...['http://example.org/a', 'https://user:key@example.org/a', 'https://127.0.0.1/a', 'https://example.org/a/../b',
      `${git.remoteUrl}?token=secret`, `${git.remoteUrl}#secret`].map(remoteUrl => ({ remoteUrl })),
  ]) assert.equal(parse({ ...git, ...patch }), null);
  let read = false;
  assert.equal(parse({ ...git, get token() { read = true; return 'secret'; } }), null);
  assert.equal(read, false);
});

test('catalog metadata is bounded, supports duplicate labels, and cannot carry credentials or content', () => {
  const item = { libraryId, label: '工作', provider: 'obsidian', revision: 1, managed: true, ...settings, branch: git.branch };
  const notion = { libraryId: 'lib_2', label: item.label, provider: 'notion', revision: 2, managed: false, ...settings };
  const catalog = { items: [item, notion], notionAvailable: true, defaultSpaceId: spaceId };
  assert.deepEqual(p.parseBotKnowledgeCatalogResponse(catalog), catalog);
  assert.equal(p.parseBotKnowledgeCatalogResponse({ ...catalog, items: [item, item] }), null);
  assert.equal(p.parseBotKnowledgeCatalogResponse({ ...catalog, items: Array.from({ length: p.BOT_KNOWLEDGE_MAX_CATALOG + 1 },
    (_, i) => ({ ...item, libraryId: `lib_${i}` })) }), null);
  for (const parse of [p.parseBotKnowledgeRegisterResponse, p.parseBotKnowledgeSettingsResponse]) {
    assert.deepEqual(parse({ item: notion }), { item: notion });
    for (const bad of [{ ...item, token: 'secret' }, { ...item, remoteUrl: git.remoteUrl }, { ...item, text: 'secret' },
      { ...item, mode: 'bot' }, { ...item, revision: 0 }, { ...notion, mode: 'dsh' }, { ...notion, autoSync: true }, { ...notion, branch: 'main' }]) {
      assert.equal(parse({ item: bad }), null);
    }
  }
  for (const defaultSpaceId of [spaceId, null]) assert.deepEqual(p.parseBotKnowledgeDefaultResponse({ defaultSpaceId }), { defaultSpaceId });
  assert.equal(p.parseBotKnowledgeDefaultResponse({}), null);
  for (const patch of [{ expectedRevision: 0 }, { suggest: 1 }, { mode: 'auto' }, { autoSync: 'yes' }]) {
    assert.equal(p.parseBotKnowledgeRpcArgs('bot/knowledge/settings', { ...scope, ...settings, expectedRevision: 1, ...patch }), null);
  }
});

test('browse and status validate every nested entry, host and event, including stale and unknown results', () => {
  const note = { kind: 'note', ref: draft.ref, title: draft.title };
  const page = { items: [{ kind: 'folder', ref: 'folder', title: '工作' }, note], freshness: 'stale', nextCursor: 'a_1', lastSyncedAt: 1 };
  assert.deepEqual(p.parseBotKnowledgeBrowseResponse(page), page);
  for (const patch of [{ items: [note, note] }, { items: [{ ...note, content: 'secret' }] }, { items: [{ ...note, ref: '../a' }] },
    { nextCursor: '' }, { freshness: 'current' }, { lastSyncedAt: -1 }]) assert.equal(p.parseBotKnowledgeBrowseResponse({ ...page, ...patch }), null);
  assert.equal(p.parseBotKnowledgeRpcArgs('bot/knowledge/browse', { ...scope, prefix: '../a' }), null);
  const host = { hostId, label: '电脑', state: 'behind', commit };
  const status = { hosts: [host], events: [{ at: 10, state: 'pushed', commit }], botCommit: commit, remoteCommit: 'a'.repeat(64) };
  assert.deepEqual(p.parseBotKnowledgeStatusResponse(status), status);
  assert.ok(p.parseBotKnowledgeStatusResponse({ hosts: [{ hostId, label: '电脑', state: 'unknown' }], events: [] }));
  for (const patch of [{ hosts: [host, host] }, { hosts: [{ ...host, state: 'synced' }] }, { hosts: [{ ...host, token: 'secret' }] },
    { botCommit: 'HEAD' }, { events: [{ at: '1', state: 'pushed' }] }, { events: [{ at: 10, state: 'pushed', detail: 'secret' }] }]) {
    assert.equal(p.parseBotKnowledgeStatusResponse({ ...status, ...patch }), null);
  }
  assert.equal(p.parseBotKnowledgeRpcArgs('bot/knowledge/pull', { ...scope, hostId, baseVersion: 'deadbee' }), null);
  assert.deepEqual(p.parseBotKnowledgePullResponse({ state: 'pulled', commit }), { state: 'pulled', commit });
  assert.equal(p.parseBotKnowledgePullResponse({ state: 'success' }), null);
  assert.equal(p.parseBotKnowledgePullResponse({ state: 'pulled' }), null);
  for (const state of ['conflict', 'failed', 'unknown']) {
    assert.deepEqual(p.parseBotKnowledgePullResponse({ state }), { state });
    assert.equal(p.parseBotKnowledgePullResponse({ state, commit }), null);
  }
});

test('preview preserves the exact body, DSH binds a host, consent and read-only receipts stay separate', () => {
  for (const patch of [{ title: '' }, { text: '' }, { text: 'a\0b' }, { text: 'a'.repeat(p.BOT_KNOWLEDGE_CONTENT_MAX + 1) },
    { ref: '../file.md' }, { ref: 'C:/file.md' }, { ref: '.git/note.md' }, { ref: 'CON.md' }, { ref: 'Skills/x.md' },
    { ref: 'notes/readme.txt' }, { ref: 'parent_1', hostId }, { hostId: 'bad' }, { mode: 'bot' }, { decision: 'approve' }]) {
    assert.equal(p.parseBotKnowledgeRpcArgs('bot/knowledge/preview', { ...scope, ...draft, ...patch }), null);
  }
  const preview = { libraryId, previewId, ...draft, mode: 'dsh', baseVersion: commit, expiresAt: 1000 };
  assert.deepEqual(p.parseBotKnowledgePreviewResponse({ ...preview, hostId }), { ...preview, hostId });
  assert.equal(p.parseBotKnowledgePreviewResponse(preview), null);
  assert.equal(p.parseBotKnowledgePreviewResponse({ ...preview, hostId, mode: 'bot' }), null);
  assert.equal(p.parseBotKnowledgePreviewResponse({ ...preview, hostId, baseVersion: 'HEAD' }), null);
  assert.ok(p.parseBotKnowledgePreviewResponse({ ...preview, mode: 'bot', ref: 'parent_1', baseVersion: 'rev_1' }));
  const receipt = { ...scope, previewId };
  assert.equal(p.parseBotKnowledgeRpcArgs('bot/knowledge/receipt', { ...receipt, decision: 'approve' }), null);
  assert.equal(p.parseBotKnowledgeRpcArgs('bot/knowledge/confirm', { ...receipt, decision: 'approve', text: 'tampered' }), null);
  assert.equal(p.parseBotKnowledgeRpcArgs('bot/knowledge/confirm', { ...receipt, decision: 'yes' }), null);
  assert.ok(p.parseBotKnowledgeRpcArgs('bot/knowledge/confirm', { ...receipt, decision: 'cancel' }));
  for (const parse of [p.parseBotKnowledgeConfirmResponse, p.parseBotKnowledgeReceiptResponse]) {
    for (const state of ['pending', 'cancelled', 'conflict', 'failed', 'unknown']) assert.deepEqual(parse({ state, previewId }), { state, previewId });
    assert.ok(parse({ previewId, state: 'written', pageId: 'p_1' }));
    assert.ok(parse({ previewId, state: 'pushed', commit }));
    assert.ok(parse({ previewId, state: 'indexed', commit }));
    assert.ok(parse({ previewId, state: 'unknown', commit }));
    for (const state of ['written', 'pushed', 'indexed']) assert.equal(parse({ previewId, state }), null);
    assert.equal(parse({ state: 'unknown' }), null);
    for (const state of ['pending', 'cancelled', 'conflict', 'failed']) assert.equal(parse({ previewId, state, commit }), null);
    assert.equal(parse({ previewId, state: 'written', pageId: 'p_1', commit }), null);
    assert.equal(parse({ previewId, state: 'cancelled', pageId: 'p_1' }), null);
  }
});
