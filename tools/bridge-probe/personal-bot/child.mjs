import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { basename, join } from 'node:path';
import { connectPersonal, listPersonal, pairPersonal } from '../../../apps/mobile/src/personal/access.ts';
import { PersonalBot, pendingBotCount } from '../../../apps/mobile/src/personal/bot/bot.ts';
import { encodePersonalInvite, isPersonalWrite, parsePersonalInvite } from '../../../packages/mobile-protocol/lib/index.js';
import { personalInterfaces } from '../../../packages/mobile-protocol/lib/personal-network.js';
import { phone, random } from '../personal-phone.mjs';
import { guardTcp } from '../personal-rc1/model.mjs';
import { readTerminalInvite } from '../personal-lan/qr.mjs';
import { transport } from '../personal-lan/wss.mjs';
import { loopbackModel, reply } from './model.mjs';

const root = realpathSync.native(process.cwd());
const phase = process.argv[2];
assert.match(basename(root), /^cetus-bot-probe-[\w-]{6}$/);
assert.ok(process.env.HOME === root && process.env.USERPROFILE === root && process.env.CETUS_TEST_LAN_INTERFACE === '0');
assert.ok(phase === 'exercise' || phase === 'recover');
const first = phase === 'exercise';
const stateFile = join(root, 'state.json');
const saved = first ? undefined : JSON.parse(readFileSync(stateFile, 'utf8'));
const evidence = {};
const digest = text => createHash('sha256').update(text).digest('hex');
const signal = AbortSignal.timeout(30_000);
let stage = 'interface';

