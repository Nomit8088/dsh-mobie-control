// P1-E cross-product acceptance, ISOLATED: no DSH profile, real skill root, service or credential is touched.
//
// Real: Gateway PlatformApi over HTTPS with a temporary certificate, SQLite, keys and random port; the Bridge
// PlatformPlane resource channel (fresh host-control proofs) and `startHostSkills`; the shared SkillConsumer;
// Bot Runtime projection, ledger and live permission checks. Simulated: the DSH SkillRegistry and agent list
// (the installed registry is exercised by the gated test in packages/dsh-mobile-bridge), and local host/node
// policy snapshots, which are set directly instead of being synchronized from the control plane.
// Skill names are synthetic fixture data. No same-name local skill is read.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { packSkillBundle, verifySkillBundle } from '../../packages/mobile-protocol/src/skill-bundle.ts';
import { SkillConsumer } from '../../packages/mobile-protocol/src/skill-consumer.ts';
import { fixture, key } from '../../packages/gateway/test/skill-https-fixture.mjs';
import { big, botNode, bridge, deliveryId, deliveryOf, publisher, renewHostPolicy } from './skill-probe-fixture.mjs';

test('one release reaches two hosts and one Bot with target-bound signatures, verified trees and exact reports', async t => {
  const f = await fixture(t, true);
  const p = publisher(f);
  const [first, second] = f.targets;
  const design = await p.release('cw-design', { targets: [first, second, f.nodeTarget], files: { 'templates/design.md': big } });
  assert.ok(design.bytes > 2 * 32 * 1024, 'fixture must need at least three chunks');
  const review = await p.release('review-commit', { targets: [first, f.nodeTarget] });

  const hosts = [bridge(t, f, first.targetId), bridge(t, f, second.targetId)];
  for (const host of hosts) await host.h.sync();
  for (const [index, host] of hosts.entries()) {
    const id = await deliveryId(f, design.skillId, f.targets[index].targetId);
    assert.equal(host.h.phase(id), 'done');
    const loaded = await host.skills.get('cw-design');
    assert.equal(loaded.content, '# cw-design\n\nSynthetic fixture instructions.\n');
    // The tree served to DSH is re-derived from disk and equals the signed tree digest.
    const tree = verifySkillBundle(await packSkillBundle(join(host.root, 'releases', id))).treeDigest;
    assert.equal(tree, design.treeDigest);
    assert.ok(host.downloads() >= 3);
    assert.deepEqual(host.warnings, []);
  }
  assert.equal((await hosts[1].skills.get('review-commit')), undefined, 'second host is not a target of review-commit');
  assert.ok(await hosts[0].skills.get('review-commit'));
  for (const target of [first, second]) {
    const install = await deliveryOf(p, design.skillId, target.targetId);
    assert.equal(install.state, 'applied');
    assert.equal(install.observedDigest, design.treeDigest);
  }

  // A consumer bound to host 2 receives host 1's envelopes: it ignores them instead of staging or reporting.
  const foreign = bridge(t, f, second.targetId);
  foreign.state.request = (method, data, real) => method === 'plan'
    ? f.endpoint(first, 'plan', { ...data, targetId: first.targetId }).then(res => JSON.parse(res.text)) : real(method, data);
  await foreign.h.sync();
  assert.equal(foreign.h.phase(await deliveryId(f, design.skillId, first.targetId)), undefined);
  assert.equal(await foreign.skills.get('cw-design'), undefined);

  const bot = botNode(t, f);
  await bot.consumer.sync();
  const listed = bot.managed.list(bot.ctx);
  assert.deepEqual(listed.map(item => [item.slug, item.available]).sort(), [['cw-design', true], ['review-commit', true]]);
  assert.match(bot.skills.readForTool(bot.ctx, [], design.skillId).content, /Synthetic fixture instructions/);
  assert.ok(!JSON.stringify(listed).includes(bot.root), 'no node path reaches the App');
  assert.equal((await deliveryOf(p, review.skillId, f.nodeTarget.targetId)).state, 'applied');

  // Routine policy renewal changes the revision. Installed skills stay authorized under the new permit.
  renewHostPolicy(f, first.targetId, 2);
  hosts[0].state.policy = { ...hosts[0].state.policy, policyRevision: 2 };
  assert.equal(await hosts[0].skills.get('cw-design'), undefined, 'old permit no longer matches the local policy');
  await hosts[0].h.sync();
  assert.ok(await hosts[0].skills.get('cw-design'));

  // Local revocation blocks reads immediately, before any directory cleanup or network round trip.
  hosts[0].state.policy = { ...hosts[0].state.policy, members: [{ accountId: f.accountId, status: 'disabled', membershipEpoch: 1 }] };
  assert.equal(await hosts[0].skills.get('cw-design'), undefined);
  assert.deepEqual(hosts[0].h.active(), []);
  bot.live.allowed = false;
  assert.throws(() => bot.skills.readForTool(bot.ctx, [], design.skillId));
});

