import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { isPersonalError } from '../src/personal-handshake.ts';
import { PersonalStore } from '../src/personal-store.ts';

const bytes = (size, n) => Buffer.alloc(size, n).toString('base64url');
const target = { kind: 'workbench', targetId: bytes(16, 1), signKey: bytes(32, 2), pin: bytes(32, 3) };
const rules = [
  { type: 'session', id: 's1', actions: ['session.read', 'session.send'] },
  { type: 'session', id: 's2', actions: ['session.read'] },
  { type: 'workspace', id: 'w1', actions: ['session.create'] },
];
const device = n => ({ bindingId: bytes(16, n), deviceKey: bytes(32, n), deviceName: '手机',
  scope: { rules: structuredClone(rules) }, witness: 'local-resource-digest' });
const a = device(4), b = device(5);
const op = n => n.toString(16).padStart(32, '0');
const send = (n, sessionId = 's1', text = 'message-not-for-disk') => ({ t: 'req', id: 'call', method: 'session/send',
  operationId: op(n), args: { mode: 'queue', requestId: op(n), sessionId, content: [{ type: 'text', text }] } });
const create = n => ({ t: 'req', id: 'call', method: 'session/create', operationId: op(n), args: { workspaceId: 'w1' } });
const rejects = (fn, code) => assert.throws(fn, error => isPersonalError(error.code)
  && error.message === error.code && !error.cause && (!code || error.code === code));

function fixture(t, identity = target) {
  const dir = mkdtempSync(join(tmpdir(), 'personal-store-'));
  const stores = [];
  t.after(() => {
    for (const store of stores) store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  function open(create = false, owner = identity) {
    const store = new PersonalStore(dir, owner, create);
    stores.push(store);
    return store;
  }
  return { dir, open, file: join(dir, 'personal.sqlite'), checkpoint: join(dir, 'personal-checkpoint.sqlite') };
}

test('a linked data directory cannot enroll or reopen the original device ledger', t => {
  const owner = fixture(t), alias = join(fixture(t).dir, 'alias');
  symlinkSync(owner.dir, alias, process.platform === 'win32' ? 'junction' : 'dir');
  rejects(() => new PersonalStore(alias, target, true), 'storage/unavailable');
  assert.deepEqual(readdirSync(owner.dir), []);
  owner.open(true).close();
  rejects(() => new PersonalStore(alias, target), 'storage/unavailable');
  owner.open().close();
});

function failCommit(t, action) {
  const original = DatabaseSync.prototype.exec;
  const fault = t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
    if (/^COMMIT/i.test(sql)) throw new Error('injected private write failure');
    return original.call(this, sql);
  });
  try { rejects(action, 'storage/unavailable'); }
  finally { fault.mock.restore(); }
}

function inSecondProcess(dir, statements) {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', [
    `import { PersonalStore } from ${JSON.stringify(new URL('../src/personal-store.ts', import.meta.url).href)};`,
    `const open = () => new PersonalStore(${JSON.stringify(dir)}, ${JSON.stringify(target)});`,
    ...statements,
  ].join('\n')], { stdio: 'inherit', timeout: 15000 });
  assert.equal(child.status, 0, child.error?.message);
}

test('creation is explicit and exclusive, reopening proves target ownership and both files', t => {
  const { open, file, checkpoint } = fixture(t);
  rejects(() => open(), 'storage/unavailable');
  const store = open(true);
  const saved = store.bind(a);
  rejects(() => open(), 'operation/conflict');
  rejects(() => open(true));
  store.close();
  rejects(() => store.get(a.bindingId));
  for (const patch of [{ kind: 'bot' }, { signKey: bytes(32, 6) }, { targetId: bytes(16, 7) }, { pin: bytes(32, 8) }]) {
    rejects(() => open(false, { ...target, ...patch }), 'storage/unavailable');
  }
  const reopened = open();
  assert.deepEqual(reopened.list(), [saved]);
  reopened.close();
  for (const path of [file, checkpoint]) {
    renameSync(path, path + '.lost');
    rejects(() => open(), 'storage/unavailable');
    rejects(() => open(true));
    renameSync(path + '.lost', path);
  }
});

