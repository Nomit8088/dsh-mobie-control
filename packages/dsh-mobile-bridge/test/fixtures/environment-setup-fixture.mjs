// P8 setup executor fixture. Everything lives in one mkdtemp directory; every tool is a fake node script
// that writes only below that directory and appends its invocation to calls.jsonl.
import { createHash } from 'node:crypto';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as p from '@dsh-mobile/protocol';
import { environmentRepoKey, environmentRootIdentity } from '../../src/environment-probe.ts';
import { processToolbox } from '../../src/environment-setup-toolbox.ts';
import { beginSetupLogin } from '../../src/environment-setup-executor.ts';
import { SetupLoginBroker } from '../../src/environment-setup-login.ts';

export async function localLogin(f, delivery, resume = 1, options = {}, deps = f.deps()) {
  const provider = {
    supports: (purpose, digest) => f.run().local.tools[purpose]?.sha256 === digest,
    immutableHelper: (path, digest) => Object.values(f.run().local.tools).some(t => t.path === path && t.sha256 === digest),
    login: async () => ({ role: 'owner', accountId: delivery.accountId, hostId: delivery.recipe.hostId }),
    use: async () => true,
    ...options.provider,
  };
  deps.ctx.loginBroker ??= new SetupLoginBroker({ indexUrl: 'https://index.invalid/simple/', ...options, provider });
  return beginSetupLogin(delivery, deps, resume);
}

export const remote = 'https://example.invalid/team/demo.git';
const sha = b => createHash('sha256').update(b).digest('hex');
const id = (prefix, n) => prefix + createHash('md5').update(String(n)).digest('hex');

// Windows cannot launch extensionless shebang scripts. Only interpret this fixture's
// known fake tools, after the real toolbox has validated the pin, argv and environment.
const scripts = new Set();
const execFile = childProcess.execFile;
function runFixtureTool(file, ...args) {
  if (!scripts.has(file)) return execFile(file, ...args);
  return execFile(process.execPath, [file, ...args[0]], ...args.slice(1));
}
function registerScripts(t, paths) {
  if (!scripts.size) {
    childProcess.execFile = runFixtureTool;
    syncBuiltinESMExports();
  }
  for (const path of paths) scripts.add(path);
  t.after(() => {
    for (const path of paths) scripts.delete(path);
    if (!scripts.size) {
      childProcess.execFile = execFile;
      syncBuiltinESMExports();
    }
  });
}

