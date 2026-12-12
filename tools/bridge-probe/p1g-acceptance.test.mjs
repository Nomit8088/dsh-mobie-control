// P1-G acceptance and rollback evidence, ISOLATED: no DSH profile, real skill root, service or credential is touched.
//
// Real: Gateway PlatformApi over HTTPS (temporary certificate, SQLite, witness, keys, random port), App-channel
// operations with phone proofs, the Bridge resource channel and `startHostSkills`, the shared SkillConsumer and
// Bot Runtime projection. Older programs are the tracked builds of the P1-E (14b9a6d) and P1-F (7562605) commits,
// loaded side by side in this process. Simulated: the DSH SkillRegistry and agent list, other Skill providers,
// and local policy snapshots. Skill names are synthetic fixture data; no same-name local skill is read.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import { parseBotManagedSkillListResponse, platformCanonicalJson } from '../../packages/mobile-protocol/src/index.ts';
import { inspectSqlite } from '../../packages/gateway/src/sqlite-inspect.ts';
import { fixture, operationId, origin } from '../../packages/gateway/test/skill-https-fixture.mjs';
import * as currentApp from '../../apps/mobile/src/agent/skill-resources.ts';
import {
  big, botNode, bridge, deliveryId, deliveryOf, legacyBuild, legacyModules, P1E, P1F, publisher, renewHostPolicy,
} from './skill-probe-fixture.mjs';

const body = async (host, slug) => (await host.skills.get(slug))?.content;
const chunks = bytes => Math.ceil(bytes / (32 * 1024));
/** Record every resource call of one Bridge while passing it through. */
function record(host) {
  const calls = [];
  host.state.request = (method, data, real) => { calls.push({ method, data }); return real(method, data); };
  return calls;
}
/** Names, sizes, modes, mtimes and SHA-256 of every entry below `dir`, for byte-identical comparisons. */
function tree(dir) {
  const out = [];
  const walk = path => {
    for (const name of readdirSync(path).sort()) {
      const full = join(path, name), info = lstatSync(full);
      const entry = [relative(dir, full), info.mode, info.mtimeMs, info.size];
      if (info.isFile()) entry.push(createHash('sha256').update(readFileSync(full)).digest('hex'));
      out.push(entry);
      if (info.isDirectory()) walk(full);
    }
  };
  walk(dir);
  return JSON.stringify(out);
}

// ---- 1. mixed old clients -------------------------------------------------------------------------------------

