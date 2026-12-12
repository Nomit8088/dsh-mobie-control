import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { platformCanonicalJson, platformSigningBytes } from '@dsh-mobile/protocol';
import { platformId, sha256 } from '../src/platform-common.ts';
import { PlatformControl } from '../src/platform-control.ts';
import { PlatformResources } from '../src/platform-resources.ts';
import { startPlatform } from '../src/platform-server.ts';
import { PlatformSigning } from '../src/platform-signing.ts';
import { PlatformStore } from '../src/platform-store.ts';
import { removePushSchema } from './push-schema-fixture.mjs';

const origin = 'https://resources.fixture.example.com';
const hostId = `h_${'3'.repeat(32)}`;
const secondHost = `h_${'4'.repeat(32)}`;
const hostKey = generateKeyPairSync('ed25519');
const publicKey = hostKey.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');
const admin = platformId('acc_');
const accountId = platformId('acc_');
const registration = () => ({ resourceId: platformId('res_'), resourceType: 'collection', displayName: 'Library', reportRevision: 1, status: 'online' });
const intent = (resourceId, granted, expectedRevision) => ({ hostId, resourceId, accountId, granted, expectedRevision, operationId: platformId('op_') });
const ackFor = (op, status) => ({ operationId: op.operationId, resourceId: op.resourceId, accountId: op.accountId, revision: op.revision, granted: op.granted, status });

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'cetus-platform-resources-'));
  const options = { dbPath: join(root, 'platform', 'platform.sqlite'), witnessPath: join(root, 'witness.sqlite'), origin };
  const store = new PlatformStore({ ...options, initialize: true });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const control = new PlatformControl(store);
  store.transaction(now => {
    const add = store.db.prepare(`INSERT INTO platform_users(account_id,username,display_name,role,status,account_epoch,password_hash,created_at,updated_at)
      VALUES(?,?,?,?,'active',1,'fixture',?,?)`);
    for (const [id, role] of [[admin, 'admin'], [accountId, 'user']]) add.run(id,role,role,role,now,now);
  });
  for (const id of [hostId,secondHost]) {
    control.registerHost({ hostId: id, publicKey, displayName: 'Host', description: 'Test', osVersion: 'Test', dshVersion: 'Test', bridgeVersion: 'Test' });
  }
  const approve = id => control.submit(admin, { type: 'instance.approval.set', expectedRevision: 0, operationId: platformId('op_'), payload: { hostId: id, approved: true } });
  return { options, store, control, approve, resources: new PlatformResources(store,control) };
}

test('resource-only accounts use exact committed ACKs and distinct registrations across disconnect and removal', t => {
  const { store, control, approve, resources } = fixture(t);
  const r = registration();
  assert.throws(() => resources.report(hostId,r), /permission\/denied/);
  approve(hostId); approve(secondHost);
  assert.equal(resources.emptyReportTime(admin,hostId), null);
  const empty = resources.report(hostId, { resources: [] });
  assert.equal(resources.emptyReportTime(admin,hostId), empty.reportedAt);
  resources.report(hostId,r);
  assert.throws(() => resources.report(hostId, { resources: [] }), /revision\/conflict/);
  resources.report(secondHost,r);
  const op = intent(r.resourceId,true,0);
  assert.throws(() => resources.setGrant(accountId,op), /permission\/denied/);
  assert.deepEqual(control.instances(accountId), []);
  const pending = resources.setGrant(admin,op);
  assert.equal(pending.state,'pending');
  assert.deepEqual(resources.setGrant(admin,op),pending);
  assert.throws(() => resources.setGrant(admin,{ ...op, granted: false }), /operation\/conflict/);
  assert.throws(() => resources.setGrant(admin,intent(r.resourceId,true,0)), /revision\/conflict/);
  const applied = ackFor(pending,'applied');
  assert.throws(() => resources.ack(hostId,applied), /resource\/not-found/);
  assert.deepEqual(resources.poll(secondHost), { operations: [] });
  assert.deepEqual(resources.poll(hostId).operations, [{ ...op, revision: 1 }]);
  assert.throws(() => resources.ack(secondHost,applied), /operation\/conflict/);
  assert.throws(() => resources.ack(hostId,{ ...applied, granted: false }), /operation\/conflict/);
  resources.ack(hostId,{ ...applied, status: 'unknown' });
  assert.deepEqual(resources.poll(hostId).operations, []);
  const original = resources.ack(hostId,applied);
  assert.deepEqual(resources.ack(hostId,applied),original);
  assert.deepEqual(resources.setGrant(admin,op),original);
  assert.throws(() => resources.ack(hostId,{ ...applied, status: 'failed' }), /operation\/conflict/);
  assert.deepEqual(control.instances(accountId), []);
  assert.deepEqual(resources.list(admin,{hostId:secondHost})[0].grants, []);
  assert.throws(() => resources.list(accountId,{accountId:admin}), /permission\/denied/);
  resources.report(hostId,{ ...r, reportRevision: 2, status: 'offline' });
  assert.equal(resources.list(accountId)[0].grants[0].applied,true);
  assert.equal(resources.list(accountId)[0].status,'offline');
  const reconnect = { ...r, reportRevision: 3, displayName: 'Renamed' };
  resources.report(hostId,reconnect);
  control.noteHostContact(hostId,store.trustedNow());
  assert.equal(resources.list(accountId)[0].status,'online');
  assert.throws(() => resources.report(hostId,r), /revision\/conflict/);
  const revoke = resources.setGrant(admin,intent(r.resourceId,false,1));
  resources.poll(hostId);
  resources.ack(hostId,ackFor(revoke,'failed'));
  assert.equal(resources.list(accountId)[0].grants[0].applied,true);
  const secondRevoke = resources.setGrant(admin,intent(r.resourceId,false,2));
  resources.poll(hostId);
  resources.ack(hostId,ackFor(secondRevoke,'applied'));
  assert.deepEqual(resources.list(accountId),[]);
  const last = resources.setGrant(admin,intent(r.resourceId,true,3));
  resources.poll(hostId);
  resources.report(hostId,{ ...r, reportRevision: 4, status: 'removed' });
  assert.throws(() => resources.ack(hostId,ackFor(last,'applied')), /operation\/conflict/);
  assert.equal(resources.operation(admin,last.operationId).state,'removed');
  assert.deepEqual(resources.operation(admin,op.operationId),original);
  assert.deepEqual(resources.list(accountId),[]);
  assert.throws(() => resources.report(hostId,{ ...r, reportRevision: 5 }), /revision\/conflict/);
  const replacement = registration();
  resources.report(hostId,replacement);
  assert.deepEqual(resources.list(admin,{hostId}).find(resource => resource.resourceId === replacement.resourceId).grants,[]);
});

