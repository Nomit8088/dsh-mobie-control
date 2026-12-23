import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  BOT_DSH_CONFIG_ORDINARY_METHODS,
  BOT_DSH_CONFIG_PERSONAL_METHODS,
  DEFAULT_BOT_ACCOUNT_PERMISSIONS,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  PLATFORM_BOT_NODE_DSH_CONFIG_LEASES_PATH,
  PLATFORM_BOT_NODE_DSH_LEASES_PATH,
  checkConfigLeaseMatchesOrdinary,
  parseBotDshConfigLeasePair,
  platformCanonicalJson,
  verifyPlatformSigned,
} from '@dsh-mobile/protocol';
import { PlatformStore } from '../src/platform-store.ts';
import { platformServices } from '../src/platform-server.ts';
import { PlatformSigning, ed25519Fingerprint, verifyEd25519 } from '../src/platform-signing.ts';
import { controlAckResultDigest } from '../src/platform-control-helpers.ts';
import { platformId } from '../src/platform-common.ts';
import { wholeDomainConsent } from '../src/platform-fixed-domain.ts';

const NOW = 1_760_000_000_000;
const origin = 'https://platform.example.com';
const sha256 = v => createHash('sha256').update(v).digest('hex');
const rawKey = key => key.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64url');
const pemKey = pair => pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