test('P1-E and P1-F Bridge builds install, roll back, stop on removal and re-acquire lost state on the current Gateway', async t => {
  const f = await fixture(t);
  const p = publisher(f);
  const [first, second] = f.targets;
  const e = await legacyModules(legacyBuild(t, P1E)), g = await legacyModules(legacyBuild(t, P1F));
  const one = await p.release('review-commit', { targets: [first, second], body: '# v1\n' });
  const hosts = [[first, e.bridge], [second, g.bridge]];
  let [old, prev] = hosts.map(([target, lib]) => bridge(t, f, target.targetId, undefined, { lib }));
  for (const host of [old, prev]) await host.h.sync();
  assert.deepEqual([await body(old, 'review-commit'), await body(prev, 'review-commit')], ['# v1\n', '# v1\n']);
  await p.release('review-commit', { skillId: one.skillId, version: '2.0.0', body: '# v2\n' });
  for (const host of [old, prev]) await host.h.sync();
  assert.deepEqual([await body(old, 'review-commit'), await body(prev, 'review-commit')], ['# v2\n', '# v2\n']);
  await p.lifecycle('rollback', { skillId: one.skillId, releaseId: one.releaseId });
  for (const host of [old, prev]) await host.h.sync();
  for (const [target] of hosts) {
    const install = await deliveryOf(p, one.skillId, target.targetId);
    assert.deepEqual([install.action, install.state, install.appliedReleaseId], ['rollback', 'applied', one.releaseId]);
  }
  assert.deepEqual([await body(old, 'review-commit'), await body(prev, 'review-commit')], ['# v1\n', '# v1\n']);

  // Lost state with each old build: cursor 0 re-offers the applied rollback once; Gateway accepts the same report.
  const before = await Promise.all(hosts.map(([target]) => deliveryOf(p, one.skillId, target.targetId)));
  await old.h(); await prev.h();
  [old, prev] = hosts.map(([target, lib]) => bridge(t, f, target.targetId, undefined, { lib }));
  for (const host of [old, prev]) await host.h.sync();
  assert.deepEqual([await body(old, 'review-commit'), await body(prev, 'review-commit')], ['# v1\n', '# v1\n']);
  for (const [index, [target]] of hosts.entries()) {
    const install = await deliveryOf(p, one.skillId, target.targetId);
    assert.deepEqual([install.state, install.desiredRevision, install.observedDigest],
      ['applied', before[index].desiredRevision, before[index].observedDigest]);
  }

  // Local uninstall: P1-F removes and reports. P1-E skips the removal, stops serving and Gateway keeps waiting.
  for (const [target] of hosts) await p.lifecycle('remove', { skillId: one.skillId, mode: 'local', targetId: target.targetId });
  for (const host of [old, prev]) await host.h.sync();
  assert.deepEqual([await body(old, 'review-commit'), await body(prev, 'review-commit')], [undefined, undefined]);
  assert.equal((await deliveryOf(p, one.skillId, first.targetId)).state, 'pending');
  assert.equal((await deliveryOf(p, one.skillId, second.targetId)).state, 'removed');
  // Upgrading the P1-E host to the current Bridge on the same root completes the removal.
  await old.h();
  const upgraded = bridge(t, f, first.targetId, old.root);
  await upgraded.h.sync();
  assert.equal((await deliveryOf(p, one.skillId, first.targetId)).state, 'removed');
  assert.equal(await body(upgraded, 'review-commit'), undefined);
  assert.deepEqual([...old.warnings, ...prev.warnings, ...upgraded.warnings], []);
});

test('a P1-E Bot Runtime projects, rolls back and fails closed on removal; App list frames parse across builds', async t => {
  const f = await fixture(t, true);
  const p = publisher(f);
  const build = legacyBuild(t, P1E);
  const e = await legacyModules(build);
  const oldProtocol = await build.load('packages/mobile-protocol/lib/index.js');
  const one = await p.release('grilling', { targets: [f.nodeTarget], body: '# grilling\n\nManaged v1.\n' });
  const old = botNode(t, f, { lib: e.bot });
  await old.consumer.sync();
  const read = bot => bot.skills.readForTool(bot.ctx, [], 'grilling').content;
  assert.match(read(old), /Managed v1/);
  await p.release('grilling', { skillId: one.skillId, version: '2.0.0', body: '# grilling\n\nManaged v2.\n' });
  await old.consumer.sync();
  await p.lifecycle('rollback', { skillId: one.skillId, releaseId: one.releaseId });
  await old.consumer.sync();
  assert.match(read(old), /Managed v1/);

  // A current node on a fresh root re-acquires the same applied rollback. Both list frames parse in both builds.
  const current = botNode(t, f);
  await current.consumer.sync();
  assert.match(read(current), /Managed v1/);
  for (const bot of [old, current]) {
    const frame = { skills: bot.managed.list(bot.ctx) };
    assert.equal(frame.skills.length, 1);
    assert.ok(parseBotManagedSkillListResponse(frame), 'current App parser');
    assert.ok(oldProtocol.parseBotManagedSkillListResponse(frame), 'P1-E App parser');
  }

  await p.lifecycle('remove', { skillId: one.skillId, mode: 'local', targetId: f.nodeTarget.targetId });
  await old.consumer.sync();
  assert.deepEqual(old.managed.list(old.ctx), [], 'P1-E node: the lease is not renewed, so nothing is listed');
  assert.throws(() => read(old));
  assert.equal((await deliveryOf(p, one.skillId, f.nodeTarget.targetId)).state, 'pending');
  await current.consumer.sync();
  assert.equal((await deliveryOf(p, one.skillId, f.nodeTarget.targetId)).state, 'removed');
  assert.throws(() => read(current), { code: 'skill/not-found' });
});

