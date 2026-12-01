import type { PlatformAccount } from './platform-auth.ts';
import type { ConsoleBotNodeView, PersonalBotAccountView } from './platform-bots.ts';
import { platformId } from './platform-common.ts';
import { code, consoleTable, CONSOLE_ROUTES as routes, escape, form, hidden, icon, page, time, type ConsoleContext } from './platform-console.ts';
import { userPath } from './platform-console-control.ts';
import { relationshipControlPath, relationshipsPath } from './platform-console-relationships.ts';

export interface AccountPersonalBotSummary {
  readonly account: PlatformAccount;
  readonly view: PersonalBotAccountView;
}

const approvalLabels: Record<ConsoleBotNodeView['approval'], string> = {
  approved: '已批准',
  pending: '待审核',
  rejected: '已拒绝',
};

const statusLabels: Record<ConsoleBotNodeView['status'], string> = {
  enabled: '已启用',
  disabled: '已停用',
  revoked: '已撤销',
};

const contactLabels: Record<ConsoleBotNodeView['contact'], string> = {
  online: '在线',
  offline: '离线',
  unknown: '尚无联系',
};

function statusPill(kind: 'active' | 'pending' | 'off' | '', text: string): string {
  return `<span class="pill${kind ? ` ${kind}` : ''}">${escape(text)}</span>`;
}

export function consoleBots(
  context: ConsoleContext,
  botNodes: readonly ConsoleBotNodeView[],
  accounts: readonly PlatformAccount[],
  personalSummaries: readonly AccountPersonalBotSummary[],
): string {
  const { csrf, principal } = context;
  const actorId = principal.account.accountId;
  const accountById = new Map(accounts.map(a => [a.accountId, a]));
  const totalBots = botNodes.reduce((sum, node) => sum + node.bots.length, 0);
  const totalPersonal = botNodes.reduce((sum, node) => sum + node.personalBotCount, 0);
  const pendingNodes = botNodes.filter(node => node.approval === 'pending' && node.status !== 'revoked').length;

  const statsHtml = `<div class="stats" aria-label="Bot 运行概况">
    <div class="stat">${icon('bot')}<strong>${botNodes.length}</strong><span>已登记 Bot 节点</span></div>
    <div class="stat">${icon('relationships')}<strong>${totalBots}</strong><span>官方 Bot 目录</span></div>
    <div class="stat">${icon('users')}<strong>${totalPersonal}</strong><span>个人 Bot 已占用</span></div>
    <a class="stat${pendingNodes ? ' is-alert' : ''}" href="${relationshipsPath}">${icon('operations')}<strong>${pendingNodes}</strong><span>待审核 Bot 节点</span></a>
  </div>`;

  const nodeRecords = botNodes.map(node => {
    const approvalTone = node.approval === 'approved' ? 'active' : node.approval === 'pending' ? 'pending' : 'off';
    const statusTone = node.status === 'enabled' ? 'active' : 'off';
    const contactTone = node.contact === 'online' ? 'active' : node.contact === 'offline' ? 'off' : '';
    const relHref = `${relationshipsPath}/${encodeURIComponent(actorId)}#${encodeURIComponent(node.nodeId)}`;

    const approveAction = node.approval === 'pending' && node.status !== 'revoked'
      ? form(relationshipControlPath, csrf,
        hidden('workspaceAccount', actorId)
        + hidden('type', 'bot.node.approval.set')
        + hidden('nodeId', node.nodeId)
        + hidden('approval', 'yes')
        + hidden('expectedRevision', node.desiredRevision)
        + hidden('operationId', platformId('op_')),
        '批准接入')
      : '';

    const toggleAction = node.approval === 'approved' && node.status !== 'revoked'
      ? node.status === 'enabled'
        ? `<details class="danger-fold"><summary>停用节点</summary><div class="confirm"><p>停用后该节点托管的全部官方 Bot 与个人 Bot 将停止受理新请求并挂起定时任务。</p>${form(relationshipControlPath, csrf,
          hidden('workspaceAccount', actorId)
          + hidden('type', 'bot.node.status.set')
          + hidden('nodeId', node.nodeId)
          + hidden('status', 'disabled')
          + hidden('expectedRevision', node.desiredRevision)
          + hidden('operationId', platformId('op_')),
          '确认停用')}</div></details>`
        : form(relationshipControlPath, csrf,
          hidden('workspaceAccount', actorId)
          + hidden('type', 'bot.node.status.set')
          + hidden('nodeId', node.nodeId)
          + hidden('status', 'enabled')
          + hidden('expectedRevision', node.desiredRevision)
          + hidden('operationId', platformId('op_')),
          '重新启用')
      : '';

    const actions = `<div class="actions">${approveAction}<a class="button button-quiet" href="${relHref}">关系画布</a>${toggleAction}</div>`;

    return [
      `<strong class="entity">${escape(node.displayName)}</strong><small class="identifier">${code(node.nodeId)}</small>`,
      `<div class="status-group">${statusPill(approvalTone, approvalLabels[node.approval])}${statusPill(statusTone, statusLabels[node.status])}</div>`,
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
    const manageHref = `${relationshipsPath}/${encodeURIComponent(actorId)}#${encodeURIComponent(`${node.nodeId}_${bot.botId}`)}`;

    return [
      `<strong class="entity">${escape(bot.displayName)}</strong><small class="identifier">${code(bot.botId)}${bot.description ? ` · ${escape(bot.description)}` : ''}</small>`,
      escape(node.displayName),
      `<div class="status-group">${packsHtml}</div>`,
      modelsHtml,
      grantedHtml,
      `<a class="button" href="${manageHref}">管理授权</a>`,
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
      `<a class="entity" href="${userPath(account.accountId)}">${escape(account.displayName)}</a><small class="identifier">@${escape(account.username)}</small>`,
      statusHtml,
      targetHtml,
      quotaHtml,
      `<a class="button button-quiet" href="${userPath(account.accountId)}#personal-bots">配置名额</a>`,
    ];
  });

  const body = `${statsHtml}
    ${consoleTable('Bot 节点（容器运行实例）', ['节点', '状态', '连接', '运行时与修订', '托管规模', '操作'], nodeRecords, '暂无已登记 Bot 节点。部署 bot-runtime 容器并完成注册后将自动出现在此处。', '查找节点')}
    ${consoleTable('官方 Bot 目录', ['官方 Bot', '所属节点', '能力包', '白名单模型', '已授权账号', '操作'], officialBotRecords, '暂无已上报的官方 Bot。', '查找官方 Bot')}
    ${consoleTable('个人 Bot 自建配额总览', ['账号', '自建资格', '默认节点与模板', '已用 / 名额', '操作'], personalRecords, '暂无账号记录。', '查找账号')}`;

  return page(
    'Bot 与节点',
    body,
    context,
    routes.bots,
    '',
    `<a class="button button-primary" href="${relationshipsPath}">在账号关系中授权</a>`,
  );
}
