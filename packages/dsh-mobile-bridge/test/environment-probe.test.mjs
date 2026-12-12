import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { environmentRepoKey, environmentRootIdentity, parseEnvironmentMapping, probeEnvironment } from '../src/environment-probe.ts';

const remote = 'https://example.invalid/team/demo.git';
const branch = 'release/4.5.x';
const result = async f => Object.fromEntries((await probeEnvironment(f.config, f.options)).checks.map(c => [c.name, c.reason ?? c.state]));
const gitEnv = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' };
function git(root, ...args) { execFileSync('git', args, { cwd: root, env: gitEnv, stdio: 'pipe' }); }

async function fixture(t) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'environment probe ')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const volume = join(home, 'external disk'), root = join(volume, 'demo'), trees = join(volume, 'trees');
  await mkdir(root, { recursive: true }); await mkdir(trees);
  git(root, 'init', '--template=', '-b', branch);
  git(root, 'remote', 'add', 'origin', remote);
  // Synthetic empty tree and HEAD, with no user Git identity or commit command.
  async function object(type, value) {
    const data = Buffer.from(`${type} ${Buffer.byteLength(value)}\0${value}`);
    const id = createHash('sha1').update(data).digest('hex');
    const dir = join(root, '.git', 'objects', id.slice(0, 2));
    await mkdir(dir, { recursive: true }); await writeFile(join(dir, id.slice(2)), deflateSync(data));
    return id;
  }
  const who = 'fixture <fixture@example.invalid> 1000000000 +0000';
  const head = await object('commit', `tree ${await object('tree', '')}\nauthor ${who}\ncommitter ${who}\n\nfixture\n`);
  await mkdir(join(root, '.git', 'refs', 'heads', 'release'), { recursive: true });
  await writeFile(join(root, '.git', 'refs', 'heads', branch), `${head}\n`);
  const repoKey = environmentRepoKey(remote);
  const config = {
    environmentRevision: 1,
    template: { projectId: 'demo4', templateId: 'tpl', revision: 1, versionFamily: '4.5.x', platforms: ['darwin','win32'],
      requirements: { inspect: ['git','repoIdentity','versionMatch'], test: ['python','poetry','task','privateDependencies','testConfig','testDb'], deliver: ['glab','gitlabAuth','suiteEvidence'] } },
    host: { hostId: 'host', revision: 1, platform: 'darwin', arch: 'arm64', roots: [{ ref: 'disk' }, { ref: 'trees' }], worktreeRootRef: 'trees', maxParallel: 2, maxWriters: 1 },
    instance: { instanceId: 'inst', revision: 1, hostId: 'host', projectId: 'demo4', workspaceId: 'ws', repoKey, rootRef: 'disk', templateId: 'tpl', runtime: 'native-rosetta', pythonArch: 'x86_64', preferred: true, branch },
  };
  const project = { root, repoKey, version: '4.5.x', runtime: 'native-rosetta', python: join(root, '.venv', 'bin', 'python'), pythonVersion: '3.6.15', pythonArch: 'x86_64', envFiles: ['.env'] };
  const roots = { disk: { path: volume, identity: await environmentRootIdentity(volume) }, trees: { path: trees, identity: await environmentRootIdentity(trees) } };
  const options = { roots, projects: { demo4: project }, pathFor: id => id === 'ws' ? root : undefined, platform: 'darwin', arch: 'arm64', now: () => 1234,
    tools: { poetry: process.execPath, task: process.execPath, glab: process.execPath }, check: async name => ['privateDependencies','gitlabAuth'].includes(name) ? 'blocked' : 'ready' };
  await mkdir(join(root, '.venv', 'bin'), { recursive: true }); await writeFile(project.python, 'never execute project code');
  await writeFile(join(root, '.env'), 'fixture-private-content');
  return { home, volume, root, trees, head, config, options, project };
}

test('Mac Rosetta fixture reports separate checks, HEAD and dirty state without paths, credentials or writes', async t => {
  const f = await fixture(t);
  const before = await readFile(join(f.root, '.git', 'config'));
  const probe = await probeEnvironment(f.config, f.options);
  for (const c of probe.checks) if (c.version) assert.match(c.version, /^\d+(?:\.\d+){0,4}$/);
  assert.equal(probe.observedAt, 1234); assert.equal(probe.head, f.head); assert.equal(probe.branch, branch); assert.equal(probe.dirty, true);
  assert.deepEqual(before, await readFile(join(f.root, '.git', 'config')));
  assert.ok(!JSON.stringify(probe).includes(f.home)); assert.doesNotMatch(JSON.stringify(probe), /fixture-private|example.invalid/);
  const states = await result(f);
  for (const key of ['volume','path','workspace','git','repoIdentity','versionMatch','branch','worktree','python','poetry','task','testConfig']) assert.equal(states[key], 'ready', key);
  assert.equal(states.privateDependencies, 'dependency-missing'); assert.equal(states.gitlabAuth, 'login-required');
  delete f.options.check;
  assert.equal((await result(f)).suiteEvidence, 'not-observed');
});

