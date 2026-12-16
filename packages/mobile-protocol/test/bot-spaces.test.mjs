import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BOT_CAP_SPACES,
  BOT_ERROR_DEFINITIONS,
  BOT_RPC_METHODS,
  BOT_SPACE_CLASSIFY_MAX_IDS,
  BOT_SPACE_LABEL_MAX,
  BOT_SPACE_RPC_METHODS,
  BOT_SPACE_TRANSFER_EXCERPT_MAX,
  BOT_SPACE_TRANSFER_MAX_REFS,
  BOT_SPACE_TRANSFER_PREVIEW_MAX_BYTES,
  BOT_SPACE_TRANSFER_TITLE_MAX,
  isBotRpcMethod,
  isBotSpaceRpcMethod,
  parseBotSpaceConfigureArgs,
  parseBotSpaceConfigureResponse,
  parseBotSpaceListArgs,
  parseBotSpaceListResponse,
  parseBotSpaceMemoryClassifyArgs,
  parseBotSpaceMemoryClassifyResponse,
  parseBotSpaceResolveArgs,
  parseBotSpaceResolveResponse,
  parseBotSpaceTransferConfirmArgs,
  parseBotSpaceTransferConfirmResponse,
  parseBotSpaceTransferPrepareArgs,
  parseBotSpaceTransferPrepareResponse,
} from '../lib/index.js';

const T = 'thread_p7';
const DIGEST = 'a'.repeat(64);
const prepare = () => ({
  threadId: T,
  sourceRefs: [{ messageId: 'msg_1', excerpt: '先看日志' }, { messageId: 'msg_2' }],
  toSpaceId: 'space_personal',
  targetRef: { libraryId: 'lib_personal', rootRef: 'root-a' },
});
const preview = () => ({
  transferId: 'xfr_1',
  preview: {
    fromSpaceId: 'space_dev', toSpaceId: 'space_personal',
    targetRef: { libraryId: 'lib_personal', rootRef: 'root-a' },
    title: 'Transferred note', text: '先看日志\n\n再看配置', bytes: 40,
  },
  digest: DIGEST,
  expiresAt: 1_700_000_000_000,
});

/** Every invalid variant of a valid frame must be rejected. */
function rejectsAll(parse, valid, variants) {
  assert.ok(parse(valid), 'valid frame accepted');
  for (const [name, mutate] of Object.entries(variants)) {
    const frame = structuredClone(valid);
    const next = mutate(frame) ?? frame;
    assert.equal(parse(next), null, name);
  }
}

test('capability and method list join the shared table and reuse existing error codes', () => {
  assert.equal(BOT_CAP_SPACES, 'bot/v1/spaces');
  assert.deepEqual([...BOT_SPACE_RPC_METHODS], [
    'bot/space/list', 'bot/space/configure', 'bot/space/resolve',
    'bot/space/transfer/prepare', 'bot/space/transfer/confirm', 'bot/space/memory/classify',
    'bot/space/memory/list', 'bot/space/memory/undo', 'bot/space/memory/delete',
  ]);
  for (const method of BOT_SPACE_RPC_METHODS) {
    assert.equal(isBotSpaceRpcMethod(method), true);
    // Wired to the transport since the B cross-end round; capability gating happens on the node.
    assert.equal(BOT_RPC_METHODS.includes(method), true);
    assert.equal(isBotRpcMethod(method), true);
  }
  assert.equal(isBotSpaceRpcMethod('bot/space/delete'), false);
  assert.equal(isBotSpaceRpcMethod(1), false);
  assert.ok(BOT_ERROR_DEFINITIONS['permission/denied']);
  assert.ok(BOT_ERROR_DEFINITIONS['protocol/args-invalid']);
  assert.equal(Object.keys(BOT_ERROR_DEFINITIONS).some(code => code.startsWith('space/')), false);
});