test('schema 4 upgrades to an empty resource catalog while keeping registered hosts', t => {
  const { store,options } = fixture(t);
  removePushSchema(store.db);
  store.db.exec(`DROP TABLE platform_overlay_outbox; DROP TABLE platform_overlay_nodes; ALTER TABLE platform_control_hosts DROP COLUMN display_alias; ALTER TABLE platform_control_phones DROP COLUMN display_alias;
    DROP TABLE platform_resource_empty_reports; DROP TABLE platform_resource_operations; DROP TABLE platform_resource_grants; DROP TABLE platform_resource_registrations; PRAGMA user_version=4`);
  const migrated = new PlatformStore(options);
  try {
    assert.equal(migrated.db.prepare('PRAGMA user_version').get().user_version, 24);
    assert.equal(migrated.db.prepare('SELECT COUNT(*) n FROM platform_resource_registrations').get().n,0);
    assert.equal(migrated.db.prepare('SELECT COUNT(*) n FROM platform_control_hosts').get().n,2);
  } finally { migrated.close(); }
});

test('resource report validates the approved host, body-bound proof and one-time challenge', async t => {
  const { options,store,approve,resources } = fixture(t);
  const signingKey = generateKeyPairSync('ed25519').privateKey.export({format:'pem',type:'pkcs8'});
  new PlatformSigning(store,signingKey).initialize();
  const live = await startPlatform({ ...options, port: 0, signingKey });
  try {
    const post = (path, body, headers = {}) => new Promise((resolve,reject) => {
      const req = request({ host:'127.0.0.1', port:live.port, path, method:'POST', headers:{ Host:new URL(origin).host, 'Content-Type':'application/json', ...headers } },res => {
        const chunks = []; res.on('data',chunk => chunks.push(chunk));
        res.on('end',() => resolve({status:res.statusCode, body:JSON.parse(Buffer.concat(chunks))}));
      });
      req.on('error',reject); req.end(platformCanonicalJson(body));
    });
    const r = registration();
    const path = '/api/v1/bridge/resources/report';
    const context = {hostId,publicKey:null,deviceId:null,registrationId:null};
    const challengeBody = {...context,path,bodyDigest:sha256(platformCanonicalJson(r))};
    const challenges = '/api/v1/auth/challenges';
    assert.equal((await post(challenges,challengeBody)).body.error,'auth/invalid');
    approve(hostId);
    assert.ok((await post(challenges,challengeBody,{Cookie:'bad=1'})).status >= 400);
    const {body:challenge,status} = await post(challenges,challengeBody);
    assert.equal(status,201);
    const kid = sha256(Buffer.from(publicKey,'base64url'));
    const unsigned = { schemaVersion:1,purpose:'host-proof',issuer:hostId,audience:challenge.audience,kid,payload:{schemaVersion:1,keyFingerprint:kid,challenge} };
    const signature = sign(null,platformSigningBytes(unsigned),hostKey.privateKey).toString('base64url');
    const header = obj => Buffer.from(platformCanonicalJson(obj)).toString('base64url');
    const headers = {'x-platform-proof':header({...unsigned,signature}),'x-platform-identity':header(context)};
    assert.equal((await post(path,{...r,status:'removed'},headers)).body.error,'auth/invalid');
    assert.equal((await post(path,r,headers)).status,200);
    assert.equal((await post(path,r,headers)).body.error,'auth/replay');
    assert.equal(resources.list(admin,{hostId})[0].resourceId,r.resourceId);
  } finally { await live.close(); }
});
