import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const version = '0.4.0-rc.1';
const provider = 'cetus-test';
const model = 'controlled';

// Keep the RC1 dependencies of SessionController, the Agent loop and local environment projections.
// dsh-api-gateway is the in-process Typert service. No WebServer, tool definitions or model routes.
function entries(home, cwd) {
  const config = {
    'agent-default-model': { provider, model },
    'session-persistence-jsonl': { root: join(home, 'sessions') },
    'session-query-sqlite': { path: ':memory:', openAt: 'never' },
    'storage-json': { root: join(home, 'storages') },
    'storage-domain': { backend: 'json' },
    'sandbox-policy': { mode: 'read-only', workspaceRoot: cwd },
    'user-approval': { policy: 'ask' },
    'system-prompt': { personaPrefix: 'Local test', includeHarnessIdentity: false, includeRuntimeContext: false },
  };
  return [
    { id: 'timer', name: '@deepseek-ai/cordis-plugin-timer' },
    ...[
      'llm', 'agent', 'agent-loop', 'agent-default-model', 'llm-retry', 'system-prompt', 'tools',
      'tool-registry-native', 'session-store', 'session-data-persisted', 'session-persistence-jsonl',
      'session-query-sqlite', 'session-projection', 'session-checkpoint-policy', 'session-title',
      'storage', 'storage-json', 'storage-domain', 'workspace', 'session-environment', 'working-directory',
      'sandbox-local', 'sandbox-policy', 'user-approval', 'fs-local', 'attachment-local', 'commands', 'client-connection',
      'client-file-upload', 'typert-registry', 'api-remote-access', 'api-gateway', 'api-session-controller',
    ].map(id => ({ id, name: `@deepseek-ai/dsh-${id}`, config: config[id] })),
  ];
}

export async function bootHost({ home, cwd, first }) {
  const install = process.env.DSH_INSTALL_DIR;
  const installAnchor = join(install, 'package.json');
  const resolve = createRequire(installAnchor).resolve;
  const manifest = file => JSON.parse(readFileSync(file, 'utf8'));
  const cli = manifest(installAnchor);
  assert.equal(cli.name, '@deepseek-ai/dsh');
  assert.equal(cli.version, version);
  const cordis = manifest(resolve('@deepseek-ai/cordis/package.json')).version;
  assert.equal(cordis, '4.3.0');
  const plugins = entries(home, cwd);
  for (const name of ['@deepseek-ai/cordis', '@deepseek-ai/dsh-app-boot', ...plugins.map(row => row.name)]) {
    const file = realpathSync.native(resolve(`${name}/package.json`));
    assert.ok(file.startsWith(install + sep));
    const pkg = manifest(file);
    assert.equal(pkg.name, name);
    if (name.startsWith('@deepseek-ai/dsh-')) assert.equal(pkg.version, version);
  }
  const load = id => import(pathToFileURL(resolve(`@deepseek-ai/dsh-${id}`)).href);
  const boot = await load('app-boot');
  assert.equal(boot.getDshRuntimeVersion(), version);
  // Never let a temporary profile resolve a different copy from one of its parent directories.
  for (const row of plugins) {
    const file = realpathSync.native(resolve(row.name));
    assert.ok(file.startsWith(install + sep));
    row.name = pathToFileURL(file).href;
  }
  const name = process.env.DSH_PROFILE;
  const dir = join(home, 'profiles', name);
  const dataDir = join(home, 'mobile-bridge');
  const root = join(dir, 'cordis.root.yml');
  const patchPath = join(dir, 'cordis.patch.yml');
  const patch = JSON.stringify([{ insert: plugins }]);
  if (first) {
    boot.initProfile(dir, []);
    mkdirSync(join(home, 'sessions'));
    mkdirSync(dataDir);
    writeFileSync(root, '[]\n', { flag: 'wx' });
    writeFileSync(patchPath, patch);
  }
  assert.ok(readFileSync(root, 'utf8') === '[]\n' && readFileSync(patchPath, 'utf8') === patch);
  const profile = boot.loadProfileDirectory(name, dir, installAnchor);
  assert.equal(profile.layers.length, 0);
  const ctx = await boot.boot(name, root, profile.patches, ctx => {
    ctx.provide('profileContext', { name, dir, patchPath, cwd, home, installAnchor, runtimeVersion: version,
      startedBundles: [], overlayPaths: [], telemetryDisabledEnv: '1' });
  }, pathToFileURL(installAnchor).href);
  try {
    const impl = key => ctx.reflect._getImpl(key, true);
    const backend = impl('sessionPersistence');
    assert.ok(backend.value instanceof (await load('session-persistence-jsonl')).JsonlSessionPersistence);
    assert.equal(backend.value.root, join(home, 'sessions'));
    assert.equal(backend.ctx.fiber.runtime.name, 'session-persistence-jsonl-service');
    assert.equal(backend.ctx.fiber.parent.fiber.runtime.name, 'session-persistence-jsonl');
    assert.ok(impl('sessionController').value instanceof (await load('api-session-controller')).SessionController);
    assert.ok(ctx.get('workspaceRegistry') && ctx.get('sandboxPolicy'));
    assert.deepEqual(ctx.llm.listProviders(), []);
    for (const key of ['webServer', 'schedule', 'credentials', 'mobilePlatformProviderIdentity']) {
      assert.equal(ctx.get(key), undefined);
    }
    return { ctx, controller: ctx.sessionController, dataDir, home, cwd, cordis, LlmAdapter: (await load('llm')).LlmAdapter };
  } catch (error) {
    await ctx.fiber.dispose();
    throw error;
  }
}

export { model, provider };
