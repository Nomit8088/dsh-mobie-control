import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import test from 'node:test';
import {
  ENVIRONMENT_SETUP_PURPOSE, buildSetupRecipe, environmentDigest, environmentSetupSigningBytes, isSetupPreview, setupPreviewBlocked,
  setupPreviewDigest, setupRecipeDigest,
} from '@dsh-mobile/protocol';
import { environmentRepoKey, environmentRootIdentity } from '../src/environment-probe.ts';
import { unknownOccupancy } from '../src/environment-setup-host.ts';
import { gitConfigOrigin, parseSetupMapping, previewSetup, setupOccupancyResources } from '../src/environment-setup-preview.ts';
import { setupRemoteAllowed } from '../src/environment-setup-toolbox.ts';

const remote = 'https://example.invalid/team/demo.git';
const repoKey = environmentRepoKey(remote);
const hex = c => c.repeat(32);
const sha = data => createHash('sha256').update(data).digest('hex');
const gitEnv = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: gitEnv, stdio: 'pipe' });

// The code under test must not start processes. Patch every public entry point and the shared spawn path.
const cp = createRequire(import.meta.url)('node:child_process');
const spawnCalls = [];
async function guarded(fn) {
  const names = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'];
  const saved = Object.fromEntries(names.map(n => [n, cp[n]])), proto = cp.ChildProcess.prototype.spawn;
  for (const n of names) cp[n] = () => { spawnCalls.push(n); throw new Error('process forbidden'); };
  cp.ChildProcess.prototype.spawn = function () { spawnCalls.push('ChildProcess.spawn'); throw new Error('process forbidden'); };
  syncBuiltinESMExports();
  try { return await fn(); } finally { Object.assign(cp, saved); cp.ChildProcess.prototype.spawn = proto; syncBuiltinESMExports(); }
}

const KINDS = {
  mac: { platform: 'darwin', arch: 'arm64', recipeId: 'uv-python311-darwin', manager: 'uv', runtime: 'native', python: [['3.11.9', 'arm64']] },
  rosetta: { platform: 'darwin', arch: 'arm64', recipeId: 'poetry-python36-darwin-rosetta', manager: 'poetry', runtime: 'native-rosetta', python: [['3.6.15', 'arm64'], ['3.6.15', 'x86_64']] },
  win: { platform: 'win32', arch: 'x64', recipeId: 'uv-python311-win32', manager: 'uv', runtime: 'native', python: [['3.11.9', 'x64']] },
};

/**
 * Synthetic host under one temporary tree. Windows is simulated with posix paths: drive letters,
 * junctions and case folding are not exercised here.
 */
