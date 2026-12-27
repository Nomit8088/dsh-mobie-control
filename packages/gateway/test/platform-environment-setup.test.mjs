// P8 setup runs over the isolated HTTPS fixture: temporary SQLite, loopback port, no real host or Gateway.
import { preSetupGateway } from './baseline-build.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { sign } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  CAP_ENVIRONMENTS_V1, CAP_ENVIRONMENT_SETUP_V1, ENVIRONMENT_HEADER, ENVIRONMENT_PATHS as envPaths, ENVIRONMENT_SETUP_HEADER as H,
  ENVIRONMENT_SETUP_PATHS as paths, SETUP_DELIVERY_TTL, SETUP_STEP_IDS, platformCanonicalJson, platformSigningBytes, verifyEnvironmentSetupDelivery,
} from '@dsh-mobile/protocol';
import { fixture } from './skill-https-fixture.mjs';
import { platformId, sha256 } from '../src/platform-common.ts';
import { verifyEd25519 } from '../src/platform-signing.ts';
import { environmentReceiptPath, setupReceiptPath } from '../src/platform-environments.ts';

const sh = { [H]: CAP_ENVIRONMENT_SETUP_V1 };
const encode = v => Buffer.from(platformCanonicalJson(v)).toString('base64url');
const op = () => 'op_' + sha256(platformId('op_')).slice(0, 32);
function ok(r, status = 200) {
  assert.equal(r.status, status, r.text);
  assert.equal(r.headers[H], CAP_ENVIRONMENT_SETUP_V1);
  assert.equal(r.headers[ENVIRONMENT_HEADER], undefined);
  return JSON.parse(r.text);
}
function fail(r, status, code) {
  assert.equal(r.status, status, r.text);
  assert.equal(r.headers[H], CAP_ENVIRONMENT_SETUP_V1, 'rejections echo the capability');
  if (code) assert.equal(JSON.parse(r.text).error, code);
}
const acks = ['network-access', 'shared-registry'];

async function setup(t, { requirements = { inspect: [], test: [], deliver: [] } } = {}) {
  const f = await fixture(t, true, { environment: true });
  const { accountId, hostId, post, admin, hosts } = f;
  f.store.db.prepare("UPDATE platform_login_sessions SET account_id=? WHERE client_type='web'").run(accountId);
  const env = (method, body) => post(envPaths[method], body, { ...admin, [ENVIRONMENT_HEADER]: CAP_ENVIRONMENTS_V1 });
  const web = (method, body, extra = {}) => post(paths[method], body, { ...admin, ...sh, ...extra });
  async function bridge(method, body, id = hostId) {
    const identity = { hostId: id, deviceId: null, registrationId: null, publicKey: null };
    const challenge = ok(await post('/api/v1/auth/challenges', { ...identity, path: paths[method], bodyDigest: sha256(platformCanonicalJson(body)) }, sh), 201);
    const key = hosts.get(id), unsigned = { schemaVersion: 1, purpose: 'host-proof', issuer: id, audience: challenge.audience, kid: key.fingerprint,
      payload: { schemaVersion: 1, keyFingerprint: key.fingerprint, challenge } };
    return post(paths[method], body, { ...sh, 'x-platform-identity': encode(identity),
      'x-platform-proof': encode({ ...unsigned, signature: sign(null, platformSigningBytes(unsigned), key.privateKey).toString('base64url') }) });
  }
  const save = async (kind, value, expectedRevision = 0) => {
    const r = await env('save', { kind, value, expectedRevision, operationId: op() });
    assert.equal(r.status, 200, r.text);
    return JSON.parse(r.text);
  };
  const template = { projectId: 'demo', versionFamily: '4.5.x', platforms: ['darwin'], requirements };
  const { id: templateId } = await save('template', template);
  const host = { hostId, platform: 'darwin', arch: 'arm64', roots: [{ ref: 'r' }], worktreeRootRef: 'r', maxParallel: 2, maxWriters: 1 };
  await save('host', host);
  const instance = { projectId: 'demo', templateId, hostId, workspaceId: 'w1', rootRef: 'r', runtime: 'native', preferred: true, repoKey: sha256('demo') };
  const { id } = await save('instance', instance);
  const revision = (instanceId = id) => Number(f.store.db.prepare('SELECT revision FROM platform_environment_instances WHERE id=?').get(instanceId).revision);
  const prepareBody = (extra = {}) => ({ operationId: op(), instanceId: id, expectedRevision: extra.expectedRevision ?? revision(extra.instanceId ?? id),
    recipeId: 'uv-python311-darwin', scope: 'test', target: { relativePath: 'demo' }, ...extra });
  const ctx = () => ({ issuer: f.store.issuer, keyset: f.signing.trust.currentKeyset(), time: { now: Date.now(), lastTrustedNow: Date.now(), trusted: true },
    verify: verifyEd25519, hostId, accountId, hostEpoch: 1, ...live() });
  const live = () => {
    const row = f.store.db.prepare(`SELECT json_extract(h.entity,'$.appliedRevision') AS policyRevision, json_extract(m.entity,'$.membershipEpoch') AS grantEpoch
      FROM platform_control_hosts h JOIN platform_control_members m USING(host_id) WHERE h.host_id=?`).get(hostId);
    return { policyRevision: Number(row.policyRevision), grantEpoch: Number(row.grantEpoch) };
  };
  async function deliver(cursor) {
    const page = ok(await bridge('plan', cursor ? { cursor } : {}));
    assert.equal(page.items.length, 1, JSON.stringify(page));
    const d = verifyEnvironmentSetupDelivery(page.items[0], ctx());
    assert.ok(d, 'delivery verifies with the fixture keyset');
    return Object.assign(d, { nextCursor: page.nextCursor });
  }
  const status = async (body = {}) => ok(await web('status', body));
  const view = async runId => (await status({ runId })).items[0];
  const run = runId => f.store.db.prepare('SELECT * FROM platform_environment_setup_runs WHERE id=?').get(runId);
  /** prepare → preview delivery → preview report. */
  async function previewed(extra = {}, preview = {}) {
    const prepared = ok(await web('prepare', prepareBody(extra)));
    let d = await deliver();
    while (d.runId !== prepared.runId && d.nextCursor) d = await deliver(d.nextCursor);
    assert.equal(d.runId, prepared.runId);
    const receipt = ok(await bridge('report', previewReport(d, preview)));
    return { prepared, d, receipt, view: await view(prepared.runId) };
  }
  const applyBody = (v, extra = {}) => ({ operationId: op(), runId: v.runId, recipeDigest: v.recipeDigest, previewDigest: v.preview.previewDigest,
    acknowledgements: acks, ttlMs: 600_000, ...extra });
  /** Up to the first execute delivery. */
  async function executing() {
    const p = await previewed();
    const applied = ok(await web('apply', applyBody(p.view)));
    const d = await deliver();
    assert.equal(d.phase, 'execute');
    return { ...p, applied, d };
  }
  return { f, env, web, bridge, save, host, instance, template, id, revision, prepareBody, deliver, status, view, run, previewed, applyBody, executing, ctx };
}
const previewReport = (d, extra = {}) => ({
  operationId: op(), runId: d.runId, deliverySeq: d.deliverySeq, recipeDigest: d.recipeDigest, phase: 'preview',
  preview: { runId: d.runId, recipeDigest: d.recipeDigest, observedAt: Date.now(), steps: SETUP_STEP_IDS.map(stepId => ({ stepId, status: 'absent' })),
    risks: [], disk: 'sufficient', executor: 'enabled', factsDigest: sha256('facts'), ...extra },
});
const journalReport = (d, journalSeq, state = 'running', step = 'running') => ({
  operationId: op(), runId: d.runId, deliverySeq: d.deliverySeq, recipeDigest: d.recipeDigest, phase: d.phase, approvalId: d.approval.approvalId,
  journal: { journalSeq, state, steps: SETUP_STEP_IDS.map((stepId, n) => ({ stepId, state: n ? 'pending' : step, attempt: n ? 0 : 1, updatedAt: 1 })) },
});
const disconnect = f => f.control.hostContacts.set(f.hostId, Date.now() - 60000);

