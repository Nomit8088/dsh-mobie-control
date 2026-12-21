import { UPGRADE_CAPABILITIES } from '@dsh-mobile/protocol';
import { CONSOLE_ROUTES, code, consoleTable, escape, page, time, type ConsoleContext } from './platform-console.ts';
import type { PlatformRelease, PlatformReleaseCatalog } from './platform-release.ts';
import { compareVersion } from './platform-release-contract.ts';
import type { PlatformVersionInventoryItem } from './platform-version.ts';
import type { TrustStatus } from './trust-authority.ts';
import { GATEWAY_VERSION } from './types.ts';

const signatureLabels = { verified: '离线签名已验证', missing: '缺少离线签名', invalid: '离线签名无效', expired: '离线签名已过期', unconfigured: '未配置信任公钥' };
const checkLabels = { passed: '通过', incompatible: '不兼容', unknown: '未知' };
const versionLabels = { newer: '有新版本', same: '版本相同', older: '候选版本较低', unknown: '版本未知' };
const distributionLabels = { latest: '最新', behind: '落后', offline: '离线', unreported: '未上报', unknown: '无法比较' };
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
    checks.dsh = !exact.test(required?.dsh ?? '') || !exact.test(dshVersion ?? '') ? 'unknown'
      : dshVersion === required?.dsh ? 'passed' : 'incompatible';
  } else {
    checks.database = !observation?.databaseVersion || !required?.minDatabaseVersion ? 'unknown'
      : observation.databaseVersion >= required.minDatabaseVersion ? 'passed' : 'incompatible';
  }
  const comparison = candidate && version ? compareVersion(version, candidate.version) : null;
  const versionStatus: keyof typeof versionLabels = comparison === null ? 'unknown' : comparison > 0 ? 'newer' : comparison < 0 ? 'older' : 'same';
  const missingUpgradeCapabilities = observation ? UPGRADE_CAPABILITIES[product].filter(cap => !observation.upgradeCapabilities.includes(cap)) : null;
  return { hostId, nodeId, version, dshVersion, versionStatus, hostContact, lastSeenAt, authorized, observedAt,
    observation, missingUpgradeCapabilities, missingCapabilities, checks };
}

