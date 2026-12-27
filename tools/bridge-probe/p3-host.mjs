// All faults target children created here, inside p3-namespace.sh.
import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { appendFileSync, cpSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { networkInterfaces, release } from 'node:os';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { startProbeGateway } from './p3-gateway-fixture.mjs';
import { probeRegistry } from './p3-registry.mjs';
import { fixture } from './p3-versions.mjs';
import { checkBridgeRuntime } from './runtime.mjs';

const scratch = realpathSync(process.env.HOME);
assert.equal(process.platform, 'linux');
assert.equal(process.pid, 1);
assert.equal(dirname(scratch), join(process.cwd(), '.tmp'));
assert.deepEqual(Object.keys(networkInterfaces()).sort(), ['cetus0', 'lo']);
assert.equal(readFileSync('/etc/hosts', 'utf8'), '127.0.0.1 localhost gateway.fixture.example.com\n');
const cli = realpathSync(process.argv[2]);
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = path => hash(readFileSync(path));
const file = join(scratch, 'events.jsonl');
let serial = 0;
const name = '@dsh-mobile/bridge';
function record(action, details = {}) {
  const row = JSON.stringify({ seq: ++serial, at: new Date().toISOString(), elapsedMs: Math.round(performance.now()), action, ...details })
    .replaceAll(scratch, '<lab>').replaceAll(cli, '<cli>').replaceAll(process.cwd(), '<repo>')
    .replace(/(token=|Bearer )[A-Za-z0-9_.%-]+/gi, '$1[redacted]');
  appendFileSync(file, row + '\n');
  console.log(serial, action, details.version ?? '', details.label ?? '');
}

function snapshotFiles(dir) {
  const files = readdirSync(dir, { recursive: true }).sort().filter(p => lstatSync(join(dir, p)).isFile());
  return { count: files.length, digest: hash(JSON.stringify(files.map(p => [p, digest(join(dir, p))]))) };
}
const dsh = checkBridgeRuntime(cli);
const components = ['cordis', 'dsh-plugin-manager', 'dsh-app-boot', 'dsh-session-persistence-jsonl'].map(id => {
  const base = join(cli, 'node_modules/@deepseek-ai', id);
  const pkg = read(join(base, 'package.json'));
  assert.equal(pkg.name, `@deepseek-ai/${id}`);
  if (id !== 'cordis') assert.equal(pkg.version, dsh);
  return [id, pkg.version, digest(join(base, 'lib/index.js'))];
});
record('environment', { node: process.version, kernel: release(), pnpm: execFileSync('pnpm', ['-v'], { encoding: 'utf8' }).trim(),
  dsh, source: `npm:@deepseek-ai/dsh@${dsh}`, boot: digest(join(cli, 'lib/profile-boot.js')), components });
const gitMode = process.argv[3] === 'market';
const registry = await probeRegistry(join(scratch, 'artifacts'), gitMode);
const market = gitMode ? await (await import('./p3-market.mjs')).serveMarket(scratch, registry, cli) : null;
let gateway = await startProbeGateway(scratch);
const children = new Set();
const directory = label => join(scratch, label);
const profile = label => join(directory(label), '.dsh/profiles/p3-lab');
const statePath = label => join(directory(label), 'data/bridge-state.json');
const history = label => join(directory(label), '.dsh/sessions');
const ports = { manager: 23300, sibling: 23400, cold: 23500 };

function setup(label) {
  const dir = profile(label);
  mkdirSync(dir, { recursive: true });
  mkdirSync(history(label));
  const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'];
  if (market) bundles.push('@deepseek-ai/dsh-experimental-plugin-market-bundle');
  if (label === 'cold') bundles.push(name);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'dsh-profile-p3-lab', private: true,
    dependencies: label === 'cold' ? { [name]: 'link:../../../slots/current' } : {}, dsh: { profile: { bundles } } }));
  writeFileSync(join(dir, 'pnpm-workspace.yaml'), `packages: ['.']\nnodeLinker: hoisted\nautoInstallPeers: false\nignoreScripts: true\nfetchRetries: 0\n`);
  const patch = [{ id: 'plugin-manager', config: { registry: registry.url, fallbackRegistries: [] } },
    { id: 'session-persistence-jsonl', disabled: true },
    { id: 'mobile-platform-provider', disabled: false, config: { runtimeRoot: cli, root: history(label) } },
    { id: 'mobile-bridge', config: { host: '100.80.1.9', port: ports[label] + 1, adminHost: '127.0.0.1',
      adminPort: ports[label] + 2, dataDir: join(directory(label), 'data'), platformHistoryRoot: history(label),
      platformProviderEnabled: true, platformOrigin: gateway.origin, platformId: gateway.issuer } }];
  if (market) {
    writeFileSync(join(directory(label), '.gitconfig'), `[http]\n\tsslCAInfo = ${market.caFile}\n`, { flag: 'wx' });
    patch.push({ id: 'plugin-market', config: { indexes: [label === 'manager' ? market.index : market.jsonUrl] } });
  }
  if (label !== 'manager') patch.push({ id: 'hmr', disabled: true });
  if (label === 'cold') for (const id of ['schedule', 'goal-round-driver', 'mcp-manager']) patch.push({ id, disabled: true });
  writeFileSync(join(dir, 'cordis.patch.yml'), JSON.stringify(patch, null, 2));
}

