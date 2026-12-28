// P1-F cross-product acceptance, ISOLATED: no DSH profile, real skill root, service or credential is touched.
//
// Real: Gateway PlatformApi over HTTPS (temporary certificate, SQLite, keys, random port), App-channel lifecycle
// operations with phone proofs, the Bridge resource channel with host proofs, `startHostSkills` with the edit copy,
// the file watcher on the temporary root, the shared SkillConsumer, and Bot Runtime projection. A P1-E consumer is
// loaded from the P1-E commit's tracked build. Simulated: the DSH SkillRegistry and agent list, and local policy
// snapshots. Skill names are synthetic fixture data; no same-name local skill is read.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { CAP_RESOURCES_V1 } from '../../packages/mobile-protocol/src/index.ts';
import { verifyEd25519 } from '../../packages/gateway/src/platform-signing.ts';
import { fixture, ok, operationId, path } from '../../packages/gateway/test/skill-https-fixture.mjs';
import { botNode, bridge, deliveryId, deliveryOf, publisher } from './skill-probe-fixture.mjs';

const quiet = { quietMs: 40, now: () => Math.floor(performance.timeOrigin + performance.now()) };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label, timeout = 8000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) assert.fail(`timed out: ${label}`);
    await sleep(25);
  }
}
const edits = host => host.h.edits()?.workspaces ?? [];
const edit = (host, slug) => edits(host).find(ws => ws.slug === slug);
const copy = (host, slug, ...parts) => join(host.root, 'workspace', slug, ...parts);
/** An editor-style save: temp file then rename, preceded by a partial write of the real file. */
function save(host, slug, body, version) {
  writeFileSync(copy(host, slug, 'SKILL.md'), body.slice(0, 3));
  const temp = copy(host, slug, '.SKILL.md.swp');
  writeFileSync(temp, body);
  renameSync(temp, copy(host, slug, 'SKILL.md'));
  if (version) {
    const manifest = readFileSync(copy(host, slug, 'manifest.yaml'), 'utf8');
    writeFileSync(copy(host, slug, 'manifest.yaml'), manifest.replace(/"version":"[^"]+"/, `"version":"${version}"`));
  }
  writeFileSync(copy(host, slug, '.DS_Store'), 'finder metadata');
}
/** Upload calls of one Bridge, counted by method. */
function count(host) {
  const calls = [];
  host.state.upload = (method, data, real) => { calls.push(method); return real(method, data); };
  return { calls, begins: () => calls.filter(m => m === 'begin').length };
}
/** Scan twice a quiet period apart, as a periodic pass would, without relying on watch events. */
async function scan(host) {
  await host.h.scan();
  await sleep(quiet.quietMs + 10);
  await host.h.scan();
}
const host = (t, f, index, root, extra = {}) => bridge(t, f, f.targets[index].targetId, root, { edit: true, sync: { ...quiet, ...extra } });
const noWatch = () => ({ on() { return this; }, close() {} });
const body = async (host, slug) => (await host.skills.get(slug))?.content;
const releases = host => existsSync(join(host.root, 'releases')) ? readdirSync(join(host.root, 'releases')) : [];

test('watched local edits upload once, return as the installed version and never upload again', async t => {
  const f = await fixture(t);
  const p = publisher(f);
  const [first] = f.targets;
  const one = await p.release('review-commit', { targets: [first] });
  const a = host(t, f, 0);
  const uploads = count(a);
  await a.h.sync();
  assert.equal(edit(a, 'review-commit').status, 'clean');
  assert.equal(readFileSync(copy(a, 'review-commit', 'SKILL.md'), 'utf8'), '# review-commit\n\nSynthetic fixture instructions.\n');
  // Install writes and repeated scans never upload a clean copy.
  await scan(a);
  assert.equal(uploads.begins(), 0);

  save(a, 'review-commit', '# review-commit\n\nEdited on this host.\n', '1.1.0');
  const uploaded = await until(() => edit(a, 'review-commit')?.status === 'pending' && edit(a, 'review-commit'), 'watch upload');
  assert.equal(uploads.begins(), 1, 'a burst of saves becomes one candidate');
  const listed = await p.item(one.skillId);
  assert.deepEqual(listed.candidates.map(c => [c.candidateId, c.state, c.baseReleaseId]), [[uploaded.candidateId, 'pending', one.releaseId]]);
  const diff = await p.call('diff', { skillId: one.skillId, fromId: one.releaseId, toId: uploaded.candidateId });
  assert.deepEqual(diff.files.map(x => x.path), ['SKILL.md', 'manifest.yaml'], 'editor metadata is not part of the candidate');

  await p.approve(one.skillId, uploaded.candidateId, listed.revision);
  await a.h.sync();
  assert.equal(await body(a, 'review-commit'), '# review-commit\n\nEdited on this host.\n');
  assert.equal(edit(a, 'review-commit').status, 'clean');
  await scan(a);
  await sleep(150);
  assert.equal(uploads.begins(), 1, 'the applied report and the install never trigger another upload');
  const install = await deliveryOf(p, one.skillId, first.targetId);
  assert.deepEqual([install.state, install.appliedVersion], ['applied', '1.1.0']);
  assert.deepEqual(a.warnings, []);
});

test('missed watch events and restarts are caught by scans; an unavailable root pauses and never removes anything', async t => {
  const f = await fixture(t);
  const p = publisher(f);
  const [first] = f.targets;
  const one = await p.release('cw-design', { targets: [first], files: { 'templates/design.md': 'Synthetic template\n' } });
  const root = mkdtempSync(join(f.root, 'edit-root-'));
  let a = host(t, f, 0, root, { watch: noWatch });
  let uploads = count(a);
  await a.h.sync();
  writeFileSync(copy(a, 'cw-design', 'templates', 'design.md'), 'Template edited while events were lost\n');
  save(a, 'cw-design', '# cw-design\n\nSynthetic fixture instructions.\n', '1.1.0');
  await sleep(100);
  assert.equal(uploads.begins(), 0, 'no watch event arrived');
  await scan(a);
  assert.equal(edit(a, 'cw-design').status, 'pending');
  assert.equal(uploads.begins(), 1);

  // Edited while the Bridge was stopped: the startup scan sees it.
  await a.h();
  save(a, 'cw-design', '# cw-design\n\nEdited while stopped.\n', '1.2.0');
  a = host(t, f, 0, root, { watch: noWatch });
  uploads = count(a);
  await a.h.sync();
  await sleep(quiet.quietMs + 10);
  await a.h.scan();
  assert.equal(edit(a, 'cw-design').status, 'pending');
  assert.equal(uploads.begins(), 1);

  // Unplugged volume: no substitute directory, no scan result, no request, and the install stays applied at Gateway.
  await a.h();
  const away = `${root}-unmounted`;
  renameSync(root, away);
  a = host(t, f, 0, root, { watch: noWatch });
  uploads = count(a);
  await a.h.sync();
  await a.h.scan();
  assert.equal(existsSync(root), false, 'the root is never recreated');
  assert.equal(a.h.edits().paused, 'root-unavailable');
  assert.equal(uploads.calls.length, 0);
  assert.equal((await deliveryOf(p, one.skillId, first.targetId)).state, 'applied');
  renameSync(away, root);
  await a.h.sync();
  assert.equal(a.h.edits().paused, undefined);
  assert.ok(await body(a, 'cw-design'));

  // A different directory mounted at the same path is not trusted as the same root.
  await a.h();
  renameSync(root, away);
  mkdirSync(root);
  const swapped = host(t, f, 0, root, { watch: noWatch });
  const swappedUploads = count(swapped);
  const applied = await deliveryOf(p, one.skillId, first.targetId);
  await swapped.h.sync();
  await scan(swapped);
  // P1-G: without local evidence the consumer starts from cursor 0 and Gateway re-offers the applied delivery.
  // It is installed once into the new root and seeded as a clean copy. Nothing is uploaded, deleted or removed.
  assert.equal(swapped.h.phase(await deliveryId(f, one.skillId, first.targetId)), 'done');
  assert.ok(await body(swapped, 'cw-design'));
  assert.deepEqual(readdirSync(join(root, 'workspace')).filter(name => !name.startsWith('.')), ['cw-design']);
  assert.equal(edit(swapped, 'cw-design').status, 'clean');
  assert.equal(swappedUploads.calls.length, 0);
  const reacquired = await deliveryOf(p, one.skillId, first.targetId);
  assert.deepEqual([reacquired.state, reacquired.desiredRevision, reacquired.observedDigest], ['applied', applied.desiredRevision, applied.observedDigest]);
  assert.deepEqual((await p.item(one.skillId)).removals, []);
  const downloadsOnce = swapped.downloads();
  await swapped.h.sync();
  assert.equal(swapped.downloads(), downloadsOnce, 'a later pass does not fetch it again');
  await swapped.h();
  rmSync(root, { recursive: true });
  renameSync(away, root);

  // Unreadable copy: a redacted reason, no upload, the installed version is untouched.
  a = host(t, f, 0, root, { watch: noWatch });
  uploads = count(a);
  await a.h.sync();
  const templates = await fs.realpath(copy(a, 'cw-design', 'templates'));
  async function checkUnreadableCopy() {
    await scan(a);
    assert.deepEqual([edit(a, 'cw-design').status, edit(a, 'cw-design').reason], ['invalid', 'unreadable']);
    assert.equal(uploads.calls.length, 0);
    assert.ok(await body(a, 'cw-design'));
  }
  if (process.platform === 'win32') {
    // Windows chmod cannot deny directory reads. Inject EACCES only on the edit copy.
    const opendir = fs.opendir;
    let denied = 0;
    const fault = t.mock.method(fs, 'opendir', async (dir, ...args) => {
      if (dir !== templates) return opendir(dir, ...args);
      denied++;
      throw Object.assign(new Error('unreadable test directory'), { code: 'EACCES' });
    });
    syncBuiltinESMExports();
    try { await checkUnreadableCopy(); } finally { fault.mock.restore(); syncBuiltinESMExports(); }
    assert.ok(denied > 0);
  } else {
    chmodSync(templates, 0);
    try { await checkUnreadableCopy(); } finally { chmodSync(templates, 0o755); }
  }
  // Deleting the copy while the root is intact restores it from the installed version, without telling Gateway.
  rmSync(copy(a, 'cw-design'), { recursive: true });
  await a.h.scan();
  assert.equal(edit(a, 'cw-design').status, 'clean');
  assert.equal(uploads.calls.length, 0);
  assert.equal((await p.item(one.skillId)).removals.length, 0);
});

test('sensitive files, links and oversized content are refused locally with redacted reasons', async t => {
  const f = await fixture(t);
  const p = publisher(f);
  const one = await p.release('grilling', { targets: [f.targets[0]] });
  const a = host(t, f, 0, undefined, { watch: noWatch });
  const uploads = count(a);
  await a.h.sync();
  const cases = [
    ['sensitive', () => { mkdirSync(copy(a, 'grilling', 'references'), { recursive: true }); writeFileSync(copy(a, 'grilling', 'references', 'token.txt'), 'x'); }],
    ['sensitive', () => writeFileSync(copy(a, 'grilling', 'SKILL.md'), '# grilling\n\npassword: hunter2\n')],
    ['link', () => { mkdirSync(join(f.root, 'outside-target'), { recursive: true }); symlinkSync(join(f.root, 'outside-target'), copy(a, 'grilling', 'templates')); }],
    ['too-large', () => writeFileSync(copy(a, 'grilling', 'SKILL.md'), `# grilling\n${'x'.repeat(2 * 1024 * 1024)}`)],
    ['path', () => writeFileSync(copy(a, 'grilling', 'notes.txt'), 'outside the allowed folders')],
    ['version-unchanged', () => writeFileSync(copy(a, 'grilling', 'SKILL.md'), '# grilling\n\nEdited without a version bump.\n')],
  ];
  for (const [reason, mutate] of cases) {
    rmSync(copy(a, 'grilling'), { recursive: true });
    await a.h.scan();
    assert.equal(edit(a, 'grilling').status, 'clean');
    mutate();
    await scan(a);
    assert.deepEqual([edit(a, 'grilling').status, edit(a, 'grilling').reason], ['invalid', reason], reason);
    assert.ok(!JSON.stringify(a.h.edits()).includes(f.root), 'no local path in the status');
  }
  assert.equal(uploads.calls.length, 0);
  assert.equal(await body(a, 'grilling'), '# grilling\n\nSynthetic fixture instructions.\n');
  assert.equal((await deliveryOf(p, one.skillId, f.targets[0].targetId)).state, 'applied');
});

test('two hosts edit the same base: both candidates are kept and the later one needs a three-way confirmation', async t => {
  const f = await fixture(t);
  const p = publisher(f);
  const [first, second] = f.targets;
  const one = await p.release('cw-design', { targets: [first, second] });
  const a = host(t, f, 0, undefined, { watch: noWatch }), b = host(t, f, 1, undefined, { watch: noWatch });
  const ua = count(a), ub = count(b);
  await a.h.sync(); await b.h.sync();
  save(a, 'cw-design', '# cw-design\n\nWindows edit.\n', '1.1.0');
  save(b, 'cw-design', '# cw-design\n\nMac edit.\n', '1.2.0');
  await scan(a); await scan(b);
  const [ca, cb] = [edit(a, 'cw-design'), edit(b, 'cw-design')];
  assert.deepEqual([ca.status, cb.status], ['pending', 'pending']);
  await p.approve(one.skillId, ca.candidateId, (await p.item(one.skillId)).revision);
  await a.h.sync(); await b.h.sync();
  assert.equal(edit(a, 'cw-design').status, 'clean');
  assert.deepEqual([edit(b, 'cw-design').status, edit(b, 'cw-design').reason], ['conflict', 'remote-changed']);
  assert.equal(readFileSync(copy(b, 'cw-design', 'SKILL.md'), 'utf8'), '# cw-design\n\nMac edit.\n', 'the local version is never overwritten');
  assert.equal(await body(b, 'cw-design'), '# cw-design\n\nWindows edit.\n', 'the host runs the published version meanwhile');
  const listed = await p.item(one.skillId);
  assert.deepEqual(listed.candidates.map(c => [c.candidateId, c.state]), [[cb.candidateId, 'conflict']]);
  // The later submitter sees base, current and local changes and confirms explicitly.
  const preview = await p.call('preview', { operationId: operationId(), expectedRevision: listed.revision, action: 'publish', change: { candidateId: cb.candidateId } });
  assert.deepEqual([preview.diff.threeWay.baseId, preview.diff.threeWay.theirsId, preview.diff.threeWay.oursId],
    [one.releaseId, listed.currentReleaseId, cb.candidateId]);
  const review = await p.call('review', { operationId: operationId(), expectedRevision: listed.revision, candidateId: cb.candidateId,
    action: 'publish', changeDigest: preview.changeDigest, confirmationId: preview.confirmationId });
  assert.equal(review.state, 'published');
  await a.h.sync(); await b.h.sync();
  assert.deepEqual([edit(a, 'cw-design').status, edit(b, 'cw-design').status], ['clean', 'clean']);
  assert.equal(readFileSync(copy(a, 'cw-design', 'SKILL.md'), 'utf8'), '# cw-design\n\nMac edit.\n', 'an unedited copy follows the new version');
  await scan(a); await scan(b);
  assert.deepEqual([ua.begins(), ub.begins()], [1, 1]);
});

test('a fork tracks its upstream, takes local edits, ignores one update and stops comparing after revocation', async t => {
  const f = await fixture(t);
  const p = publisher(f);
  const [first] = f.targets;
  const admin = async (method, body) => ok(await f.post(path('admin', method), body, f.admin));
  const managerId = f.store.db.prepare("SELECT account_id FROM platform_users WHERE account_id<>?").get(f.accountId).account_id;
  // The upstream is a shared skill of another (synthetic) account, published from the console channel.
  const upstream = publisher({ ...f, accountId: managerId, app: (method, body) => f.post(path('admin', method), body, f.admin) });
  const shared = await upstream.release('cw-bugfix', { targets: [] });
  const grant = { subjectId: f.accountId, role: 'use', allowFork: true };
  await upstream.retarget(shared.skillId, [], [grant]);
  const visible = await p.item(shared.skillId);
  assert.equal(visible.canFork, true);
  const fork = await p.call('fork', { operationId: operationId(), expectedRevision: visible.revision, skillId: shared.skillId, releaseId: shared.releaseId });
  await p.retarget(fork.skillId, [first]);
  const a = host(t, f, 0, undefined, { watch: noWatch });
  const uploads = count(a);
  await a.h.sync();
  assert.equal(edit(a, 'cw-bugfix').skillId, fork.skillId);
  save(a, 'cw-bugfix', '# cw-bugfix\n\nPersonal edit.\n', '1.0.1');
  await scan(a);
  const mine = edit(a, 'cw-bugfix');
  assert.equal(mine.status, 'pending');
  await p.approve(fork.skillId, mine.candidateId, (await p.item(fork.skillId)).revision);
  await a.h.sync();
  assert.equal(await body(a, 'cw-bugfix'), '# cw-bugfix\n\nPersonal edit.\n');

  const next = await upstream.release('cw-bugfix', { skillId: shared.skillId, version: '1.1.0', body: '# cw-bugfix\n\nUpstream change.\n' });
  let copyItem = await p.item(fork.skillId);
  assert.deepEqual(copyItem.upstream, { state: 'available', releaseId: next.releaseId, version: '1.1.0', modified: true });
  const changes = await p.call('diff', { skillId: fork.skillId, fromId: copyItem.baseReleaseId, toId: next.releaseId });
  assert.ok(changes.files.some(x => x.path === 'SKILL.md'));
  const ignored = await p.lifecycle('track', { skillId: fork.skillId, upstreamReleaseId: next.releaseId, decision: 'ignore' });
  assert.equal(ignored.result.state, 'ignored');
  assert.deepEqual(ignored.preview.diff.threeWay.ours.map(x => x.path), ['SKILL.md', 'manifest.yaml']);
  await a.h.sync();
  assert.equal(await body(a, 'cw-bugfix'), '# cw-bugfix\n\nPersonal edit.\n', 'ignoring keeps the personal version');
  copyItem = await p.item(fork.skillId);
  assert.equal(copyItem.upstream.state, 'ignored');

  await upstream.retarget(shared.skillId, [], []);
  copyItem = await p.item(fork.skillId);
  assert.deepEqual(copyItem.upstream, { state: 'unavailable', modified: true });
  const denied = await f.app('diff', { skillId: fork.skillId, fromId: copyItem.baseReleaseId, toId: next.releaseId });
  assert.equal(denied.status, 403);
  assert.equal(await body(a, 'cw-bugfix'), '# cw-bugfix\n\nPersonal edit.\n', 'the personal copy stays usable');
  assert.equal(uploads.begins(), 1);
  assert.ok(admin);
});

test('rollback, local uninstall, restore and retirement survive interruptions, stale evidence and restarts', async t => {
  const f = await fixture(t);
  const p = publisher(f);
  const [first, second] = f.targets;
  const one = await p.release('review-commit', { targets: [first, second], body: '# v1\n' });
  const root = mkdtempSync(join(f.root, 'lifecycle-root-'));
  let a = bridge(t, f, first.targetId, root);
  const b = bridge(t, f, second.targetId);
  await a.h.sync(); await b.h.sync();
  const two = await p.release('review-commit', { skillId: one.skillId, version: '2.0.0', body: '# v2\n' });
  await a.h.sync(); await b.h.sync();
  assert.equal(await body(a, 'review-commit'), '# v2\n');
  const before = (await deliveryOf(p, one.skillId, first.targetId)).desiredRevision;

  // Rollback: a higher revision, verified and installed like an install. The download is interrupted and resumed.
  const rollback = await p.lifecycle('rollback', { skillId: one.skillId, releaseId: one.releaseId });
  assert.deepEqual([rollback.preview.diff.before.version, rollback.preview.diff.after.version], ['2.0.0', '1.0.0']);
  a.state.request = (method, data, real) => method === 'download' ? Promise.reject(new Error('network')) : real(method, data);
  await a.h.sync();
  const back = await deliveryId(f, one.skillId, first.targetId);
  assert.equal(a.h.phase(back), 'downloading');
  assert.equal(await body(a, 'review-commit'), '# v2\n', 'v2 is served until the rollback is verified');
  await a.h();
  a = bridge(t, f, first.targetId, root);
  await a.h.sync(); await b.h.sync();
  assert.equal(await body(a, 'review-commit'), '# v1\n');
  const rolled = await deliveryOf(p, one.skillId, first.targetId);
  assert.deepEqual([rolled.action, rolled.state, rolled.appliedReleaseId], ['rollback', 'applied', one.releaseId]);
  assert.ok(rolled.desiredRevision > before);
  assert.ok(two.releaseId);

  // Keep evidence that must never revive the skill later.
  let staleReport, stalePlan;
  a.state.request = async (method, data, real) => {
    const result = await real(method, data);
    if (method === 'plan' && !data.inspectDeliveryId && result.signedChanges.length) stalePlan = result;
    return result;
  };
  const three = await p.release('review-commit', { skillId: one.skillId, version: '3.0.0', body: '# v3\n' });
  await a.h.sync();
  const v3 = await deliveryId(f, one.skillId, first.targetId);
  staleReport = { operationId: operationId(), deliveryId: v3, desiredRevision: stalePlan.signedChanges[0].payload.desiredRevision,
    releaseId: three.releaseId, state: 'applied', observedDigest: three.treeDigest };

  // Local uninstall: the provider stops at once; the report response is lost; a restart only re-sends it.
  const removal = await p.lifecycle('remove', { skillId: one.skillId, mode: 'local', targetId: first.targetId });
  assert.equal(removal.result.state, 'uninstalled');
  const reports = [];
  a.state.request = async (method, data, real) => {
    if (method === 'report') { reports.push(data); await real(method, data); throw new Error('response lost'); }
    if (method === 'status') throw new Error('offline');
    return real(method, data);
  };
  await a.h.sync();
  const removalId = await deliveryId(f, one.skillId, first.targetId);
  assert.equal(a.h.phase(removalId), 'removed');
  assert.equal(await body(a, 'review-commit'), undefined, 'removal blocks reads before any cleanup or confirmation');
  await a.h();
  a = bridge(t, f, first.targetId, root);
  a.state.request = (method, data, real) => { if (method === 'report') reports.push(data); return real(method, data); };
  await a.h.sync();
  assert.equal(new Set(reports.map(r => JSON.stringify(r))).size, 1, 'the same removal report each time');
  assert.equal((await deliveryOf(p, one.skillId, first.targetId)).state, 'removed');
  assert.deepEqual(releases(a), [], 'every consumer-created release tree of the removed skill is deleted');
  assert.deepEqual(readdirSync(join(root, 'staging')), []);
  const tombstoned = JSON.parse(readFileSync(join(root, 'state.json'), 'utf8')).removed;
  assert.equal(Object.values(tombstoned)[0].slug, 'review-commit');

  // Later versions and stale evidence never reinstall it on this host.
  const four = await p.release('review-commit', { skillId: one.skillId, version: '4.0.0', body: '# v4\n' });
  await a.h.sync(); await b.h.sync();
  assert.equal(await body(a, 'review-commit'), undefined);
  assert.equal(await body(b, 'review-commit'), '# v4\n');
  assert.equal((await f.endpoint(first, 'report', staleReport)).status, 403);
  a.state.request = (method, data, real) => method === 'plan' && !data.inspectDeliveryId ? Promise.resolve(stalePlan) : real(method, data);
  await a.h.sync();
  assert.equal(await body(a, 'review-commit'), undefined, 'a cached old permit cannot revive a removed skill');
  a.state.request = undefined;

  // Restore by the owner reinstalls the current version.
  const restored = await p.lifecycle('restore', { skillId: one.skillId, mode: 'local', targetId: first.targetId });
  assert.equal(restored.result.state, 'restored');
  await a.h.sync();
  assert.equal(await body(a, 'review-commit'), '# v4\n');

  // Retirement: every target removes it. A busy host stops serving at once and deletes trees once idle.
  b.agents.push({ status: 'running' });
  const retired = await p.lifecycle('remove', { skillId: one.skillId, mode: 'retire' });
  assert.equal(retired.result.state, 'retired');
  await a.h.sync(); await b.h.sync();
  assert.equal(await body(a, 'review-commit'), undefined);
  assert.equal(await body(b, 'review-commit'), undefined);
  assert.ok(releases(b).length > 0, 'busy: trees are kept until idle');
  b.agents.pop();
  await b.h.sync();
  assert.deepEqual(releases(b), []);
  const item = await p.item(one.skillId);
  assert.deepEqual(item.installs.map(i => [i.action, i.state]), [['remove', 'removed'], ['remove', 'removed']]);
  assert.equal(item.retiredRevision, retired.result.revision);
  assert.equal((await f.endpoint(first, 'report', staleReport)).status, 403);
  await a.h();
  a = bridge(t, f, first.targetId, root);
  await a.h.sync();
  assert.equal(await body(a, 'review-commit'), undefined, 'a restart does not revive a retired skill');

  // Restoring the retirement redistributes the current version with a higher revision.
  await p.lifecycle('restore', { skillId: one.skillId, mode: 'retire' });
  await a.h.sync(); await b.h.sync();
  assert.equal(await body(a, 'review-commit'), '# v4\n');
  assert.equal(await body(b, 'review-commit'), '# v4\n');
  assert.ok(four.releaseId);
});

test('Bot projections follow rollback and removal without falling back to a same-name public skill', async t => {
  const f = await fixture(t, true);
  const p = publisher(f);
  const publicDir = mkdtempSync(join(f.root, 'public-'));
  writeFileSync(join(publicDir, 'grilling.md'), '---\nname: grilling\ndescription: Public fallback\n---\nPUBLIC BODY');
  const one = await p.release('grilling', { targets: [f.nodeTarget], body: '# grilling\n\nManaged v1.\n' });
  const bot = botNode(t, f, { publicDir });
  await bot.consumer.sync();
  const managed = () => bot.skills.readForTool(bot.ctx, [], 'grilling').content;
  assert.match(managed(), /Managed v1/);
  await p.release('grilling', { skillId: one.skillId, version: '2.0.0', body: '# grilling\n\nManaged v2.\n' });
  await bot.consumer.sync();
  assert.match(managed(), /Managed v2/);
  await p.lifecycle('rollback', { skillId: one.skillId, releaseId: one.releaseId });
  await bot.consumer.sync();
  assert.match(managed(), /Managed v1/);
  assert.equal((await deliveryOf(p, one.skillId, f.nodeTarget.targetId)).action, 'rollback');

  await p.lifecycle('remove', { skillId: one.skillId, mode: 'local', targetId: f.nodeTarget.targetId });
  await bot.consumer.sync();
  assert.deepEqual(bot.managed.list(bot.ctx), []);
  assert.throws(() => bot.skills.readForTool(bot.ctx, [], 'grilling'), { code: 'skill/not-found' });
  assert.ok(!bot.skills.getPromptCatalog(bot.ctx, []).some(entry => entry.slug === 'grilling'), 'no public fallback after removal');
  assert.equal((await deliveryOf(p, one.skillId, f.nodeTarget.targetId)).state, 'removed');
  // After a restart the tombstone still reserves the name.
  const again = botNode(t, f, { publicDir, root: bot.root });
  await again.consumer.sync();
  assert.throws(() => again.skills.readForTool(again.ctx, [], 'grilling'), { code: 'skill/not-found' });
  await p.lifecycle('restore', { skillId: one.skillId, mode: 'local', targetId: f.nodeTarget.targetId });
  await again.consumer.sync();
  assert.match(again.skills.readForTool(again.ctx, [], 'grilling').content, /Managed v1/);
  await p.lifecycle('remove', { skillId: one.skillId, mode: 'retire' });
  await again.consumer.sync();
  assert.throws(() => again.skills.readForTool(again.ctx, [], 'grilling'), { code: 'skill/not-found' });
});

test('a P1-E consumer ignores removals without serving the removed skill and still applies rollbacks', async t => {
  const f = await fixture(t, true);
  const p = publisher(f);
  // The exact consumer shipped in the P1-E commit, from the tracked build.
  const old = mkdtempSync(join(tmpdir(), 'p1e-consumer-'));
  t.after(() => rmSync(old, { recursive: true, force: true }));
  execFileSync('tar', ['-x', '-C', old], { input: execFileSync('git', ['archive', '14b9a6d', '--', 'packages/mobile-protocol/lib'],
    { cwd: join(import.meta.dirname, '../..'), maxBuffer: 64 << 20 }) });
  const { SkillConsumer } = await import(pathToFileURL(join(old, 'packages/mobile-protocol/lib/skill-consumer.js')).href);
  const one = await p.release('cw-dev-env', { targets: [f.nodeTarget], body: '# cw-dev-env\n\nv1\n' });
  const bot = botNode(t, f);
  const legacy = new SkillConsumer({ kind: 'node', targetId: f.nodeTarget.targetId, root: mkdtempSync(join(f.root, 'legacy-')),
    capabilities: () => [CAP_RESOURCES_V1],
    trust: () => ({ issuer: f.store.issuer, keyset: f.signing.trust.currentKeyset(), time: { trusted: true, now: Date.now(), lastTrustedNow: 0 }, verify: verifyEd25519 }),
    request: async (method, data) => {
      const res = await f.endpoint(f.nodeTarget, method, data);
      const parsed = JSON.parse(res.text);
      if (res.status !== 200) throw Object.assign(new Error(parsed.error), { code: parsed.error });
      return parsed;
    },
    authority: () => ({ grantEpoch: 1, policyRevision: 1 }), available: () => true });
  await legacy.sync();
  assert.equal(legacy.active().length, 1);
  await p.release('cw-dev-env', { skillId: one.skillId, version: '2.0.0', body: '# cw-dev-env\n\nv2\n' });
  await legacy.sync();
  await p.lifecycle('rollback', { skillId: one.skillId, releaseId: one.releaseId });
  await legacy.sync();
  assert.equal(legacy.active()[0].body, '# cw-dev-env\n\nv1\n', 'P1-E applies a rollback like an install');
  assert.equal((await deliveryOf(p, one.skillId, f.nodeTarget.targetId)).state, 'applied');
  await p.lifecycle('remove', { skillId: one.skillId, mode: 'local', targetId: f.nodeTarget.targetId });
  await legacy.sync();
  assert.deepEqual(legacy.active(), [], 'its lease is no longer renewed, so it fails closed');
  assert.equal((await deliveryOf(p, one.skillId, f.nodeTarget.targetId)).state, 'pending', 'Gateway keeps waiting for a removal report');
  // A current consumer on the same target completes the removal.
  await bot.consumer.sync();
  assert.equal((await deliveryOf(p, one.skillId, f.nodeTarget.targetId)).state, 'removed');
});

test('lost upload responses are reconciled through status with the original operation, and refusals are not retried', async t => {
  const f = await fixture(t);
  const p = publisher(f);
  const one = await p.release('cw-bugfix', { targets: [f.targets[0]] });
  const a = host(t, f, 0, undefined, { watch: noWatch });
  await a.h.sync();
  const sent = [];
  // 1. The begin request never reaches Gateway and status is unreachable: the result stays unknown.
  a.state.upload = async (method, data, real) => {
    sent.push([method, data.operationId]);
    if (method === 'begin' || method === 'status') throw new Error('offline');
    return real(method, data);
  };
  save(a, 'cw-bugfix', '# cw-bugfix\n\nEdit A.\n', '1.1.0');
  await scan(a);
  assert.deepEqual([edit(a, 'cw-bugfix').status, edit(a, 'cw-bugfix').reason], ['unknown', 'pending-confirmation']);
  // 2. The next pass re-sends only the same operation. The candidate response is lost after Gateway committed it.
  a.state.upload = async (method, data, real) => {
    sent.push([method, data.operationId]);
    const result = await real(method, data);
    if (method === 'candidate') throw new Error('response lost');
    return result;
  };
  await a.h.scan();
  const status = edit(a, 'cw-bugfix');
  assert.equal(status.status, 'pending', 'the status query recovered the committed candidate');
  const begins = sent.filter(([m]) => m === 'begin').map(([, id]) => id);
  assert.equal(new Set(begins).size, 1, 'no new operation for the same snapshot');
  assert.ok(sent.some(([m]) => m === 'status'));
  assert.deepEqual((await p.item(one.skillId)).candidates.map(c => c.candidateId), [status.candidateId]);
  // 3. A definitive refusal keeps the edit and is not retried for the same content.
  sent.length = 0;
  a.state.upload = async (method, data) => {
    sent.push([method, data.operationId]);
    throw Object.assign(new Error('denied'), { code: 'permission/denied' });
  };
  save(a, 'cw-bugfix', '# cw-bugfix\n\nEdit B.\n', '1.2.0');
  await scan(a);
  assert.deepEqual([edit(a, 'cw-bugfix').status, edit(a, 'cw-bugfix').reason], ['denied', 'permission']);
  await scan(a);
  assert.equal(sent.length, 1);
  assert.equal(readFileSync(copy(a, 'cw-bugfix', 'SKILL.md'), 'utf8'), '# cw-bugfix\n\nEdit B.\n');
  assert.deepEqual(readdirSync(join(a.root, 'outbox')), [], 'the refused snapshot is discarded');
});

test('revocation while a rollback downloads or a removal is pending stops serving, and re-authorization completes it', async t => {
  const f = await fixture(t);
  const p = publisher(f);
  const [first] = f.targets;
  const one = await p.release('cw-design', { targets: [first], body: '# v1\n', files: { 'templates/design.md': 'synthetic design line\n'.repeat(3000) } });
  const a = bridge(t, f, first.targetId);
  const disable = () => { a.state.policy = { ...a.state.policy, members: [{ accountId: f.accountId, status: 'disabled', membershipEpoch: 1 }] }; };
  const enable = () => { a.state.policy = { ...a.state.policy, members: [{ accountId: f.accountId, status: 'enabled', membershipEpoch: 1 }] }; };
  await a.h.sync();
  await p.release('cw-design', { skillId: one.skillId, version: '2.0.0', body: '# v2\n' });
  await a.h.sync();
  // Revoked during the rollback download: no further chunk, nothing served, then the same delivery resumes.
  await p.lifecycle('rollback', { skillId: one.skillId, releaseId: one.releaseId });
  const back = await deliveryId(f, one.skillId, first.targetId);
  let chunks = 0;
  a.state.request = (method, data, real) => {
    if (method === 'download' && ++chunks === 1) disable();
    return real(method, data);
  };
  await a.h.sync();
  assert.equal(chunks, 1);
  assert.notEqual(a.h.phase(back), 'done');
  assert.equal(await body(a, 'cw-design'), undefined);
  enable();
  a.state.request = undefined;
  await a.h.sync();
  assert.equal(a.h.phase(back), 'done');
  assert.equal(await body(a, 'cw-design'), '# v1\n');
  // Revoked after the removal permit arrived: the skill is blocked at once and the removal completes later.
  await p.lifecycle('remove', { skillId: one.skillId, mode: 'local', targetId: first.targetId });
  const removal = await deliveryId(f, one.skillId, first.targetId);
  a.state.request = async (method, data, real) => {
    const result = await real(method, data);
    if (method === 'plan' && result.signedChanges.some(s => s.payload.action === 'remove')) disable();
    return result;
  };
  await a.h.sync();
  assert.equal(await body(a, 'cw-design'), undefined);
  assert.notEqual(a.h.phase(removal), 'removed');
  assert.equal((await deliveryOf(p, one.skillId, first.targetId)).state, 'pending');
  enable();
  a.state.request = undefined;
  await a.h.sync();
  assert.equal(a.h.phase(removal), 'removed');
  assert.equal((await deliveryOf(p, one.skillId, first.targetId)).state, 'removed');
  assert.equal(await body(a, 'cw-design'), undefined);
});