test('prepare → preview → apply → signed execute → journal, without host side effects before the host polls', async t => {
  const s = await setup(t);
  const { f, web, bridge } = s;
  const plans = () => f.store.db.prepare('SELECT plan FROM platform_environment_instances').all().map(r => r.plan);
  const before = plans();
  const prepared = ok(await web('prepare', s.prepareBody()));
  assert.match(prepared.runId, /^es_[a-f0-9]{32}$/);
  assert.equal(prepared.state, 'awaiting-preview');
  assert.deepEqual(prepared.recipe.risks, ['creates-directories', 'disk-unknown', 'login-may-be-required', 'network-access', 'shared-registry']);
  // Prepare only writes the Gateway database: no plan, no delivery, no contact recorded for the host.
  assert.deepEqual(plans(), before);
  assert.equal(s.run(prepared.runId).delivery_seq, 0);
  assert.equal(f.control.hostContact(f.hostId, Date.now()).contact, 'unobserved');
  fail(await web('apply', { operationId: op(), runId: prepared.runId, recipeDigest: prepared.recipeDigest, previewDigest: 'a'.repeat(64), acknowledgements: acks, ttlMs: 600_000 }), 409, 'revision/conflict');

  const d = await s.deliver();
  assert.equal(d.phase, 'preview');
  assert.equal(d.approval, undefined);
  assert.equal(d.recipeDigest, prepared.recipeDigest);
  assert.ok(d.expiresAt - d.issuedAt <= SETUP_DELIVERY_TTL);
  fail(await bridge('report', previewReport(d), f.targets[1].targetId), 403, 'permission/denied');
  fail(await bridge('report', { ...previewReport(d), deliverySeq: d.deliverySeq + 1 }), 409, 'revision/conflict');
  const body = previewReport(d), receipt = ok(await bridge('report', body));
  assert.deepEqual(receipt, { runId: d.runId, state: 'previewed' });
  assert.deepEqual(ok(await bridge('report', body)), receipt, 'lost receipt replays');
  fail(await bridge('report', { ...body, preview: { ...body.preview, disk: 'unknown' } }), 409, 'operation/conflict');

  const v = await s.view(d.runId);
  assert.equal(v.state, 'previewed');
  assert.deepEqual(v.preview.acknowledgements, acks);
  assert.deepEqual(v.preview.blocking, []);
  assert.deepEqual(v.derived, { authority: 'active', approvable: true });
  assert.doesNotMatch(JSON.stringify(v), /example|\/Users|C:\\\\/);

  const applyBody = s.applyBody(v), applied = ok(await web('apply', applyBody));
  assert.equal(applied.state, 'approved');
  const { approval } = applied;
  assert.match(approval.approvalId, /^ea_[a-f0-9]{32}$/);
  assert.equal(approval.expiresAt - approval.approvedAt, 600_000);
  assert.deepEqual(Object.keys(approval).sort(), ['accountId', 'acknowledgements', 'approvalId', 'approvedAt', 'configDigest', 'environmentRevision', 'expiresAt',
    'grantEpoch', 'hostEpoch', 'hostId', 'previewDigest', 'recipeDigest', 'runId']);
  assert.deepEqual(ok(await web('apply', applyBody)), applied, 'the same confirmation never yields a second approval');
  fail(await web('apply', { ...applyBody, ttlMs: 900_000 }), 409, 'operation/conflict');
  fail(await web('apply', { ...applyBody, operationId: op() }), 409, 'revision/conflict');

  const x = await s.deliver();
  assert.equal(x.phase, 'execute');
  assert.deepEqual(x.approval, approval);
  assert.ok(x.expiresAt <= approval.expiresAt && x.deliverySeq === d.deliverySeq + 1);
  fail(await bridge('report', previewReport(x)), 409, 'revision/conflict');
  fail(await bridge('report', { ...journalReport(x, 1), approvalId: 'ea_' + 'f'.repeat(32) }), 409, 'revision/conflict');
  const first = journalReport(x, 1), r1 = ok(await bridge('report', first));
  assert.deepEqual(r1, { runId: x.runId, journalSeq: 1, control: 'continue' });
  assert.deepEqual(ok(await bridge('report', first)), r1);
  assert.deepEqual(ok(await bridge('report', { ...first, operationId: op() })), r1, 'same sequence and content is idempotent');
  fail(await bridge('report', { ...journalReport(x, 1, 'paused') }), 409, 'operation/conflict');
  ok(await bridge('report', journalReport(x, 3, 'waiting-login', 'waiting-login')));
  fail(await bridge('report', journalReport(x, 2)), 409, 'revision/conflict');
  assert.equal((await s.view(x.runId)).state, 'waiting-login');
  const done = ok(await bridge('report', journalReport(x, 4, 'succeeded', 'done')));
  assert.equal(done.control, 'stop');
  const finished = await s.view(x.runId);
  assert.equal(finished.state, 'succeeded');
  assert.equal(finished.journal.steps[0].state, 'done');
  assert.deepEqual(finished.approval, { approvalId: approval.approvalId, approvedAt: approval.approvedAt, expiresAt: approval.expiresAt, acknowledgements: acks });
  assert.deepEqual(ok(await bridge('plan', {})).items, []);
  fail(await bridge('report', journalReport(x, 5, 'running')), 409, 'revision/conflict');
  fail(await web('cancel', { operationId: op(), runId: x.runId }), 409, 'revision/conflict');
});