test('mapping validation, instance override, missing workspace and mismatched repository fail closed', async t => {
  const f = await fixture(t);
  const mapping = { roots: f.options.roots, projects: f.options.projects };
  assert.ok(parseEnvironmentMapping(mapping)); assert.equal(parseEnvironmentMapping({ ...mapping, roots: {} }), null);
  assert.equal(parseEnvironmentMapping({ ...mapping, projects: { demo4: { ...f.project, root: '${HOME}/unknown' } } }), null);
  f.options.projects.inst = { ...f.project, version: '5.3' };
  assert.equal((await result(f)).versionMatch, 'version-mismatch');
  delete f.options.projects.inst;
  f.config.instance.workspaceId = 'unknown'; assert.equal((await result(f)).workspace, 'workspace-unregistered');
  f.config.instance.workspaceId = 'ws'; f.config.instance.branch = 'develop/5.3.0'; assert.equal((await result(f)).branch, 'branch-conflict');
  f.config.instance.branch = branch;
  git(f.root, 'remote', 'set-url', 'origin', 'https://example.invalid/other/demo.git');
  assert.equal((await result(f)).repoIdentity, 'repo-mismatch');
  assert.equal(environmentRepoKey('https://user:example@example.invalid/team/demo.git'), environmentRepoKey(remote));
});

test('old directory reused by 5.x contradicts a stale 4.5 mapping even with no explicit branch', async t => {
  const f = await fixture(t); delete f.config.instance.branch;
  git(f.root, 'branch', '-m', 'develop/5.3.0');
  assert.equal((await result(f)).versionMatch, 'version-mismatch');
});

test('unplugged root is never recreated, and a replacement directory cannot inherit the pin', async t => {
  const f = await fixture(t); await rename(f.volume, join(f.home, 'saved'));
  assert.equal((await result(f)).volume, 'volume-missing'); await assert.rejects(realpath(f.volume), { code: 'ENOENT' });
  await mkdir(f.volume); assert.equal((await result(f)).volume, 'volume-changed');
});

test('symlink or Junction escape, unapproved path override and unsafe Git filters never run', async t => {
  const f = await fixture(t); const dir = join(f.home, 'outside'); await mkdir(dir);
  const link = join(f.volume, 'link'); await symlink(dir, link, 'junction');
  f.project.root = link; assert.equal((await result(f)).path, 'path-denied');
  f.project.root = f.root; f.config.host.roots[0].path = dir; assert.equal((await result(f)).path, 'path-denied');
  delete f.config.host.roots[0].path;
  git(f.root, 'config', 'filter.example.clean', 'exit 1');
  assert.notEqual((await result(f)).git, 'ready');
});

test('simulated Windows 5.x checks Scripts, uv and host visibility; source-only never borrows Python', async t => {
  const f = await fixture(t); git(f.root, 'branch', '-m', 'develop/5.3.0');
  Object.assign(f.config.host, { platform: 'win32', arch: 'x64' }); Object.assign(f.options, { platform: 'win32', arch: 'x64' });
  Object.assign(f.config.instance, { runtime: 'native', branch: 'develop/5.3.0' }); f.config.template.versionFamily = '5.x';
  f.config.template.requirements.test = ['python','uv'];
  Object.assign(f.project, { runtime: 'native', version: '5.3.0', pythonVersion: '3.11.9', python: join(f.root, '.venv', 'Scripts', 'python.exe') });
  await mkdir(join(f.root, '.venv', 'Scripts')); await writeFile(f.project.python, 'fixture');
  assert.equal((await result(f)).python, 'ready'); f.options.tools.uv = ''; assert.equal((await result(f)).uv, 'tool-missing');
  f.options.tools.uv = process.execPath; assert.equal((await result(f)).uv, 'ready');
  f.config.instance.runtime = f.project.runtime = 'none'; assert.equal((await result(f)).python, 'source-only');
});

