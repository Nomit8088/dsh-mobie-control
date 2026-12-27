import { BOT_MIN_APP_VERSION, type BotModelMetadata, type BotNodeCapabilitiesReport, type BotPersonalState } from '@dsh-mobile/protocol';
import type { PlatformAccount } from './platform-auth.ts';
import type { ConsoleBotNodeView, PlatformBots } from './platform-bots.ts';
import { platformId } from './platform-common.ts';
import { consoleBotGroupDissolvePath, type PlatformBotGroups } from './platform-bot-groups.ts';
import { code, consoleTable, CONSOLE_ROUTES as routes, escape, form, hidden, notice, page, rows, time, type ConsoleContext } from './platform-console.ts';
import { unifiedDevicePill, userPath } from './platform-console-control.ts';
import { BOT_REVIEW_SCRIPT, botReviewDrawer } from './platform-console-bot-review.ts';
import { nodePolicyStatus, personalBotAction, personalBotReceipt, policyPermissions } from './platform-console-personal-bots.ts';
import { relationshipControlPath, relationshipsPath } from './platform-console-relationships.ts';

export interface AccountBotSummary {
  readonly account: PlatformAccount;
  readonly view: ReturnType<PlatformBots['accountBotSummary']>;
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

function nodeAccessPill({ approval, status }: ConsoleBotNodeView): string {
  return approval === 'approved' && status === 'enabled' ? statusPill('active', '已启用') : unifiedDevicePill(approval, status);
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
  if (cap.spaces) tags.push('空间');
  if (!tags.length) return '<span class="muted">未上报以上扩展能力</span>';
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

function nodeLink(id: string, label: string): string {
  const key = `node-${escape(id)}`;
  return `<a href="#${key}" data-dialog-open="${key}" aria-haspopup="dialog">${escape(label)}</a>`;
}

function nodeManagement(context: ConsoleContext, node: ConsoleBotNodeView, topology: string, bots: string): string {
  const { nodeId, displayName, desiredRevision, approval, status } = node;
  const target = `${displayName} · ${nodeId} · r${desiredRevision}`;
  const scope = `${node.assignedAccountCount} 个已启用策略的账号，${node.personalBotCount} 个占用名额的 Bot，${node.groupCount} 个活跃协作群。`;
  const impact = `变更节点代次会重置本地审核名单与模型，重新核查 ${node.dispatchGrantCount} 项逐机授权。已撤销的授权不会自动恢复。`;
  const change = (label: string, value: 'yes' | 'no' | 'disabled' | 'enabled' | 'revoked') => {
    const review = value === 'yes' || value === 'no';
    const revoke = value === 'revoked';
    const restrict = value === 'no' || value === 'disabled' || revoke;
    const effect = restrict ? '阻止新请求，定时任务将受影响。' : '操作记录后仍需核对节点联系和策略回执。';
    return form(relationshipControlPath, context.csrf,
      hidden('workspaceAccount', context.principal.account.accountId) + hidden('returnTo', `${routes.bots}#node-${nodeId}`)
      + hidden('type', review ? 'bot.node.approval.set' : 'bot.node.status.set') + hidden('nodeId', nodeId)
      + hidden(review ? 'approval' : 'status', value) + hidden('expectedRevision', desiredRevision) + hidden('operationId', platformId('op_'))
      + (revoke ? `<label>输入完整节点 ID<input name="confirmNodeId" required pattern="${escape(nodeId)}" autocomplete="off" spellcheck="false"></label>` : ''),
      label, { buttonClass: revoke ? 'button-danger-solid' : restrict ? 'button-danger' : 'button-primary',
        confirm: `${label}？\n${target}\n${scope}\n${effect}${impact}${revoke ? '协作群会解散，此身份永久失效，无法恢复。' : ''}` });
  };
  return `<details id="node-${escape(nodeId)}" data-drawer="节点 · ${escape(displayName)}"><summary>${approval === 'pending' && status !== 'revoked' ? '审核节点' : '管理'}</summary>
    ${rows([
      ['节点 ID', code(nodeId)], ['登记名称', escape(node.reportedName ?? displayName)],
      ['访问与联系', `${nodeAccessPill(node)} ${contactLabels[node.contact]} · ${time(node.lastContactAt, '尚无联系', true)}`],
      ['传输方式', escape(node.transport)],
      ['运行时', escape(node.runtimeVersion)], ['节点策略', `${nodePolicyStatus(node)}${node.policyExpiresAt ? ` · 有效期至 ${time(node.policyExpiresAt, '', true)}` : ''}`],
      ['节点代次', String(node.nodeEpoch)], ['节点公钥指纹', node.keyFingerprint ? code(node.keyFingerprint) : '尚未上报'],
      ['托管规模', scope], ['目录上报', `${time(node.reportedAt ?? null, '尚未上报', true)} · r${node.reportRevision ?? 0}`],
    ])}
    <div class="actions">${renderNodeCapabilities(node.capabilities)}${renderModelPoolCell(node.models)}</div>
    <p class="muted">节点扩展能力与账号许可分别核对。专用审核模型不进入聊天模型池。</p>
    <div class="actions"><button type="button" hidden data-review-from="${escape(nodeId)}" data-name="${escape(displayName)}" aria-haspopup="dialog">本地审核</button>
      <a href="${bots}">查看 Bot</a><a href="${topology}">拓扑关系</a><a href="${routes.audit}/${escape(nodeId)}">查看审计</a></div>
    <details class="fold"><summary>可选 Tailnet 路径</summary><p>由运维按节点 ID、节点公钥指纹和入口 TLS 指纹配置。已入网的手机可请求候选路径。连接前的网络故障可回退公网一次，信任不符时停止，不重放写入。</p></details>
    ${status === 'revoked' ? '<p>节点已永久吊销，此身份无法恢复。</p>' : `<h3>接入与状态</h3><p>${impact}</p>
      <div class="actions">${approval !== 'approved' ? change('批准接入', 'yes') : ''}
      ${approval !== 'rejected' ? change(approval === 'pending' ? '拒绝接入' : '撤回批准', 'no') : ''}
      ${approval === 'approved' ? status === 'enabled' ? change('暂停节点', 'disabled') : change('重新启用', 'enabled') : ''}</div>
      <details class="danger-fold"><summary>永久吊销节点</summary><p>将解散本节点 ${node.groupCount} 个活跃协作群，节点身份无法恢复。请核对 ${code(nodeId)}。</p>
        ${change('确认永久吊销', 'revoked')}</details>`}
  </details>`;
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
  const nodeById = new Map(botNodes.map(n => [n.nodeId, n]));
  const nodeName = (id: string) => nodeById.get(id)?.displayName ?? id;
  const nodeRef = (id: string) => nodeById.has(id) ? nodeLink(id, nodeName(id)) + identifier(id) : `原节点不可用 ${code(id)}`;
  const totalModels = botNodes.reduce((sum, node) => sum + node.models.length, 0);
  const totalUserBots = botNodes.reduce((sum, node) => sum + node.personalBotCount, 0);
  const pendingNodes = botNodes.filter(node => node.approval === 'pending' && node.status !== 'revoked');
  const reporters = accountSummaries.filter(s => s.view.usageToday).length;
  const totalTokensToday = accountSummaries.reduce((sum, s) => sum + (s.view.usageToday?.tokensUsed ?? 0), 0);
  const totalSearchesToday = accountSummaries.reduce((sum, s) => sum + (s.view.usageToday?.searchCalls ?? 0), 0);
  const dayKey = accountSummaries[0]?.view.dayKey ?? new Date().toISOString().slice(0, 10);

  const bannerHtml = options.errorMessage
    ? `<p role="alert" tabindex="-1" autofocus>${escape(options.errorMessage)}</p>`
    : options.savedNotice === 'saved-first'
      ? notice(`账号 Bot 策略已保存。首次开通请使用 App ${BOT_MIN_APP_VERSION} 或更高版本。请另行核对创建资格、模型分配和节点回执。`)
      : options.savedNotice === 'saved'
        ? notice('平台已保存变更。请在原对象核对修订和节点回执。')
        : '';

  const statsHtml = `<div class="entity-hero-row" aria-label="Bot 运行概况">
    <span>全站　${statusPill(botNodes.some(n => n.contact === 'online') ? 'active' : '', `${botNodes.filter(n => n.contact === 'online').length} / ${botNodes.length} 在线`)}
      ${totalModels} 个上报模型 · ${totalUserBots} 个 Bot 占用名额</span>
    <small>${escape(dayKey)} UTC　${reporters ? `${escape(formatCompact(totalTokensToday))} Token · 搜索 ${totalSearchesToday} 次 · ${reporters} 个账号已上报` : '尚无用量上报'}</small>
    ${pendingNodes.length ? `<a href="${routes.overview}#pending-devices">待审核节点 ${pendingNodes.length} →</a>` : ''}
  </div>`;

  const nodeRecords = botNodes.map(node => {
    const contactTone = node.contact === 'online' ? 'active' : node.contact === 'offline' ? 'off' : '';
    const relHref = `${relationshipsPath}/${encodeURIComponent(actorId)}#${encodeURIComponent(node.nodeId)}`;

    const reviewAction = `<button type="button" hidden aria-haspopup="dialog" aria-controls="bot-review" data-review-node="${escape(node.nodeId)}" data-name="${escape(node.displayName)}">本地审核</button>`;
    const receipt = node.reviewStatus;
    const reviewStatus = receipt ? `<small>审核期望${receipt.enabled ? '开启' : '关闭'} r${receipt.revision} · ${receipt.appliedRevision === null ? '尚无回执' : `已应用 r${receipt.appliedRevision}`}</small>` : '';
    const actions = `<div class="actions">${reviewAction}${nodeManagement(context, node, relHref, listPath(node.nodeId))}</div>${reviewStatus}`;

    return [
      `<strong class="entity">${nodeLink(node.nodeId, node.displayName)}</strong>${identifier(node.nodeId)}`,
      `${nodeAccessPill(node)} ${statusPill(contactTone, contactLabels[node.contact])}<small class="identifier">${time(node.lastContactAt, '尚未联系', true)}</small>`,
      `${escape(node.runtimeVersion)}<small>${nodePolicyStatus(node)}</small>`,
      renderNodeCapabilities(node.capabilities) + renderModelPoolCell(node.models),
      `<a href="${listPath(node.nodeId)}">查看 Bot</a><small>占用 ${node.personalBotCount} 个名额 · ${node.assignedAccountCount} 个已启用策略</small>`,
      actions,
    ];
  });

  const accountRecords = accountSummaries.map(({ account, view }) => {
    const policy = view.policy;
    const usage = view.usageToday;
    const statusHtml = policy
      ? policy.status !== 'enabled' ? statusPill('off', '已停用')
        : account.status !== 'active' ? statusPill('pending', '策略开启 · 账号未启用')
        : statusPill('active', policy.canCreate ? '启用 · 允许新建' : '启用 · 禁止新建')
      : '<span class="muted">未配置</span>';
    const grants = policyPermissions(policy, account.role === 'admin');
    const permHtml = policy
      ? (grants.length ? checklist('权限', grants) : policy.status === 'enabled' ? '仅对话' : '已停用')
      : '';

    const modelsHtml = policy
      ? (policy.allowedModels.length
          ? `<details><summary>${policy.allowedModels.length} 个模型</summary>${policy.allowedModels.map(m => code(m)).join('<br>')}</details>`
          : '<span class="pill pending">未分配模型</span>')
      : '<span class="muted">—</span>';

    const usageHtml = policy && usage
      ? `${usage.tokensUsed.toLocaleString('en-US')} / ${policy.quotas.maxDailyTokens.toLocaleString('en-US')}${usageBar('今日 Token', usage.tokensUsed, policy.quotas.maxDailyTokens)}
         <details><summary>搜索 ${usage.searchCalls}/${policy.quotas.maxDailySearches}</summary>回合 ${usage.turnsCount}/${policy.quotas.maxDailyTurns} · 活跃定时 ${usage.activeSchedules}/${policy.quotas.maxActiveSchedules}<small>${time(usage.updatedAt ?? null, '尚无上报时间', true)}</small></details>`
      : policy ? `— / ${policy.quotas.maxDailyTokens.toLocaleString('en-US')}<small>尚未上报</small>` : '—';

    const quotaHtml = policy ? `<a href="${listPath(account.accountId)}">${view.used} / ${policy.limit}${view.used >= policy.limit ? ' · 已满' : ''}</a>${usageBar('Bot 数量', view.used, policy.limit)}` : '—';
    return [
      `<a class="entity" href="${userPath(account.accountId)}#tab-bots">${escape(account.displayName)}</a><small class="identifier">@${escape(account.username)}</small>${identifier(account.accountId)}`,
      policy ? nodeRef(policy.nodeId) : '未分配',
      statusHtml + (policy ? `<div class="entity-meta">${permHtml}${modelsHtml}</div>` : ''),
      usageHtml,
      quotaHtml,
      `<div class="actions"><a href="${userPath(account.accountId)}#tab-bots">配置权限</a><a href="${listPath(account.accountId)}">查看 Bot</a></div>`,
    ];
  });

  const userBotRecords = listing.items.map(bot => {
    const owner = accountById.get(bot.ownerAccountId);
    const ownerHtml = owner
      ? `<a class="entity" href="${userPath(owner.accountId)}#tab-bots">${escape(owner.displayName)}</a><small class="identifier">@${escape(owner.username)}</small>`
      : code(bot.ownerAccountId);
    const receipt = personalBotReceipt(bot);
    const detail = `<details data-drawer="${escape(bot.displayName)}"><summary>详情</summary>${rows([
      ['Bot ID', code(bot.botId)], ['账号', code(bot.ownerAccountId)], ['节点', code(bot.nodeId)],
      ['创建时间', time(bot.createdAt, '—', true)], ['Bot 修订', `r${bot.revision}`],
      ['最近操作', bot.operationId ? code(bot.operationId) : '尚无记录'],
      ['操作回执', receipt],
    ])}</details>`;
    const tone = bot.state === 'ready' ? 'active' : bot.state === 'disabled' || bot.state === 'failed' ? 'off' : 'pending';
    return [
      `<strong class="entity">${escape(bot.displayName)}</strong>${identifier(bot.botId)}`,
      ownerHtml,
      nodeRef(bot.nodeId),
      statusPill(tone, botStateLabels[bot.state]) + (!bot.applied && bot.operationStatus ? `<small>${receipt}</small>` : ''),
      `<div class="actions">${detail}${personalBotAction(csrf, bot, policies.get(bot.ownerAccountId) ?? null, owner, nodeById.get(bot.nodeId), returnTo)}</div>`,
    ];
  });

  const sharedGroupRecords = (options.sharedGroups ?? []).map(group => {
    const name = nodeName(group.nodeId);
    return [code(group.groupId) + `<small>r${group.revision}</small>`, nodeRef(group.nodeId), `${group.memberCount} 人`, `${group.botCount} 个`,
      form(consoleBotGroupDissolvePath, csrf, hidden('groupId', group.groupId) + hidden('expectedRevision', group.revision),
        '解散群聊', { buttonClass: 'button-danger', confirm: `确认解散群聊 ${group.groupId} · r${group.revision}？\n${name} · ${group.nodeId}\n`
          + `${group.memberCount} 位成员和 ${group.botCount} 个 Bot 将被移除，未使用的邀请与相关推送失效。此操作无法撤销。` }),
    ];
  });

  const { scope, total, pages, page: index } = listing;
  const owner = scope && accountById.get(scope);
  const title = owner ? `${owner.displayName} @${owner.username} 的 Bot` : scope ? `${nodeName(scope)} 的 Bot` : '全部用户 Bot';
  const scopeOption = (id: string, label: string) => `<option value="${listPath(id)}"${scope === id ? ' selected' : ''}>${escape(label)}</option>`;
  const navigation = `<div class="entity-hero-row">
    <div class="actions" hidden><label for="bot-scope">查看范围</label><select id="bot-scope" data-bot-scope>${scopeOption('all', '全部 Bot')}
      ${scope && !owner && !nodeById.has(scope) ? scopeOption(scope, `原对象不可用 · ${scope}`) : ''}
      ${botNodes.map(n => scopeOption(n.nodeId, `节点 · ${n.displayName} · ${n.nodeId}`)).join('')}
      ${accountSummaries.map(({ account: a }) => scopeOption(a.accountId, `账号 · ${a.displayName} @${a.username}`)).join('')}
    </select></div>
    <div>共 ${total} 条 · 第 ${index} / ${pages} 页<br><small>每页 25 条，关键词只匹配本页。含创建失败，不含已删除。</small></div>
    <div class="actions">${scope ? `${code(scope)}<a href="${listPath()}">查看全站 Bot</a>` : ''}
    ${index > 1 ? `<a class="button" href="${listPath(scope, index - 1)}">上一页</a>` : '<button disabled>上一页</button>'}
    ${index < pages ? `<a class="button" href="${listPath(scope, index + 1)}">下一页</a>` : '<button disabled>下一页</button>'}</div></div>`;
  const tabs = [
    ['nodes', '节点与模型', nodeRecords.length], ['accounts', '账号与配额', accountRecords.length],
    ['bots', '用户 Bot', scope ? '已筛选' : total], ['groups', '跨账号群聊', sharedGroupRecords.length],
  ] as const;
  const body = `${bannerHtml}${statsHtml}
  <div data-tab-group class="bot-catalog">
    <div class="tabs" role="tablist" aria-label="Bot 管理">${tabs.map(([key, label, count]) =>
      `<button type="button" role="tab" aria-selected="${key === 'nodes'}" data-tab-target="${key}">${label} <span class="tab-count">${count}</span></button>`).join('')}</div>
    <div class="tab-panels">
      <div data-tab-panel="nodes" data-filter-key="bots-nodes">${consoleTable('节点运行情况', ['节点', '访问与联系', '版本与策略', '能力 / 模型池', '托管规模', '操作'], nodeRecords, '暂无节点，注册后将在这里显示。', '查找节点')}</div>
      <div data-tab-panel="accounts" data-page-size="25" data-filter-key="bots-accounts">${consoleTable(`账号 Bot 策略与今日用量 · ${dayKey} UTC`, ['账号', '节点', '已配置策略', 'Token · 今日 UTC', 'Bot 名额', '操作'], accountRecords, '暂无账号记录。', '搜索账号、节点或权限')}</div>
      <div data-tab-panel="bots" data-filter-key="bots-list-${escape(scope ?? 'all')}-${index}" data-filter-empty="本页无匹配${pages > 1 ? '，请换页查找' : '，请调整筛选'}。">${navigation}${consoleTable(title, ['Bot', '所属账号', '所属节点', '状态', '操作'], userBotRecords, '此范围内暂无 Bot。', '查找本页 Bot')}</div>
      <div data-tab-panel="groups" id="shared-groups" data-filter-key="bots-groups">${consoleTable('跨账号 Bot 群聊', ['群聊 ID', '托管节点', '成员数', 'Bot 数', '操作'], sharedGroupRecords, '暂无跨账号 Bot 群聊。', '查找群聊')}</div>
    </div>
  </div>${botNodes.length ? botReviewDrawer(csrf) : ''}`;

  return page(
    'Bot 与节点',
    body,
    context,
    routes.bots,
    `<script>${BOT_REVIEW_SCRIPT}</script>`,
    `<a class="button button-quiet" href="${relationshipsPath}">拓扑视图</a>`,
  );
}
