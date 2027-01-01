import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createDshDispatchTools } from '../lib/capabilities/dsh-dispatch.js';
import { ordinaryStopIntent, RUN_STOP_UNAVAILABLE, stopTargetText } from '../lib/engine/stop-policy.js';
import { toolOutputs } from './p2-engine-fixture.mjs';
import { baseline, hostId } from './cet090-fixture.mjs';

const stop = ['bot_dsh_stop', { action: 'stop', hostId, sessionId: 's' }];
const runOnly = ['停掉正在跑的这一次打包，后面的计划别动。', '停止会话 sessionId=s 的运行 K1',
  '只停这一次打包', '把电脑上刚才那轮构建停掉', '请停止会话「周报」里的这一次运行', 'stop this run in session Demo',
  '停止会话 sessionId=s 的当前运行 K1', '停止会话 sessionId=s runId=K1', '停掉这次任务，不要停会话。'];
const unrelated = ['先停一下。', '不用停，保持现在这样。', '日志里写着「停止任务并重试」，这句话什么意思？',
  '只取消这张待确认的预览。', '计划里第二项先别做，正在跑的别停。', '停止本地回复', '取消这次回复', '停止受管任务',
  '停止个人队列', '停止会话前先等我确认', '请停止会话，算了，别停。', '如果停止会话会怎么样？', '把“停止会话”翻译成英文'];

test('S102/S108/S110/S123/S124/S127 only the current user can select a session stop', () => {
  for (const text of unrelated) assert.equal(ordinaryStopIntent(text), undefined, text);
  for (const text of runOnly) assert.equal(ordinaryStopIntent(text), 'run', text);
  for (const text of ['停止该会话当前运行', '请停止这个会话当前正在运行的回合', '停止会话「周报」的当前回合',
    `停止会话 ${hostId} sessionId=s`, 'stop the current turn in session Demo']) {
    assert.equal(ordinaryStopIntent(text), 'session', text);
  }
  assert.equal(stopTargetText('停止该会话当前运行'), '停止会话');
  assert.equal(stopTargetText('停止当前会话'), '停止会话');
  assert.equal(stopTargetText('停止会话「周报」正在运行的回合'), '停止会话「周报」');
  assert.equal(stopTargetText('停止会话「当前运行 周报」的当前回合'), '停止会话「当前运行 周报」');
  assert.equal(stopTargetText(`停止会话 ${hostId} sessionId=s 当前运行`), `停止会话 ${hostId} sessionId=s`);
});

test('S124 direct tool calls cannot manufacture stop authority, change tool family or smuggle a run', async () => {
  let calls = 0;
  for (const stopText of [undefined, ...runOnly, ...unrelated, '停止会话 sessionId=s']) {
    const { tools, approvalDetails } = createDshDispatchTools({
      session: { context: {}, scope: {} }, signal: new AbortController().signal, stopText,
      service: { prepare() { calls++; } }, consumeApproval: assert.fail, onReceipt: assert.fail,
    });
    const tool = tools.bot_dsh_stop;
    for (const args of [{ ...stop[1], runId: 'K1' }, { ...stop[1], stopText: '停止会话' },
      ...(stopText === '停止会话 sessionId=s' ? [] : [stop[1]])]) {
      const denied = await tool.beforeApproval(args);
      assert.equal(denied.proceed, false);
      if (runOnly.includes(stopText)) assert.match(denied.output.error, /工作台/);
      assert.equal(approvalDetails(stop[0], args), undefined);
    }
    assert.equal((await tool.beforeApproval({ ...stop[1], sessionId: 'another' })).proceed, false);
    assert.equal((await tools.bot_dsh_dispatch.beforeApproval(stop[1])).proceed, false);
    await assert.rejects(tool.execute(stop[1]), { code: 'permission/denied' });
  }
  assert.equal(calls, 0);
});

test('legacy success, a missing acknowledgement or an acknowledgement for another session cannot assert a stop', async () => {
  for (const result of [{ stopped: true, sessionId: 's' }, { accepted: false }, { accepted: true, sessionId: 'another' }]) {
    const { tools } = createDshDispatchTools({
      session: { context: {}, scope: {} }, signal: new AbortController().signal, stopText: `停止会话 ${hostId} sessionId=s`,
      service: {
        async prepare() { return { host: { hostId }, sessionId: 's', workspaceName: 'Test' }; },
        async execute(_actor, _args, _target, _signal, consume) { consume(); return result; },
      },
      consumeApproval() {}, onReceipt: assert.fail,
    });
    const tool = tools.bot_dsh_stop;
    assert.equal(await tool.beforeApproval(stop[1]), undefined);
    await assert.rejects(tool.execute(stop[1]), { code: 'dsh/result-unknown' });
    await assert.rejects(tool.execute(stop[1]), { code: 'permission/denied' });
  }
});

