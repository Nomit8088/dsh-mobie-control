import { BOT_NODE_PRESENCE_MS, BRIDGE_RELEASE_DSH, UPGRADE_CAPABILITIES } from '@dsh-mobile/protocol';
import { CONSOLE_ROUTES, code, consoleTable, escape, hidden, page, rows, time, type ConsoleContext } from './platform-console.ts';
import type { UpgradeOperation, UpgradeSnapshot } from './platform-upgrade-ledger.ts';
import type { PlatformRelease, PlatformReleaseCatalog } from './platform-release.ts';
import { compareVersion } from './platform-release-contract.ts';
import type { PlatformVersionInventoryItem } from './platform-version.ts';
import type { TrustStatus } from './trust-authority.ts';
import { GATEWAY_VERSION } from './types.ts';

const signatureLabels = { verified: '离线签名已验证', missing: '缺少离线签名', invalid: '离线签名无效', expired: '离线签名已过期', unconfigured: '未配置信任公钥' };
const checkLabels = { passed: '通过', incompatible: '不兼容', unknown: '未知' };
const versionLabels = { newer: '有新版本', same: '版本相同', older: '候选版本较低', unknown: '版本未知' };
const bridgeVersionLabels = { newer: '候选版本更高，待本机核对', same: '登记版本与候选一致', older: '登记版本更高，请勿降级', unknown: '版本待核对' };
const distributionLabels = { latest: '达到或高于分发版本', behind: '落后', offline: '上报已过期', unreported: '未上报', unknown: '无法比较' };
const healthLabels = { healthy: '健康', degraded: '降级', unhealthy: '异常', unknown: '未知' };
type Product = 'bridge' | 'bot-runtime';
type Check = keyof typeof checkLabels;

function summary(release: PlatformRelease) {
  const { releaseId, version, versionCode, validatedAt, expiresAt, compatibility, artifacts } = release;
  return { releaseId, version, versionCode, validatedAt, expiresAt, compatibility,
    artifacts: artifacts.map(({ target, reference, sha256 }) => ({ target, reference, sha256 })) };
}

function instance(product: Product, item: PlatformVersionInventoryItem, dshVersion: string | null, candidate: PlatformRelease | undefined) {
  const { hostId, nodeId, version, hostContact, lastSeenAt, observedAt, authorized, observation } = item;
  const required = candidate?.compatibility;
  const missingCapabilities = observation && required ? (required.capabilities ?? []).filter(cap => !observation.capabilities.includes(cap)) : null;
  const checks: Record<string, Check> = {
    protocol: !observation || !required ? 'unknown' : observation.protocol === required.protocol ? 'passed' : 'incompatible',
    capabilities: !missingCapabilities ? 'unknown' : missingCapabilities.length ? 'incompatible' : 'passed',
  };
  if (product === 'bridge') {
    const exact = /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/;
    checks.dsh = !required || !exact.test(dshVersion ?? '') ? 'unknown'
      : dshVersion === BRIDGE_RELEASE_DSH ? 'passed' : 'incompatible';
  } else {
    checks.database = !observation?.databaseVersion || !required?.minDatabaseVersion ? 'unknown'
      : observation.databaseVersion >= required.minDatabaseVersion ? 'passed' : 'incompatible';
  }
  const comparison = candidate && version ? compareVersion(version, candidate.version) : null;
  const versionStatus: keyof typeof versionLabels = comparison === null ? 'unknown' : comparison > 0 ? 'newer' : comparison < 0 ? 'older' : 'same';
  const missingUpgradeCapabilities = observation ? UPGRADE_CAPABILITIES[product].filter(cap => !observation.upgradeCapabilities.includes(cap)) : null;
  return { hostId, nodeId, version, dshVersion, versionStatus, hostContact, lastSeenAt, authorized, observedAt,
    lastReportedAt: item.lastReportedAt, observation, missingUpgradeCapabilities, missingCapabilities, checks };
}

