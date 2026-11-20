import assert from 'node:assert/strict';
import test from 'node:test';
import { overlayCloudFromEnv, TailscaleCloud } from '../lib/platform-overlay-cloud.js';

test('OAuth requests one-shot keys tagged for phones and resolves only the node whose hostname matches', async () => {
  const marker = '3'.repeat(32);
  const hostname = 'cetus-phone-abc12345';
  const device = (id, tags, name, isExternal = false) => ({ id: 'legacy' + id, nodeId: id, hostname: name, tags, isExternal });
  const inventory = [
    device('nodeHost', ['tag:host'], 'cetus-workstation'),
    device('nodeOther', ['tag:phone'], 'cetus-phone-zzz99999'),
    device('nodeShared', ['tag:phone'], hostname, true),
    device('nodePhone', ['tag:phone'], hostname),
  ];
  const paths = [];
  const cloud = new TailscaleCloud('client1', 'secret', 'tenant.example', async (url, init) => {
    const path = url.replace('https://api.tailscale.com/api/v2', '');
    paths.push([init.method, path]);
    assert.equal(init.redirect, 'error');
    if (path === '/oauth/token') {
      assert.equal(init.body.get('grant_type'), 'client_credentials');
      return Response.json({ access_token: 'from-oauth-exchange', expires_in: 3600 });
    }
    assert.equal(init.headers.Authorization, 'Bearer from-oauth-exchange');
    if (path === '/tailnet/tenant.example/keys') {
      const body = JSON.parse(init.body);
      assert.equal(body.expirySeconds, 300);
      assert.equal(body.description, 'Cetus phone ' + marker);
      assert.deepEqual(body.capabilities.devices.create, { tags: ['tag:phone'], reusable: false, preauthorized: true, ephemeral: false });
      return Response.json({ id: 'key1', key: 'tskey-auth-1', expires: '2026-08-07T12:05:00Z' });
    }
    if (path === '/tailnet/tenant.example/devices?fields=all') return Response.json({ devices: inventory });
    if (init.method === 'DELETE') return new Response(null, { status: 404 });
    assert.fail('unexpected request ' + path);
  });
  const [key, found] = await Promise.all([cloud.mint(marker), cloud.owned(hostname)]);
  assert.equal(key.keyId, 'key1');
  assert.deepEqual(found, [{ id: 'nodePhone', hostname }]);
  assert.deepEqual(await cloud.owned(hostname, 'legacynodePhone'), found);
  for (const id of ['nodeOther', 'nodeHost', 'nodeShared']) await assert.rejects(cloud.owned(hostname, id), { code: 'overlay/mismatch' });
  inventory.at(-1).tags.push('tag:host');
  await assert.rejects(cloud.owned(hostname), { code: 'overlay/mismatch' });
  inventory.at(-1).tags.pop();
  inventory.push(device('nodeTwin', ['tag:phone'], hostname));
  assert.equal((await cloud.owned(hostname)).length, 2, 'a second tagged node with the same hostname is ambiguous, not silently bound');
  await cloud.remove('nodePhone');
  await cloud.revokeKey('key1');
  assert.deepEqual(paths.slice(-2), [['DELETE', '/device/nodePhone'], ['DELETE', '/tailnet/tenant.example/keys/key1']]);
  assert.equal(paths.filter(([, path]) => path === '/oauth/token').length, 1);
});

test('partial OAuth configuration fails startup and absent configuration leaves overlay unavailable', () => {
  assert.equal(overlayCloudFromEnv({}), undefined);
  assert.throws(() => overlayCloudFromEnv({ CETUS_TAILSCALE_CLIENT_ID: 'id' }));
  assert.throws(() => overlayCloudFromEnv({ CETUS_TAILSCALE_CLIENT_ID: 'id', CETUS_TAILSCALE_CLIENT_SECRET: 'secret', CETUS_TAILSCALE_CLIENT_SECRET_FILE: 'unused' }));
});