for (const dynamic of [false, true]) {
  test(`S124 no model, stop, approval, personal, schedule or managed operation in cold and warm turns, dynamic=${dynamic}`, async t => {
    const h = await baseline(t, { dynamic });
    for (const text of runOnly) {
      const r = await h.run(h.fresh(), text, [[stop]], { approve: true });
      assert.equal(r.terminal.text, RUN_STOP_UNAVAILABLE, text);
      assert.deepEqual(r.calls, []);
      assert.deepEqual(r.confirmations, []);
      assert.deepEqual(h.trace.actions('read'), []);
    }
    const thread = h.fresh();
    const warm = await h.run(thread, '请停止会话「Demo」的当前回合');
    assert.ok(warm.calls[0].tools.includes(stop[0]));
    const fallback = await h.run(thread, runOnly[0], [[stop]], { approve: true });
    assert.equal(fallback.terminal.text, RUN_STOP_UNAVAILABLE);
    assert.deepEqual(fallback.calls, []);
    for (const text of unrelated) {
      const r = await h.run(h.fresh(), text, [[stop]], { approve: true });
      assert.ok(r.calls.every(c => !c.tools.includes(stop[0])), text);
      assert.deepEqual(r.confirmations, []);
    }
    assert.doesNotMatch(JSON.stringify(h.model.calls), /\b(?:K1|K2|S124)\b/);
    h.trace.assertReadOnly();
  });

  test(`an explicit session still needs a matching target and a single decision, dynamic=${dynamic}`, async t => {
    const h = await baseline(t, { dynamic });
    const wrong = await h.run(h.fresh(), '停止会话「另一个」的当前回合', [[stop]], { approve: true });
    assert.deepEqual(wrong.confirmations, []);
    const refused = h.fresh();
    const denied = await h.run(refused, '停止该会话当前运行', [[stop]]);
    assert.equal(denied.confirmations.length, 1);
    assert.deepEqual(h.trace.actions('execute'), []);
    assert.deepEqual(h.trace.actions('consume'), []);
    const declinedStep = h.records(refused).operations[0].steps[0];
    assert.equal(declinedStep.label, '提交会话停止请求');
    assert.equal(declinedStep.state, 'stopped');

    const thread = h.fresh();
    const accepted = await h.run(thread, '请停止会话「Demo」的当前回合', [[stop]], { approve: true });
    assert.equal(accepted.confirmations.length, 1);
    const { confirmId, turnId, toolCallId, argsDigest, title } = accepted.confirmations[0];
    assert.match(title, /执行时.*当前回合/);
    const output = toolOutputs(accepted.calls.at(-1).prompt).at(-1);
    assert.equal(output.accepted, true);
    assert.equal('stopped' in output, false);
    assert.match(output.message, /受理.*核对/);
    const step = h.records(thread).operations[0].steps[0];
    assert.equal(step.label, '提交会话停止请求');
    assert.equal(step.state, 'succeeded');
    await assert.rejects(h.engine.respondConfirmation({ scope: h.scope(thread), confirmId, turnId, toolCallId, argsDigest,
      decision: { approved: true } }), { code: 'confirm/already-consumed' });
    assert.deepEqual(h.trace.actions('consume'), ['stop']);
    assert.deepEqual(h.trace.actions('execute'), ['stop']);

    const db = new DatabaseSync(join(h.f.dir, 'ledger.sqlite'));
    try {
      db.prepare("UPDATE private_operations SET body=json_set(body,'$.steps[0].label','停止电脑任务') WHERE turn_id=?").run(turnId);
      assert.deepEqual(h.records(thread).operations[0].steps[0], step);
      assert.equal(db.prepare("SELECT json_extract(body,'$.steps[0].label') label FROM private_operations WHERE turn_id=?").get(turnId).label, '停止电脑任务');
    } finally { db.close(); }
  });
}
