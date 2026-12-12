// E01 drill on the installed DSH runtime, outside `pnpm verify`. Run only after the owner confirmed the directory:
//
//   DSH_SKILL_RUNTIME_ROOT=<DSH install dir> CETUS_E01_ROOT=<new empty dir> node --test tools/bridge-probe/e01-installed-drill.mjs
//
// Real: the installed DSH `SkillRegistry` (Cordis + dsh-skill, read-only, no profile and no filesystem provider),
// the repository Bridge `startHostSkills` with edit copies and the OS file watcher on CETUS_E01_ROOT, the shared
// consumer, and a v23 Gateway over temporary HTTPS. Simulated: the second host (Windows) uses the in-memory
// registry, local policy snapshots are injected, and skill contents are synthetic same-name copies. No profile,
// personal Skill root, service or credential is read or written. Evidence goes to CETUS_E01_ROOT/evidence/.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { fixture, operationId } from '../../packages/gateway/test/skill-https-fixture.mjs';
import { bridge, deliveryId, deliveryOf, publisher } from './skill-probe-fixture.mjs';

const runtime = process.env.DSH_SKILL_RUNTIME_ROOT, base = process.env.CETUS_E01_ROOT;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label, timeout = 10_000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) assert.fail(`timed out: ${label}`);
    await sleep(25);
  }
}

