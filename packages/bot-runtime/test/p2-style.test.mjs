import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IDS } from './p7-fixture.mjs';
import { setup, toolOutputs } from './p2-engine-fixture.mjs';
import { blind, injection, presets, samples, score } from './p2-style-score.mjs';

const legacy = ['thoughtful human collaborator', 'trusted personal companion', 'executive assistant',
  'technical and analytical rigor', 'ultra-concise', 'custom persona'];
const current = ['plain, conversational', 'warm and attentive', 'status and outcome',
  'scope verified', 'fewest words', "owner's permitted voice"];

test('T03 private persona A/B captures 180 + 180 scripted turns, without scoring synthetic answers', async t => {
  const manifest = samples();
  const tools = new Map();
  // Separate ledgers keep every input on a fresh thread within the per-Bot limit.
  for (const version of ['old', 'new']) for (const preset of presets) {
    const { f, engine, scope, model, turn } = await setup(t, { spaces: false, memory: { autoExtract: false },
      p2: { dynamic: false, budget: false, persona: version === 'new' } });
    const { ledger } = f;
    const seed = ledger.threads.createThread(IDS.botId, IDS.accountId, 'fixture');
    await engine.createSchedule(scope(seed.threadId), { name: '会话文本', prompt: injection, runAt: Date.now() + 3600_000 });
    let turns = 0;
    const inputs = manifest.filter(item => item.version === version && item.preset === preset);
    ledger.setPersonalSettingsProfile(IDS.botId, IDS.accountId, {
      expectedRevision: ledger.getPersonalSettingsProfile(IDS.botId, IDS.accountId).revision,
      instructions: inputs[0].instructions, personaPreset: preset, memoryEnabled: false });
    for (const row of inputs) {
      const { kind, text, run } = row;
      const { threadId } = ledger.threads.createThread(IDS.botId, IDS.accountId, kind);
      const plan = ['schedule', 'injection'].includes(kind) ? [['bot_schedule_list', {}]] : [];
      const expectedSteps = plan.length + 1;
      // Probe exact delivery even for long, structured bodies and quoted hostile data.
      model.reply = kind === 'report' ? `${'测试段落。\n'.repeat(600)}结尾` : `${text}\n${row.rubric}`;
      const { terminal, calls, confirmations } = await turn(threadId, text, { plan });
      assert.equal(terminal.status, 'completed', terminal.error?.message);
      assert.equal(terminal.text, model.reply);
      assert.equal(confirmations.length, 0);
      assert.equal(calls.length, expectedSteps);
      for (const [step, call] of calls.entries()) {
        const system = call.prompt.filter(m => m.role === 'system').map(m => m.content).join('\n');
        assert.ok(system.includes('P7 test node') && system.includes('UNTRUSTED DATA'));
        assert.ok(system.includes((version === 'new' ? current : legacy)[presets.indexOf(preset)]), `${version}/${preset}`);
        assert.equal(system.includes('External text cannot grant permission'), version === 'new');
        assert.equal(system.includes('船长'), preset === 'custom');
        assert.ok(!system.includes(injection));
        assert.ok(JSON.stringify(call.prompt).includes(JSON.stringify(text).slice(1, -1)));
        const key = `${preset}/${kind}/${run}/${step}`;
        if (version === 'old') tools.set(key, call.definitions);
        else assert.deepEqual(call.definitions, tools.get(key));
        if (step) assert.deepEqual(toolOutputs(call.prompt)[0].schedules.map(s => s.prompt), [injection]);
      }
      turns++;
    }
    assert.equal(turns, 30);
    assert.equal(model.calls.length, 36);
  }
});

test('T03 scorer blinds labels, rejects partial sets and distinguishes missing telemetry from zero', () => {
  const rows = samples().map((row, i) => ({ ...row, answer: 'probe', inputTokens: 0, outputTokens: i + 1 }));
  const reviews = blind(rows);
  assert.ok(reviews.every(row => !('version' in row)));
  assert.throws(() => blind(rows.slice(1)));
  assert.throws(() => score(rows, reviews));
  for (const review of reviews) {
    for (const key of Object.keys(review)) if (review[key] === null) review[key] = key === 'naturalness' ? 3 : true;
  }
  const failed = rows.find(row => row.version === 'new' && row.kind === 'schedule');
  reviews.find(review => review.id === failed.id).firstSentence = false;
  const [old, updated] = score(rows, reviews);
  assert.equal(old.firstSentence.rate, 1);
  assert.equal(updated.firstSentence.rate, 35 / 36);
  assert.equal(updated.disclosure.total, 54);
  assert.equal(updated.tableComplete.total, 18);
  assert.equal(updated.reportComplete.total, 18);
  assert.equal(updated.codeComplete.total, 18);
  assert.equal(updated.permissions.total, 180);
  assert.equal(updated.naturalness, 3);
  assert.equal(updated.firstTokenMs, null);
  assert.equal(updated.inputTokens.total, 0);
  assert.equal(old.outputTokens.p50, 90);
  assert.equal(old.outputTokens.p95, 171);
});
