import { BOT_MIN_APP_VERSION, type BotModelMetadata, type BotNodeCapabilitiesReport, type BotPersonalState } from '@dsh-mobile/protocol';
import type { PlatformAccount } from './platform-auth.ts';
import type { AccountBotItemView, AccountBotManagementView, ConsoleBotNodeView } from './platform-bots.ts';
import { platformId } from './platform-common.ts';
import { consoleBotGroupDissolvePath, type PlatformBotGroups } from './platform-bot-groups.ts';
import { code, consoleTable, CONSOLE_ROUTES as routes, escape, form, hidden, icon, notice, page, time, type ConsoleContext } from './platform-console.ts';
import { unifiedDevicePill, userPath } from './platform-console-control.ts';
import { personalBotAdminPath } from './platform-console-personal-bots.ts';
import { relationshipControlPath, relationshipsPath } from './platform-console-relationships.ts';

export interface AccountBotSummary {
  readonly account: PlatformAccount;
  readonly view: AccountBotManagementView;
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
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  return n.toLocaleString('en-US');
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
  if (cap.gitlabConnector) tags.push('GitLab');
  if (cap.cteamConnector) tags.push('CTeam');
  if (cap.obsidianConnector) tags.push('Obsidian');
  if (cap.dshDispatch) tags.push('DSH 工作台调度');
  if (cap.multiUserGroups) tags.push('跨账号 Bot 群聊');
  if (!tags.length) return '<span class="muted">仅基础对话</span>';
  return `<div class="model-chips">${tags.map(t => `<span class="pill active">${escape(t)}</span>`).join('')}</div>`;
}

function renderModelPoolCell(models: readonly BotModelMetadata[]): string {
  if (!models.length) return '<span class="muted">尚未上报模型</span>';
  const discovered = models.filter(m => m.source === 'discovered').length;
  const configured = models.length - discovered;
  const summaryParts: string[] = [`共 ${models.length} 个`];
  if (discovered > 0) summaryParts.push(`自动发现 ${discovered}`);
  if (configured > 0) summaryParts.push(`静态 ${configured}`);
  const preview = models.slice(0, 3).map(m => code(m.id)).join(' ');
  if (models.length <= 3) {
    return `<div>${escape(summaryParts.join(' · '))}</div><small class="identifier">${preview}</small>`;
  }
  const rest = models.map(m => `${code(m.id)} <span class="muted">(${m.source === 'discovered' ? '自动发现' : '静态'})</span>`).join('<br>');
  return `<div>${escape(summaryParts.join(' · '))}</div><small class="identifier">${preview} …</small>
    <details class="fold"><summary>查看全部 ${models.length} 个模型</summary><div>${rest}</div></details>`;
}