export function queryUpgrades(items: PlatformVersionInventoryItem[], catalog: PlatformReleaseCatalog | undefined, trust: TrustStatus | undefined, now: number,
  ledger?: UpgradeSnapshot) {
  const snapshot = catalog?.list();
  const feed = (product: string) => snapshot?.feeds.find(f => f.product === product);
  const pending = (product: string) => snapshot?.operations.find(o => o.product === product && ['prepared', 'materialized', 'activated', 'unknown'].includes(o.phase))?.operationId ?? null;
  const current = (product: string) => {
    const releaseId = feed(product)?.releaseId;
    return snapshot?.releases.find(r => r.product === product && r.releaseId === releaseId && r.status === 'published'
      && (product !== 'bridge' || r.compatibility.dsh === BRIDGE_RELEASE_DSH));
  };
  const live = current('app');
  const appFrozen = feed('app')?.frozen ?? false;
  const distribution = { latest: 0, behind: 0, offline: 0, unreported: 0, unknown: 0 };
  for (const item of items) {
    if (item.product !== 'app' || !item.registrationId) continue;
    if (item.status === 'never') distribution.unreported++;
    else if (item.status === 'offline') distribution.offline++;
    else if (item.versionCode === null || !live?.versionCode || appFrozen) distribution.unknown++;
    else if (item.versionCode < live.versionCode) distribution.behind++;
    else distribution.latest++;
  }
  const dsh = new Map(items.filter(item => item.product === 'dsh').map(item => [item.hostId, item.version]));
  function group(product: Product) {
    const release = current(product);
    const signature = release && catalog ? catalog.signatureStatus(release) : null;
    const frozen = feed(product)?.frozen ?? false;
    const digest = !!release?.artifacts.length && release.artifacts.every(a => /^[a-f0-9]{64}$/.test(a.sha256));
    const pendingId = pending(product);
    const verified = signature === 'verified' && digest && !frozen && !pendingId && release?.validatedAt != null
      && (release.expiresAt === null || release.expiresAt > now);
    return { product, frozen, pendingId, candidate: release ? { ...summary(release), signature, digest } : null,
      instances: items.filter(item => item.product === product).map(item => instance(product, item,
        item.hostId ? dsh.get(item.hostId) ?? null : null, verified ? release : undefined)) };
  }
  return { now, catalogAvailable: !!snapshot, agents: ledger?.agents ?? [], operations: ledger?.operations ?? [],
    app: { live: live ? summary(live) : null, frozen: appFrozen, pendingId: pending('app'), distribution,
      drafts: snapshot?.releases.filter(r => r.product === 'app' && r.status === 'draft').map(summary) ?? [],
      operations: snapshot?.operations.filter(op => op.product === 'app').map(({ operationId, releaseId, action, phase, createdAt }) =>
        ({ operationId, releaseId, action, phase, createdAt })) ?? [] },
    bridge: group('bridge'), botRuntime: group('bot-runtime'),
    gateway: { version: GATEWAY_VERSION, trust: trust ? { status: trust.level, reason: trust.impactReason,
      timeToImpactMs: Math.max(0, trust.impactAt - trust.now) } : null } };
}

type Snapshot = ReturnType<typeof queryUpgrades>;
const releaseLink = (id: string, text: string) => `<a href="${CONSOLE_ROUTES.releases}/items/${encodeURIComponent(id)}">${escape(text)}</a>`;
const list = (items: readonly string[] | undefined) => items ? escape(items.join('、') || '无') : '未知';

const bridgeGuide = `<p>Gateway 不执行 Bridge 升级。离线签名仅覆盖发布清单，Git 来源和实际安装需在本机核对。</p>
  <details class="fold"><summary>本机升级核对清单</summary><ol>
    <li>记下主机 ID 和版本登记时间。候选须验签有效、版本更高且兼容。核实主机已授权、在线且健康，在本机确认任务已排空。分发源冻结或情况不明时暂停。</li>
    <li>在目标主机的 DSH 插件市场，对照可信发布记录核对仓库 <code>github.com/Nomit8088/dsh-mobie-control</code>、完整 40 位发布提交、目录 <code>bridge</code>、包名 <code>@dsh-mobile/bridge</code>、目标版本和 DSH 兼容版本。旧本地链接 link: 或 file: 先按迁移说明处理。安装树摘要与压缩包摘要不能直接比较。</li>
    <li>全部核对一致后，由用户在本机确认更新。未启用热重载（HMR）时需重启该 DSH 实例。</li>
    <li>刷新状态，核对同一主机是否在操作后重新登记目标版本，再检查最新观测和手机连接。版本相同不能证明更新已完成。</li>
  </ol></details>`;

