/**
 * P5 fixed-version task file references (design 07): optional default-off negotiation,
 * `bot/task/file/attach/preview` + `bot/task/file/attach`, `bot/task/send.fileReferenceIds`
 * input selection, Bridge `task/input/chunk` receipts, and the issued/verified/consumed split.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as p from '../src/index.ts';

const DIGEST = 'a'.repeat(64);
const SPACE = `space_${'a'.repeat(32)}`;
const HOST = `h_${'1'.repeat(32)}`;
const SESSION = 'sess_1';
const CONFIRMATION = 'cf_1';

function baseContext(extra = {}) {
  return {
    schemaVersion: 1, protocolVersion: p.BOT_PROTOCOL_VERSION, nodeId: `bn_${'1'.repeat(32)}`, botId: 'bot_1',
    accountId: `acc_${'A'.repeat(22)}`, registrationId: `reg_${'A'.repeat(22)}`, deviceId: `d_${'2'.repeat(32)}`,
    leaseId: `lease_${'A'.repeat(22)}`, bindingId: `bb_${'d'.repeat(32)}`, threadId: 'main:bot_1:acc_1',
    negotiatedCaps: [p.BOT_CAP_CORE], limits: {
      maxFrameBytes: p.BOT_DEFAULT_LIMITS.maxFrameBytes, maxAttachmentBytes: p.BOT_DEFAULT_LIMITS.maxAttachmentBytes,
      maxAttachmentChunkBytes: p.BOT_DEFAULT_LIMITS.maxAttachmentChunkBytes,
      maxDeliverableChunkBytes: p.BOT_DEFAULT_LIMITS.maxDeliverableChunkBytes, confirmationTtlMs: p.BOT_DEFAULT_LIMITS.confirmationTtlMs,
    },
    authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 }, policyRevision: 1,
    leaseExpiresAt: 2000, policyExpiresAt: 2000, selectedModel: 'mock/a', modelCatalog: ['mock/a'], capabilityPacks: ['core'],
    activeTurn: null, pendingConfirmations: [], ...extra,
  };
}

const TASK_CAPS = [
  p.BOT_CAP_CORE, p.BOT_CAP_DSH_DISPATCH, p.BOT_CAP_MANAGED_SKILLS, p.BOT_CAP_TASKS,
  p.BOT_CAP_TASKS_VIEW, p.BOT_CAP_TASK_FILES, p.BOT_CAP_TASK_FILE_REFS,
];

function refsContext(extra = {}) {
  return baseContext({
    negotiatedCaps: TASK_CAPS, dshDispatch: true, managedSkillSpaceId: SPACE,
    tasks: true, tasksView: true, taskFiles: true, taskFileRefs: true, ...extra,
  });
}

function taskView(extra = {}) {
  return {
    taskId: 'task_1', originThreadId: 'thr_main', spaceId: SPACE, revision: 1, bindingRevision: 2, lastSeq: 1,
    state: 'authorized', recordState: 'created', title: 'target',
    target: { hostId: HOST, projectId: 'p', versionFamily: '4', workspaceId: 'w', sessionId: SESSION, title: 'target' },
    actions: ['discuss', 'inspect'], deniedActions: [], contextId: 'ctx', contextDigest: DIGEST, contextRevision: 1,
    needsVerification: false, canExecute: true, canReconcileStatus: false,
    updatedAt: 1, syncedAt: 1, expiresAt: 1000, ...extra,
  };
}

function preview(extra = {}) {
  return {
    snapshotId: 'fs_1', digest: DIGEST, bytes: 3, name: 'design.md', mime: 'text/markdown',
    sourceTaskId: 'task_src', destinationTaskId: 'task_1', destinationBindingRevision: 2, spaceId: SPACE, ...extra,
  };
}

function previewResponse(extra = {}) {
  return {
    confirmationId: CONFIRMATION, confirmationDigest: 'b'.repeat(64), expiresAt: 500,
    preview: preview(), ...extra,
  };
}

function reference(extra = {}) {
  return {
    referenceId: 'fr_1', snapshotId: 'fs_1', digest: DIGEST, bytes: 3, name: 'design.md', mime: 'text/markdown',
    sourceTaskId: 'task_src', destinationTaskId: 'task_1', destinationBindingRevision: 2,
    state: 'issued', createdAt: 1, expiresAt: 1000, updatedAt: 1, revision: 1, ...extra,
  };
}

const verified = (extra = {}) => reference({ state: 'verified', attachmentRef: 'ia_1', ...extra });
const consumed = (extra = {}) => reference({
  state: 'consumed', attachmentRef: 'ia_1', consumedAt: 9, consumedCommandId: 'cmd_1', consumedRequestId: 'req_1', ...extra,
});
const b64 = text => Buffer.from(text, 'utf8').toString('base64');

test('taskFileRefs marker is optional and requires its own capability plus taskFiles/tasksView', () => {
  const ok = refsContext();
  assert.equal(p.parseBotContextV1(ok)?.taskFileRefs, true);

  // Old sessions and taskFiles-only sessions never gain the new marker/ability.
  const oldCaps = TASK_CAPS.filter(c => c !== p.BOT_CAP_TASK_FILE_REFS);
  const { taskFileRefs: _taskFileRefs, ...oldFiles } = refsContext({ negotiatedCaps: oldCaps });
  assert.equal(p.parseBotContextV1(oldFiles)?.taskFileRefs, undefined);
  assert.ok(p.parseBotContextV1(oldFiles));
  for (const patch of [
    { taskFileRefs: false },
    { taskFileRefs: true, negotiatedCaps: oldCaps },
    { taskFileRefs: true, taskFiles: undefined },
    { taskFileRefs: true, taskFiles: false },
    { taskFileRefs: true, tasksView: undefined },
    { taskFileRefs: true, tasks: undefined },
    { taskFileRefs: true, dshDispatch: undefined },
    { taskFileRefs: true, managedSkillSpaceId: undefined },
  ]) {
    assert.equal(p.parseBotContextV1({ ...refsContext(), ...patch }), null, JSON.stringify(patch));
  }
});

test('reference methods stay out of old read/file/execute families and never add execution authority', () => {
  assert.deepEqual(p.TASK_FILE_RPC_METHODS, [
    'bot/task/file/list', 'bot/task/file/exports', 'bot/task/file/snapshot', 'bot/task/file/read', 'bot/task/file/change',
  ]);
  assert.deepEqual(p.TASK_FILE_REFERENCE_RPC_METHODS, ['bot/task/file/attach/preview', 'bot/task/file/attach']);
  assert.deepEqual([...p.BOT_TASK_ACTIONS], ['discuss', 'inspect', 'test', 'writeCode', 'publishMR']);
  for (const method of p.TASK_FILE_REFERENCE_RPC_METHODS) {
    assert.ok(p.isTaskRpcMethod(method));
    assert.ok(p.isTaskFileReferenceRpcMethod(method));
    assert.equal(p.isTaskFileRpcMethod(method), false);
    assert.equal(p.isTaskViewRpcMethod(method), false);
    assert.equal(p.isTaskExecuteRpcMethod(method), false);
  }
  for (const method of p.TASK_FILE_RPC_METHODS) assert.equal(p.isTaskFileReferenceRpcMethod(method), false);
});

test('reference RPC args bind digest/task/revision/confirmation and reject paths, identities and space fields', () => {
  const t = 'thr_main';
  const previewArgs = { threadId: t, snapshotId: 'fs_1', digest: DIGEST, destinationTaskId: 'task_1', destinationBindingRevision: 2 };
  assert.ok(p.checkTaskArgs('bot/task/file/attach/preview', previewArgs));
  const attachArgs = { ...previewArgs, confirmationId: CONFIRMATION };
  assert.ok(p.checkTaskArgs('bot/task/file/attach', attachArgs));

  for (const [method, args] of [['bot/task/file/attach/preview', previewArgs], ['bot/task/file/attach', attachArgs]]) {
    for (const patch of [
      { path: '/etc/passwd' }, { destinationSessionId: SESSION }, { spaceId: SPACE }, { accountId: 'acc_x' },
      { botId: 'bot_x' }, { deviceId: 'dev_x' }, { destinationBindingRevision: 0 },
      { destinationBindingRevision: '2' }, { destinationBindingRevision: 1.5 },
      { digest: DIGEST.toUpperCase() }, { digest: 'a'.repeat(63) }, { snapshotId: '../fs_1' },
      { destinationTaskId: 'task/../1' },
    ]) assert.equal(p.checkTaskArgs(method, { ...args, ...patch }), false, `${method} ${JSON.stringify(patch)}`);
    const { snapshotId: _s, ...noSnapshot } = args;
    assert.equal(p.checkTaskArgs(method, noSnapshot), false);
    const { digest: _d, ...noDigest } = args;
    assert.equal(p.checkTaskArgs(method, noDigest), false);
  }
  assert.equal(p.checkTaskArgs('bot/task/file/attach', previewArgs), false);
  assert.equal(p.checkTaskArgs('bot/task/file/attach/preview', attachArgs), false);
  for (const confirmationId of ['', 'cf 1', 'cf/1', 'a'.repeat(257)]) {
    assert.equal(p.checkTaskArgs('bot/task/file/attach', { ...attachArgs, confirmationId }), false, confirmationId);
  }
  assert.ok(p.checkTaskArgs('bot/task/file/attach', { ...attachArgs, confirmationId: 'a'.repeat(256) }));
  assert.equal(p.checkTaskArgs('bot/task/file/attach/preview', { ...previewArgs, threadId: 'group:x' }), false);
});

test('bot/task/send keeps the old frame and carries optional bounded fileReferenceIds only when negotiated', () => {
  const t = 'thr_main';
  assert.ok(p.checkTaskArgs('bot/task/send', { threadId: t, taskId: 'task_1' }));
  assert.ok(p.checkTaskArgs('bot/task/send', { threadId: t, taskId: 'task_1', fileReferenceIds: ['fr_1'] }));
  assert.ok(p.checkTaskArgs('bot/task/send', {
    threadId: t, taskId: 'task_1', fileReferenceIds: ['fr_1', 'fr_2'],
  }));
  for (const fileReferenceIds of [
    [], ['fr_1', 'fr_1'], ['fr/1'], ['a'.repeat(257)],
    Array.from({ length: p.BOT_TASK_FILE_REFERENCE_MAX_PER_INPUT + 1 }, (_, i) => `fr_${i}`),
    ['fr_1', '../x'],
  ]) {
    assert.equal(p.checkTaskArgs('bot/task/send', { threadId: t, taskId: 'task_1', fileReferenceIds }), false,
      JSON.stringify(fileReferenceIds).slice(0, 80));
  }
});

test('preview responses bind exact source digest, target revision, space and short confirmation', () => {
  assert.deepEqual(p.parseBotTaskFileAttachPreviewResponse(previewResponse()), previewResponse());
  for (const patch of [
    { confirmationId: '' }, { confirmationId: 'cf/1' }, { confirmationId: 'a'.repeat(257) },
    { confirmationDigest: 'b'.repeat(63) }, { expiresAt: -1 }, { expiresAt: 1.5 },
    { preview: preview({ path: '/x' }) }, { preview: preview({ name: 'a/b.md' }) },
    { preview: preview({ name: '..' }) }, { preview: preview({ mime: 'text' }) },
    { preview: preview({ bytes: p.BOT_TASK_EXPORT_MAX_BYTES + 1 }) },
    { preview: preview({ destinationBindingRevision: 0 }) }, { preview: preview({ spaceId: 'space/../x' }) },
    { preview: preview({ digest: 'z'.repeat(64) }) }, { extra: true },
  ]) {
    assert.equal(p.parseBotTaskFileAttachPreviewResponse({ ...previewResponse(), ...patch }), null, JSON.stringify(patch));
  }
});

test('reference view separates issued/staging from verified bytes and consumed task input', () => {
  assert.deepEqual(p.parseBotTaskFileReferenceView(reference()), reference());
  assert.deepEqual(p.parseBotTaskFileReferenceView(verified()), verified());
  assert.deepEqual(p.parseBotTaskFileReferenceView(consumed()), consumed());
  assert.deepEqual(p.parseBotTaskFileReferenceView(reference({ state: 'staging' })), reference({ state: 'staging' }));
  assert.deepEqual(p.parseBotTaskFileReferenceView(reference({ state: 'failed', reason: 'digest_mismatch' })),
    reference({ state: 'failed', reason: 'digest_mismatch' }));
  assert.deepEqual(p.parseBotTaskFileReferenceView(reference({ state: 'revoked', reason: 'revoked' })),
    reference({ state: 'revoked', reason: 'revoked' }));
  assert.deepEqual(p.parseBotTaskFileReferenceView(reference({ state: 'expired', reason: 'expired' })),
    reference({ state: 'expired', reason: 'expired' }));
  assert.deepEqual(p.parseBotTaskFileAttachResponse({ reference: reference() }), { reference: reference() });

  for (const patch of [
    // attachmentRef appears only after verified bytes are present.
    { state: 'issued', attachmentRef: 'ia_1' }, { state: 'staging', attachmentRef: 'ia_1' },
    { state: 'verified' }, { state: 'consumed' },
    // verified bytes alone are not actual task-input consumption.
    { state: 'verified', consumedAt: 9 }, { state: 'verified', consumedCommandId: 'cmd_1' },
    { state: 'verified', consumedRequestId: 'req_1' },
    // consumed needs the target command/request that admitted it, and a verified attachment.
    { state: 'consumed', attachmentRef: 'ia_1' },
    { state: 'consumed', attachmentRef: 'ia_1', consumedAt: 9 },
    { state: 'consumed', attachmentRef: 'ia_1', consumedAt: 9, consumedCommandId: 'cmd_1' },
    { state: 'consumed', attachmentRef: 'ia_1', consumedAt: -1, consumedCommandId: 'cmd_1', consumedRequestId: 'req_1' },
    { state: 'consumed', attachmentRef: 'ia/1', consumedAt: 9, consumedCommandId: 'cmd_1', consumedRequestId: 'req_1' },
    // failures carry a reason; success states never do.
    { state: 'issued', reason: 'expired' }, { state: 'verified', reason: 'digest_mismatch' },
    { state: 'failed', reason: 'unknown' }, { state: 'failed', path: '/x' },
    // bounded identity/space/digest/size/path fields.
    { referenceId: 'fr/1' }, { snapshotId: 'fs_1', digest: 'A'.repeat(64) },
    { name: 'a/b.md' }, { name: '..' }, { bytes: p.BOT_TASK_EXPORT_MAX_BYTES + 1 },
    { bytes: -1 }, { destinationBindingRevision: 0 }, { mime: 'text' },
    { state: 'queued' }, { revision: 0 }, { expiresAt: -1 }, { extra: true },
  ]) {
    assert.equal(p.parseBotTaskFileReferenceView({ ...reference(), ...patch }), null, JSON.stringify(patch));
  }
});

test('bot/task/get accepts legacy shape and negotiated fileReferences with per-task identity', () => {
  const legacy = { task: taskView(), commands: [], pendingHints: [], files: [], syncedAt: 1 };
  assert.deepEqual(p.parseBotTaskGetResponse(legacy), legacy);
  const negotiated = { ...legacy, fileReferences: [reference(), verified({ referenceId: 'fr_2' })] };
  assert.deepEqual(p.parseBotTaskGetResponse(negotiated), negotiated);
  const otherTask = reference({ referenceId: 'fr_2', destinationTaskId: 'task_2' });
  assert.equal(p.parseBotTaskGetResponse({ ...legacy, fileReferences: [reference(), otherTask] }), null);
  assert.equal(p.parseBotTaskGetResponse({ ...legacy, fileReferences: [reference(), reference()] }), null);
  assert.equal(p.parseBotTaskGetResponse({ ...legacy, fileReferences: new Array(101).fill(reference()) }), null);
  assert.equal(p.parseBotTaskGetResponse({ ...legacy, fileReferences: [reference({ state: 'issued', attachmentRef: 'ia_1' })] }), null);
});

test('unbound new targets degrade explicitly; bound reused targets supply the binding revision', () => {
  assert.deepEqual(p.resolveBotTaskFileReferenceTarget(taskView(), 100), {
    attachable: true, destinationTaskId: 'task_1', destinationBindingRevision: 2, destinationSessionId: SESSION,
  });
  // A confirmed task with an existing DSH session is bound before its first message.
  assert.equal(p.resolveBotTaskFileReferenceTarget(taskView({ recordState: 'authorized', state: 'authorized' }), 100).attachable, true);
  // An unconfirmed preview is not yet a binding even when the target session already exists.
  assert.deepEqual(p.resolveBotTaskFileReferenceTarget(taskView({ recordState: 'confirming', state: 'confirming' }), 100),
    { attachable: false, reason: 'unconfirmed' });
  assert.deepEqual(p.resolveBotTaskFileReferenceTarget(taskView({ recordState: 'review-required', state: 'review_required' }), 100),
    { attachable: false, reason: 'unconfirmed' });
  const unbound = taskView({ target: { hostId: HOST, projectId: 'p', versionFamily: '4', workspaceId: 'w', title: 'new' } });
  assert.deepEqual(p.resolveBotTaskFileReferenceTarget(unbound, 100), { attachable: false, reason: 'unbound' });
  assert.deepEqual(p.resolveBotTaskFileReferenceTarget(taskView({ recordState: 'detached', state: 'detached' }), 100),
    { attachable: false, reason: 'detached' });
  assert.deepEqual(p.resolveBotTaskFileReferenceTarget(taskView({ recordState: 'denied', state: 'denied' }), 100),
    { attachable: false, reason: 'denied' });
  assert.deepEqual(p.resolveBotTaskFileReferenceTarget(taskView({ state: 'expired' }), 100),
    { attachable: false, reason: 'expired' });
  assert.deepEqual(p.resolveBotTaskFileReferenceTarget(taskView({ expiresAt: 100 }), 100),
    { attachable: false, reason: 'expired' });
});

test('Bridge task/input/chunk is a non-read method with an explicit optional-registration fallback', () => {
  assert.deepEqual(p.BOT_TASK_READ_METHODS, ['task/pending', 'task/export/list', 'task/export/chunk']);
  assert.deepEqual(p.BOT_TASK_INPUT_METHODS, ['task/input/chunk']);
  assert.ok(p.BOT_TASK_METHODS.includes('task/input/chunk'));
  assert.ok(p.isBotTaskInputMethod('task/input/chunk'));
  assert.equal(p.isBotTaskInputMethod('task/export/chunk'), false);
  assert.equal(p.isBotTaskReadMethod('task/input/chunk'), false);
  assert.equal(p.isBotTaskReadMethod('task/export/chunk'), true);
  // Registration fallback may drop all optional methods on an old Gateway; the read allow-list stays unchanged.
  assert.ok(p.BOT_TASK_OPTIONAL_METHODS.includes('task/input/chunk'));
  assert.ok(p.BOT_TASK_OPTIONAL_METHODS.includes('task/pending'));
  assert.equal(p.isBotTaskReadMethod('task/input/chunk'), false);
  assert.ok(p.isBotTaskCapabilities([...p.BOT_TASK_READ_METHODS, 'task/input/chunk']));
  assert.ok(p.isBotTaskCapabilities(p.BOT_TASK_READ_METHODS));
  assert.equal(p.isBotTaskCapabilities(['task/input/chunk', 'task/input/chunk']), false);
});

test('task/input/chunk request validates identity/digest/bytes/offset/base64 and rejects paths', () => {
  const req = {
    taskId: 'task_1', bindingRevision: 2, referenceId: 'fr_1', digest: DIGEST, bytes: 3, offset: 0, data: b64('abc'),
  };
  const overMax = Buffer.alloc(p.BOT_TASK_EXPORT_CHUNK_BYTES + 1, 1).toString('base64');
  assert.deepEqual(p.parseBotTaskInputChunkRequest(req), req);
  const partial = { ...req, bytes: 6, data: b64('abc'), offset: 0 };
  assert.deepEqual(p.parseBotTaskInputChunkRequest(partial), partial);
  for (const patch of [
    { path: '/tmp/x' }, { sessionId: 's' }, { data: '' }, { data: 'not base64!' },
    { offset: -1 }, { offset: 3 }, { bytes: 0 }, { bytes: p.BOT_TASK_EXPORT_MAX_BYTES + 1 },
    { offset: 2, bytes: 3 }, { bindingRevision: 0 }, { bindingRevision: 1.5 },
    { digest: DIGEST.toUpperCase() }, { referenceId: 'fr/1' }, { taskId: '' },
    { bytes: p.BOT_TASK_EXPORT_MAX_BYTES + 1 },
  ]) {
    assert.equal(p.parseBotTaskInputChunkRequest({ ...req, ...patch }), null, JSON.stringify(patch).slice(0, 80));
  }
  // Exactly the chunk limit is accepted; one byte more is refused.
  const maxData = Buffer.alloc(p.BOT_TASK_EXPORT_CHUNK_BYTES, 1).toString('base64');
  assert.ok(p.parseBotTaskInputChunkRequest({
    ...req, bytes: p.BOT_TASK_EXPORT_CHUNK_BYTES, data: maxData,
  }));
  assert.equal(p.parseBotTaskInputChunkRequest({
    ...req, bytes: p.BOT_TASK_EXPORT_CHUNK_BYTES + 1, data: overMax,
  }), null);
});

test('task/input/chunk receipts expose attachmentRef only with a verified full-file result', () => {
  assert.deepEqual(p.parseBotTaskInputChunkResponse({ nextOffset: 3, verified: false }), { nextOffset: 3, verified: false });
  assert.deepEqual(p.parseBotTaskInputChunkResponse({ nextOffset: 6, verified: true, attachmentRef: 'ia_1' }),
    { nextOffset: 6, verified: true, attachmentRef: 'ia_1' });
  for (const patch of [
    { verified: true }, { verified: false, attachmentRef: 'ia_1' }, { nextOffset: -1 },
    { nextOffset: p.BOT_TASK_EXPORT_MAX_BYTES + 1 }, { verified: 'true' },
    { nextOffset: 6, verified: true, attachmentRef: 'ia/1' },
    { nextOffset: 6, verified: true, attachmentRef: 'a'.repeat(257) },
    { nextOffset: 6, verified: true, attachmentRef: 'ia_1', path: '/x' },
  ]) {
    assert.equal(p.parseBotTaskInputChunkResponse({ nextOffset: 3, verified: false, ...patch }), null,
      JSON.stringify(patch).slice(0, 80));
  }
});

test('target task input attachments carry only verified opaque metadata, bounded and path-free', () => {
  const attachment = {
    referenceId: 'fr_1', attachmentRef: 'ia_1', digest: DIGEST, bytes: 3, name: 'design.md', mime: 'text/markdown',
  };
  assert.deepEqual(p.parseBotTaskInputAttachments([attachment]), [attachment]);
  const second = { ...attachment, referenceId: 'fr_2', attachmentRef: 'ia_2' };
  assert.equal(p.parseBotTaskInputAttachments([attachment, second])?.length, 2);
  for (const value of [
    [], [attachment, attachment], [attachment, { ...second, attachmentRef: 'ia_1' }],
    new Array(p.BOT_TASK_FILE_REFERENCE_MAX_PER_INPUT + 1).fill(null)
      .map((_, i) => ({ ...attachment, referenceId: `fr_${i}`, attachmentRef: `ia_${i}` })),
  ]) {
    assert.equal(p.parseBotTaskInputAttachments(value), null, JSON.stringify(value).slice(0, 80));
  }
  for (const patch of [
    { path: '/x' }, { name: 'a/b.md' }, { name: '..' }, { mime: 'text' },
    { digest: DIGEST.toUpperCase() }, { bytes: -1 }, { bytes: p.BOT_TASK_EXPORT_MAX_BYTES + 1 },
    { referenceId: 'fr/1' }, { attachmentRef: 'ia/1' }, { extra: true },
  ]) {
    assert.equal(p.parseBotTaskInputAttachments([{ ...attachment, ...patch }]), null, JSON.stringify(patch));
  }
});

test('old read/export wire frames still parse and the new optional method needs no new read cap', () => {
  // Existing export list/chunk parsers keep their exact shapes and limits.
  const list = {
    taskId: 'task_1', sessionId: 's3', truncated: false,
    items: [{ source: { seq: 1, index: 0 }, sourceVersion: 'v1', name: 'design.md', bytes: 3, mime: 'text/markdown', eligible: true }],
  };
  assert.ok(p.parseBotTaskExportListResponse(list));
  const chunk = {
    source: { seq: 1, index: 0 }, sourceVersion: 'v1', offset: 0, length: 3, bytes: 3,
    data: b64('abc'), eof: true, digest: DIGEST,
  };
  assert.ok(p.parseBotTaskExportChunkResponse(chunk));
  // Legacy zero-length export windows remain accepted by the old parser path.
  assert.ok(p.parseBotTaskExportChunkResponse({ ...chunk, offset: 0, length: 0, bytes: 0, data: '', eof: true }));
  // The new input receipt does not share the export parser's source fields or digest shape.
  assert.equal(p.parseBotTaskExportChunkResponse({ nextOffset: 3, verified: true, attachmentRef: 'ia_1' }), null);
  assert.equal(p.parseBotTaskInputChunkResponse(chunk), null);
});
