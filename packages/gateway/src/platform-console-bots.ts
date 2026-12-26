import { BOT_MIN_APP_VERSION, type BotModelMetadata, type BotNodeCapabilitiesReport, type BotPersonalState } from '@dsh-mobile/protocol';
import type { PlatformAccount } from './platform-auth.ts';
import type { AccountBotManagementView, ConsoleBotNodeView, PlatformBots } from './platform-bots.ts';
import { platformId } from './platform-common.ts';
import { consoleBotGroupDissolvePath, type PlatformBotGroups } from './platform-bot-groups.ts';
import { code, consoleTable, CONSOLE_ROUTES as routes, escape, form, hidden, icon, notice, page, time, type ConsoleContext } from './platform-console.ts';
import { unifiedDevicePill, userPath } from './platform-console-control.ts';
import { BOT_REVIEW_SCRIPT, botReviewDrawer } from './platform-console-bot-review.ts';
import { personalBotAdminPath } from './platform-console-personal-bots.ts';
import { relationshipControlPath, relationshipsPath } from './platform-console-relationships.ts';

export interface AccountBotSummary {
  readonly account: PlatformAccount;
  readonly view: Omit<AccountBotManagementView, 'nodes' | 'bots'>;
}

const contactLabels: Record<ConsoleBotNodeView['contact'], string> = {
  online: '在线',
  offline: '离线',
  unknown: '尚无联系',
};

const botStateLabels: Record<BotPersonalState, string> = {
  preparing: '准备中',
  ready: '可用',
  failed: '创建失败',
  disabled: '已停用',
  deleting: '删除中',
  deleted: '已删除',
};

function statusPill(kind: 'active' | 'pending' | 'off' | '', text: string): string {
  return `<span class="pill${kind ? ` ${kind}` : ''}">${escape(text)}</span>`;
}

function formatCompact(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  return n.toLocaleString('en-US');
}

function checklist(label: string, names: string[]): string {
  return `<details><summary>${names.length} 项${label}</summary><ul class="bot-checklist">${names.map(name => `<li>${escape(name)}</li>`).join('')}</ul></details>`;
}

function usageBar(label: string, used: number, limit: number): string {
  if (limit <= 0) return '';
  return `<progress aria-label="${label}" value="${Math.min(used, limit)}" max="${limit}" class="${used >= limit ? 'full' : ''}"></progress>`;
}

function renderNodeCapabilities(cap: BotNodeCapabilitiesReport | null): string {
  if (!cap) return '<span class="muted">尚未上报</span>';
  const tags: string[] = [];
  if (cap.webSearch) tags.push('搜索');
  if (cap.webRead) tags.push('网页读取');
  if (cap.browser) tags.push('浏览器');
  if (cap.schedules) tags.push('定时任务');
  if (cap.googleConnector) tags.push('Google');
  if (cap.computer) tags.push('电脑控制');
  if (cap.localReview) tags.push('独立本地审核');
  if (cap.gitlabConnector) tags.push('GitLab');
  if (cap.cteamConnector) tags.push('CTeam');
  if (cap.obsidianConnector) tags.push('Obsidian');
  if (cap.dshDispatch) tags.push('DSH 工作台调度');
  if (cap.multiUserGroups) tags.push('跨账号 Bot 群聊');
  if (!tags.length) return '<span class="muted">仅基础对话</span>';
  return checklist('能力', tags);
}

function renderModelPoolCell(models: readonly BotModelMetadata[]): string {
  if (!models.length) return '<span class="muted">尚未上报模型</span>';
  const groups = ['discovered', 'configured'].map(source => {
    const items = models.filter(m => (m.source === 'discovered') === (source === 'discovered'));
    return items.length ? `<small>${source === 'discovered' ? '自动发现' : '静态配置'} · ${items.length}</small>${items.map(m => code(m.id)).join('<br>')}` : '';
  });
  return `<details><summary>${models.length} 个模型</summary>${groups.join('')}</details>`;
}