async function launch(label, crash = '') {
  const root = directory(label);
  const child = fork(join(import.meta.dirname, 'p3-profile.mjs'), [], { cwd: root, silent: true, env: {
    HOME: root, DSH_HOME: join(root, '.dsh'), DSH_TELEMETRY_DISABLED: '1', PATH: process.env.PATH,
    NODE_EXTRA_CA_CERTS: market?.caFile ?? gateway.caFile, PROBE_CLI: cli, PROBE_REGISTRY: registry.url,
    ...market && { PROBE_INDEX: label === 'manager' ? market.index : market.jsonUrl, GIT_SSL_CAINFO: market.caFile,
      GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1' },
    PROBE_PORT: String(ports[label]), PROBE_CRASH: crash, npm_config_registry: registry.url, CI: 'true' } });
  children.add(child);
  let log = '';
  const collect = chunk => { log = (log + chunk).slice(-8192); };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  let receive;
  const wait = () => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}: timeout`)), 90_000);
    receive = message => { clearTimeout(timer); resolve(message); };
  });
  const ready = wait();
  child.on('message', message => {
    if (message.event) record('manager-state', message);
    else receive(message);
  });
  const exited = new Promise(resolve => child.once('exit', (code, signal) => {
    children.delete(child);
    const exit = { code, signal, label, pid: child.pid };
    record('exit', exit);
    if (code) record('startup-diagnostic', { digest: hash(log), importFailed: log.includes('p3-fixture-import'), applyFailed: log.includes('p3-fixture-apply') });
    receive({ exit });
    resolve(exit);
  }));
  const start = await ready;
  if (!start.started) return { ...start, exited };
  const run = async (action = 'inspect', version) => {
    assert(children.has(child));
    const result = wait();
    child.send({ action, version });
    const message = await result;
    record(`${label}-${action}`, { version, ...message });
    assert(!message.failure, message.failure);
    return message;
  };
  return { run, pid: child.pid, exited, async stop() {
    if (children.has(child)) child.kill('SIGTERM');
    const exit = await exited;
    assert.equal(exit.code, 0);
  } };
}

async function readiness(label, localOnly = false) {
  const dir = join(directory(label), 'data');
  const { host, tls, hostBootCount } = read(statePath(label));
  const token = readFileSync(join(dir, 'admin.token'), 'utf8').trim();
  const get = async endpoint => {
    const res = await fetch(`http://127.0.0.1:${ports[label] + 2}/admin/${endpoint}`, {
      redirect: 'error', headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(2000) });
    assert.equal(res.status, 200);
    return res.json();
  };
  const health = await get('health'), info = await get('info'), debug = await get('debug');
  assert.equal(info.host.hostId, host.hostId);
  assert.equal(info.host.dshVersion, dsh);
  assert.equal(info.tlsFp, tls.spkiFingerprint);
  let pinned = false;
  const mobile = await new Promise((resolve, reject) => {
    const socket = new WebSocket(`wss://100.80.1.9:${ports[label] + 1}/mobile/v3`, { ca: tls.certPem, handshakeTimeout: 2500 });
    socket.once('upgrade', response => {
      const cert = new X509Certificate(response.socket.getPeerCertificate().raw);
      const der = cert.publicKey.export({ format: 'der', type: 'spki' });
      pinned = createHash('sha256').update(der).digest('base64url') === tls.spkiFingerprint;
    });
    socket.once('unexpected-response', (_, res) => { res.destroy(); resolve(res.statusCode); });
    socket.once('open', () => { socket.terminate(); resolve(101); });
    socket.on('error', error => error.code === 'ECONNRESET' ? resolve('reset') : reject(error));
  });
  const report = gateway.store.db.prepare('SELECT registered_at,observed_at,report FROM platform_version_observations WHERE target_id=?').get(host.hostId);
  const observation = report?.report && JSON.parse(report.report);
  if (mobile === 101) assert(pinned);
  return { label, health: health.ok, candidateCode: health.p3Fixture === true, mobile, pinned, hostBootCount,
    registeredAt: report?.registered_at, observedAt: report?.observed_at, reference: observation?.actualReference,
    busy: observation?.busy, reportedHealth: observation?.health, upgradeCapabilities: observation?.upgradeCapabilities,
    hostId: host.hostId, identity: hash(JSON.stringify([host, tls])), version: info.host.bridgeVersion,
    dsh: info.host.dshVersion, owner: debug.owner?.ready, reason: debug.platform?.reason,
    conditions: debug.platform?.subConditions, gateway: localOnly ? null : gateway.snapshot(host.hostId) };
}

