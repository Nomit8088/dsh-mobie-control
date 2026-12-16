// Separate process after all writers closed. The directory snapshot and DSH events are synthetic;
// both command journals, claims, Mastra messages and TaskService are reopened from disk.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { BotLedger, BotSandboxFs, MastraEngine, validateBotRuntimeConfig } from '../../packages/bot-runtime/lib/index.js';
import { scriptedModel } from '../../packages/bot-runtime/test/p7-transport-fixture.mjs';
import { openHost } from './m1-task-host.mjs';

const { dir, identity, histories, writes, expected, effects } = JSON.parse(readFileSync(0, 'utf8'));
const { command, payload, scope } = writes.at(-1);
const { botId, nodeId, platformId, accountId } = scope;
const ledger = new BotLedger(join(dir, 'ledger.sqlite'), { now: () => identity.now });
const dsh = await openHost(dir, identity, histories);
const config = validateBotRuntimeConfig({ nodeId, platformId, dataDir: dir, platformOrigin: 'https://platform.example.com',
  models: [{ id: 'mock/a', inputModalities: ['text'] }], bots: [{ botId, displayName: 'Demo', ownerAccountId: accountId }] });
const engine = new MastraEngine({ config, ledger, sandbox: new BotSandboxFs(dir), modelResolver: scriptedModel });
try {
  assert.deepEqual(dsh.initial, effects);
  await engine.start();
  const read = id => ledger.taskInput(scope, id, engine.readTaskText(scope, id));
  const sources = {
    assertAccess() { assert.equal(ledger.getDshDispatchSettings(botId, accountId).enabled, true); },
    readMessage: async id => read(id),
    discover: async () => [payload.target],
    matchesSnapshot: (messages, target) => isDeepStrictEqual(target, payload.target)
      && messages.every(m => isDeepStrictEqual(read(m.messageId), m)),
  };
  const prior = ledger.tasks.journal.status(command);
  assert.equal(prior.phase, expected);
  const lookups = [];
  const receipt = await ledger.commands.send(scope, command.taskId, sources, async (c, body, statusOnly) => {
    assert.equal(statusOnly, true, 're-entry attempted a new write');
    assert.deepEqual(c, command);
    lookups.push(c.commandId);
    return dsh.host.run(c, body, true, sources.assertAccess, scope);
  });
  assert.deepEqual(lookups, [command.commandId]);
  assert.equal(receipt.requestId, prior.requestId);
  assert.equal(receipt.phase, 'completed');
  // Even an explicit duplicate at the host must not recreate or deliver.
  for (const { command, payload } of writes) {
    const replay = await dsh.host.run(command, payload, false, sources.assertAccess, scope);
    assert.equal(replay.requestId, ledger.tasks.journal.status(command).requestId);
  }
  assert.deepEqual(dsh.calls, { creates: [], prompts: [], effects: [] });
  console.log(JSON.stringify({ prior: prior.phase, status: receipt.phase, lookups: lookups.length,
    create: 0, prompt: 0, effect: 0 }));
} finally {
  await engine.stop();
  dsh.close();
  ledger.close();
}