test('headers, challenge echo and Web rules match the environment channel', async t => {
  const s = await setup(t);
  const { f, web } = s;
  const challenge = await f.post('/api/v1/auth/challenges', { hostId: f.hostId, deviceId: null, registrationId: null, publicKey: null, path: paths.plan,
    bodyDigest: sha256('{}') }, sh);
  ok(challenge, 201);
  assert.equal((await f.post('/api/v1/auth/challenges', { hostId: f.hostId, deviceId: null, registrationId: null, publicKey: null, path: paths.plan,
    bodyDigest: sha256('{}') }, { [ENVIRONMENT_HEADER]: CAP_ENVIRONMENTS_V1 })).status, 400);
  assert.equal((await web('status', {}, { [H]: 'old' })).status, 400);
  assert.equal((await web('status', {}, { [ENVIRONMENT_HEADER]: CAP_ENVIRONMENTS_V1 })).status, 400);
  fail(await web('status', {}, { 'x-csrf-token': 'bad' }), 403);
  fail(await web('status', {}, { origin: 'https://other.example.com' }), 403);
  fail(await web('prepare', { ...s.prepareBody(), scope: 'deliver' }), 400);
  fail(await web('prepare', s.prepareBody({ target: { relativePath: '../x' } })), 400);
  fail(await web('prepare', s.prepareBody({ recipeId: 'uv-python311-win32' })), 400, 'request/invalid');
  fail(await web('prepare', s.prepareBody({ instanceId: 'ei_' + 'f'.repeat(32), expectedRevision: 1 })), 403);
  const listed = await s.status({ instanceId: s.id });
  assert.deepEqual(listed.available.recipes, [{ recipeId: 'uv-python311-darwin', scopes: ['inspect', 'test'] }]);
});

test('CET-028 receipt lookup is read-only, session scoped, capability specific and rechecks host authority', async t => {
  const s = await setup(t), { f } = s;
  const body = s.prepareBody(), query = { method: 'prepare', operationId: body.operationId, instanceId: s.id, hostId: f.hostId, digest: sha256(platformCanonicalJson(body)) };
  const read = (extra, headers = {}) => f.post(setupReceiptPath, { ...query, ...extra }, { ...f.admin, ...sh, ...headers });
  const runs = () => f.store.db.prepare('SELECT * FROM platform_environment_setup_runs').all();
  assert.deepEqual(ok(await read()), { ...query, receipt: null });
  assert.deepEqual(runs(), []);
  const { runId, state } = ok(await s.web('prepare', body));
  const before = runs();
  assert.deepEqual(ok(await read()), { ...query, receipt: { runId, state } });
  const another = Buffer.alloc(32, 31).toString('base64url'), now = Date.now();
  f.store.db.prepare('INSERT INTO platform_login_sessions VALUES (?,?,?,?,?,?,1,?,?,?,?,NULL)')
    .run(platformId('ls_'), f.accountId, 'web', null, sha256(another), null, now, now, now + 600000, now + 700000);
  const otherSession = { cookie: '__Host-cetus-platform=' + another,
    'x-csrf-token': Buffer.from(sha256('cetus-web-csrf-v1:' + another),'hex').toString('base64url') };
  assert.equal(ok(await read({},otherSession)).receipt, null, 'another web session cannot recover this session’s receipt');
  f.store.db.prepare("UPDATE platform_login_sessions SET account_id=(SELECT account_id FROM platform_users WHERE username='manager') WHERE access_token_hash=?").run(sha256(another));
  fail(await read({},otherSession), 403);
  fail(await read({ digest: 'a'.repeat(64) }), 409, 'operation/conflict');
  fail(await read({ method: 'cancel' }), 400);
  fail(await read({ method: 'evidence', runId }), 400);
  fail(await read({ instanceId: 'ei_' + 'a'.repeat(32) }), 403);
  fail(await read({ hostId: f.targets[1].targetId }), 403);
  fail(await read({}, { 'x-csrf-token': 'bad' }), 403);
  fail(await read({}, { origin: 'https://other.example.test' }), 403);
  assert.equal((await read({}, { [H]: 'old' })).status, 400);
  assert.equal((await read({}, { [ENVIRONMENT_HEADER]: CAP_ENVIRONMENTS_V1 })).status, 400);
  assert.deepEqual(runs(), before);
  const save = { operationId: op(), expectedRevision: 0, kind: 'template', value: { ...s.template, projectId: 'other' } };
  const saved = JSON.parse((await s.env('save', save)).text);
  const lookup = { method: 'save', operationId: save.operationId, digest: sha256(platformCanonicalJson(save)) };
  const savedReceipt = () => f.post(environmentReceiptPath, lookup, { ...f.admin, [ENVIRONMENT_HEADER]: CAP_ENVIRONMENTS_V1 });
  const result = await savedReceipt();
  assert.equal(result.status, 200);
  assert.equal(result.headers[ENVIRONMENT_HEADER], CAP_ENVIRONMENTS_V1);
  assert.deepEqual(JSON.parse(result.text), { ...lookup, receipt: saved });
  const cancel = { runId, operationId: op() };
  const findCancel = { method: 'cancel', runId, operationId: cancel.operationId, digest: sha256(platformCanonicalJson(cancel)) };
  assert.equal(ok(await read(findCancel)).receipt, null);
  const cancelled = ok(await s.web('cancel', cancel));
  assert.deepEqual(ok(await read(findCancel)).receipt, cancelled);
  fail(await read({ ...findCancel, runId: 'es_' + 'e'.repeat(32) }), 409);
  f.store.db.prepare("UPDATE platform_control_members SET entity=json_set(entity,'$.status','disabled')").run();
  fail(await read(), 403);
  assert.equal((await savedReceipt()).status, 403);
});