test('the P1-F App parsers and the current App parsers accept every v23 App-channel response they use', async t => {
  const f = await fixture(t);
  const p = publisher(f);
  const [first] = f.targets;
  const build = legacyBuild(t, P1F, ['apps/mobile/src/agent/skill-resources.ts', 'apps/mobile/package.json']);
  const oldApp = await build.load('apps/mobile/src/agent/skill-resources.ts');
  const one = await p.release('cw-design', { targets: [first], files: { 'templates/design.md': 'synthetic\n' } });
  await p.release('cw-design', { skillId: one.skillId, version: '2.0.0', body: '# cw-design v2\n' });
  const host = bridge(t, f, first.targetId);
  await host.h.sync();
  const checked = [];
  async function exchange(method, request) {
    const response = await p.call(method, request);
    for (const [name, app] of [['P1-F', oldApp], ['current', currentApp]]) {
      assert.notEqual(app.parseSkillResult(method, request, response), null, `${name} ${method}`);
    }
    checked.push(method);
    return response;
  }
  const list = await exchange('list', {});
  assert.ok(oldApp.skillListHasLifecycle(list.items) && currentApp.skillListHasLifecycle(list.items));
  const commit = async (action, change) => {
    const { revision } = (await exchange('list', {})).items.find(item => item.skillId === one.skillId);
    const preview = await exchange('preview', { operationId: operationId(), expectedRevision: revision, action, change });
    const request = { operationId: operationId(), expectedRevision: revision, ...change, confirmationId: preview.confirmationId };
    await exchange(action, request);
    await exchange('status', { method: action, operationId: request.operationId });
    await host.h.sync();
  };
  await commit('rollback', { skillId: one.skillId, releaseId: one.releaseId });
  await commit('remove', { skillId: one.skillId, mode: 'local', targetId: first.targetId });
  await commit('restore', { skillId: one.skillId, mode: 'local', targetId: first.targetId });
  const item = (await exchange('list', {})).items.find(entry => entry.skillId === one.skillId);
  assert.equal(item.removals[0].restoreRevision > 0, true);
  assert.equal((await deliveryOf(p, one.skillId, first.targetId)).state, 'applied');
  assert.deepEqual([...new Set(checked)].sort(), ['list', 'preview', 'remove', 'restore', 'rollback', 'status']);
});

// ---- 2. offline catch-up ----------------------------------------------------------------------------------------