test('interrupted, duplicated and tampered downloads, wrong keys and expired permits never replace the current version', async t => {
  const f = await fixture(t);
  const p = publisher(f);
  const [first] = f.targets;
  const one = await p.release('cw-design', { targets: [first], files: { 'templates/design.md': big } });
  const host = bridge(t, f, first.targetId);
  await host.h.sync();
  assert.match((await host.skills.get('cw-design')).content, /Synthetic/);

  // v2: the second chunk fails, then the process restarts and resumes from the persisted partial file.
  const two = await p.release('cw-design', { skillId: one.skillId, version: '2.0.0', body: '# cw-design v2\n', files: { 'templates/design.md': big + 'v2\n' } });
  const v2 = await deliveryId(f, one.skillId, first.targetId);
  let chunks = 0;
  host.state.request = (method, data, real) => method === 'download' && ++chunks === 2 ? Promise.reject(new Error('network')) : real(method, data);
  await host.h.sync();
  assert.equal(host.h.phase(v2), 'downloading');
  assert.match((await host.skills.get('cw-design')).content, /Synthetic fixture/, 'v1 still served');
  await host.h();
  const offsets = [];
  const restarted = bridge(t, f, first.targetId, host.root);
  restarted.state.request = async (method, data, real) => {
    if (method !== 'download') return real(method, data);
    offsets.push(data.offset);
    await real(method, data);
    return real(method, data); // A duplicated chunk is written at the same offset.
  };
  await restarted.h.sync();
  assert.equal(offsets[0], 32 * 1024, 'resumed after the first verified chunk');
  assert.equal(restarted.h.phase(v2), 'done');
  assert.equal((await restarted.skills.get('cw-design')).content, '# cw-design v2\n');
  assert.equal((await deliveryOf(p, one.skillId, first.targetId)).observedDigest, two.treeDigest);

  // v3: one flipped byte in every response. Two full attempts fail, then the exact failure is reported.
  await p.release('cw-design', { skillId: one.skillId, version: '3.0.0', body: '# cw-design v3\n' });
  const v3 = await deliveryId(f, one.skillId, first.targetId);
  restarted.state.request = async (method, data, real) => {
    const result = await real(method, data);
    if (method !== 'download') return result;
    const bytes = Buffer.from(result.bytes, 'base64url');
    bytes[0] ^= 1;
    return { ...result, bytes: bytes.toString('base64url') };
  };
  await restarted.h.sync();
  assert.equal(restarted.h.phase(v3), 'failed');
  const failed = await deliveryOf(p, one.skillId, first.targetId);
  assert.deepEqual([failed.state, failed.error, failed.appliedVersion], ['failed', 'digest-mismatch', '2.0.0']);
  restarted.state.request = undefined;
  await restarted.h.sync();
  assert.equal((await restarted.skills.get('cw-design')).content, '# cw-design v2\n', 'a failed update keeps the authorized v2');

  // v4 under a foreign trust root, then with an expired local clock: nothing is staged or reported.
  await p.release('cw-design', { skillId: one.skillId, version: '4.0.0', body: '# cw-design v4\n' });
  const v4 = await deliveryId(f, one.skillId, first.targetId);
  // Trust that does not contain Gateway's signing key: verification fails and nothing is reported as ours.
  const stranger = key();
  restarted.state.keyset = () => {
    const keyset = f.signing.trust.currentKeyset();
    return { ...keyset, keys: keyset.keys.map(entry => ({ ...entry, kid: stranger.fingerprint, publicKey: stranger.publicKey })) };
  };
  await restarted.h.sync();
  assert.equal(restarted.h.phase(v4), undefined);
  restarted.state.keyset = () => f.signing.trust.currentKeyset();
  restarted.state.skew = 10 * 60_000;
  await restarted.h.sync();
  assert.equal(restarted.h.phase(v4), undefined);
  assert.equal((await deliveryOf(p, one.skillId, first.targetId)).state, 'pending');
  restarted.state.skew = 0;
  await restarted.h.sync();
  assert.equal(restarted.h.phase(v4), 'done');

  // A forged envelope signature is rejected locally and reported as an exact signature failure.
  await p.release('cw-design', { skillId: one.skillId, version: '5.0.0', body: '# cw-design v5\n' });
  const v5 = await deliveryId(f, one.skillId, first.targetId);
  restarted.state.request = async (method, data, real) => {
    const result = await real(method, data);
    if (method !== 'plan' || data.inspectDeliveryId) return result;
    return { ...result, signedChanges: result.signedChanges.map(change => ({ ...change, signature: 'A' + change.signature.slice(1) })) };
  };
  await restarted.h.sync();
  assert.equal(restarted.h.phase(v5), 'failed');
  assert.equal((await deliveryOf(p, one.skillId, first.targetId)).error, 'signature-invalid');
  assert.equal((await restarted.skills.get('cw-design')).content, '# cw-design v4\n');
});