test('CET-028 E12–16 E26 E46 binding revisions, independent defaults, trusted scopes and 21 actual runs', async t => {
  const s = await setup(t);
  const listed = async () => JSON.parse((await s.env('list', {})).text).items.filter(i => i.kind === 'instance').map(i => i.value);
  const save = (value, expectedRevision = 0) => s.env('save', {kind:'instance', operationId:op(), expectedRevision, value});
  const otherHost = s.f.targets[1].targetId;
  await s.save('host', { ...s.host,hostId:otherHost });
  await s.save('instance', { ...s.instance,hostId:otherHost });
  assert.equal((await save({ ...s.instance,preferred:false })).status,409,'workspace is unique within the project and host');
  const otherWorkspace = { ...s.instance,workspaceId:'w-two' };
  assert.equal((await save(otherWorkspace)).status,409,'only one default per project and host');
  const { id: second } = await s.save('instance',{ ...otherWorkspace,preferred:false });
  const original = { ...s.instance,instanceId:s.id,preferred:false };
  assert.equal((await save({ ...original,hostId:otherHost },1)).status,409);
  await s.save('instance',original,1);
  await s.save('instance',{ ...otherWorkspace,instanceId:second },1);
  assert.deepEqual((await listed()).filter(i => i.preferred).map(i => i.hostId).sort(),[otherHost,s.host.hostId].sort());
  const { id: templateId } = await s.save('template',{...s.template,versionFamily:'5.3.x'});
  let revision = 2;
  for (const [runtime, recipes] of [
    ['none',[['uv-python311-darwin',['inspect']],['poetry-python36-darwin-rosetta',['inspect']]]],
    ['container',[]], ['native-rosetta',[['poetry-python36-darwin-rosetta',['inspect','test']]]], ['native',[['uv-python311-darwin',['inspect','test']]]],
  ]) {
    const value = { ...original,templateId,runtime,pythonArch:'x64',branch:'main' };
    await s.save('instance',value,revision++);
    assert.deepEqual((await listed()).find(i => i.instanceId === s.id), { ...value,revision });
    const { available } = await s.status({instanceId:s.id});
    assert.deepEqual(available.recipes.map(r => [r.recipeId,r.scopes]),recipes);
  }
  const ids = [];
  for (let i = 0; i < 21; ++i) ids.push(ok(await s.web('prepare',s.prepareBody())).runId);
  const page = await s.status({instanceId:s.id});
  assert.equal(page.items.length,20);
  assert.ok(page.nextCursor);
  const more = await s.status({instanceId:s.id,cursor:page.nextCursor});
  assert.equal(more.items.length,1);
  const runId = more.items[0].runId;
  assert.ok(ids.includes(runId));
  assert.equal((await s.status({instanceId:s.id,runId})).items[0].runId,runId);
  assert.deepEqual((await s.status({instanceId:second,runId})).items,[]);
  fail(await s.web('status',{ instanceId:second,cursor:page.nextCursor }),409);
});

test('operation replay, revision checks and one initialization per instance', async t => {
  const s = await setup(t);
  const { web, save, instance } = s;
  const body = s.prepareBody(), first = ok(await web('prepare', body));
  assert.deepEqual(ok(await web('prepare', body)), first);
  fail(await web('prepare', { ...body, scope: 'inspect' }), 409, 'operation/conflict');
  fail(await web('prepare', s.prepareBody({ expectedRevision: 2 })), 409, 'revision/conflict');
  // An unapproved run gives way to a new one; the old one is superseded and never delivered.
  const second = ok(await web('prepare', s.prepareBody({ scope: 'inspect' })));
  assert.equal((await s.view(first.runId)).state, 'superseded');
  const d = await s.deliver();
  assert.equal(d.runId, second.runId);
  ok(await s.bridge('report', previewReport(d)));
  ok(await web('apply', s.applyBody(await s.view(second.runId), { acknowledgements: ['network-access', 'shared-registry'] })));
  fail(await web('prepare', s.prepareBody()), 409, 'revision/conflict');
  // Another instance of the same host is independent; plan pages one delivery at a time.
  const { id: other } = await save('instance', { ...instance, workspaceId: 'w2', preferred: false });
  const third = ok(await web('prepare', s.prepareBody({ instanceId: other })));
  const page1 = await s.deliver();
  assert.ok(page1.nextCursor);
  const page2 = await s.deliver(page1.nextCursor);
  assert.deepEqual(new Set([page1.runId, page2.runId]), new Set([second.runId, third.runId]));
  assert.equal(page2.nextCursor, undefined);
  const all = await s.status({ limit: 1 });
  assert.equal(all.items.length, 1);
  assert.ok(all.nextCursor);
  assert.equal((await s.status({ cursor: all.nextCursor, limit: 2 })).items.length, 2);
  fail(await web('status', { cursor: 'f'.repeat(64) }), 409, 'revision/conflict');
});

test('a changed template, host or instance supersedes the run and needs a new prepare', async t => {
  for (const kind of ['template', 'host', 'instance']) await t.test(kind, async t => {
    const s = await setup(t);
    const p = await s.previewed();
    if (kind === 'template') await s.save('template', { ...s.template, templateId: s.instance.templateId, versionFamily: '4.6.x' }, 1);
    if (kind === 'host') await s.save('host', { ...s.host, maxParallel: 3 }, 1);
    if (kind === 'instance') await s.save('instance', { ...s.instance, instanceId: s.id, workspaceId: 'w9' }, 1);
    fail(await s.web('apply', s.applyBody(p.view)), 409, 'revision/conflict');
    assert.equal((await s.view(p.prepared.runId)).state, 'superseded');
    assert.deepEqual(ok(await s.bridge('plan', {})).items, []);
    fail(await s.web('prepare', s.prepareBody({ expectedRevision: 1 })), 409, 'revision/conflict');
    const again = await s.previewed();
    ok(await s.web('apply', s.applyBody(again.view)));
  });
});

test('an approved run whose snapshot changed before execution is superseded instead of delivered', async t => {
  const s = await setup(t);
  const p = await s.previewed();
  ok(await s.web('apply', s.applyBody(p.view)));
  await s.save('host', { ...s.host, maxParallel: 3 }, 1);
  assert.deepEqual(ok(await s.bridge('plan', {})).items, []);
  assert.equal((await s.view(p.prepared.runId)).state, 'superseded');
  ok(await s.web('prepare', s.prepareBody()));
});