test('a host and a Bot offline through publishes, a retirement and its restore apply only the final state once', async t => {
  const f = await fixture(t, true);
  const p = publisher(f);
  const [first] = f.targets;
  const one = await p.release('cw-design', { targets: [first, f.nodeTarget], body: '# v1\n', files: { 'templates/design.md': big } });
  const root = mkdtempSync(join(f.root, 'offline-'));
  let a = bridge(t, f, first.targetId, root);
  const botRoot = mkdtempSync(join(f.root, 'offline-bot-'));
  const bot = botNode(t, f, { root: botRoot });
  await a.h.sync(); await bot.consumer.sync();
  await a.h();
  // While both are offline: two publishes, a global retirement, its restore and a final publish.
  await p.release('cw-design', { skillId: one.skillId, version: '2.0.0', body: '# v2\n', files: { 'templates/design.md': big + 'v2\n' } });
  await p.lifecycle('remove', { skillId: one.skillId, mode: 'retire' });
  await p.lifecycle('restore', { skillId: one.skillId, mode: 'retire' });
  const final = await p.release('cw-design', { skillId: one.skillId, version: '3.0.0', body: '# v3\n', files: { 'templates/design.md': big + 'v3\n' } });
  const history = f.store.db.prepare('SELECT delivery_id,action FROM platform_skill_deliveries WHERE target_id=? ORDER BY revision').all(first.targetId);
  assert.ok(history.length >= 4, 'install, update, removal, restore and update deliveries exist');

  a = bridge(t, f, first.targetId, root);
  const calls = record(a);
  const nodeCalls = [];
  const online = botNode(t, f, { root: botRoot, consumer: { request: async (method, data) => {
    nodeCalls.push({ method, data });
    const res = await f.endpoint(f.nodeTarget, method, data);
    const parsed = JSON.parse(res.text);
    if (res.status !== 200) throw Object.assign(new Error(parsed.error), { code: parsed.error });
    return parsed;
  } } });
  await a.h.sync(); await online.consumer.sync();
  assert.equal(await body(a, 'cw-design'), '# v3\n');
  assert.match(online.skills.readForTool(online.ctx, [], 'cw-design').content, /v3/);
  for (const [log, target] of [[calls, first], [nodeCalls, f.nodeTarget]]) {
    const downloads = log.filter(call => call.method === 'download');
    assert.deepEqual([...new Set(downloads.map(call => call.data.releaseId))], [final.releaseId], 'no intermediate release is fetched');
    assert.equal(downloads.length, chunks(final.bytes));
    const reports = log.filter(call => call.method === 'report');
    assert.deepEqual(reports.map(call => [call.data.state, call.data.releaseId]), [['applied', final.releaseId]]);
    const install = await deliveryOf(p, one.skillId, target.targetId);
    assert.deepEqual([install.state, install.appliedReleaseId, install.observedDigest], ['applied', final.releaseId, final.treeDigest]);
  }
  // The retirement in between was never executed locally, and a further pass changes nothing.
  const removal = history.find(row => row.action === 'remove').delivery_id;
  assert.equal(a.h.phase(removal), undefined);
  const seen = calls.length;
  await a.h.sync();
  assert.equal(calls.slice(seen).filter(call => call.method === 'download' || call.method === 'report').length, 0);
});

// ---- 3. install failure versus rollback -------------------------------------------------------------------------

test('a failed update keeps the previous version and is reported as failed, distinct from a user rollback', async t => {
  const f = await fixture(t);
  const p = publisher(f);
  const [first] = f.targets;
  const one = await p.release('review-commit', { targets: [first], body: '# v1\n' });
  const a = bridge(t, f, first.targetId);
  await a.h.sync();
  const two = await p.release('review-commit', { skillId: one.skillId, version: '2.0.0', body: '# v2\n' });
  a.state.request = async (method, data, real) => {
    const result = await real(method, data);
    if (method !== 'download') return result;
    const bytes = Buffer.from(result.bytes, 'base64url');
    bytes[bytes.length - 1] ^= 1;
    return { ...result, bytes: bytes.toString('base64url') };
  };
  await a.h.sync();
  assert.equal(await body(a, 'review-commit'), '# v1\n', 'the failed update keeps v1');
  const failed = await deliveryOf(p, one.skillId, first.targetId);
  assert.deepEqual([failed.action, failed.state, failed.error, failed.desiredReleaseId, failed.appliedReleaseId],
    ['install', 'failed', 'digest-mismatch', two.releaseId, one.releaseId]);
  // A failure is final for that delivery: no retry, no new download, nothing reported again.
  a.state.request = undefined;
  const calls = record(a);
  await a.h.sync();
  assert.equal(calls.filter(call => call.method === 'download' || call.method === 'report').length, 0);
  // The owner's rollback is a new, higher delivery with its own action, installed and reported like an install.
  await p.lifecycle('rollback', { skillId: one.skillId, releaseId: one.releaseId });
  await a.h.sync();
  const rolled = await deliveryOf(p, one.skillId, first.targetId);
  assert.deepEqual([rolled.action, rolled.state, rolled.desiredReleaseId, rolled.appliedReleaseId, rolled.error],
    ['rollback', 'applied', one.releaseId, one.releaseId, undefined]);
  assert.ok(rolled.desiredRevision > failed.desiredRevision);
  assert.equal(await body(a, 'review-commit'), '# v1\n');
  const three = await p.release('review-commit', { skillId: one.skillId, version: '3.0.0', body: '# v3\n' });
  await a.h.sync();
  assert.deepEqual([(await deliveryOf(p, one.skillId, first.targetId)).appliedReleaseId, await body(a, 'review-commit')], [three.releaseId, '# v3\n']);
});