test('E01 on the installed DSH SkillRegistry and a controlled directory on the external volume', { skip: !runtime || !base }, async t => {
  assert.ok(existsSync(base) && readdirSync(base).length === 0, 'CETUS_E01_ROOT must be an existing empty directory');
  const evidence = { startedAt: new Date().toISOString(), runtime, steps: [] };
  const step = (name, facts) => { evidence.steps.push({ name, ...facts }); };
  t.after(() => {
    mkdirSync(join(base, 'evidence'), { recursive: true });
    writeFileSync(join(base, 'evidence', 'e01.json'), JSON.stringify({ ...evidence, finishedAt: new Date().toISOString() }, null, 2));
  });
  const load = name => import(pathToFileURL(join(runtime, 'node_modules', '@deepseek-ai', name, 'lib', 'index.js')).href);
  const { Context } = await load('cordis');
  const { SkillRegistry } = await load('dsh-skill');
  const version = path => JSON.parse(readFileSync(join(runtime, path, 'package.json'), 'utf8')).version;
  evidence.versions = { dsh: version('.'), cordis: version('node_modules/@deepseek-ai/cordis'), dshSkill: version('node_modules/@deepseek-ai/dsh-skill') };
  const registry = new SkillRegistry(new Context());
  const quiet = { quietMs: 60 };
  const rootA = join(base, 'host-mac'), rootB = join(base, 'host-win-sim');
  mkdirSync(rootA); mkdirSync(rootB);

  const f = await fixture(t);
  const p = publisher(f);
  const [mac, win] = f.targets;
  const managed = async name => {
    const item = await registry.get(name, {});
    return item?.provider === 'cetus-managed' ? item.content : undefined;
  };
  const host = (root, target, extra = {}) => bridge(t, f, target.targetId, root, { edit: true, sync: quiet, ...extra });
  const begins = h => { const calls = []; h.state.upload = (m, d, real) => { calls.push(m); return real(m, d); }; return () => calls.filter(m => m === 'begin').length; };
  const status = (h, slug) => (h.h.edits()?.workspaces ?? []).find(ws => ws.slug === slug);
  const save = (h, slug, file, text, version) => {
    writeFileSync(join(h.root, 'workspace', slug, file), text);
    const manifest = join(h.root, 'workspace', slug, 'manifest.yaml');
    writeFileSync(manifest, readFileSync(manifest, 'utf8').replace(/"version":"[^"]+"/, `"version":"${version}"`));
  };

  // 1. First import and publish of the two chosen skills; the Mac host installs them and DSH discovers them.
  const review = await p.release('review-commit', { targets: [mac, win] });
  const design = await p.release('cw-design', { targets: [mac, win], files: { 'templates/design.md': 'Synthetic design template v1\n' } });
  let a = host(rootA, mac, { registry });
  const b = host(rootB, win);
  await a.h.sync(); await b.h.sync();
  const snapshot = await registry.snapshot({});
  assert.ok(snapshot.complete);
  assert.deepEqual(snapshot.skills.filter(s => s.provider === 'cetus-managed').map(s => s.name).sort(), ['cw-design', 'review-commit']);
  assert.match(await managed('cw-design'), /Synthetic fixture instructions/);
  step('import-publish-discover', { discovered: snapshot.skills.map(s => `${s.provider}:${s.name}`), mac: (await deliveryOf(p, design.skillId, mac.targetId)).state });

  // 2. Edit the template locally: one candidate, approved, reinstalled, and no further upload.
  let countA = begins(a);
  save(a, 'cw-design', 'templates/design.md', 'Template edited on the Mac\n', '1.1.0');
  const candidate = await until(() => status(a, 'cw-design')?.status === 'pending' && status(a, 'cw-design'), 'watched upload');
  await p.approve(design.skillId, candidate.candidateId, (await p.item(design.skillId)).revision);
  await a.h.sync();
  assert.equal(status(a, 'cw-design').status, 'clean');
  assert.equal(readFileSync(join(rootA, 'workspace', 'cw-design', 'templates', 'design.md'), 'utf8'), 'Template edited on the Mac\n');
  await a.h.scan(); await sleep(200); await a.h.scan();
  assert.equal(countA(), 1);
  step('edit-upload-publish-reinstall', { uploads: countA(), state: (await deliveryOf(p, design.skillId, mac.targetId)).state, version: '1.1.0' });

  // 3. Offline: the Mac stops; the simulated Windows host publishes twice; the Mac applies only the last one once.
  await a.h();
  await b.h.sync();
  save(b, 'review-commit', 'SKILL.md', '# review-commit\n\nWindows edit 1.\n', '1.1.0');
  await b.h.scan(); await sleep(quiet.quietMs + 20); await b.h.scan();
  await p.approve(review.skillId, status(b, 'review-commit').candidateId, (await p.item(review.skillId)).revision);
  await b.h.sync();
  save(b, 'review-commit', 'SKILL.md', '# review-commit\n\nWindows edit 2.\n', '1.2.0');
  await b.h.scan(); await sleep(quiet.quietMs + 20); await b.h.scan();
  const last = await p.approve(review.skillId, status(b, 'review-commit').candidateId, (await p.item(review.skillId)).revision);
  a = host(rootA, mac, { registry });
  countA = begins(a);
  const calls = [];
  a.state.request = (m, d, real) => { calls.push({ m, d }); return real(m, d); };
  await a.h.sync();
  assert.equal(await managed('review-commit'), '# review-commit\n\nWindows edit 2.\n');
  const reports = calls.filter(c => c.m === 'report');
  assert.deepEqual(reports.map(c => [c.d.state, c.d.releaseId]), [['applied', last.releaseId]]);
  assert.deepEqual([...new Set(calls.filter(c => c.m === 'download').map(c => c.d.releaseId))], [last.releaseId]);
  await a.h.scan(); await sleep(200); await a.h.scan();
  assert.equal(countA(), 0, 'the reinstall never triggers an upload');
  a.state.request = undefined;
  step('offline-catch-up', { reports: reports.length, downloadedReleases: 1, uploadsAfter: countA() });

  // 4. Both edit the same base: two candidates are kept; the later one needs the three-way confirmation.
  await b.h.sync();
  save(a, 'cw-design', 'templates/design.md', 'Mac concurrent edit\n', '1.2.0');
  save(b, 'cw-design', 'templates/design.md', 'Windows concurrent edit\n', '1.3.0');
  await until(() => status(a, 'cw-design')?.status === 'pending', 'mac candidate');
  await b.h.scan(); await sleep(quiet.quietMs + 20); await b.h.scan();
  const [ca, cb] = [status(a, 'cw-design'), status(b, 'cw-design')];
  await p.approve(design.skillId, cb.candidateId, (await p.item(design.skillId)).revision);
  await a.h.sync();
  assert.deepEqual([status(a, 'cw-design').status, status(a, 'cw-design').reason], ['conflict', 'remote-changed']);
  assert.equal(readFileSync(join(rootA, 'workspace', 'cw-design', 'templates', 'design.md'), 'utf8'), 'Mac concurrent edit\n', 'local edit kept');
  const listed = await p.item(design.skillId);
  const preview = await p.call('preview', { operationId: operationId(), expectedRevision: listed.revision, action: 'publish', change: { candidateId: ca.candidateId } });
  assert.equal(preview.diff.threeWay.oursId, ca.candidateId);
  step('concurrent-edit', { macCandidate: 'conflict', threeWay: Object.keys(preview.diff.threeWay).sort(),
    kept: listed.candidates.map(c => c.state) });
  const merged = await p.call('review', { operationId: operationId(), expectedRevision: listed.revision, candidateId: ca.candidateId,
    action: 'publish', changeDigest: preview.changeDigest, confirmationId: preview.confirmationId });
  assert.equal(merged.state, 'published');
  await a.h.sync();
  assert.equal(status(a, 'cw-design').status, 'clean');

  // 5. Unplugged volume: the controlled root disappears. Nothing is recreated, removed or reported.
  await a.h();
  renameSync(rootA, `${rootA}.unplugged`);
  a = host(rootA, mac, { registry });
  countA = begins(a);
  await a.h.sync(); await a.h.scan();
  assert.equal(existsSync(rootA), false);
  assert.equal(a.h.edits().paused, 'root-unavailable');
  assert.equal(await managed('cw-design'), undefined);
  assert.equal((await deliveryOf(p, design.skillId, mac.targetId)).state, 'applied');
  assert.deepEqual((await p.item(design.skillId)).removals, []);
  await a.h();
  renameSync(`${rootA}.unplugged`, rootA);
  a = host(rootA, mac, { registry });
  await a.h.sync();
  assert.ok(await managed('cw-design'));
  step('root-missing', { recreated: false, removals: 0, gateway: 'applied', servedAfterReturn: true });

  // 6. Local uninstall does not reinstall on new releases; the owner's restore reinstalls.
  await p.lifecycle('remove', { skillId: review.skillId, mode: 'local', targetId: mac.targetId });
  await a.h.sync();
  assert.equal(await managed('review-commit'), undefined);
  await b.h.sync();
  save(b, 'review-commit', 'SKILL.md', '# review-commit\n\nWindows edit 3.\n', '1.3.0');
  await b.h.scan(); await sleep(quiet.quietMs + 20); await b.h.scan();
  await p.approve(review.skillId, status(b, 'review-commit').candidateId, (await p.item(review.skillId)).revision);
  await a.h.sync();
  assert.equal(await managed('review-commit'), undefined, 'a new release does not reinstall after a local uninstall');
  await p.lifecycle('restore', { skillId: review.skillId, mode: 'local', targetId: mac.targetId });
  await a.h.sync();
  assert.equal(await managed('review-commit'), '# review-commit\n\nWindows edit 3.\n');
  step('local-uninstall-restore', { reinstalledAfterNewRelease: false, reinstalledAfterRestore: true });

  // 7. Rollback is a higher delivery revision with its own action.
  const before = await deliveryOf(p, review.skillId, mac.targetId);
  await p.lifecycle('rollback', { skillId: review.skillId, releaseId: review.releaseId });
  await a.h.sync();
  const rolled = await deliveryOf(p, review.skillId, mac.targetId);
  assert.deepEqual([rolled.action, rolled.state, rolled.appliedReleaseId], ['rollback', 'applied', review.releaseId]);
  assert.ok(rolled.desiredRevision > before.desiredRevision);
  assert.match(await managed('review-commit'), /Synthetic fixture instructions/);
  step('rollback', { action: rolled.action, revisionBefore: before.desiredRevision, revisionAfter: rolled.desiredRevision });

  // 8. Original entries: a same-name entry with a DSH user-root rank shadows the managed one in the real registry,
  // and stopping managed sync leaves the original in place.
  const dispose = registry.registerProvider(() => ({ name: 'e01-user-root',
    list: async () => [{ name: 'cw-design', description: 'Synthetic original entry', source: 'e01-user-root', provider: 'e01-user-root',
      invocation: { userInvocable: true, modelInvocable: true }, rank: 400, locator: 'original' }],
    get: async item => ({ ...item, content: 'ORIGINAL ENTRY' }) }));
  const winner = await registry.get('cw-design', {});
  await a.h();
  const after = await registry.get('cw-design', {});
  const remaining = (await registry.snapshot({})).skills.map(s => `${s.provider}:${s.name}`);
  dispose();
  assert.equal(after?.content, 'ORIGINAL ENTRY');
  assert.deepEqual(remaining, ['e01-user-root:cw-design']);
  step('original-entry', { sameNameWinner: winner?.provider, afterStop: after?.provider, remaining });
  evidence.controlledRoot = readdirSync(rootA).sort();
  evidence.finalDeliveryIds = { review: await deliveryId(f, review.skillId, mac.targetId) !== undefined };
  evidence.rootMtime = statSync(rootA).mtimeMs;
});