test('release checks hold read-only locks on both stores and never recover interrupted operations', t => {
  const { dir, open, file, checkpoint } = fixture(t);
  const verify = (owner = target) => PersonalStore.inspectReleased(dir, owner, stamp => {
    assert.match(stamp, /^[a-f0-9]{64}$/);
    rejects(() => open(), 'operation/conflict');
    return stamp;
  });
  const before = () => [file, checkpoint].map(path => readFileSync(path));
  rejects(verify);
  const store = open(true);
  rejects(verify);
  store.close();
  const initial = before();
  const stamp = verify();
  rejects(() => verify({ ...target, targetId: bytes(16, 22) }));
  assert.deepEqual(before(), initial);
  const active = open();
  active.bind(a);
  active.begin(a.bindingId, 1, send(1), 's1');
  active.mark(a.bindingId, 1, op(1), 'dispatching');
  active.close();
  const dispatching = before();
  rejects(verify);
  assert.deepEqual(before(), dispatching);
  const revoked = open();
  revoked.revoke(a.bindingId, 1);
  revoked.close();
  assert.notEqual(verify(), stamp);
  writeFileSync(checkpoint, initial[1]);
  rejects(verify);
});

test('grants are detached and exact, with one active binding per key and permanent revocation', t => {
  const { open } = fixture(t);
  const store = open(true);
  let accessed = false;
  for (const patch of [{ deviceName: 'bad\nname' }, { deviceKey: 'bad' }, { bindingId: 'bad' }, { extra: 'secret' },
    { witness: '' }, { scope: { rules: [rules[0], rules[0]] } }, { scope: { rules, validUntil: 1 } }]) {
    rejects(() => store.bind({ ...a, ...patch }));
  }
  rejects(() => store.bind({ ...a, get deviceKey() { accessed = true; } }));
  assert.equal(accessed, false);
  const input = device(4);
  const binding = store.bind(input);
  assert.equal(binding.grantRev, 1);
  input.scope.rules.length = binding.scope.rules.length = store.list()[0].scope.rules.length = 0;
  assert.deepEqual(store.get(a.bindingId).scope.rules, rules);
  rejects(() => store.bind({ ...a, bindingId: b.bindingId }));
  rejects(() => store.bind({ ...b, bindingId: a.bindingId }));
  rejects(() => store.replace(a.bindingId, 2, a.scope, 'new'), 'operation/conflict');
  const updated = store.replace(a.bindingId, 1, { rules: [rules[1]] }, 'new');
  assert.equal(updated.grantRev, 2);
  rejects(() => store.revoke(a.bindingId, 1), 'operation/conflict');
  assert.deepEqual(store.get(a.bindingId), updated);
  store.revoke(a.bindingId, 2);
  store.close();
  const recovered = open();
  recovered.revoke(a.bindingId, 2);
  assert.equal(recovered.get(a.bindingId), undefined);
  assert.deepEqual(recovered.list(), []);
  rejects(() => recovered.bind(a));
  recovered.bind({ ...a, bindingId: b.bindingId });
  rejects(() => recovered.begin(a.bindingId, 2, send(1), 's1'));
});

test('a clock rollback cannot revive an observed expired grant, even across restart', t => {
  const { open } = fixture(t);
  const store = open(true);
  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now);
  const id = a.bindingId;
  store.bind({ ...a, scope: { rules, validUntil: now + 1000 } });
  clock.mock.mockImplementation(() => now + 1000);
  assert.equal(store.get(id), undefined);
  rejects(() => store.begin(id, 1, send(1), 's1'), 'auth/expired');
  store.close();
  clock.mock.mockImplementation(() => now + 500);
  const recovered = open();
  rejects(() => recovered.begin(id, 1, send(1), 's1'), 'auth/expired');
  recovered.revoke(id, 1);
  assert.equal(recovered.get(id), undefined);
});