// ---- 4. revocation ----------------------------------------------------------------------------------------------

test('Gateway-side revocation of account, membership, endpoint and grant epoch stops serving before local policy changes', async t => {
  const f = await fixture(t, true);
  const p = publisher(f);
  const [first] = f.targets;
  const one = await p.release('cw-design', { targets: [first, f.nodeTarget], body: '# v1\n' });
  const a = bridge(t, f, first.targetId);
  const bot = botNode(t, f);
  await a.h.sync(); await bot.consumer.sync();
  const db = f.store.db;
  const id = await deliveryId(f, one.skillId, first.targetId);
  const cases = [
    ['account', "UPDATE platform_users SET status='disabled' WHERE account_id=?", "UPDATE platform_users SET status='active' WHERE account_id=?", f.accountId],
    ['membership', "UPDATE platform_control_members SET entity=json_set(entity,'$.status','disabled') WHERE host_id=?",
      "UPDATE platform_control_members SET entity=json_set(entity,'$.status','enabled') WHERE host_id=?", first.targetId],
    ['endpoint', "UPDATE platform_control_hosts SET entity=json_set(entity,'$.status','disabled') WHERE host_id=?",
      "UPDATE platform_control_hosts SET entity=json_set(entity,'$.status','enabled') WHERE host_id=?", first.targetId],
  ];
  // A refused challenge (`auth/invalid`) and a refused request (403) both deny the endpoint.
  const refused = async (method, request) => {
    try { return (await f.endpoint(first, method, request)).status === 403; } catch (error) { return /auth\/invalid/.test(error.message); }
  };
  for (const [label, revoke, grant, key] of cases) {
    db.prepare(revoke).run(key);
    for (const method of ['plan', 'download', 'report']) {
      const request = method === 'plan' ? { targetId: first.targetId, sinceRevision: 0 } : method === 'download'
        ? { deliveryId: id, releaseId: one.releaseId, offset: 0, length: 32 }
        : { operationId: operationId(), deliveryId: id, desiredRevision: 1, releaseId: one.releaseId, state: 'applied', observedDigest: one.treeDigest };
      assert.ok(await refused(method, request), `${label} ${method}`);
    }
    // The Bridge's local policy still says enabled. A 403 from Gateway drops the cached permit at once. A refused
    // challenge is indistinguishable from an outage, so the permit then lapses at its expiry (at most 60 s).
    await a.h.sync();
    if (label === 'endpoint') {
      assert.equal(await body(a, 'cw-design'), '# v1\n', 'still within the permit lifetime');
      a.state.skew = 61_000;
    }
    assert.equal(await body(a, 'cw-design'), undefined, label);
    a.state.skew = 0;
    db.prepare(grant).run(key);
    await a.h.sync();
    assert.equal(await body(a, 'cw-design'), '# v1\n', `${label} restored`);
  }
  assert.ok(a.warnings.length >= cases.length, 'each refused pass is a warning, never a crash');

  // A new grant epoch invalidates the existing binding: the install shows revoked until the owner re-targets it.
  renewHostPolicy(f, first.targetId, 2, 2);
  a.state.policy = { ...a.state.policy, policyRevision: 2, members: [{ accountId: f.accountId, status: 'enabled', membershipEpoch: 2 }] };
  await a.h.sync();
  assert.equal(await body(a, 'cw-design'), undefined);
  assert.equal((await deliveryOf(p, one.skillId, first.targetId)).state, 'revoked');
  await p.retarget(one.skillId, [first, f.nodeTarget]);
  await a.h.sync();
  assert.equal(await body(a, 'cw-design'), '# v1\n');
  assert.notEqual(await deliveryId(f, one.skillId, first.targetId), id, 'a new delivery under the new epoch');

  // Bot grant disabled at Gateway only: the node stops listing it on the next pass; a new epoch needs re-targeting.
  db.prepare("UPDATE platform_bot_grants SET status='disabled' WHERE node_id=?").run(f.nodeTarget.targetId);
  await bot.consumer.sync().catch(() => undefined);
  assert.deepEqual(bot.managed.list(bot.ctx), []);
  db.prepare("UPDATE platform_bot_grants SET status='enabled' WHERE node_id=?").run(f.nodeTarget.targetId);
  await bot.consumer.sync();
  assert.equal(bot.managed.list(bot.ctx).length, 1);
});

