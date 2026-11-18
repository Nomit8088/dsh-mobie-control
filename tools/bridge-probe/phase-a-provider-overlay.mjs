// A-05 provider-overlay feasibility. Installed host, installed public providers,
// a caller-owned home layer and an explicit temporary data root. The wrapped
// backend is the installed JSONL provider reading the same history root: nothing
// is written into the installation, no empty root stands in for the real one.
//
// Question: can a supported home-level patch layer (a) disable the stock
// `session-persistence-jsonl` row and (b) insert a same-package provider row that
// provides `sessionPersistence` to the rest of the composition? This is evidence
// about the extension seam, not a claim that every Host writer is admitted.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertTemporaryDataRoot } from './phase-a-jsonl-fixture.mjs';

export const STOCK_ROW = 'session-persistence-jsonl';
export const STOCK_PACKAGE = '@deepseek-ai/dsh-session-persistence-jsonl';
export const OVERLAY_ROW = 'phase-a-provider-overlay';

const OVERLAY_SOURCE = `
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function apply(ctx, config) {
  return (async () => {
    const load = relative => import(pathToFileURL(path.join(config.runtimeRoot, relative)).href);
    const { Context } = await load('node_modules/@deepseek-ai/cordis/lib/index.js');
    const jsonl = await load('node_modules/@deepseek-ai/dsh-session-persistence-jsonl/lib/index.js');
    // The stock row is disabled, so this inner Context owns the only live
    // backend instance and the facade is what the composition consumes.
    const rawCtx = new Context();
    const fiber = rawCtx.plugin({ name: jsonl.name, Config: jsonl.Config, apply: jsonl.apply },
      { root: config.root });
    await fiber.await();
    const raw = rawCtx.get('sessionPersistence');
    if (!raw) throw new Error('PHASE_A_OVERLAY_RAW_MISSING');
    const observed = { reads: 0, writes: 0, creates: 0, opened: 0, errors: [] };
    const record = (kind, id) => { observed[kind] += 1; observed.opened += 1; if (id) observed.lastId = id; };
    const facade = {
      get identity() { return raw.identity; },
      create(header, options) { record('creates', header?.id); return raw.create(header, options); },
      open(id, access, options) { record(access === 'write' ? 'writes' : 'reads', id); return raw.open(id, access, options); },
      stat(id, options) { return raw.stat(id, options); },
      list(options) { return raw.list(options); },
      flush() { return raw.flush?.(); },
    };
    ctx.provide('sessionPersistence', facade);
    ctx.provide('phaseA05Overlay', { raw, facade, observed, root: config.root,
      rawBackendName: jsonl.name });
    ctx.effect(() => async () => {
      try { await fiber.dispose(); } finally { await rawCtx.fiber.dispose(); }
    }, 'phase-a provider overlay raw owner');
  })();
}
`;

/** Session ids recorded on disk under a history root, in either artifact naming
 * generation: legacy `session.jsonl.zstd` and versioned `session.v3.jsonl.zstd`. */