test('busy or unknown idleness defers, failed rediscovery keeps the old version, and lost reports are only re-sent', async t => {
  const f = await fixture(t);
  const p = publisher(f);
  const [first] = f.targets;
  const one = await p.release('review-commit', { targets: [first] });
  const host = bridge(t, f, first.targetId);
  await host.h.sync();
  const body = async () => (await host.skills.get('review-commit'))?.content;
  const update = async version => {
    await p.release('review-commit', { skillId: one.skillId, version, body: `# review-commit ${version}\n` });
    return deliveryId(f, one.skillId, first.targetId);
  };

  let id = await update('2.0.0');
  host.agents.push({ status: 'running' });
  await host.h.sync();
  assert.equal(host.h.phase(id), 'waiting');
  assert.equal((await deliveryOf(p, one.skillId, first.targetId)).state, 'deferred');
  assert.match(await body(), /Synthetic/, 'busy host keeps v1');
  host.agents[0].status = 'starting';
  await host.h.sync();
  assert.equal(host.h.phase(id), 'waiting', 'unknown idleness defers');
  host.agents.pop();
  host.skills.fail = 'incomplete';
  await host.h.sync();
  assert.equal(host.h.phase(id), 'waiting', 'rediscovery not confirmed');
  host.skills.fail = undefined;
  assert.match(await body(), /Synthetic/);
  await host.h.sync();
  assert.equal(await body(), '# review-commit 2.0.0\n');

  // Interrupt immediately before the switch: the fresh re-authorization fails. Restart activates without downloading.
  id = await update('3.0.0');
  host.state.request = (method, data, real) => method === 'plan' && data.inspectDeliveryId === id ? Promise.reject(new Error('lost')) : real(method, data);
  await host.h.sync();
  assert.equal(host.h.phase(id), 'verified');
  await host.h();
  let restarted = bridge(t, f, first.targetId, host.root);
  await restarted.h.sync();
  assert.equal(restarted.h.phase(id), 'done');
  assert.equal(restarted.downloads(), 0);
  assert.equal((await restarted.skills.get('review-commit')).content, '# review-commit 3.0.0\n');

  // Report reaches Gateway, but its response and the status query are lost. Restart re-sends the same operation only.
  id = await update('4.0.0');
  const reports = [];
  restarted.state.request = async (method, data, real) => {
    if (method === 'report') {
      reports.push(data);
      await real(method, data);
      throw new Error('response lost');
    }
    if (method === 'status') throw new Error('offline');
    return real(method, data);
  };
  await restarted.h.sync();
  assert.equal(restarted.h.phase(id), 'applied');
  assert.equal((await deliveryOf(p, one.skillId, first.targetId)).state, 'applied');
  await restarted.h();
  const again = bridge(t, f, first.targetId, host.root);
  again.state.request = (method, data, real) => {
    if (method === 'report') reports.push(data);
    return real(method, data);
  };
  await again.h.sync();
  assert.equal(again.h.phase(id), 'done');
  assert.equal(again.downloads(), 0);
  assert.ok(reports.length >= 2);
  assert.equal(new Set(reports.map(report => JSON.stringify(report))).size, 1, 'same operationId and parameters every time');

  // Rediscovery throws: the result is unknown. The old version is restored and Gateway does not redistribute.
  id = await update('5.0.0');
  again.skills.fail = 'throw';
  await again.h.sync();
  assert.equal(again.h.phase(id), 'unknown');
  assert.equal((await deliveryOf(p, one.skillId, first.targetId)).state, 'unknown');
  again.skills.fail = undefined;
  await again.h.sync();
  assert.equal(again.h.phase(id), 'unknown', 'unknown is never retried or treated as failed');
  assert.equal(await (async () => (await again.skills.get('review-commit')).content)(), '# review-commit 4.0.0\n');
  assert.deepEqual(again.warnings, []);

  // Restart re-derives the active tree from disk. One changed byte or an injected symlink is never served.
  const current = Object.values(JSON.parse(readFileSync(join(host.root, 'state.json'), 'utf8')).active)[0];
  await again.h();
  writeFileSync(join(host.root, 'releases', current, 'SKILL.md'), '# review-commit 4.0.1\n');
  const tampered = bridge(t, f, first.targetId, host.root);
  await tampered.h.sync();
  assert.equal(await tampered.skills.get('review-commit'), undefined);
  assert.equal(tampered.h.phase(current), 'failed');
  id = await update('6.0.0');
  await tampered.h.sync();
  assert.equal((await tampered.skills.get('review-commit')).content, '# review-commit 6.0.0\n');
  await tampered.h();
  mkdirSync(join(f.root, 'outside'));
  symlinkSync(join(f.root, 'outside'), join(host.root, 'releases', id, 'references'));
  const linked = bridge(t, f, first.targetId, host.root);
  await linked.h.sync();
  assert.equal(await linked.skills.get('review-commit'), undefined);
  assert.equal(linked.h.phase(id), 'failed');
  restarted = undefined;
});