// ---- 5. original entries ----------------------------------------------------------------------------------------

test('stopping managed sync or uninstalling restores the original entry; the original root and other Agents stay untouched', async t => {
  const f = await fixture(t);
  const p = publisher(f);
  const [first] = f.targets;
  // A personal Skill root and another Agent's entries, read-only providers next to the managed one.
  const personal = mkdtempSync(join(f.root, 'personal-skills-')), agent = mkdtempSync(join(f.root, 'other-agent-'));
  for (const [dir, slug, text] of [[personal, 'review-commit', 'ORIGINAL REVIEW'], [personal, 'cw-design', 'UNTAKEN DESIGN'], [agent, 'agent-only', 'OTHER AGENT']]) {
    mkdirSync(join(dir, slug));
    writeFileSync(join(dir, slug, 'SKILL.md'), text);
  }
  const provider = (name, dir) => ({ name,
    list: () => readdirSync(dir).map(slug => ({ name: slug, provider: name, source: name })),
    get: item => ({ ...item, content: readFileSync(join(dir, item.name, 'SKILL.md'), 'utf8') }) });
  const base = [provider('personal-root', personal), provider('other-agent', agent)];
  const before = [tree(personal), tree(agent)];
  const one = await p.release('review-commit', { targets: [first], body: '# managed review\n' });
  const root = mkdtempSync(join(f.root, 'controlled-'));
  let a = bridge(t, f, first.targetId, root, { base });
  await a.h.sync();
  const names = async host => (await host.skills.snapshot({})).skills.map(item => `${item.provider}:${item.name}`).sort();
  assert.deepEqual(await names(a), ['cetus-managed:review-commit', 'other-agent:agent-only', 'personal-root:cw-design', 'personal-root:review-commit']);
  assert.equal(await body(a, 'review-commit'), '# managed review\n');

  // 1. Stop managed sync (platformSkillRoot unset / Bridge stopped): the provider unregisters, the original returns.
  await a.h();
  assert.equal(a.skills.registered(), false);
  assert.deepEqual(await names(a), ['other-agent:agent-only', 'personal-root:cw-design', 'personal-root:review-commit']);
  assert.equal(await body(a, 'review-commit'), 'ORIGINAL REVIEW');
  assert.equal(await body(a, 'agent-only'), 'OTHER AGENT');

  // 2. Re-enable, then undo the takeover by a local uninstall: the managed entry disappears, the original stays.
  a = bridge(t, f, first.targetId, root, { base });
  await a.h.sync();
  assert.equal(await body(a, 'review-commit'), '# managed review\n');
  await p.lifecycle('remove', { skillId: one.skillId, mode: 'local', targetId: first.targetId });
  await a.h.sync();
  assert.equal(await body(a, 'review-commit'), 'ORIGINAL REVIEW');
  assert.equal(await body(a, 'cw-design'), 'UNTAKEN DESIGN');
  assert.deepEqual([tree(personal), tree(agent)], before, 'no byte, mode or mtime changed outside the controlled root');
});