async function check(label, approve = false) {
  let result = await readiness(label);
  record('admission', result);
  if (approve) record('approval', await gateway.approve(result.hostId));
  for (let i = 0; i < 120 && !(result.owner && result.reason === 'ok' && result.gateway.online); i++) {
    await delay(250);
    result = await readiness(label);
  }
  record('ready', result);
  assert(result.owner && result.health && result.mobile === (label === 'cold' ? 'reset' : 101) && result.gateway.fixedOwner && result.gateway.online);
  assert(result.reason === 'ok' && result.conditions.providerIdentity && result.conditions.floorMatch && !result.conditions.coordinatedTest);
  assert.equal(result.version, result.gateway.bridgeVersion);
  return result;
}

// The management API may report applied before the replacement listeners settle. Only retry reads.
async function afterUpdate(version) {
  const until = performance.now() + 15_000;
  for (;;) {
    try {
      const status = await readiness('manager');
      if (status.mobile === 101 || performance.now() >= until) return status;
      record('manager-recheck', { version, reason: status.reason, mobile: status.mobile });
    } catch (error) {
      const code = error.cause?.code ?? error.code;
      if (!['ECONNREFUSED', 'ECONNRESET', 'UND_ERR_SOCKET'].includes(code) || performance.now() >= until) throw error;
      record('manager-recheck', { version, code });
    }
    await delay(300);
  }
}

