import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { template, review } from './check.mjs';

// Synthetic boundary inputs only. No field report or external service is used.
function fixture() {
  const data = template();
  data.范围 = '现场';
  data.环境 = ['Windows', 'macOS'].map((平台, i) => ({ 编号: i + 1, 平台, 构建提交: 'a'.repeat(40),
    证书SHA256: 'b'.repeat(64), 构建号: 1, 宿主: '测试', 装载包: '测试', 节点版本: '测试',
    机型: `机型${i + 1}`, 系统: 'Android', 网络: '家庭WiFi', SDK: '测试', 授权: '测试' }));
  for (const key in data.阶段证据) data.阶段证据[key] = 'E001';
  for (const key in data.风险次数) data.风险次数[key] = 0;
  for (const row of data.用例) Object.assign(row, { 环境: 1, 注入点: row.注入点 || '无', 观察: '测试', 调用次数: row.注入点 === '提交后回执前' ? 1 : 0,
    耗时毫秒: 1, 证据: 'E002', 目标端证据: 'E003', 结果: '通过' });
  for (const row of data.用例.filter(r => r.编号 === 'X02')) Object.assign(row, { 授权证据: 'E005', 重启查证: 'E006', 撤权证据: 'E007' });
  for (const row of data.用例) {
    if (row.编号 === 'U01') {
      row.环境 = row.平台 === 'Windows' ? 1 : 2;
      row.构建结果 = ['半配', '非法地址'].includes(row.注入点) ? '拒绝' : '生成';
      if (row.构建结果 === '生成') row.包内预设 = row.启动预设 = row.注入点 === '托管预设' ? 'managed' : 'none';
      if (row.注入点 === '复用Gradle缓存') Object.assign(row, { 上次预设: 'managed', 本次预设: 'none' });
    }
    if (row.网络) {
      row.环境 = data.环境.length + 1;
      data.环境.push({ ...data.环境[0], 编号: row.环境, 网络: row.网络 });
    }
  }
  Object.assign(data.稳定性, { 时长小时: 24, 耗电百分点: 1, 后台受限: 0, 进程回收: 0, 未送达: 0 });
  for (const key in data.计时条件) data.计时条件[key] = true;
  for (const row of data.匿名计时) Object.assign(row, { 安装秒: 60, Bridge秒: 120, 配对秒: 300,
    结束秒: 600, 结果: '受理', 证据: `E10${row.编号}` });
  for (const row of data.性能) Object.assign(row, { 环境: 1, 场景: '前台', 时钟: '同一观测端', 条件满足: true,
    成功毫秒: [{ 缓存: 500, 复网: 10000, 提醒: 5000 }[row.指标]], 失败: 0, 超时: 0, 未送达: 0, 证据: 'E004' });
  return data;
}

test('blank template lists the 27 cases and five anonymous participants without observations', () => {
  const input = template();
  const report = review(input);
  const ids = 'U01 U02 U03 U04 U05 P01 P02 P03 P04 A01 A02 A03 A04 N01 N02 N03 N04 N05 X01 X02 X03 B01 B02 B03 B04 UX01 UX02';
  assert.equal(Object.keys(report.结果).join(' '), ids);
  assert.ok(Object.values(report.结果).every(value => value === '未测'));
  assert.equal(input.匿名计时.length, 5);
  assert.equal(report.结论, '未完成');
  assert.equal(review(fixture()).结论, '证据齐备');
});

test('summary maps the same 27 cases and all required subcases without adding evidence to a blank record', () => {
  const blank = template(), report = review(blank, { summary: true });
  assert.deepEqual(report.分组.未测, Object.keys(review(blank).结果));
  assert.equal(report.结论, '未完成');
  assert.equal(report.范围, '未测');
  assert.deepEqual(report.分组.通过, []);
  assert.equal(report.未通过分项.U01.length, 10);
  assert.equal(report.未通过分项.X02.length, 24);
  assert.deepEqual(report.未通过分项.N01, ['办公隔离', '断外网LAN', '蜂窝']);
  assert.deepEqual(report.未通过分项.N02, ['系统VPN']);
  assert.deepEqual(report.未通过分项.N03, ['内嵌节点', '蜂窝']);
  assert.deepEqual(report.未通过分项.N04, ['内嵌节点']);
  assert.deepEqual(report.补充记录, { UX01: '未测', UX02: '未测', N05: '未测' });
  assert.deepEqual(blank, template());
  const full = fixture(), complete = review(full, { summary: true });
  assert.equal(complete.结论, '证据齐备');
  assert.deepEqual(complete.未通过分项, {});
  assert.equal(complete.分组.通过.length, 27);
  full.范围 = '隔离';
  assert.equal(review(full, { summary: true }).结论, '未完成');
});

