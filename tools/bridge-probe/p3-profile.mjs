// Disposable DSH process. Never attach to an existing profile. Only the parent owns this IPC channel.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs, { readFileSync, realpathSync, existsSync, readdirSync, readlinkSync } from 'node:fs';
import { Server } from 'node:net';
import { createRequire, registerHooks, syncBuiltinESMExports } from 'node:module';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { fixture } from './p3-versions.mjs';

const { HOME: root, DSH_HOME: home, PROBE_CLI: cli, PROBE_REGISTRY: registry } = process.env;
assert(process.send && process.platform === 'linux' && process.cwd() === root && home === join(root, '.dsh'));
assert.match(root, /\/\.tmp\/p3-host\.[A-Za-z0-9]+\/(manager|cold|sibling)$/);
assert.match(registry, /^http:\/\/127\.0\.0\.1:\d+\/?$/);
const profile = 'p3-lab';
const dir = join(home, 'profiles', profile);
const name = '@dsh-mobile/bridge';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const send = value => process.send(value);
// Test rig only. Fence the dedicated profile's two listeners before the launcher can bind.
// The Bridge owner connects to DSH from this same process. Only let those TCP pairs through.
function ownPeer(socket) {
  const ep = n => socket.remoteAddress.split('.').reverse().map(value => Number(value).toString(16).padStart(2, '0')).join('').toUpperCase()
    + ':' + n.toString(16).toUpperCase().padStart(4, '0');
  if (socket.remoteAddress !== socket.localAddress) return false;
  const row = readFileSync('/proc/self/net/tcp', 'utf8').split('\n').map(line => line.trim().split(/\s+/))
    .find(cols => cols[1] === ep(socket.remotePort) && cols[2] === ep(socket.localPort) && cols[3] === '01');
  return row && readdirSync('/proc/self/fd').some(fd => {
    try { return readlinkSync(`/proc/self/fd/${fd}`) === `socket:[${row[9]}]`; } catch { return false; }
  });
}
let isolated = true;
if (root.endsWith('/cold')) {
  if (process.env.PROBE_CRASH === 'authority') {
    // Stop at the real snapshot rename. Do not edit the snapshot, witness, marker or anchor.
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      rename(from, to);
      if (to === join(root, 'data/platform-authority.json')) process.kill(process.pid, 'SIGKILL');
    };
    syncBuiltinESMExports();
  }
  const dispatch = Server.prototype.emit;
  Server.prototype.emit = function (event, ...args) {
    if (event === 'connection') {
      const [socket] = args;
      const port = Number(process.env.PROBE_PORT);
      if ((socket.localPort === port || (socket.localPort === port + 1 && isolated)) && !ownPeer(socket)) {
        socket.destroy();
        return true;
      }
    }
    return dispatch.call(this, event, ...args);
  };
}
const require = createRequire(join(cli, 'package.json'));
const { runProfile } = await import(pathToFileURL(join(cli, 'lib/profile-boot.js')));
const { loadLayeredEnv } = await import(require.resolve('@deepseek-ai/dsh-app-boot'));
const loaded = [];
registerHooks({ load(url, context, next) {
  const result = next(url, context);
  if (url.startsWith('file:') && /\/(?:bridge|slots\/[^/]+)\/lib\/(?:index|platform-provider|types|bridge|upgrade-observation)\.js$/.test(fileURLToPath(url))) {
    const file = realpathSync(fileURLToPath(url));
    loaded.push({ file: relative(root, file), sha256: hash(result.source ?? readFileSync(file)) });
  }
  return result;
} });

const { ctx } = await runProfile({ profile, environment: loadLayeredEnv('dsh'), patchFiles: [],
  args: ['--no-open', '--host', '127.0.0.1', '--port', process.env.PROBE_PORT] });
const context = ctx.get('profileContext');
assert.equal(context.dir, dir);
assert.equal(realpathSync(context.installAnchor), join(cli, 'package.json'));
const manager = ctx.get('pluginManager');
let crash = false;
let previous;
ctx.on('plugin-manager/update-state', ({ step }) => {
  const spec = read(join(dir, 'package.json')).dependencies?.[name] ?? null;
  send({ event: 'update', step, spec, persistence: !!ctx.get('sessionPersistence'), provider: !!ctx.get('mobilePlatformProviderIdentity') });
  if (crash && step === 'installing' && !spec) process.kill(process.pid, 'SIGKILL');
});

