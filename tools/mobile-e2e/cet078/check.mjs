import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PERSONAL_WRITES } from '../../../packages/mobile-protocol/lib/personal-rpc.js';

const cases = {
  U01: 'Windows、macOS 交替构建托管与空预设，测半配、非法地址和旧缓存，核对包内值及启动选择。',
  U02: '从 0.7.17（43）同签名覆盖，核对账号、登记、公钥、节点、地址、授权、偏好、缓存和草稿，无重复接入。',
  U03: '注入来源冲突、未知版本、退役中断和密存故障，保留原身份，不建新钥或跳到个人新装。',
  U04: '断开平台，分别测 404、握手前 503、发出 offer 后失联、坏签名和过期租约，禁止转个人拨号。',
  U05: '交叉新旧 App 和目标，核对托管工作台、Bot、审批、文件、连接器、推送与更新，无多余监听或节点。',
  P01: '正确类型、短码一致，双端任意确认顺序只绑定一次，拒绝或超时无业务数据。',
  P02: '重放、抢扫、重启旧码、取消后晚到、类型错误和跨用途签名均拒绝。',
  P03: '换 IP 保留可信身份，换 pin、公钥或私钥拦截，密存不可读时不重新配对。',
  P04: '在线、离线和传输中撤销，确认旧连接与修订失效，换机不继承凭据。',
  A01: '无平台同网安装、选会话、收发文本与流式回复，空历史不误清，未授权会话不可见。',
  A02: '同名工作区、未分组、切目录、共享历史域下新建与发送均按实际环境核权。',
  A03: '同名工具、继续态提问、Web 抢答、过期卡及回执丢失，核对仅正确决定结算。',
  A04: '测交付物替换、链接越界、分片断网和选目录时撤权，无混版、越权读取或继续保存。',
  N01: '隔离 Wi-Fi、防火墙、断外网 LAN、无备用路切蜂窝和拒绝局域网权限，分别检查恢复指引。',
  N02: '系统 Tailscale 和自备 VPN 下测路由冲突、错误 pin，不借托管节点，身份失败不换路。',
  N03: '手机不装官方客户端，电脑浏览器确认手机节点，核对分配地址、访问边界、蜂窝连通及重启。',
  N04: '替换链接、选错网络、重认证、管理员拒绝、入网后取消、节点残留，核对两层撤销和 LAN。',
  N05: '同一任务锁屏审批、定位、丢回执、切网、恢复和查看交付物，持续观察 24 小时。',
  X01: '同名目标、切换中强杀、旧通知冷启、数据晚到，仅当前环境可接收和显示。',
  X02: '每项写入分别在发送前、投递后、提交后回执前断开，重启按原号查证次数和结果，不自动重做。',
  X03: '转托管、恢复旧备份和关闭个人入口，保持单写者、旧授权失效及原数据可用。',
  B01: '无平台、无 DSH 空目录创建唯一 Bot，重启不重复，目录混用、钥丢失或锁占用时停止。',
  B02: '测可用模型、错误密钥、额度不足、模型移除及切换，历史可读，不擅自改选或上传凭据。',
  B03: '话题分页、流缺口、回合前后重启及重装，区分 not_dispatched、unknown、终态及重新授权历史。',
  B04: '验证无法继承记忆、发邮件、执行计划或派发电脑，检查实际工具和后台工作器，撤权后停止传回。',
  UX01: '五人独立从开始获取安装包到电脑按请求号确认首条消息受理，至少四人不超过 600 秒。',
  UX02: '有效缓存首次文字可读 ≤500 毫秒，复网可交互 P95 ≤10 秒，审批到系统提醒 P95 ≤5 秒。',
};
const limits = { 缓存: 500, 复网: 10000, 提醒: 5000 };
const risks = ['跨主体访问', '串会话', '重复执行', '撤权后写入', '未知误报成功', '原托管数据损失'];
const stages = ['签名', '构建', '分发', '安装', '实际加载', '跨端联调'];
const cuts = ['发送前', '投递后', '提交后回执前'];
const platforms = ['Windows', 'macOS'];
const builds = ['托管预设', '空预设', '半配', '非法地址', '复用Gradle缓存'];
const networks = { N01: ['办公隔离', '断外网LAN', '蜂窝'], N02: ['系统VPN'], N03: ['内嵌节点', '蜂窝'], N04: ['内嵌节点'] };
const conditions = ['首次使用Cetus', '已有可用DSH和模型', '同一下载入口', '无预装Bridge', '无预配对', '无人工指导'];
const blank = keys => Object.fromEntries(keys.map(key => [key, null]));