test('a fixed version file can confirm an unversioned branch, but contradictory evidence blocks', async t => {
  const f = await fixture(t);
  await writeFile(join(f.root, 'VERSION'), '5.3.1\n');
  assert.equal((await result(f)).versionMatch, 'version-mismatch');
  git(f.root, 'branch', '-m', 'main'); f.config.instance.branch = 'main';
  await writeFile(join(f.root, 'VERSION'), '4.5.2\n');
  assert.equal((await result(f)).versionMatch, 'ready');
  await writeFile(join(f.root, 'VERSION'), 'unparseable');
  assert.equal((await result(f)).versionMatch, 'not-observed');
});

test('major wildcards and multiple branch versions cannot be hidden by an old VERSION', async t => {
  const f = await fixture(t);
  delete f.config.instance.branch;
  await writeFile(join(f.root, 'VERSION'), '4.5.2');
  const sample = await probeEnvironment(f.config, f.options);
  assert.equal(sample.checks.find(c => c.name === 'versionMatch').version, '4.5.2');
  for (const name of ['release/5.x', 'release/v5.x', 'release/4.5.x/5.3.0', 'release/4.5.3']) {
    git(f.root, 'branch', '-m', name);
    assert.equal((await result(f)).versionMatch, 'version-mismatch', name);
  }
  for (const name of ['release/4.5.x', 'release/v4.5.2', 'feature/12345', 'release/4.x']) {
    git(f.root, 'branch', '-m', name);
    assert.equal((await result(f)).versionMatch, 'ready', name);
  }
  await rename(join(f.root, 'VERSION'), join(f.root, 'old-version'));
  assert.equal((await result(f)).versionMatch, 'not-observed');
  f.config.template.versionFamily = f.project.version = '4.x';
  assert.equal((await result(f)).versionMatch, 'ready');
});

for (const change of ['conflict', 'compatible', 'removed', 'added', 'link', 'oversized']) test(`discard the first sample when VERSION changes during probing: ${change}`, async t => {
  const f = await fixture(t), path = join(f.root, 'VERSION');
  delete f.config.instance.branch;
  if (change !== 'added') await writeFile(path, '4.5.2');
  const initial = await probeEnvironment(f.config, f.options);
  assert.equal(initial.dirty, true);
  assert.equal(initial.checks.find(c => c.name === 'versionMatch').state, 'ready');
  let changed = false;
  f.options.check = async () => {
    if (!changed) {
      if (change === 'removed' || change === 'link') await rename(path, join(f.home, 'old'));
      if (change === 'link') await symlink(join(f.home, 'old'), path);
      else if (change !== 'removed') await writeFile(path, change === 'conflict' ? '5.3.0' : change === 'oversized' ? '1'.repeat(65) : '4.5.3');
      changed = true;
    }
    return 'ready';
  };
  const sample = await probeEnvironment(f.config, f.options);
  assert.ok(changed);
  assert.equal(sample.head, undefined);
  assert.equal(sample.checks.find(c => c.name === 'versionMatch').state, change === 'conflict' ? 'blocked' : 'unknown');
  if (['link','oversized'].includes(change)) assert.equal(sample.checks.find(c => c.name === 'path').reason, 'path-denied');
  assert.ok(!sample.checks.some(c => c.state === 'ready'));
});

test('untrusted metadata and failed named checks cannot fabricate runtime or login evidence', async t => {
  const f = await fixture(t); f.project.pythonArch = 'arm64';
  assert.equal((await result(f)).python, 'python-arch');
  f.project.pythonArch = 'x86_64'; f.project.pythonVersion = '3.11.8';
  assert.equal((await result(f)).python, 'python-version');
  f.project.pythonVersion = '3.6.15'; f.project.pythonSha256 = '0'.repeat(64);
  f.options.check = async () => { throw new Error('private diagnostic'); };
  const states = await result(f); assert.equal(states.python, 'python-missing'); assert.equal(states.gitlabAuth, 'not-observed');
  assert.doesNotMatch(JSON.stringify(states), /private diagnostic/);
});

test('a root or workspace changed mid-probe discards all earlier facts', async t => {
  const f = await fixture(t);
  f.options.check = async () => { f.options.pathFor = () => undefined; return 'ready'; };
  const report = await probeEnvironment(f.config, f.options);
  assert.equal(report.head, undefined); assert.equal(report.dirty, undefined);
  assert.equal(report.checks.find(c => c.name === 'workspace').state, 'blocked');
  assert.ok(!report.checks.some(c => c.state === 'ready'));
});

test('a changed repository during observation cannot be reported as ready', async t => {
  const f = await fixture(t);
  f.options.check = async () => { git(f.root, 'remote', 'set-url', 'origin', 'https://example.invalid/replaced.git'); return 'ready'; };
  assert.equal((await result(f)).repoIdentity, 'repo-mismatch');
});