test('C03: Gateway paired config leases bind snapshot, bot, route, policy ACK, and block bare leases when mandatory', async t => {
  const root = mkdtempSync(join(tmpdir(), 'cetus-gw-cfg-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let now = NOW;
  const store = new PlatformStore({
    dbPath: join(root, 'authority', 'platform.sqlite'),
    witnessPath: join(root, 'witness', 'witness.sqlite'),
    origin,
    initialize: true,
    clock: { wall: () => now, monotonic: () => now - NOW },
  });
  t.after(() => store.close());

  const signing = new PlatformSigning(store, pemKey(generateKeyPairSync('ed25519')));
  const services = platformServices(store, undefined, signing);
  signing.initialize();
  const keyset = signing.trust.currentKeyset();
  const time = { now, lastTrustedNow: now, trusted: true };

  // Seed admin + owner + outsider users via PlatformAuth
  const { token: adminToken } = services.auth.bootstrap('admin', 'Admin');
  await services.auth.completeCredential(adminToken, 'AdminPass123!', 'test', ['activate']);
  const adminVerified = await services.auth.authenticate('admin', 'AdminPass123!', 'test');
  const adminWeb = services.auth.openWeb(adminVerified);
  const adminPrincipal = adminWeb.principal;
  const adminAccountId = adminPrincipal.account.accountId;
  const owner = services.auth.createAccount(adminPrincipal, { requestId: platformId('op_'), username: 'owner', displayName: 'Owner', role: 'user' });
  const outsider = services.auth.createAccount(adminPrincipal, { requestId: platformId('op_'), username: 'outsider', displayName: 'Outsider', role: 'user' });
  await services.auth.completeCredential(owner.token, 'OwnerPass123!', 'test', ['activate']);
  await services.auth.completeCredential(outsider.token, 'OutsiderPass123!', 'test', ['activate']);
  const ownerId = (await services.auth.authenticate('owner', 'OwnerPass123!', 'test')).account.accountId;
  const outsiderId = (await services.auth.authenticate('outsider', 'OutsiderPass123!', 'test')).account.accountId;

  // Register & approve host with fixed owner + botDshEndpoint
  const hostKey = generateKeyPairSync('ed25519');
  const hostPub = rawKey(hostKey.publicKey);
  const hostId = `h_${ed25519Fingerprint(hostPub).slice(0, 32)}`;
  const domainId = randomBytes(32).toString('hex');
  const pin = Buffer.alloc(32, 7).toString('base64');
  const botDshEndpoint = 'wss://host.tailnet.ts.net:8443/mobile/bot-v1';

  services.control.registerHost({
    hostId, publicKey: hostPub, displayName: 'Host A', description: '',
    osVersion: 'macOS', dshVersion: '0.3.0-rc.4', bridgeVersion: '0.2.0',
    fixedOwnerDomainId: domainId,
    endpoint: { socketUrl: 'wss://100.64.0.10:8443/mobile/v3', tlsSpkiSha256B64: pin },
    botDshEndpoint,
  });

  let hostCursor = 0;
  function ackAllHost() {
    let delivery;
    while ((delivery = services.control.poll(hostId, hostCursor, 1).deliveries[0])) {
      const result = {
        operationId: delivery.operationId,
        controlCursor: delivery.cursor,
        status: 'applied',
        resultRevision: delivery.desiredRevision,
        error: null,
      };
      services.control.ack(hostId, { ...result, resultDigest: controlAckResultDigest(hostId, delivery, result) });
      hostCursor = delivery.cursor;
    }
  }
  services.control.submit(adminAccountId, {
    operationId: platformId('op_'), type: 'instance.approval.set', expectedRevision: 0,
    payload: { hostId, approved: true },
  });
  services.control.claimFixedOwner(adminAccountId, {
    hostId, ownerAccountId: ownerId, domainId, operationId: platformId('op_'), expectedRevision: 1, consent: wholeDomainConsent,
  });
  ackAllHost();
  services.control.submit(adminAccountId, {
    operationId: platformId('op_'), type: 'instance.member.set', expectedRevision: 2,
    payload: { hostId, accountId: ownerId, status: 'enabled' },
  });
  ackAllHost();

  // Register & approve bot node with dshDispatch capability
  const nodeKey = generateKeyPairSync('ed25519');
  const nodePub = rawKey(nodeKey.publicKey);
  const nodeFp = ed25519Fingerprint(nodePub);
  const nodeId = `bn_${randomBytes(16).toString('hex')}`;
  services.bots.registerNode({
    schemaVersion: 1, nodeId, publicKey: nodePub, displayName: 'Node 1',
    transport: 'public-wss', endpoint: 'wss://bots.example.com/bot/v1',
    tlsSpkiSha256B64: null, runtimeVersion: '1.0.0',
  });
  services.bots.approveNode(adminAccountId, { operationId: platformId('op_'), nodeId, approved: true, expectedRevision: 0 });
  services.bots.reportCatalog(nodeId, {
    schemaVersion: 1, reportRevision: 1,
    capabilities: { webSearch: false, webRead: false, browser: false, schedules: false, googleConnector: false, dshDispatch: true },
    models: [],
  }, now);
  services.bots.setAccountBotPolicy(adminAccountId, ownerId, {
    nodeId, expectedRevision: 0, status: 'enabled', canCreate: true, limit: 2,
    allowedModels: [], defaultModel: null,
    permissions: { ...DEFAULT_BOT_ACCOUNT_PERMISSIONS, dshDispatch: true },
    quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
  });

  // Seed two ready personal bots: botOwned (owner) and botOther (outsider)
  const botOwned = 'bot_owned_1';
  const botOther = 'bot_other_2';
  const seedBot = (botId, ownerAccountId, status = 'enabled') => {
    store.db.prepare(`INSERT INTO platform_bot_registrations VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .run(nodeId, botId, botId, '', null, '["core"]', '[]', status, 1, 1, now);
    store.db.prepare(`INSERT INTO platform_bot_personal_items VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .run(nodeId, botId, ownerAccountId, botId, 'whale:blue', platformId('op_'), 'ready', 1, 1, now, now);
    store.db.prepare(`INSERT INTO platform_bot_grants VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(nodeId, botId, ownerAccountId, 'user', status, 1, 1, adminAccountId, now);
  };
  seedBot(botOwned, ownerId);
  seedBot(botOther, outsiderId);

  // Enable host grant for owner & ACK host policy
  const regId = platformId('reg_');
  services.control.setBotDshGrant(ownerId, { nodeId, hostId, enabled: true, expectedRevision: 0, registrationId: regId });
  ackAllHost();

  // Verify default legacy hostGrants has no configPolicy field
  assert.equal(services.control.botDsh.hostGrants(hostId)[0].configPolicy, undefined);

  // Legacy bare lease works before mandatory policy is turned on
  const bareBefore = services.control.botDsh.lease(nodeId, nodeFp, { accountId: ownerId, hostId, grantEpoch: 1 }, now);
  assert.equal(bareBefore.hostId, hostId);

  // Paired config lease works in optional mode
  const pairPrep = services.control.botDsh.issueConfigLeasePair(nodeId, nodeFp, {
    schemaVersion: 1, accountId: ownerId, botId: botOwned, hostId, grantEpoch: 1,
    route: 'ordinary', requestedCaps: [...BOT_DSH_CONFIG_ORDINARY_METHODS],
  }, now);
  const ordinary = signing.issue({ schemaVersion: 1, purpose: 'bot-dsh-lease', payload: pairPrep.ordinary }, { kind: 'host', hostId });
  const ordDigest = sha256(platformCanonicalJson(ordinary));
  const configLease = signing.issue({ schemaVersion: 1, purpose: 'bot-dsh-config-lease', payload: pairPrep.configFor(ordDigest) }, { kind: 'host', hostId });
  assert.ok(parseBotDshConfigLeasePair({ schemaVersion: 1, lease: ordinary, configLease }));
  assert.equal(checkConfigLeaseMatchesOrdinary(ordinary, configLease, ordDigest), true);
  assert.equal(configLease.payload.enforcementMode, 'optional');
  assert.equal(verifyPlatformSigned(configLease, {
    purpose: 'bot-dsh-config-lease', issuer: store.issuer, audience: { kind: 'host', hostId },
    keyset, time, verify: verifyEd25519,
  }).ok, true);

  // Cross-bot lease denied
  assert.throws(() => services.control.botDsh.issueConfigLeasePair(nodeId, nodeFp, {
    schemaVersion: 1, accountId: ownerId, botId: botOther, hostId, grantEpoch: 1,
    route: 'ordinary', requestedCaps: [...BOT_DSH_CONFIG_ORDINARY_METHODS],
  }, now), e => e.code === 'permission/denied');

  // Enable mandatory config policy -> pending ACK blocks BOTH bare lease AND paired lease until ACK!
  const policySet = services.control.botDsh.setConfigPolicy(adminAccountId, {
    accountId: ownerId, nodeId, hostId, mandatory: true, expectedRevision: 0, expectedGrantRevision: 1,
  });
  assert.deepEqual(policySet, { mandatory: true, revision: 1 });
  assert.throws(() => services.control.botDsh.lease(nodeId, nodeFp, { accountId: ownerId, hostId, grantEpoch: 1 }, now), e => e.code === 'permission/denied');
  assert.throws(() => services.control.botDsh.issueConfigLeasePair(nodeId, nodeFp, {
    schemaVersion: 1, accountId: ownerId, botId: botOwned, hostId, grantEpoch: 1,
    route: 'ordinary', requestedCaps: [...BOT_DSH_CONFIG_ORDINARY_METHODS],
  }, now), e => e.code === 'permission/denied');

  // ACK host policy -> paired lease allowed (mandatory!), bare lease STILL rejected!
  ackAllHost();
  assert.deepEqual(services.control.botDsh.hostGrants(hostId)[0].configPolicy, { mandatory: true, revision: 1 });
  assert.throws(() => services.control.botDsh.lease(nodeId, nodeFp, { accountId: ownerId, hostId, grantEpoch: 1 }, now), e => e.code === 'permission/denied');

  const mandatoryPair = services.control.botDsh.issueConfigLeasePair(nodeId, nodeFp, {
    schemaVersion: 1, accountId: ownerId, botId: botOwned, hostId, grantEpoch: 1,
    route: 'personal', requestedCaps: [...BOT_DSH_CONFIG_PERSONAL_METHODS],
  }, now);
  const ord2 = signing.issue({ schemaVersion: 1, purpose: 'bot-dsh-lease', payload: mandatoryPair.ordinary }, { kind: 'host', hostId });
  const cfg2 = signing.issue({ schemaVersion: 1, purpose: 'bot-dsh-config-lease', payload: mandatoryPair.configFor(sha256(platformCanonicalJson(ord2))) }, { kind: 'host', hostId });
  assert.equal(cfg2.payload.enforcementMode, 'mandatory');
  assert.equal(cfg2.payload.route, 'personal');

  // Revoke grant -> both bare and paired denied immediately
  services.control.botDsh.adminRevoke(adminAccountId, ownerId, nodeId, hostId, 1);
  assert.throws(() => services.control.botDsh.issueConfigLeasePair(nodeId, nodeFp, {
    schemaVersion: 1, accountId: ownerId, botId: botOwned, hostId, grantEpoch: 1,
    route: 'personal', requestedCaps: [...BOT_DSH_CONFIG_PERSONAL_METHODS],
  }, now), e => e.code === 'permission/denied');

  assert.equal(PLATFORM_BOT_NODE_DSH_CONFIG_LEASES_PATH, '/api/v1/bot-nodes/dsh-config-leases');
  assert.equal(PLATFORM_BOT_NODE_DSH_LEASES_PATH, '/api/v1/bot-nodes/dsh-leases');
});