export function template() {
  return {
    范围: '未测', 阶段证据: blank(stages), 风险次数: blank(risks),
    环境: [{ 编号: 1, 平台: '', 构建提交: '', 证书SHA256: '', 构建号: null, 宿主: '', 装载包: '', 节点版本: '',
      机型: '', 系统: '', 网络: '', SDK: '', 授权: '' }],
    用例: Object.entries(cases).flatMap(([编号, 目标]) => {
      const row = { 编号, 目标, 环境: null, 注入点: '', 观察: '', 调用次数: null, 耗时毫秒: null, 证据: '', 目标端证据: '', 结果: '未测' };
      if (编号 === 'U01') return platforms.flatMap(平台 => builds.map(注入点 => ({ ...row, 平台, 注入点,
        构建结果: '', 包内预设: '', 启动预设: '', ...(注入点 === '复用Gradle缓存' ? { 上次预设: '', 本次预设: '' } : {}) })));
      if (networks[编号]) return networks[编号].map(网络 => ({ ...row, 网络 }));
      if (编号 !== 'X02') return [row];
      return PERSONAL_WRITES.flatMap(操作 => cuts.map(注入点 => ({ ...row, 操作, 注入点, 授权证据: '', 重启查证: '', 撤权证据: '' })));
    }),
    稳定性: blank(['环境', '时长小时', '耗电百分点', '后台受限', '进程回收', '未送达']),
    计时条件: blank(conditions),
    匿名计时: Array.from({ length: 5 }, (_, i) => ({ 编号: i + 1, 环境: null, 安装秒: null, Bridge秒: null, 配对秒: null,
      结束秒: null, 结果: '未测', 卡点: '', 证据: '' })),
    性能: Object.keys(limits).map(指标 => ({ 指标, 环境: null, 批次: null, 场景: '', 时钟: '', 条件满足: null,
      成功毫秒: [], 失败: null, 超时: null, 未送达: null, 证据: '' })),
  };
}

const count = n => Number.isSafeInteger(n) && n >= 0;
const duration = n => Number.isFinite(n) && n >= 0;
const ref = v => typeof v === 'string' && /^E\d{3,8}$/.test(v);
const text = v => typeof v === 'string' && v.trim() && !/https?:|:\/\/|@|\bBearer\b|\b(?:\d{1,3}\.){3}\d{1,3}\b/i.test(v);
const validEnv = e => platforms.includes(e.平台) && typeof e.构建提交 === 'string' && /^[0-9a-f]{7,64}$/i.test(e.构建提交)
  && typeof e.证书SHA256 === 'string' && /^[0-9a-f]{64}$/i.test(e.证书SHA256) && count(e.构建号) && e.构建号 > 0
  && typeof e.机型 === 'string' && /^机型\d{1,3}$/.test(e.机型)
  && ['家庭WiFi', '办公隔离', '断外网LAN', '蜂窝', '系统VPN', '内嵌节点', '其他'].includes(e.网络)
  && [e.宿主, e.装载包, e.节点版本, e.系统, e.SDK, e.授权].every(text);

function buildResult(r) {
  if (r.结果 !== '通过') return worst([r.结果]);
  if (!['拒绝', '生成'].includes(r.构建结果)) return '未测';
  if (['半配', '非法地址'].includes(r.注入点)) {
    return r.构建结果 === '拒绝' && !r.包内预设 && !r.启动预设 ? '通过' : '失败';
  }
  if (r.构建结果 !== '生成') return '失败';
  const valid = v => ['managed', 'none'].includes(v);
  if (!valid(r.包内预设) || !valid(r.启动预设)) return '未测';
  if (r.包内预设 !== r.启动预设) return '失败';
  if (r.注入点 === '复用Gradle缓存') {
    if (!valid(r.上次预设) || !valid(r.本次预设) || r.上次预设 === r.本次预设) return '未测';
    return r.本次预设 === r.包内预设 ? '通过' : '失败';
  }
  return r.包内预设 === (r.注入点 === '托管预设' ? 'managed' : 'none') ? '通过' : '失败';
}