const receipt = (id: string) => `<a href="${CONSOLE_ROUTES.releases}/operations/${encodeURIComponent(id)}">${code(id)}</a>`;
function instancesView(group: Snapshot['bridge'], snapshot: Snapshot) {
  const { product, frozen, pendingId, candidate, instances } = group;
  const bridge = product === 'bridge';
  const title = bridge ? 'Bridge' : 'Bot Runtime';
  const required = candidate?.compatibility;
  const candidateView = candidate && required ? `<p>候选发布 ${releaseLink(candidate.releaseId, candidate.version)} · ${candidate.signature ? signatureLabels[candidate.signature] : '签名未知'}${candidate.digest ? '' : ' · 缺少制品摘要'}${candidate.validatedAt === null ? ' · 未校验' : ''} · 有效期至 ${time(candidate.expiresAt, '未知', true)}</p>
    <p>要求 ${code(required.protocol)} · 能力 ${list(required.capabilities ?? [])} · ${bridge ? `DSH ${code(required.dsh ?? '未知')}` : `数据库版本 ≥ ${code(required.minDatabaseVersion ?? '未知')}`}</p>
    ${candidate.artifacts.map(a => `<p>${escape(a.target)} · ${code(a.reference)} · SHA-256 ${code(a.sha256)}</p>`).join('')}` : '<p>暂无候选发布</p>';
  const table = consoleTable(bridge ? 'Bridge 实例' : '单节点预检', [bridge ? '主机与版本' : '节点与版本', '登记、联系与观测时间', '健康与忙闲', bridge ? '兼容性预检' : '宿主机代理', bridge ? '本机核对' : '操作或阻断原因'], instances.map(item => {
    const o = item.observation;
    const comparison = candidate ? (bridge ? bridgeVersionLabels : versionLabels)[item.versionStatus] : '无候选';
    const registration = `<br>版本登记 ${time(item.lastReportedAt ?? null, '未知', true)}`;
    const contact = item.hostContact === 'online' ? '在线' : item.hostContact === 'offline' ? '离线' : '联系未知';
    const busy = o?.busy == null ? '忙闲未知' : o.busy ? `忙碌 · ${list(o.busyReasons)}` : '空闲';
    const checkNames: Record<string, string> = { dsh: 'DSH', protocol: '协议', capabilities: '能力', database: '数据库' };
    const id = item.hostId ?? item.nodeId;
    const agent = !bridge && (snapshot.agents.find(a => a.nodeId === id && a.status === 'approved') ?? snapshot.agents.find(a => a.nodeId === id && a.status === 'pending'));
    const lock = !bridge && snapshot.operations.find(op => op.targetId === id && active(op));
    const checks = Object.entries(item.checks).map(([name, result]) => `${checkNames[name]} ${checkLabels[result]}`).join('<br>') + (item.missingCapabilities?.length ? `<br>缺少 ${list(item.missingCapabilities)}` : '');
    const compatible = Object.values(item.checks).every(value => value === 'passed');
    const evidence = `${contact} · ${item.authorized === null ? '授权未知' : item.authorized ? '已授权' : '未授权'}${registration}<br>联系 ${time(item.lastSeenAt, '未知', true)}<br>观测 ${time(item.observedAt, '未知', true)}`;
    const health = `${healthLabels[o?.health ?? 'unknown']} · ${busy}`;
    const stop = !item.authorized || item.hostContact !== 'online' || o?.health !== 'healthy' || o.busy !== false || !compatible || item.versionStatus !== 'newer';
    const reason = bridge ? null : id ? blocker(snapshot, id) : '缺少节点标识';
    const inspect = `<details data-drawer><summary>${bridge ? '本机升级核对清单' : reason || lock ? '核对阻断项' : '单节点预检'}</summary>${rows([
      [bridge ? '主机' : '节点', code(id ?? '未知')], ['登记 / 候选', `${escape(item.version ?? '未知')} → ${candidate ? releaseLink(candidate.releaseId, candidate.version) : '无'} · ${comparison}`],
      ['授权与时效', evidence], ['健康与忙闲', health], ['协议与能力', `${escape(o?.protocol ?? '未知')} · ${list(o?.capabilities)}`],
      ['兼容性', checks], [bridge ? '安装树摘要' : '节点 JS 构建摘要', o?.actualReference ? code(o.actualReference) : '缺少运行摘要'],
      [bridge ? '上报的升级能力' : '升级能力', `${list(o?.upgradeCapabilities)}${item.missingUpgradeCapabilities?.length ? `<br>缺少升级能力 ${list(item.missingUpgradeCapabilities)}` : ''}`],
    ])}${bridge ? `<p>${stop ? '请暂停安装，先核实授权、健康、忙闲与更高版本的兼容候选。' : '候选通过元数据核对，请上机排空任务并独立核实来源。'}</p>${bridgeGuide}`
      : `${rows([['代理', agent ? code(agent.agentId) : '未绑定'], ['当前 OCI', agent && agent.currentReference ? code(agent.currentReference) : '代理未核实'],
        ['代理 JS', agent && agent.buildReference ? code(agent.buildReference) : '未知'], ['目标 OCI', candidate?.artifacts.length === 1 ? code(candidate.artifacts[0]!.reference) : '无唯一镜像']])}
        ${lock ? `目标锁定 ${code(lock.operationId)}` : reason ? `<p role="alert">禁止预检 · ${reason}</p>` : candidate && id ? `<p>预检会立即锁定此节点 10 分钟，尚未切换。原发起人需在有效期内复核密码。代理仍要在宿主机复核清单和平台。</p>${upgradeForm('/preflight', target(id, candidate.releaseId), '开始预检')}` : ''}`}</details>`;
    return [`${code(id ?? '未知')}<br>${escape(item.version ?? '未知')} · ${comparison}<br>${bridge ? `DSH ${escape(item.dshVersion ?? '未知')}` : `数据库 ${o?.databaseVersion ?? '未知'}`}`,
      evidence, health, bridge ? checks : agent ? `<a href="#agent-${escape(agent.agentId)}">${code(agent.agentId)}</a><small>${agent.authorized && agent.online ? '已授权 · 在线' : '等待审批或上报'}</small>` : '未绑定',
      `${lock ? `<a href="#${escape(lock.operationId)}">${phaseLabels[lock.phase]} ${code(lock.operationId)}</a>` : reason ?? ''}${inspect}`];
  }), '暂无实例。', `筛选 ${title} 实例`);
  return `<section><h2>${title}</h2>${frozen ? '<p role="alert">分发源已冻结，需核对当前摘要。</p>' : ''}
    ${pendingId ? `<p class="notice">分发源尚未对账，请先查发布回执 ${receipt(pendingId)}</p>` : ''}${candidateView}
    ${bridge ? bridgeGuide : '<p>单节点预检成功即占用目标锁。<a href="#bot-agents">核对宿主机升级代理</a></p>'}${table}</section>`;
}