async function run() {
  const rows = personalInterfaces();
  assert.ok(rows.length && rows.filter(row => row.host === rows[0].host).length === 1);
  const lan = { host: rows[0].host, port: first ? 0 : saved.port };
  if (!first) assert.ok(Number.isInteger(lan.port) && lan.port > 1023 && lan.port <= 65535);
  const tcp = guardTcp(lan);
  const interfaces = os.networkInterfaces;
  os.networkInterfaces = () => Object.fromEntries(Object.entries(interfaces())
    .map(([name, entries]) => [name, entries.filter(row => row.address === lan.host)]).filter(([, entries]) => entries.length));
  syncBuiltinESMExports();

  stage = 'model';
  const marker = first ? `temporary-${random(16)}` : undefined;
  const model = first ? await loopbackModel(marker) : undefined;
  const localFetch = globalThis.fetch;
  let refused = 0, calls = 0;
  globalThis.fetch = (input, init) => {
    if (!model || init?.redirect !== 'error' || ![`${model.baseUrl}/models`, `${model.baseUrl}/chat/completions`].includes(input)) {
      refused++;
      throw new Error('non-probe fetch');
    }
    if (init.method === 'POST') calls++;
    return localFetch(input, init);
  };

  let node, host, client, handset;
  try {
    stage = 'runtime';
    const { configureBot, terminalCode } = await import('../../../packages/bot-runtime/lib/personal-cli.js');
    const { openPersonalNode } = await import('../../../packages/bot-runtime/lib/personal-node.js');
    const { generatePersonalTls, PersonalBotHost } = await import('../../../packages/bot-runtime/lib/personal-server.js');
    const { PersonalChat, PERSONAL_BOT_CAPS, personalBotWitness } = await import('../../../packages/bot-runtime/lib/personal-chat.js');
    stage = 'identity';
    node = await openPersonalNode({ dataDir: join(root, 'node'), generateTls: generatePersonalTls, env: {} });
    if (first) {
      assert.ok(!node.ready && !node.listener);
      stage = 'configuration';
      const answers = ['测试助手', 'probe', model.baseUrl, '', 'probe/text', '', '', '', '确认'];
      assert.ok(await configureBot(node, async () => answers.shift(), () => {}));
      assert.equal(answers.length, 0);
      assert.equal(calls, 0);
    } else {
      assert.ok(node.ready && node.listener);
      assert.deepEqual(node.keys.identity, saved.identity);
    }
    stage = 'mastra';
    host = new PersonalBotHost(node, await PersonalChat.open(node), PERSONAL_BOT_CAPS, personalBotWitness);
    stage = 'listener';
    if (first) await host.enable(lan.host);
    else {
      assert.ok(await host.restore());
      assert.equal(host.network.port, saved.port);
      assert.equal(host.target.invitationInfo(), undefined);
      evidence.restored = true;
    }
    const { host: address, port } = host.network;
    assert.ok(address === lan.host && port > 1023);
    const ca = node.keys.tls.certPem;
    let qr, identity;
    if (first) {
      stage = 'terminal-qr';
      const invite = await host.issue('chat');
      qr = await readTerminalInvite(terminalCode(encodePersonalInvite(invite), 240, 112));
      const parsed = parsePersonalInvite(qr, 'bot');
      assert.ok(parsed && parsed.inviteId === invite.inviteId && !parsePersonalInvite(qr, 'workbench'));
      const { kind, signKey, pin, targetId } = parsed;
      identity = { kind, signKey, pin, targetId };
      assert.deepEqual(identity, node.keys.identity);
      evidence.qrDecoded = true;
      stage = 'pin';
      await assert.rejects(transport(address, port, ca, random(32), 'bot').attach('pair', {}), /pin mismatch/);
      evidence.pinRejected = true;
    } else identity = saved.identity;
    handset = phone(transport(address, port, ca, identity.pin, 'bot'), identity, join(root, 'client'), first);
    const { native, keyRef, requests } = handset;
    stage = 'binding';
    if (first) {
      await pairPersonal(native, qr, async ({ bindingId, shortCode }) => {
        const pending = host.target.pending();
        assert.ok(pending.bindingId === bindingId && pending.shortCode === shortCode);
        await host.target.decide(pending.inviteId, bindingId, 'allow');
        return 'allow';
      }, signal, 'bot');
      evidence.paired = true;
    }
    assert.deepEqual(await listPersonal(native, 'workbench'), { bindings: [], unavailable: 0 });
    const { bindings, unavailable } = await listPersonal(native, 'bot');
    assert.equal(unavailable, 0);
    assert.equal(bindings.length, 1);
    const [binding] = bindings;
    assert.ok(binding.keyRef === keyRef && binding.bindingId === host.target.devices()[0].bindingId);
    assert.equal(await pendingBotCount(native, keyRef), first ? 0 : 1);

    stage = 'app';
    const closed = Promise.withResolvers();
    const terminal = Promise.withResolvers();
    const events = [];
    let view;
    client = await connectPersonal(native, keyRef, { kind: 'bot', signal,
      onClosed(code) { view?.dispose(); closed.resolve(code); },
      onEvent(frame) {
        // Simulate losing the last frame before the UI can settle the operation journal.
        if (frame.t === 'bot/turn/terminal') return terminal.resolve(frame);
        events.push(frame);
        view.receive(frame);
      },
    });
    assert.equal(client.context.botId, node.botId);
    assert.equal(client.context.ownerRef, node.ownerId);
    assert.ok(client.caps.every(m => m.startsWith('bot/') || m.startsWith('personal/')));
    for (const method of ['session/list/page', 'bot/model/options', 'bot/model/set', 'bot/tool/call', 'bot/attachment/read']) {
      assert.equal(client.supports(method), false);
      await assert.rejects(client.read(method, {}), /capability\/unavailable/);
    }
    assert.equal(requests.length, 0);
    view = new PersonalBot(client);
    await view.load();
    const { threadId, messages } = view.getSnapshot();
    assert.equal(threadId, node.mainThreadId);
    assert.ok(view.canWrite('bot/turn/send') && !view.canWrite('bot/model/set'));
    if (first) {
      assert.deepEqual(messages, []);
      stage = 'send';
      const record = await view.send(marker);
      assert.equal(record.status, 'running');
      const { operationId, resultId: turnId } = record;
      assert.equal(requests.filter(row => isPersonalWrite(row.method)).length, 1);
      stage = 'stream';
      const end = await Promise.race([terminal.promise, closed.promise.then(() => { throw new Error('connection lost'); })]);
      assert.equal(end.status, 'completed');
      assert.ok(end.requestId === operationId && end.turnId === turnId && end.threadId === threadId);
      assert.equal(end.usage.totalTokens, 27);
      assert.equal(end.text, reply);
      assert.ok(events.length > 0 && events.every((e, i) => e.t === 'bot/turn/delta' && e.seq === i + 1 && e.turnId === turnId));
      assert.equal(end.seq, events.length + 1);
      assert.equal(view.getSnapshot().stream.text, reply);
      evidence.liveText = true;
      evidence.unresolved = await pendingBotCount(native, keyRef);
      assert.equal(evidence.unresolved, 1);
      const journal = await native.personalStorageGet(keyRef, 'bot-operations');
      assert.ok(!journal.includes(marker) && !journal.includes(reply));
      writeFileSync(stateFile, JSON.stringify({ identity, port, operationId, turnId, markerHash: digest(marker),
        assistantMessageId: end.assistantMessageId }), { flag: 'wx', mode: 0o600 });
    } else {
      stage = 'recovery';
      const { operationId, turnId } = saved;
      const lookups = requests.filter(row => row.method === 'bot/turn/status');
      assert.deepEqual(lookups, [{ method: 'bot/turn/status', operationId }]);
      evidence.originalLookups = lookups.length;
      assert.equal(view.pendingCount(), 0);
      const [record] = view.getSnapshot().operations;
      assert.ok(record.operationId === operationId && record.resultId === turnId && record.status === 'completed');
      const receipt = await client.read('personal/operation/get', { operationId });
      assert.deepEqual(receipt, { method: 'bot/turn/send', operationId, status: 'completed', resourceId: threadId, resultId: turnId });
      evidence.receiptMatched = true;
      assert.deepEqual(messages.map(m => m.role), ['user', 'assistant']);
      assert.ok(messages.every(m => m.turnId === turnId));
      assert.equal(digest(messages[0].text), saved.markerHash);
      assert.equal(messages[1].text, reply);
      assert.equal(messages[1].messageId, saved.assistantMessageId);
      evidence.historyMessages = messages.length;
      stage = 'revocation';
      host.target.revoke(binding.bindingId, binding.grantRev);
      assert.equal(await closed.promise, 'auth/binding-revoked');
      assert.equal(view.getSnapshot().messages.length, 0);
      await assert.rejects(view.send('blocked'));
      await assert.rejects(connectPersonal(native, keyRef, { kind: 'bot', signal }), /auth\/binding-revoked/);
      evidence.recoveryWrites = requests.filter(row => isPersonalWrite(row.method)).length;
      assert.equal(evidence.recoveryWrites, 0);
      evidence.revoked = true;
      await host.disable();
    }
    stage = 'shutdown';
  } finally {
    try { await client?.close(); handset?.assertClosed(); }
    finally {
      try { await host?.close(); }
      finally { try { node?.close(); } finally { await model?.close(); } }
    }
  }
  if (first) Object.assign(evidence, model.evidence());
  else evidence.recoveryModelCalls = calls;
  assert.equal(calls, first ? 1 : 0);
  evidence.externalConnections = tcp.refused + refused;
  evidence.remainingListeners = tcp.listeners;
}

try { await run(); }
catch (error) {
  // Reports contain no QR data, target coordinates, paths, keys, text or raw provider errors.
  const code = /^[A-Za-z0-9_/-]{1,50}$/.test(error?.code ?? '') ? error.code : 'error';
  const at = error?.stack?.match(/(?:child|model|qr|wss|access|socket|bot|personal-[a-z-]+)\.(?:mjs|ts|js):\d+:\d+/)?.[0];
  evidence.failure = { stage, code, at };
  process.exitCode = 1;
}
writeFileSync(join(root, `${phase}.json`), JSON.stringify(evidence), { flag: 'wx', mode: 0o600 });