function timing(data, eligible) {
  const rows = data.匿名计时 ?? [];
  const ready = eligible && conditions.every(key => data.计时条件?.[key] === true)
    && rows.length === 5 && [1, 2, 3, 4, 5].every(id => rows.some(r => r.编号 === id));
  const samples = rows.map(r => {
    const accepted = r.结果 === '受理';
    const steps = [r.安装秒, r.Bridge秒, r.配对秒];
    const valid = ref(r.证据) && duration(r.结束秒) && (accepted ||
      (['求助', '超时', '放弃', '失败'].includes(r.结果) && text(r.卡点)))
      && steps.every((s, i) => (!accepted && s == null) || (duration(s) && s <= r.结束秒 &&
        (i === 0 || duration(steps[i - 1]) && s >= steps[i - 1])));
    return { 编号: [1, 2, 3, 4, 5].includes(r.编号) ? r.编号 : null, 结果: valid ? r.结果 : '未测', 总秒数: valid ? r.结束秒 : null,
      独立达标: ready && valid ? accepted && r.结束秒 <= 600 : null };
  });
  const passed = ready && samples.every(s => s.独立达标 !== null) ? samples.filter(s => s.独立达标).length : null;
  return { 样本: samples, 达标人数: passed, 结果: passed === null ? '未测' : passed >= 4 ? '通过' : '失败' };
}

const buildKey = e => [e.构建提交.toLowerCase(), e.证书SHA256.toLowerCase(), e.构建号].join('/');

function metrics(rows, environments, mixed, missing) {
  const groups = new Map();
  const batches = new Map(), observations = new Map(), conflicts = new Set();
  let incomplete = mixed, duplicate = false;
  for (const r of rows) {
    const e = environments.get(r.环境);
    if (!e || typeof r.指标 !== 'string' || !Object.hasOwn(limits, r.指标) || !['前台', '后台', '进程回收'].includes(r.场景)
      || !['同一观测端', '已对齐'].includes(r.时钟) || typeof r.条件满足 !== 'boolean' || !ref(r.证据)
      || !Array.isArray(r.成功毫秒) || !r.成功毫秒.every(duration) || ![r.失败, r.超时, r.未送达].every(count)
      || !(r.成功毫秒.length || r.失败 || r.超时 || r.未送达) || (r.批次 != null && (!count(r.批次) || !r.批次))) {
      incomplete = true;
      continue;
    }
    const key = [buildKey(e), r.指标, e.机型, e.网络, r.场景, r.条件满足].join('/');
    // Legacy rows have no batch ID. Compare the whole observation, never individual equal durations.
    const source = `${key}/${r.证据}`;
    const sample = JSON.stringify([r.失败, r.超时, r.未送达, [...r.成功毫秒].sort((a, b) => a - b)]);
    const observation = `${source}/${sample}`;
    const numbered = r.批次 != null;
    if (observations.has(observation) && observations.get(observation) !== numbered) conflicts.add(key);
    observations.set(observation, numbered);
    const batch = `${source}/${r.批次 ?? sample}`;
    if (batches.has(batch)) {
      if (batches.get(batch) !== sample) conflicts.add(key);
      else duplicate = true;
      continue;
    }
    batches.set(batch, sample);
    const g = groups.get(key) ?? { 指标: r.指标, 机型: e.机型, 网络: e.网络, 场景: r.场景, 条件满足: r.条件满足,
      成功: [], 失败: 0, 超时: 0, 未送达: 0 };
    for (const ms of r.成功毫秒) g.成功.push(ms);
    for (const k of ['失败', '超时', '未送达']) g[k] += r[k];
    groups.set(key, g);
  }
  for (const key of conflicts) groups.delete(key);
  const stats = [...groups.values()].map(({ 成功, ...g }) => {
    const failures = g.失败 + g.超时 + g.未送达;
    const n = 成功.length + failures;
    成功.sort((a, b) => a - b);
    // 无耗时的失败排在有耗时的样本之后，落到该区间的分位不可测。
    const p95 = 成功[Math.ceil(0.95 * n) - 1] ?? null;
    const value = g.指标 === '缓存' ? 成功.at(-1) : p95;
    const result = !n ? '未测' : !g.条件满足 ? '条件跳过' : value > limits[g.指标] ? '失败' : failures ? '阻塞' : '通过';
    return { ...g, 样本数: n, 成功数: 成功.length, 失败率: n ? failures / n : null,
      P95毫秒: p95, 最大毫秒: 成功.at(-1) ?? null, 结果: result };
  });
  if (duplicate) missing.push('重复性能批次');
  const results = stats.filter(g => g.结果 !== '条件跳过').map(g => g.结果);
  if (conflicts.size) {
    missing.push('性能批次冲突');
    results.push('阻塞');
  }
  for (const key in limits) if (!stats.some(g => g.指标 === key && g.条件满足)) incomplete = true;
  if (incomplete || duplicate) results.push('未测');
  return { stats: mixed ? [] : stats, result: worst(results) };
}