test('list and configure frames are exact; configure carries a label only', () => {
  rejectsAll(parseBotSpaceListArgs, { threadId: T }, {
    missing: f => { delete f.threadId; },
    unknown: f => { f.spaceId = 'x'; },
    group: f => { f.threadId = 'group:abc'; },
    wrongType: f => { f.threadId = 7; },
    oversize: f => { f.threadId = 'x'.repeat(257); },
    notObject: () => [T],
  });
  const item = { spaceId: 'space_dev', kind: 'technical', revision: 2, egress: true, labelRevision: 0 };
  assert.ok(parseBotSpaceListResponse({ items: [] }));
  rejectsAll(parseBotSpaceListResponse, { items: [item, { ...item, spaceId: 'space_p', kind: 'personal', egress: false, label: '个人', labelRevision: 1 }] }, {
    duplicate: f => { f.items[1].spaceId = 'space_dev'; },
    kind: f => { f.items[0].kind = 'global'; },
    labelWithoutRevision: f => { f.items[0].label = 'x'; },
    revisionWithoutLabel: f => { f.items[0].labelRevision = 3; },
    zeroRevision: f => { f.items[0].revision = 0; },
    unknown: f => { f.items[0].bindings = []; },
    tooMany: f => { f.items = Array.from({ length: 65 }, (_, i) => ({ ...item, spaceId: `s${i}` })); },
  });
  const configure = { threadId: T, spaceId: 'space_dev', label: 'Kingeye 研发', expectedRevision: 0 };
  rejectsAll(parseBotSpaceConfigureArgs, configure, {
    kind: f => { f.kind = 'personal'; },
    bindings: f => { f.bindings = ['lib_1']; },
    egress: f => { f.egress = true; },
    labelLong: f => { f.label = 'x'.repeat(BOT_SPACE_LABEL_MAX + 1); },
    labelEmpty: f => { f.label = ''; },
    labelPadded: f => { f.label = ' x'; },
    labelControl: f => { f.label = 'a\nb'; },
    negativeRevision: f => { f.expectedRevision = -1; },
    floatRevision: f => { f.expectedRevision = 1.5; },
    missingRevision: f => { delete f.expectedRevision; },
  });
  assert.ok(parseBotSpaceConfigureArgs({ ...configure, label: 'x'.repeat(BOT_SPACE_LABEL_MAX) }));
  assert.ok(parseBotSpaceConfigureResponse({ spaceId: 'space_dev', revision: 1 }));
  assert.equal(parseBotSpaceConfigureResponse({ spaceId: 'space_dev', revision: 0 }), null);
});

test('resolve frames: optional explicit target and mode-dependent result fields', () => {
  assert.ok(parseBotSpaceResolveArgs({ threadId: T, messageId: 'm1' }));
  rejectsAll(parseBotSpaceResolveArgs, { threadId: T, messageId: 'm1', explicitTarget: 'space_p' }, {
    undefinedTarget: f => { f.explicitTarget = undefined; },
    nullTarget: f => { f.explicitTarget = null; },
    unknown: f => { f.personalData = 'x'; },
    missingMessage: f => { delete f.messageId; },
    badId: f => { f.messageId = 'a b'; },
  });
  assert.ok(parseBotSpaceResolveResponse({ mode: 'primary', spaceId: 's', contextId: T }));
  assert.ok(parseBotSpaceResolveResponse({ mode: 'temporary', spaceId: 's', contextId: 'ctx_abc-_' }));
  assert.ok(parseBotSpaceResolveResponse({ mode: 'choose', choices: [{ spaceId: 's', kind: 'technical', label: 'Dev' }] }));
  assert.ok(parseBotSpaceResolveResponse({ mode: 'unassigned' }));
  assert.ok(parseBotSpaceResolveResponse({ mode: 'legacy' }));
  for (const bad of [
    { mode: 'primary', spaceId: 's' },
    { mode: 'temporary', contextId: 'c' },
    { mode: 'legacy', spaceId: 's', contextId: 'c' },
    { mode: 'unassigned', choices: [{ spaceId: 's', kind: 'technical' }] },
    { mode: 'choose', choices: [] },
    { mode: 'choose', choices: [{ spaceId: 's', kind: 'technical' }, { spaceId: 's', kind: 'business' }] },
    { mode: 'choose', choices: [{ spaceId: 's', kind: 'technical', revision: 1 }] },
    { mode: 'global' },
    { mode: 'primary', spaceId: 's', contextId: 'c', extra: true },
  ]) assert.equal(parseBotSpaceResolveResponse(bad), null, JSON.stringify(bad));
});