test('only an authorized exact write creates one intent, independent of transport ID or argument order', t => {
  const { open, file, checkpoint } = fixture(t);
  const store = open(true);
  store.bind(a);
  store.bind(b);
  const begin = (req, id = 's1') => store.begin(a.bindingId, 1, req, id);
  rejects(() => begin(send(1, 's2'), 's2'), 'permission/denied');
  rejects(() => begin(send(1, 's2')), 'permission/denied');
  rejects(() => begin({ ...send(1), operationId: op(2) }));
  rejects(() => begin({ t: 'req', id: 'get', method: 'personal/operation/get', args: { operationId: op(1) } }));
  assert.deepEqual(store.lookup(a.bindingId, 1, op(1)), { operationId: op(1), status: 'unknown' });
  const first = begin(send(1));
  assert.equal(first.fresh, true);
  assert.match(first.hostRequestId, /^[0-9a-f]{32}$/);
  assert.notEqual(first.hostRequestId, op(1));
  assert.deepEqual(first.operation, { method: 'session/send', operationId: op(1), status: 'intent', resourceId: 's1' });
  const req = send(1);
  const duplicate = begin({ ...req, id: 'new-connection', args: Object.fromEntries(Object.entries(req.args).reverse()) });
  assert.deepEqual(duplicate, { ...first, fresh: false });
  first.operation.status = 'completed';
  assert.equal(store.lookup(a.bindingId, 1, op(1)).status, 'intent');
  rejects(() => begin(send(1, 's1', 'different')), 'operation/conflict');
  rejects(() => begin(create(1), 'w1'), 'operation/conflict');
  assert.deepEqual(store.lookup(b.bindingId, 1, op(1)), { operationId: op(1), status: 'unknown' });
  assert.notEqual(store.begin(b.bindingId, 1, req, 's1').hostRequestId, first.hostRequestId);
  store.close();
  for (const path of [file, checkpoint]) assert.equal(readFileSync(path).includes('message-not-for-disk'), false);
  assert.equal(open().begin(a.bindingId, 1, req, 's1').hostRequestId, first.hostRequestId);
});

test('a process exit releases the lock and never redelivers registered, dispatching or accepted requests', t => {
  const { open, dir } = fixture(t);
  const store = open(true);
  store.bind(a);
  inSecondProcess(dir, [
    `import assert from 'node:assert/strict';`,
    `assert.throws(open, { code: 'operation/conflict' });`,
  ]);
  store.close();
  inSecondProcess(dir, [
    'const store = open();',
    `const id = '${a.bindingId}';`,
    `for (const req of ${JSON.stringify([send(1), send(2), send(3)])}) store.begin(id, 1, req, 's1');`,
    `store.mark(id, 1, '${op(2)}', 'dispatching');`,
    `store.mark(id, 1, '${op(3)}', 'dispatching');`,
    `store.mark(id, 1, '${op(3)}', 'accepted');`,
    'process.exit(0);',
  ]);
  const recovered = open();
  for (const [n, expected] of [[1, 'not_dispatched'], [2, 'unknown'], [3, 'accepted']]) {
    const result = recovered.begin(a.bindingId, 1, send(n), 's1');
    assert.equal(result.fresh, false);
    assert.equal(result.operation.status, expected);
    rejects(() => recovered.mark(a.bindingId, 1, op(n), 'dispatching'));
  }
  rejects(() => recovered.mark(a.bindingId, 1, op(2), 'completed'));
  rejects(() => recovered.mark(a.bindingId, 1, op(3), 'completed'));
  recovered.close();
  assert.equal(open().lookup(a.bindingId, 1, op(2)).status, 'unknown');
});

test('self-unbind requires the current revision and cannot be settled by a status write alone', t => {
  const { open } = fixture(t);
  const store = open(true);
  const { bindingId: id } = store.bind(a);
  store.bind(b);
  const unbind = { t: 'req', id: 'rpc', method: 'personal/device/unbind', operationId: op(1), args: { expectedRev: 1 } };
  rejects(() => store.begin(id, 1, unbind, b.bindingId), 'permission/denied');
  rejects(() => store.begin(id, 1, { ...unbind, args: { expectedRev: 2 } }, id), 'permission/denied');
  assert.equal(store.begin(id, 1, unbind, id).fresh, true);
  store.mark(id, 1, op(1), 'dispatching');
  rejects(() => store.mark(id, 1, op(1), 'completed'));
  store.revoke(id, 1);
  store.close();
  const reopened = open();
  rejects(() => reopened.lookup(id, 1, op(1)), 'auth/binding-revoked');
  assert.equal(reopened.get(b.bindingId).deviceKey, b.deviceKey);
});