const statuses = ['失败', '阻塞', '未测', '条件跳过', '通过'];
const worst = values => statuses.find(v => values.includes(v)) ?? '未测';

// Describe only fixed template labels. A duplicate passing observation cannot hide a bad one.
function gaps(rows, states) {
  const missing = {};
  for (const item of template().用例) {
    const id = item.编号;
    const fields = id === 'U01' ? ['平台', '注入点'] : id === 'X02' ? ['操作', '注入点'] : item.网络 ? ['网络'] : null;
    if (!fields) continue;
    const matches = rows.filter(r => r.编号 === id && fields.every(field => r[field] === item[field]));
    if (!matches.length || matches.some(r => states.get(r) !== '通过')) {
      (missing[id] ??= []).push(fields.map(field => item[field]).join('/'));
    }
  }
  return missing;
}

export function review(data, { summary = false } = {}) {
  const rows = data.用例 ?? [];
  const stop = risks.filter(key => data.风险次数?.[key] > 0);
  if (Array.isArray(rows) && rows.some(r => r?.编号 === 'X02' && r.调用次数 > 1)) stop.push('X02 重复执行');
  if (stop.length) return { 结论: '强制停止', 停止原因: stop };
  const environments = new Map();
  const missing = stages.filter(key => !ref(data.阶段证据?.[key]));
  if (data.范围 !== '现场') missing.push('现场记录');
  if (risks.some(key => data.风险次数?.[key] !== 0)) missing.push('风险核对');
  const seen = new Set();
  for (const e of data.环境 ?? []) {
    if (seen.has(e.编号) || !count(e.编号) || !validEnv(e)) {
      environments.delete(e.编号);
      missing.push('环境记录');
    } else environments.set(e.编号, e);
    seen.add(e.编号);
  }
  // Old APKs may appear as U05 controls only. Never pool different candidates for a percentile.
  const candidate = new Set();
  const s = data.稳定性 ?? {};
  for (const r of [...rows.filter(row => row.编号 !== 'U05'), ...(data.性能 ?? []), ...(data.匿名计时 ?? []), s]) {
    const e = environments.get(r.环境);
    if (e) candidate.add(buildKey(e));
  }
  if (candidate.size > 1) missing.push('混用候选构建');
  function linked(id, samples) {
    const refs = new Set(rows.filter(r => r.编号 === id).map(r => r.环境));
    const [only] = refs;
    return samples.every(r => r.环境 == null ? refs.size === 1 && environments.has(only)
      : refs.has(r.环境) && environments.has(r.环境));
  }
  const clock = timing(data, candidate.size === 1 && linked('UX01', data.匿名计时 ?? []));
  const performance = metrics(data.性能 ?? [], environments, candidate.size > 1, missing);
  const stability = !linked('N05', [s]) || !duration(s.时长小时) || !duration(s.耗电百分点) || ![s.后台受限, s.进程回收, s.未送达].every(count)
    ? '未测' : s.时长小时 < 24 ? '阻塞' : '通过';
  const extra = { UX01: clock.结果, UX02: performance.result, N05: stability };
  const results = {};
  const rowStates = summary ? new Map() : null;
  const seenBuilds = new Set(), seenNetworks = new Set();
  let home = false, candidateU05 = false;
  const writes = new Set();
  if (rows.some(r => typeof r.编号 !== 'string' || !Object.hasOwn(cases, r.编号))) missing.push('未知用例');
  for (const id in cases) {
    const casesForId = rows.filter(r => r.编号 === id);
    const states = casesForId.map(r => {
      const e = environments.get(r.环境);
      if (!e || r.目标 !== cases[id] || !text(r.注入点) || !text(r.观察) || !count(r.调用次数) || !duration(r.耗时毫秒)
        || !ref(r.证据) || !ref(r.目标端证据)) return '未测';
      if (id === 'U01') {
        if (e.平台 !== r.平台 || !builds.includes(r.注入点)) return '未测';
        seenBuilds.add(`${e.平台}/${r.注入点}`);
        return buildResult(r);
      }
      if (networks[id]) {
        if (r.网络 !== e.网络) return '未测';
        seenNetworks.add(`${id}/${e.网络}`);
      }
      if (id === 'U05' && candidate.has(buildKey(e))) candidateU05 = true;
      if (id !== 'U05' && e.网络 === '家庭WiFi' && r.结果 === '通过') home = true;
      if (id === 'X02') {
        if (!PERSONAL_WRITES.includes(r.操作) || !cuts.includes(r.注入点) || ![r.授权证据, r.重启查证, r.撤权证据].every(ref)) return '未测';
        writes.add(`${r.操作}/${r.注入点}`);
        if (r.结果 === '通过' && ((r.注入点 === '发送前' && r.调用次数 !== 0) || (r.注入点 === '提交后回执前' && r.调用次数 !== 1))) return '失败';
      }
      return worst([r.结果]);
    });
    casesForId.forEach((r, i) => {
      rowStates?.set(r, states[i]);
      if (r.结果 === '失败' || r.结果 === '阻塞') states.push(r.结果);
    });
    results[id] = worst(states);
    if (extra[id]) results[id] = worst([results[id], extra[id]]);
    if (candidate.size > 1 && results[id] === '通过') results[id] = '未测';
  }
  if (!candidateU05 && results.U05 === '通过') {
    missing.push('U05/候选构建');
    results.U05 = '未测';
  }
  if (seenBuilds.size !== platforms.length * builds.length) {
    missing.push('双平台构建');
    if (results.U01 === '通过') results.U01 = '未测';
  }
  if (!home) missing.push('家庭WiFi');
  for (const [id, required] of Object.entries(networks)) {
    for (const network of required) if (!seenNetworks.has(`${id}/${network}`)) {
      missing.push(`${id}/${network}`);
      if (results[id] === '通过') results[id] = '未测';
    }
  }
  if (writes.size !== PERSONAL_WRITES.length * cuts.length) {
    missing.push('各写操作三个中断点');
    if (results.X02 === '通过') results.X02 = '未测';
  }
  const complete = !missing.length && Object.values(results).every(status => status === '通过');
  const conclusion = complete ? '证据齐备' : '未完成';
  if (summary) return {
    结论: conclusion, 范围: ['现场', '隔离'].includes(data.范围) ? data.范围 : '未测',
    待核对: [...new Set(missing)],
    分组: Object.fromEntries(statuses.map(status => [status, Object.keys(results).filter(id => results[id] === status)])),
    未通过分项: gaps(rows, rowStates), 补充记录: extra,
  };
  return { 结论: conclusion, 待核对: missing, 结果: results, 计时: clock, 性能: performance.stats };
}

