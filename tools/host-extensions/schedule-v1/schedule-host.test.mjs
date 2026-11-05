import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, writeFile, symlink, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { install } from './install.mjs';

const source = process.env.DSH_SCHEDULE_TEST_HOST;
if (!source) throw new Error('Set DSH_SCHEDULE_TEST_HOST to the unmodified DSH 0.2.1-rc.2 installation. Tests only patch a controlled .tmp copy.');
const sourceRoot = resolve(source);
const requireHost = createRequire(join(sourceRoot, 'package.json'));
const loadHost = (name) => import(pathToFileURL(requireHost.resolve(name)).href);
let work, fixtureHost, schedule, Context, DomainFacility, JsonStorageBackend, remoteMethods;

before(async () => {
  await mkdir('.tmp', { recursive: true });
  work = await mkdtemp(resolve('.tmp/schedule-extension-'));
  fixtureHost = join(work, 'host');
  const packageRoot = join(fixtureHost, 'node_modules/@deepseek-ai/dsh-schedule');
  await mkdir(fixtureHost, { recursive: true });
  await cp(join(sourceRoot, 'package.json'), join(fixtureHost, 'package.json'));
  await cp(join(sourceRoot, 'node_modules/@deepseek-ai/dsh-schedule'), packageRoot, { recursive: true });
  // Dependency resolution only; extension target files are regular copied files.
  for (const scope of ['@deepseek-ai', '@js-temporal']) {
    await symlink(join(sourceRoot, 'node_modules', scope), join(packageRoot, 'node_modules', scope), process.platform === 'win32' ? 'junction' : 'dir');
  }
  const check = await install(fixtureHost);
  assert.equal(check.state, 'pending');
  assert.equal((await install(fixtureHost, { apply: true })).state, 'applied');
  schedule = await import(pathToFileURL(join(packageRoot, 'lib/index.js')).href);
  ({ Context } = await loadHost('@deepseek-ai/cordis'));
  ({ DomainFacility } = await loadHost('@deepseek-ai/dsh-storage-domain'));
  ({ JsonStorageBackend } = await loadHost('@deepseek-ai/dsh-storage-json'));
  ({ remoteMethods } = await loadHost('@deepseek-ai/dsh-typert-protocol'));
});

after(async () => {
  // mkdtemp returned and retained the exact root; never remove the source host.
  if (work && work.startsWith(resolve('.tmp') + (process.platform === 'win32' ? '\\' : '/'))) {
    await rm(work, { recursive: true, force: true });
  }
});

async function harness(dataRoot) {
  const ctx = new Context();
  const messages = [];
  let acknowledge = true;
  const backend = new JsonStorageBackend(dataRoot);
  ctx.provide('storage', { backend: { get: () => backend } });
  const domains = new DomainFacility(ctx, { backend: 'json' });
  ctx.provide('storageDomain', domains);
  ctx.provide('sessionPersistence', {});
  ctx.provide('agents', { get: () => undefined, withoutInitiator: (fn) => fn() });
  ctx.provide('sessions', {
    flush: async () => {
      if (!acknowledge) return false;
      await mkdir(dataRoot, { recursive: true });
      await writeFile(join(dataRoot, 'inbox.json'), JSON.stringify(messages));
      return true;
    },
  });
  ctx.provide('sessionController', {
    resolveAgent: async () => ({ agent: { session: { id: 'session-one' }, followup: (message) => messages.push(message) } }),
  });
  const service = new schedule.ScheduleService(ctx, {});
  await service.getDomain();
  await drain(service);
  return {
    service, messages, domains, ctx,
    setAcknowledge(value) { acknowledge = value; },
    async close() {
      service.stopping = true;
      await service.runtime.dispose();
      await service.chain;
      await domains.closeAll();
      await backend.close();
      await ctx.fiber.dispose();
    },
  };
}
async function drain(service) {
  // requestDrive schedules a microtask then joins the same FIFO chain.
  await Promise.resolve();
  await service.chain;
  await Promise.resolve();
  await service.chain;
}
async function create(service, extra = {}) {
  return service.create('session-one', { title: 'Original task', prompt: 'Do the useful work', every_seconds: 3600, ...extra });
}
function request(record, expectedStatus = 'active') {
  return { id: record.id, sessionId: 'session-one', expected: record, expectedStatus };
}
async function withHarness(name, fn) {
  const h = await harness(join(work, name));
  try { await fn(h); } finally { await h.close(); }
}

