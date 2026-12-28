import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, realpathSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { personalInterfaces } from '@dsh-mobile/protocol/personal-network';
import { personalHash } from '@dsh-mobile/protocol';
import { openPersonalNode } from '../src/personal-node.ts';
import { generatePersonalTls, PersonalBotHost, botScope } from '../src/personal-server.ts';
import { personalArgs, configureBot, terminalCode } from '../src/personal-cli.ts';

const bytes = n => randomBytes(n).toString('base64url');
const model = { name: '示例', providerId: 'local', baseUrl: 'http://127.0.0.1:1234/v1', allowedModels: ['local/x'], defaultModel: 'local/x' };
function fixture(t) {
  const dataDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'cetus-bot-host-')));
  const state = { online: true, directoryChecks: 0 };
  const open = () => openPersonalNode({ dataDir, generateTls: generatePersonalTls, fetch: async (url, opts) => {
    assert.equal(url, model.baseUrl + '/models');
    assert.equal(opts.method, 'GET');
    state.directoryChecks++;
    return Response.json({ data: state.online ? [{ id: 'x' }] : [] });
  } });
  const active = [];
  t.after(async () => {
    for (const item of active.reverse()) await item.close();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
  });
  return { dataDir, state, async start(configure = false) {
    const node = await open(); active.push(node);
    if (configure) await node.configure(model);
    if (!node.ready) return { node };
    const host = new PersonalBotHost(node, { connect: async () => assert.fail(), close: async () => {} },
      ['bot/thread/list', 'bot/turn/status', 'bot/turn/send'], () => personalHash({ botId: node.botId }));
    active.push(host);
    return { host, node };
  } };
}

test('personal console requires explicit activation and never takes a secret or prints an invitation URL', async t => {
  const { dataDir } = fixture(t);
  for (const args of [[], ['--data-dir', dataDir], ['--personal', '--data-dir', ''],
    ['--personal', '--data-dir', dataDir, '--token', 'raw']]) assert.throws(() => personalArgs(args));
  assert.equal(personalArgs(['--personal', '--data-dir', dataDir]), dataDir);
  assert.deepEqual(readdirSync(dataDir), []);
  const secret = 'synthetic-long-text';
  const qr = terminalCode(secret, 160, 60);
  assert.ok(!qr.includes(secret));
  assert.match(qr, /█/);
  assert.throws(() => terminalCode(secret, 10, 10));
});

test('wizard requires user confirmation before inspecting the chosen model and creates no listener', async t => {
  const f = fixture(t);
  const { node } = await f.start();
  const run = decision => {
    const fields = [model.name, model.providerId, model.baseUrl, '', 'local/x', 'local/x', '', '', decision];
    return configureBot(node, async () => fields.shift(), () => {});
  };
  assert.equal(await run('取消'), false);
  assert.equal(f.state.directoryChecks, 0);
  assert.equal(await run('确认'), true);
  assert.equal(f.state.directoryChecks, 1);
  assert.equal(node.listener, undefined);
  assert.equal(node.config.maxDailyTurns, 100);
  assert.equal(node.config.maxDailyTokens, 200000);
  assert.deepEqual(botScope(node, 'chat').rules, [{ type: 'bot', id: node.botId, actions: ['bot.read', 'bot.chat'] }]);
  assert.throws(() => botScope(node, 'system'));
});

test('real private Bot listener restores only on explicit enrollment, preserves identity and supports offline revocation',
  { skip: !process.env.CETUS_TEST_LAN_INTERFACE, timeout: 15000 }, async t => {
    const f = fixture(t);
    const { host, node } = await f.start(true);
    assert.equal(await host.restore(), false);
    await assert.rejects(host.enable('0.0.0.0'));
    const address = personalInterfaces()[Number(process.env.CETUS_TEST_LAN_INTERFACE)].host;
    const bound = await host.enable(address);
    const invite = await host.issue('chat');
    assert.equal(invite.kind, 'bot');
    assert.deepEqual(invite.scopeHint.actions, ['bot.chat', 'bot.read']);
    const bindingId = bytes(16);
    node.keys.store.bind({ bindingId, deviceKey: bytes(32), deviceName: '测试', scope: botScope(node, 'chat'), witness: 'test' });
    await host.close(); node.close();
    f.state.online = false;
    const next = await f.start();
    assert.equal(await next.host.restore(), true);
    assert.equal(next.node.nodeId, invite.targetId);
    assert.equal(next.node.listener.port, bound.port);
    assert.equal(next.host.target.invitationInfo(), undefined);
    assert.equal(f.state.directoryChecks, 1);
    await next.host.disable();
    next.host.target.revoke(bindingId, 1);
    assert.deepEqual(next.host.target.devices(), []);
    await next.host.close(); next.node.close();
    const last = await f.start();
    assert.equal(await last.host.restore(), false);
    assert.equal(last.node.listener, undefined);
  });