function readReport(path) {
  const source = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path));
  let members = 0;
  const data = JSON.parse(source, (_, value) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) members += Object.keys(value).length;
    return value;
  });
  // In valid JSON every colon outside a string starts one member. JSON.parse collapses duplicate keys.
  for (const [token] of source.matchAll(/"(?:[^"\\]|\\.)*"|:/g)) if (token === ':') members--;
  if (members !== 0) throw new Error('Duplicate JSON member');
  return data;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [arg, path] = process.argv.slice(2);
    const summary = arg === '--summary';
    if (process.argv.length > (arg === '--template' || summary ? 4 : 3)) throw new Error('Expected one report');
    if (arg === '--template') {
      const json = JSON.stringify(template(), null, 2) + '\n';
      if (path) writeFileSync(path, json, { flag: 'wx', mode: 0o600 });
      else process.stdout.write(json);
    } else {
      const input = summary ? path : arg;
      const data = input ? readReport(input) : template();
      const report = review(data, { summary });
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = { 证据齐备: 0, 未完成: 1, 强制停止: 3 }[report.结论];
    }
  } catch {
    console.error('无法处理验收记录。请检查 UTF-8、重复字段、字段类型和输出路径，模板不会覆盖已有文件。');
    process.exitCode = 2;
  }
}