for (const gap of ['ttl', 'offline', 'restart']) test(`a preview is approved only while fresh: ${gap}`, async t => {
  const s = await setup(t);
  const p = await s.previewed();
  if (gap === 'ttl') s.f.store.db.prepare('UPDATE platform_environment_setup_runs SET previewed_at=previewed_at-600001').run();
  if (gap === 'offline') disconnect(s.f);
  if (gap === 'restart') s.f.reopen();
  fail(await s.web('apply', s.applyBody(p.view)), 409, 'revision/conflict');
  const v = await s.view(p.prepared.runId);
  assert.equal(v.state, 'previewed');
  assert.deepEqual(v.derived, { authority: 'active', approvable: false, reason: 'preview-expired' });
  // The pending preview delivery of the old contact is not accepted; a new one is planned and observed.
  if (gap !== 'ttl') fail(await s.bridge('report', previewReport(p.d)), 409, 'revision/conflict');
  const d = await s.deliver();
  assert.equal(d.phase, 'preview');
  ok(await s.bridge('report', previewReport(d)));
  ok(await s.web('apply', s.applyBody(await s.view(d.runId))));
});

test('acknowledgements, blocking previews and preview-only hosts', async t => {
  const s = await setup(t, { requirements: { inspect: [], test: ['privateDependencies'], deliver: [] } });
  const p = await s.previewed({}, { risks: ['staged-tool'] });
  assert.deepEqual(p.view.preview.acknowledgements, ['network-access', 'shared-registry', 'staged-tool']);
  assert.ok(p.view.recipe.risks.includes('private-index-manual'));
  fail(await s.web('apply', s.applyBody(p.view)), 400, 'request/invalid');
  fail(await s.web('apply', s.applyBody(p.view, { acknowledgements: [...acks, 'staged-tool', 'rosetta-runtime'] })), 400, 'request/invalid');
  fail(await s.web('apply', s.applyBody(p.view, { ttlMs: 3_600_001 })), 400);
  ok(await s.web('apply', s.applyBody(p.view, { acknowledgements: ['creates-directories', ...acks, 'staged-tool'] })));

  const blocked = await setup(t);
  const b = await blocked.previewed({}, { risks: ['target-not-empty'] });
  assert.deepEqual(b.receipt, { runId: b.d.runId, state: 'blocked' });
  assert.deepEqual(b.view.preview.blocking, ['target-not-empty']);
  fail(await blocked.web('apply', blocked.applyBody(b.view)), 409, 'revision/conflict');
  assert.deepEqual(ok(await blocked.bridge('plan', {})).items, []);
  const unknown = await blocked.previewed({}, { steps: SETUP_STEP_IDS.map(stepId => ({ stepId, status: stepId === 'tools' ? 'unknown' : 'absent' })) });
  assert.equal(unknown.receipt.state, 'blocked');
  assert.equal((await blocked.view(b.d.runId)).state, 'superseded', 'a new prepare retires the blocked run');

  const viewer = await setup(t);
  const v = await viewer.previewed({}, { executor: 'disabled' });
  assert.equal(v.receipt.state, 'previewed');
  assert.equal(v.view.preview.executor, 'disabled');
  assert.deepEqual(v.view.derived, { authority: 'active', approvable: false, reason: 'executor-disabled' });
  fail(await viewer.web('apply', viewer.applyBody(v.view)), 400, 'request/invalid');
});

test('an expired approval is never delivered for execution, but a started run can still be cancelled', async t => {
  const s = await setup(t);
  const expire = runId => s.f.store.db.prepare(`UPDATE platform_environment_setup_runs SET approval=json_set(approval,'$.approvedAt',?,'$.expiresAt',?) WHERE id=?`)
    .run(Date.now() - 61_000, Date.now() - 1000, runId);
  // Not started: the approval simply expires.
  const p = await s.previewed();
  const { approval } = ok(await s.web('apply', s.applyBody(p.view)));
  expire(approval.runId);
  assert.deepEqual(ok(await s.bridge('plan', {})).items, []);
  assert.equal((await s.view(approval.runId)).state, 'expired');
  // Started: execution stops at the next receipt, and only a cancel delivery goes out.
  const x = await s.executing();
  ok(await s.bridge('report', journalReport(x.d, 1)));
  expire(x.d.runId);
  assert.equal(ok(await s.bridge('report', journalReport(x.d, 2, 'paused'))).control, 'stop');
  assert.deepEqual(ok(await s.bridge('plan', {})).items, []);
  const v = await s.view(x.d.runId);
  assert.equal(v.state, 'paused');
  assert.equal(v.derived.reason, 'approval-expired');
  fail(await s.web('prepare', s.prepareBody()), 409, 'revision/conflict');
  const cancel = { operationId: op(), runId: x.d.runId };
  assert.deepEqual(ok(await s.web('cancel', cancel)), { runId: x.d.runId, state: 'cancel-requested' });
  assert.deepEqual(ok(await s.web('cancel', cancel)), { runId: x.d.runId, state: 'cancel-requested' });
  const c = await s.deliver();
  assert.equal(c.phase, 'cancel');
  assert.ok(c.approval.expiresAt < Date.now() && c.expiresAt > Date.now());
  assert.equal(ok(await s.bridge('report', journalReport(c, 3, 'rolling-back'))).control, 'cancel');
  assert.equal((await s.view(c.runId)).state, 'cancel-requested');
  assert.equal(ok(await s.bridge('report', journalReport(c, 4, 'rolled-back', 'rolled-back'))).control, 'stop');
  assert.equal((await s.view(c.runId)).state, 'rolled-back');
  ok(await s.web('prepare', s.prepareBody()));
});

test('cancel before execution ends the run, cancel during execution asks the host', async t => {
  const s = await setup(t);
  const early = ok(await s.web('prepare', s.prepareBody()));
  assert.deepEqual(ok(await s.web('cancel', { operationId: op(), runId: early.runId })), { runId: early.runId, state: 'cancelled' });
  fail(await s.web('cancel', { operationId: op(), runId: early.runId }), 409, 'revision/conflict');
  assert.deepEqual(ok(await s.bridge('plan', {})).items, []);
  const approved = await s.previewed();
  ok(await s.web('apply', s.applyBody(approved.view)));
  assert.equal(ok(await s.web('cancel', { operationId: op(), runId: approved.d.runId })).state, 'cancelled', 'approved but never delivered');

  const x = await s.executing();
  ok(await s.bridge('report', journalReport(x.d, 1)));
  assert.equal(ok(await s.web('cancel', { operationId: op(), runId: x.d.runId })).state, 'cancel-requested');
  // The host still holds the execute delivery: its next receipt tells it to cancel.
  assert.equal(ok(await s.bridge('report', journalReport(x.d, 2))).control, 'cancel');
  const c = await s.deliver();
  assert.equal(c.phase, 'cancel');
  assert.deepEqual(c.approval, x.applied.approval);
  fail(await s.bridge('report', journalReport(x.d, 3)), 409, 'revision/conflict');
  assert.equal(ok(await s.bridge('report', journalReport(c, 3, 'cancelled', 'cancelled'))).control, 'stop');
  assert.equal((await s.view(c.runId)).state, 'cancelled');
});

