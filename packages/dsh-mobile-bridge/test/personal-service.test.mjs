import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { personalInterfaces } from '@dsh-mobile/protocol/personal-network';
import { PersonalService } from '../src/personal-service.ts';

function fixture(t) {
  const dataDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'personal-service-')));
  const state = { bad: false, scans: 0 };
  const domain = { digest: 'a'.repeat(64), recheck() { if (state.bad) throw Object.assign(Error(), { code: 'permission/denied' }); },
    checkSession: async () => 'b'.repeat(64), recheckSession() { domain.recheck(); } };
  const deps = { dataDir, domain: async () => { domain.recheck(); return domain; },
    sessions: { async listVisible() { state.scans++; return [{ sessionId: 's1', title: 'Fixture' }]; } },
    workspaces: { list: () => ({ items: [] }), archivedSessionIds: () => [], workspaceIdFor: () => undefined }, controller: {} };
  const services = [];
  t.after(async () => {
    for (const service of services) await service.stop();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
  });
  return { dataDir, state, start: async () => {
    const service = new PersonalService(deps, 'test');
    services.push(service);
    await service.restore();
    return service;
  } };
}

test('startup and status do not mint keys, bad origins and stale revisions do not open a listener', async t => {
  const f = fixture(t);
  const s = await f.start();
  const status = await s.execute({ action: 'status' });
  assert.equal(status.enabled, false);
  for (const req of [{ action: 'enable', host: '0.0.0.0', revision: status.revision },
    { action: 'enable', host: '192.168.0.10', revision: status.revision + 2 },
    { action: 'status', token: 'x' }, { action: 'invite', revision: status.revision, host: '127.0.0.1', scope: {} }]) {
    await assert.rejects(s.execute(req));
  }
  assert.deepEqual(readdirSync(f.dataDir), []);
  f.state.bad = true;
  const blocked = await s.execute({ action: 'status' });
  assert.deepEqual(blocked.sessions, []);
  assert.equal(blocked.blocked, true);
});

test('opt-in selects a single LAN interface, returns QR once and rechecks authority after restart',
  { skip: !process.env.CETUS_TEST_LAN_INTERFACE, timeout: 15000 }, async t => {
    const f = fixture(t);
    const host = personalInterfaces()[Number(process.env.CETUS_TEST_LAN_INTERFACE)].host;
    const s = await f.start();
    const { revision } = await s.execute({ action: 'status' });
    const scope = { rules: [{ type: 'session', id: 's1', actions: ['session.read'] }] };
    const result = await s.execute({ action: 'invite', host, revision, scope });
    assert.equal(result.enabled, true);
    assert.equal(result.host, host);
    assert.match(result.invite.svg, /<svg/);
    assert.ok(!JSON.stringify(result).includes('cetus-pair:'));
    const watch = { action: 'watch', revision: result.revision, inviteId: result.invite.inviteId };
    const scans = f.state.scans;
    for (let i = 0; i < 3; i++) assert.deepEqual(await s.execute(watch), {
      revision: result.revision, inviteId: watch.inviteId, active: true, pending: undefined,
    });
    await assert.rejects(s.execute({ ...watch, revision }), { code: 'operation/conflict' });
    await assert.rejects(s.execute({ ...watch, inviteId: 'A'.repeat(22) }), { code: 'operation/conflict' });
    assert.equal(f.state.scans, scans);
    assert.deepEqual((await s.execute({ action: 'status' })).invite.scope, scope);
    assert.equal((await s.execute({ action: 'status' })).invite.svg, undefined);
    await assert.rejects(s.execute({ action: 'disable', revision }), { code: 'operation/conflict' });
    await s.stop();
    const again = await f.start();
    const recovered = await again.execute({ action: 'status' });
    assert.equal(recovered.port, result.port);
    assert.equal(recovered.invite, undefined);
    await again.stop();
    f.state.bad = true;
    const managed = await f.start();
    assert.equal((await managed.execute({ action: 'status' })).enabled, false);
    await managed.stop();
    f.state.bad = false;
    writeFileSync(join(f.dataDir, 'personal', 'listener.json'), '{}');
    const broken = await f.start();
    assert.equal((await broken.execute({ action: 'status' })).enabled, false);
  });
