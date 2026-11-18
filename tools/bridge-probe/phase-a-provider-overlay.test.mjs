// A-05 provider-overlay feasibility against the installed Host. Requires the real
// installation because the seam under test is app-boot's own patch composition:
//   node --test tools/bridge-probe/phase-a-provider-overlay.test.mjs -- \
//     --runtime-root <installed @deepseek-ai/dsh> [--profile-dir <profile dir>]
// Nothing is written outside a caller-owned temporary root.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import {
  OVERLAY_ROW, STOCK_ROW, createProviderOverlayComposition, scanCatalog, writeUnadmittedSession,
} from './phase-a-provider-overlay.mjs';

const argv = process.argv.slice(2);
const flag = name => {
  const at = argv.indexOf(name);
  return at < 0 ? undefined : argv[at + 1];
};
const runtimeRoot = flag('--runtime-root') ?? process.env.DSH_PHASE_A_RUNTIME_ROOT;
const profileDir = flag('--profile-dir') ?? process.env.DSH_PHASE_A_PROFILE_DIR
  ?? path.join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.dsh', 'profiles', 'web');

const scratch = await mkdtemp(path.join(tmpdir(), 'dsh-phase-a-overlay-'));
after(async () => { await rm(scratch, { recursive: true, force: true }); });

const missingRuntime = runtimeRoot
  ? undefined
  : 'required: --runtime-root <installed @deepseek-ai/dsh> or DSH_PHASE_A_RUNTIME_ROOT';

test('scanCatalog reads both artifact naming generations', async () => {
  const root = path.join(scratch, 'naming');
  const project = path.join(root, '--project--');
  await mkdir(path.join(project, 'legacy-id'), { recursive: true });
  await mkdir(path.join(project, 'current-id'), { recursive: true });
  await mkdir(path.join(project, 'no-artifact-id'), { recursive: true });
  await writeFile(path.join(project, 'legacy-id', 'session.jsonl.zstd'), 'x');
  await writeFile(path.join(project, 'current-id', 'session.v3.jsonl.zstd'), 'x');
  const ids = await scanCatalog(root);
  assert.deepEqual([...ids].sort(), ['current-id', 'legacy-id']);
});

test('home patch layer replaces the stock JSONL row with a same-package provider',
  { skip: missingRuntime }, async () => {
    const dataRoot = path.join(scratch, 'compose');
    const composition = await createProviderOverlayComposition({
      runtimeRoot, profileDir, dataRoot, historyRoot: path.join(scratch, 'compose-history'),
    });
    try {
      assert.equal(composition.overlay.rawBackendName, 'session-persistence-jsonl');
      assert.ok(composition.composed.some(row => row.id === STOCK_ROW),
        'the stock row still exists in the composition');
      assert.ok(!composition.enabled.includes(STOCK_ROW), 'the stock row must be disabled by the home layer');
      assert.ok(composition.enabled.includes(OVERLAY_ROW), 'the inserted provider row must be enabled');
      assert.equal(composition.ctx.get('sessionPersistence'), composition.overlay.facade);
      const empty = await composition.catalog();
      assert.deepEqual({ providerCount: empty.providerCount, onDisk: empty.onDiskCount },
        { providerCount: 0, onDisk: 0 });
    } finally {
      await composition.dispose();
    }
  });

test('the facade observes admitted traffic but an independent writer bypasses it',
  { skip: missingRuntime }, async () => {
    const dataRoot = path.join(scratch, 'admission');
    const historyRoot = path.join(scratch, 'admission-history');
    const composition = await createProviderOverlayComposition({ runtimeRoot, profileDir, dataRoot, historyRoot });
    try {
      // Admitted traffic: created through the facade the composition consumes.
      const admittedId = randomUUID();
      const handle = await composition.overlay.facade.create(
        { version: 4, id: admittedId, createdAt: Date.now(), isSeeded: false },
      );
      await handle.flush();
      await handle.close();
      assert.equal(composition.overlay.observed.creates, 1);

      // Unadmitted traffic: a second installed backend over the same root, which
      // never calls the facade. Its write must land on disk and stay unobserved.
      const unadmittedId = randomUUID();
      await writeUnadmittedSession({ runtimeRoot, root: historyRoot, id: unadmittedId });

      const catalog = await composition.catalog();
      assert.deepEqual(catalog.ids.sort(), [admittedId, unadmittedId].sort(),
        'the catalog covers both writes; content coverage is not the gap');
      assert.equal(composition.overlay.observed.creates, 1,
        'a normal independent writer is not observed by the inserted provider');
      assert.equal(composition.overlay.observed.writes, 0);
    } finally {
      await composition.dispose();
    }
  });
