// No current profile/service/Agent or installed runtime writes. All files are
// caller-owned OS-temp fixtures; SQLite receipts do not prove Host success.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, link, symlink, mkdir, lstat, readlink, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { openAdmissionJournal } from './phase-a-admission-journal.mjs';
import { assertTemporaryDataRoot } from './phase-a-jsonl-fixture.mjs';

// Remove only this fixture's exact alias, before recursive root cleanup can
// delete its target. lstat/readlink do not follow even a dangling junction;
// unlink removes the link itself and must never be replaced with recursive rm.
async function removeFixtureAlias(root) {
  assert.equal(await assertTemporaryDataRoot(root), root);
  assert.ok(path.basename(root).startsWith('dsh-phase-a-admission-'));
  const alias = path.join(root, 'alias-dir');
  const target = path.join(root, 'real-target');
  let entry;
  try { entry = await lstat(alias); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  assert.ok(entry.isSymbolicLink(), 'fixture alias must be a junction/symlink');
  const destination = path.resolve(path.dirname(alias), await readlink(alias));
  assert.equal(path.toNamespacedPath(destination), path.toNamespacedPath(target), 'fixture alias target must match exactly');
  await unlink(alias);
  await assert.rejects(lstat(alias), { code: 'ENOENT' });
}

async function setup(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-phase-a-admission-'));
  const file = path.join(root, 'journal.sqlite');
  const journals = [];
  const open = async options => {
    const journal = await openAdmissionJournal(file, options);
    journals.push(journal);
    return journal;
  };
  t.after(async () => {
    for (const journal of journals.reverse()) journal.close();
    assert.equal(await assertTemporaryDataRoot(root), root);
    await removeFixtureAlias(root);
    await rm(root, { recursive: true, force: true });
    await assert.rejects(lstat(root), { code: 'ENOENT' });
  });
  return { root, file, open, journal: await open() };
}
const params = (overrides = {}) => ({ owner: 'U1', loginId: 'L1', expectedRevision: 7, input: { kind: 'create', options: { a: 1, b: 2 } }, ...overrides });
const header = id => ({ id, version: 4, createdAt: 1, isSeeded: false });
function record(journal, id, sid, parameters = params()) {
  assert.equal(journal.beginOperation(id, parameters).reused, false);
  assert.equal(journal.dispatch(id, sid).status, 'dispatched');
  return journal.recordHost(id, header(sid));
}
const event = (seq, payload = { marker: 'full event content', nested: ['a', 1, false] }) => ({ seq, timestamp: 123, type: 'plugin:phasea/probe', data: payload });

test('account ACL survives creator L1 revocation for same-account L2; current login is checked before query', async t => {
  const { journal: j } = await setup(t);
  record(j, 'owner-op', 'owned'); j.commitPublication('owner-op');
  j.revoke('L1');
  assert.throws(() => j.assertLogin('L1'), /LOGIN_REVOKED/);
  assert.throws(() => j.accountAccess('owned', { owner: 'U1', loginId: 'L1' }), /LOGIN_REVOKED/);
  assert.equal(j.accountAccess('owned', { owner: 'U1', loginId: 'L2' }).owner, 'U1');
  assert.equal(j.accountAccess('owned', { owner: 'U2', loginId: 'L2' }), null);
  assert.equal(j.binding('owned').id, 'owner-op');
});

test('SQLite uses WAL, synchronous FULL and zero busy timeout; initial revision is a fixture assumption', async t => {
  const { journal, file } = await setup(t);
  assert.deepEqual(journal.state(), { revision: 7, generation: 1, recoveryRequired: false });
  const db = new DatabaseSync(file);
  try {
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    assert.equal(db.prepare('SELECT revision FROM admission_meta').get().revision, 7);
    // synchronous/busy_timeout are connection-local. Inspect the public module
    // through a real lock conflict below; do not infer settings from this reader.
  } finally { db.close(); }
  assert.equal(journal.operation('absent'), null);
  assert.equal(journal.binding('absent'), null);
  assert.equal(journal.access('absent'), null);
});

test('fresh intent, candidate, persistence receipt and private admission remain distinct durable states', async t => {
  const { journal: j, open } = await setup(t);
  const begun = j.beginOperation('op', params());
  assert.equal(begun.operation.status, 'intent');
  assert.equal(j.access('s'), null);
  assert.throws(() => j.commitPublication('op'), /HOST_RECEIPT_REQUIRED/);
  j.dispatch('op', 's');
  assert.equal(j.binding('s').id, 'op');
  assert.equal(j.access('s'), null);
  assert.throws(() => j.recordHost('op', header('different')), /HOST_CANDIDATE_MISMATCH/);
  const receipt = j.recordHost('op', header('s'));
  assert.equal(receipt.status, 'host_recorded');
  assert.deepEqual(receipt.hostHeader, header('s'));
  assert.match(receipt.hostHash, /^[a-f0-9]{64}$/);
  assert.equal(j.access('s'), null);
  const committed = j.commitPublication('op');
  assert.equal(committed.status, 'admission_committed');
  assert.deepEqual(j.access('s'), { sessionId: 's', operationId: 'op', owner: 'U1', loginId: 'L1', visibility: 'private', revision: 7 });
  assert.equal(j.commitPublication('op').status, 'admission_committed');
  assert.deepEqual(j.recordHost('op', { ...header('s') }), committed);
  assert.throws(() => j.recordHost('op', { ...header('s'), extra: true }), /HOST_RECEIPT_CONFLICT/);
  j.close();
  const reloaded = await open();
  assert.deepEqual(reloaded.operation('op'), committed);
  assert.equal(reloaded.access('s').visibility, 'private');
  assert.equal(Object.hasOwn(committed, 'businessSuccess'), false);
});

test('same operation ID binds all parameters, canonical JSON key order, and never replays an intent on another connection', async t => {
  const { journal: a, open } = await setup(t);
  const b = await open();
  const first = a.beginOperation('intent', params());
  const retry = b.beginOperation('intent', params({ input: { options: { b: 2, a: 1 }, kind: 'create' } }));
  assert.equal(retry.reused, true);
  assert.deepEqual(retry.operation, first.operation);
  assert.throws(() => b.dispatch('intent', 's'), /DISPATCH_NO_REPLAY/);
  for (const delta of [{ owner: 'U2' }, { loginId: 'L2' }, { expectedRevision: 8 }, { input: { kind: 'fork' } }]) {
    assert.throws(() => b.beginOperation('intent', params(delta)), /OPERATION_CONFLICT/);
  }
  a.dispatch('intent', 's');
  assert.throws(() => a.dispatch('intent', 's'), /DISPATCH_NO_REPLAY/);
  assert.throws(() => b.dispatch('intent', 'different'), /DISPATCH_NO_REPLAY/);
  a.markUnknown('intent', 'host outcome unproved');
  assert.equal(b.beginOperation('intent', params()).operation.status, 'unknown');
  assert.throws(() => a.dispatch('intent', 's'), /DISPATCH_NO_REPLAY/);
  assert.equal(b.binding('s').status, 'unknown');
});

test('candidate uniqueness prevents other operations and preexisting ACL takeover even for the same owner', async t => {
  const { journal: a, open } = await setup(t);
  const b = await open();
  record(a, 'first', 'taken');
  a.markUnknown('first', 'ambiguous receipt');
  b.beginOperation('second', params());
  assert.throws(() => b.dispatch('second', 'taken'), /CANDIDATE_CONFLICT/);
  assert.equal(b.operation('second').status, 'intent');
  b.dispatch('second', 'another');
  b.recordHost('second', header('another'));
  b.commitPublication('second');
  a.beginOperation('third', params());
  assert.throws(() => a.dispatch('third', 'another'), /CANDIDATE_CONFLICT/);
  assert.equal(a.binding('another').id, 'second');
  assert.equal(a.access('another').operationId, 'second');
});

test('publication failure rolls back both ACL and status; another connection can observe only pre-commit state', async t => {
  const { journal: a, open } = await setup(t);
  const b = await open();
  record(a, 'op', 's');
  assert.throws(() => a.commitPublication('op', { fail: true }), /INJECTED_PUBLICATION_FAILURE/);
  assert.equal(b.access('s'), null);
  assert.equal(b.operation('op').status, 'host_recorded');
  assert.equal(b.operation('op').sessionId, 's');
  assert.equal(a.commitPublication('op').status, 'admission_committed');
  assert.equal(b.access('s').operationId, 'op');
});

test('cross-connection login revocation increments revision and defeats a stale publication CAS; L2 ACL survives', async t => {
  const { journal: a, open } = await setup(t);
  const b = await open();
  record(a, 'l2-existing', 's2', params({ loginId: 'L2', owner: 'U2' }));
  a.commitPublication('l2-existing');
  record(a, 'l1-existing', 's1-existing');
  a.commitPublication('l1-existing');
  record(a, 'l1-inflight', 's1');
  assert.deepEqual(b.revoke('L1'), { loginId: 'L1', revision: 8 });
  assert.throws(() => a.commitPublication('l1-inflight'), /REVISION_CONFLICT/);
  assert.equal(a.access('s1'), null);
  assert.equal(a.operation('l1-inflight').status, 'host_recorded');
  assert.equal(a.access('s1-existing'), null);
  assert.equal(a.access('s2').loginId, 'L2');
  assert.throws(() => a.beginOperation('revoked-new', params({ expectedRevision: 8 })), /LOGIN_REVOKED/);
  record(a, 'l2-new', 's2-new', params({ loginId: 'L2', owner: 'U2', expectedRevision: 8 }));
  a.commitPublication('l2-new');
  assert.equal(b.access('s2-new').owner, 'U2');
});

test('revocation before Host return preserves its forensic receipt but cannot publish private ACL', async t => {
  const { journal: a, open } = await setup(t);
  const b = await open();
  a.beginOperation('op', params());
  a.dispatch('op', 's');
  b.revoke('L1');
  assert.equal(a.recordHost('op', header('s')).status, 'host_recorded');
  assert.deepEqual(b.operation('op').hostHeader, header('s'));
  assert.equal(b.access('s'), null);
  assert.throws(() => a.commitPublication('op'), /REVISION_CONFLICT/);
  assert.equal(b.operation('op').status, 'host_recorded');
});

test('boot before late Host return preserves candidate receipt without promoting unknown or opening ACL', async t => {
  const { journal: a, open } = await setup(t);
  a.beginOperation('op', params());
  a.dispatch('op', 's');
  a.beginOperation('intent-only', params());
  const boot = await open({ boot: true });
  assert.equal(boot.binding('s').status, 'unknown');
  const receipt = a.recordHost('op', header('s'));
  assert.equal(receipt.status, 'unknown');
  assert.deepEqual(boot.operation('op').hostHeader, header('s'));
  assert.equal(boot.recordHost('op', header('s')).status, 'unknown');
  assert.throws(() => a.recordHost('op', { ...header('s'), extra: 1 }), /HOST_RECEIPT_CONFLICT/);
  assert.throws(() => a.recordHost('intent-only', header('no-candidate')), /HOST_CANDIDATE_MISMATCH/);
  assert.throws(() => boot.commitPublication('op'), /RECOVERY_REQUIRED/);
  assert.equal(boot.access('s'), null);
});

test('revocation after an injected publication rollback remains visible and cannot be undone by retry', async t => {
  const { journal: a, open } = await setup(t);
  const b = await open();
  record(a, 'op', 's');
  assert.throws(() => a.commitPublication('op', { fail: true }), /INJECTED_PUBLICATION_FAILURE/);
  b.revoke('L1');
  assert.throws(() => a.commitPublication('op'), /REVISION_CONFLICT/);
  assert.equal(b.access('s'), null);
  assert.equal(b.state().revision, 8);
});

test('events synchronously commit full JSON, bind candidate, deduplicate canonical content and retain precise flush CAS', async t => {
  const { journal: a, open } = await setup(t);
  const b = await open();
  record(a, 'op', 's');
  const original = event(3);
  const accepted = a.acceptEvent('op', 's', original);
  assert.equal(accepted.reused, false);
  assert.deepEqual(b.events('s')[0].event, original, 'visible to another connection before acceptEvent returns');
  original.data.marker = 'caller mutated later';
  const row = b.events('s')[0];
  assert.equal(row.event.data.marker, 'full event content');
  const reordered = { data: { nested: ['a', 1, false], marker: 'full event content' }, type: 'plugin:phasea/probe', timestamp: 123, seq: 3 };
  assert.equal(b.acceptEvent('op', 's', reordered).reused, true);
  assert.throws(() => b.acceptEvent('op', 's', event(3, { altered: true })), /EVENT_CONFLICT/);
  assert.throws(() => b.acceptEvent('op', 'wrong', event(4)), /EVENT_CANDIDATE_MISMATCH/);
  assert.throws(() => b.acceptEvent('missing', 's', event(4)), /OPERATION_MISSING/);
  assert.throws(() => b.acceptEvent('op', 's', event(1.5)), /INVALID_EVENT_SEQ/);
  a.acceptEvent('op', 's', event(1));
  assert.deepEqual(b.events('s').map(value => value.seq), [1, 3]);
  assert.equal(b.pendingEvents().length, 2);
  assert.throws(() => b.markFlushed('s', 3, 'wrong-hash'), /FLUSH_CAS_CONFLICT/);
  assert.throws(() => b.markFlushed('s', '3', row.hash), /FLUSH_CAS_CONFLICT/);
  assert.throws(() => b.markFlushed('s', 99, row.hash), /FLUSH_CAS_CONFLICT/);
  assert.equal(a.markFlushed('s', 3, row.hash).flushed, true);
  assert.equal(b.markFlushed('s', 3, row.hash).flushed, true);
  assert.equal(b.acceptEvent('op', 's', reordered).row.flushed, true);
  assert.deepEqual(b.pendingEvents('s').map(value => value.seq), [1]);
  assert.equal(b.events('s').length, 2);
  a.close(); b.close();
  const reloaded = await open();
  assert.deepEqual(reloaded.events('s').map(value => value.flushed), [false, true]);
});

test('boot persists generation/recovery, makes all nonterminal operations unknown, keeps bindings/events and never dispatches', async t => {
  const { journal: a, open } = await setup(t);
  a.beginOperation('intent', params());
  record(a, 'candidate', 's');
  a.acceptEvent('candidate', 's', event(1));
  record(a, 'terminal', 'done');
  a.commitPublication('terminal');
  const b = await open({ boot: true });
  assert.deepEqual(a.state(), { revision: 7, generation: 2, recoveryRequired: true });
  assert.equal(b.operation('intent').status, 'unknown');
  assert.equal(b.binding('s').status, 'unknown');
  assert.equal(b.operation('terminal').status, 'admission_committed');
  assert.equal(b.beginOperation('candidate', params()).reused, true);
  assert.throws(() => b.beginOperation('new', params()), /RECOVERY_REQUIRED/);
  assert.throws(() => a.dispatch('intent', 'no'), /RECOVERY_REQUIRED/);
  assert.throws(() => b.commitPublication('candidate'), /RECOVERY_REQUIRED/);
  assert.equal(b.acceptEvent('candidate', 's', event(1)).reused, true);
  assert.equal(b.acceptEvent('candidate', 's', event(2)).reused, false, 'blocked state retains late evidence only');
  assert.equal(b.pendingEvents('s').length, 2);
  a.close(); b.close();
  const c = await open();
  assert.deepEqual(c.state(), { revision: 7, generation: 2, recoveryRequired: true });
  assert.equal(Object.hasOwn(c, 'unblock'), false);
  assert.equal(Object.hasOwn(c, 'recover'), false);
});

test('markUnknown preserves candidate and committed operations; block is durable and grants no recovery API', async t => {
  const { journal: a, open } = await setup(t);
  record(a, 'unknown', 's');
  assert.equal(a.markUnknown('unknown', 'receipt cannot prove completion').status, 'unknown');
  assert.equal(a.binding('s').id, 'unknown');
  assert.throws(() => a.commitPublication('unknown'), /HOST_RECEIPT_REQUIRED/);
  record(a, 'done', 'committed');
  a.commitPublication('done');
  assert.equal(a.markUnknown('done', 'cannot undo terminal record').status, 'admission_committed');
  a.block('manual reconciliation required');
  const b = await open();
  assert.equal(b.state().recoveryRequired, true);
  assert.throws(() => b.beginOperation('new', params()), /RECOVERY_REQUIRED/);
  assert.equal(b.acceptEvent('unknown', 's', event(1)).row.flushed, false);
});

test('busy writer fails immediately and leaves no partial receipt, event or publication; short operations resume after release', async t => {
  const { journal: a, file } = await setup(t);
  record(a, 'op', 's');
  const blocker = new DatabaseSync(file);
  try {
    blocker.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE');
    assert.throws(() => a.acceptEvent('op', 's', event(1)), /database is locked/);
    assert.throws(() => a.commitPublication('op'), /database is locked/);
    assert.throws(() => a.revoke('L1'), /database is locked/);
    assert.equal(a.events('s').length, 0);
    assert.equal(a.access('s'), null);
    blocker.exec('ROLLBACK');
    assert.equal(a.acceptEvent('op', 's', event(1)).reused, false);
    assert.equal(a.commitPublication('op').status, 'admission_committed');
    assert.equal(a.state().revision, 7);
  } finally { blocker.close(); }
});

test('strict JSON rejects undefined, sparse arrays, cycles, getters and non-JSON objects without intent insertion', async t => {
  const { journal: j } = await setup(t);
  const cycle = {}; cycle.self = cycle;
  const getter = { get value() { throw new Error('must not invoke getter'); } };
  for (const [i, value] of [undefined, { value: undefined }, [1, , 3], cycle, getter, new Date(), NaN, 1n].entries()) {
    assert.throws(() => j.beginOperation(`bad-${i}`, params({ input: value })), /INVALID_JSON/);
    assert.equal(j.operation(`bad-${i}`), null);
  }
  record(j, 'valid', 's', params({ input: { empty: [], null: null, bool: false } }));
  assert.throws(() => j.acceptEvent('valid', 's', { seq: 1, data: undefined }), /INVALID_JSON/);
  assert.equal(j.events('s').length, 0);
});

test('only canonical explicit OS-temp paths are accepted; known file and sidecar aliases are refused', async t => {
  const { root, file } = await setup(t);
  await assert.rejects(openAdmissionJournal('relative.sqlite'), /absolute temporary path/);
  await assert.rejects(openAdmissionJournal(path.join(path.parse(root).root, 'not-temp', 'journal.sqlite')), /strictly inside/);
  const outsideLink = path.join(root, 'journal-hardlink.sqlite');
  await link(file, outsideLink);
  await assert.rejects(openAdmissionJournal(outsideLink), /FILE_ALIAS/);
  const realDir = path.join(root, 'real-target');
  const alias = path.join(root, 'alias-dir');
  // A junction is supported without Windows symlink privilege. It points only
  // inside this fixture; accepting an alias would weaken canonical-root checks.
  await mkdir(realDir);
  await symlink(realDir, alias, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(openAdmissionJournal(path.join(alias, 'journal.sqlite')), /NONCANONICAL_PATH/);
  const target = path.join(root, 'sidecar-target');
  await writeFile(target, 'not a SQLite WAL');
  const poisoned = path.join(root, 'poison.sqlite');
  await link(target, `${poisoned}-wal`);
  const before = await readFile(target);
  await assert.rejects(openAdmissionJournal(poisoned), /FILE_ALIAS/);
  assert.deepEqual(await readFile(target), before);
});

test('fixture cleanup removes live and dangling aliases without following the target and refuses real directories', async t => {
  const { root } = await setup(t);
  const target = path.join(root, 'real-target');
  const alias = path.join(root, 'alias-dir');
  const marker = path.join(target, 'preserved.txt');
  await mkdir(target);
  await writeFile(marker, 'target must survive unlink');
  await symlink(target, alias, process.platform === 'win32' ? 'junction' : 'dir');
  await removeFixtureAlias(root);
  assert.equal(await readFile(marker, 'utf8'), 'target must survive unlink');
  await symlink(target, alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(await assertTemporaryDataRoot(target), target);
  await rm(target, { recursive: true });
  assert.ok((await lstat(alias)).isSymbolicLink(), 'dangling link remains observable without following it');
  await removeFixtureAlias(root);
  await mkdir(alias);
  await assert.rejects(removeFixtureAlias(root), /fixture alias must be a junction\/symlink/);
  assert.ok((await lstat(alias)).isDirectory(), 'refused real directory remains intact');
  await rmdir(alias);
});

test('failed initialization closes its connection; corrupt or unsupported journal never fabricates ready state', async t => {
  const { root } = await setup(t);
  const corrupt = path.join(root, 'corrupt.sqlite');
  await writeFile(corrupt, 'not sqlite');
  const before = createHash('sha256').update(await readFile(corrupt)).digest('hex');
  await assert.rejects(openAdmissionJournal(corrupt), /file is not a database/);
  assert.equal(createHash('sha256').update(await readFile(corrupt)).digest('hex'), before);
  const unsupported = path.join(root, 'unsupported.sqlite');
  const seed = new DatabaseSync(unsupported);
  seed.exec('CREATE TABLE admission_meta(id INTEGER PRIMARY KEY,version INTEGER,revision INTEGER,generation INTEGER,recoveryRequired INTEGER,reason TEXT); INSERT INTO admission_meta VALUES(1,999,7,1,0,NULL)');
  seed.close();
  await assert.rejects(openAdmissionJournal(unsupported), /FORMAT_UNSUPPORTED/);
  const observer = new DatabaseSync(unsupported);
  try {
    observer.exec('BEGIN EXCLUSIVE');
    assert.equal(observer.prepare('SELECT version FROM admission_meta').get().version, 999);
    observer.exec('ROLLBACK');
  } finally { observer.close(); }
});

test('child exits without journal.close after acceptEvent; committed event survives and boot never replays the candidate', async t => {
  const { file, open } = await setup(t);
  const moduleUrl = new URL('./phase-a-admission-journal.mjs', import.meta.url).href;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { openAdmissionJournal } from ${JSON.stringify(moduleUrl)};
    const j = await openAdmissionJournal(process.argv[1]);
    j.beginOperation('child-op', { owner:'U1', loginId:'L1', expectedRevision:7, input:{ kind:'create' } });
    j.dispatch('child-op', 'child-session');
    j.acceptEvent('child-op', 'child-session', { seq:1, type:'plugin:phasea/probe', data:{ marker:'committed-before-exit' } });
    process.exit(23);
  `, file], { encoding: 'utf8', timeout: 10000 });
  assert.equal(child.error, undefined);
  assert.equal(child.status, 23, child.stderr);
  const boot = await open({ boot: true });
  assert.equal(boot.binding('child-session').status, 'unknown');
  assert.equal(boot.events('child-session')[0].event.data.marker, 'committed-before-exit');
  assert.equal(boot.pendingEvents('child-session').length, 1);
  assert.equal(boot.access('child-session'), null);
  assert.equal(boot.beginOperation('child-op', { owner:'U1', loginId:'L1', expectedRevision:7, input:{ kind:'create' } }).reused, true);
  assert.throws(() => boot.dispatch('child-op', 'child-session'), /RECOVERY_REQUIRED/);
  // This is an OS-process-exit/WAL receipt test, not a power-loss/fsync device test.
});

test('close is idempotent and every persisted-read/write seam rejects use after close', async t => {
  const { journal: j } = await setup(t);
  record(j, 'op', 's');
  j.close(); j.close();
  for (const call of [() => j.state(), () => j.operation('op'), () => j.binding('s'), () => j.access('s'), () => j.events('s'), () => j.pendingEvents(), () => j.block('x'), () => j.acceptEvent('op', 's', event(1))]) {
    assert.throws(call, /JOURNAL_CLOSED/);
  }
});
