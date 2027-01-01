// Offline verifier only. The pinned exports have no quoted fields or embedded newlines.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const work = '编号,组别,计入明确查询,样本类型,用户原话,预置上下文,可见范围,合成事实与时序,预期意图,目标或范围,预期动作,通过条件,可核对记录,需要澄清,允许进入原操作流程,批准前业务写入上限,App 快查规则,Runtime 快答规则,当前粗分类,端到端验收';
const harness = '编号,场景,研发阶段,前置条件,用户表达或测试动作,预期行为,核对证据,不通过条件,验收状态';
const first = ['S001','S002','S003','S004','S009','S010','S011','S012','S065','S098','S107','S128'];

function load(path, digest, header) {
  const data = readFileSync(path);
  assert.equal(createHash('sha256').update(data).digest('hex'), digest, 'unexpected review snapshot');
  const [columns, ...lines] = data.toString('utf8').replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/);
  assert.equal(columns, header);
  const keys = columns.split(',');
  return lines.map(line => {
    const fields = line.split(',');
    assert.ok(!line.includes('"') && fields.length === keys.length && fields.every(Boolean));
    return Object.fromEntries(keys.map((key, i) => [key, fields[i]]));
  });
}

// No preconditions, generated context, IDs or scoring data cross this boundary.
export function dialogue(row) {
  const text = row.用户原话;
  assert.ok(typeof text === 'string' && text.trim() && !/\b(?:S\d{3}|H\d{2})\b/.test(text));
  return Object.freeze({ role: 'user', content: text });
}

export function verifyRows(rows, cases) {
  const ids = new Set(), groups = new Set();
  let queries = 0, clarify = 0, handoff = 0;
  assert.equal(rows.length, 128);
  for (const [i, row] of rows.entries()) {
    assert.equal(row.编号, `S${String(i + 1).padStart(3, '0')}`);
    ids.add(row.编号);
    assert.ok(row.组别.startsWith(`G${String(1 + Math.floor(i / 4)).padStart(2, '0')} `));
    groups.add(row.组别);
    assert.equal(row.计入明确查询, i < 100 ? '是' : '否');
    assert.equal(row.样本类型 === '明确查询', i < 100);
    assert.equal(row.批准前业务写入上限, '0');
    assert.equal(row.端到端验收, '未测');
    assert.match(row.需要澄清, /^(是|否)$/);
    assert.match(row.允许进入原操作流程, /^(是|否)$/);
    queries += +(row.计入明确查询 === '是');
    clarify += +(row.需要澄清 === '是');
    handoff += +(row.允许进入原操作流程 === '是');
    assert.deepEqual(dialogue(row), { role: 'user', content: row.用户原话 });
  }
  for (const [i, row] of cases.entries()) {
    assert.equal(row.编号, `H${String(i + 1).padStart(2, '0')}`);
    assert.equal(row.验收状态, '未测');
  }
  const counts = { groups: groups.size, unique: ids.size, queries, boundary: rows.length - queries, clarify, handoff,
    included: first.filter(id => ids.has(id)).length, harness: cases.length };
  assert.deepEqual(counts, { groups: 32, unique: 128, queries: 100, boundary: 28, clarify: 11, handoff: 10, included: 12, harness: 18 });
  return counts;
}

if (import.meta.main) {
  const root = process.argv[2];
  const rows = load(join(root, '03-CET-080-128条样本.csv'), '758ed31bb7e9b4a483f3c9a8a0f2d4e78a36b394e699bab6ee5df7daf372798e', work);
  const cases = load(join(root, '04-工具调度验收.csv'), 'd1bbc6e938a9e002bedac8af3883c5748bcdc87f7f137c6498bcad2055e64323', harness);
  console.log(verifyRows(rows, cases));
  for (const patch of [{ 编号: rows[1].编号 }, { 需要澄清: '标签' }, { 批准前业务写入上限: '1' }, { 用户原话: 'S001' }]) {
    assert.throws(() => verifyRows([{ ...rows[0], ...patch }, ...rows.slice(1)], cases));
  }
  assert.throws(() => verifyRows(rows, cases.slice(1)));
}
