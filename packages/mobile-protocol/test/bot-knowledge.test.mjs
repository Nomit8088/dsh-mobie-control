import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  BOT_CAP_KNOWLEDGE,
  BOT_CAP_SPACES,
  BOT_KNOWLEDGE_RPC_METHODS,
  BOT_RPC_METHODS,
  checkBotAccountSpacePolicy,
  parseBotAccountPolicyEntry,
  parseBotKnowledgeConnectionResponse,
  parseBotKnowledgeQueryResponse,
  parseBotKnowledgeTemplateConfirmResponse,
  parseBotRpcArgs,
  parseBotSpaceMemoryListResponse,
  parsePlatformBotSpacePolicyRequest,
} from '../lib/index.js';

const view = { libraryId: 'lib_p', spaceId: 'space_p', provider: 'notion', actions: ['read'], state: 'ready', revision: 1 };
const grant = (resources) => ({ botId: 'bot_1', spaceId: 'space_d', kind: 'technical', revision: 1, enabled: true, egress: false, resources });
const account = (spaces, extra = {}) => ({
  accountId: `acc_${'A'.repeat(22)}`, status: 'enabled',
  permissions: { search: true, browser: false, schedules: true, connectors: true, dshDispatch: true },
  allowedModels: ['mock/a'], defaultModel: 'mock/a',
  quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
  policyRevision: 1, spaces, ...extra,
});

test('knowledge methods join the shared table and parse strictly', () => {
  assert.equal(BOT_CAP_KNOWLEDGE, 'bot/v1/knowledge');
  assert.notEqual(BOT_CAP_KNOWLEDGE, BOT_CAP_SPACES);
  for (const method of BOT_KNOWLEDGE_RPC_METHODS) assert.equal(BOT_RPC_METHODS.includes(method), true);
  const base = { threadId: 't_1', spaceId: 'space_p', libraryId: 'lib_p' };
  assert.deepEqual(parseBotRpcArgs('bot/knowledge/query', { ...base, query: 'x' }), { ...base, query: 'x' });
  for (const bad of [
    { ...base },                                  // neither query nor ref
    { ...base, query: 'x', ref: 'a/b' },          // both
    { ...base, ref: '../etc' },                   // traversal
    { ...base, query: 'x', accountId: 'acc_x' },  // unknown field cannot widen scope
    { ...base, threadId: 'group:g_1', query: 'x' },
  ]) assert.throws(() => parseBotRpcArgs('bot/knowledge/query', bad), /args/);
  assert.throws(() => parseBotRpcArgs('bot/turn/send', { requestId: 'r_1', text: 'x', spaceTarget: 'space_p' }), /spaceTarget/,
    'spaceTarget requires an explicit thread');
});

test('knowledge responses keep provider and state invariants', () => {
  assert.ok(parseBotKnowledgeConnectionResponse({ library: view, authUrl: 'https://node.example.com/oauth/notion/start?state=s' }));
  assert.equal(parseBotKnowledgeConnectionResponse({ library: view, authUrl: 'http://node.example.com/x' }), null);
  assert.equal(parseBotKnowledgeConnectionResponse({ library: { ...view, provider: 'obsidian', roots: [] } }), null, 'Obsidian has no roots');
  assert.ok(parseBotKnowledgeQueryResponse({ items: [{ ref: 'notes/a.md', title: 'A' }], freshness: 'stale', lastSyncedAt: 1 }));
  assert.equal(parseBotKnowledgeTemplateConfirmResponse({ state: 'written' }), null, 'written needs pageId');
  assert.equal(parseBotKnowledgeTemplateConfirmResponse({ state: 'cancelled', pageId: 'p_1' }), null);
});

test('signed space section validates resources and binds DSH hosts to the same entry', () => {
  const knowledge = { resourceType: 'knowledge-library', resourceId: 'lib_d', provider: 'obsidian', actions: ['read', 'sync'], revision: 1 };
  assert.equal(checkBotAccountSpacePolicy({ revision: 1, items: [grant([knowledge])] }), true);
  assert.equal(checkBotAccountSpacePolicy({ revision: 1, items: [grant([{ ...knowledge, actions: ['write'] }])] }), false, 'Obsidian is read-only');
  assert.equal(checkBotAccountSpacePolicy({ revision: 1, items: [grant([{ resourceType: 'connector', resourceId: 'mcp', actions: ['write'], revision: 1 }])] }), false,
    'connector grants always include read');
  assert.equal(checkBotAccountSpacePolicy({ revision: 1, items: [grant([knowledge, knowledge])] }), false, 'duplicate resource');
  const dsh = { resourceType: 'dsh-host', resourceId: 'h_0123456789abcdef0123456789abcdef', actions: ['dispatch'], revision: 1 };
  assert.equal(parseBotAccountPolicyEntry(account({ revision: 1, items: [grant([dsh])] })), null, 'host not signed for the account');
  const host = { hostId: 'h_0123456789abcdef0123456789abcdef', displayName: 'Dev Mac', displayAlias: null, tailnetEndpoint: 'wss://dev.ts.net:3780/mobile/bot-v1', tlsSpkiSha256B64: 'A'.repeat(43), grantEpoch: 1 };
  assert.ok(parseBotAccountPolicyEntry(account({ revision: 1, items: [grant([dsh])] }, { dshHosts: [host] })));
});

test('Gateway requests carry no revisions or content fields', () => {
  const request = { nodeId: 'bn_1', botId: 'bot_1', spaceId: 'space_d', kind: 'technical', enabled: true, egress: false, expectedRevision: 0,
    resources: [{ resourceType: 'knowledge-library', resourceId: 'lib_d', provider: 'obsidian', actions: ['read'] }] };
  assert.ok(parsePlatformBotSpacePolicyRequest(request));
  assert.equal(parsePlatformBotSpacePolicyRequest({ ...request, resources: [{ ...request.resources[0], revision: 9 }] }), null);
  assert.equal(parsePlatformBotSpacePolicyRequest({ ...request, title: 'ZQXSECRET' }), null);
});

test('memory entries keep level-specific fields exact', () => {
  const entry = { memoryId: 'm_1', level: 'unclassified', legacyLevel: 'bot', category: 'fact', content: 'x', pinned: false, locked: false, createdAt: 1, updatedAt: 1 };
  assert.ok(parseBotSpaceMemoryListResponse({ items: [entry], total: 1 }));
  assert.equal(parseBotSpaceMemoryListResponse({ items: [{ ...entry, spaceId: 'space_d' }], total: 1 }), null);
  assert.equal(parseBotSpaceMemoryListResponse({ items: [{ ...entry, level: 'global' }], total: 1 }), null, 'global needs evidence');
});