const fake = dir => `#!${process.execPath}
'use strict';
const fs = require('fs'), path = require('path');
const dir = ${JSON.stringify(dir)};
const tool = path.basename(__filename);
const argv = process.argv.slice(2);
const verb = tool === 'git' ? 'clone' : tool === 'python' ? 'venv' : argv[0];
fs.appendFileSync(path.join(dir, 'calls.jsonl'), JSON.stringify({ tool, verb, argv, file: __filename, cwd: process.cwd(), home: process.env.HOME || null, env: Object.keys(process.env).sort() }) + '\\n');
const control = k => { try { return fs.readFileSync(path.join(dir, 'control', k), 'utf8').trim(); } catch { return ''; } };
const mode = control(tool + '-' + verb);
(async () => {
let input = '';
for await (const part of process.stdin) input += part;
if (input) {
  const { port, ticket, source } = JSON.parse(input);
  const digest = data => require('node:crypto').createHash('sha256').update(data).digest('hex');
  const command = digest(JSON.stringify([__filename, argv, process.cwd(), digest(fs.readFileSync(__filename))]));
  const expected = tool === 'git' ? argv[argv.indexOf('--') + 1] : 'https://index.invalid/simple/';
  if (source !== expected) process.exit(4);
  const child = require('node:child_process').spawnSync(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.env) + require("fs").readFileSync(0))'], { stdio: ['inherit', 'pipe', 'pipe'] });
  if (child.status !== 0 || child.stdout.includes(ticket) || JSON.stringify(process.argv).includes(ticket)) process.exit(6);
  const response = await fetch('http://127.0.0.1:' + port + '/' + command, { method: 'POST', redirect: 'error',
    headers: { Authorization: 'Bearer ' + ticket, 'x-setup-source': source } });
  if (response.status !== 204) process.exit(5);
}
if (!input && mode === 'login') {
  process.stderr.write(tool === 'git' ? "fatal: could not read Username for 'https://example.invalid': terminal prompts disabled\\n" : 'error: HTTP status 401 Unauthorized secret-token-xyz\\n');
  process.exit(tool === 'git' ? 128 : 2);
}
if (mode === 'fail' || mode === 'fail-touch') {
  if (mode === 'fail-touch') fs.writeFileSync(path.join(process.cwd(), 'intruder.txt'), 'someone else');
  process.stderr.write('boom secret-token-xyz\\n'); process.exit(1);
}
const layout = control('layout') === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python'];
const venvOf = () => process.env.UV_PROJECT_ENVIRONMENT || process.env.VIRTUAL_ENV;
if (verb === 'clone') {
  const [url, target] = argv.slice(argv.indexOf('--') + 1);
  const b = argv.includes('--branch') ? argv[argv.indexOf('--branch') + 1] : 'main';
  if (fs.existsSync(target) && fs.readdirSync(target).length) { process.stderr.write('fatal: destination exists\\n'); process.exit(128); }
  fs.mkdirSync(path.join(target, '.git', 'refs', 'heads', ...b.split('/').slice(0, -1)), { recursive: true });
  fs.writeFileSync(path.join(target, '.git', 'HEAD'), 'ref: refs/heads/' + b + '\\n');
  fs.writeFileSync(path.join(target, '.git', 'config'), '[core]\\n\\tbare = false\\n[remote "origin"]\\n\\turl = ' + url + '\\n');
  fs.writeFileSync(path.join(target, '.git', 'refs', 'heads', ...b.split('/')), 'a'.repeat(40) + '\\n');
  for (const f of ['pyproject.toml', 'uv.lock', 'poetry.lock']) fs.writeFileSync(path.join(target, f), f);
} else if (verb === 'venv') {
  const v = argv[argv.length - 1];
  fs.mkdirSync(path.join(v, layout[0]), { recursive: true });
  fs.writeFileSync(path.join(v, ...layout), 'fake interpreter');
  fs.writeFileSync(path.join(v, 'pyvenv.cfg'), 'home = fake\\n');
} else if (verb === 'sync' || verb === 'install') {
  fs.writeFileSync(path.join(venvOf(), 'deps-installed'), tool);
} else process.exit(3);
})().catch(() => process.exit(7));
`;

/** A repository as the fake `git clone` leaves it, for "existing" fixtures. */
export async function fakeRepo(target, url = remote, branch = 'main') {
  await mkdir(join(target, '.git', 'refs', 'heads', ...branch.split('/').slice(0, -1)), { recursive: true });
  await writeFile(join(target, '.git', 'HEAD'), `ref: refs/heads/${branch}\n`);
  await writeFile(join(target, '.git', 'config'), `[remote "origin"]\n\turl = ${url}\n`);
  await writeFile(join(target, '.git', 'refs', 'heads', ...branch.split('/')), 'b'.repeat(40) + '\n');
}

export function fakeOccupancy() {
  const held = new Map();
  const o = {
    held, mode: 'normal', claims: 0,
    async peek(resources) { return o.mode !== 'normal' ? o.mode : resources.some(r => held.has(r.key)) ? 'busy' : 'free'; },
    async acquire({ runId, resources }) {
      o.claims++;
      if (o.mode !== 'normal') return { state: o.mode };
      if (resources.some(r => held.has(r.key) && held.get(r.key) !== runId)) return { state: 'busy' };
      for (const r of resources) held.set(r.key, runId);
      return { state: 'acquired', release: async () => { for (const r of resources) if (held.get(r.key) === runId) held.delete(r.key); } };
    },
  };
  return o;
}