test('revocation: plan, report and apply are denied; status shows the run as revoked', async t => {
  const s = await setup(t);
  const p = await s.previewed();
  const x = await s.save('instance', { ...s.instance, workspaceId: 'w2', preferred: false });
  ok(await s.web('prepare', s.prepareBody({ instanceId: x.id })));
  s.f.store.db.prepare("UPDATE platform_control_members SET entity=json_set(entity,'$.status','disabled')").run();
  fail(await s.bridge('plan', {}), 403, 'permission/denied');
  fail(await s.bridge('report', previewReport(p.d)), 403, 'permission/denied');
  fail(await s.web('apply', s.applyBody(p.view)), 403, 'permission/denied');
  fail(await s.web('prepare', s.prepareBody({ instanceId: x.id })), 403, 'permission/denied');
  const v = await s.view(p.prepared.runId);
  assert.equal(v.state, 'previewed');
  assert.deepEqual(v.derived, { authority: 'revoked', approvable: false, reason: 'revoked' });
  assert.deepEqual((await s.status({ instanceId: s.id })).available, { recipes: [] });
});

/** Applies a new host policy revision, optionally with a new membership (grant) epoch. */
function renewPolicy(f, grantEpoch) {
  const { db } = f.store, row = db.prepare('SELECT body FROM platform_control_policies WHERE host_id=? ORDER BY revision DESC LIMIT 1').get(f.hostId);
  const policy = JSON.parse(row.body), revision = policy.policyRevision + 1;
  if (grantEpoch) {
    policy.members = policy.members.map(m => ({ ...m, membershipEpoch: grantEpoch }));
    db.prepare("UPDATE platform_control_members SET entity=json_set(entity,'$.membershipEpoch',?) WHERE host_id=?").run(grantEpoch, f.hostId);
  }
  db.prepare("UPDATE platform_control_hosts SET entity=json_set(entity,'$.appliedRevision',?,'$.desiredRevision',?) WHERE host_id=?").run(revision, revision, f.hostId);
  db.prepare('INSERT INTO platform_control_policies(host_id,revision,body) VALUES (?,?,?)').run(f.hostId, revision, platformCanonicalJson({ ...policy, policyRevision: revision }));
}

test('routine policy renewal keeps preview, approval, execute and cancel valid; a grant epoch change ends them', async t => {
  const s = await setup(t);
  const p = await s.previewed();
  const { id: other } = await s.save('instance', { ...s.instance, workspaceId: 'w2', preferred: false });
  const b = await s.previewed({ instanceId: other });
  ok(await s.web('apply', s.applyBody(b.view)));
  let x = await s.deliver();
  while (x.runId !== b.d.runId) x = await s.deliver(x.nextCursor);
  assert.equal(x.phase, 'execute');
  assert.equal(Object.hasOwn(x.approval, 'policyRevision'), false);
  ok(await s.bridge('report', journalReport(x, 1)));

  renewPolicy(s.f);
  // The pending execute delivery, the preview and the approval all survive the new policy revision.
  assert.equal(ok(await s.bridge('report', journalReport(x, 2))).control, 'continue');
  const applied = ok(await s.web('apply', s.applyBody(await s.view(p.prepared.runId))));
  assert.equal(Object.hasOwn(applied.approval, 'policyRevision'), false);
  const first = await s.deliver(), second = await s.deliver(first.nextCursor);
  const byRun = Object.fromEntries([first, second].map(d => [d.runId, d]));
  assert.ok([first, second].every(d => d.phase === 'execute' && d.policyRevision === 2));
  assert.equal(ok(await s.bridge('report', journalReport(byRun[p.prepared.runId], 1))).control, 'continue');
  assert.equal(ok(await s.bridge('report', journalReport(byRun[x.runId], 3))).control, 'continue');
  renewPolicy(s.f);
  ok(await s.web('cancel', { operationId: op(), runId: x.runId }));
  let c = await s.deliver();
  while (c.runId !== x.runId) c = await s.deliver(c.nextCursor);
  assert.equal(c.phase, 'cancel');
  assert.equal(c.policyRevision, 3);
  assert.equal(ok(await s.bridge('report', journalReport(c, 4, 'rolling-back'))).control, 'cancel');

  // A new grant epoch is a new authority: the host binding no longer holds and the approvals never execute again.
  renewPolicy(s.f, 2);
  fail(await s.bridge('report', journalReport(c, 5, 'rolling-back')), 403, 'permission/denied');
  assert.deepEqual(ok(await s.bridge('plan', {})).items, []);
  assert.equal((await s.view(p.prepared.runId)).derived.authority, 'revoked');
  await s.save('host', { ...s.host, maxParallel: 3 }, 1);
  // Rebound: no execute for the old approval, but cancelling still reaches the host under the new epochs.
  const c2 = await s.deliver();
  assert.equal(c2.runId, x.runId);
  assert.equal(c2.phase, 'cancel');
  assert.ok(c2.grantEpoch === 2 && c2.approval.grantEpoch === 1 && c2.nextCursor === undefined);
  assert.equal(ok(await s.bridge('report', journalReport(c2, 5, 'rolled-back', 'rolled-back'))).control, 'stop');
  assert.equal((await s.view(x.runId)).state, 'rolled-back');
  const started = await s.view(p.prepared.runId);
  assert.equal(started.state, 'running');
  assert.equal(started.derived.authority, 'active');
  assert.equal(started.derived.reason, 'environment-changed');
  assert.deepEqual(ok(await s.bridge('plan', {})).items, []);
  ok(await s.web('cancel', { operationId: op(), runId: p.prepared.runId }));
  const c3 = await s.deliver();
  assert.equal(c3.phase, 'cancel');
  assert.equal(ok(await s.bridge('report', journalReport(c3, 2, 'cancelled', 'cancelled'))).control, 'stop');
  ok(await s.web('prepare', s.prepareBody()), 200);
});