async function managerProbe() {
  for (const [version, { sha256, sizeBytes }] of Object.entries(registry.packages)) record('artifact', { version, sha256, sizeBytes });
  setup('manager');
  const host = await launch('manager');
  assert(host.run);
  await host.run();
  const installed = await host.run('install');
  assert.equal(installed.observation?.spec, fixture.base);
  assert(installed.observation.bound);
  const first = await check('manager', true);
  const modules = join(profile('manager'), 'node_modules');
  const template = join(scratch, 'template');
  cpSync(modules, template, { recursive: true });
  const cold = coldProbe(template).then(() => null, error => { record('cold-failed', { message: error.stack }); return error; });
  const sibling = noHmrProbe().then(() => null, error => { record('no-hmr-failed', { message: error.stack }); return error; });
  const removed = await host.run('remove');
  assert.equal(removed.observation.previousAlive, false);
  assert.equal(removed.observation.persistence, false);
  assert.equal(removed.observation.provider, false);
  assert.equal(removed.observation.resources.TCPServerWrap, 1);
  await assert.rejects(readiness('manager'), /fetch failed/);
  const reinstalled = await host.run('install');
  assert.notEqual(reinstalled.observation.bound?.providerGeneration, installed.observation.bound.providerGeneration);
  assert.equal((await check('manager')).identity, first.identity);
  for (const version of [fixture.downloadFailure, fixture.applyFailure, fixture.importFailure, fixture.upgrade]) {
    const update = await host.run('update', version);
    assert(update.observation);
    const status = await afterUpdate(version);
    record('after-update', { requested: version, status });
    const success = version === fixture.upgrade;
    assert.equal(update.result.target.application, success ? 'applied' : 'failed');
    if (!success) assert.equal(update.result.restore.application, 'applied');
    assert.equal(status.version, success ? version : fixture.base);
    assert.equal(status.mobile, 101);
    assert.equal(status.candidateCode, success);
    assert.equal(status.identity, first.identity);
  }
  const crash = await host.run('crash', fixture.applyFailure);
  assert.equal(crash.exit?.signal, 'SIGKILL');
  const restarted = await launch('manager');
  const observed = (await restarted.run()).observation;
  assert(!observed.bound && !observed.spec && !observed.persistence);
  record('manager-crash-gap', { autoRestored: false, stillRegistered: gateway.snapshot(first.hostId) });
  await restarted.stop();
  for (const failure of await Promise.all([cold, sibling])) if (failure) throw failure;
}

async function noHmrProbe() {
  const label = 'sibling';
  setup(label);
  const empty = await launch(label);
  const installed = await empty.run('install');
  assert(!installed.observation.hmr && installed.observation.packageVersion === fixture.base);
  await empty.stop();
  const sibling = await launch(label);
  const initial = (await sibling.run()).observation;
  assert(!initial.hmr && initial.bound.bridgeVersion === fixture.base);
  const healthy = await check(label, true);
  const updated = await sibling.run('update', fixture.applyFailure);
  const live = await readiness(label);
  record('no-hmr-disk-vs-running', { applied: updated.result.target.application, selected: updated.observation.packageVersion,
    running: live.version, admitted: live.mobile, identityPreserved: live.identity === healthy.identity });
  assert.equal(updated.result.target.application, 'restart-required');
  assert.equal(updated.observation.packageVersion, fixture.applyFailure);
  assert.equal(live.version, fixture.base);
  assert.equal(live.mobile, 101);
  await sibling.stop();
  for (let restart = 1; restart <= 2; restart++) {
    const failed = await launch(label);
    const info = (await failed.run()).observation;
    assert(info.rows.some(([id, phase]) => id === name && phase === 'failed'));
    assert.equal(info.packageVersion, fixture.applyFailure);
    await assert.rejects(readiness(label), /fetch failed/);
    record('no-hmr-restart', { restart, autoRestored: false, provider: info.provider, rows: info.rows });
    await failed.stop();
  }
}

