import { BOT_MIN_APP_VERSION, NAS_LIMITS } from '@dsh-mobile/protocol';
import type { PlatformAccount } from './platform-auth.ts';
import type { ConsoleBotNodeView } from './platform-bots.ts';
import { code, CONSOLE_ROUTES, escape, form, hidden, page, type ConsoleContext } from './platform-console.ts';
import { hostPath, operationPath, phonePath, reviewReceipt, userPath } from './platform-console-control.ts';
import { changedPhoneKeys, type ConsoleHost, type ConsoleHostAccess, type ConsoleOperation, type ConsolePhone } from './platform-control.ts';
import { addPathImpact, nasOverview } from './platform-console-nas.ts';
import type { ConsoleNas } from './platform-nas.ts';
import { newNasId } from './platform-nas.ts';
import type { ResourceOperation, ResourceView } from './platform-resources.ts';
import { RELATIONSHIP_SCRIPT } from './platform-console-relationship-script.ts';

export const relationshipsPath = '/console/relationships';
export const relationshipControlPath = '/admin/relationships';

type Instance = { view: ConsoleHost; access: ConsoleHostAccess; settled: boolean };
type RelationshipSelection = { accountId?: string; review?: ConsoleOperation; resourceOperation?: ResourceOperation;
  saved?: boolean; botSaved?: boolean; firstBotGrant?: boolean; unchangedReview?: boolean; error?: { message: string; node?: string; operationId?: string } };

export type RelationshipPersonalBotSummary = {
  enabled: boolean;
  canCreate: boolean;
  used: number;
  limit: number;
  nodeId: string;
  modelCount: number;
};