const phaseLabels = {
  'awaiting-confirmation': '等待密码复核', queued: '已排队', accepted: '代理已接受', draining: '排空中', running: '切换中', verifying: '核验中',
  'cancel-requested': '已请求取消，等待代理确认', reconciled: '已对账', failed: '失败', 'rolled-back': '已核验回滚', cancelled: '已取消',
  expired: '已过期', unknown: '结果未知，节点已锁定', resolved: '已人工结案',
};
const active = (op: UpgradeOperation) => !['reconciled', 'failed', 'rolled-back', 'cancelled', 'expired', 'resolved'].includes(op.phase);
const password = '<p><label>管理员密码<input type="password" name="password" autocomplete="current-password" required></label></p>';
const target = (id: string, release: string) => hidden('targetProduct', 'bot-runtime') + hidden('targetId', id) + hidden('releaseId', release);

function upgradeForm(path: string, fields: string, label: string, reauthenticate = false) {
  return `<form method="post" action="/api/v1/admin/upgrades${path}" data-upgrade autocomplete="off">${fields}${reauthenticate ? password : ''}
    <button type="submit" class="${reauthenticate ? 'button-danger-solid' : 'button-primary'}" disabled>${label}</button>
    <span role="status"></span></form>`;
}

function blocker(snapshot: Snapshot, nodeId: string) {
  const { candidate, frozen, pendingId, instances } = snapshot.botRuntime;
  const node = instances.find(n => n.nodeId === nodeId);
  const o = node?.observation;
  if (!node?.authorized) return '节点未授权';
  if (node.hostContact !== 'online' || !o) return '节点离线或观测已过期';
  if (node.missingUpgradeCapabilities?.length) return '缺少升级能力，仅可查看';
  if (o.health !== 'healthy' || !o.actualReference) return '节点健康或 JS 构建摘要未确认';
  if (o.busy !== false) return o.busy ? `忙碌 · ${list(o.busyReasons)}` : '忙闲未知';
  if (pendingId) return '候选分发源尚未对账';
  if (!candidate || frozen || candidate.signature !== 'verified' || !candidate.digest || candidate.validatedAt == null
    || (candidate.expiresAt !== null && candidate.expiresAt <= snapshot.now)) return '无有效的已签名候选版本';
  if (node.versionStatus !== 'newer') return '未确认候选版本更高';
  if (Object.values(node.checks).some(check => check !== 'passed')) return '兼容性检查未通过';
  const agent = snapshot.agents.find(a => a.nodeId === nodeId && a.status === 'approved');
  if (!agent?.authorized) return '缺少已授权的宿主机代理';
  if (!agent.online) return '代理离线';
  if (!agent.currentReference || agent.currentVersion !== node.version || agent.buildReference !== o.actualReference) return '代理与节点运行证据未对齐';
  if (candidate.artifacts.length !== 1) return '候选镜像不唯一';
  if (agent.currentReference.endsWith(`@sha256:${candidate.artifacts[0]!.sha256}`)) return '镜像摘要相同';
  return null;
}

