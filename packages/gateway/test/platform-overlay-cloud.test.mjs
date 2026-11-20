import assert from 'node:assert/strict';
import test from 'node:test';
import { overlayCloudFromEnv, TailscaleCloud } from '../lib/platform-overlay-cloud.js';

test('OAuth requests one-shot keys with server-assigned posture and resolves only matching tailnet phones', async () => {
  const marker = '3'.repeat(32);
  const attrs = new Map([['nodePhone', marker], ['nodeOther', 'another']]);
  const device = (id, tags, isExternal = false) => ({ id: 'legacy' + id, nodeId: id, hostname: 'same-hostname', tags, isExternal });
  const inventory = [device('nodeHost', ['tag:host']), device('nodeOther', ['tag:phone']), device('nodeShared', ['tag:phone'], true), device('nodePhone', ['tag:phone'])];
  const paths = [];
  const cloud = new TailscaleCloud('client1', 'secret', 'tenant.example', async (url, init) => {
    const path = url.replace('https://api.tailscale.com/api/v2', '');
    paths.push([init.method, path]);
    assert.equal(init.redirect, 'error');
    if (path === '/oauth/token') {
      assert.equal(init.body.get('grant_type'), 'client_credentials');
      return Response.json({ access_token: 'fixture-token', expires_in: 3600 });
    }
    assert.equal(init.headers.Authorization, 'Bearer fixture-token');
    if (path === '/tailnet/tenant.example/keys') {
      const body = JSON.parse(init.body);
      assert.equal(body.expirySeconds, 300);
      assert.deepEqual(body.capabilities.devices.create, { tags: ['tag:phone'], reusable: false, preauthorized: true, ephemeral: false, nodeAttributes: { 'custom:cetusEnrollment': marker } });
      return Response.json({ id: 'key1', key: 'tskey-auth-1', expires: '2026-08-07T12:05:00Z' });
    }
    if (path === '/tailnet/tenant.example/devices?fields=all') return Response.json({ devices: inventory });
    if (init.method === 'DELETE') return new Response(null, { status: 404 });
    const id = path.match(/^\/device\/(\w+)\/attributes$/)?.[1];
    assert.ok(attrs.has(id));
    return Response.json({ attributes: { 'custom:cetusEnrollment': attrs.get(id) } });
  });
  const [key, found] = await Promise.all([cloud.mint(marker), cloud.owned(marker)]);
  assert.equal(key.keyId, 'key1');
  assert.deepEqual(found, [{ id: 'nodePhone', hostname: 'same-hostname' }]);
  assert.deepEqual(await cloud.owned(marker, 'legacynodePhone'), found);
  for (const id of ['nodeOther', 'nodeHost', 'nodeShared']) await assert.rejects(cloud.owned(marker, id), { code: 'overlay/mismatch' });
  inventory.at(-1).tags.push('tag:host');
  await assert.rejects(cloud.owned(marker), { code: 'overlay/mismatch' });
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