test('installer is idempotent and rejects altered patched files before writing', async () => {
  assert.equal((await install(fixtureHost)).state, 'already-applied');
  assert.deepEqual((await install(fixtureHost, { apply: true })).changedFiles, []);
  const packageRoot = join(fixtureHost, 'node_modules/@deepseek-ai/dsh-schedule');
  const interruptedFile = join(packageRoot, 'lib/typert.host.js');
  await writeFile(interruptedFile, await readFile(join(packageRoot, '.dsh-mobile-schedule-v1-upstream/lib/typert.host.js'), 'utf8'));
  assert.deepEqual((await install(fixtureHost)).changedFiles, ['lib/typert.host.js']);
  assert.equal((await install(fixtureHost, { apply: true })).state, 'applied');
  const target = join(fixtureHost, 'node_modules/@deepseek-ai/dsh-schedule/lib/mobile-schedule-v1/runtime.mjs');
  const original = await readFile(target, 'utf8');
  await writeFile(target, original + '\n// foreign modification\n');
  await assert.rejects(install(fixtureHost, { apply: true }), /Refusing modified extension\/host artifact/);
  await writeFile(target, original);
  const hostPackagePath = join(fixtureHost, 'package.json');
  const hostPackage = await readFile(hostPackagePath, 'utf8');
  await writeFile(hostPackagePath, JSON.stringify({ ...JSON.parse(hostPackage), version: '0.2.2' }));
  await assert.rejects(install(fixtureHost, { apply: true }), /Unsupported host/);
  await writeFile(hostPackagePath, hostPackage);
  assert.equal((await install(sourceRoot)).state, 'pending');
});

test('real host and client remote metadata expose parsers, paused catalog and CAS', async () => {
  const root = join(fixtureHost, 'node_modules/@deepseek-ai/dsh-schedule/lib');
  const { TYPERT_REMOTE } = await import(pathToFileURL(join(root, 'typert.remote-client.js')).href);
  const { TYPERT } = await import(pathToFileURL(join(root, 'typert.host.js')).href);
  const names = TYPERT_REMOTE.descriptors.map((item) => item.endpoint ?? item.name);
  assert.equal(TYPERT.invocations.length, 9);
  assert.equal(names.length, 9);
  // Exact generated API shape is inspected below, not invented remote methods.
  const methods = TYPERT_REMOTE.methods;
  assert.ok(methods);
  await withHarness('remote', async ({ service }) => {
    assert.deepEqual(service.capabilities(), { version: 1, pause: true, resume: true, run: true });
    const markers = remoteMethods(service).map((item) => item.method);
    for (const name of ['capabilities', 'pause', 'resume', 'run']) assert.ok(markers.includes(name));
    const record = await create(service);
    const control = request(record);
    for (const name of ['pause', 'resume']) {
      assert.deepEqual(methods[`schedule/${name}`].input({ strict: true }).create().parse({ request: control }), { request: control });
      assert.throws(() => methods[`schedule/${name}`].input({ strict: true }).create().parse({ request: { ...control, expectedStatus: undefined } }));
    }
    for (const name of ['update', 'delete']) {
      assert.equal(methods[`schedule/${name}`].input({ strict: true }).create().parse({ request: control }).request.expectedStatus, 'active');
    }
    const paused = await service.pause(control);
    const catalog = await service.catalog();
    assert.equal(methods['schedule/catalog'].result.create().parse(catalog)[0].status, 'paused');
    methods['schedule/pause'].result.create().parse(paused);
    methods['schedule/run'].result.create().parse({ id: record.id, requestId: 'r', outcome: 'unknown' });
    assert.throws(() => methods['schedule/run'].result.create().parse({ id: record.id, requestId: 'r', outcome: 'unknown', messageId: 'unacknowledged' }));
    methods['schedule/delete'].result.create().parse({ id: record.id, deleted: false, code: 'schedule_conflict' });
    assert.throws(() => methods['schedule/run'].input({ strict: true }).create().parse({ request: { ...control, requestId: 'r', unexpected: true } }));
    assert.ok(TYPERT.model.services[0].members.some((member) => member.name === 'run'));
  });
});