function operationActions(op: UpgradeOperation, snapshot: Snapshot, actor: string) {
  const path = `/${encodeURIComponent(op.operationId)}`;
  const scope = `<p>原操作 ${code(op.operationId)} · 节点 ${code(op.targetId)} · 代理 ${code(op.executorId)}</p>`;
  if (op.phase === 'unknown') {
    const node = snapshot.botRuntime.instances.find(item => item.nodeId === op.targetId);
    const at = node?.observedAt;
    const blocked = !node?.authorized ? '缺少当前授权节点' : node.hostContact !== 'online' ? '节点尚未在线'
      : at == null ? '未收到节点观测' : at <= op.updatedAt ? '观测必须严格晚于转未知时刻'
        : at > snapshot.now || snapshot.now - at >= BOT_NODE_PRESENCE_MS || !node.observation ? '观测已失效，请等待新报告'
          : !node.version || !node.observation.actualReference ? '缺少版本或节点 JS 构建摘要' : '';
    const times = `<p>转未知 ${time(op.updatedAt)} · 观测 ${time(at ?? null, '暂无')}${at == null ? '' : ` · 时间差 ${at - op.updatedAt} ms`}</p>`;
    return `<div class="confirm"><p role="alert"><strong>结果未知，节点已锁定，禁止重试。</strong>断网或撤销绑定都无法证明旧作业已停止。</p>${times}
      <details><summary>宿主机核查清单</summary><ul><li>隔离调度，核对代理账本、进程、在途 Docker 命令和编排作业。</li>
        <li>核查实际镜像、卷唯一写者、启动门、恢复点及业务写入。无法排除已放量时，禁止覆盖当前数据。</li>
        <li>核实版本、JS 构建和健康。将 OCI 引用保留在现场记录中，对脱敏归档字节计算 SHA-256。情况不明时保持锁定。</li></ul></details>
      ${blocked ? `<p>无法结案 · ${blocked}。请刷新原记录。</p>` : `<details class="danger-fold"><summary>核查并人工结案</summary>
        ${scope}${times}<p>授权节点当前报告 ${escape(node!.version!)} · ${healthLabels[node!.observation!.health]} · JS ${code(node!.observation!.actualReference!)}</p>
        <p>结案仅解除节点锁定并记录人工判断，不代表业务恢复，不补记升级成功。</p>
        ${upgradeForm(`${path}/resolve`, `<label><input type="checkbox" required>已核实代理、编排进程和在途命令停止，旧操作不会再次切换</label>
          <label><input type="checkbox" required>已核实镜像、卷唯一写者、启动门、恢复点、健康和实际写入，已保存脱敏记录</label>
          <p><label>现场核实版本<input name="observedVersion" required></label></p>
          <p><label>节点 JS 构建摘要（sha256: 加 64 位小写十六进制）<input name="observedReference" pattern="sha256:[0-9a-f]{64}" placeholder="sha256:…" required></label></p>
          <p><label>单行核查说明（最多 512 字，请勿填写凭据）<input name="note" pattern=".*\\S.*" maxlength="512" required></label></p>
          <p><label>归档证据摘要（64 位小写十六进制，无前缀）<input name="evidenceDigest" pattern="[0-9a-f]{64}" required></label></p>`, '人工结案', true)}</details>`}</div>`;
  }
  if (op.phase === 'queued') return `<details class="danger-fold"><summary>请求取消</summary>${scope}<p>${op.intentDelivered ? '代理已拉取，取消须等待代理证实尚未执行。' : '尚未拉取。若代理同时拉取，需等待取消回执。'}</p>${upgradeForm(`${path}/cancel`, '', '请求取消')}</details>`;
  if (op.phase !== 'awaiting-confirmation') return '';
  const agent = snapshot.agents.find(a => a.nodeId === op.targetId && a.status === 'approved');
  const reason = actor !== op.actor ? '仅预检发起人可确认'
    : op.preflightExpiresAt <= snapshot.now ? '预检已过期'
    : op.releaseId !== snapshot.botRuntime.candidate?.releaseId ? '候选版本已变更'
    : !agent || agent.agentId !== op.executorId || agent.authEpoch !== op.expectedAuthEpoch || agent.currentReference !== op.currentReference
      || agent.currentVersion !== op.currentVersion || agent.buildReference !== op.buildReference ? '代理、授权代次或运行证据已改变'
    : blocker(snapshot, op.targetId);
  return `${reason ? `<p>禁止确认 · ${reason}</p>` : `<details class="danger-fold"><summary>确认升级</summary>${scope}
    ${rows([['发起人', code(actor)], ['授权与目标', `代次 ${op.expectedAuthEpoch} · 修订 ${op.expectedTargetRevision}`],
      ['版本', `${escape(op.currentVersion)} → ${escape(op.targetVersion)}`], ['当前镜像', code(op.currentReference)], ['目标镜像', code(op.targetReference)],
      ['确认摘要', code(op.confirmationDigest)], ['预检截止', time(op.preflightExpiresAt)]])}
    <p>确认后仅进入排队，意图最长有效 15 分钟，且不超过清单期限。代理接受后不可取消，服务可能短时中断。</p>
    ${upgradeForm('', target(op.targetId, op.releaseId) + hidden('operationId', op.operationId) + hidden('confirmationDigest', op.confirmationDigest), '确认升级', true)}</details>`}
    <details class="fold"><summary>取消预检</summary>${scope}<p>核对当前阶段，未投递时取消并解锁。</p>${upgradeForm(`${path}/cancel`, '', '取消预检')}</details>`;
}

