import { BOT_MIN_APP_VERSION } from '@dsh-mobile/protocol';
import type { PlatformAccount } from './platform-auth.ts';
import type { ConsoleBotNodeView, ConsoleBotView, PersonalBotAccountView } from './platform-bots.ts';
import { platformId } from './platform-common.ts';
import { code, consoleTable, CONSOLE_ROUTES as routes, escape, form, hidden, icon, notice, page, time, type ConsoleContext } from './platform-console.ts';
import { unifiedDevicePill, userPath } from './platform-console-control.ts';
import { relationshipControlPath, relationshipsPath } from './platform-console-relationships.ts';

export interface AccountPersonalBotSummary {
  readonly account: PlatformAccount;
  readonly view: PersonalBotAccountView;
}

const contactLabels: Record<ConsoleBotNodeView['contact'], string> = {
  online: '在线',
  offline: '离线',
  unknown: '尚无联系',
};

function statusPill(kind: 'active' | 'pending' | 'off' | '', text: string): string {
  return `<span class="pill${kind ? ` ${kind}` : ''}">${escape(text)}</span>`;
}

export function botGrantDrawerPath(nodeId: string, botId: string): string {
  return `${routes.bots}/${encodeURIComponent(nodeId)}/${encodeURIComponent(botId)}`;
}

function renderBotGrantDrawer(
  context: ConsoleContext,
  node: ConsoleBotNodeView,
  bot: ConsoleBotView,
  accounts: readonly PlatformAccount[],
): string {
  const { csrf, principal } = context;
  const actorId = principal.account.accountId;
  const drawerUrl = botGrantDrawerPath(node.nodeId, bot.botId);
  const nodeReady = node.approval === 'approved' && node.status === 'enabled';
  const activeAccounts = accounts.filter(account => account.status === 'active' || bot.grants.some(g => g.accountId === account.accountId && g.status === 'enabled'));

  const entries = activeAccounts.map(account => {
    const grant = bot.grants.find(g => g.accountId === account.accountId);
    const enabled = grant?.status === 'enabled';
    const stateBadge = enabled
      ? statusPill(grant?.applied ? 'active' : 'pending', grant?.applied ? '已授权 · 已同步' : '已授权 · 等待同步')
      : '<span class="pill">未授权</span>';
    let actionHtml = '';
    if (!nodeReady) {
      actionHtml = '<span class="muted">需先批准并启用节点</span>';
    } else if (enabled) {
      actionHtml = `<details class="danger-fold"><summary>撤销授权</summary><div class="confirm"><p>撤销 ${escape(account.displayName)} 对「${escape(bot.displayName)}」的访问权？进行中的会话与定时任务将被挂起。</p>${form(relationshipControlPath, csrf,
        hidden('workspaceAccount', actorId) + hidden('returnTo', drawerUrl)
        + hidden('type', 'bot.grant.set') + hidden('nodeId', node.nodeId) + hidden('botId', bot.botId)
        + hidden('accountId', account.accountId) + hidden('status', 'revoked') + hidden('role', grant?.role ?? 'user')
        + hidden('operationId', platformId('op_')), '确认撤销', { buttonClass: 'button-danger-solid' })}</div></details>`;
    } else if (account.status === 'active') {
      actionHtml = form(relationshipControlPath, csrf,
        hidden('workspaceAccount', actorId) + hidden('returnTo', drawerUrl)
        + hidden('type', 'bot.grant.set') + hidden('nodeId', node.nodeId) + hidden('botId', bot.botId)
        + hidden('accountId', account.accountId) + hidden('status', 'enabled') + hidden('role', 'user')
        + hidden('operationId', platformId('op_')), '授予访问', { buttonClass: 'button-primary' });
    } else {
      actionHtml = '<span class="muted">账号未启用</span>';
    }
    return `<div class="line" data-filter-item>
      <p><strong>${escape(account.displayName)}</strong><small>@${escape(account.username)} · ${stateBadge}</small></p>
      ${actionHtml}
    </div>`;
  }).join('');

  const approveNodePrompt = !nodeReady && node.approval === 'pending'
    ? `<p class="notice">所属节点「${escape(node.displayName)}」尚待审核，批准后即可给账号授权。</p>
       ${form(relationshipControlPath, csrf, hidden('workspaceAccount', actorId) + hidden('returnTo', drawerUrl)
         + hidden('type', 'bot.node.approval.set') + hidden('nodeId', node.nodeId) + hidden('approval', 'yes')
         + hidden('expectedRevision', node.desiredRevision) + hidden('operationId', platformId('op_')), '批准节点接入', { buttonClass: 'button-primary' })}`
    : '';

  return `<dialog class="drawer" open closedby="any" data-drawer-dialog aria-labelledby="bot-drawer-title">
    <div class="split"><strong>管理官方 Bot 授权</strong><a class="button button-quiet" data-close autofocus href="${routes.bots}">关闭</a></div>
    <h2 id="bot-drawer-title">${escape(bot.displayName)}</h2>
    <p class="drawer-header-meta">所属节点：${escape(node.displayName)} · ${code(bot.botId)}<br>授权按<strong>账号级</strong>生效：名下已批准手机均可直连，无需 Tailscale。</p>
    ${approveNodePrompt}
    <div data-list-filter>
      <div class="table-tools" hidden><label>查找账号<span class="search-field">${icon('search')}<input type="search" autocomplete="off" placeholder="输入姓名或用户名…"></span></label><span role="status"></span></div>
      ${entries || '<p class="muted">暂无可授权账号。</p>'}
      <p class="empty filter-empty" hidden>没有匹配的账号。</p>
    </div>
  </dialog>`;
}