test('transfer prepare frames are bounded and reject unknown fields', () => {
  rejectsAll(parseBotSpaceTransferPrepareArgs, prepare(), {
    noRefs: f => { f.sourceRefs = []; },
    tooManyRefs: f => { f.sourceRefs = Array.from({ length: BOT_SPACE_TRANSFER_MAX_REFS + 1 }, (_, i) => ({ messageId: `m${i}` })); },
    duplicateRef: f => { f.sourceRefs[1].messageId = 'msg_1'; },
    refUnknown: f => { f.sourceRefs[0].content = 'full text'; },
    refAttachments: f => { f.sourceRefs[0].attachments = []; },
    excerptOversize: f => { f.sourceRefs[0].excerpt = 'x'.repeat(BOT_SPACE_TRANSFER_EXCERPT_MAX + 1); },
    excerptEmpty: f => { f.sourceRefs[0].excerpt = ''; },
    excerptNul: f => { f.sourceRefs[0].excerpt = 'a\u0000b'; },
    excerptType: f => { f.sourceRefs[0].excerpt = 1; },
    refString: f => { f.sourceRefs[0] = 'msg_1'; },
    targetUnknown: f => { f.targetRef.parentId = 'x'; },
    targetMissingRoot: f => { delete f.targetRef.rootRef; },
    targetString: f => { f.targetRef = 'root-a'; },
    fromSpace: f => { f.fromSpaceId = 'space_dev'; },
    context: f => { f.contextId = 'ctx_1'; },
    titleLong: f => { f.title = 'x'.repeat(BOT_SPACE_TRANSFER_TITLE_MAX + 1); },
    titleNewline: f => { f.title = 'a\nb'; },
    toSpaceType: f => { f.toSpaceId = ['space_personal']; },
    group: f => { f.threadId = 'group:1'; },
  });
  assert.ok(parseBotSpaceTransferPrepareArgs({ ...prepare(), title: '排查方法' }));
  assert.ok(parseBotSpaceTransferPrepareArgs({ ...prepare(), sourceRefs: [{ messageId: 'm', excerpt: 'line1\nline2\ttab' }] }));
  rejectsAll(parseBotSpaceTransferPrepareResponse, preview(), {
    digestUpper: f => { f.digest = 'A'.repeat(64); },
    digestShort: f => { f.digest = 'a'.repeat(63); },
    sameSpace: f => { f.preview.toSpaceId = 'space_dev'; },
    bytesOversize: f => { f.preview.bytes = BOT_SPACE_TRANSFER_PREVIEW_MAX_BYTES + 1; },
    bytesZero: f => { f.preview.bytes = 0; },
    textOversize: f => { f.preview.text = 'x'.repeat(BOT_SPACE_TRANSFER_PREVIEW_MAX_BYTES + 1); },
    sourceText: f => { f.preview.sourceText = 'full'; },
    attachments: f => { f.attachments = []; },
    expiresNegative: f => { f.expiresAt = -1; },
    missingPreview: f => { delete f.preview; },
  });
});