function operationView(op: UpgradeOperation, snapshot: Snapshot, actor: string) {
  const node = snapshot.botRuntime.instances.find(item => item.nodeId === op.targetId);
  const info: Partial<Record<UpgradeOperation['phase'], string>> = {
    'awaiting-confirmation': '当前节点已锁定，尚未签发升级意图。', 'cancel-requested': '仍在等待未执行证明，节点继续锁定。',
    accepted: '代理已接受，不能再取消。', draining: '等待在途任务自然排空，尚未切换。', running: '代理已建立恢复点，正在切换。',
    verifying: '等待重新登记，核实节点健康、JS 和代理回报。', reconciled: '代理与切换后重新登记的健康节点证据一致。',
    'rolled-back': '已核验恢复点、原版本、镜像和 JS。请核对原错误及业务状态。', failed: '请在宿主机核实旧实例仍能服务。',
    resolved: '已人工结案，已解锁。保留原错误，不代表已完成升级或恢复服务。',
  };
  return `<details class="fold" id="${escape(op.operationId)}" data-target="${escape(op.targetId)}" data-updated="${op.updatedAt}" data-operation="${escape(op.phase)}" data-drawer="升级记录 · ${phaseLabels[op.phase]}"
    data-delivered="${op.intentDelivered}" data-observed-version="${escape(node?.version ?? '')}" data-observed-reference="${escape(node?.observation?.actualReference ?? '')}">
    <summary>${code(op.operationId)}${active(op) ? ' · 锁定中' : ''}</summary>
    <p>${code(op.targetId)} · ${escape(op.currentVersion)} → ${escape(op.targetVersion)}</p>
    ${info[op.phase] ? `<p class="notice">${info[op.phase]}</p>` : ''}
    ${rows([
      ['操作与发起人', `${code(op.operationId)} · ${code(op.actor)} · ${time(op.createdAt)}`],
      ['节点 / 代理', `${code(op.targetId)} · ${code(op.executorId)} · 授权代次 ${op.expectedAuthEpoch} · 修订 ${op.expectedTargetRevision}`],
      ['阶段与投递', `${code(op.phase)} · ${op.intentDelivered ? '代理已拉取' : '无拉取记录'} · ${time(op.updatedAt)}`],
      ['预检时', `OCI ${code(op.currentReference)}<br>JS ${code(op.buildReference)}`],
      ['目标', `${releaseLink(op.releaseId, op.releaseId)} · OCI ${code(op.targetReference)}`],
      ['预检有效期至', time(op.preflightExpiresAt)],
      ['意图有效期至', time(op.intentExpiresAt, '未签发')],
      ['节点当前上报', `${time(node?.observedAt ?? null)} · ${escape(node?.version ?? '未知')} · ${healthLabels[node?.observation?.health ?? 'unknown']} · JS ${code(node?.observation?.actualReference ?? '未知')}`],
      ['代理最近回报', `${time(op.lastReportAt)} · ${escape(op.actualVersion ?? '未知')} · OCI ${code(op.actualReference ?? '未知')} · JS ${code(op.actualBuildReference ?? '未知')}`],
    ])}
    ${op.rollbackReference ? `<p>恢复点 ${code(op.rollbackReference)}</p>` : ''}${op.errorCode ? `<p>原因 ${code(op.errorCode)}</p>` : ''}
    ${op.phase === 'resolved' ? `<p>结案人 ${code(op.resolvedBy ?? '未知')} · 核实版本 ${code(op.observedVersion ?? '未知')} · JS ${code(op.observedReference ?? '未知')}<br>${escape(op.resolutionNote ?? '')} · 证据摘要 ${code(op.evidenceDigest ?? '未知')}</p>` : ''}
    <div class="actions"><a href="/console/audit/${escape(op.operationId)}">查看审计事件</a><a href="/console/upgrades#${escape(op.operationId)}" data-refresh-upgrade>刷新原操作</a></div>
    <h3>事件时间线</h3><span role="status" data-timeline-status></span><ol></ol>${operationActions(op, snapshot, actor)}</details>`;
}