test('patched public and generated remote declarations type-check for real consumers', async () => {
  const compiler = createRequire(resolve('package.json')).resolve('typescript/bin/tsc');
  const input = join(fixtureHost, 'extension-types-smoke.mts');
  await writeFile(input, `import { TYPERT_REMOTE } from '@deepseek-ai/dsh-schedule/remote';
import type { ScheduleService } from '@deepseek-ai/dsh-schedule';
import type { ScheduleRunResult } from '@deepseek-ai/dsh-schedule/client';
declare const service: ScheduleService;
const caps: { version: 1 } = service.capabilities();
TYPERT_REMOTE.methods['schedule/capabilities'];
TYPERT_REMOTE.methods['schedule/pause'];
TYPERT_REMOTE.methods['schedule/resume'];
TYPERT_REMOTE.methods['schedule/run'];
declare const result: ScheduleRunResult;
if ('outcome' in result && result.outcome === 'accepted') {
  const messageId: string = result.messageId;
}
if ('outcome' in result && result.outcome === 'unknown') {
  // @ts-expect-error unknown deliberately has no acknowledged message identity.
  result.messageId;
}
`);
  const result = spawnSync(process.execPath, [compiler, '--noEmit', '--strict', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--target', 'ES2022', '--skipLibCheck', input], { stdio: 'inherit' });
  assert.ifError(result.error);
  assert.equal(result.status, 0);
});

test('pause/resume retain original id, rule, history; complete record and status CAS reject stale cards', async () => {
  await withHarness('controls', async ({ service }) => {
    const record = await create(service);
    const paused = await service.pause(request(record));
    assert.equal(paused.status, 'paused');
    assert.deepEqual(paused.record, record);
    assert.equal((await service.list({ sessionId: 'session-one' })).length, 0);
    assert.equal((await service.catalog())[0].status, 'paused');
    assert.equal((await service.pause(request(record))).code, 'schedule_conflict');
    assert.equal((await service.resume(request({ ...record, title: 'Stale' }, 'paused'))).code, 'schedule_conflict');
    assert.equal((await service.resume({ ...request(record, 'paused'), sessionId: 'other' })).code, 'schedule_not_found');
    const same = await service.pause(request(record, 'paused'));
    assert.equal(same.changed, false);
    assert.equal((await service.resume(request(record, 'paused'))).status, 'active');
    assert.equal((await service.history({ id: record.id, sessionId: 'session-one', limit: 100 })).records.length, 0);
  });
});

test('paused title/prompt/timing edits retain paused state and CAS protects update/delete', async () => {
  await withHarness('editing', async ({ service }) => {
    const record = await create(service);
    await service.pause(request(record));
    assert.equal((await service.update({ ...request(record), title: 'Stale edit' })).code, 'schedule_conflict');
    assert.equal((await service.delete(request(record))).code, 'schedule_conflict');
    const changed = await service.update({ ...request(record, 'paused'), title: 'Changed', prompt: 'New instruction', change: { kind: 'every', every_seconds: 7200 } });
    assert.equal(changed.updated, true);
    assert.equal(changed.record.id, record.id);
    assert.equal((await service.catalog())[0].status, 'paused');
    assert.equal((await service.delete(request(record, 'paused'))).code, 'schedule_conflict');
    assert.equal((await service.delete(request(changed.record, 'paused'))).deleted, true);
  });
});

test('run uses original schedule and durable history once, preserves next target; concurrent replay deduplicates', async () => {
  const dataRoot = join(work, 'accepted');
  let h = await harness(dataRoot);
  let record, result, run;
  try {
    record = await create(h.service);
    await h.service.pause(request(record));
    run = { ...request(record, 'paused'), requestId: 'manual-one' };
    const results = await Promise.all([h.service.run(run), h.service.run(run), h.service.run(run)]);
    result = results[0];
    assert.equal(result.outcome, 'accepted');
    assert.deepEqual(results, [result, result, result]);
    assert.equal(h.messages.length, 1);
    assert.equal(JSON.parse(await readFile(join(dataRoot, 'inbox.json'), 'utf8')).length, 1);
    const row = (await h.service.catalog())[0];
    assert.equal(row.status, 'paused');
    assert.equal(row.scheduledAt, record.scheduledAt);
    assert.equal(row.id, record.id);
    const history = await h.service.history({ id: record.id, sessionId: 'session-one', limit: 100 });
    assert.equal(history.records.length, 1);
    assert.equal(history.records[0].messageId, result.messageId);
    assert.equal((await h.service.run({ ...run, expected: { ...record, title: 'Changed identity' } })).code, 'request_conflict');
  } finally { await h.close(); }
  h = await harness(dataRoot);
  try {
    assert.deepEqual(await h.service.run(run), result);
    assert.equal(h.messages.length, 0);
    assert.equal((await h.service.catalog())[0].status, 'paused');
  } finally { await h.close(); }
});

test('unknown flush outcome is durably reserved across restart and never redelivers', async () => {
  const dataRoot = join(work, 'unknown');
  let h = await harness(dataRoot);
  let run;
  try {
    const record = await create(h.service);
    await h.service.pause(request(record));
    run = { ...request(record, 'paused'), requestId: 'ambiguous-one' };
    h.setAcknowledge(false);
    assert.equal((await h.service.run(run)).outcome, 'unknown');
    assert.equal(h.messages.length, 1);
    h.setAcknowledge(true);
    assert.equal((await h.service.run(run)).outcome, 'unknown');
    assert.equal(h.messages.length, 1);
    assert.equal((await h.service.history({ id: record.id, sessionId: 'session-one', limit: 100 })).records.length, 0);
  } finally { await h.close(); }
  h = await harness(dataRoot);
  try {
    assert.equal((await h.service.run(run)).outcome, 'unknown');
    assert.equal(h.messages.length, 0);
  } finally { await h.close(); }
});

test('manual history commit failure stays unknown and reservation write failure never sends', async () => {
  await withHarness('write-failures', async ({ service, messages }) => {
    const record = await create(service);
    await service.pause(request(record));
    const tasks = (await service.getDomain()).table('tasks');
    const realPut = tasks.put.bind(tasks);
    let writes = 0;
    tasks.put = async (...args) => { if (++writes === 2) throw new Error('injected final write failure'); return realPut(...args); };
    const run = { ...request(record, 'paused'), requestId: 'commit-failure' };
    assert.equal((await service.run(run)).outcome, 'unknown');
    assert.equal((await service.run(run)).outcome, 'unknown');
    assert.equal(messages.length, 1);
    tasks.put = async () => { throw new Error('injected reservation failure'); };
    await assert.rejects(service.run({ ...run, requestId: 'reservation-failure' }), /injected reservation failure/);
    assert.equal(messages.length, 1);
    tasks.put = realPut;
  });
});

test('single existing runtime excludes paused tasks and resume delivers latest overdue occurrence once', async () => {
  await withHarness('timer', async ({ service, messages }) => {
    const record = await create(service);
    await service.pause(request(record));
    const tasks = (await service.getDomain()).table('tasks');
    const current = tasks.get(record.id);
    const overdue = { ...record, scheduledAt: new Date(Date.now() - 7_200_000).toISOString() };
    await service.serialize(() => tasks.put(record.id, { ...current, record: overdue }));
    await service.serialize(() => service.runtime.drive());
    assert.equal(messages.length, 0);
    await service.resume(request(overdue, 'paused'));
    await drain(service);
    assert.equal(messages.length, 1);
    assert.ok(Date.parse((await service.catalog())[0].scheduledAt) > Date.now());
    assert.equal((await service.history({ id: record.id, sessionId: 'session-one', limit: 100 })).records.length, 1);
  });
});

test('archive removes paused schedules so they cannot later resume', async () => {
  await withHarness('archive', async ({ service }) => {
    const record = await create(service);
    await service.pause(request(record));
    await service.stopSessionTasks('session-one');
    assert.equal((await service.catalog()).length, 0);
    assert.equal((await service.resume(request(record, 'paused'))).code, 'schedule_not_found');
  });
});