export function consoleBots(
  context: ConsoleContext,
  botNodes: readonly ConsoleBotNodeView[],
  accountSummaries: readonly AccountBotSummary[],
  userBots: readonly AccountBotItemView[],
  options: {
    sharedGroups?: ReturnType<PlatformBotGroups['adminGroups']>;
    savedNotice?: 'saved' | 'saved-first';
    errorMessage?: string;
  } = {},
): string {
  const { csrf, principal } = context;
  const actorId = principal.account.accountId;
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

  const statsHtml = `<div class="stats" aria-label="Bot 运行概况">
    <div class="stat">${icon('bot')}<strong>${botNodes.length}</strong><span>已登记 Bot 节点</span></div>
    <div class="stat">${icon('relationships')}<strong>${totalModels}</strong><span>已上报可用模型</span></div>
    <div class="stat">${icon('users')}<strong>${totalUserBots}</strong><span>全站用户 Bot</span></div>
    <div class="stat">${icon('search')}<strong>${escape(formatCompact(totalTokensToday))}</strong><span>今日 UTC Token · 搜索 ${totalSearchesToday} 次</span></div>
    <a class="stat${pendingNodes ? ' is-alert' : ''}" href="${routes.overview}#pending-devices">${icon('operations')}<strong>${pendingNodes}</strong><span>待审核 Bot 节点</span></a>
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
        ? `<details class="danger-fold"><summary>暂停节点</summary><div class="confirm"><p>暂停后该节点托管的全部用户 Bot 将停止受理新请求并挂起定时任务。</p>${form(relationshipControlPath, csrf,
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

    const actions = `<div class="actions">${approveAction}${toggleAction}<a class="button button-quiet" href="${relHref}">拓扑</a></div>`;

    return [
      `<strong class="entity">${escape(node.displayName)}</strong><small class="identifier">${code(node.nodeId)}</small>`,
      unifiedDevicePill(node.approval, node.status),
      `${statusPill(contactTone, contactLabels[node.contact])}<small class="identifier">${time(node.lastContactAt, '尚未联系', true)}</small>`,
      `${escape(node.runtimeVersion)}<small class="identifier">策略修订 ${node.appliedRevision} / ${node.desiredRevision}</small>`,
      renderNodeCapabilities(node.capabilities),
      renderModelPoolCell(node.models),
      `已分配 ${node.assignedAccountCount} 账号<small class="identifier">用户 Bot ${node.personalBotCount} 只</small>`,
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

    const permBadges: string[] = [];
    if (policy && policy.status === 'enabled') {
      if (policy.permissions.search) permBadges.push('<span class="pill active">搜索</span>');
      if (policy.permissions.browser) permBadges.push('<span class="pill active">浏览器</span>');
      if (policy.permissions.schedules) permBadges.push('<span class="pill active">定时</span>');
      if (policy.permissions.connectors) permBadges.push('<span class="pill active">连接器</span>');
      if (policy.permissions.enterpriseConnectors) permBadges.push('<span class="pill active">企业连接器</span>');
      if (policy.permissions.intranetConnectors) permBadges.push('<span class="pill active">内网连接器</span>');
      if (policy.permissions.dshDispatch) permBadges.push('<span class="pill active">DSH 工作台调度</span>');
      if (policy.permissions.multiUserGroups) permBadges.push('<span class="pill active">跨账号群聊</span>');
      if (account.role === 'admin' && policy.permissions.computer) permBadges.push('<span class="pill active">电脑控制</span>');
    }
    const permHtml = policy
      ? (permBadges.length ? `<div class="model-chips">${permBadges.join('')}</div>` : '<span class="pill">仅对话</span>')
      : '<span class="muted">—</span>';

    const modelsHtml = policy
      ? (policy.allowedModels.length
          ? `${escape(`${policy.allowedModels.length} 个模型`)}<small class="identifier">${policy.allowedModels.slice(0, 2).map(m => code(m)).join(' ')}${policy.allowedModels.length > 2 ? ' …' : ''}</small>`
          : '<span class="pill pending">未分配模型</span>')
      : '<span class="muted">—</span>';

    const usageHtml = policy
      ? `Token ${escape(formatCompact(usage?.tokensUsed ?? 0))} / ${escape(formatCompact(policy.quotas.maxDailyTokens))}
         <small class="identifier">搜索 ${usage?.searchCalls ?? 0}/${policy.quotas.maxDailySearches} · 回合 ${usage?.turnsCount ?? 0}/${policy.quotas.maxDailyTurns} · 定时 ${usage?.activeSchedules ?? 0}/${policy.quotas.maxActiveSchedules}</small>`
      : '<span class="muted">—</span>';

    const quotaHtml = policy ? `${view.used} / ${policy.limit}` : '0 / 0';
    return [
      `<a class="entity" href="${userPath(account.accountId)}#tab-bots">${escape(account.displayName)}</a><small class="identifier">@${escape(account.username)}</small>`,
      statusHtml,
      permHtml,
      modelsHtml,
      usageHtml,
      quotaHtml,
      `<a class="button ${policy ? 'button-quiet' : 'button-primary'}" href="${userPath(account.accountId)}#tab-bots">${policy ? '调整配置' : '配置 Bot'}</a>`,
    ];
  });

  const userBotRecords = userBots.map(bot => {
    const owner = accountById.get(bot.ownerAccountId);
    const ownerHtml = owner
      ? `<a class="entity" href="${userPath(owner.accountId)}#tab-bots">${escape(owner.displayName)}</a><small class="identifier">@${escape(owner.username)}</small>`
      : code(bot.ownerAccountId);
    const ownerPolicy = accountSummaries.find(s => s.account.accountId === bot.ownerAccountId)?.view.policy ?? null;
    const actionUrl = personalBotAdminPath(bot.ownerAccountId);
    const canDisable = bot.state === 'ready' || bot.state === 'preparing';
    const canEnable = bot.state === 'disabled' && ownerPolicy?.status === 'enabled' && ownerPolicy.nodeId === bot.nodeId;
    let actionHtml = '';
    if (canDisable) {
      actionHtml = `<details class="danger-fold"><summary>停用</summary><div class="confirm"><p>停用「${escape(bot.displayName)}」？</p>${form(
        actionUrl,
        csrf,
        hidden('type', 'disable')
        + hidden('returnTo', routes.bots)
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
        + hidden('returnTo', routes.bots)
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
      `<strong class="entity">${escape(bot.displayName)}</strong><small class="identifier">${code(bot.botId)}</small>`,
      ownerHtml,
      `${escape(bot.nodeName)}<small class="identifier">${code(bot.nodeId)}</small>`,
      statusPill(tone, botStateLabels[bot.state]),
      time(bot.createdAt, '—', true),
      actionHtml,
    ];
  });

  const sharedGroupRecords = (options.sharedGroups ?? []).map(group => [
    code(group.groupId), code(group.nodeId), String(group.memberCount), String(group.botCount),
    `<details class="danger-fold"><summary>解散群聊</summary><div class="confirm"><p>解散后，群成员将失去访问权限。</p>${form(
      consoleBotGroupDissolvePath, csrf, hidden('groupId', group.groupId) + hidden('expectedRevision', group.revision),
      '确认解散', { buttonClass: 'button-danger-solid' },
    )}</div></details>`,
  ]);

  const body = `${bannerHtml}${statsHtml}
    ${consoleTable('Bot 节点与模型池', ['节点', '状态', '连接', '运行时与修订', '节点能力', '已上报模型池', '托管规模', '操作'], nodeRecords, '暂无已登记 Bot 节点。部署 bot-runtime 容器并完成注册后将自动上报可用模型与能力。', '查找节点')}
    ${consoleTable(`账号 Bot 策略与今日用量（UTC ${dayKey}，00:00 重置）`, ['账号', '策略状态与节点', '功能权限', '已分配模型', '今日用量 / 每日配额', 'Bot 数量', '操作'], accountRecords, '暂无账号记录。', '查找账号')}
    ${consoleTable('全部用户 Bot', ['Bot', '所属账号', '所属节点', '状态', '创建时间', '操作'], userBotRecords, '全站暂无用户创建的 Bot。', '查找 Bot')}
    <div id="shared-groups">${consoleTable('跨账号 Bot 群聊', ['群聊 ID', '节点 ID', '成员数', 'Bot 数', '操作'], sharedGroupRecords, '暂无跨账号 Bot 群聊。', '查找群聊')}</div>`;

  return page(
    'Bot 与节点',
    body,
    context,
    routes.bots,
    '',
    `<a class="button button-quiet" href="${relationshipsPath}">拓扑视图</a>`,
  );
}