function botUpgrades(context: ConsoleContext, snapshot: Snapshot) {
  const { agents, operations } = snapshot;
  const bindings = consoleTable('宿主机升级代理', ['节点与代理', '公钥指纹', '状态与授权', '最近上报', '绑定管理'], agents.map(agent => {
    const { agentId, nodeId, fingerprint, status } = agent;
    const fields = hidden('agentId', agentId) + hidden('nodeId', nodeId) + hidden('fingerprint', fingerprint);
    const bound = agents.some(other => other.nodeId === nodeId && other.status === 'approved');
    const op = operations.find(op => op.targetId === nodeId && op.executorId === agentId && active(op));
    const consequence = !op ? '暂无关联活动操作。' : `${code(op.operationId)} · ${op.phase === 'unknown' ? '原未知锁继续保留。'
      : op.intentDelivered ? '已投递，撤销后将转为结果未知并保持锁定。' : '尚未投递，撤销会取消这笔操作。'}`;
    return [`<span id="agent-${escape(agentId)}">${code(nodeId)}<br>${code(agentId)}</span>`, code(fingerprint),
      `${{ pending: '待审批', approved: '已批准', revoked: '已撤销' }[status]} · ${agent.online ? '在线' : '离线'}<br>${agent.authorized ? '已授权' : '未授权'} · 代次 ${agent.authEpoch ?? '未知'}`,
      `${time(agent.lastSeenAt)} · ${escape(agent.currentVersion ?? '未知')}<br>OCI ${code(agent.currentReference ?? '未知')}<br>JS ${code(agent.buildReference ?? '未知')}`,
      status === 'revoked' ? '只读' : `<details class="danger-fold" data-drawer><summary>${status === 'pending' ? '审批代理' : '绑定详情'}</summary>
        ${rows([['节点', code(nodeId)], ['代理', code(agentId)], ['完整公钥指纹', code(fingerprint)], ['最近上报', time(agent.lastSeenAt)],
          ['当前 OCI', code(agent.currentReference ?? '未知')], ['JS 构建', code(agent.buildReference ?? '未知')]])}
        ${status === 'pending' ? (bound ? '此节点已有绑定' : upgradeForm('/agents/approve', fields + '<p>批准仅绑定当前授权代次，仍需等待代理在线上报。</p><label><input type="checkbox" required>已对照可信宿主机输出核实节点、代理和完整公钥指纹</label>', '批准绑定', true)) : ''}
        <details class="danger-fold"><summary>撤销绑定</summary><p>${consequence} 撤销会中断后续授权，无法停止宿主机已收到的动作。</p>
        ${upgradeForm('/agents/revoke', fields, '确认撤销', true)}</details></details>`];
  }), '暂无代理登记。', '筛选代理');
  const history = consoleTable('升级记录', ['节点 / 版本', '最近状态', '最后更新', '原操作与事件时间线'], operations.map(op => [
    `${code(op.targetId)}<small>${escape(op.currentVersion)} → ${escape(op.targetVersion)}</small>`, phaseLabels[op.phase], time(op.updatedAt, '未知', true),
    operationView(op, snapshot, context.principal.account.accountId),
  ]), '暂无升级记录。', '筛选已列出的升级记录');
  return `<div data-tab-panel="bot">${instancesView(snapshot.botRuntime, snapshot)}</div>
    <div data-tab-panel="agents" id="bot-agents"><p>宿主机须先建立可恢复基线并独立登记代理，每节点只允许批准一个身份。请对照完整公钥指纹。</p>${bindings}</div>
    <div data-tab-panel="history" id="upgrade-history"><p>包括全部活动操作和最近更新的 100 条记录。更早记录可按完整升级 ID 查询。</p>
      <div role="search" class="actions" data-upgrade-lookup hidden><label>原升级 ID<input placeholder="uop_…" required maxlength="26" autocomplete="off" spellcheck="false"></label>
        <button type="button">按升级 ID 查询</button><span role="status"></span></div>
      <section data-upgrade-archive hidden></section>${history}</div>`;
}