export async function scanCatalog(root) {
  const ids = new Set();
  for (const project of await readdir(root, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    const projectPath = path.join(root, project.name);
    for (const entry of await readdir(projectPath, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const files = await readdir(path.join(projectPath, entry.name));
      if (files.some(name => /^session.*\.jsonl(\.zstd)?$/.test(name))) ids.add(entry.name);
    }
  }
  return ids;
}

export async function loadAppBoot(runtimeRoot) {
  const root = path.resolve(runtimeRoot);
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.name, '@deepseek-ai/dsh');
  const appBootPath = path.join(root, 'node_modules/@deepseek-ai/dsh-app-boot/lib/index.js');
  const appBoot = await import(pathToFileURL(appBootPath).href);
  for (const name of ['loadProfileDirectory', 'composeEntries', 'readProfilePatches',
    'createRuntimeResolution', 'boot', 'PluginPackages']) {
    assert.equal(typeof appBoot[name], 'object' === typeof appBoot[name] ? 'object' : 'function',
      `app-boot must expose ${name}`);
  }
  return {
    appBoot, appBootPath, version: pkg.version,
    sha256: createHash('sha256').update(await readFile(appBootPath)).digest('hex'),
  };
}

/**
 * Boot a caller-owned composition whose home layer replaces the stock JSONL row.
 * `profileDir` is a profile manifest directory; the caller owns `dataRoot` (inside
 * the OS temporary directory) and may point `historyRoot` at a previously written
 * root. Nothing outside `dataRoot` is written.
 */
export async function createProviderOverlayComposition({
  runtimeRoot, profileDir, installAnchor, dataRoot, historyRoot,
} = {}) {
  const loaded = await loadAppBoot(runtimeRoot);
  const { appBoot } = loaded;
  const root = await assertTemporaryDataRoot(dataRoot);
  const history = path.resolve(historyRoot ?? path.join(root, 'history'));
  const home = path.join(root, 'home');
  const scratch = path.join(root, 'overlay');
  await mkdir(home, { recursive: true });
  await mkdir(scratch, { recursive: true });
  await mkdir(history, { recursive: true });
  const anchor = installAnchor ?? path.join(runtimeRoot, 'package.json');
  const profile = appBoot.loadProfileDirectory('phase-a-overlay', profileDir, anchor);

  const providerPath = path.join(scratch, 'provider.mjs');
  await writeFile(providerPath, OVERLAY_SOURCE);

  // Disable every leaf row this seam does not need, then insert the provider last
  // so it mounts after the rows that declare their injections.
  const allow = new Set(['session']);
  const baseRows = appBoot.composeEntries([[
    ...profile.layers.flatMap(layer => layer.patches), ...profile.patches,
  ]]);
  const stockRow = baseRows.find(row => row.id === STOCK_ROW);
  assert.equal(stockRow?.name, STOCK_PACKAGE, 'the installed composition must carry the stock JSONL row');
  const disableRows = baseRows
    .filter(row => row.id && !row.group && !allow.has(row.id))
    .map(row => ({ id: row.id, ...(row.name ? { name: row.name } : {}), disabled: true }));
  const homePatch = [
    ...disableRows,
    { insert: [{ id: OVERLAY_ROW, name: pathToFileURL(providerPath).href,
      config: { runtimeRoot: path.resolve(runtimeRoot), root: history } }] },
  ];
  await writeFile(path.join(home, 'cordis.patch.yml'), JSON.stringify(homePatch, null, 2));

  const patches = appBoot.readProfilePatches('phase-a-overlay', {
    dir: profileDir, patchPath: profile.patchPath, installAnchor: anchor, home, overlays: [],
  }, profile);
  const composed = appBoot.composeEntries([patches]);
  const enabled = composed.filter(row => row.disabled !== true && row.id).map(row => row.id);
  const configPath = path.join(root, 'cordis.root.yml');
  await writeFile(configPath, '[]\n');
  const resolution = await appBoot.createRuntimeResolution({ installAnchor: anchor, profile, home });
  // Bundles resolve relative to the profile directory, not the install root.
  const profileBaseUrl = pathToFileURL(path.resolve(profileDir) + path.sep).href;

  let ctx;
  try {
    ctx = await appBoot.boot('phase-a-overlay', configPath, patches, async bootCtx => {
      await bootCtx.plugin(appBoot.PluginPackages, { resolution }).await();
    }, profileBaseUrl);
  } catch (error) {
    throw new Error(`provider overlay boot failed: ${error.message}`, { cause: error });
  }
  // The provider row mounts asynchronously (it awaits the installed backend
  // before it can provide the facade), so wait for it explicitly instead of
  // assuming the boot return implies every inserted row has activated.
  let overlay = ctx.get('phaseA05Overlay');
  for (let waited = 0; !overlay && waited < 20_000; waited += 50) {
    await new Promise(resolve => setTimeout(resolve, 50));
    overlay = ctx.get('phaseA05Overlay');
  }
  if (!overlay) {
    const inserts = patches.filter(entry => entry.insert).flatMap(entry => entry.insert);
    throw new Error('the inserted provider row did not mount; enabled rows: '
      + enabled.join('|') + '; composed rows: ' + composed.length
      + '; patch inserts: ' + inserts.map(entry => entry.id + '=' + entry.name).join(',')
      + '; provider exists: ' + String(existsSync(providerPath)));
  }
  assert.equal(ctx.get('sessionPersistence'), overlay.facade,
    'the composition must consume the inserted facade');

  let disposed = false;
  return {
    ctx, home, providerPath, history, enabled, composed, disableCount: disableRows.length,
    overlay, appBootSha256: loaded.sha256, runtimeVersion: loaded.version,
    historyCatalog() { return scanCatalog(history); },
    async catalog() {
      const listed = await overlay.facade.list();
      const ids = listed.map(item => item?.header?.id ?? item?.id).filter(Boolean);
      const onDisk = await scanCatalog(history);
      return {
        providerCount: ids.length, onDiskCount: onDisk.size,
        missing: [...onDisk].filter(id => !ids.includes(id)),
        extra: ids.filter(id => !onDisk.has(id)),
        ids,
      };
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      await ctx.fiber.dispose();
    },
  };
}

/** A second independent backend over the same root: a normal writer that never
 * passes through the inserted facade. Writes stay inside the caller's root. */
export async function writeUnadmittedSession({ runtimeRoot, root, id }) {
  const load = relative => import(pathToFileURL(path.join(runtimeRoot, relative)).href);
  const { Context } = await load('node_modules/@deepseek-ai/cordis/lib/index.js');
  const jsonl = await load('node_modules/@deepseek-ai/dsh-session-persistence-jsonl/lib/index.js');
  const ctx = new Context();
  const fiber = ctx.plugin({ name: jsonl.name, Config: jsonl.Config, apply: jsonl.apply }, { root });
  await fiber.await();
  const backend = ctx.get('sessionPersistence');
  assert.ok(backend, 'the unadmitted writer needs the installed public provider');
  try {
    const header = { version: 4, id, createdAt: Date.now(), isSeeded: false };
    const handle = await backend.create(header);
    await handle.flush();
    await handle.close();
    return { id };
  } finally {
    await fiber.dispose();
    await ctx.fiber.dispose();
  }
}