/**
 * opts: platform ('darwin'|'win32'), target ('absent'|'empty'|'existing-repo'), staged (tool name or null),
 * register (bool), cetus (pre-existing .cetus-setup with a foreign file), occupancy (shared fake).
 */
export async function setupFixture(t, opts = {}) {
  const platform = opts.platform ?? 'darwin', v4 = platform === 'win32';
  const recipeId = v4 ? 'poetry-python36-win32' : 'uv-python311-darwin', manager = v4 ? 'poetry' : 'uv';
  const home = await realpath(await mkdtemp(join(tmpdir(), 'p8-setup-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const bin = join(home, 'bin'), volume = join(home, 'volume'), journalDir = join(home, 'journal'), controlDir = join(home, 'control');
  await mkdir(bin); await mkdir(volume); await mkdir(controlDir); await mkdir(join(home, 'staging'));
  for (const name of ['git', 'uv', 'poetry', 'python', 'task']) { await writeFile(join(bin, name), fake(home)); await chmod(join(bin, name), 0o755); }
  if (v4) await writeFile(join(controlDir, 'layout'), 'win32');
  const digest = async path => sha(await readFile(path));
  const targetPath = join(volume, 'projects', 'demo'), venvPath = join(targetPath, '.venv'), toolsPath = join(volume, '.cetus-setup', 'tools');
  if (process.platform === 'win32') {
    await writeFile(join(home, 'package.json'), '{"type":"commonjs"}');
    registerScripts(t, ['git', manager, 'task', 'python'].flatMap(name => [join(bin, name), join(toolsPath, `${name}-0.5.0`, name)]));
  }
  const targetState = opts.target ?? 'absent';
  if (targetState === 'empty') await mkdir(targetPath, { recursive: true });
  if (targetState === 'existing-repo') await fakeRepo(targetPath, remote, v4 ? 'release/4.5.x' : 'develop/5.3.0');
  if (opts.cetus) { await mkdir(join(volume, '.cetus-setup'), { recursive: true }); await writeFile(join(volume, '.cetus-setup', 'other.txt'), 'foreign'); }
  const tools = {};
  for (const name of ['git', manager, 'task']) {
    let path = join(bin, name), source = 'host';
    if (opts.staged === name) { path = join(home, 'staging', name); await copyFile(join(bin, name), path); await chmod(path, 0o755); source = 'staged'; }
    tools[name] = { path, source, version: '0.5.0', sha256: await digest(path) };
  }
  const repoKey = environmentRepoKey(remote);
  const hostId = 'h_' + 'a'.repeat(32), templateId = 'et_' + 'b'.repeat(32), instanceId = 'ei_' + 'c'.repeat(32);
  const template = { templateId, revision: 1, projectId: v4 ? 'kingeye-v4' : 'kingeye-v5', versionFamily: v4 ? '4.5.x' : '5.3.x', platforms: ['darwin', 'win32'],
    requirements: { inspect: ['git', 'repoIdentity', 'versionMatch'], test: ['python', manager, 'task'], deliver: [] } };
  const host = { hostId, revision: 1, platform, arch: platform === 'darwin' ? 'arm64' : 'x64', roots: [{ ref: 'ext' }], worktreeRootRef: 'ext', maxParallel: 2, maxWriters: 1 };
  const instance = { instanceId, revision: 1, hostId, projectId: template.projectId, workspaceId: 'ws1', repoKey, rootRef: 'ext', templateId,
    runtime: 'native', preferred: true, branch: v4 ? 'release/4.5.x' : 'develop/5.3.0' };
  const config = { template, host, instance, environmentRevision: 3 };
  const request = { recipeId, scope: 'test', target: { relativePath: 'projects/demo' } };
  const recipe = p.buildSetupRecipe(config, request);
  if (!recipe) throw new Error('fixture recipe');
  const configDigest = p.environmentDigest(config);
  const recipeDigest = p.setupRecipeDigest({ request, recipe, configDigest, environmentRevision: 3 });
  const interpreter = { path: join(bin, 'python'), sha256: await digest(join(bin, 'python')), version: v4 ? '3.6.15' : '3.11.9', arch: host.arch };
  const accountId = 'acct_' + 'd'.repeat(32);
  const clock = { now: 2_000_000 };

  /** Preview, approval and delivery for run number n (distinct runId and approvalId). */
  function run(n = 1, previewPatch = {}, acknowledgements = recipe.risks.filter(c => p.SETUP_RISKS[c].ack)) {
    const runId = id('es_', n), approvalId = id('ea_', n);
    const local = { rootPath: volume, targetPath, venvPath, toolsPath, targetState, tools: structuredClone(tools), interpreter, remote, previewDigest: '' };
    const preview = { runId, recipeDigest, observedAt: 1, steps: p.SETUP_STEP_IDS.map(stepId => ({ stepId, status: 'absent' })), risks: [], disk: 'sufficient',
      executor: 'enabled', factsDigest: sha(JSON.stringify(local)), ...previewPatch };
    local.previewDigest = p.setupPreviewDigest(preview);
    const approval = { approvalId, runId, recipeDigest, previewDigest: local.previewDigest, configDigest, accountId, hostId, hostEpoch: 1, grantEpoch: 1,
      environmentRevision: 3, approvedAt: 1_000_000, expiresAt: 1_000_000 + 3_600_000, acknowledgements };
    const delivery = { phase: 'execute', runId, deliverySeq: 1, accountId, hostEpoch: 1, grantEpoch: 1, policyRevision: 1, issuedAt: 1_900_000, expiresAt: 2_200_000,
      config, configDigest, request, recipe, recipeDigest, approval };
    return { runId, approvalId, delivery, preview, local };
  }
  const registry = new Map();
  const workspaces = { pathFor: id => registry.get(id) };
  if (opts.register !== false) workspaces.register = async path => { registry.set('ws1', path); return 'ws1'; };
  const occupancy = opts.occupancy ?? fakeOccupancy();
  // The owner mapping in the shape the real preview parses: pinned host tools, a staged artifact, interpreters, remotes by repo key.
  const mappedTools = Object.fromEntries(Object.entries(tools).map(([name, t]) => {
    const pin = { path: t.path, sha256: t.sha256, version: t.version };
    return [name, t.source === 'staged' ? { stage: pin } : pin];
  }));
  const ctx = { mapping: { roots: { ext: { path: volume, identity: await environmentRootIdentity(volume) } }, repositories: { [repoKey]: { remote } },
    interpreters: [{ path: interpreter.path, sha256: interpreter.sha256, version: interpreter.version, arch: interpreter.arch }], tools: mappedTools },
    workspaces, occupancy, platform, arch: host.arch, executor: 'enabled', now: () => clock.now };
  const state = { authority: true };
  const checkpoints = [];
  /** answers: array of checkpoint answers consumed in order (default continue), or a function(report, n). */
  function deps(r = run(), extra = {}) {
    const answers = extra.answers ?? [];
    const { answers: _a, ...rest } = extra;
    return {
      ctx, journalDir, toolbox: processToolbox(), now: () => clock.now, authority: () => state.authority,
      preview: async () => ({ preview: structuredClone(r.preview), local: structuredClone(r.local) }),
      checkpoint: async report => {
        checkpoints.push(structuredClone(report));
        return typeof answers === 'function' ? answers(report, checkpoints.length) : answers.shift() ?? 'continue';
      },
      ...rest,
    };
  }
  async function calls(filter = {}) {
    const text = await readFile(join(home, 'calls.jsonl'), 'utf8').catch(() => '');
    return text.split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(c => Object.entries(filter).every(([k, v]) => c[k] === v));
  }
  const control = (name, value) => value === undefined ? rm(join(controlDir, name), { force: true }) : writeFile(join(controlDir, name), value);
  return { home, bin, volume, journalDir, targetPath, venvPath, toolsPath, platform, manager, recipe, config, ctx, registry, occupancy, state, clock, checkpoints, run, deps, calls, control, interpreter };
}