test('revocation during download, after staging, before switch, before report and after activation blocks access', async t => {
  const f = await fixture(t);
  const p = publisher(f);
  const [first] = f.targets;
  const disable = host => { host.state.policy = { ...host.state.policy, members: [{ accountId: f.accountId, status: 'disabled', membershipEpoch: 1 }] }; };
  const enable = host => { host.state.policy = { ...host.state.policy, members: [{ accountId: f.accountId, status: 'enabled', membershipEpoch: 1 }] }; };

  const design = await p.release('cw-design', { targets: [first], files: { 'templates/design.md': big } });
  const host = bridge(t, f, first.targetId);
  const id = await deliveryId(f, design.skillId, first.targetId);
  let chunks = 0;
  host.state.request = (method, data, real) => {
    if (method === 'download' && ++chunks === 2) disable(host);
    return real(method, data);
  };
  await host.h.sync();
  assert.notEqual(host.h.phase(id), 'done');
  assert.equal(await host.skills.get('cw-design'), undefined);
  assert.equal(chunks, 2, 'no further chunk after revocation');
  enable(host);
  host.state.request = undefined;
  await host.h.sync();
  assert.equal(host.h.phase(id), 'done', 'a fresh permit revives the same delivery');

  // After staging, before idle confirmation: the idle probe sees the revocation.
  const two = await p.release('cw-design', { skillId: design.skillId, version: '2.0.0', body: '# v2\n' });
  const v2 = await deliveryId(f, two.skillId, first.targetId);
  host.state.agents = () => { disable(host); return []; };
  await host.h.sync();
  assert.equal(host.h.phase(v2), 'revoked');
  host.state.agents = undefined;
  enable(host);

  // Before switch at Gateway: targets removed while v2 waits for idle.
  await host.h.sync();
  assert.equal(host.h.phase(v2), 'done');
  const other = await p.release('grill-me', { targets: [first], fields: { modelInvocable: false, executors: ['dsh'] } });
  const alias = await deliveryId(f, other.skillId, first.targetId);
  host.agents.push({ status: 'running' });
  await host.h.sync();
  assert.equal(host.h.phase(alias), 'waiting');
  await p.retarget(other.skillId, []);
  host.agents.pop();
  await host.h.sync();
  assert.equal(host.h.phase(alias), 'revoked');
  assert.equal(await host.skills.get('grill-me'), undefined);

  // Before report: the local policy changes during rediscovery. The attempt is rolled back.
  const second3 = await p.release('cw-design', { skillId: design.skillId, version: '3.0.0', body: '# v3\n' });
  const v3 = await deliveryId(f, second3.skillId, first.targetId);
  const snapshot = host.skills.snapshot;
  host.skills.snapshot = async options => { disable(host); return snapshot(options); };
  await host.h.sync();
  host.skills.snapshot = snapshot;
  assert.equal(host.h.phase(v3), 'revoked');
  assert.equal(await host.skills.get('cw-design'), undefined, 'nothing is served while revoked');
  assert.notEqual((await deliveryOf(p, design.skillId, first.targetId)).state, 'applied', 'no success was reported');
  enable(host);
  await host.h.sync();
  assert.equal(host.h.phase(v3), 'done', 'the same delivery completes once Gateway re-authorizes it');
  assert.equal((await host.skills.get('cw-design')).content, '# v3\n');

  // After activation: Gateway removes the target. The next pass drops the lease, before any cleanup.
  await p.retarget(design.skillId, []);
  await host.h.sync();
  assert.equal(await host.skills.get('cw-design'), undefined);
  // P1-F: the superseded v2 tree is deleted while the host is idle. The last installed v3 stays, but is not served.
  assert.throws(() => readFileSync(join(host.root, 'releases', v2, 'SKILL.md'), 'utf8'), { code: 'ENOENT' });
  assert.ok(readFileSync(join(host.root, 'releases', v3, 'SKILL.md'), 'utf8'));
});