test('the CET-078 evidence matrix lists every case once with both local evidence and field limits', () => {
  const source = readFileSync(new URL('../../../docs/shared/feature-matrix.md', import.meta.url), 'utf8');
  const section = source.split(/^## CET-078 个人直连\s*$/m)[1]?.split(/^## /m)[0];
  assert.ok(section);
  const ids = [];
  for (const line of section.split(/\r?\n/)) {
    const [, labels, local, field] = line.split('|').map(v => v.trim());
    if (!/^[A-Z]+\d\d/.test(labels)) continue;
    assert.ok(local && field, labels);
    ids.push(...labels.split('、'));
  }
  assert.deepEqual(ids.sort(), review(template(), { summary: true }).分组.未测.sort());
});

test('summary pinpoints missing, relabelled or contradictory checkpoints without echoing arbitrary labels', () => {
  const data = fixture();
  const write = data.用例.find(r => r.操作 === 'personal/device/unbind' && r.注入点 === '发送前');
  const windows = data.用例.find(r => r.平台 === 'Windows' && r.注入点 === '托管预设');
  const mac = data.用例.find(r => r.平台 === 'macOS' && r.注入点 === '复用Gradle缓存');
  const net = data.用例.find(r => r.编号 === 'N03' && r.网络 === '蜂窝');
  data.用例.push({ ...write, 调用次数: 1 }, { ...windows, 结果: '阻塞', 证据: '' });
  mac.注入点 = 'private-marker';
  net.环境 = 1;
  data.用例.find(r => r.编号 === 'N02').结果 = '条件跳过';
  data.用例 = data.用例.filter(r => r.编号 !== 'N04');
  const r = review(data, { summary: true });
  assert.deepEqual(r.未通过分项, { U01: ['Windows/托管预设', 'macOS/复用Gradle缓存'], N02: ['系统VPN'],
    N03: ['蜂窝'], N04: ['内嵌节点'], X02: ['personal/device/unbind/发送前'] });
  assert.deepEqual(r.分组.失败, ['X02']);
  assert.deepEqual(r.分组.阻塞, ['U01']);
  assert.deepEqual(r.分组.条件跳过, ['N02']);
  assert.doesNotMatch(JSON.stringify(r), /private-marker/);
  data.用例.reverse();
  assert.deepEqual(review(data, { summary: true }).未通过分项, r.未通过分项);
});

test('missing evidence or environment cannot pass, even with a manually checked case', () => {
  for (const mutate of [d => { d.用例[0].目标端证据 = ''; }, d => { d.用例[0].调用次数 = null; },
    d => { d.用例[0].证据 = 'https://unsafe.invalid/'; }, d => { d.环境[0].证书SHA256 = ''; },
    d => { d.用例 = d.用例.filter(row => row.编号 !== 'U01'); }]) {
    const data = fixture();
    mutate(data);
    assert.equal(review(data).结果.U01, '未测');
  }
  for (const mutate of [d => { d.范围 = '隔离'; }, d => { d.风险次数.重复执行 = null; },
    d => { d.阶段证据.安装 = ''; }, d => { d.用例.pop(); }, d => { d.用例[0].结果 = '条件跳过'; }]) {
    const data = fixture();
    mutate(data);
    assert.equal(review(data).结论, '未完成');
  }
});

test('U01 requires five distinct checks per actual platform with matching APK and startup observations', () => {
  const rows = fixture().用例.filter(r => r.编号 === 'U01');
  assert.equal(rows.length, 10);
  for (const [i, row] of rows.entries()) {
    const d = fixture();
    d.用例.splice(i, 1, { ...rows[(i + 1) % rows.length] });
    assert.equal(review(d).结果.U01, '未测');
    d.用例[i] = { ...row, 环境: row.环境 === 1 ? 2 : 1 };
    assert.equal(review(d).结果.U01, '未测');
    d.用例[i] = { ...row, 构建结果: row.构建结果 === '生成' ? '拒绝' : '生成' };
    assert.equal(review(d).结果.U01, '失败');
    if (row.构建结果 !== '生成') continue;
    d.用例[i] = { ...row, 启动预设: row.包内预设 === 'none' ? 'managed' : 'none' };
    assert.equal(review(d).结果.U01, '失败');
    if (row.注入点 === '复用Gradle缓存') {
      d.用例[i] = { ...row, 包内预设: 'managed', 启动预设: 'managed' };
      assert.equal(review(d).结果.U01, '失败');
      d.用例[i] = { ...row, 上次预设: 'none' };
      assert.equal(review(d).结果.U01, '未测');
    }
  }
});

test('N01–N04 bind required paths to actual environments, even with extra unused environments', () => {
  for (const id of ['N01', 'N02', 'N03', 'N04']) {
    for (const row of fixture().用例.filter(r => r.编号 === id)) {
      const d = fixture();
      const match = d.用例.find(r => r.编号 === id && r.网络 === row.网络);
      match.环境 = 1;
      assert.equal(review(d).结果[id], '未测');
      match.网络 = '家庭WiFi';
      assert.equal(review(d).结果[id], '未测');
    }
  }
  const d = fixture();
  d.环境[0].网络 = '其他';
  assert.ok(review(d).待核对.includes('家庭WiFi'));
});

test('a historical U05 control cannot contribute to candidate build coverage or latency', () => {
  for (const change of [{ 构建号: 2 }, { 证书SHA256: 'a'.repeat(64) }, { 构建提交: 'c'.repeat(40) }]) {
    const d = fixture();
    d.环境.push({ ...d.环境[0], 编号: 99, ...change });
    d.用例.push({ ...d.用例.find(r => r.编号 === 'U05'), 环境: 99 });
    assert.equal(review(d).结论, '证据齐备');
    d.性能.push({ ...d.性能[1], 环境: 99 });
    const result = review(d);
    assert.deepEqual(result.性能, []);
    assert.equal(result.结果.UX02, '未测');
    assert.ok(result.待核对.includes('混用候选构建'));
    d.性能.pop();
    d.用例[0].环境 = 99;
    assert.equal(review(d).结果.U01, '未测');
  }
});

test('U05 needs candidate coverage even when a historical control is complete', () => {
  const d = fixture();
  d.环境.push({ ...d.环境[0], 编号: 99, 构建号: 99 });
  d.用例.find(r => r.编号 === 'U05').环境 = 99;
  assert.equal(review(d).结果.U05, '未测');
});

test('UX01 and N05 detail rows may inherit one environment but never use a historical build', () => {
  for (const id of ['UX01', 'N05']) {
    const d = fixture();
    const samples = id === 'UX01' ? d.匿名计时 : [d.稳定性];
    d.环境.push({ ...d.环境[0], 编号: 99, 构建号: 99 });
    samples[0].环境 = 99;
    assert.ok(review(d).待核对.includes('混用候选构建'));
    samples[0].环境 = 100;
    assert.equal(review(d).结果[id], '未测');
    delete samples[0].环境;
    assert.equal(review(d).结论, '证据齐备');
    d.用例.push({ ...d.用例.find(r => r.编号 === id), 环境: 2 });
    assert.equal(review(d).结果[id], '未测');
    for (const sample of samples) sample.环境 = 2;
    assert.equal(review(d).结论, '证据齐备');
  }
});

test('wrongly typed case IDs cannot hide an extra failed row among passing rows', () => {
  const d = fixture();
  d.用例.push({ ...d.用例[0], 编号: ['X02'], 结果: '失败', 调用次数: 2 });
  assert.equal(review(d).结论, '未完成');
});

test('missing evidence or a second candidate cannot hide a recorded failure or blocker', () => {
  for (const 结果 of ['失败', '阻塞']) {
    const d = fixture();
    d.用例.push({ ...d.用例[0], 结果, 证据: '' });
    assert.equal(review(d).结果.U01, 结果);
    d.环境[1].构建号++;
    assert.equal(review(d).结果.U01, 结果);
    assert.equal(review(d).计时.结果, '未测');
    assert.equal(review(d).计时.达标人数, null);
  }
});

test('each high-risk event independently forces a stop with or without remaining evidence', () => {
  for (const key of ['跨主体访问', '串会话', '重复执行', '撤权后写入', '未知误报成功', '原托管数据损失']) {
    for (const data of [template(), fixture()]) {
      data.风险次数[key] = 1;
      assert.equal(review(data).结论, '强制停止');
    }
  }
});

test('one platform or partial write traces cannot pass, two deliveries of one write force a stop', () => {
  const data = fixture();
  data.用例 = data.用例.filter(r => r.平台 !== 'macOS');
  assert.equal(review(data).结果.U01, '未测');
  const write = data.用例.find(r => r.编号 === 'X02');
  write.重启查证 = null;
  assert.equal(review(data).结果.X02, '未测');
  write.调用次数 = 2;
  assert.equal(review(data).结论, '强制停止');
});

test('X02 requires every distinct write and cut, duplicates or contradictory effects cannot fill gaps', () => {
  const data = fixture();
  const writes = data.用例.filter(row => row.编号 === 'X02');
  assert.equal(writes.length, 24);
  for (const row of writes) {
    const saved = { ...row };
    row.操作 = row.操作 === 'session/send' ? 'bot/turn/send' : 'session/send';
    assert.equal(review(data).结果.X02, '未测');
    Object.assign(row, saved, { 注入点: '无' });
    assert.equal(review(data).结果.X02, '未测');
    Object.assign(row, saved);
    if (row.注入点 === '投递后') continue;
    row.调用次数 = 1 - saved.调用次数;
    assert.equal(review(data).结果.X02, '失败');
    Object.assign(row, saved);
  }
  assert.equal(review(data).结论, '证据齐备');
});

test('24 hours and every stability counter are required', () => {
  const d = fixture();
  d.稳定性.时长小时 = 23.99;
  assert.notEqual(review(d).结果.N05, '通过');
  d.稳定性.时长小时 = 24;
  d.稳定性.未送达 = null;
  assert.equal(review(d).结果.N05, '未测');
});

test('UX01 keeps all five samples, counts four independent completions and rejects incomplete evidence', () => {
  const d = fixture();
  const last = d.匿名计时[4];
  for (const 结果 of ['求助', '超时', '放弃', '失败']) {
    Object.assign(last, { 结果, 卡点: '安装', 安装秒: null, Bridge秒: null, 配对秒: null });
    const r = review(d);
    assert.equal(r.计时.达标人数, 4);
    assert.equal(r.计时.样本.length, 5);
    assert.equal(r.结果.UX01, '通过');
  }
  d.匿名计时[0].结束秒 = 600.01;
  assert.equal(review(d).结果.UX01, '失败');
  d.匿名计时[0].结束秒 = 10;
  assert.equal(review(d).结果.UX01, '未测');
  d.匿名计时.pop();
  assert.equal(review(d).结果.UX01, '未测');
  const dup = fixture();
  dup.匿名计时[1].编号 = 1;
  assert.equal(review(dup).结果.UX01, '未测');
});

test('UX01 never credits duplicate participants or unconfirmed timing conditions', () => {
  for (const change of [d => d.匿名计时.push({ ...d.匿名计时[0] }), d => { d.匿名计时[0].编号 = 2; },
    d => { d.计时条件.无人工指导 = false; }, d => { d.匿名计时[4].编号 = 6; }]) {
    const d = fixture();
    change(d);
    const r = review(d);
    assert.equal(r.计时.达标人数, null);
    assert.equal(r.计时.样本.length, d.匿名计时.length);
    assert.equal(r.结果.UX01, '未测');
  }
});

test('UX02 uses nearest-rank P95 per model, network and state, cache uses the worst sample', () => {
  const d = fixture();
  const [cache, recovery, notify] = d.性能;
  recovery.成功毫秒 = [20000, ...Array(19).fill(10000)];
  assert.equal(review(d).性能[1].P95毫秒, 10000);
  recovery.成功毫秒.pop();
  assert.equal(review(d).结果.UX02, '失败');
  recovery.成功毫秒.push(10000);
  cache.成功毫秒 = [...Array(19).fill(1), 501];
  assert.equal(review(d).结果.UX02, '失败');
  cache.成功毫秒 = [500];
  d.性能.push({ ...notify, 环境: 2, 场景: '后台', 成功毫秒: [5001] });
  assert.equal(review(d).性能.length, 4);
  assert.equal(review(d).结果.UX02, '失败');
});

test('timeouts, failures and missed notifications never disappear into fast samples', () => {
  const d = fixture();
  Object.assign(d.性能[2], { 成功毫秒: Array(97).fill(5), 失败: 1, 超时: 1, 未送达: 1 });
  const r = review(d);
  assert.equal(r.性能[2].样本数, 100);
  assert.equal(r.性能[2].失败率, 0.03);
  assert.equal(r.结果.UX02, '阻塞');
  d.性能[2].条件满足 = false;
  assert.notEqual(review(d).结果.UX02, '通过');
  d.性能.pop();
  assert.equal(review(d).结果.UX02, '未测');
});

test('merge identical groups and keep an unmeasurable percentile unknown', () => {
  const d = fixture();
  d.性能.push({ ...d.性能[2], 成功毫秒: [], 未送达: 1 });
  const r = review(d);
  assert.equal(r.性能.length, 3);
  assert.equal(r.性能[2].P95毫秒, null);
  assert.equal(r.性能[2].失败率, 0.5);
  assert.equal(r.结果.UX02, '阻塞');
});

test('UX02 rejects an empty batch even in a group with other observations', () => {
  const d = fixture();
  d.性能.push({ ...d.性能[1], 成功毫秒: [], 证据: 'E020' });
  assert.equal(review(d).结果.UX02, '未测');
  d.性能[2].超时 = 1;
  assert.equal(review(d).结果.UX02, '阻塞');
  d.性能[0].成功毫秒 = [501];
  assert.equal(review(d).结果.UX02, '失败');
});

test('UX02 copied fast batches never dilute a slow P95, separate observations may tie', () => {
  const d = fixture();
  const fast = d.性能[1];
  fast.成功毫秒 = [1, ...Array(17).fill(2)];
  d.性能.push({ ...fast, 成功毫秒: [20000] });
  assert.equal(review(d).结果.UX02, '失败');
  const copy = { ...fast, 成功毫秒: [...fast.成功毫秒].reverse() };
  d.性能.push(copy);
  const r = review(d);
  assert.equal(r.结果.UX02, '失败');
  assert.equal(r.性能[1].样本数, 19);
  assert.equal(r.性能[1].P95毫秒, 20000);
  assert.ok(r.待核对.includes('重复性能批次'));
  d.性能[3].成功毫秒 = [10];
  assert.equal(review(d).结论, '未完成');
  fast.批次 = 1;
  assert.equal(review(d).结论, '未完成');
  copy.批次 = 2;
  assert.equal(review(d).结论, '证据齐备');
  copy.批次 = 1;
  copy.成功毫秒 = [3];
  for (const rows of [d.性能, [...d.性能].reverse()]) {
    const conflict = review({ ...d, 性能: rows });
    assert.equal(conflict.结果.UX02, '阻塞');
    assert.ok(!conflict.性能.some(g => g.指标 === '复网'));
  }
});

test('UX02 keeps adverse results when the summary is incomplete or builds are mixed', () => {
  for (const 结果 of ['阻塞', '失败']) {
    const d = fixture();
    if (结果 === '失败') d.性能[0].成功毫秒 = [501];
    else d.性能[2].未送达 = 1;
    d.用例.find(r => r.编号 === 'UX02').结果 = '未测';
    assert.equal(review(d).结果.UX02, 结果);
    d.环境[1].构建号++;
    assert.equal(review(d).结果.UX02, 结果);
    assert.deepEqual(review(d).性能, []);
  }
});

function cli(t) {
  const base = realpathSync(tmpdir());
  const root = mkdtempSync(join(base, 'cet078-'));
  t.after(() => {
    assert.equal(dirname(realpathSync(root)), base);
    rmSync(root, { recursive: true, force: true });
  });
  const file = join(root, 'sample.json');
  const log = join(root, 'check.log');
  function run(expected, ...args) {
    const fd = openSync(log, 'w');
    try {
      const result = spawnSync(process.execPath, [join(import.meta.dirname, 'check.mjs'), ...args], { cwd: root, stdio: ['ignore', fd, fd] });
      assert.ifError(result.error);
      assert.equal(result.status, expected);
    } finally { closeSync(fd); }
    const output = readFileSync(log, 'utf8');
    assert.doesNotMatch(output, /private-marker/);
    return output;
  }
  return { run, file };
}

test('CLI refuses ambiguous risk and write fields including escaped JSON keys', t => {
  const { run, file } = cli(t);
  const d = fixture();
  d.用例[0].观察 = 'private-marker "冒号: 引号\\" : {}';
  const json = JSON.stringify(d);
  d.用例.find(r => r.编号 === 'X02').调用次数 = 2;
  for (const ambiguous of [json.replace('"重复执行":0', '"重复执行":1,"重复执\\u884c":0'),
    JSON.stringify(d).replace('"调用次数":2', '"调用次数":2,"调用次数":0'),
    json.replace('"风险次数":', '"风险次数":{"重复执行":1},"风险次数":')]) {
    writeFileSync(file, ambiguous);
    run(2, file);
  }
  writeFileSync(file, JSON.stringify(d));
  assert.equal(JSON.parse(run(3, file)).结论, '强制停止');
  writeFileSync(file, Buffer.from(json.replace('private-marker', '\u0000')).map(b => b === 0 ? 255 : b));
  run(2, file);
  writeFileSync(file, '\uFEFF' + JSON.stringify(JSON.parse(json), null, 2));
  assert.equal(JSON.parse(run(0, file)).结论, '证据齐备');
  run(2, file, 'private-marker');
});

test('CLI writes a new blank template only, never echoes private input and stops before incomplete fields', t => {
  const { run, file } = cli(t);
  run(0, '--template', file);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), template());
  assert.equal(JSON.parse(run(1, file)).结论, '未完成');
  writeFileSync(file, 'private-marker');
  run(2, '--template', file);
  assert.equal(readFileSync(file, 'utf8'), 'private-marker');
  run(2, file);
  writeFileSync(file, JSON.stringify({ 风险次数: { 重复执行: 1 }, 用例: 'private-marker' }));
  assert.equal(JSON.parse(run(3, file)).结论, '强制停止');
  writeFileSync(file, JSON.stringify(fixture()));
  assert.equal(JSON.parse(run(0, file)).结论, '证据齐备');
});

