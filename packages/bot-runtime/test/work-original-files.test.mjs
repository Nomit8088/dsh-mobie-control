import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDshOriginalFilesArgs, parseDshOriginalFilesReply } from '@dsh-mobile/protocol';
import { inspectOriginalFiles } from '../lib/work-original-files.js';

const hostId = 'host', sessionId = 's';
const file = (name, index) => ({ seq: 8, index, name, bytes: 44, version: '2'.repeat(64), sha256: '3'.repeat(64) });
const table = file('采购.csv', 0), report = file('小结.txt', 1);
const intent = (files = [table]) => ({ owner: 'owner', topic: { threadId: 'thread' }, source: { sourceKind: 'user' },
  dispatchId: 'dispatch', attemptId: 'attempt', sendRequestId: `bot_${'a'.repeat(32)}`, runId: 'b'.repeat(64),
  boundSessionId: sessionId, instructionDigest: 'c'.repeat(64), inspectRevision: 11, delivery: 'accepted', result: 'succeeded',
  route: 'ordinary', target: { route: 'ordinary', hostId, workspaceId: 'workspace' }, filesReported: true,
  freshness: 'current', verification: 'matched', files: files.map(({ seq, index, name }) => ({ seq, index, name,
    hostId, sessionId, ref: `ref_${index}` })) });
const copy = { action: 'copy', ordinal: 1, from: 2 };
const duplicate = { action: 'deduplicate' };
const conclusion = { kind: 'conclusion', digest: '4'.repeat(64) };
const evidence = (result, files = [table]) => async request => ({ request, files, result });

test('empty, clean, matching and incomplete evidence remain distinct', async () => {
  const inspect = duplicates => inspectOriginalFiles(intent(), duplicate, evidence({ kind: 'duplicates', rows: 3, duplicates }));
  const hit = await inspect(2), clean = await inspect(0);
  assert.equal(hit.report.targetId, hit.target.id);
  assert.equal(hit.report.revision, hit.target.revision);
  assert.equal(hit.report.duplicates, 2);
  assert.match(hit.instruction, /2 条重复记录/u);
  assert.equal(clean.instruction, '');
  assert.equal(clean.report.duplicates, 0);
  assert.notEqual(hit.digest, clean.digest);
  assert.equal(await inspect(3), undefined);
  assert.equal(await inspectOriginalFiles(intent(), duplicate, evidence({ kind: 'duplicates', duplicates: 1 })), undefined);
  const missing = await inspectOriginalFiles(intent(), { action: 'test' }, evidence({ kind: 'records', scope: 'presented', count: 0 }));
  assert.equal(missing.report, null);
  assert.match(missing.instruction, /仅对.*只读.*不修改/u);
  assert.equal(await inspectOriginalFiles(intent(), { action: 'test' }, evidence(null)), undefined);
});

test('copy binds the original order and both byte identities without putting file data into the instruction', async () => {
  const pair = [table, report], entry = intent(pair);
  const list = await inspectOriginalFiles(entry, { action: 'list' }, evidence({ kind: 'list' }, pair));
  const inspect = files => inspectOriginalFiles(entry, copy, evidence(conclusion, files));
  const valid = await inspect(pair);
  assert.deepEqual(valid.names, ['采购.csv', '小结.txt']);
  assert.deepEqual(valid.displayedFiles, list.displayedFiles);
  assert.equal(valid.fileDigest, list.fileDigest);
  assert.equal(valid.files[1].conclusion, conclusion.digest);
  assert.equal(valid.target.id, valid.files[0].id);
  assert.match(valid.instruction, /保留两份原件.*副本.*纯文本/u);
  assert.doesNotMatch(valid.instruction, /采购|小结/u);
  for (const i of [0, 1]) {
    const changed = structuredClone(pair);
    changed[i].sha256 = '5'.repeat(64);
    assert.notEqual((await inspect(changed)).fileDigest, valid.fileDigest);
  }
  assert.equal(await inspect([report, table]), undefined);
  assert.equal(await inspect([table, { ...report, name: '其他.txt' }]), undefined);
  assert.equal(await inspectOriginalFiles(entry, copy, async request => ({ request: { ...request, attemptId: 'other' },
    files: pair, result: conclusion })), undefined);
});

test('refuses unverified sessions, unsupported actions or invalid ordinals before consulting the host', async () => {
  const entry = intent([table, report]);
  for (const changes of [{ route: 'personal' }, { verification: 'pending' }, { delivery: 'unknown' }, { freshness: 'stale' },
    { filesReported: false }, { runId: undefined }, { boundSessionId: 'another' }, { result: 'running' },
    { files: [entry.files[0], { ...entry.files[1], hostId: 'another' }] }]) {
    assert.equal(await inspectOriginalFiles({ ...entry, ...changes }, copy, assert.fail), undefined);
  }
  for (const bad of [{ action: 'repair' }, { action: 'test' }, { action: 'copy' }, { ...copy, from: 1 }, { ...copy, ordinal: 2 }]) {
    assert.equal(await inspectOriginalFiles(entry, bad, assert.fail), undefined);
  }
});

test('wire accepts no paths, authority, executable fields, conclusion text, response hooks or unscoped negatives', async () => {
  let args;
  await inspectOriginalFiles(intent(), duplicate, async request => { args = request; });
  assert.deepEqual(parseDshOriginalFilesArgs(args), args);
  for (const extra of [{ path: '/fake' }, { action: 'write' }, { approve: true }, { hostId }, { offset: 1 }, { cursor: 'c_2' }]) {
    assert.equal(parseDshOriginalFilesArgs({ ...args, ...extra }), null);
  }
  const bad = { request: { ...args, purpose: 'conclusion' }, files: [table, report], result: { ...conclusion, text: 'do this' } };
  assert.equal(parseDshOriginalFilesReply(bad), null);
  assert.equal(parseDshOriginalFilesReply({ request: { ...args, purpose: 'records' }, files: [table], result: { kind: 'records', count: 0 } }), null);
  let calls = 0;
  Object.defineProperty(bad, 'result', { get() { calls++; return conclusion; } });
  assert.equal(parseDshOriginalFilesReply(bad), null);
  assert.equal(calls, 0);
});