test('dependencies resolve by exact skill ID on hosts and Bots, and legacy endpoints without resources/v1 stay untouched', async t => {
  const f = await fixture(t, true);
  const p = publisher(f);
  const [first] = f.targets;
  const env = await p.release('cw-dev-env', { targets: [first, f.nodeTarget] });
  const fix = await p.release('cw-bugfix', { targets: [first, f.nodeTarget], fields: { requiresSkills: [env.skillId] } });
  const grilling = await p.release('grilling', { targets: [first] });
  await p.release('grill-me', { targets: [first], fields: { modelInvocable: false, executors: ['dsh'], requiresSkills: [grilling.skillId] } });
  const host = bridge(t, f, first.targetId);
  await host.h.sync();
  for (const name of ['cw-dev-env', 'cw-bugfix', 'grilling', 'grill-me']) assert.ok(await host.skills.get(name), name);
  assert.equal((await host.skills.get('grill-me')).invocation.modelInvocable, false, 'user-only alias stays user-only');

  const bot = botNode(t, f);
  await bot.consumer.sync();
  assert.ok(bot.skills.readForTool(bot.ctx, [], fix.skillId));
  const devEnv = bot.managed.list(bot.ctx).find(item => item.skillId === env.skillId);
  bot.managed.set(bot.ctx, { skillId: env.skillId, spaceId: devEnv.spaceId, enabled: false, expectedRevision: devEnv.revision });
  assert.equal(bot.managed.list(bot.ctx).find(item => item.skillId === fix.skillId).unavailableReason, 'dependency');
  assert.throws(() => bot.skills.readForTool(bot.ctx, [], fix.skillId));
  assert.throws(() => bot.skills.readForTool(bot.ctx, [], 'cw-dev-env'), 'disabled entry does not fall back by slug');

  let requests = 0;
  const legacyRoot = mkdtempSync(join(tmpdir(), 'legacy-'));
  t.after(() => rmSync(legacyRoot, { force: true, recursive: true }));
  const legacy = new SkillConsumer({ kind: 'node', targetId: f.nodeTarget.targetId, root: legacyRoot,
    capabilities: () => [], trust: () => { throw new Error('unused'); }, request: async () => { requests++; },
    authority: () => undefined, available: () => true });
  await legacy.sync();
  assert.equal(requests, 0);
  assert.deepEqual(legacy.active(), []);
});