// A separate context has neither the Bridge lease nor any Agent in the running profile.
async function independentWriter(host, label = 'cold') {
  const load = createRequire(join(cli, 'package.json'));
  const { Context } = await import(load.resolve('@deepseek-ai/cordis'));
  const { buildSessionHeader } = await import(load.resolve('@deepseek-ai/dsh-session'));
  const { JsonlSessionPersistence } = await import(load.resolve('@deepseek-ai/dsh-session-persistence-jsonl'));
  const ctx = new Context();
  const before = (await host.run()).observation;
  assert.equal(before.agents, 0);
  try {
    const backend = new JsonlSessionPersistence(ctx, { root: history(label), compression: 'zstd' });
    const handle = await backend.create(buildSessionHeader('p3-independent', { cwd: directory(label) }));
    try { await handle.flush(); } finally { await handle.close(); }
  } finally { await ctx.fiber.dispose(); }
  const after = (await host.run()).observation;
  assert(after.bound, 'running provider could not read the independent artifact');
  record('independent-writer', { writerPid: process.pid, hostPid: host.pid, agents: after.agents,
    before: before.bound.sessions, after: after.bound.sessions, sameDomain: before.bound.physicalDomain === after.bound.physicalDomain });
  assert.equal(after.agents, 0);
  assert.equal(after.bound.physicalDomain, before.bound.physicalDomain);
  assert.equal(after.bound.sessions, before.bound.sessions + 1);
}