test('dependency paths are relative to the registered worktree, never follow links or invoke imports', async t => {
  const f = await fixture(t); delete f.options.check;
  f.project.dependencyPaths = ['.venv/lib/private package', '.venv/lib/example.dist-info/METADATA'];
  const mapping = { roots: f.options.roots, projects: f.options.projects };
  assert.deepEqual(parseEnvironmentMapping(mapping).projects.demo4.dependencyPaths, f.project.dependencyPaths);
  assert.equal((await result(f)).privateDependencies, 'dependency-missing');
  await mkdir(join(f.root, '.venv/lib/private package'), { recursive: true });
  await mkdir(join(f.root, '.venv/lib/example.dist-info'));
  await writeFile(join(f.root, '.venv/lib/example.dist-info/METADATA'), 'fixture-private-dependency');
  assert.equal((await result(f)).privateDependencies, 'ready');
  f.project.dependencyPaths = ['.venv/link'];
  await symlink(f.home, join(f.root, '.venv/link'), 'junction');
  assert.equal((await result(f)).privateDependencies, 'dependency-missing');
  for (const value of ['../outside', f.home, 'C:\\forbidden', '.', '$HOME/private']) {
    f.project.dependencyPaths = [value]; assert.equal(parseEnvironmentMapping(mapping), null);
  }
  delete f.project.dependencyPaths;
  assert.equal((await result(f)).privateDependencies, 'not-observed');
});

test('Git dirty observation respects ignored files and does not spawn hooks or filters', async t => {
  const f = await fixture(t);
  await mkdir(join(f.root, '.git', 'info'), { recursive: true });
  await writeFile(join(f.root, '.git', 'info', 'exclude'), '.venv/\n.env\n');
  assert.equal((await probeEnvironment(f.config, f.options)).dirty, false);
  await writeFile(join(f.root, 'new-file'), 'untracked');
  assert.equal((await probeEnvironment(f.config, f.options)).dirty, true);
  git(f.root, 'add', 'new-file');
  const before = await readFile(join(f.root, '.git', 'index'));
  assert.equal((await probeEnvironment(f.config, f.options)).dirty, true);
  assert.deepEqual(await readFile(join(f.root, '.git', 'index')), before);
  git(f.root, 'config', 'core.fsmonitor', 'exit 1');
  assert.equal((await probeEnvironment(f.config, f.options)).dirty, undefined);
});

test('linked worktree verifies common directory and cannot fall back to the main interpreter', async t => {
  const f = await fixture(t); const work = join(f.trees, 'feature');
  git(f.root, 'worktree', 'add', '-b', 'feature/4.5.1', work);
  f.options.pathFor = () => work; f.config.instance.branch = 'feature/4.5.1';
  const states = await result(f); assert.equal(states.worktree, 'ready'); assert.equal(states.python, 'python-missing');
});

test('simulated Windows 4.x and Apple Silicon 5.x use their own interpreters and package managers', async t => {
  const f = await fixture(t);
  Object.assign(f.options, { platform: 'win32', arch: 'x64' });
  Object.assign(f.config.host, { platform: 'win32', arch: 'x64' });
  f.config.instance.runtime = f.project.runtime = 'native';
  const mac = f.project.python;
  f.project.pythonVersion = '3.6.8';
  assert.equal((await result(f)).python, 'python-missing');
  f.project.python = join(f.root, '.venv', 'Scripts', 'python.exe');
  await mkdir(join(f.root, '.venv', 'Scripts')); await writeFile(f.project.python, 'fixture');
  assert.equal((await result(f)).python, 'ready');
  git(f.root, 'branch', '-m', 'develop/5.3.0');
  Object.assign(f.config.host, { platform: 'darwin', arch: 'arm64' });
  Object.assign(f.options, { platform: 'darwin', arch: 'arm64' });
  Object.assign(f.config.instance, { branch: 'develop/5.3.0', pythonArch: 'arm64' });
  f.config.template.versionFamily = '5.3.x';
  f.config.template.requirements.test = ['uv','privateDependencies'];
  f.options.tools.uv = process.execPath;
  Object.assign(f.project, { version: '5.3.0', python: mac, pythonVersion: '3.11.9' });
  assert.equal((await result(f)).python, 'python-arch');
  f.project.pythonArch = 'arm64';
  const checks = await result(f);
  assert.equal(checks.python, 'ready'); assert.equal(checks.uv, 'ready');
});