export function consoleUpgrades(context: ConsoleContext, snapshot: Snapshot) {
  if (context.principal.account.role !== 'admin') return page('升级中心', '<p role="alert">仅管理员可查看。</p>', context);
  const { app, gateway, now } = snapshot;
  const validation = (release: ReturnType<typeof summary>) => release.expiresAt !== null && release.expiresAt <= now ? '清单已过期'
    : release.validatedAt === null ? '未校验' : '已校验';
  const live = app.live ? `${releaseLink(app.live.releaseId, `${app.live.version} · versionCode ${app.live.versionCode}`)} · ${validation(app.live)} · 有效期至 ${time(app.live.expiresAt, '未知', true)} · ${releaseLink(app.live.releaseId, app.frozen || app.pendingId ? '查看详情' : '查看与撤回')}
    ${app.live.artifacts.map(a => `<br>${escape(a.target)} SHA-256 ${code(a.sha256)}`).join('')}` : '暂无发布';
  const stats = Object.entries(distributionLabels).map(([key, label]) => `<div class="stat"><span>${label}</span><strong>${app.distribution[key as keyof typeof distributionLabels]}</strong></div>`).join('');
  const drafts = consoleTable('候选草稿', ['版本', 'versionCode', '校验状态', '发布目录'], app.drafts.map(draft => [
    escape(draft.version), String(draft.versionCode), validation(draft), releaseLink(draft.releaseId, app.frozen || app.pendingId || validation(draft) !== '已校验' ? '查看详情' : '查看与发布'),
  ]), '暂无候选草稿。', '筛选 App 草稿');
  const operations = consoleTable('App 发布与撤回记录', ['操作 ID', '版本记录', '操作', '阶段', '提交时间'], app.operations.map(op => [
    `<a href="${CONSOLE_ROUTES.releases}/operations/${encodeURIComponent(op.operationId)}">${code(op.operationId)}</a>`, releaseLink(op.releaseId, op.releaseId),
    op.action === 'publish' ? '发布' : '撤回', op.phase === 'reconciled' ? `Gateway 更新源已${op.action === 'publish' ? '发布' : '撤回'}并对账${op.action === 'withdraw' ? '，实际指针请查当次回执' : ''}`
      : { prepared: '准备就绪', materialized: '制品已生成，待切换', activated: '已激活，待对账', failed: '失败', unknown: '结果未知，分发源冻结' }[op.phase], time(op.createdAt, '未知', true),
  ]), '暂无发布与撤回记录。', '筛选 App 操作');
  const alerts = snapshot.operations.filter(op => op.phase === 'unknown').map(op => `<div class="confirm" role="alert"><p>节点 ${code(op.targetId)} 升级结果未知，已锁定，禁止重试。${code(op.operationId)} <a href="#${escape(op.operationId)}">核查并人工结案</a></p></div>`).join('');
  const tabs = [['bot', 'Bot Runtime'], ['agents', '宿主机升级代理'], ['history', '升级记录'], ['app', 'App 更新源'], ['bridge', 'Bridge'], ['gateway', 'Gateway']];
  const content = `${alerts}<p>截至 ${time(now)} · 兼容性检查只核对元数据。离线或过期的观测按未知显示。刷新重取快照，不保留表单。</p>
    ${snapshot.catalogAvailable ? '' : '<p class="notice">发布目录未启用。</p>'}
    <div id="bot-upgrades" data-request-token="${escape(context.csrf)}" data-tab-group>
      <noscript>请启用 JavaScript 后读取时间线和提交升级操作。</noscript>
      <div class="tabs" role="tablist" aria-label="升级中心">${tabs.map(([id, label], index) => `<button type="button" role="tab" data-tab-target="${id}" aria-selected="${index === 0}">${label}</button>`).join('')}</div>
      ${botUpgrades(context, snapshot)}
      <div data-tab-panel="app"><section><h2>App 更新源</h2><p>当前 Feed ${app.frozen ? '已冻结，新下载可能返回 503 · ' : ''}${live}</p>
        ${app.pendingId ? `<p>分发源待核对 ${receipt(app.pendingId)}</p>` : ''}
        <h3>已登记设备分布 · ${Object.values(app.distribution).reduce((n, count) => n + count, 0)} 台</h3><div class="stats">${stats}</div>
        <p>按 versionCode 比较，过期清单仅供对照，未登记上报不计入。更新源对账不代表设备已安装。请在手机检查更新，App 验签后交给 Android 安装。</p>
        ${drafts}${operations}</section></div>
      <div data-tab-panel="bridge">${instancesView(snapshot.bridge, snapshot)}</div>
      <div data-tab-panel="gateway"><section><h2>Gateway · 永久只读</h2>${rows([['运行版本', code(gateway.version)],
        ['签名信任', gateway.trust ? `${code(gateway.trust.status)} · ${escape(gateway.trust.reason)}` : '未知'],
        ['距影响', gateway.trust ? `约 ${Math.floor(gateway.trust.timeToImpactMs / 60000)} 分钟 · ${gateway.trust.timeToImpactMs} ms` : '未知']])}
        <p>发布目录仅登记元数据。Gateway 的部署、重启与回退由运维在主机处理。</p><div class="actions"><a href="/healthz/trust">信任健康摘要</a><a href="${CONSOLE_ROUTES.trust}">签名与信任</a></div></section></div>
    </div>`;
  return page('升级中心', content, context, CONSOLE_ROUTES.upgrades, '', `<a href="/console/releases">发布目录</a><a class="button" href="${CONSOLE_ROUTES.upgrades}" data-refresh-upgrade>刷新状态</a>`);
}
