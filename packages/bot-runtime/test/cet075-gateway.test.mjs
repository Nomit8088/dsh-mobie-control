import assert from 'node:assert/strict';
import { createPublicKey } from 'node:crypto';
import { mkdtempSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_BOT_ACCOUNT_PERMISSIONS, DEFAULT_BOT_ACCOUNT_QUOTAS } from '@dsh-mobile/protocol';
import { upgradeFixture } from '../../gateway/test/upgrade-fixture.mjs';
import { createBotRuntimeServer, nodeSha256Hex } from '../lib/index.js';
import { fixture } from './fixtures/cet075/proxy.mjs';

test('CET-075 live Gateway and Bot exchange signed settings, status, ACK and revocation across hot installation',
  { timeout: 45_000 }, async t => {
    const gateway = await upgradeFixture();
    t.after(gateway.close);
    const { nodeId, admin, issuer, nodeKey, origin, port } = gateway;
    const { account_id: accountId } = gateway.db.prepare("SELECT account_id FROM platform_users WHERE username='admin'").get();
    const reviewer = await fixture(t, nodeId, false);
    const publicKey = createPublicKey(nodeKey), publicKeyB64Url = publicKey.export({ format: 'jwk' }).x;
    const dataDir = mkdtempSync(join(tmpdir(), 'cet075-node-'));
    const errors = [];
    const chat = 'demo/worker';
    const runtime = createBotRuntimeServer({
      nodeKeyPair: { privateKey: nodeKey, publicKey, publicKeyB64Url, fingerprint: nodeSha256Hex(Buffer.from(publicKeyB64Url, 'base64url')) },
      config: { nodeId, platformId: issuer, platformOrigin: origin, dataDir, listenHost: '127.0.0.1', listenPort: 0,
        publicEndpoint: 'wss://bots.example.org/bot/v1', models: [{ id: chat }],
        computer: { enabled: true, ownerAccountId: accountId, internalListenPort: 0, authToken: 'a'.repeat(64) } },
      platformSync: { enabled: true, gatewayLoopbackUrl: `http://127.0.0.1:${port}`, pollWaitMs: 200,
        initialRetryMs: 100, maxRetryMs: 500, onSyncError: (error, phase) => errors.push([phase, error.message]) },
      mastraDbPath: ':memory:', reviewConfigPath: reviewer.configPath,
    });
    t.after(async () => { await runtime.stop(); rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 }); });
    await runtime.start();
    const path = `/api/v1/admin/bot-nodes/${nodeId}/review`;
    const check = predicate => t.waitFor(async () => {
      const res = await admin(path);
      assert.equal(res.status, 200, res.text);
      assert.ok(predicate(res.json), JSON.stringify([res.json, errors.slice(-3)]));
    }, { timeout: 12_000, interval: 100 });
    await check(view => view.supported && view.observation?.state === 'absent' && view.policyCurrent);
    assert.deepEqual(reviewer.calls, []);
    const policy = await admin(`/api/v1/admin/bot-accounts/${accountId}`, {
      nodeId, expectedRevision: 0, status: 'enabled', canCreate: true, limit: 2,
      permissions: { ...DEFAULT_BOT_ACCOUNT_PERMISSIONS, computer: true }, allowedModels: [chat], defaultModel: chat,
      quotas: DEFAULT_BOT_ACCOUNT_QUOTAS,
    });
    assert.equal(policy.status, 200, policy.text);
    const catalogRevision = runtime.ledger.getLastReportRevision();
    reviewer.install();
    await check(view => view.observation?.state === 'ready' && view.eligibleAccounts[0]?.accountId === accountId);
    const update = async (expectedRevision, enabled, accountIds = [accountId]) => {
      const save = await admin(path, { expectedRevision, enabled, accountIds, reviewerKey: reviewer.a.key });
      assert.equal(save.status, 200, save.text);
      await check(view => view.appliedReviewRevision === expectedRevision + 1 && view.policyCurrent
        && runtime.platformSync.reviewControlCurrent(runtime.ledger.getSignedPolicy().payload));
      const fresh = runtime.admission.loadFreshPolicy();
      assert.equal(fresh.ok, true);
      assert.deepEqual(fresh.policy.localReview, save.json.settings);
      assert.ok(runtime.platformSync.reviewControlCurrent(fresh.policy));
    };
    await update(0, true);
    const settings = () => runtime.ledger.getBotComputerSettings('sample', accountId);
    runtime.ledger.setBotComputerSettings('sample', accountId, { expectedRevision: 1, autoReview: { mode: 'smart', route: 'node' } });
    await update(1, false);
    assert.equal(settings().autoReview.route, 'node');
    await update(2, true);
    unlinkSync(reviewer.configPath);
    await check(view => view.observation?.state === 'absent' && view.settings.enabled);
    assert.equal(settings().revision, 2);
    // Lose the first revocation ACK before the Gateway receives it. The ledger already
    // contains the new cursor. Only the Gateway can resolve the last consumed cursor.
    let lost, retried = false;
    const sync = runtime.platformSync;
    const request = sync.authenticatedNodeRequest.bind(sync);
    sync.authenticatedNodeRequest = async options => {
      if (options.path.endsWith('/control-acks')) {
        if (!lost) {
          lost = options.body;
          throw new Error('fixture lost ACK');
        }
        if (options.body.operationId === lost.operationId) {
          assert.equal(settings().revision, 3);
          assert.equal(sync.reviewControlCurrent(runtime.ledger.getSignedPolicy().payload), false);
          assert.deepEqual(options.body, lost);
          retried = true;
        }
      }
      return request(options);
    };
    await update(3, false, []);
    assert.ok(retried);
    assert.equal(settings().revision, 3);
    assert.equal(settings().autoReview, undefined);
    assert.equal(runtime.ledger.getLastReportRevision(), catalogRevision);
    assert.deepEqual(runtime.admission.modelCatalog.listModels().map(m => m.id), [chat]);
    assert.ok(reviewer.calls.length && reviewer.calls.every(call => call === 'health'));
    assert.deepEqual(errors, [['sync-loop', 'fixture lost ACK']]);
  });