async function coldProbe(template) {
  // Fixed artifacts generated above, with the exact dependency installation resolved by pluginManager.
  const label = 'cold', root = directory(label);
  const slot = version => join(root, 'slots', version);
  const link = slot('current');
  const patch = join(profile(label), 'cordis.patch.yml');
  setup(label);
  cpSync(template, join(root, 'node_modules'), { recursive: true, filter: path => path !== join(template, name) });
  mkdirSync(join(profile(label), 'node_modules/@dsh-mobile'), { recursive: true });
  symlinkSync(link, join(profile(label), 'node_modules', name));
  for (const version of [fixture.base, fixture.upgrade, fixture.applyFailure, fixture.interrupted]) {
    const artifact = registry.packages[version];
    assert.equal(digest(artifact.path), artifact.sha256);
    mkdirSync(slot(version), { recursive: true });
    execFileSync('tar', ['-xzf', artifact.path, '--strip-components=1', '-C', slot(version)]);
  }
  const select = version => {
    symlinkSync(slot(version), `${link}.tmp`);
    renameSync(`${link}.tmp`, link);
    assert.equal(realpathSync(link), slot(version));
    record('fixture-link', { version, inode: statSync(link).ino, sha256: registry.packages[version].sha256, patch: digest(patch) });
  };
  const configHash = digest(patch);
  const data = join(root, 'data');
  const stopped = () => ({ data: snapshotFiles(data), history: snapshotFiles(history(label)),
    anchor: digest(join(root, `.dsh/.cetus-domain-${hash('sessions')}.sqlite`)),
    config: digest(patch), profile: digest(join(profile(label), 'package.json')), registry: snapshotFiles(join(root, 'node_modules')) });
  let baseline;
  async function boot(version, approve = false) {
    const host = await launch(label);
    assert(host.run, 'cold profile failed to boot');
    const { observation } = await host.run();
    assert.equal(observation.install, `slots/${version}`);
    assert.equal(observation.bound?.bridgeVersion, version);
    assert(!observation.scheduler && !observation.hmr && observation.agents === 0);
    assert.equal(observation.resources.TCPServerWrap, 3);
    for (const module of ['index', 'platform-provider', 'bridge', 'types']) {
      const path = join(slot(version), 'lib', module + '.js');
      assert.deepEqual(observation.loaded.filter(row => row.file === relative(root, path)).map(row => row.sha256), [digest(path)]);
    }
    await assert.rejects(fetch('http://127.0.0.1:23500/', { signal: AbortSignal.timeout(2000) }), /fetch failed/);
    let ready = await check(label, approve);
    // Initial approval can invalidate the first observation. Check the actual update and rollback
    // against their own post-registration samples, allowing a full 30 s maintenance tick.
    if (!approve) {
      const until = performance.now() + 45_000;
      while (!ready.observedAt && performance.now() < until) {
        await delay(500);
        ready = await readiness(label);
      }
      assert(ready.observedAt && ready.observedAt >= ready.registeredAt && ready.reference === observation.bound.tree);
      assert(ready.mobile === 'reset' && ready.reason === 'ok' && ready.gateway.online && ready.gateway.bridgeVersion === version);
      record('registered-tree', { version, pid: host.pid, registeredAt: ready.registeredAt, observedAt: ready.observedAt,
        reference: ready.reference, busy: ready.busy, reportedHealth: ready.reportedHealth, upgradeCapabilities: ready.upgradeCapabilities });
    }
    const internal = await host.run('internal-handshake');
    assert.equal(internal.result, 101);
    assert.equal(ready.candidateCode, version === fixture.upgrade);
    const facts = { identity: ready.identity, physicalDomain: observation.bound.physicalDomain, data: statSync(data).ino,
      config: digest(patch), dependencies: observation.dependencies, sessions: observation.bound.sessions };
    assert.equal(facts.config, configHash);
    if (!baseline) baseline = facts;
    else assert.deepEqual(facts, baseline);
    await host.run('open-fixture');
    const released = await readiness(label);
    assert.equal(released.mobile, 101);
    record('fixture-open', { pid: host.pid, version, tree: observation.bound.tree, mobile: released.mobile, pinned: released.pinned, facts });
    return { ...host, tree: observation.bound.tree };
  }
  select(fixture.base);
  const first = await boot(fixture.base, true);
  // A redirect while a process is live does not change its imports. Inspect it before any restart.
  select(fixture.upgrade);
  const stillOld = await readiness(label);
  assert.equal(stillOld.version, fixture.base);
  assert.equal(stillOld.candidateCode, false);
  record('stale-process', { pid: first.pid, selected: read(join(link, 'package.json')).version, running: stillOld.version });
  select(fixture.base);
  await first.run('close-fixture');
  assert.equal((await readiness(label)).mobile, 'reset');
  await first.stop();
  select(fixture.upgrade);
  const second = await boot(fixture.upgrade);
  assert.notEqual(first.tree, second.tree);
  await second.run('close-fixture');
  await second.stop();
  const point = stopped();
  select(fixture.applyFailure);
  const failed = await launch(label);
  if (failed.run) {
    const info = (await failed.run()).observation;
    assert(info.rows.some(([id, phase]) => id === name && phase !== 'active'));
    await assert.rejects(readiness(label), /fetch failed/);
    await failed.stop();
  } else assert.notEqual(failed.exit.code, 0);
  const untouched = stopped();
  record('apply-fault-point', { point, untouched });
  assert.deepEqual(untouched, point);
  // This mount only exists in this run's private mount namespace, and targets a new fixture directory.
  assert.equal(realpathSync(data), join(scratch, 'cold/data'));
  select(fixture.interrupted);
  execFileSync('mount', ['--bind', data, data]);
  try {
    execFileSync('mount', ['-o', 'remount,bind,ro', data]);
    assert.throws(() => writeFileSync(join(data, '.write-test'), '', { flag: 'wx' }), { code: 'EROFS' });
    const readOnly = await launch(label);
    const info = (await readOnly.run()).observation;
    record('readonly-data', { rows: info.rows, persistence: info.persistence, listeners: info.resources.TCPServerWrap });
    assert(info.rows.some(([id, phase]) => id === name && phase === 'failed'));
    await assert.rejects(readiness(label), /fetch failed/);
    await readOnly.stop();
  } finally { execFileSync('umount', ['--', data]); }
  assert.deepEqual(stopped(), point);
  select(fixture.upgrade);
  const restored = await boot(fixture.upgrade);
  assert.equal(restored.tree, second.tree);
  record('cold-restored', { tree: restored.tree, oldPid: second.pid, newPid: restored.pid });
  await restored.run('close-fixture');
  const current = await readiness(label);
  assert.equal(current.mobile, 'reset');
  await independentWriter(restored);
  const writing = await restored.run('pending-writer');
  assert.equal(writing.result.seenDuringCreate, 0);
  assert.equal(writing.result.durable, true);
  await restored.stop();

  // Negative control: the shipped opt-out also stops checkpoint acquisition.
  const original = readFileSync(patch);
  const config = read(patch);
  config.find(row => row.id === 'mobile-bridge').config.platformControlEnabled = false;
  writeFileSync(patch, JSON.stringify(config));
  const controlOff = await launch(label);
  let disabled = await readiness(label);
  for (let i = 0; !disabled.owner && i < 40; i++) {
    await delay(250);
    disabled = await readiness(label);
  }
  const handshake = (await controlOff.run('internal-handshake')).result;
  record('control-disabled', { disabled, handshake });
  assert(disabled.health && disabled.owner && disabled.reason === 'checkpoint-missing' && handshake === 503);
  await controlOff.stop();
  writeFileSync(patch, original);
  assert.equal(configHash, digest(patch));

  // The isolated Gateway owns this host. Queue a genuine signed policy change during the restart gap.
  const authority = join(root, 'data/platform-authority.json');
  function inspectFloor() {
    const floor = path => {
      const db = new DatabaseSync(path, { readOnly: true });
      try { return db.prepare('SELECT floor FROM owner').get().floor; } finally { db.close(); }
    };
    const witness = read(authority + '.witness');
    return { floor: floor(join(history(label), '.cetus-fixed-owner.v1')),
      anchor: floor(join(root, `.dsh/.cetus-domain-${hash('sessions')}.sqlite`)), witness: witness.generation,
      matches: witness.digest === digest(authority), revision: read(authority).policyRevision };
  }
  const before = inspectFloor();
  assert(before.matches && before.floor === before.witness && before.floor === before.anchor);
  const hostId = current.hostId;
  const operation = await gateway.admin('/api/v1/admin/control-operations', {
    type: 'instance.member.set', operationId: 'op_' + Buffer.alloc(16, 7).toString('base64url'), expectedRevision: current.gateway.desiredRevision,
    payload: { hostId, accountId: gateway.accountId, status: 'enabled' } });
  assert.equal(operation.status, 'pending_sync');
  record('control-queued', { before, gateway: gateway.snapshot(hostId) });
  select(fixture.interrupted);
  const interrupted = await launch(label, 'authority');
  const exit = await Promise.race([interrupted.exited, delay(25_000, {}, { ref: false })]);
  assert.equal(exit.signal, 'SIGKILL');
  const after = inspectFloor();
  record('control-crash-before-opening', { before, after, gateway: gateway.snapshot(hostId) });
  assert(after.floor > after.witness && after.floor === after.anchor && !after.matches);
  // Diagnostic only. No automatic data restoration. Confirm what the previous executable can actually admit.
  select(fixture.upgrade);
  const previous = await launch(label);
  const observation = (await previous.run()).observation;
  const old = await readiness(label, true);
  const wire = (await previous.run('internal-handshake')).result;
  record('old-code-after-torn-write', { old, wire, after: inspectFloor(), historyCount: observation.bound?.sessions });
  assert(old.health && old.mobile === 'reset' && wire === 503);
  assert(old.reason === 'unhealthy' && !old.conditions.policy && !old.conditions.floorMatch);
  assert.equal(observation.bound.sessions, 2);
  assert.deepEqual(inspectFloor(), after);
  await previous.stop();
}

try {
  if (market) {
    const gitCert = readFileSync(market.caFile);
    const trust = () => writeFileSync(market.caFile, `${gitCert}\n${readFileSync(gateway.caFile)}`);
    trust();
    // Each scenario owns one independent platform from enrollment to final verification.
    // Never replace a platform while one of its hosts is running or being recovered.
    const nextPlatform = async () => {
      assert.equal(children.size, 0);
      await gateway.close();
      gateway = await startProbeGateway(scratch);
      trust();
      record('new-platform', { label: 'sibling' });
    };
    await market.probe({ setup, launch, check, readiness, afterUpdate, independentWriter, history, profile, snapshotFiles, digest, record, nextPlatform });
  } else await managerProbe();
  record('complete');
} finally {
  for (const child of children) child.kill('SIGTERM');
  await market?.close();
  await registry.close();
  await gateway.close();
}