export function consoleBots(
  context: ConsoleContext,
  botNodes: readonly ConsoleBotNodeView[],
  accountSummaries: readonly AccountBotSummary[],
  listing: ReturnType<PlatformBots['userBotPage']>,
  options: {
    sharedGroups?: ReturnType<PlatformBotGroups['adminGroups']>;
    savedNotice?: 'saved' | 'saved-first';
    errorMessage?: string;
  } = {},
): string {
  const { csrf, principal } = context;
  const actorId = principal.account.accountId;
  const listPath = (scope = 'all', index = 1) => `${routes.bots}/list/${scope}/${index}#tab-bots`;
  const returnTo = listPath(listing.scope, listing.page);
  const identifier = (id: string) => `<details class="identifier"><summary>ID · ${escape(id.slice(-8))}</summary>${code(id)}</details>`;
  const policies = new Map(accountSummaries.map(s => [s.account.accountId, s.view.policy]));
  const accountById = new Map(accountSummaries.map(s => [s.account.accountId, s.account]));
  const nodeNameById = new Map(botNodes.map(n => [n.nodeId, n.displayName]));
  const totalModels = botNodes.reduce((sum, node) => sum + node.models.length, 0);
  const totalUserBots = botNodes.reduce((sum, node) => sum + node.personalBotCount, 0);
  const pendingNodes = botNodes.filter(node => node.approval === 'pending' && node.status !== 'revoked').length;
  const totalTokensToday = accountSummaries.reduce((sum, s) => sum + (s.view.usageToday?.tokensUsed ?? 0), 0);
  const totalSearchesToday = accountSummaries.reduce((sum, s) => sum + (s.view.usageToday?.searchCalls ?? 0), 0);
  const dayKey = accountSummaries[0]?.view.dayKey ?? new Date().toISOString().slice(0, 10);

  const bannerHtml = options.errorMessage
    ? `<p role="alert" tabindex="-1" autofocus>${escape(options.errorMessage)}</p>`
    : options.savedNotice === 'saved-first'
      ? notice(`账号 Bot 策略已保存。请提示该账号将 App 升级至 ${BOT_MIN_APP_VERSION} 或更高版本后再创建并连接 Bot。`)
      : options.savedNotice === 'saved'
        ? notice('Bot 节点或账号策略设置已保存。')
        : '';

  const statsHtml = `<div class="bot-metrics" aria-label="Bot 运行概况">
    <div>${icon('bot')}<span>在线节点</span><strong>${botNodes.filter(n => n.contact === 'online').length} <small>/ ${botNodes.length}</small></strong></div>
    <div>${icon('relationships')}<span>上报模型</span><strong>${totalModels}</strong></div>
    <div>${icon('users')}<span>全站用户 Bot</span><strong>${totalUserBots}</strong></div>
    <div>${icon('search')}<span>今日 Token</span><strong>${escape(formatCompact(totalTokensToday))} <small>搜索 ${totalSearchesToday} 次</small></strong></div>
    ${pendingNodes ? `<a href="${routes.overview}#pending-devices">${icon('operations')}<span>待审核节点</span><strong>${pendingNodes} →</strong></a>` : ''}
  </div>`;

  const nodeRecords = botNodes.map(node => {
    const contactTone = node.contact === 'online' ? 'active' : node.contact === 'offline' ? 'off' : '';
    const relHref = `${relationshipsPath}/${encodeURIComponent(actorId)}#${encodeURIComponent(node.nodeId)}`;

    const approveAction = node.approval === 'pending' && node.status !== 'revoked'
      ? form(relationshipControlPath, csrf,
        hidden('workspaceAccount', actorId) + hidden('returnTo', routes.bots)
        + hidden('type', 'bot.node.approval.set')
        + hidden('nodeId', node.nodeId)
        + hidden('approval', 'yes')
        + hidden('expectedRevision', node.desiredRevision)
        + hidden('operationId', platformId('op_')),
        '批准接入', { buttonClass: 'button-primary' })
      : '';

    const toggleAction = node.approval === 'approved' && node.status !== 'revoked'
      ? node.status === 'enabled'
        ? `<details class="danger-fold"><summary>暂停节点</summary><div class="confirm"><p>「${escape(node.displayName)}」已分配给 ${node.assignedAccountCount} 个账号，托管 ${node.personalBotCount} 个 Bot。暂停后全部停止受理新请求并挂起定时任务。</p>${form(relationshipControlPath, csrf,
          hidden('workspaceAccount', actorId) + hidden('returnTo', routes.bots)
          + hidden('type', 'bot.node.status.set')
          + hidden('nodeId', node.nodeId)
          + hidden('status', 'disabled')
          + hidden('expectedRevision', node.desiredRevision)
          + hidden('operationId', platformId('op_')),
          '确认暂停', { buttonClass: 'button-danger-solid' })}</div></details>`
        : form(relationshipControlPath, csrf,
          hidden('workspaceAccount', actorId) + hidden('returnTo', routes.bots)
          + hidden('type', 'bot.node.status.set')
          + hidden('nodeId', node.nodeId)
          + hidden('status', 'enabled')
          + hidden('expectedRevision', node.desiredRevision)
          + hidden('operationId', platformId('op_')),
          '重新启用', { buttonClass: 'button-primary' })
      : '';

    const reviewAction = `<button type="button" hidden aria-haspopup="dialog" aria-controls="bot-review" data-review-node="${escape(node.nodeId)}" data-name="${escape(node.displayName)}">本地审核</button>`;
    const actions = `<div class="actions">${approveAction}${reviewAction}${toggleAction}<a class="button button-quiet" href="${relHref}">拓扑</a></div>`;

    return [
      `<strong class="entity">${escape(node.displayName)}</strong>${identifier(node.nodeId)}`,
      `${unifiedDevicePill(node.approval, node.status)} ${statusPill(contactTone, contactLabels[node.contact])}<small class="identifier">${time(node.lastContactAt, '尚未联系', true)}</small>`,
      `${escape(node.runtimeVersion)}<small class="identifier">${node.appliedRevision === node.desiredRevision ? `已同步 · r${node.appliedRevision}` : `待同步 · r${node.appliedRevision} → r${node.desiredRevision}`}</small>`,
      renderNodeCapabilities(node.capabilities),
      renderModelPoolCell(node.models),
      `${node.assignedAccountCount} 个账号<br><a href="${listPath(node.nodeId)}">查看 Bot（${node.personalBotCount}）</a>`,
      actions,
    ];
  });

  const accountRecords = accountSummaries.map(({ account, view }) => {
    const policy = view.policy;
    const usage = view.usageToday;
    const statusHtml = policy
      ? `${statusPill(policy.status === 'enabled' ? 'active' : 'off', policy.status === 'enabled' ? (policy.canCreate ? '已启用 · 可自建' : '已启用 · 禁新建') : '已停用')}
         <small class="identifier">${escape(nodeNameById.get(policy.nodeId) ?? policy.nodeId)}</small>`
      : '<span class="muted">未配置</span>';

    const grants: string[] = [];
    if (policy && policy.status === 'enabled') {
      if (policy.permissions.search) grants.push('搜索');
      if (policy.permissions.browser) grants.push('浏览器');
      if (policy.permissions.schedules) grants.push('定时');
      if (policy.permissions.connectors) grants.push('连接器');
      if (policy.permissions.enterpriseConnectors) grants.push('企业连接器');
      if (policy.permissions.intranetConnectors) grants.push('内网连接器');
      if (policy.permissions.dshDispatch) grants.push('DSH 工作台调度');
      if (policy.permissions.multiUserGroups) grants.push('跨账号群聊');
      if (account.role === 'admin' && policy.permissions.computer) grants.push('电脑控制');
    }
    const permHtml = policy
      ? (grants.length ? checklist('权限', grants) : policy.status === 'enabled' ? '仅对话' : '已停用')
      : '<span class="muted">—</span>';

    const modelsHtml = policy
      ? (policy.allowedModels.length
          ? `<details><summary>${policy.allowedModels.length} 个模型</summary>${policy.allowedModels.map(m => code(m)).join('<br>')}</details>`
          : '<span class="pill pending">未分配模型</span>')
      : '<span class="muted">—</span>';

    const usageHtml = policy
      ? `Token ${escape(formatCompact(usage?.tokensUsed ?? 0))} / ${escape(formatCompact(policy.quotas.maxDailyTokens))}${usageBar('今日 Token', usage?.tokensUsed ?? 0, policy.quotas.maxDailyTokens)}
         <small class="identifier">搜索 ${usage?.searchCalls ?? 0}/${policy.quotas.maxDailySearches} · 回合 ${usage?.turnsCount ?? 0}/${policy.quotas.maxDailyTurns} · 定时 ${usage?.activeSchedules ?? 0}/${policy.quotas.maxActiveSchedules}</small>`
      : '<span class="muted">—</span>';

    const quotaHtml = `<a href="${listPath(account.accountId)}">${policy ? `${view.used} / ${policy.limit}${view.used >= policy.limit ? ' · 已满' : ''}` : '查看 Bot'}</a>${policy ? usageBar('Bot 数量', view.used, policy.limit) : ''}`;
    return [
      `<a class="entity" href="${userPath(account.accountId)}#tab-bots">${escape(account.displayName)}</a><small class="identifier">@${escape(account.username)}</small>`,
      statusHtml,
      permHtml,
      modelsHtml,
      usageHtml,
      quotaHtml,
      `<a class="button" href="${userPath(account.accountId)}#tab-bots">${policy ? '调整配置' : '配置 Bot'}</a>`,
    ];
  });

  const userBotRecords = listing.items.map(bot => {
    const owner = accountById.get(bot.ownerAccountId);
    const ownerHtml = owner
      ? `<a class="entity" href="${userPath(owner.accountId)}#tab-bots">${escape(owner.displayName)}</a><small class="identifier">@${escape(owner.username)}</small>`
      : code(bot.ownerAccountId);
    const ownerPolicy = policies.get(bot.ownerAccountId);
    const actionUrl = personalBotAdminPath(bot.ownerAccountId);
    const canDisable = bot.state === 'ready' || bot.state === 'preparing';
    const canEnable = bot.state === 'disabled' && ownerPolicy?.status === 'enabled' && ownerPolicy.nodeId === bot.nodeId;
    let actionHtml = '';
    if (canDisable) {
      actionHtml = `<details class="danger-fold"><summary>停用</summary><div class="confirm"><p>停用 ${escape(owner ? '@' + owner.username : bot.ownerAccountId)} 的「${escape(bot.displayName)}」（${escape(bot.botId.slice(-8))}）？</p>${form(
        actionUrl,
        csrf,
        hidden('type', 'disable')
        + hidden('returnTo', returnTo)
        + hidden('nodeId', bot.nodeId)
        + hidden('botId', bot.botId)
        + hidden('expectedRevision', String(bot.revision))
        + hidden('operationId', platformId('op_')),
        '确认停用',
        { buttonClass: 'button-danger-solid' },
      )}</div></details>`;
    } else if (canEnable) {
      actionHtml = form(
        actionUrl,
        csrf,
        hidden('type', 'enable')
        + hidden('returnTo', returnTo)
        + hidden('nodeId', bot.nodeId)
        + hidden('botId', bot.botId)
        + hidden('expectedRevision', String(bot.revision))
        + hidden('operationId', platformId('op_')),
        '启用',
        { buttonClass: 'button-primary' },
      );
    }
    const tone = bot.state === 'ready' ? 'active' : bot.state === 'disabled' || bot.state === 'failed' ? 'off' : 'pending';
    return [
      `<strong class="entity">${escape(bot.displayName)}</strong>${identifier(bot.botId)}`,
      ownerHtml,
      `${escape(bot.nodeName)}${identifier(bot.nodeId)}`,
      statusPill(tone, botStateLabels[bot.state]),
      time(bot.createdAt, '—', true),
      actionHtml,
    ];
  });

  const sharedGroupRecords = (options.sharedGroups ?? []).map(group => [
    code(group.groupId), `${escape(nodeNameById.get(group.nodeId) ?? '未知节点')}${identifier(group.nodeId)}`, String(group.memberCount), String(group.botCount),
    `<details class="danger-fold"><summary>解散群聊</summary><div class="confirm"><p>解散后，群成员将失去访问权限。</p>${form(
      consoleBotGroupDissolvePath, csrf, hidden('groupId', group.groupId) + hidden('expectedRevision', group.revision),
      '确认解散', { buttonClass: 'button-danger-solid' },
    )}</div></details>`,
  ]);

  const { scope, total, pages, page: index } = listing;
  const owner = scope && accountById.get(scope);
  const title = owner ? `${owner.displayName} @${owner.username} 的 Bot` : scope ? `${nodeNameById.get(scope) ?? scope} 的 Bot` : '全部用户 Bot';
  const navigation = `<div class="actions">
    ${scope ? `<a class="button" href="${listPath()}">查看全站 Bot</a>` : ''}
    ${pages > 1 ? `<span>共 ${total} 条 · 第 ${index} / ${pages} 页</span>` : ''}
    ${index > 1 ? `<a class="button" href="${listPath(scope, index - 1)}">上一页</a>` : ''}
    ${index < pages ? `<a class="button" href="${listPath(scope, index + 1)}">下一页</a>` : ''}</div>`;
  const tabs = [
    ['nodes', '节点与模型', nodeRecords.length], ['accounts', '账号与配额', accountRecords.length],
    ['bots', '用户 Bot', scope ? '已筛选' : total], ['groups', '跨账号群聊', sharedGroupRecords.length],
  ] as const;
  const body = `${bannerHtml}${statsHtml}
  <div data-tab-group class="bot-catalog">
    <div class="tabs" role="tablist" aria-label="Bot 管理">${tabs.map(([key, label, count]) =>
      `<button type="button" role="tab" aria-selected="${key === 'nodes'}" data-tab-target="${key}">${label} <span class="tab-count">${count}</span></button>`).join('')}</div>
    <div class="tab-panels">
      <div data-tab-panel="nodes">${consoleTable('节点运行情况', ['节点', '连接状态', '版本与策略', '能力', '模型池', '托管规模', '操作'], nodeRecords, '暂无节点，注册后将在这里显示。', '查找节点')}</div>
      <div data-tab-panel="accounts" data-page-size="25">${consoleTable(`账号 Bot 策略与今日用量 · ${dayKey} UTC`, ['账号', '策略与节点', '权限', '模型', '今日用量 / 配额', 'Bot 已用 / 上限', '操作'], accountRecords, '暂无账号记录。', '搜索账号、节点或权限')}</div>
      <div data-tab-panel="bots">${scope || pages > 1 ? navigation : ''}${consoleTable(title, ['Bot', '所属账号', '所属节点', '状态', '创建时间', '操作'], userBotRecords, '此范围内暂无 Bot。', '查找本页 Bot')}</div>
      <div data-tab-panel="groups" id="shared-groups">${consoleTable('跨账号 Bot 群聊', ['群聊 ID', '托管节点', '成员数', 'Bot 数', '操作'], sharedGroupRecords, '暂无跨账号 Bot 群聊。', '查找群聊')}</div>
    </div>
  </div>${botNodes.length ? botReviewDrawer(csrf) : ''}`;

  return page(
    'Bot 与节点',
    body,
    context,
    routes.bots,
    botNodes.length ? `<script>${BOT_REVIEW_SCRIPT}</script>` : '',
    `<a class="button button-quiet" href="${relationshipsPath}">拓扑视图</a>`,
  );
}