async function fixture(t, kindName = 'mac', { stagedManager = kindName === 'win' } = {}) {
  const kind = KINDS[kindName];
  const home = await realpath(await mkdtemp(join(tmpdir(), 'setup preview ')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const volume = join(home, 'external disk'), host = join(home, 'host tools'), stage = join(home, 'staged'), py = join(home, 'host python');
  for (const dir of [volume, host, stage, py]) await mkdir(dir, { recursive: true });
  const exe = name => kind.platform === 'win32' ? `${name}.exe` : name;
  async function file(dir, name, content, ver) {
    const path = join(dir, name); await writeFile(path, content); await chmod(path, 0o755);
    return { path, sha256: sha(content), version: ver };
  }
  const tools = {};
  for (const [name, ver] of [['git', '2.47.1'], [kind.manager, kind.manager === 'uv' ? '0.5.11' : '1.1.15'], ['task', '3.40.1']]) {
    const pin = await file(stagedManager && name === kind.manager ? stage : host, exe(name), `fake ${name} ${ver}`, ver);
    tools[name] = stagedManager && name === kind.manager ? { stage: pin } : pin;
  }
  const interpreters = [];
  for (const [v, arch] of kind.python) interpreters.push({ ...await file(py, `python-${v}-${arch}`, `fake python ${v} ${arch}`, v), arch });
  const raw = { roots: { ext: { path: volume, identity: await environmentRootIdentity(volume) } },
    setup: { repositories: { [repoKey]: { remote, sizeHintBytes: 512 * 1024 * 1024 } }, interpreters, tools }, unknown: { ignored: '${HOME}' } };
  const mapping = parseSetupMapping(raw);
  assert.ok(mapping, 'fixture mapping parses');
  const config = {
    environmentRevision: 2,
    template: { templateId: 'et_' + hex('b'), revision: 1, projectId: 'demo', versionFamily: '5.3.x', platforms: ['darwin', 'win32'],
      requirements: { inspect: ['git'], test: ['python', kind.manager, 'task'], deliver: [] } },
    host: { hostId: 'h_' + hex('a'), revision: 1, platform: kind.platform, arch: kind.arch, roots: [{ ref: 'ext' }], worktreeRootRef: 'ext', maxParallel: 2, maxWriters: 1 },
    instance: { instanceId: 'ei_' + hex('c'), revision: 1, hostId: 'h_' + hex('a'), projectId: 'demo', workspaceId: 'ws-demo', repoKey, rootRef: 'ext',
      templateId: 'et_' + hex('b'), runtime: kind.runtime, preferred: true },
  };
  const request = { recipeId: kind.recipeId, scope: 'test', target: { relativePath: 'projects/demo' } };
  const registered = new Map();
  const ctx = {
    mapping, platform: kind.platform, arch: kind.arch, now: () => 1_765_000_000_000, executor: 'enabled',
    workspaces: { pathFor: id => registered.get(id), register: async () => { throw new Error('preview must not register'); } },
    occupancy: { acquire: async () => { throw new Error('preview must not acquire'); }, peek: async () => 'free' },
    freeBytes: async () => 10n ** 12n, rosetta: async () => true,
  };
  const f = { home, volume, target: join(volume, 'projects', 'demo'), config, request, ctx, registered, raw, tools, interpreters };
  f.delivery = (runId = 'es_' + hex('d')) => {
    const recipe = buildSetupRecipe(f.config, f.request);
    assert.ok(recipe, 'recipe derives');
    const configDigest = environmentDigest(f.config);
    return { phase: 'preview', runId, deliverySeq: 1, accountId: 'acc_' + 'A'.repeat(22), hostEpoch: 1, grantEpoch: 1, policyRevision: 1,
      issuedAt: 1_765_000_000_000, expiresAt: 1_765_000_060_000, config: f.config, configDigest, request: f.request, recipe,
      recipeDigest: setupRecipeDigest({ request: f.request, recipe, configDigest, environmentRevision: f.config.environmentRevision }) };
  };
  f.preview = (delivery = f.delivery()) => guarded(() => previewSetup(delivery, f.ctx));
  f.steps = async () => Object.fromEntries((await f.preview()).preview.steps.map(s => [s.stepId, s.reason ?? s.status]));
  return f;
}

async function snapshot(root) {
  const out = [];
  async function visit(path) {
    const s = await lstat(path, { bigint: true });
    out.push([relative(root, path), s.isDirectory() ? 'd' : s.isSymbolicLink() ? 'l' : s.isFile() ? 'f' : '?', s.size, s.mtimeNs, s.ctimeNs, s.ino].map(String).join(' '));
    if (s.isDirectory()) for (const name of (await readdir(path)).sort()) await visit(join(path, name));
  }
  await visit(root);
  return out;
}
const approvable = p => !setupPreviewBlocked(p) && p.executor === 'enabled';

test('Mac uv recipe on an absent target is approvable, writes nothing, starts no process and leaks no path or remote', async t => {
  // The guard itself catches ESM named imports and promisified async spawns.
  await guarded(async () => {
    assert.throws(() => execFileSync('git', ['--version']), /process forbidden/);
    assert.throws(() => new cp.ChildProcess().spawn({ file: 'git', args: ['git'] }), /process forbidden/);
  });
  assert.deepEqual(spawnCalls.splice(0), ['execFileSync', 'ChildProcess.spawn']);
  const f = await fixture(t, 'mac');
  const delivery = f.delivery();
  assert.ok(environmentSetupSigningBytes({ schemaVersion: 1, issuer: 'ss_fixture', kid: 'f'.repeat(64), purpose: ENVIRONMENT_SETUP_PURPOSE, payload: delivery }));
  const before = await snapshot(f.home);
  const { preview, local } = await f.preview(delivery);
  assert.deepEqual(await snapshot(f.home), before);
  assert.deepEqual(spawnCalls, []);
  assert.ok(isSetupPreview(preview));
  assert.deepEqual(preview.steps.map(s => [s.stepId, s.status, s.source ?? '-']), [
    ['precheck', 'present', '-'], ['tools', 'present', 'host'], ['repository', 'absent', 'new'], ['runtime', 'absent', 'host'],
    ['dependencies', 'absent', '-'], ['workspace', 'absent', 'new'], ['selfcheck', 'absent', '-']]);
  assert.equal(preview.steps[1].version, '0.5.11'); assert.equal(preview.steps[3].version, '3.11.9');
  assert.deepEqual(preview.steps[2].manual, ['git-login']);
  assert.equal(preview.disk, 'sufficient');
  assert.ok(approvable(preview));
  assert.ok(preview.risks.includes('disk-unknown') && !preview.risks.some(r => ['staged-tool', 'occupancy-unknown'].includes(r)));
  assert.equal(local.previewDigest, setupPreviewDigest(preview));
  assert.equal(local.targetPath, f.target); assert.equal(local.targetState, 'absent'); assert.equal(local.remote, remote);
  assert.equal(local.venvPath, join(f.target, '.venv')); assert.equal(local.toolsPath, join(f.volume, '.cetus-setup', 'tools'));
  assert.equal(local.tools.uv.source, 'host'); assert.equal(local.interpreter.version, '3.11.9');
  const text = JSON.stringify(preview);
  assert.ok(!text.includes(f.home) && !text.includes(tmpdir()));
  assert.doesNotMatch(text, /example\.invalid|https?:|\/team\//);
  // Same facts, same digest; one changed fact, new digest.
  const again = await f.preview(delivery);
  assert.equal(again.local.previewDigest, local.previewDigest);
  await mkdir(f.target, { recursive: true });
  const changed = await f.preview(delivery);
  assert.equal(changed.local.targetState, 'empty');
  assert.equal(changed.preview.steps[2].status, 'absent');
  assert.ok(approvable(changed.preview));
  assert.notEqual(changed.preview.factsDigest, preview.factsDigest); assert.notEqual(changed.local.previewDigest, local.previewDigest);
  assert.notEqual((await f.preview(f.delivery('es_' + hex('e')))).preview.factsDigest, changed.preview.factsDigest, 'salted with runId');
});

test('Mac Rosetta poetry recipe selects the pinned x64 interpreter and needs Rosetta', async t => {
  const f = await fixture(t, 'rosetta');
  const { preview, local } = await f.preview();
  assert.ok(approvable(preview), JSON.stringify(preview));
  assert.ok(preview.risks.includes('rosetta-runtime'));
  assert.equal(local.interpreter.arch, 'x64'); assert.equal(local.interpreter.sha256, f.interpreters[1].sha256);
  assert.equal(preview.steps[1].version, '1.1.15');
  f.ctx.rosetta = async () => false;
  assert.equal((await f.steps()).precheck, 'environment-mismatch');
  delete f.ctx.rosetta;
  assert.equal((await f.steps()).precheck, 'environment-mismatch');
  f.ctx.rosetta = async () => true;
  f.ctx.mapping.interpreters = f.ctx.mapping.interpreters.filter(i => i.arch === 'arm64');
  assert.equal((await f.steps()).runtime, 'interpreter-missing');
});

test('Windows uv recipe (simulated paths) installs a staged tool and needs manual registration without a registry', async t => {
  const f = await fixture(t, 'win');
  delete f.ctx.workspaces.register;
  const before = await snapshot(f.home);
  const { preview, local } = await f.preview();
  assert.deepEqual(await snapshot(f.home), before);
  assert.ok(isSetupPreview(preview));
  const tools = preview.steps[1];
  assert.deepEqual([tools.status, tools.source, tools.version], ['absent', 'staged', '0.5.11']);
  assert.ok(preview.risks.includes('staged-tool') && preview.risks.includes('manual-registration'));
  assert.deepEqual(preview.steps[5], { stepId: 'workspace', status: 'manual', reason: 'registration-unavailable', manual: ['workspace-registration'] });
  assert.deepEqual(local.tools.uv, { path: f.tools.uv.stage.path, source: 'staged', version: '0.5.11', sha256: f.tools.uv.stage.sha256 });
  assert.equal(local.tools.git.source, 'host');
  assert.ok(approvable(preview));
  // An install directory this run did not create is never reused or overwritten.
  await mkdir(join(f.volume, '.cetus-setup', 'tools'), { recursive: true });
  assert.equal((await f.preview()).local.toolsDirExists, true);
  assert.equal((await f.steps()).tools, 'absent');
  await mkdir(join(f.volume, '.cetus-setup', 'tools', 'uv-0.5.11'));
  const occupied = await f.preview();
  assert.equal(occupied.preview.steps[1].reason, 'existing-environment'); assert.ok(occupied.preview.risks.includes('existing-environment'));
  await rm(join(f.volume, '.cetus-setup'), { recursive: true });
  f.ctx.arch = 'arm64';
  assert.equal((await f.steps()).precheck, 'arch-mismatch');
});

test('target directory states: non-empty, same repository, changed source, unsafe Git config, venv and lockfile', async t => {
  const f = await fixture(t, 'mac');
  await mkdir(f.target, { recursive: true });
  await writeFile(join(f.target, 'notes.txt'), 'owner data');
  let r = await f.preview();
  assert.equal(r.preview.steps[2].reason, 'target-not-empty'); assert.ok(r.preview.risks.includes('target-not-empty'));
  assert.ok(setupPreviewBlocked(r.preview)); assert.equal(r.local.targetState, 'non-empty');
  await rm(join(f.target, 'notes.txt'));
  git(f.target, 'init', '--template=', '-q');
  git(f.target, 'remote', 'add', 'origin', 'git@example.invalid:team/demo.git');
  // No commit yet: not a usable clone, so the directory stays protected.
  assert.equal((await f.steps()).repository, 'target-not-empty');
  await writeFile(join(f.target, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  await writeFile(join(f.target, '.git', 'packed-refs'), `${'a'.repeat(40)} refs/heads/main\n`);
  await writeFile(join(f.target, 'uv.lock'), 'version = 1');
  const before = await snapshot(f.home);
  r = await f.preview();
  assert.deepEqual(await snapshot(f.home), before);
  assert.deepEqual(r.preview.steps[2], { stepId: 'repository', status: 'present', reason: 'target-present', source: 'existing', manual: ['git-login'] });
  assert.equal(r.preview.steps[4].status, 'absent'); assert.equal(r.local.targetState, 'existing-repo'); assert.ok(r.local.targetIdentity.ino);
  assert.ok(approvable(r.preview));
  await rm(join(f.target, 'uv.lock'));
  assert.equal((await f.steps()).dependencies, 'environment-mismatch');
  await writeFile(join(f.target, 'uv.lock'), 'version = 1');
  await mkdir(join(f.target, '.venv'));
  r = await f.preview();
  assert.equal(r.preview.steps[3].reason, 'existing-environment'); assert.ok(r.preview.risks.includes('existing-environment'));
  await rm(join(f.target, '.venv'), { recursive: true });
  git(f.target, 'config', 'core.hooksPath', '/tmp/hooks');
  assert.equal((await f.steps()).repository, 'target-not-empty');
  git(f.target, 'config', '--unset', 'core.hooksPath');
  git(f.target, 'remote', 'set-url', 'origin', 'https://example.invalid/other/demo.git');
  r = await f.preview();
  assert.equal(r.preview.steps[2].reason, 'source-changed'); assert.ok(r.preview.risks.includes('source-changed'));
  // Same key, different remote in a hand-built mapping; parsed mappings reject this outright.
  git(f.target, 'remote', 'set-url', 'origin', remote);
  f.ctx.mapping.repositories[repoKey] = { remote: 'https://example.invalid/other/demo.git' };
  assert.equal((await f.steps()).repository, 'source-changed');
  delete f.ctx.mapping.repositories[repoKey];
  assert.equal((await f.steps()).repository, 'mapping-missing');
});

test('indirect paths, replaced or missing volume, host mismatch and tool pins fail closed', async t => {
  const f = await fixture(t, 'mac');
  const elsewhere = join(f.home, 'elsewhere'); await mkdir(elsewhere);
  await symlink(elsewhere, join(f.volume, 'projects'));
  let r = await f.preview();
  assert.equal(r.preview.steps[2].reason, 'target-indirect'); assert.ok(r.preview.risks.includes('target-indirect')); assert.equal(r.local.targetState, 'indirect');
  await rm(join(f.volume, 'projects'));
  await mkdir(join(f.volume, '.cetus-setup')); await symlink(elsewhere, join(f.volume, '.cetus-setup', 'tools'));
  assert.equal((await f.steps()).tools, 'target-indirect');
  await rm(join(f.volume, '.cetus-setup'), { recursive: true });

  const pin = f.tools.git.path, original = await readFile(pin);
  await writeFile(pin, 'tampered');
  assert.equal((await f.steps()).tools, 'digest-mismatch');
  await writeFile(pin, original);
  const inside = join(f.volume, 'git'); await writeFile(inside, original); await chmod(inside, 0o755);
  f.ctx.mapping.tools.git = { ...f.tools.git, path: inside };
  assert.equal((await f.steps()).tools, 'path-denied', 'a tool inside a root is never trusted');
  delete f.ctx.mapping.tools.git;
  r = await f.preview();
  assert.deepEqual(r.preview.steps[1], { stepId: 'tools', status: 'manual', reason: 'tool-missing', manual: ['install-tool'] });
  f.ctx.mapping.tools.git = f.tools.git;

  f.ctx.platform = 'win32'; assert.equal((await f.steps()).precheck, 'platform-mismatch');
  f.ctx.platform = 'darwin'; f.ctx.arch = 'x64'; assert.equal((await f.steps()).precheck, 'arch-mismatch');
  f.ctx.arch = 'arm64';
  // The signed host is macOS even when its local mapping lives on Windows.
  f.config.host.roots = [{ ref: 'ext', path: '/Volumes/unmapped' }];
  r = await f.preview();
  assert.equal(r.preview.steps[0].reason, 'path-denied'); assert.equal(r.preview.steps[2].reason, 'not-observed');
  f.config.host.roots = [{ ref: 'ext' }];

  await rm(f.volume, { recursive: true }); await mkdir(f.volume);
  r = await f.preview();
  assert.equal(r.preview.steps[0].reason, 'volume-changed'); assert.ok(r.preview.risks.includes('volume-changed'));
  assert.ok(r.preview.steps.slice(1).every(s => s.status === 'unknown' || s.status === 'not-applicable'));
  await rm(f.volume, { recursive: true });
  assert.equal((await f.steps()).precheck, 'volume-missing');
});

test('workspace registry, occupancy, disk and recipe tampering', async t => {
  const f = await fixture(t, 'mac');
  f.registered.set('ws-demo', f.target);
  assert.deepEqual((await f.preview()).preview.steps[5], { stepId: 'workspace', status: 'present', source: 'existing' });
  f.registered.set('ws-demo', join(f.home, 'other'));
  let r = await f.preview();
  assert.equal(r.preview.steps[5].reason, 'environment-mismatch'); assert.ok(r.preview.risks.includes('environment-mismatch'));
  f.registered.clear();

  f.ctx.occupancy = unknownOccupancy;
  r = await f.preview();
  assert.equal(r.preview.steps[0].reason, 'occupancy-unknown'); assert.ok(r.preview.risks.includes('occupancy-unknown')); assert.ok(setupPreviewBlocked(r.preview));
  f.ctx.occupancy = { acquire: unknownOccupancy.acquire, peek: async resources => { assert.ok(resources.some(x => x.mode === 'write')); return 'busy'; } };
  r = await f.preview();
  assert.equal(r.preview.steps[0].reason, 'resource-busy'); assert.ok(r.preview.risks.includes('resource-busy'));
  f.ctx.occupancy = { acquire: unknownOccupancy.acquire, peek: async () => 'free' };

  f.ctx.freeBytes = async () => 1024n;
  r = await f.preview();
  assert.equal(r.preview.disk, 'insufficient'); assert.ok(r.preview.risks.includes('disk-insufficient')); assert.ok(setupPreviewBlocked(r.preview));
  f.ctx.freeBytes = async () => 10n ** 12n;
  delete f.ctx.mapping.repositories[repoKey].sizeHintBytes;
  assert.equal((await f.preview()).preview.disk, 'unknown');

  // Occupancy keys fold case conservatively: case-insensitive volumes alias these targets.
  const keys = relativePath => setupOccupancyResources(buildSetupRecipe(f.config, { ...f.request, target: { relativePath } }), 'a'.repeat(64));
  assert.deepEqual(keys('Projects/Demo'), keys('projects/demo'));
  assert.notDeepEqual(keys('projects/demo2'), keys('projects/demo'));
  assert.notDeepEqual(setupOccupancyResources(f.delivery().recipe, 'b'.repeat(64)), keys('projects/demo'), 'keys are bound to the root identity');

  const d = f.delivery(); d.recipe = { ...d.recipe, tools: ['git'] };
  r = await f.preview(d);
  assert.ok(r.preview.steps.every(s => s.status === 'blocked' && s.reason === 'environment-mismatch'));
  assert.deepEqual(r.preview.risks, ['environment-mismatch']);
  await assert.rejects(f.preview({ ...f.delivery(), runId: 'bad' }), TypeError);
  f.ctx.executor = 'disabled';
  assert.equal((await f.preview()).preview.executor, 'disabled');
});

test('mapping parser keeps pins strict, rejects credentials and changed sources, and expands nothing', async t => {
  const f = await fixture(t, 'mac');
  const clone = () => structuredClone(f.raw);
  const scp = 'git@example.invalid:team/demo.git';
  assert.equal(environmentRepoKey(scp), repoKey);
  const ok = clone(); ok.setup.repositories[repoKey].remote = scp;
  assert.ok(parseSetupMapping(ok));
  assert.equal(parseSetupMapping({ roots: f.raw.roots }), null, 'setup section required');
  for (const bad of ['//server/share/git', '/a/../b', '$HOME/bin/git', '/a/`id`', '/a/%PATH%/git', '/a/\u0007', 'relative/git'])
    { const m = clone(); m.setup.tools.git.path = bad; assert.equal(parseSetupMapping(m), null, bad); }
  { const m = clone(); m.setup.tools.git.sha256 = 'A'.repeat(64); assert.equal(parseSetupMapping(m), null); }
  { const m = clone(); m.setup.tools.git = { stage: m.setup.tools.git, path: '/x' }; assert.equal(parseSetupMapping(m), null); }
  { const m = clone(); m.setup.interpreters[0].arch = 'riscv'; assert.equal(parseSetupMapping(m), null); }
  { const m = clone(); m.setup.repositories[repoKey].sizeHintBytes = -1; assert.equal(parseSetupMapping(m), null); }
  { const m = clone(); m.setup.repositories[repoKey].remote = 'https://example.invalid/other/demo.git'; assert.equal(parseSetupMapping(m), null, 'same key, other source'); }
  for (const bad of ['https://user:secret@example.invalid/team/demo.git', 'https://oauth2-token@example.invalid/team/demo.git',
    'https://example.invalid/team/demo.git?private_token=x', 'ssh://git:pw@example.invalid/team/demo.git', 'ext::sh -c id', 'file:///srv/demo.git', '-uhelp:x/y', 'C:team/demo',
    'example.invalid:team/demo.git', 'http://example.invalid/team/demo.git', 'git://example.invalid/team/demo.git']) {
    // Preview accepts exactly what the executor toolbox accepts: such a mapping is rejected as a whole.
    assert.equal(setupRemoteAllowed(bad), false, bad);
    const m = clone(); delete m.setup.repositories[repoKey];
    try { m.setup.repositories[environmentRepoKey(bad)] = { remote: bad }; } catch { m.setup.repositories['e'.repeat(64)] = { remote: bad }; }
    assert.equal(parseSetupMapping(m), null, bad);
  }
  assert.ok(setupRemoteAllowed('ssh://git@example.invalid/team/demo.git'));
  assert.deepEqual(gitConfigOrigin('[remote "origin"]\n\turl = "https://example.invalid/a/b.git" # c\n'), { origin: 'https://example.invalid/a/b.git' });
  for (const unsafe of ['[include]\npath = x', '[includeIf "gitdir:/"]\npath=x', '[filter "lfs"]\nclean = x', '[url "x"]\ninsteadOf = y', '[core]\nfsmonitor = x',
    '[core]\n\tsshCommand = x', '[remote "origin"]\nurl = a\nurl = b', '[remote "origin"]\nurl = a \\\n b', 'key = outside'])
    assert.equal(gitConfigOrigin(unsafe), 'unsafe', unsafe);
});

test('preview source imports no process API and no write API', async () => {
  const source = await readFile(new URL('../src/environment-setup-preview.ts', import.meta.url), 'utf8');
  const imports = [...source.matchAll(/^import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+'([^']+)'/gm)].map(m => [m[2], m[1].split(',').map(s => s.trim()).filter(Boolean)]);
  assert.deepEqual(imports.map(([from]) => from).sort(), ['./environment-probe.ts', './environment-setup-host.ts', './environment-setup-toolbox.ts', '@dsh-mobile/protocol', 'node:crypto', 'node:fs', 'node:fs/promises', 'node:path']);
  assert.deepEqual(Object.fromEntries(imports)['./environment-setup-toolbox.ts'], ['setupRemoteAllowed'], 'only the pure allowlist from the toolbox');
  assert.deepEqual(Object.fromEntries(imports)['node:fs/promises'].sort(), ['access', 'lstat', 'open', 'opendir', 'realpath', 'statfs']);
  assert.ok(!/child_process|\b(?:spawn|execFile|execSync|fork|writeFile|appendFile|mkdir|rmdir|unlink|rename|symlink|chmod|copyFile|truncate|utimes|createWriteStream)\s*\(/.test(source), 'no process or write call');
  assert.ok(/O_RDONLY/.test(source) && !/O_(?:WRONLY|RDWR|CREAT|TRUNC|APPEND)/.test(source), 'read-only open flags');
});