// ---- 6. state loss -----------------------------------------------------------------------------------------------

test('lost local state re-acquires applied deliveries once, but never a local uninstall or a retirement', async t => {
  const f = await fixture(t, true);
  const p = publisher(f);
  const [first, second] = f.targets;
  const kept = await p.release('cw-design', { targets: [first, f.nodeTarget], files: { 'templates/design.md': big } });
  const gone = await p.release('review-commit', { targets: [first, f.nodeTarget] });
  const retired = await p.release('grilling', { targets: [first, second] });
  let a = bridge(t, f, first.targetId);
  let bot = botNode(t, f);
  await a.h.sync(); await bot.consumer.sync();
  await p.lifecycle('remove', { skillId: gone.skillId, mode: 'local', targetId: first.targetId });
  await p.lifecycle('remove', { skillId: gone.skillId, mode: 'local', targetId: f.nodeTarget.targetId });
  await p.lifecycle('remove', { skillId: retired.skillId, mode: 'retire' });
  await a.h.sync(); await bot.consumer.sync();
  await a.h();
  // State and trees are lost: a fresh root, as after replacing a disk.
  a = bridge(t, f, first.targetId);
  const calls = record(a);
  bot = botNode(t, f);
  await a.h.sync(); await bot.consumer.sync();
  assert.ok(await body(a, 'cw-design'));
  assert.equal(await body(a, 'review-commit'), undefined, 'a local uninstall survives state loss');
  assert.equal(await body(a, 'grilling'), undefined, 'a retirement survives state loss');
  assert.deepEqual(bot.managed.list(bot.ctx).map(item => item.slug), ['cw-design']);
  assert.deepEqual([...new Set(calls.filter(c => c.method === 'download').map(c => c.data.releaseId))], [kept.releaseId]);
  assert.equal(calls.filter(c => c.method === 'report').length, 1);
  for (const target of [first, f.nodeTarget]) assert.equal((await deliveryOf(p, kept.skillId, target.targetId)).state, 'applied');
  await p.lifecycle('restore', { skillId: gone.skillId, mode: 'local', targetId: first.targetId });
  await a.h.sync();
  assert.ok(await body(a, 'review-commit'), 'restored by its owner, it installs again');
});

// ---- 7. Gateway rollback drill ----------------------------------------------------------------------------------

/** Read-only pre-rollback check on a stopped copy. Lists v23-only facts that a v22 program cannot represent. */
function rollbackCheck(f) {
  const read = (path, query) => inspectSqlite(path, 'unsupported', db => query(db));
  return {
    platform: read(f.dbPath, db => Number(db.prepare('PRAGMA user_version').get().user_version)),
    witness: read(f.witnessPath, db => Number(db.prepare('PRAGMA user_version').get().user_version)),
    ...read(f.dbPath, db => Number(db.prepare('PRAGMA user_version').get().user_version) < 23 ? {} : {
      removals: db.prepare(`SELECT skill_id AS skillId,mode,scope FROM platform_skill_removals WHERE restored_at IS NULL ORDER BY revision`).all()
        .map(row => ({ ...row })),
      retired: db.prepare('SELECT skill_id FROM platform_skills WHERE retired_revision IS NOT NULL').all().length,
      actions: Object.fromEntries(db.prepare(`SELECT action,count(*) AS n FROM platform_skill_deliveries WHERE action IN ('rollback','remove')
        GROUP BY action`).all().map(row => [row.action, Number(row.n)])),
    }),
  };
}
function backupPair(f) {
  const dir = mkdtempSync(join(f.root, 'backup-'));
  for (const path of [f.dbPath, f.witnessPath, `${f.dbPath}.skills`]) if (existsSync(path)) cpSync(path, join(dir, relative(f.root, path)), { recursive: true });
  return dir;
}
function restorePair(f, dir, paths = [f.dbPath, f.witnessPath, `${f.dbPath}.skills`]) {
  for (const path of paths) {
    rmSync(path, { recursive: true, force: true });
    for (const suffix of ['-wal', '-shm']) rmSync(path + suffix, { force: true });
    if (existsSync(join(dir, relative(f.root, path)))) cpSync(join(dir, relative(f.root, path)), path, { recursive: true });
  }
}