export function consoleBots(
  context: ConsoleContext,
  botNodes: readonly ConsoleBotNodeView[],
  accounts: readonly PlatformAccount[],
  personalSummaries: readonly AccountPersonalBotSummary[],
  options: {
    selectedBot?: { node: ConsoleBotNodeView; bot: ConsoleBotView };
    savedNotice?: 'saved' | 'saved-first';
    errorMessage?: string;
  } = {},
): string {
  const { csrf, principal } = context;
  const actorId = principal.account.accountId;
  const accountById = new Map(accounts.map(a => [a.accountId, a]));
  const totalBots = botNodes.reduce((sum, node) => sum + node.bots.length, 0);
  const totalPersonal = botNodes.reduce((sum, node) => sum + node.personalBotCount, 0);
  const pendingNodes = botNodes.filter(node => node.approval === 'pending' && node.status !== 'revoked').length;

  const bannerHtml = options.errorMessage
    ? `<p role="alert" tabindex="-1" autofocus>${escape(options.errorMessage)}</p>`
    : options.savedNotice === 'saved-first'
      ? notice(`Bot 授权已保存。请提示该账号将 App 升级至 ${BOT_MIN_APP_VERSION} 或更高版本后再连接 Bot。`)
      : options.savedNotice === 'saved'
        ? notice('Bot 节点或授权设置已保存。')
        : '';

  const statsHtml = `<div class="stats" aria-label="Bot 运行概况">
    <div class="stat">${icon('bot')}<strong>${botNodes.length}</strong><span>已登记 Bot 节点</span></div>
    <div class="stat">${icon('relationships')}<strong>${totalBots}</strong><span>官方 Bot 目录</span></div>
    <div class="stat">${icon('users')}<strong>${totalPersonal}</strong><span>个人 Bot 已占用</span></div>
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
        ? `<details class="danger-fold"><summary>暂停节点</summary><div class="confirm"><p>暂停后该节点托管的全部官方 Bot 与个人 Bot 将停止受理新请求并挂起定时任务。</p>${form(relationshipControlPath, csrf,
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
      `${escape(node.runtimeVersion)}<small class="identifier">修订 ${node.appliedRevision} / ${node.desiredRevision}</small>`,
      `官方 Bot ${node.bots.length} 只<small class="identifier">个人 Bot ${node.personalBotCount} 只</small>`,
      actions,
    ];
  });

  const officialBotRecords = botNodes.flatMap(node => node.bots.map(bot => {
    const enabledGrants = bot.grants.filter(g => g.status === 'enabled');
    const grantNames = enabledGrants.map(g => {
      const account = accountById.get(g.accountId);
      return account ? escape(account.displayName) : code(g.accountId);
    });
    const packsHtml = bot.capabilityPacks.length
      ? bot.capabilityPacks.map(pack => `<span class="pill">${escape(pack)}</span>`).join(' ')
      : '<span class="muted">无</span>';
    const modelsHtml = bot.allowedModels.length ? escape(bot.allowedModels.join(', ')) : '<span class="muted">无</span>';
    const grantedHtml = enabledGrants.length
      ? `${statusPill('active', `${enabledGrants.length} 人`)}<small class="identifier">${grantNames.join('、')}</small>`
      : '<span class="muted">暂未授权</span>';

    return [
      `<strong class="entity">${escape(bot.displayName)}</strong><small class="identifier">${code(bot.botId)}${bot.description ? ` · ${escape(bot.description)}` : ''}</small>`,
      `${escape(node.displayName)}${node.approval !== 'approved' ? '<small class="identifier">节点待审核</small>' : ''}`,
      `<div class="status-group">${packsHtml}</div>`,
      modelsHtml,
      grantedHtml,
      `<a class="button button-primary" href="${botGrantDrawerPath(node.nodeId, bot.botId)}">管理授权</a>`,
    ];
  }));

  const personalRecords = personalSummaries.map(({ account, view }) => {
    const settings = view.settings;
    const statusHtml = settings
      ? statusPill(settings.enabled ? 'active' : 'off', settings.enabled ? '允许创建' : '自建已关闭')
      : '<span class="muted">未开启</span>';
    const targetHtml = settings
      ? `${code(settings.nodeId)} / ${code(settings.templateId)}`
      : '<span class="muted">—</span>';
    const quotaHtml = settings ? `${view.used} / ${settings.limit}` : '0 / 0';
    return [
      `<a class="entity" href="${userPath(account.accountId)}#personal-bots">${escape(account.displayName)}</a><small class="identifier">@${escape(account.username)}</small>`,
      statusHtml,
      targetHtml,
      quotaHtml,
      `<a class="button button-quiet" href="${userPath(account.accountId)}#personal-bots">配置名额</a>`,
    ];
  });

  const drawerHtml = options.selectedBot
    ? renderBotGrantDrawer(context, options.selectedBot.node, options.selectedBot.bot, accounts)
    : '';

  const body = `${bannerHtml}${statsHtml}
    ${consoleTable('Bot 节点（容器运行实例）', ['节点', '状态', '连接', '运行时与修订', '托管规模', '操作'], nodeRecords, '暂无已登记 Bot 节点。部署 bot-runtime 容器并完成注册后将自动出现在此处。', '查找节点')}
    ${consoleTable('官方 Bot 目录', ['官方 Bot', '所属节点', '能力包', '白名单模型', '已授权账号', '操作'], officialBotRecords, '暂无已上报的官方 Bot。', '查找官方 Bot')}
    ${consoleTable('个人 Bot 自建配额总览', ['账号', '自建资格', '默认节点与模板', '已用 / 名额', '操作'], personalRecords, '暂无账号记录。', '查找账号')}
    ${drawerHtml}`;

  return page(
    'Bot 与节点',
    body,
    context,
    routes.bots,
    '',
    `<a class="button button-quiet" href="${relationshipsPath}">拓扑视图</a>`,
  );
}