test('a configuration change stops a started run: no execute, stop on report, paused stays open, cancel reclaims', async t => {
  const s = await setup(t);
  const x = await s.executing();
  ok(await s.bridge('report', journalReport(x.d, 1)));
  await s.save('host', { ...s.host, maxParallel: 3 }, 1);
  assert.deepEqual(ok(await s.bridge('plan', {})).items, []);
  assert.equal(ok(await s.bridge('report', journalReport(x.d, 2))).control, 'stop');
  assert.equal(ok(await s.bridge('report', journalReport(x.d, 3, 'paused'))).control, 'stop');
  const v = await s.view(x.d.runId);
  assert.equal(v.state, 'paused');
  assert.equal(v.derived.reason, 'environment-changed');
  fail(await s.web('prepare', s.prepareBody()), 409, 'revision/conflict');
  ok(await s.web('cancel', { operationId: op(), runId: x.d.runId }));
  const c = await s.deliver();
  assert.equal(c.phase, 'cancel');
  assert.equal(c.config.environmentRevision, x.d.config.environmentRevision, 'cancel carries the approved snapshot');
  assert.equal(ok(await s.bridge('report', journalReport(c, 4, 'rolled-back', 'rolled-back'))).control, 'stop');
});

test('resume after a login or manual step is counted, idempotent and carried by execute only', async t => {
  const s = await setup(t);
  const x = await s.executing();
  assert.equal(x.d.resume, undefined);
  const resume = { operationId: op(), runId: x.d.runId };
  fail(await s.web('resume', resume), 409, 'revision/conflict');
  ok(await s.bridge('report', journalReport(x.d, 1, 'waiting-login', 'waiting-login')));
  const first = ok(await s.web('resume', { ...resume, operationId: op() }));
  assert.deepEqual(first, { runId: x.d.runId, state: 'waiting-login', resume: 1 });
  const body = { operationId: op(), runId: x.d.runId }, second = ok(await s.web('resume', body));
  assert.equal(second.resume, 2);
  assert.deepEqual(ok(await s.web('resume', body)), second, 'replay does not count twice');
  fail(await s.web('resume', { operationId: op(), runId: 'es_' + 'f'.repeat(32) }), 403, 'permission/denied');
  assert.equal((await s.view(x.d.runId)).resume, 2);
  const d = await s.deliver();
  assert.equal(d.phase, 'execute');
  assert.equal(d.resume, 2);
  ok(await s.bridge('report', journalReport(d, 2, 'waiting-manual', 'waiting-manual')));
  assert.equal(ok(await s.web('resume', { operationId: op(), runId: x.d.runId })).resume, 3);
  ok(await s.bridge('report', journalReport(d, 3, 'running')));
  fail(await s.web('resume', { operationId: op(), runId: x.d.runId }), 409, 'revision/conflict');
  ok(await s.web('cancel', { operationId: op(), runId: x.d.runId }));
  const c = await s.deliver();
  assert.equal(c.phase, 'cancel');
  assert.equal(c.resume, undefined);
});

test('a grant epoch change after preview supersedes the unapproved run', async t => {
  const s = await setup(t);
  const p = await s.previewed();
  renewPolicy(s.f, 2);
  fail(await s.web('apply', s.applyBody(p.view)), 403, 'permission/denied');
  // Re-binding the host is a configuration change: the old preview is superseded, a new prepare is required.
  await s.save('host', { ...s.host, maxParallel: 3 }, 1);
  fail(await s.web('apply', s.applyBody(p.view)), 409, 'revision/conflict');
  assert.equal((await s.view(p.prepared.runId)).state, 'superseded');
  const again = await s.previewed();
  ok(await s.web('apply', s.applyBody(again.view)));
});

test('P2-era databases gain the setup table in place, and the tracked older build still opens them', async t => {
  const s = await setup(t);
  const p = await s.previewed();
  const { f } = s;
  f.close();
  const db = new DatabaseSync(f.dbPath);
  db.exec('DROP INDEX environment_setup_active; DROP INDEX environment_setup_host; DROP TABLE platform_environment_setup_runs');
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 24);
  db.close();
  f.reopen();
  assert.equal(f.store.db.prepare('PRAGMA user_version').get().user_version, 24);
  assert.equal(f.store.db.prepare('SELECT count(*) n FROM platform_environment_setup_runs').get().n, 0);
  assert.equal(f.store.db.prepare('SELECT count(*) n FROM platform_environment_instances').get().n, 1);
  assert.deepEqual((await s.status()).items, []);
  const kept = ok(await s.web('prepare', s.prepareBody()));
  // Older program: opens the same files, ignores setup runs; after upgrading again the run needs a fresh preview.
  const lib = await preSetupGateway(t);
  if (!lib) return t.skip('pre-setup build not in this clone');
  f.reopen(lib);
  assert.equal((await s.env('list', {})).status, 200);
  assert.equal((await s.web('status', {})).status, 404);
  f.reopen();
  const v = await s.view(kept.runId);
  assert.equal(v.state, 'awaiting-preview');
  assert.notEqual(p.prepared.runId, kept.runId);
});

async function renderPage() {
  const { PlatformWeb, platformWebSession } = await import('../src/platform-web.ts');
  const { safeHeaders } = await import('../src/platform-http-wire.ts');
  const token = Buffer.alloc(32, 1).toString('base64url'), headersDistinct = { cookie: [`__Host-cetus-platform=${token}`] };
  const account = { accountId: 'acc_demo', displayName: 'Demo', username: 'demo', status: 'active', role: 'user', createdAt: 1 };
  const store = { transaction: fn => fn(1), db: { prepare: () => ({ all: () => [], get: () => account }) } };
  const web = new PlatformWeb(store, { webPrincipal: () => ({ account, loginSessionId: 'ls_demo' }) },
    { consolePhones: () => [], consoleHosts: () => [] }, { list: () => ({ items: [], nextCursor: null }) }, undefined, {}, {});
  const headers = {};
  const res = { headers, status: 404, body: '', hasHeader: k => k in headers, getHeader: k => headers[k], setHeader(k, v) { headers[k] = v; },
    writeHead(status, extra) { this.status = status; Object.assign(headers, extra); }, end(body) { this.body = body ?? ''; } };
  safeHeaders(res);
  await web.handle({ method: 'GET', headersDistinct }, res, '/me/environments');
  return { status: res.status, body: res.body, headers, csrf: platformWebSession({ headersDistinct }).csrf };
}

test('console page carries the setup section and paths', async () => {
  const page = await renderPage();
  assert.equal(page.status, 200);
  for (const path of [paths.prepare, paths.apply, paths.status, paths.cancel, paths.resume]) assert.ok(page.body.includes(path), path);
  assert.match(page.body, /已完成登录，继续/);
  assert.match(page.body, /已完成登记或人工步骤，继续/);
  assert.ok(!page.body.includes(paths.plan) && !page.body.includes(paths.report));
  assert.match(page.body, /初始化/);
  assert.ok(page.body.includes(H) && page.body.includes(CAP_ENVIRONMENT_SETUP_V1));
});