async function observe() {
  const rows = (await manager.listPlugins()).filter(row => row.moduleName.startsWith(name));
  const state = join(root, 'data/bridge-state.json');
  const pkg = join(dir, 'node_modules', name);
  const backend = ctx.get('sessionPersistence');
  if (ctx.get('mobilePlatformProviderIdentity')) {
    assert.equal(backend.capabilities().delete, true);
    assert.equal(typeof backend.reserveDeletion, 'function');
  }
  const info = { pid: process.pid, hmr: !!ctx.get('hmr'), scheduler: !!ctx.get('schedule'),
    profile: context.name, root: relative(root, context.dir), version: read(context.installAnchor).version,
    spec: read(join(dir, 'package.json')).dependencies?.[name] ?? null,
    rows: rows.map(row => [row.moduleName, row.fiberPhase]), persistence: !!backend,
    provider: !!ctx.get('mobilePlatformProviderIdentity'), previousAlive: !!previous?.identity(),
    agents: ctx.get('agents')?.list().length, loaded: loaded.splice(0),
    resources: Object.fromEntries(['Timeout', 'TCPServerWrap', 'TCPSocketWrap', 'ProcessWrap', 'FSEventWrap'].map(k =>
      [k, process.getActiveResourcesInfo().filter(type => type === k).length])) };
  if (!existsSync(join(pkg, 'package.json'))) return info;
  const resolved = realpathSync(pkg);
  const local = createRequire(join(resolved, 'package.json'));
  const manifest = read(join(resolved, 'package.json'));
  info.install = relative(root, resolved);
  info.packageVersion = manifest.version;
  info.dependencies = Object.keys(manifest.dependencies).map(id => {
    try { const path = realpathSync(local.resolve(id)); return [id, relative(root, path), hash(readFileSync(path))]; }
    catch { return [id, null]; }
  });
  if (info.provider && existsSync(state)) {
    try {
      const { host } = read(state);
      const { bindPlatformProvider } = await import(pathToFileURL(join(resolved, 'lib/platform-provider.js')));
      const { bridgePackageReference } = await import(pathToFileURL(join(resolved, 'lib/upgrade-observation.js')));
      const lease = await bindPlatformProvider({ reader: ctx, root: join(home, 'sessions'), hostId: host.hostId,
        publicKey: Buffer.from(host.publicKey, 'base64url'), bootId: `probe-${process.pid}` });
      const { providerGeneration, bridgeVersion, providerSha256, backendVersion, backendSha256, physicalDomain } = lease.identity();
      info.bound = { providerGeneration, bridgeVersion, providerSha256, backendVersion, backendSha256, physicalDomain,
        sessions: (await lease.list()).length, tree: bridgePackageReference(resolved) };
      previous = lease;
    } catch (error) { info.bindError = error.message.slice(0, 130); }
  }
  return info;
}

function summary(change) {
  if (!change) return null;
  const { changed, application, stage, restartReason, version, error, packageResult } = change;
  return { changed, application, stage, restartReason, version, error: error?.code, pnpm: packageResult?.exitCode,
    kind: packageResult?.kind, diagnostic: (error?.diagnostic ?? packageResult?.output)?.replaceAll(root, '<home>').slice(-480) };
}
process.on('message', async ({ action, version }) => {
  try {
    let result;
    if (action === 'market') {
      const index = process.env.PROBE_INDEX;
      assert(index && (root.endsWith('/manager') || root.endsWith('/sibling')));
      const page = await ctx.get('pluginMarket').search(index, { offset: 0, limit: 5, sort: { kind: 'index' }, refresh: true });
      const entry = page.entries.find(item => item.name === name);
      assert(entry);
      result = { installation: entry.installation, selected: entry.defaultVersion, versions: entry.versions.map(v => ({
        version: v.version, compatible: v.compatibility.compatible, spec: v.install.spec, update: v.update })) };
    } else if (action === 'checkout') {
      assert(process.env.PROBE_INDEX && root.endsWith('/sibling'));
      const source = join(root, 'checkout');
      assert.equal(source, realpathSync(source));
      result = summary(await manager.installBundle(source, { registry }));
    } else if (action === 'git-install' || action === 'git-update') {
      assert(process.env.PROBE_INDEX);
      const { spec, target } = version;
      assert.match(spec, /^git\+https:\/\/gateway\.fixture\.example\.com:\d+\/cetus\/release\.git#[\w.-]+&path:\/[\w/-]+$/);
      if (action === 'git-install') result = summary(await manager.installBundle(spec, { registry, expected: { name, version: target } }));
      else {
        const change = await manager.updateBundle(name, target, { spec, registry, requestId: 'p3-market' });
        result = { step: change.step, target: summary(change.result), restore: summary(change.restore) };
      }
    } else if (action === 'install') result = summary(await manager.installBundle(`${name}@${fixture.base}`, { registry, saveExact: true }));
    else if (action === 'remove') result = summary(await manager.removeBundle(name));
    else if (action === 'update' || action === 'crash') {
      crash = action === 'crash';
      assert([fixture.upgrade, fixture.importFailure, fixture.applyFailure, fixture.downloadFailure].includes(version));
      const change = await manager.updateBundle(name, version, { registry, requestId: 'p3-probe' });
      result = { step: change.step, target: summary(change.result), restore: summary(change.restore) };
    } else if (action === 'open-fixture' || action === 'close-fixture') {
      assert(root.endsWith('/cold'));
      isolated = action === 'close-fixture';
    } else if (action === 'pending-writer') {
      assert(root.endsWith('/cold') && isolated);
      const persistence = ctx.get('sessionPersistence');
      const before = (await persistence.list()).length;
      const agentCount = () => ctx.get('agents').list().length;
      const opening = ctx.get('sessionController').create({ cwd: root });
      const seenDuringCreate = agentCount();
      const { sessionId } = await opening;
      const found = await ctx.get('sessionController').resolveAgent(sessionId);
      if (found.error) throw found.error;
      const acknowledged = await ctx.get('sessions').flush(found.agent.session);
      const rows = await persistence.list();
      result = { before, seenDuringCreate, afterCreate: agentCount(), after: rows.length, acknowledged, durable: rows.some(row => row.header.id === sessionId),
        isolation: isolated, status: found.agent.status, inbox: [found.agent.inbox.nextStep.length, found.agent.inbox.nextTurn.length] };
    } else if (action === 'internal-handshake') {
      assert(root.endsWith('/cold') && isolated);
      const { tls } = read(join(root, 'data/bridge-state.json'));
      result = await new Promise((resolve, reject) => {
        const socket = new WebSocket('wss://100.80.1.9:23501/mobile/v3', { ca: tls.certPem, handshakeTimeout: 2500 });
        socket.once('unexpected-response', (_, res) => { res.destroy(); resolve(res.statusCode); });
        socket.once('open', () => { socket.terminate(); resolve(101); });
        socket.on('error', reject);
      });
    } else assert.equal(action, 'inspect');
    await delay(300);
    send({ result, observation: await observe() });
  } catch (error) { send({ failure: error.message.slice(0, 350) }); }
});
send({ started: true });
