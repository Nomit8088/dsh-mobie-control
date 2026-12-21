// Shared isolated HTTPS Gateway fixture: temporary SQLite, keys, TLS certificate and random port.
import assert from 'node:assert/strict';
import { generate } from 'selfsigned';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BOT_NODE_IDENTITY_HEADER, BOT_NODE_PROOF_HEADER, CAP_RESOURCES_V1, PLATFORM_BOT_NODE_CHALLENGES_PATH,
  SKILL_MAX_CHUNK_BYTES, botNodeHttpProofSigningBytes, isSkillStatus, platformCanonicalJson, platformSigningBytes,
  DEFAULT_BOT_ACCOUNT_PERMISSIONS, DEFAULT_BOT_ACCOUNT_QUOTAS, parseBotNodePolicySnapshot, parseHostPolicySnapshot,
  verifySkillDelivery, verifySkillRelease,
} from '@dsh-mobile/protocol';
import { PlatformApi } from '../src/platform-api.ts';
import { PlatformHttpError, platformId, sha256 } from '../src/platform-common.ts';
import { platformServices } from '../src/platform-server.ts';
import { PlatformSigning, verifyEd25519 } from '../src/platform-signing.ts';
import { PlatformStore } from '../src/platform-store.ts';
import { packSkillBundle, verifySkillBundle } from '../src/skill-bundle.ts';

export const hostname = 'skills.fixture.example.com';
export const origin = `https://${hostname}`;
export const cap = 'x-cetus-resources';
export const operationId = () => `operation_${randomBytes(16).toString('hex')}`;
const encode = value => Buffer.from(platformCanonicalJson(value)).toString('base64url');
export const path = (channel, method) => `/api/v1/${channel}/resources/skills/${method}`;
export function key() {
  const pair = generateKeyPairSync('ed25519');
  const raw = pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  return { privateKey: pair.privateKey, publicKey: raw.toString('base64url'), fingerprint: sha256(raw) };
}

const currentProgram = { PlatformApi, PlatformSigning, PlatformStore, platformServices };

/**
 * `program` swaps in another Gateway build with the same module shape, e.g. an older tracked `lib` for
 * mixed-version and rollback drills. `reopen(program)` closes the store and opens the same files again.
 */