test('console setup flow: plan, preview, per-risk confirmation and cancel over the me API only', async t => {
  const { createRequire } = await import('node:module');
  const { parseEnvironmentSetupRequest, buildSetupRecipe } = await import('@dsh-mobile/protocol');
  const { chromium } = createRequire(new URL('../../bot-runtime/package.json', import.meta.url))('playwright-core');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const origin = 'https://console.example.test', page = await browser.newPage();
  page.setDefaultTimeout(3500);
  const hostId = 'h_' + 'a'.repeat(32), templateId = 'et_' + 'b'.repeat(32), instanceId = 'ei_' + 'c'.repeat(32), runId = 'es_' + 'd'.repeat(32);
  const template = { templateId, revision: 1, projectId: 'demo', versionFamily: '4.5.x', platforms: ['darwin'], requirements: { inspect: [], test: [], deliver: [] } };
  const host = { hostId, revision: 1, platform: 'darwin', arch: 'arm64', roots: [{ ref: 'r', path: '/mock drive/private' }], worktreeRootRef: 'r', maxParallel: 1, maxWriters: 1 };
  const instance = { instanceId, revision: 1, hostId, templateId, projectId: 'demo', workspaceId: 'w1', repoKey: 'e'.repeat(64), rootRef: 'r', runtime: 'native', preferred: true };
  const request = { recipeId: 'uv-python311-darwin', scope: 'test', target: { relativePath: 'demo' } };
  const recipe = buildSetupRecipe({ template, host, instance, environmentRevision: 3 }, request);
  const run = { runId, instanceId, hostId, state: 'previewed', createdAt: 1, updatedAt: 1, environmentRevision: 3, request, recipeDigest: 'f'.repeat(64), recipe,
    preview: { observedAt: Date.now(), previewedAt: Date.now(), expiresAt: Date.now() + 600_000, previewDigest: '1'.repeat(64), steps: SETUP_STEP_IDS.map(stepId => ({ stepId, status: 'absent' })),
      risks: ['staged-tool'], disk: 'sufficient', executor: 'enabled', acknowledgements: [...acks, 'staged-tool'], blocking: [] },
    derived: { authority: 'active', approvable: true } };
  const calls = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/me/environments') return route.fulfill(await renderPage());
    const data = url.pathname.startsWith('/api/') ? req.postDataJSON() : null;
    if (url.pathname === envPaths.list) return route.fulfill({ headers: { [ENVIRONMENT_HEADER]: CAP_ENVIRONMENTS_V1 }, json: { items: [
      { kind: 'candidate', value: { hostId } }, { kind: 'template', value: template }, { kind: 'host', value: host },
      { kind: 'instance', value: instance, environmentRevision: 3, stale: true, readiness: { inspect: 'unknown', test: 'unknown', deliver: 'unknown', overall: 'unknown' } }] } });
    if (!url.pathname.startsWith('/api/v1/me/resources/environments/setup/')) return route.abort();
    calls.push({ path: url.pathname, headers: req.headers(), data, body: req.postData() });
    const headers = { [H]: CAP_ENVIRONMENT_SETUP_V1 };
    if (url.pathname === paths.status) return route.fulfill({ headers, json: { items: [run], available: { environmentRevision: 3, recipes: [{ recipeId: request.recipeId, scopes: ['inspect', 'test'] }] } } });
    if (url.pathname === paths.apply) {
      run.state = 'approved';
      run.derived.approvable = false;
      run.approval = { approvalId: 'ea_' + 'a'.repeat(32), approvedAt: Date.now(), expiresAt: Date.now() + data.ttlMs, acknowledgements: data.acknowledgements };
      return route.fulfill({ headers, json: { runId, state: run.state, approval: { ...run.approval, accountId: 'acc_demo', hostId,
        runId, recipeDigest: data.recipeDigest, previewDigest: data.previewDigest } } });
    }
    assert.equal(url.pathname, paths.cancel);
    run.state = 'cancelled';
    return route.fulfill({ headers, json: { runId, state: run.state } });
  });
  await page.goto(origin + '/me/environments');
  await page.getByRole('button', { name: '项目', exact: true }).click();
  await page.getByRole('button', { name: '初始化', exact: true }).click();
  await page.getByText('确认并执行').waitFor();
  await page.locator('summary').filter({ hasText: '计划详情' }).click();
  const text = await page.locator('main').innerText();
  for (const word of ['计划详情', '回退边界', '需要网络访问（需确认）', '使用暂存工具（需确认）', '主机预览', '将创建']) assert.ok(text.includes(word), word);
  assert.doesNotMatch(text, /mock drive/);
  await page.getByRole('button', { name: '确认并执行' }).click();
  assert.match(await page.locator('#environment-status').innerText(), /逐项确认/);
  for (const box of await page.locator('[name="ack"]').all()) await box.check();
  await page.locator('[name="ttl"]').selectOption('1800000');
  await page.getByRole('button', { name: '确认并执行' }).click();
  await page.getByText(/已确认，等待主机执行/).waitFor();
  await page.getByRole('button', { name: '取消初始化' }).click();
  assert.equal(calls.filter(c => c.path === paths.cancel).length, 0);
  await page.getByRole('button', { name: '确认取消初始化' }).click();
  await page.getByText(/已提交取消/).waitFor();
  const writes = calls.filter(c => c.path !== paths.status);
  assert.deepEqual(writes.map(c => c.path), [paths.apply, paths.cancel]);
  assert.deepEqual(writes[0].data.acknowledgements, [...acks, 'staged-tool']);
  assert.equal(writes[0].data.ttlMs, 1_800_000);
  assert.equal(writes[0].data.previewDigest, '1'.repeat(64));
  for (const call of calls) {
    const method = Object.keys(paths).find(k => paths[k] === call.path);
    assert.ok(['prepare', 'apply', 'status', 'cancel', 'resume'].includes(method));
    assert.ok(parseEnvironmentSetupRequest(method, call.data), call.body);
    assert.equal(call.body, platformCanonicalJson(call.data));
    assert.equal(call.headers[H], CAP_ENVIRONMENT_SETUP_V1);
    assert.equal(call.headers['x-cetus-environments'], undefined);
  }
  assert.deepEqual(errors, []);
});