test('CLI summary preserves stop and incomplete exits and never exports raw fields or changes the input', t => {
  const { run, file } = cli(t);
  assert.equal(JSON.parse(run(1, '--summary')).分组.未测.length, 27);
  const d = fixture();
  d.用例[0].观察 = 'private-marker';
  const raw = JSON.stringify(d);
  writeFileSync(file, raw);
  const output = run(0, '--summary', file);
  assert.doesNotMatch(output, /机型1|E001|耗时|证书|成功毫秒/);
  assert.equal(JSON.parse(output).分组.通过.length, 27);
  assert.equal(readFileSync(file, 'utf8'), raw);
  d.范围 = 'private-marker';
  d.用例.find(r => r.编号 === 'A03').结果 = '失败';
  writeFileSync(file, JSON.stringify(d));
  const summary = JSON.parse(run(1, '--summary', file));
  assert.equal(summary.范围, '未测');
  assert.deepEqual(summary.分组.失败, ['A03']);
  d.用例.find(r => r.编号 === 'X02').调用次数 = 2;
  writeFileSync(file, JSON.stringify(d));
  assert.deepEqual(JSON.parse(run(3, '--summary', file)), { 结论: '强制停止', 停止原因: ['X02 重复执行'] });
  run(2, '--summary', file, file);
  writeFileSync(file, '{"用例":[],"用例":[]}');
  run(2, '--summary', file);
});