export async function fixture(t, withNode = false, { program = currentProgram, skillLibrary = false, environment = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cetus-skill-https-'));
  const dbPath = join(root, 'data/platform.sqlite'), witnessPath = join(root, 'witness.sqlite');
  let store = new program.PlatformStore({ origin, dbPath, witnessPath, initialize: true });
  let open = true;
  let server;
  t.after(async () => {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    if (open) store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const pemKey = key().privateKey.export({ type: 'pkcs8', format: 'pem' });
  let signing = new program.PlatformSigning(store, pemKey);
  signing.initialize();
  let { auth, control } = program.platformServices(store, undefined, signing);
  // Personal library mode is a constructor option; older programs are always built without it.
  const library = skillLibrary ? [undefined, undefined, undefined, undefined, undefined, { skillLibrary: true }] : [];
  let api = new program.PlatformApi(store, auth, control, signing, ...library);
  const accountId = platformId('acc_'), hostId = `h_${'1'.repeat(32)}`, deviceId = `d_${'2'.repeat(32)}`;
  const hosts = new Map([[hostId, key()], [`h_${'3'.repeat(32)}`, key()]]);
  const targets = [...hosts.keys()].map(targetId => ({ targetKind: 'host', targetId, accountId }));
  const nodeId = `bn_${'4'.repeat(32)}`, node = key(), adminId = platformId('acc_');
  const nodeTarget = { targetKind: 'node', targetId: nodeId, accountId, botId: 'demo', spaceId: `space_${'5'.repeat(32)}` };
  const phone = key(), appLogin = platformId('ls_');
  const token = () => randomBytes(32).toString('base64url');
  const webToken = token(), appToken = token();
  const { db } = store;
  store.transaction(now => {
    db.prepare(`INSERT INTO platform_users VALUES (?,'fixture','Fixture','admin','active',1,1,'fixture',?,?)`).run(accountId, now, now);
    const login = db.prepare('INSERT INTO platform_login_sessions VALUES (?,?,?,?,?,?,1,?,?,?,?,NULL)');
    login.run(appLogin, accountId, 'app', phone.fingerprint, sha256(appToken), sha256(token()), now, now, now + 600000, now + 700000);
    db.prepare(`INSERT INTO platform_users VALUES (?,'manager','Manager','admin','active',1,1,'fixture',?,?)`).run(adminId, now, now);
    login.run(platformId('ls_'), adminId, 'web', null, sha256(webToken), null, now, now, now + 600000, now + 700000);
    db.prepare('INSERT INTO platform_login_devices VALUES (?,?,?,?)').run(appLogin, deviceId, phone.publicKey, phone.fingerprint);
    for (const [hostId, host] of hosts) {
      const registered = control.registerHost({ hostId, publicKey: host.publicKey, displayName: 'Fixture', description: 'Fixture host',
        osVersion: 'fixture', dshVersion: 'fixture', bridgeVersion: 'fixture' });
      db.prepare('UPDATE platform_control_hosts SET entity=? WHERE host_id=?').run(platformCanonicalJson({ ...registered,
        approval: 'approved', mode: 'exclusive', exclusiveOwnerAccountId: accountId, desiredRevision: 1, appliedRevision: 1,
        policyIssuedAt: now, policyExpiresAt: now + 600000 }), hostId);
      db.prepare('INSERT INTO platform_fixed_claims VALUES (?,?,?,?,?,1)').run(sha256(hostId), hostId, accountId, hostId, accountId);
      const snapshot = parseHostPolicySnapshot({ schemaVersion: 1, hostId, policyRevision: 1, mode: 'exclusive', hostEpoch: 1,
        hostStatus: 'enabled', hostApproval: 'approved', exclusiveOwnerAccountId: accountId, issuedAt: now, expiresAt: now + 600000,
        members: [{ accountId, status: 'enabled', membershipEpoch: 1 }], phoneGrants: [], subjectEpochs: [],
        revokedLoginSessions: [], fixedOwnerDomainId: sha256(hostId) });
      assert.ok(snapshot);
      db.prepare('INSERT INTO platform_control_policies(host_id,revision,body) VALUES (?,1,?)').run(hostId, platformCanonicalJson(snapshot));
      db.prepare('INSERT INTO platform_control_members VALUES (?,?,?)').run(hostId, accountId, JSON.stringify({ status: 'enabled', membershipEpoch: 1 }));
    }
  });
  const { registrationId } = control.registerPhone(accountId, { deviceId, publicKey: phone.publicKey });
  control.submit(accountId, { type: 'registration.approval.set', payload: { registrationId, approved: true }, operationId: platformId('op_'), expectedRevision: 0 });

  if (withNode) store.transaction(now => {
    db.prepare(`INSERT INTO platform_bot_nodes(node_id,public_key,key_fingerprint,transport,endpoint,display_name,approval,status,
      node_epoch,runtime_version,created_at,updated_at,desired_revision,applied_revision,policy_expires_at)
      VALUES (?,?,?,'public-wss','wss://example.com','node','approved','enabled',1,'test',?,?,1,1,?)`)
      .run(nodeId, node.publicKey, node.fingerprint, now, now, now + 600000);
    const permissions = DEFAULT_BOT_ACCOUNT_PERMISSIONS, quotas = DEFAULT_BOT_ACCOUNT_QUOTAS;
    const snapshot = parseBotNodePolicySnapshot({ schemaVersion: 1, nodeId, policyRevision: 1, nodeEpoch: 1, nodeStatus: 'enabled',
      nodeApproval: 'approved', issuedAt: now, expiresAt: now + 600000, subjectEpochs: [], revokedLoginSessions: [],
      bots: [{ botId: 'demo', status: 'enabled', definitionRevision: 1, allowedModels: [], capabilityPacks: [] }],
      grants: [{ botId: 'demo', accountId, role: 'user', status: 'enabled', grantEpoch: 1 }],
      accountPolicies: [{ accountId, status: 'enabled', permissions, allowedModels: [], defaultModel: null, quotas, policyRevision: 1 }] });
    assert.ok(snapshot);
    db.prepare('INSERT INTO platform_bot_node_policies(node_id,revision,body) VALUES (?,1,?)').run(nodeId, platformCanonicalJson(snapshot));
    db.prepare(`INSERT INTO platform_bot_account_policies VALUES (?,?,'enabled',1,1,?,'[]',NULL,?,1,1)`)
      .run(accountId, nodeId, platformCanonicalJson(permissions), platformCanonicalJson(quotas));
    db.prepare(`INSERT INTO platform_bot_personal_items VALUES (?,'demo',?,'bot','icon','op','ready',1,1,1,1)`).run(nodeId, accountId);
    db.prepare(`INSERT INTO platform_bot_registrations VALUES (?,'demo','bot','',NULL,'{}','[]','enabled',1,1,1)`).run(nodeId);
    db.prepare(`INSERT INTO platform_bot_grants VALUES (?,'demo',?,'user','enabled',1,1,?,1)`).run(nodeId, accountId, accountId);
  });
  // Allow for a VM clock correction between issuance and the first TLS handshake.
  const tls = await generate([{ name: 'commonName', value: hostname }], {
    keySize: 2048, algorithm: 'sha256', notBeforeDate: new Date(Date.now() - 60_000),
    notAfterDate: new Date(Date.now() + 86_400_000),
    extensions: [{ name: 'subjectAltName', altNames: [{ type: 2, value: hostname }] }],
  });
  const cert = Buffer.from(tls.cert);
  server = createServer({ cert, key: tls.private }, (req, res) => {
    api.handle(req, res, req.url).catch(error => {
      // Duck-typed so that an older Gateway build's error class maps the same way.
      res.writeHead(error instanceof PlatformHttpError || Number.isInteger(error?.status) ? error.status : 500);
      res.end(JSON.stringify({ error: error.code ?? error.message }));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const post = (url, body, headers = {}) => new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', servername: hostname, port: server.address().port, ca: cert, agent: false,
      method: 'POST', path: url, headers: { host: hostname, 'content-type': 'application/json', ...(environment ? {} : { [cap]: CAP_RESOURCES_V1 }), ...headers } }, res => {
      let text = '';
      res.setEncoding('utf8').on('data', chunk => { text += chunk; }).on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject).end(platformCanonicalJson(body));
  });
  const admin = { cookie: `__Host-cetus-platform=${webToken}`, origin,
    'x-csrf-token': Buffer.from(sha256(`cetus-web-csrf-v1:${webToken}`), 'hex').toString('base64url') };
  async function prepare(channel, method, body, targetId = hostId) {
    const app = channel === 'app', signer = app ? phone : hosts.get(targetId);
    const identity = { hostId: app ? null : targetId, deviceId: app ? deviceId : null, registrationId: app ? registrationId : null, publicKey: null };
    const headers = app ? { authorization: `Bearer ${appToken}` } : {};
    const url = path(channel, method);
    const challenge = ok(await post('/api/v1/auth/challenges', { ...identity, path: url, bodyDigest: sha256(platformCanonicalJson(body)) }, headers), 201);
    assert.equal(challenge.purpose, app ? 'app-register' : 'host-control');
    const unsigned = { schemaVersion: 1, purpose: app ? 'app-proof' : 'host-proof', issuer: challenge.issuer, audience: challenge.audience,
      kid: signer.fingerprint, payload: { schemaVersion: 1, keyFingerprint: signer.fingerprint, challenge } };
    const signature = sign(null, platformSigningBytes(unsigned), signer.privateKey).toString('base64url');
    return (extra = {}, payload = body) => post(url, payload, { ...headers, 'x-platform-proof': encode({ ...unsigned, signature }),
      'x-platform-identity': encode(identity), ...extra });
  }
  async function prepareNode(method, body) {
    const url = path('bot-nodes', method), identity = { nodeId, publicKey: null };
    const challenge = ok(await post(PLATFORM_BOT_NODE_CHALLENGES_PATH,
      { ...identity, path: url, bodyDigest: sha256(platformCanonicalJson(body)) }), 201);
    assert.equal(challenge.purpose, 'bot-node-control');
    const unsigned = { schemaVersion: 1, purpose: 'bot-node-http-proof', issuer: nodeId, audience: challenge.audience,
      kid: node.fingerprint, payload: { schemaVersion: 1, keyFingerprint: node.fingerprint, challenge } };
    const signature = sign(null, botNodeHttpProofSigningBytes(unsigned), node.privateKey).toString('base64url');
    return (extra = {}, payload = body) => post(url, payload, { [BOT_NODE_PROOF_HEADER]: encode({ ...unsigned, signature }),
      [BOT_NODE_IDENTITY_HEADER]: encode(identity), ...extra });
  }
  const app = async (method, body) => (await prepare('app', method, body))();
  const endpoint = async (target, method, body) => target.targetKind === 'node'
    ? (await prepareNode(method, body))() : (await prepare('bridge', method, body, target.targetId))();
  const result = { root, dbPath, witnessPath, accountId, hostId, registrationId, post, prepare, admin, control, api, store, signing,
    targets, nodeTarget, prepareNode, app, endpoint, hosts, node, cert, port: server.address().port,
    /** Stop serving and close both SQLite files, e.g. before a paired backup or a restore. */
    close() {
      if (open) store.close();
      open = false;
    },
    reopen(next = currentProgram) {
      result.close();
      store = new next.PlatformStore({ origin, dbPath, witnessPath });
      open = true;
      signing = new next.PlatformSigning(store, pemKey);
      signing.initialize();
      ({ auth, control } = next.platformServices(store, undefined, signing));
      api = new next.PlatformApi(store, auth, control, signing, ...(next === currentProgram ? library : []));
      Object.assign(result, { store, signing, control, api });
    } };
  return result;
}
export function ok(response, status = 200) {
  assert.equal(response.status, status, response.text);
  assert.equal(response.headers[cap], CAP_RESOURCES_V1);
  return JSON.parse(response.text);
}

/** `fields` overrides manifest fields, `files` adds synthetic files. Names are fixtures, never real skills. */
export async function candidate(root, call, ownership, slug = 'sample', fields = {}, files = {}) {
  const dir = join(root, slug);
  mkdirSync(dir);
  if (slug === 'cw-design') {
    mkdirSync(join(dir,'templates'));
    writeFileSync(join(dir,'templates','design.md'),'synthetic design fixture\n'.repeat(1100));
  }
  const metadata = { name: slug, slug, description: 'fixture' };
  writeFileSync(join(dir, 'SKILL.md'), '# Synthetic fixture\n');
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  writeFileSync(join(dir, 'manifest.yaml'), JSON.stringify({ ...metadata, schema: 1, version: '1.0.0', executors: ['bot', 'dsh'],
    platforms: ['darwin', 'windows', 'linux'], requiredConnectors: [], requiresSkills: [], resources: [], modelInvocable: true, ...fields }));
  const bytes = await packSkillBundle(dir);
  const { manifest, manifestDigest, bundleDigest, treeDigest } = verifySkillBundle(bytes);
  const started = ok(await call('begin', { operationId: operationId(), expectedRevision: 0, totalBytes: bytes.length, bundleDigest,
    newSkill: { ...metadata, ...ownership } }));
  const { uploadId } = started;
  for (let offset = 0; offset < bytes.length; offset += started.maxChunkBytes) {
    const part = bytes.subarray(offset,offset + started.maxChunkBytes);
    assert.equal(ok(await call('upload', { operationId: operationId(), uploadId, offset,
      chunk: part.toString('base64url'), chunkDigest: sha256(part) })).nextOffset, offset + part.length);
  }
  const { skillId, candidateId, revision } = ok(await call('candidate', { operationId: operationId(), expectedRevision: started.revision,
    uploadId, manifest, manifestDigest }));
  return { skillId, candidateId, revision, bytes, manifestDigest, bundleDigest, treeDigest };
}