test('Gateway v24 to v22 rollback drill: the check lists v23-only records, the v22 program needs the paired backup', async t => {
  const e = await legacyModules(legacyBuild(t, P1E));
  // Phase 1: the P1-E program (schema 22) serves a release to two hosts running the current Bridge.
  const f = await fixture(t, false, { program: e.gateway });
  const p = publisher(f);
  const [first, second] = f.targets;
  const one = await p.release('review-commit', { targets: [first, second], body: '# v1\n' });
  const a = bridge(t, f, first.targetId), b = bridge(t, f, second.targetId);
  await a.h.sync(); await b.h.sync();
  assert.deepEqual([await body(a, 'review-commit'), await body(b, 'review-commit')], ['# v1\n', '# v1\n']);
  f.close();
  assert.deepEqual(rollbackCheck(f), { platform: 22, witness: 2 });
  const backup = backupPair(f);

  // Phase 2: upgrade in place to the current program (v24), then a v23-only local uninstall.
  f.reopen();
  await a.h.sync();
  await p.lifecycle('remove', { skillId: one.skillId, mode: 'local', targetId: first.targetId });
  await a.h.sync();
  assert.equal(await body(a, 'review-commit'), undefined);
  assert.equal((await deliveryOf(p, one.skillId, first.targetId)).state, 'removed');

  // Pre-rollback check on the stopped files. The P1-E program refuses v24; a DB restored without its witness is refused.
  f.close();
  const check = rollbackCheck(f);
  assert.deepEqual(check, { platform: 24, witness: 2, retired: 0, actions: { remove: 1 },
    removals: [{ skillId: one.skillId, mode: 'local', scope: platformCanonicalJson(first) }] });
  assert.throws(() => new e.gateway.PlatformStore({ origin, dbPath: f.dbPath, witnessPath: f.witnessPath }),
    /unsupported or foreign platform SQLite schema/);
  const witnessNow = mkdtempSync(join(f.root, 'witness-now-'));
  cpSync(f.witnessPath, join(witnessNow, 'witness.sqlite'));
  restorePair(f, backup, [f.dbPath, `${f.dbPath}.skills`]);
  assert.throws(() => new e.gateway.PlatformStore({ origin, dbPath: f.dbPath, witnessPath: f.witnessPath }),
    error => error.code === 'trust/rollback', 'an older DB with a newer witness is a rollback');

  // Phase 3: paired restore of the v22 backup, served by the P1-E program. The uninstall is gone from Gateway,
  // but the host's tombstone keeps the skill removed. The operator re-applies it as a v22 target change.
  restorePair(f, backup);
  f.reopen(e.gateway);
  assert.equal((await deliveryOf(p, one.skillId, first.targetId)).state, 'applied', 'v22 data predates the uninstall');
  await a.h.sync(); await b.h.sync();
  assert.equal(await body(a, 'review-commit'), undefined, 'the restored Gateway does not revive it on this host');
  assert.equal(await body(b, 'review-commit'), '# v1\n');
  await p.retarget(one.skillId, [second]);
  const two = await p.release('review-commit', { skillId: one.skillId, version: '2.0.0', body: '# v2\n' });
  await a.h.sync(); await b.h.sync();
  assert.equal(await body(a, 'review-commit'), undefined);
  assert.equal(await body(b, 'review-commit'), '# v2\n');
  assert.equal((await deliveryOf(p, one.skillId, second.targetId)).appliedReleaseId, two.releaseId);
  f.close();
  assert.deepEqual(rollbackCheck(f), { platform: 22, witness: 2 });
});