export function consoleRelationships(context: ConsoleContext, accounts: PlatformAccount[], instances: Instance[], phones: ConsolePhone[],
  resources: ResourceView[], nas: ConsoleNas[], selection: RelationshipSelection = {}, botNodes: ConsoleBotNodeView[] = [],
  personalBots: ReadonlyMap<string, RelationshipPersonalBotSummary | null> = new Map()): string {
  const data = {
    csrf: context.csrf, control: CONSOLE_ROUTES.control, relationshipControl: relationshipControlPath,
    addPathImpact,
    selectedAccount: selection.accountId ?? context.principal.account.accountId,
    selectedNode: selection.error?.node,
    accounts: accounts.map(a => ({ id: a.accountId, kind: 'account', name: a.displayName, username: a.username,
      role: a.role, status: a.status, href: userPath(a.accountId), personalBot: personalBots.get(a.accountId) ?? null })),
    phones: phones.map(p => ({ id: p.registrationId, kind: 'phone', name: p.alias ?? `手机 · ${p.deviceId.slice(-8)}`, accountId: p.accountId,
      approval: p.approval, status: p.status, revision: p.revision, overlay: p.overlayStatus, href: phonePath(p.registrationId),
      fingerprint: p.deviceKeyFingerprint, changedKeys: changedPhoneKeys(p, phones).map(peer => peer.registrationId) })),
    hosts: instances.map(({ view, access, settled }) => {
      const { host } = view;
      return { id: host.hostId, kind: 'host', name: view.displayName, mode: host.mode, approval: host.approval, status: host.status,
        owner: host.exclusiveOwnerAccountId, contact: view.contact, policy: view.policy, sync: view.sync, revision: host.desiredRevision,
        appliedRevision: host.appliedRevision, policyExpiresAt: host.policyExpiresAt, lastContactAt: view.lastContactAt,
        nasSlots: NAS_LIMITS.resources - nas.filter(n => n.paths.some(p => p.hostId === host.hostId)).length,
        settled, href: hostPath(host.hostId), members: access.members, grants: access.grants };
    }),
    resources: resources.filter(r => r.status !== 'removed').map(r => ({ id: `${r.hostId}_${r.resourceId}`, kind: 'resource', name: r.displayName,
      hostId: r.hostId, resourceId: r.resourceId, type: r.resourceType, status: r.status, revision: r.revision,
      grants: r.grants, href: `${hostPath(r.hostId)}/resources/${r.resourceId}` })),
    nas: nas.map(r => ({ id: r.resourceId, kind: 'nas', name: r.displayName, accounts: r.accounts, revision: r.revision, ...nasOverview(r, instances) })),
    botNodes: botNodes.map(n => ({ id: n.nodeId, kind: 'botNode', name: n.displayName, transport: n.transport,
      approval: n.approval, status: n.status, contact: n.contact, policy: n.policy, revision: n.desiredRevision,
      appliedRevision: n.appliedRevision, runtimeVersion: n.runtimeVersion, personalBotCount: n.personalBotCount,
      policyExpiresAt: n.policyExpiresAt, lastContactAt: n.lastContactAt, reportedAt: n.reportedAt, groupCount: n.groupCount,
      dispatchGrantCount: n.dispatchGrantCount, assignedAccountCount: n.assignedAccountCount, modelCount: n.models.length })),
  };
  const json = JSON.stringify(data).replaceAll('<', '\\u003c');
  const options = data.accounts.map(a => `<option value="${escape(a.id)}"${a.id === data.selectedAccount ? ' selected' : ''}>${escape(a.name)} · @${escape(a.username)}</option>`).join('');
  const create = form(relationshipControlPath, context.csrf, hidden('type', 'nas.create') + hidden('resourceId', newNasId())
    + hidden('workspaceAccount', data.selectedAccount) + '<label for="nas-name">共享目录名称</label><input id="nas-name" name="displayName" required maxlength="128" placeholder="例如 项目归档">', '登记 NAS 共享目录');
  const op = selection.resourceOperation;
  const resourceNotice = op ? `<p class="notice" role="status">${op.granted ? '授予' : '撤销'}资源访问 · ${code(op.resourceId)} · ${code(op.accountId)} · ${{
    pending: '等待电脑回执', unknown: '结果未知，请核实原操作', failed: '失败，原授权保留', applied: '电脑已确认', removed: '登记已移除',
  }[op.state]} <a href="${operationPath(op.operationId)}">查看操作与审计</a> ${code(op.operationId)}</p>` : '';
  const botNotice = selection.botSaved
    ? selection.firstBotGrant
      ? `<p id="relationship-bot-saved" class="notice" role="status">Bot 授权已保存。请提示该账号将 App 升级至 ${escape(BOT_MIN_APP_VERSION)} 或更高版本后再连接 Bot。</p>`
      : '<p id="relationship-bot-saved" class="notice" role="status">Bot 节点或授权设置已保存。请核对节点回执与策略修订。</p>'
    : '';
  const refresh = `${relationshipsPath}/${data.selectedAccount}${selection.error?.node ? `#${selection.error.node}` : ''}`;
  const errorId = selection.error?.operationId;
  const trace = errorId ? ` 原操作 ID ${code(errorId)} <a href="${CONSOLE_ROUTES.audit}/${escape(errorId)}">查看审计</a> · ` : ' ';
  const body = `${reviewReceipt(selection.review)}${resourceNotice}${botNotice}${selection.saved ? '<p id="relationship-saved" class="notice" role="status">关联设置已保存。</p>' : ''}
    ${selection.unchangedReview ? '<p class="notice" role="status">该审核决定已记录。</p>' : ''}
    ${selection.error ? `<p role="alert" tabindex="-1" autofocus>${escape(selection.error.message)}${trace}<a href="${escape(refresh)}">刷新状态</a></p>` : ''}
    <div class="relationship" id="relationship" hidden>
      <div class="relationship-bar">
        <div class="relationship-account-picker">
          <input type="search" id="relationship-account-filter" placeholder="姓名、用户名或 ID" aria-label="筛选账号" autocomplete="off">
          <output id="relationship-matches"></output>
          <label for="relationship-account">工作账号 <select id="relationship-account">${options}</select></label>
        </div>
        <div class="relationship-views" role="group" aria-label="关系视图"><button type="button" id="relationship-instances" aria-pressed="true">实例访问</button><button type="button" id="relationship-resources" aria-pressed="false">资源访问</button><button type="button" id="relationship-bots" aria-pressed="false">Bot 访问</button></div>
        <button type="button" class="button-quiet" id="relationship-review" aria-pressed="false">全站设备审核 <span id="relationship-review-count"></span></button>
      </div>
      <div class="relationship-pbot-strip" id="relationship-pbot-strip" hidden></div>
      <div class="relationship-work">
        <div class="relationship-main">
          <div class="relationship-trays" id="relationship-trays">
            <div class="relationship-tray-bar"><strong id="relationship-tray-title">可关联</strong><label for="relationship-receiver">接收方 <select id="relationship-receiver"></select></label></div>
            <div class="relationship-tray" id="relationship-host-shelf"><div id="relationship-host-tray"></div></div>
            <div class="relationship-tray" id="relationship-nas-shelf"><h2>NAS 共享目录</h2><div id="relationship-nas-tray"></div></div>
            <div class="relationship-tray" id="relationship-resource-shelf"><h2>实例上报资源</h2><div id="relationship-resource-tray"></div></div>
            <div class="relationship-tray" id="relationship-bot-shelf"><h2>Bot 节点</h2><div id="relationship-bot-tray"></div></div>
          </div>
          <div class="relationship-canvas" id="relationship-canvas" role="region" tabindex="0" aria-label="账号关系画布，可滚动或选择节点查看详情"><div class="relationship-grid" id="relationship-grid"></div><canvas id="relationship-wires" aria-hidden="true"></canvas></div>
          <div class="relationship-footer">
            <div class="relationship-legend" id="relationship-legend" aria-label="关系图例"></div>
            <div class="relationship-views" role="group" aria-label="画布缩放"><button type="button" id="relationship-zoom-out" aria-label="缩小">−</button><output id="relationship-zoom">100%</output><button type="button" id="relationship-zoom-in" aria-label="放大">＋</button><button type="button" id="relationship-fit">适应画布</button></div>
          </div>
          <details class="relationship-create"><summary>关系明细</summary><div id="relationship-list"></div></details>
          <details class="relationship-create" id="relationship-create" hidden><summary>登记 NAS 共享目录</summary><p>登记后在详情添加读取实例，并将资源 ID 配置到对应 Bridge。账号读取权需要单独授予。</p>${create}</details>
        </div>
        <aside class="relationship-inspector" id="relationship-inspector" aria-label="节点详情" tabindex="-1"></aside>
      </div>
    </div>
    <noscript><p>关系画布需要 JavaScript。仍可通过 <a href="${CONSOLE_ROUTES.users}">账号</a>、<a href="${CONSOLE_ROUTES.instances}">DSH 实例</a>和<a href="${CONSOLE_ROUTES.devices}">设备</a>办理日常管理。</p></noscript>
    <script type="application/json" id="relationship-data">${json}</script>`;
  return page('拓扑关系', `<p class="muted">点击或拖动候选项到接收方，核对影响后再提交。连线显示配置，实际连接需在手机验证。也可从<a href="${CONSOLE_ROUTES.users}">账号目录</a>、<a href="${CONSOLE_ROUTES.instances}">DSH 电脑</a>、<a href="${CONSOLE_ROUTES.bots}">Bot 与节点</a>或<a href="${CONSOLE_ROUTES.nas}">NAS 共享目录</a>管理。</p>${body}`, context, relationshipsPath, `<script>${RELATIONSHIP_SCRIPT}</script>`,
    `<a class="button button-quiet" href="${CONSOLE_ROUTES.nas}">NAS 共享目录</a><a class="button button-quiet" href="${CONSOLE_ROUTES.bots}">Bot 与节点</a>`);
}