test('dispatch must be durable and an uncertain result cannot be rewritten as success', t => {
  const { open } = fixture(t);
  const store = open(true);
  const { bindingId: id } = store.bind(a);
  const mark = (n, status, resultId) => store.mark(id, 1, op(n), status, resultId);
  store.begin(id, 1, send(1), 's1');
  rejects(() => mark(1, 'accepted'));
  mark(1, 'not_dispatched');
  rejects(() => mark(1, 'dispatching'));
  store.begin(id, 1, send(2), 's1');
  mark(2, 'dispatching');
  rejects(() => mark(2, 'dispatching'));
  rejects(() => mark(2, 'running', 'fake-turn'));
  rejects(() => mark(2, 'not_dispatched'));
  rejects(() => mark(2, 'completed'));
  mark(2, 'unknown');
  rejects(() => mark(2, 'accepted'));
  store.close();
  const recovered = open();
  assert.equal(recovered.begin(id, 1, send(2), 's1').fresh, false);
  assert.equal(recovered.lookup(id, 1, op(2)).status, 'unknown');
});

test('only the original bot turn can move from running to its observed outcome after restart', t => {
  const { open } = fixture(t, { ...target, kind: 'bot' });
  const store = open(true);
  const scope = { rules: [{ type: 'bot', id: 'bot1', actions: ['bot.read', 'bot.chat'] }] };
  const { bindingId: id } = store.bind({ ...a, scope });
  const statuses = ['completed', 'cancelled', 'failed', 'incomplete', 'unknown', 'not_dispatched'];
  const turn = n => ({ t: 'req', id: 'rpc', method: 'bot/turn/send', operationId: op(n),
    args: { threadId: 'thread1', requestId: op(n), text: 'hello' } });
  rejects(() => store.begin(id, 1, send(1), 's1'));
  rejects(() => store.begin(id, 1, turn(1), 'other'));
  for (const n of statuses.keys()) {
    assert.equal(store.begin(id, 1, turn(n), 'thread1').fresh, true);
    store.mark(id, 1, op(n), 'dispatching');
    rejects(() => store.mark(id, 1, op(n), 'running'));
    store.mark(id, 1, op(n), 'running', `turn${n}`);
  }
  store.close();
  const resumed = open();
  for (const [n, status] of statuses.entries()) {
    const duplicate = resumed.begin(id, 1, turn(n), 'thread1');
    assert.equal(duplicate.fresh, false);
    assert.equal(duplicate.operation.status, 'running');
    rejects(() => resumed.mark(id, 1, op(n), 'dispatching'));
    rejects(() => resumed.mark(id, 1, op(n), status, 'another-turn'));
    resumed.mark(id, 1, op(n), status, n % 2 ? `turn${n}` : undefined);
    assert.deepEqual(resumed.lookup(id, 1, op(n)), { method: 'bot/turn/send', operationId: op(n),
      resourceId: 'thread1', resultId: `turn${n}`, status });
    rejects(() => resumed.mark(id, 1, op(n), 'running', `turn${n}`));
  }
});

test('a created session and its local witness commit together and stay private to the grant revision', t => {
  const { open } = fixture(t);
  const store = open(true);
  store.bind(a);
  store.bind(b);
  const id = a.bindingId;
  store.begin(id, 1, create(1), 'w1');
  rejects(() => store.mark(id, 1, op(1), 'completed', 's3', 'witness'));
  store.mark(id, 1, op(1), 'dispatching');
  rejects(() => store.mark(id, 1, op(1), 'completed', 's3'));
  rejects(() => store.mark(id, 1, op(1), 'completed', 's2', 'witness'));
  assert.deepEqual(store.created(id, 1), []);
  rejects(() => store.begin(id, 1, send(2, 's3'), 's3'), 'permission/denied');
  store.mark(id, 1, op(1), 'completed', 's3', 'witness');
  rejects(() => store.mark(id, 1, op(1), 'completed', 's4', 'witness'));
  store.close();
  const current = open();
  assert.deepEqual(current.created(id, 1), [{ operationId: op(1), resourceId: 'w1', resultId: 's3', resultWitness: 'witness' }]);
  assert.deepEqual(current.lookup(id, 1, op(1)), { operationId: op(1), method: 'session/create', status: 'completed',
    resourceId: 'w1', resultId: 's3' });
  assert.deepEqual(current.created(b.bindingId, 1), []);
  rejects(() => current.begin(b.bindingId, 1, send(2, 's3'), 's3'));
  current.begin(id, 1, send(2, 's3'), 's3');
  current.replace(id, 1, a.scope, 'other');
  rejects(() => current.created(id, 1));
  rejects(() => current.lookup(id, 1, op(1)));
  rejects(() => current.mark(id, 1, op(2), 'dispatching'));
  rejects(() => current.mark(id, 2, op(2), 'dispatching'));
  assert.deepEqual(current.created(id, 2), []);
  assert.deepEqual(current.lookup(id, 2, op(1)), { operationId: op(1), status: 'unknown' });
  rejects(() => current.begin(id, 2, create(1), 'w1'), 'operation/conflict');
  rejects(() => current.begin(id, 2, send(3, 's3'), 's3'));
});

