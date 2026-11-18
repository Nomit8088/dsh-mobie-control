// Installed public providers only; no Agent, profile, model, tool or approval.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function runtimeRootArgument(argv = process.argv.slice(2)) {
  const at = argv.indexOf('--runtime-root');
  const root = at < 0 ? process.env.DSH_PHASE_A_RUNTIME_ROOT : argv[at + 1];
  if (!root) throw new Error('Required: --runtime-root <installed @deepseek-ai/dsh directory>');
  return root;
}

export async function loadJsonlRuntime(runtimeRoot) {
  const root = await realpath(runtimeRoot);
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.name, '@deepseek-ai/dsh');
  assert.equal(pkg.version, '0.2.2-rc.1', 'this evidence is pinned to the installed runtime');
  const names = ['cordis', 'dsh-scope', 'dsh-session', 'dsh-session-persistence-jsonl', 'dsh-session-query', 'dsh-storage', 'dsh-storage-json', 'dsh-storage-domain', 'dsh-workspace'];
  const files = names.map(name => path.join(root, 'node_modules', '@deepseek-ai', name, 'lib', 'index.js'));
  const modules = await Promise.all(files.map(file => import(pathToFileURL(file).href)));
  const [cordis, scope, session, jsonl, query, storage, storageJson, storageDomain, workspace] = modules;
  assert.equal(typeof jsonl.apply, 'function');
  assert.ok(jsonl.Config);
  assert.equal(jsonl.name, 'session-persistence-jsonl');
  return {
    root, version: pkg.version, Context: cordis.Context, createScope: scope.createScope,
    SessionStore: session.SessionStore, SessionQueryEngine: query.SessionQueryEngine,
    session, jsonl, storage, storageJson, storageDomain, workspace,
    artifacts: await Promise.all(files.map(async (file, index) => ({
      name: names[index], path: path.relative(root, file).replaceAll('\\', '/'),
      sha256: createHash('sha256').update(await readFile(file)).digest('hex'),
    }))),
  };
}

// Require a caller-owned temporary root, including on reload. Resolve every
// existing ancestor so a symlink cannot redirect storage into a real profile.
export async function assertTemporaryDataRoot(dataRoot) {
  assert.ok(typeof dataRoot === 'string' && path.isAbsolute(dataRoot), 'dataRoot must be an explicit absolute temporary path');
  const temp = await realpath(tmpdir());
  const target = path.resolve(dataRoot);
  let existing = target;
  const missing = [];
  while (true) {
    try {
      existing = await realpath(existing);
      break;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = path.dirname(existing);
      if (parent === existing) throw error;
      missing.unshift(path.basename(existing));
      existing = parent;
    }
  }
  const canonical = path.join(existing, ...missing);
  const relative = path.relative(temp, canonical);
  assert.ok(relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative), 'dataRoot must be strictly inside the OS temporary directory');
  return canonical;
}

/**
 * Public JSONL composition. dataRoot is required, fixed, and never inferred from
 * DSH_HOME or a profile. dispose() does not delete data, so callers can reopen.
 * create(header) returns pending state: explicitly await handle.flush() to make
 * an empty session durable. No implicit flush is hidden in this helper.
 */
export async function createJsonlFixture({ runtimeRoot, dataRoot, withQuery = true, withWorkspace = false, runtime: loaded, sessionStore, persistenceFacade } = {}) {
  const runtime = loaded ?? await loadJsonlRuntime(runtimeRoot);
  const root = await assertTemporaryDataRoot(dataRoot);
  const context = new runtime.Context(); // Includes the real Cordis LoggerService.
  const scope = runtime.createScope(context, { id: `phase-a-jsonl-${randomUUID()}` });
  const ctx = scope.ctx;
  const fibers = [];
  const mount = async (target, plugin, config) => {
    const fiber = target.plugin(plugin, config);
    fibers.push(fiber);
    await fiber.await();
  };
  const dispose = async () => {
    // Unload consumers before providers, as required by JSONL's public contract.
    try {
      for (const fiber of [...fibers].reverse()) await fiber.dispose();
    } finally {
      await scope.dispose();
    }
  };
  try {
    const rawCtx = persistenceFacade ? ctx.isolate('sessionPersistence') : ctx;
    await mount(rawCtx, { name: runtime.jsonl.name, Config: runtime.jsonl.Config, apply: runtime.jsonl.apply }, {
      root, compression: 'none', listConcurrency: 3,
    });
    const rawBackend = rawCtx.get('sessionPersistence');
    assert.ok(rawBackend, 'public plugin did not provide sessionPersistence');
    if (persistenceFacade) await mount(ctx, {
      name: 'phase-a-persistence-facade',
      async apply(facadeCtx) {
        facadeCtx.provide('sessionPersistence', await persistenceFacade(rawBackend, facadeCtx));
      },
    });
    const backend = ctx.get('sessionPersistence');
    assert.ok(backend);
    await mount(ctx, sessionStore ?? runtime.SessionStore);
    if (withQuery) await mount(ctx, runtime.SessionQueryEngine);
    if (withWorkspace) {
      await mount(ctx, runtime.storage.Storage);
      await mount(ctx, runtime.storageJson, { root: path.join(root, '.fixture-workspace') });
      await mount(ctx, runtime.storageDomain, { backend: 'json' });
      await mount(ctx, runtime.workspace.WorkspaceRegistry);
    }
    return {
      ctx, rawCtx, backend, rawBackend, sessions: ctx.get('sessions'), query: withQuery ? ctx.get('sessionQuery') : undefined,
      runtime, dataRoot: root, workspace: withWorkspace ? ctx.get('workspaceRegistry') : undefined,
      header(id = `phase-a-jsonl-${randomUUID()}`, overrides = {}) {
        return { version: runtime.session.SESSION_FORMAT_VERSION, id: runtime.session.SessionId(id), createdAt: Date.now(), isSeeded: false, ...overrides };
      },
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
