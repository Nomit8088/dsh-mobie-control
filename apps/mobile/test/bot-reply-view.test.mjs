import assert from 'node:assert/strict';
import test from 'node:test';
import { planReply } from '../src/chat/bot-reply-plan.ts';
import { makePressureCase } from '../src/chat/bot-reply-pressure.ts';
import { replyPaintStore, replyRows } from '../src/chat/bot-reply-view.ts';
import { botScrubTranscript } from '../src/ui/codex/bot-transcript.ts';
import { extractTurnAnchors } from '../src/ui/codex/turn-scrubber-model.ts';

test('首字立即，绘制按 50ms 合并，审批、停止、断线、换话题及终帧均清除旧计时', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let notify;
  let snapshot = { active: { streaming: { turnId: 'a', text: '', lastSeq: 0, tools: [] } } };
  const store = replyPaintStore({getSnapshot: () => snapshot, subscribe(cb) { notify = cb; return () => { notify = null; }; }});
  const seen = [];
  const unsubscribe = store.subscribe(() => seen.push(store.getSnapshot().active.streaming?.text));
  function push(text, patch = {}) {
    const { active } = snapshot;
    snapshot = { active: { ...active, streaming: { ...active.streaming, text, lastSeq: active.streaming.lastSeq + 1 }, ...patch } };
    notify();
  }
  push('一'); push('一二'); push('一二三');
  t.mock.timers.tick(49);
  assert.deepEqual(seen, ['一']);
  t.mock.timers.tick(1);
  assert.deepEqual(seen, ['一', '一二三']);
  push('四'); store.flush();
  for (const patch of [{pendingConfirmations:[{}]}, {lastError:'失败'}, {connectionState:'disconnected'}, {activeThreadId:'b'}, {streaming:null}]) {
    push('待画'); push('立即', patch);
    assert.equal(store.getSnapshot(), snapshot);
  }
  assert.deepEqual(seen.slice(2), ['四','立即','立即','立即','立即',undefined]);
  t.mock.timers.tick(80);
  unsubscribe();
  assert.equal(notify, null);
  assert.equal(seen.length, 8);
});

test('连续解释合并为一段时仍按顶层节点虚拟化，复制保持原段范围', () => {
  for (const name of ['history','text']) {
    const { reply } = makePressureCase(name);
    const plan = planReply(reply);
    const rows = replyRows({kind:'streaming',key:'streaming'},plan).reverse();
    assert.ok(rows.length > 1);
    assert.equal(new Set(rows.map(row=>row.key)).size,rows.length);
    assert.deepEqual(rows.flatMap(row=>row.section.parts.flatMap(p=>p.nodes)),plan.parts.flatMap(p=>p.nodes));
    for (let i=0; i<rows.length; i++) {
      assert.ok(!i || rows[i].start > rows[i-1].start);
      assert.equal(rows[i].section.parts[0].start,plan.parts[0].start);
      assert.equal(rows[i].section.parts[0].end,plan.parts[0].end);
    }
  }
});

test('长报告章节逆排、同轮终帧复用行键，转轮只统计一次文件与审批', () => {
  const text = Array.from({length:60}, (_,i) => `## 章节 ${i}\n${'文'.repeat(200)}\n\n`).join('');
  const plan = planReply({text,scope:'S',turnId:'t',sourceRevision:1});
  const rows = replyRows({kind:'message',messageId:'m',key:'m'}, plan);
  assert.ok(rows.length > 1);
  assert.deepEqual(rows.map(r=>r.key),replyRows({kind:'streaming',key:'streaming'},plan).map(r=>r.key));
  assert.deepEqual(rows.slice().reverse().flatMap(r=>r.section.parts),plan.parts);
  assert.equal(rows[0].section.last,true);
  assert.equal(rows.at(-1).section.first,true);
  const all = [{kind:'confirmation',key:'confirm'},...rows,{kind:'message',key:'u',messageId:'u'}];
  const anchors = extractTurnAnchors(botScrubTranscript(all,[{messageId:'u',role:'user',text:'生成',createdAt:1},{messageId:'m',role:'assistant',text,createdAt:2,deliverables:[{}]}],''));
  assert.equal(anchors.length,1);
  assert.equal(anchors[0].rowIndex,all.length-1);
  assert.equal(anchors[0].fileCount,1);
  assert.equal(anchors[0].pending,true);
});