test('transfer confirm frames: decision enum, digest format, approvedRef only when approved', () => {
  const confirm = { threadId: T, transferId: 'xfr_1', digest: DIGEST, decision: 'approve' };
  for (const decision of ['approve', 'reject', 'cancel']) assert.ok(parseBotSpaceTransferConfirmArgs({ ...confirm, decision }));
  rejectsAll(parseBotSpaceTransferConfirmArgs, confirm, {
    decisionAllow: f => { f.decision = 'allow'; },
    decisionBool: f => { f.decision = true; },
    digestMissing: f => { delete f.digest; },
    digestNonHex: f => { f.digest = 'z'.repeat(64); },
    unknown: f => { f.targetRef = { libraryId: 'l', rootRef: 'r' }; },
    transferOversize: f => { f.transferId = 'x'.repeat(257); },
  });
  assert.ok(parseBotSpaceTransferConfirmResponse({ state: 'approved', approvedRef: 'apr_1' }));
  for (const state of ['rejected', 'cancelled', 'expired', 'invalidated', 'written', 'unknown', 'pending']) {
    assert.ok(parseBotSpaceTransferConfirmResponse({ state }), state);
    assert.equal(parseBotSpaceTransferConfirmResponse({ state, approvedRef: 'apr_1' }), null, `${state} + ref`);
  }
  assert.equal(parseBotSpaceTransferConfirmResponse({ state: 'approved' }), null);
  assert.equal(parseBotSpaceTransferConfirmResponse({ state: 'done' }), null);
});

test('memory classify frames: level-dependent space and evidence, bounded unique ids', () => {
  const space = { threadId: T, batchId: 'batch_1', memoryIds: ['m1', 'm2'], targetLevel: 'space', spaceId: 'space_dev' };
  const global = { threadId: T, batchId: 'batch_2', memoryIds: ['m3'], targetLevel: 'global', explicitSourceId: 'msg_9' };
  assert.ok(parseBotSpaceMemoryClassifyArgs(space));
  assert.ok(parseBotSpaceMemoryClassifyArgs(global));
  assert.equal(BOT_SPACE_CLASSIFY_MAX_IDS, 100);
  assert.ok(parseBotSpaceMemoryClassifyArgs({ ...global, explicitSourceId: undefined }) === null);
  const { explicitSourceId: _drop, ...globalNoEvidence } = global;
  assert.equal(parseBotSpaceMemoryClassifyArgs(globalNoEvidence), null, 'global requires explicit evidence');
  assert.equal(parseBotSpaceMemoryClassifyArgs({ ...global, explicitSourceId: 'a b' }), null);
  assert.ok(parseBotSpaceMemoryClassifyArgs({ ...space, memoryIds: Array.from({ length: 100 }, (_, i) => `m${i}`) }));
  rejectsAll(parseBotSpaceMemoryClassifyArgs, space, {
    noSpace: f => { delete f.spaceId; },
    evidenceOnSpace: f => { f.explicitSourceId = 'msg_1'; },
    level: f => { f.targetLevel = 'unclassified'; },
    empty: f => { f.memoryIds = []; },
    duplicate: f => { f.memoryIds = ['m1', 'm1']; },
    tooMany: f => { f.memoryIds = Array.from({ length: BOT_SPACE_CLASSIFY_MAX_IDS + 1 }, (_, i) => `m${i}`); },
    idType: f => { f.memoryIds = [1]; },
    unknown: f => { f.accountId = 'acc_other'; },
    noBatch: f => { delete f.batchId; },
  });
  assert.equal(parseBotSpaceMemoryClassifyArgs({ ...global, spaceId: 'space_dev' }), null);
  assert.ok(parseBotSpaceMemoryClassifyResponse({ revision: 3, changed: 0 }));
  assert.equal(parseBotSpaceMemoryClassifyResponse({ revision: 3, changed: -1 }), null);
  assert.equal(parseBotSpaceMemoryClassifyResponse({ revision: 3, changed: 1, items: [] }), null);
});

test('parsers snapshot input: getters, prototypes and undefined members are rejected', () => {
  const getter = { get threadId() { return T; } };
  assert.equal(parseBotSpaceListArgs(getter), null);
  assert.equal(parseBotSpaceListArgs(Object.assign(Object.create({ inherited: 1 }), { threadId: T })), null);
  assert.equal(parseBotSpaceListArgs(null), null);
  assert.equal(parseBotSpaceListArgs('x'), null);
  const parsed = parseBotSpaceTransferPrepareArgs(prepare());
  assert.notEqual(parsed, null);
  const input = prepare();
  const copy = parseBotSpaceTransferPrepareArgs(input);
  input.sourceRefs[0].excerpt = 'changed';
  assert.equal(copy.sourceRefs[0].excerpt, '先看日志');
});