export function queryUpgrades(items: PlatformVersionInventoryItem[], catalog: PlatformReleaseCatalog | undefined, trust: TrustStatus | undefined, now: number) {
  const snapshot = catalog?.list();
  const feed = (product: string) => snapshot?.feeds.find(f => f.product === product);
  const current = (product: string) => {
    const releaseId = feed(product)?.releaseId;
    return snapshot?.releases.find(r => r.product === product && r.releaseId === releaseId && r.status === 'published');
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
    const verified = signature === 'verified' && digest && !frozen && release?.validatedAt != null;
    return { product, frozen, candidate: release ? { ...summary(release), signature, digest } : null,
      instances: items.filter(item => item.product === product).map(item => instance(product, item,
        item.hostId ? dsh.get(item.hostId) ?? null : null, verified ? release : undefined)) };
  }
  return { now, catalogAvailable: !!snapshot,
    app: { live: live ? summary(live) : null, frozen: appFrozen, distribution,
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

function instancesView(group: Snapshot['bridge']) {
  const { product, frozen, candidate, instances } = group;
  const bridge = product === 'bridge';
  const title = bridge ? 'Bridge' : 'Bot Runtime';
  const required = candidate?.compatibility;
  const candidateView = candidate && required ? `<p>候选发布 ${releaseLink(candidate.releaseId, candidate.version)} · ${candidate.signature ? signatureLabels[candidate.signature] : '签名未知'}${candidate.digest ? '' : ' · 缺少制品摘要'}${candidate.validatedAt === null ? ' · 未校验' : ''}</p>
    <p>要求 ${code(required.protocol)} · 能力 ${list(required.capabilities ?? [])} · ${bridge ? `DSH ${code(required.dsh ?? '未知')}` : `数据库版本 ≥ ${code(required.minDatabaseVersion ?? '未知')}`}</p>
    ${candidate.artifacts.map(a => `<p>${escape(a.target)} · ${code(a.reference)} · SHA-256 ${code(a.sha256)}</p>`).join('')}` : '<p>暂无候选发布</p>';
  const table = consoleTable(`${title} 实例`, [bridge ? '主机与版本' : '节点与版本', '联系与观测时间', '健康与忙闲', '当前制品与能力', '兼容性预检'], instances.map(item => {
    const o = item.observation;
    const contact = item.hostContact === 'online' ? '在线' : item.hostContact === 'offline' ? '离线' : '联系未知';
    const busy = o?.busy == null ? '忙闲未知' : o.busy ? `忙碌 · ${list(o.busyReasons)}` : '空闲';
    const checkNames: Record<string, string> = { dsh: 'DSH', protocol: '协议', capabilities: '能力', database: '数据库' };
    return [
      `${code(item.hostId ?? item.nodeId ?? '未知')}<br>${escape(item.version ?? '未知')} · ${candidate ? versionLabels[item.versionStatus] : '无候选'}<br>${bridge ? `DSH ${escape(item.dshVersion ?? '未知')}` : `数据库 ${o?.databaseVersion ?? '未知'}`}`,
      `${contact} · ${item.authorized === null ? '授权未知' : item.authorized ? '已授权' : '未授权'}<br>联系 ${time(item.lastSeenAt, '未知', true)}<br>观测 ${time(item.observedAt, '未知', true)}`,
      `${healthLabels[o?.health ?? 'unknown']}<br>${busy}`,
      `${o?.actualReference ? code(o.actualReference) : '缺少运行摘要'}<br>协议 ${escape(o?.protocol ?? '未知')} · 能力 ${list(o?.capabilities)}<br>升级能力 ${list(o?.upgradeCapabilities)}${item.missingUpgradeCapabilities?.length ? `<br>缺少升级能力 ${list(item.missingUpgradeCapabilities)}` : ''}`,
      Object.entries(item.checks).map(([name, result]) => `${checkNames[name]} ${checkLabels[result]}`).join('<br>') + (item.missingCapabilities?.length ? `<br>缺少 ${list(item.missingCapabilities)}` : ''),
    ];
  }), '暂无实例。', `筛选 ${title} 实例`);
  return `<section><h2>${title}</h2>${frozen ? '<p class="notice">分发源已冻结，需核对当前摘要。</p>' : ''}${candidateView}${table}</section>`;
}

export function consoleUpgrades(context: ConsoleContext, snapshot: Snapshot) {
  const { app, gateway, now } = snapshot;
  const validation = (release: ReturnType<typeof summary>) => release.expiresAt !== null && release.expiresAt <= now ? '清单已过期'
    : release.validatedAt === null ? '未校验' : '已校验';
  const live = app.live ? `${releaseLink(app.live.releaseId, `${app.live.version} · versionCode ${app.live.versionCode}`)} · ${validation(app.live)} · ${releaseLink(app.live.releaseId, '查看与撤回')}
    ${app.live.artifacts.map(a => `<br>${escape(a.target)} SHA-256 ${code(a.sha256)}`).join('')}` : '暂无发布';
  const stats = Object.entries(distributionLabels).map(([key, label]) => `<div class="stat"><span>${label}</span><strong>${app.distribution[key as keyof typeof distributionLabels]}</strong></div>`).join('');
  const drafts = consoleTable('候选草稿', ['版本', 'versionCode', '校验状态', '发布目录'], app.drafts.map(draft => [
    escape(draft.version), String(draft.versionCode), validation(draft), releaseLink(draft.releaseId, '查看与发布'),
  ]), '暂无候选草稿。', '筛选 App 草稿');
  const operations = consoleTable('App 发布与撤回记录', ['操作 ID', '版本记录', '操作', '阶段', '提交时间'], app.operations.map(op => [
    `<a href="${CONSOLE_ROUTES.releases}/operations/${encodeURIComponent(op.operationId)}">${code(op.operationId)}</a>`, releaseLink(op.releaseId, op.releaseId),
    op.action === 'publish' ? '发布' : '撤回', op.phase === 'reconciled' ? `Gateway 更新源已${op.action === 'publish' ? '发布' : '撤回'}并对账` : escape(op.phase), time(op.createdAt, '未知', true),
  ]), '暂无发布与撤回记录。', '筛选 App 操作');
  const content = `<p>截至 ${time(now)} · 兼容性预检只核对元数据，通过不代表可执行升级。离线或过期的观测按未知显示。</p>
    ${snapshot.catalogAvailable ? '' : '<p class="notice">发布目录未启用。</p>'}
    <section><h2>App 更新源</h2><p>当前 Feed ${app.frozen ? '已冻结，需核对 · ' : ''}${live}</p>
    <h3>已登记设备分布</h3><div class="stats">${stats}</div><p>按 versionCode 比较。更新源对账不代表设备已安装，设备自行检查更新。</p>
    ${drafts}${operations}</section>${instancesView(snapshot.bridge)}${instancesView(snapshot.botRuntime)}
    <section><h2>Gateway · 永久只读</h2><p>当前版本 ${code(gateway.version)} · <a href="/healthz/trust">/healthz/trust</a> ${gateway.trust ? `${code(gateway.trust.status)} · ${escape(gateway.trust.reason)} · 距影响 ${gateway.trust.timeToImpactMs} ms` : '未知'}</p></section>`;
  return page('升级中心', content, context, CONSOLE_ROUTES.upgrades, '', `<a class="button" href="${CONSOLE_ROUTES.upgrades}">刷新状态</a>`);
}