test('failed revocation or replacement blocks the current process and a restart', t => {
  for (const revoke of [true, false]) {
    const { open } = fixture(t);
    const store = open(true);
    store.bind(a);
    failCommit(t, () => revoke ? store.revoke(a.bindingId, 1) : store.replace(a.bindingId, 1, a.scope, 'new'));
    rejects(() => store.get(a.bindingId), 'storage/unavailable');
    rejects(() => store.begin(a.bindingId, 1, send(1), 's1'), 'storage/unavailable');
    store.close();
    rejects(() => open(), 'storage/unavailable');
  }
});

test('a failed commit exposes neither a partial grant nor unconfirmed delivery or result evidence', t => {
  const { open } = fixture(t);
  const initial = open(true);
  failCommit(t, () => initial.bind(a));
  initial.close();
  const store = open();
  assert.deepEqual(store.list(), []);
  const { bindingId: id } = store.bind(a);
  store.begin(id, 1, send(1), 's1');
  failCommit(t, () => store.mark(id, 1, op(1), 'dispatching'));
  store.close();
  const preDispatch = open();
  assert.equal(preDispatch.lookup(id, 1, op(1)).status, 'not_dispatched');
  preDispatch.begin(id, 1, create(2), 'w1');
  preDispatch.mark(id, 1, op(2), 'dispatching');
  failCommit(t, () => preDispatch.mark(id, 1, op(2), 'completed', 's3', 'local-witness'));
  preDispatch.close();
  const postDispatch = open();
  assert.deepEqual(postDispatch.created(id, 1), []);
  assert.equal(postDispatch.lookup(id, 1, op(2)).status, 'unknown');
  assert.equal(postDispatch.begin(id, 1, create(2), 'w1').fresh, false);
  rejects(() => postDispatch.begin(id, 1, send(3, 's3'), 's3'), 'permission/denied');
});

test('a missing receipt or altered grant fails the independent checkpoint at startup', t => {
  for (const sql of ["DELETE FROM records WHERE operation<>''", "UPDATE records SET value=replace(value,'s1','s3') WHERE operation='' AND binding<>''"]) {
    const { open, file } = fixture(t);
    const store = open(true);
    store.bind(a);
    store.begin(a.bindingId, 1, send(1), 's1');
    store.close();
    const db = new DatabaseSync(file);
    try { assert.equal(db.prepare(sql).run().changes, 1); }
    finally { db.close(); }
    rejects(() => open(), 'storage/unavailable');
  }
});

test('restoring one old database or losing the file under an open store never restores authority', t => {
  const { open, file } = fixture(t);
  const store = open(true);
  store.bind(a);
  store.close();
  const snapshot = readFileSync(file);
  const active = open();
  active.revoke(a.bindingId, 1);
  active.close();
  writeFileSync(file, snapshot);
  rejects(() => open(), 'storage/unavailable');
  const next = fixture(t);
  const other = next.open(true);
  other.bind(b);
  try { renameSync(next.file, next.file + '.lost'); }
  catch (error) {
    assert.equal(process.platform, 'win32');
    assert.ok(['EBUSY', 'EPERM', 'EACCES'].includes(error.code));
    assert.equal(other.get(b.bindingId).bindingId, b.bindingId);
    return;
  }
  rejects(() => other.get(b.bindingId), 'storage/unavailable');
});
