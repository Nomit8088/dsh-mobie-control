/**
 * P4-D protocol contracts: task deliverable snapshots (`bot/task/file/*`) and the
 * Bridge v2 declared-deliverable export (`task/export/list`, `task/export/chunk`).
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import * as p from '../src/index.ts';

const DIGEST = 'a'.repeat(64);

function readyFile(extra = {}) {
  return {
    snapshotId: 'fs_1', taskId: 'task_1', hostId: `h_${'1'.repeat(32)}`, name: 'design.md', bytes: 3,
    digest: DIGEST, mime: 'text/markdown', state: 'ready', pinned: false, storedAt: 10, updatedAt: 10, ...extra,
  };
}

const SPACE = `space_${'a'.repeat(32)}`;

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

test('P4-D taskFiles marker requires BOT_CAP_TASK_FILES and tasksView', () => {
  const caps = [p.BOT_CAP_CORE, p.BOT_CAP_DSH_DISPATCH, p.BOT_CAP_MANAGED_SKILLS, p.BOT_CAP_TASKS, p.BOT_CAP_TASKS_VIEW];
  const ok = baseContext({ negotiatedCaps: [...caps, p.BOT_CAP_TASK_FILES], dshDispatch: true, managedSkillSpaceId: SPACE, tasks: true, tasksView: true, taskFiles: true });
  assert.equal(p.parseBotContextV1(ok)?.taskFiles, true);
  assert.equal(p.parseBotContextV1({ ...ok, negotiatedCaps: caps }), null);
  assert.equal(p.parseBotContextV1({ ...ok, tasksView: undefined, negotiatedCaps: ok.negotiatedCaps.filter(c => c !== p.BOT_CAP_TASKS_VIEW) }), null);
  assert.equal(p.parseBotContextV1({ ...ok, taskFiles: false }), null);
});

test('P4-D bot/task/file/* args: no path parameters, bounded windows, explicit actions', () => {
  for (const m of p.TASK_FILE_RPC_METHODS) {
    assert.ok(p.isTaskRpcMethod(m));
    assert.ok(p.isTaskFileRpcMethod(m));
    assert.equal(p.isTaskViewRpcMethod(m), false);
    assert.equal(p.isTaskExecuteRpcMethod(m), false);
  }
  const t = 'thr_main';
  assert.ok(p.checkTaskArgs('bot/task/file/list', { threadId: t }));
  assert.ok(p.checkTaskArgs('bot/task/file/list', { threadId: t, taskId: 'task_1', limit: 50 }));
  assert.equal(p.checkTaskArgs('bot/task/file/list', { threadId: t, path: '/etc/passwd' }), false);
  assert.ok(p.checkTaskArgs('bot/task/file/exports', { threadId: t, taskId: 'task_1' }));
  assert.equal(p.checkTaskArgs('bot/task/file/exports', { threadId: t }), false);
  assert.ok(p.checkTaskArgs('bot/task/file/snapshot', { threadId: t, taskId: 'task_1', exportId: 'ex_1' }));
  assert.equal(p.checkTaskArgs('bot/task/file/snapshot', { threadId: t, taskId: 'task_1', exportId: '../x' }), false);
  const read = { threadId: t, snapshotId: 'fs_1', digest: DIGEST, offset: 0, length: p.BOT_TASK_FILE_CHUNK_BYTES };
  assert.ok(p.checkTaskArgs('bot/task/file/read', read));
  assert.equal(p.checkTaskArgs('bot/task/file/read', { ...read, length: p.BOT_TASK_FILE_CHUNK_BYTES + 1 }), false);
  assert.equal(p.checkTaskArgs('bot/task/file/read', { ...read, length: 0 }), false);
  assert.equal(p.checkTaskArgs('bot/task/file/read', { ...read, offset: -1 }), false);
  assert.equal(p.checkTaskArgs('bot/task/file/read', { ...read, digest: 'zz' }), false);
  for (const action of p.BOT_TASK_FILE_ACTIONS) {
    assert.ok(p.checkTaskArgs('bot/task/file/change', { threadId: t, snapshotId: 'fs_1', action }));
  }
  assert.equal(p.checkTaskArgs('bot/task/file/change', { threadId: t, snapshotId: 'fs_1', action: 'move' }), false);
});

test('P4-D file views: digest only when ready, names never paths, strict states', () => {
  assert.deepEqual(p.parseBotTaskFileView(readyFile()), readyFile());
  assert.equal(p.parseBotTaskFileView(readyFile({ digest: undefined })), null);
  const copying = readyFile({ state: 'copying', digest: undefined });
  delete copying.digest;
  assert.equal(p.parseBotTaskFileView(copying)?.state, 'copying');
  assert.equal(p.parseBotTaskFileView({ ...copying, digest: DIGEST }), null);
  assert.equal(p.parseBotTaskFileView(readyFile({ reason: 'source_changed' })), null);
  const conflict = { ...copying, snapshotId: 'fs_2', state: 'conflict', reason: 'source_changed' };
  assert.equal(p.parseBotTaskFileView(conflict)?.reason, 'source_changed');
  for (const name of ['a/b.md', 'C:\\x.md', '..', 'a\u0000.md', '']) {
    assert.equal(p.parseBotTaskFileView(readyFile({ name })), null, JSON.stringify(name));
  }
  assert.equal(p.parseBotTaskFileView(readyFile({ path: '/x' })), null);
  assert.equal(p.parseBotTaskFileView(readyFile({ state: 'queued' })), null);

  const list = p.parseBotTaskFileListResponse({ items: [readyFile(), conflict], nextCursor: 'c1', syncedAt: 5 });
  assert.equal(list?.items.length, 2);
  assert.equal(p.parseBotTaskFileListResponse({ items: [readyFile(), readyFile()], syncedAt: 5 }), null);

  // bot/task/get carries the same file views.
  const view = {
    taskId: 'task_1', originThreadId: 'thr_main', spaceId: `space_${'a'.repeat(32)}`, revision: 1, bindingRevision: 1, lastSeq: 1,
    state: 'completed', recordState: 'authorized', title: 't',
    target: { hostId: `h_${'1'.repeat(32)}`, projectId: 'p', versionFamily: '4', workspaceId: 'w', title: 't' },
    actions: ['discuss'], deniedActions: [], contextId: 'ctx', contextDigest: DIGEST, contextRevision: 1,
    needsVerification: false, canExecute: false, canReconcileStatus: false, updatedAt: 1, syncedAt: 1, expiresAt: 9,
  };
  const detail = p.parseBotTaskGetResponse({ task: view, commands: [], pendingHints: [], files: [readyFile()], syncedAt: 1 });
  assert.equal(detail?.files[0].snapshotId, 'fs_1');
});

test('P4-D exports, snapshot, read and change responses', () => {
  const exportsRes = {
    taskId: 'task_1', truncated: false, syncedAt: 1,
    items: [
      { exportId: 'ex_1', name: 'design.md', bytes: 3, mime: 'text/markdown', eligible: true },
      { exportId: 'ex_2', name: 'secrets.env', bytes: 1, eligible: false, reason: 'type_denied' },
    ],
  };
  assert.equal(p.parseBotTaskFileExportsResponse(exportsRes)?.items.length, 2);
  assert.equal(p.parseBotTaskFileExportsResponse({ ...exportsRes, items: [{ ...exportsRes.items[1], eligible: true }] }), null);
  assert.equal(p.parseBotTaskFileExportsResponse({ ...exportsRes, items: [{ ...exportsRes.items[0], reason: 'too_large' }] }), null);
  assert.equal(p.parseBotTaskFileSnapshotResponse({ file: readyFile() })?.file.state, 'ready');

  const data = Buffer.from('abc').toString('base64');
  const read = { snapshotId: 'fs_1', digest: DIGEST, offset: 0, length: 3, bytes: 3, data, eof: true };
  assert.deepEqual(p.parseBotTaskFileReadResponse(read), read);
  assert.equal(p.parseBotTaskFileReadResponse({ ...read, eof: false }), null);
  assert.equal(p.parseBotTaskFileReadResponse({ ...read, length: 2 }), null);
  assert.equal(p.parseBotTaskFileReadResponse({ ...read, data: 'abc' }), null);
  assert.equal(p.parseBotTaskFileReadResponse({ ...read, offset: 1 }), null);

  assert.equal(p.parseBotTaskFileChangeResponse({ snapshotId: 'fs_1', state: 'deleted', pinned: false, revision: 2 })?.state, 'deleted');
  assert.equal(p.parseBotTaskFileChangeResponse({ snapshotId: 'fs_1', state: 'gone', pinned: false, revision: 2 }), null);
});

test('P4-D Bridge export wire: eligibility invariants, chunk digest on eof, read-only methods', () => {
  for (const m of ['task/export/list', 'task/export/chunk', 'task/pending']) {
    assert.ok(p.BOT_TASK_METHODS.includes(m));
    assert.ok(p.isBotTaskReadMethod(m));
  }
  assert.equal(p.isBotTaskReadMethod('task/submit'), false);
  assert.equal(p.isBotTaskExportSensitivePath('/w/.ssh/notes.md'), true);
  assert.equal(p.isBotTaskExportSensitivePath('C:\\w\\.git\\HEAD.md'), true);
  assert.equal(p.isBotTaskExportSensitivePath('/w/docs/design.md'), false);
  assert.deepEqual(p.classifyBotTaskExportName('tokenizer.md'), { mime: 'text/markdown' });
  assert.ok(p.isBotTaskCapabilities(['task/discover', 'task/export/list', 'task/export/chunk']));

  assert.deepEqual(p.classifyBotTaskExportName('Design.MD'), { mime: 'text/markdown' });
  for (const bad of ['.env', '.env.local', 'id_rsa', 'server.pem', 'a.key', 'run.sh', 'noext', 'credentials.json', 'secrets.json', 'token.txt', 'service-account-prod.json', 'kubeconfig.yaml', '.git-credentials']) {
    assert.deepEqual(p.classifyBotTaskExportName(bad), { reason: 'type_denied' }, bad);
  }

  const list = {
    taskId: 'task_1', sessionId: 's3', truncated: false,
    items: [
      { source: { seq: 42, index: 0 }, sourceVersion: 'v1', name: 'design.md', bytes: 3, mime: 'text/markdown', eligible: true },
      { source: { seq: 42, index: 1 }, name: 'secrets.env', bytes: 20, eligible: false, reason: 'type_denied' },
    ],
  };
  assert.equal(p.parseBotTaskExportListResponse(list)?.items.length, 2);
  const eligibleNoVersion = { ...list.items[0] };
  delete eligibleNoVersion.sourceVersion;
  assert.equal(p.parseBotTaskExportListResponse({ ...list, items: [eligibleNoVersion] }), null);
  assert.equal(p.parseBotTaskExportListResponse({ ...list, items: [{ ...list.items[0], bytes: p.BOT_TASK_EXPORT_MAX_BYTES + 1 }] }), null);
  assert.equal(p.parseBotTaskExportListResponse({ ...list, items: [{ ...list.items[0], name: 'docs/design.md' }] }), null);
  assert.equal(p.parseBotTaskExportListResponse({ ...list, items: [{ ...list.items[0], path: '/w/design.md' }] }), null);
  assert.equal(p.parseBotTaskExportListResponse({ ...list, items: [list.items[0], list.items[0]] }), null);

  const bytes = Buffer.from('abc');
  const digest = createHash('sha256').update(bytes).digest('hex');
  const chunk = { source: { seq: 42, index: 0 }, sourceVersion: 'v1', offset: 0, length: 3, bytes: 3, data: bytes.toString('base64'), eof: true, digest };
  assert.deepEqual(p.parseBotTaskExportChunkResponse(chunk), chunk);
  const noDigest = { ...chunk };
  delete noDigest.digest;
  assert.equal(p.parseBotTaskExportChunkResponse(noDigest), null);
  const mid = { ...chunk, length: 2, data: bytes.subarray(0, 2).toString('base64'), eof: false };
  delete mid.digest;
  assert.ok(p.parseBotTaskExportChunkResponse(mid));
  assert.equal(p.parseBotTaskExportChunkResponse({ ...mid, digest }), null);
  assert.equal(p.parseBotTaskExportChunkResponse({ ...chunk, length: p.BOT_TASK_EXPORT_CHUNK_BYTES + 1 }), null);
});
