import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { botMainThreadId, parseBotThreadListResponse } from '@dsh-mobile/protocol';
import { PersonalLedger } from '../lib/personal-ledger.js';

const id = () => randomBytes(16).toString('base64url');
const op = () => randomBytes(16).toString('hex');
const first = Date.UTC(2026, 1, 2, 23, 59);
const tomorrow = first + 60_000;

function setup(t) {
  const dir = realpathSync.native(mkdtempSync(join(process.cwd(), '.test-personal-ledger-')));
  const db = new DatabaseSync(join(dir, 'ledger.sqlite'));
  db.exec('CREATE TABLE cetus_personal_owner (evidence TEXT)');
  db.close();
  const ownerId = id(), botId = `bp_${op()}`, threadId = botMainThreadId(botId, ownerId);
  const node = { dataDir: dir, ownerId, botId, nodeId: id(), mainThreadId: threadId, recheck() {},
    config: { policyRev: 1, definitionRev: 1, maxDailyTokens: 1000, maxDailyTurns: 2, defaultModel: 'probe/text' } };
  const peer = { bindingId: id(), grantRev: 1 };
  const intent = () => ({ ...peer, operationId: op(), hostRequestId: op(), model: node.config.defaultModel,
    threadId, policyRev: 1, definitionRev: 1, inputTokens: 10 });
  let ledger;
  function open() {
    ledger?.close();
    ledger = new PersonalLedger(node);
    return ledger;
  }
  t.after(() => { ledger?.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); });
  return { open, node, peer, intent, threadId };
}

test('personal ledger distinguishes a pre-dispatch crash from a lost model response and never reopens an intent', t => {
  const { open, intent } = setup(t);
  const request = intent();
  let ledger = open();
  const pending = ledger.reserve(request, first);
  assert.throws(() => ledger.reserve(intent(), first), { code: 'rate/limited' });
  ledger = open();
  assert.equal(ledger.lookup(request, request.operationId, request.threadId).status, 'not_dispatched');
  assert.throws(() => ledger.dispatch(pending, first));
  assert.throws(() => ledger.reserve(request, first), { code: 'operation/conflict' });
  assert.equal(ledger.available(first), 1000);
  const second = intent();
  const turn = ledger.reserve(second, first);
  assert.equal(turn.maxOutputTokens, 990);
  ledger.dispatch(turn, first);
  assert.throws(() => ledger.dispatch(turn, first));
  ledger = open();
  const evidence = ledger.lookup(second, second.operationId, second.threadId);
  assert.equal(evidence.turnId, turn.turnId);
  assert.equal(evidence.status, 'unknown');
  assert.throws(() => ledger.reserve(intent(), first), { code: 'quota/exceeded' });
  assert.equal(ledger.available(tomorrow), 1000);
});

test('process exit on either side of the durable dispatch boundary restores distinct states without a clean close', t => {
  const { open, intent, node } = setup(t);
  const before = intent(), after = intent();
  const moduleUrl = new URL('../lib/personal-ledger.js', import.meta.url).href;
  const child = [
    `import { PersonalLedger } from ${JSON.stringify(moduleUrl)};`,
    'const { data, request, dispatch, now } = JSON.parse(process.argv[1]);',
    'const ledger = new PersonalLedger({ ...data, recheck() {} });',
    'const turn = ledger.reserve(request, now);',
    'if (dispatch) ledger.dispatch(turn, now);',
    'process.exit(73);',
  ].join('\n');
  for (const request of [before, after]) {
    const args = JSON.stringify({ data: node, request, dispatch: request === after, now: first });
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', child, args], { stdio: 'inherit', timeout: 15_000 });
    if (result.error) throw result.error;
    assert.equal(result.status, 73);
  }
  const restored = open();
  assert.equal(restored.lookup(before, before.operationId, before.threadId).status, 'not_dispatched');
  assert.equal(restored.lookup(after, after.operationId, after.threadId).status, 'unknown');
  assert.throws(() => restored.available(first), { code: 'quota/exceeded' });
});

test('personal ledger rechecks ownership, exact grant, topic, UTC daily totals and idempotent settlement', t => {
  const { open, intent, node, peer } = setup(t);
  const ledger = open();
  const current = intent();
  const turn = ledger.reserve(current, first);
  ledger.dispatch(turn, first);
  ledger.settle(turn, 'failed', 12, true);
  assert.equal(ledger.available(first), 988);
  assert.throws(() => ledger.settle(turn, 'failed', 10, false));
  assert.equal(ledger.available(first), 988);
  const other = ledger.createThread('计划');
  assert.equal(parseBotThreadListResponse({ threads: ledger.threads({}) }).threads[0].threadId, node.mainThreadId);
  for (const changes of [{ bindingId: id() }, { grantRev: 2 }]) {
    assert.throws(() => ledger.lookup({ ...peer, ...changes }, current.operationId, current.threadId), { code: 'permission/denied' });
    assert.throws(() => ledger.byTurn({ ...peer, ...changes }, turn.turnId, current.threadId), { code: 'permission/denied' });
  }
  assert.throws(() => ledger.lookup(peer, current.operationId, other.threadId), { code: 'permission/denied' });
  assert.throws(() => ledger.thread(botMainThreadId(node.botId, id())), { code: 'permission/denied' });
  assert.equal(ledger.lookup(peer, op(), other.threadId), undefined);
  assert.throws(() => ledger.reserve({ ...intent(), inputTokens: 988 }, first), { code: 'quota/exceeded' });
  const another = ledger.reserve({ ...intent(), bindingId: id(), threadId: other.threadId }, first);
  ledger.dispatch(another, first);
  ledger.settle(another, 'failed', 13, false);
  assert.throws(() => ledger.available(first), { code: 'quota/exceeded' });
  assert.equal(ledger.available(tomorrow), 1000);
});

test('a model choice and the 100 topic cap survive restarts without evicting existing topics', t => {
  const { open } = setup(t);
  let ledger = open();
  assert.equal(ledger.model(), 'probe/text');
  ledger.select('probe/second');
  for (let i = 1; i < 100; i++) ledger.createThread(`主题 ${i}`);
  ledger = open();
  assert.equal(ledger.model(), 'probe/second');
  assert.throws(() => ledger.createThread('多余'), { code: 'quota/exceeded' });
  assert.equal(ledger.threads({}).length, 100);
  assert.equal(ledger.threads({ limit: 1 })[0].isMain, true);
});
