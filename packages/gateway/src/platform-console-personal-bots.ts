import {
  BOT_MAX_BOTS_PER_NODE,
  BOT_MIN_APP_VERSION,
  BOT_PERSONAL_MAX_PER_ACCOUNT,
  BOT_QUOTA_BOUNDS,
  DEFAULT_BOT_ACCOUNT_PERMISSIONS,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  type BotModelMetadata,
  type BotNodeCapabilitiesReport,
  type BotPersonalState,
} from '@dsh-mobile/protocol';
import { platformId } from './platform-common.ts';
import type { PlatformAccount } from './platform-auth.ts';
import type { AccountBotItemView, AccountBotManagementView, ConsoleBotNodeView } from './platform-bots.ts';
import type { PlatformBotDsh } from './platform-bot-dsh.ts';
import { accountLabel, code, consoleTable, CONSOLE_ROUTES as routes, escape, form, hidden, rows, time, type ConsoleContext } from './platform-console.ts';
import { BOT_POLICY_SCRIPT } from './platform-console-policy-script.ts';

export function personalBotAdminPath(accountId: string): string {
  return `/admin/users/${encodeURIComponent(accountId)}/personal-bots`;
}

const stateLabels: Record<BotPersonalState, string> = {
  preparing: '正在准备',
  ready: '可使用',
  failed: '创建失败',
  disabled: '已停用',
  deleting: '正在删除',
  deleted: '已删除',
};

function formatNumber(value: number): string {
  return value.toLocaleString('en-US');
}

export function policyPermissions(policy: AccountBotManagementView['policy'], isAdmin: boolean): string[] {
  if (!policy) return [];
  const p = policy.permissions;
  return [p.search && '搜索与网页读取', p.browser && '只读浏览器', p.schedules && '定时任务', p.connectors && '连接器',
    p.enterpriseConnectors && '企业连接器', p.intranetConnectors && '内网连接器', p.dshDispatch && 'DSH 工作台调度',
    p.multiUserGroups && '跨账号群聊', isAdmin && p.computer && '电脑控制'].filter((name): name is string => !!name);
}

export function nodePolicyStatus(node: ConsoleBotNodeView): string {
  const revisions = node.appliedRevision === node.desiredRevision ? `r${node.appliedRevision}` : `r${node.appliedRevision} → r${node.desiredRevision}`;
  const state = node.policy === 'expired' ? '策略过期' : node.appliedRevision !== node.desiredRevision ? '待同步'
    : node.policy === 'current' ? '已同步' : '尚无确认';
  return `${state} · ${revisions}`;
}

export function personalBotReceipt(bot: AccountBotItemView): string {
  if (bot.operationStatus === 'failed') return '最近操作失败';
  if (bot.operationStatus === 'queued') return '已排队，等待节点确认';
  if (bot.operationStatus === 'awaiting_policy') return '等待节点应用策略';
  return bot.applied ? '操作已应用' : '尚无操作回执';
}

export function personalBotAction(csrf: string, bot: AccountBotItemView, policy: AccountBotManagementView['policy'],
  owner?: PlatformAccount, node?: ConsoleBotNodeView, returnTo?: string): string {
  const disable = bot.state === 'ready' || bot.state === 'preparing';
  if (!disable && bot.state !== 'disabled') return '';
  if (!disable) {
    if (bot.registered === false) return '<small>缺少 Bot 登记，请核对原节点和最近操作。</small>';
    if (policy?.status !== 'enabled' || policy.nodeId !== bot.nodeId || owner?.status !== 'active'
      || node?.status !== 'enabled' || node.approval !== 'approved') return '<small>请核对账号、原节点及策略是否启用。</small>';
  }
  const title = disable ? '停用此 Bot' : '重新启用';
  const impact = disable ? '收回这只 Bot 的访问权并挂起在途任务，从协作群中移除，仍占用名额。'
    : '原账号、节点与登记须有效。恢复后先进入准备中，等待节点确认。';
  const target = `${owner ? accountLabel(owner) : bot.ownerAccountId}\n${bot.displayName} · ${bot.botId}\n${bot.nodeName} · ${bot.nodeId} · r${bot.revision}`;
  return form(personalBotAdminPath(bot.ownerAccountId), csrf,
    hidden('type', disable ? 'disable' : 'enable') + (returnTo ? hidden('returnTo', returnTo) : '')
    + hidden('nodeId', bot.nodeId) + hidden('botId', bot.botId) + hidden('expectedRevision', bot.revision) + hidden('operationId', platformId('op_')),
    title, { buttonClass: disable ? 'button-danger' : 'button-quiet', confirm: `${title}？\n${target}\n${impact}` });
}

function usageCard(label: string, used: number | undefined, max: number, unit = ''): string {
  if (used === undefined) return `<div class="usage-card"><span>${escape(label)}</span><strong>— / ${formatNumber(max)} ${escape(unit)}</strong></div>`;
  const ratio = max > 0 ? used / max : 0;
  const tone = ratio >= 1 ? ' is-full' : ratio >= 0.8 ? ' is-warn' : '';
  const suffix = unit ? ` ${unit}` : '';
  return `<div class="usage-card">
    <span>${escape(label)}</span>
    <strong>${escape(formatNumber(used))} / ${escape(formatNumber(max))}${escape(suffix)}</strong>
    <progress aria-label="${escape(label)}" class="quota-progress${tone}" value="${Math.min(used, Math.max(max, 1))}" max="${Math.max(max, 1)}"></progress>
  </div>`;
}

function renderCapabilityHint(nodeId: string, capabilities: BotNodeCapabilitiesReport | null, active: boolean, showComputer = false): string {
  const hiddenAttr = active ? '' : ' hidden';
  if (!capabilities) {
    return `<p class="muted" data-node-cap-hint="${escape(nodeId)}"${hiddenAttr}>${code(nodeId)} 尚未上报能力。连接后按节点能力和账号许可的交集生效。</p>`;
  }
  const items: Array<[string, boolean]> = [
    ['联网搜索', capabilities.webSearch],
    ['网页读取', capabilities.webRead],
    ['受控浏览器', capabilities.browser],
    ['定时任务', capabilities.schedules],
    ['Google 连接器', capabilities.googleConnector],
    ...(showComputer && capabilities.computer ? [['电脑控制（仅 Admin）', true] as [string, boolean]] : []),
  ];
  if (capabilities.gitlabConnector !== undefined) items.push(['GitLab 连接器', capabilities.gitlabConnector]);
  if (capabilities.cteamConnector !== undefined) items.push(['CTeam 连接器', capabilities.cteamConnector]);
  if (capabilities.obsidianConnector !== undefined) items.push(['Obsidian 连接器', capabilities.obsidianConnector]);
  if (capabilities.dshDispatch !== undefined) items.push(['DSH 工作台调度', capabilities.dshDispatch]);
  if (capabilities.multiUserGroups !== undefined) items.push(['跨账号 Bot 群聊', capabilities.multiUserGroups]);
  if (capabilities.localReview !== undefined) items.push(['独立本地审核', capabilities.localReview]);
  if (capabilities.spaces !== undefined) items.push(['空间', capabilities.spaces]);
  const pills = items.map(([label, ready]) =>
    `<span class="pill ${ready ? 'active' : ''}">${escape(label)}：${ready ? '就绪' : '未启用'}</span>`,
  ).join(' ');
  return `<div data-node-cap-hint="${escape(nodeId)}"${hiddenAttr}>${code(nodeId)}<div class="status-group">${pills}</div><small>仅列节点已上报的能力。授权后仍需节点可用。</small></div>`;
}

function renderModelCheckboxes(
  nodeId: string,
  nodeIndex: number,
  models: readonly BotModelMetadata[],
  selectedSet: ReadonlySet<string>,
  active: boolean,
): string {
  const hiddenAttr = active ? '' : ' hidden';
  if (!models.length) {
    return `<div data-node-models="${escape(nodeId)}"${hiddenAttr}>
      <p class="muted">该节点尚未上报可用模型。请检查节点的 Magpie 自动发现或静态模型配置。</p>
    </div>`;
  }
  const cards = models.map((model, modelIdx) => {
    const fieldName = `model${nodeIndex}x${modelIdx}`;
    const checked = active && selectedSet.has(model.id) ? ' checked' : '';
    const disabled = active ? '' : ' disabled';
    const tags: string[] = [model.source === 'discovered' ? '自动发现' : '节点配置'];
    if (model.inputModalities.includes('image')) tags.push('视觉');
    if ((model.reasoningEfforts?.length ?? 0) > 0) tags.push('推理');
    const title = model.displayName && model.displayName !== model.id ? model.displayName : model.id;
    const labelText = model.displayName && model.displayName !== model.id ? `${model.displayName} (${model.id})` : model.id;
    return `<label class="check-card">
      <input type="checkbox" name="${fieldName}" value="${escape(model.id)}" data-model-label="${escape(labelText)}"${checked}${disabled}>
      <span class="check-card-body">
        <strong>${escape(title)}</strong>
        <small>${code(model.id)} · ${escape(tags.join(' · '))}</small>
      </span>
    </label>`;
  }).join('');
  return `<div data-node-models="${escape(nodeId)}"${hiddenAttr}>
    <div class="bot-model-toolbar">
      <small class="muted">从节点已上报的 ${models.length} 个模型中勾选分配给该账号：</small>
      <div class="actions">
        <button type="button" class="button-quiet" data-select-all-models hidden>全选</button>
        <button type="button" class="button-quiet" data-clear-all-models hidden>清空</button>
      </div>
    </div>
    <div class="check-grid">${cards}</div>
  </div>`;
}

export function consoleAccountBots(
  context: ConsoleContext,
  accountId: string,
  view: AccountBotManagementView,
  options: { saved?: boolean; isAdmin?: boolean; account?: PlatformAccount; botNodes?: readonly ConsoleBotNodeView[];
    dshGrants?: ReturnType<PlatformBotDsh['activeForConsole']> } = {},
): string {
  const action = personalBotAdminPath(accountId);
  const isAdmin = options.isAdmin === true;
  const policy = view.policy;
  const perms = policy?.permissions ?? DEFAULT_BOT_ACCOUNT_PERMISSIONS;
  const quotas = policy?.quotas ?? DEFAULT_BOT_ACCOUNT_QUOTAS;
  const allowedModels = policy?.allowedModels ?? [];
  const allowedSet = new Set(allowedModels);
  const historyCount = view.historyCount ?? view.bots.length;
  const hasExistingBots = historyCount > 0;
  const identity = options.account ? accountLabel(options.account) : accountId;
  const { owned, joined } = view.groupImpact ?? { owned: 0, joined: 0 };
  const groupImpact = `创建 ${owned} 个群，加入 ${joined} 个群。失去群聊资格会解散所建群并退出其他群，重新授权不会恢复。`;
  const dispatchImpact = `逐机授权 ${options.dshGrants?.length ?? 0} 台。撤销调度资格后需固定所有者在 App 重新授权。`;

  // Build selectable node list. Once an account owns Bots, keep node locked to preserve ledger consistency.
  const selectableNodes: Array<{
    nodeId: string;
    nodeName: string;
    online: boolean;
    available: boolean;
    capabilities: BotNodeCapabilitiesReport | null;
    models: readonly BotModelMetadata[];
  }> = [];

  for (const node of view.nodes) {
    if (hasExistingBots && policy && node.nodeId !== policy.nodeId) continue;
    selectableNodes.push({ ...node, available: true });
  }
  if (policy && !selectableNodes.some(n => n.nodeId === policy.nodeId)) {
    const fallbackModels: BotModelMetadata[] = policy.allowedModels.map(id => ({
      id,
      displayName: id,
      providerId: id.split('/')[0] || 'magpie',
      inputModalities: ['text'],
      source: 'config',
    }));
    selectableNodes.unshift({
      nodeId: policy.nodeId,
      nodeName: `${policy.nodeId}（暂不可用）`,
      online: false,
      available: false,
      capabilities: null,
      models: fallbackModels,
    });
  }

  const selectedNodeId = policy?.nodeId ?? selectableNodes[0]?.nodeId ?? '';
  const selectedNode = selectableNodes.find(n => n.nodeId === selectedNodeId) ?? null;
  const assignedNode = options.botNodes?.find(n => n.nodeId === policy?.nodeId);
  const missingModels = allowedModels.filter(id => !selectedNode?.models.some(m => m.id === id));
  const computerCapableNodeIds = isAdmin
    ? selectableNodes.filter(n => n.capabilities?.computer === true).map(n => n.nodeId)
    : [];
  const showComputerForSelected = isAdmin && selectedNode?.capabilities?.computer === true;
  const computerPermHtml = isAdmin && computerCapableNodeIds.length > 0
    ? `<label class="check-card" data-computer-perm-card data-computer-nodes="${escape(computerCapableNodeIds.join(','))}"${showComputerForSelected ? '' : ' hidden'}>
        <input type="checkbox" name="permComputer" value="yes"${showComputerForSelected && perms.computer === true ? ' checked' : ''}${showComputerForSelected ? '' : ' disabled'}>
        <span class="check-card-body"><strong>电脑控制（仅 Admin）</strong><small>允许该管理员账号操控宿主 Mac mini 虚拟副屏、审批执行本机命令与 Tailnet 远程接管</small></span>
      </label>`
    : '';

  const summary = policy
    ? `${policy.status === 'enabled' ? '已启用' : '已停用'} · Bot ${view.used} / ${policy.limit} · 模型 ${policy.allowedModels.length} 个`
    : '尚未配置 Bot 策略';
  const summaryTone = policy?.status === 'enabled' ? 'active' : policy ? 'off' : '';

  const usage = view.usageToday;
  const usageSection = `<div class="usage-grid" aria-label="今日 UTC 用量">
    ${usageCard('今日 Token', usage?.tokensUsed, quotas.maxDailyTokens)}
    ${usageCard('今日回合数', usage?.turnsCount, quotas.maxDailyTurns, '次')}
    ${usageCard('今日搜索量', usage?.searchCalls, quotas.maxDailySearches, '次')}
    ${usageCard('今日浏览器页数', usage?.browserPages, quotas.maxDailyBrowserPages, '页')}
    ${usageCard('活跃定时任务', usage?.activeSchedules, quotas.maxActiveSchedules, '个')}
  </div>
  <p class="muted">${code(view.dayKey)} UTC · 账号下所有 Bot 共享每日额度，活跃任务按存量计。${time(usage?.updatedAt ?? null, '今日尚无用量上报', true)}</p>`;

  const nodeOptions = selectableNodes.map(node => {
    const suffix = !node.available ? '' : ` · ${node.online ? '在线' : '离线'} · ${node.models.length} 个模型 · ${node.nodeId}`;
    return `<option value="${escape(node.nodeId)}"${node.nodeId === selectedNodeId ? ' selected' : ''}>${escape(node.nodeName + suffix)}</option>`;
  }).join('');

  const defaultModelOptions = [
    `<option value=""${!policy?.defaultModel ? ' selected' : ''}>自动（使用第一个已分配模型）</option>`,
    ...(selectedNode?.models ?? [])
      .filter(m => allowedSet.has(m.id))
      .map(m => {
        const label = m.displayName && m.displayName !== m.id ? `${m.displayName} (${m.id})` : m.id;
        return `<option value="${escape(m.id)}"${policy?.defaultModel === m.id ? ' selected' : ''}>${escape(label)}</option>`;
      }),
  ].join('');

  const permCheck = (name: string, title: string, desc: string, checked: boolean) => `<label class="check-card">
    <input type="checkbox" name="${name}" value="yes"${checked ? ' checked' : ''}>
    <span class="check-card-body"><strong>${escape(title)}</strong><small>${escape(desc)}</small></span>
  </label>`;

  const quotaInput = (
    name: keyof typeof BOT_QUOTA_BOUNDS,
    label: string,
    value: number,
    unit: string,
  ) => {
    const { min, max } = BOT_QUOTA_BOUNDS[name];
    return `<p><label for="bot-quota-${name}">${escape(label)}（${escape(unit)}）</label>
      <input id="bot-quota-${name}" name="${name}" type="number" min="${min}" max="${max}" value="${value}" required>
      <small>范围 ${formatNumber(min)} – ${formatNumber(max)}</small></p>`;
  };

  const policyForm = selectableNodes.length
    ? `<details id="bot-policy" data-drawer="配置 Bot · ${escape(options.account?.displayName ?? accountId)}"><summary>配置 Bot</summary>
      <p>${escape(identity)} · 策略 r${policy?.revision ?? 0}</p>
      <div data-bot-policy-form data-account="${escape(identity)}" data-used="${view.used}" data-groups="${escape(groupImpact)}" data-dispatch="${escape(dispatchImpact)}"
        ${missingModels.length ? 'data-missing-models="yes"' : ''} ${perms.computer && !showComputerForSelected ? 'data-computer-lost="yes"' : ''}>${form(
        action,
        context.csrf,
        hidden('type', 'policy')
        + hidden('expectedRevision', String(policy?.revision ?? 0))
        + `<fieldset class="bot-fieldset"><legend>1. 基础归属与自建名额</legend>
            <div class="edit-grid">
              <p><label for="bot-policy-node">托管 Bot 节点</label>
                <select id="bot-policy-node" name="nodeId" required>${nodeOptions}</select>
                ${hasExistingBots ? `<small>有 ${historyCount} 条历史记录，不能直接更换节点。已删除和创建失败的记录仍保留原节点绑定。迁移请联系运维核查账本。</small>` : ''}</p>
              <p><label for="bot-policy-status">账号 Bot 总开关</label>
                <select id="bot-policy-status" name="status">
                  <option value="enabled"${!policy || policy.status === 'enabled' ? ' selected' : ''}>启用</option>
                  <option value="disabled"${policy?.status === 'disabled' ? ' selected' : ''}>停用（吊销全部 Bot 访问）</option>
                </select></p>
              <p><label for="bot-policy-can-create">允许自行创建 Bot</label>
                <select id="bot-policy-can-create" name="canCreate">
                  <option value="yes"${!policy || policy.canCreate ? ' selected' : ''}>允许创建</option>
                  <option value="no"${policy && !policy.canCreate ? ' selected' : ''}>禁止新建（现有 Bot 仍可用）</option>
                </select></p>
              <p><label for="bot-policy-limit">Bot 数量上限</label>
                <input id="bot-policy-limit" name="limit" type="number" min="1" max="${BOT_PERSONAL_MAX_PER_ACCOUNT}" value="${policy?.limit ?? 5}" required></p>
            </div><small>已占 ${view.used} 个名额，停用和删除中仍占用，创建失败和已删除不占用。新建还需节点在线且有容量。</small>
          </fieldset>
          <fieldset class="bot-fieldset"><legend>2. 功能权限（账号级）</legend>
            <p class="muted">基础对话与附件随账号启用。宿主 Shell 与脚本执行永久禁止。可用权限取账号许可和节点能力的交集。</p>
            ${selectableNodes.map(node => renderCapabilityHint(node.nodeId, node.capabilities, node.nodeId === selectedNodeId, isAdmin)).join('')}
            <div class="check-grid">
              ${permCheck('permSearch', '联网搜索与网页读取 (search)', 'DeepSeek 联网搜索与公开网页读取', perms.search)}
              ${permCheck('permBrowser', '受控只读浏览器 (browser)', '隔离 Chromium、截图与受控下载', perms.browser)}
              ${permCheck('permSchedules', '定时任务与审批 (schedules)', '创建/管理定时对话与后台唤醒', perms.schedules)}
              ${permCheck('permConnectors', '连接器总开关 (connectors)', '控制应用连接器和远程 MCP。关闭后保留企业与内网勾选，但子项不生效。', perms.connectors)}
              ${permCheck('permEnterpriseConnectors', '企业连接器 (enterpriseConnectors)', '允许使用 CTeam，需同时开启连接器总开关', perms.enterpriseConnectors === true)}
              ${permCheck('permIntranetConnectors', '内网连接器 (intranetConnectors)', '允许连接器访问节点明确放行的内网主机，需同时开启连接器总开关', perms.intranetConnectors === true)}
              ${computerPermHtml}
              ${permCheck('permDshDispatch', 'DSH 工作台调度', dispatchImpact, perms.dshDispatch === true)}
              ${permCheck('permMultiUserGroups', '跨账号 Bot 群聊', groupImpact, perms.multiUserGroups === true)}
            </div>
          </fieldset>
          <fieldset class="bot-fieldset"><legend>3. 可用模型分配</legend>
            ${missingModels.length ? `<p role="alert">以下模型已从目录移除，保存将取消分配。${missingModels.map(code).join('、')}</p>` : ''}
            ${selectableNodes.map((node, idx) => renderModelCheckboxes(node.nodeId, idx, node.models, allowedSet, node.nodeId === selectedNodeId)).join('')}
            <p><label for="bot-policy-default-model">默认模型</label>
              <select id="bot-policy-default-model" name="defaultModel">${defaultModelOptions}</select>
              <small data-model-summary role="status">仅限已分配的聊天模型，独立审核模型另行配置。</small></p>
          </fieldset>
          <fieldset class="bot-fieldset"><legend>4. 每日配额与限额（UTC 00:00 重置）</legend>
            <div class="edit-grid">
              ${quotaInput('maxDailyTokens', '每日最大 Token 量', quotas.maxDailyTokens, 'Tokens')}
              ${quotaInput('maxDailyTurns', '每日最大对话回合', quotas.maxDailyTurns, '回合')}
              ${quotaInput('maxDailySearches', '每日最大搜索次数', quotas.maxDailySearches, '次')}
              ${quotaInput('maxDailyBrowserPages', '每日最大浏览器页数', quotas.maxDailyBrowserPages, '页')}
            </div>
          </fieldset>
          <fieldset class="bot-fieldset"><legend>5. 单次与定时任务限制</legend>
            <div class="edit-grid">
              ${quotaInput('maxBrowserMinutesPerTurn', '单回合浏览器时长上限', quotas.maxBrowserMinutesPerTurn, '分钟')}
              ${quotaInput('maxActiveSchedules', '活跃定时任务上限', quotas.maxActiveSchedules, '个')}
              ${quotaInput('minScheduleIntervalSec', '定时任务最小间隔', quotas.minScheduleIntervalSec, '秒')}
            </div>
          </fieldset>`,
        '保存账号 Bot 策略',
        { buttonClass: 'button-primary' },
      )}</div></details>`
    : `<p class="muted">暂无已批准并启用的 Bot 节点。请先<a href="${routes.bots}#tab-nodes">核对节点接入</a>。</p>`;

  const botRecords = view.bots.map(bot => {
    return [
      `<strong class="entity">${escape(bot.displayName)}</strong><small class="identifier">${code(bot.botId)}</small>`,
      `<a href="${routes.bots}#node-${escape(bot.nodeId)}">${escape(bot.nodeName)}</a><small class="identifier">${code(bot.nodeId)}</small>`,
      time(bot.createdAt, '—', true),
      `${escape(stateLabels[bot.state])}<small>r${bot.revision} · ${personalBotReceipt(bot)}</small>`,
      code(bot.operationId),
      personalBotAction(context.csrf, bot, policy, options.account, assignedNode),
    ];
  });

  const dshRows = (options.dshGrants ?? []).map(grant => {
    const { hostId, nodeId, configPolicy: config, revision } = grant;
    const target = `${identity}\n${grant.name} · ${hostId}\n节点 ${nodeId} · 授权 r${revision}`;
    const fields = hidden('nodeId', nodeId) + hidden('hostId', hostId);
    const change = config?.mandatory ? '恢复兼容旧派发' : '强制派发前配置';
    const adjust = config ? form(action, context.csrf, hidden('type', 'dsh-config') + fields + hidden('expectedGrantRevision', revision)
      + hidden('expectedRevision', config.revision) + hidden('mandatory', config.mandatory ? 'no' : 'yes'), change,
      { confirm: `${change}？\n${target} · 策略 r${config.revision}\n${config.mandatory
        ? '须等主机确认回退，Bridge 本地限制仍可能阻止旧派发。'
        : '立即停止签发旧租约。请确认节点和电脑 Bridge 支持配对租约，新版派发须等主机确认。'}` }) : '';
    const revoke = form(action, context.csrf, hidden('type', 'dsh-revoke') + fields + hidden('expectedRevision', revision), '撤销授权', {
      buttonClass: 'button-danger', confirm: `仅撤销此电脑的调度授权？\n${target}\n立即阻止新租约，手机授权不变。恢复须由固定所有者在 App 重新授权。`,
    });
    return [
      `<strong class="entity">${escape(grant.name)}</strong><small>${code(hostId)}</small>`,
      `<a href="${routes.bots}#node-${escape(nodeId)}">${code(nodeId)}</a><small>授权 r${revision}</small>`,
      config ? (config.mandatory ? '强制派发前配置' : '兼容旧派发') : '当前授权不适用',
      config ? `<span class="pill ${config.acknowledged ? 'active' : 'pending'}">策略版本 ${config.revision} · ${config.acknowledged ? '主机已确认生效' : '已提交，待主机确认'}</span>` : '—',
      `<div class="actions">${adjust}${revoke}</div>`,
    ];
  });
  const notices = [
    ['bot-saved-first', `账号 Bot 策略已保存。首次开通请使用 App ${BOT_MIN_APP_VERSION} 或更高版本。请另行核对创建资格、模型分配和节点回执。`],
    ['bot-saved', '账号 Bot 策略已保存，请核对节点策略修订和最近联系。'],
    ['bot-disabled', '停用已记录，仍占用名额。请核对原 Bot 的状态与操作号。'],
    ['bot-enabled', '启用请求已记录。请等待原 Bot 的节点确认。'],
    ['dsh-revoked', '指定电脑的调度授权已撤销。请核对主机和节点同步，恢复须在 App 重新授权。'],
    ['dsh-saved', '逐机派发策略已保存。请核对主机确认的策略版本。'],
  ].map(([id, text]) => `<p id="${id}" class="notice fragment-notice" role="status">${text}</p>`).join('');
  const creation = !policy || policy.status !== 'enabled' ? 'Bot 策略未启用'
    : options.account && options.account.status !== 'active' ? '账号未启用，实际策略停用' : !policy.canCreate ? '禁止新建'
    : view.used >= policy.limit ? '已用完名额' : !selectedNode?.available ? '原节点不可用' : !selectedNode.online ? '节点离线'
    : assignedNode && assignedNode.personalBotCount >= BOT_MAX_BOTS_PER_NODE ? '节点容量已满' : '允许新建';
  const shortPolicy = policy ? rows([
    ['托管节点', `<a href="${routes.bots}#node-${escape(policy.nodeId)}">${escape(assignedNode?.displayName ?? selectedNode?.nodeName ?? policy.nodeId)}</a> ${code(policy.nodeId)}`],
    ['账号策略', `r${policy.revision} · ${creation}`],
    ['节点策略', assignedNode ? `${nodePolicyStatus(assignedNode)} · 最近联系 ${time(assignedNode.lastContactAt, '尚无联系', true)}` : '请核对原节点状态'],
    ['聊天模型', allowedModels.length ? `${allowedModels.map(code).join('、')} · 默认 ${policy.defaultModel ? code(policy.defaultModel) : '自动'}` : '未分配聊天模型'],
    ['已配置权限', escape(policyPermissions(policy, isAdmin).join('、') || '基础对话') + (!perms.connectors && (perms.intranetConnectors || perms.enterpriseConnectors) ? '<small> · 连接器总开关已关闭，子项不生效</small>' : '')],
    ['名额与历史', `已占 ${view.used} / ${policy.limit}${view.used >= policy.limit ? ' · 已满' : ''} · 历史记录 ${historyCount} 条${hasExistingBots ? ' · 绑定原节点' : ''}`],
  ]) : '';

  return `<section id="personal-bots">
    <div class="entity-hero-row">
      <h2>账号 Bot 权限、模型与配额</h2>
      <span class="pill ${summaryTone}">${escape(summary)}</span>
    </div>
    ${notices}
    ${options.saved ? '<p class="notice" role="status">账号策略已保存，请核对节点回执。</p>' : ''}
    <div class="actions">${policyForm}<a href="${routes.bots}#tab-accounts">返回账号与配额</a><a href="${routes.bots}/list/${escape(accountId)}/1#tab-bots">查看所属 Bot</a></div>
    ${policy || usage ? `<h3>托管与用量</h3>${shortPolicy}${usageSection}` : ''}
    <p class="muted">固定所有者须在 App 逐台授权并开启单只 Bot 派发。管理员可调整或撤销已有授权。受管任务主机不适用逐机派发策略。</p>
    <div class="actions"><a class="button" data-refresh-bots href="${routes.users}/${escape(accountId)}#tab-bots">刷新策略与主机回执</a></div>
    <script>${BOT_POLICY_SCRIPT}</script>
    ${consoleTable('DSH 工作台授权', ['电脑', '所属节点', '派发策略', '主机回执', '授权操作'], dshRows, '没有已开启的逐机授权。')}
    <details class="fold"><summary>派发条件与空间资源</summary><p>请确认节点和电脑 Bridge 支持配对租约且已启用派发配置。强制后立即停止签发旧租约，恢复兼容需等待主机确认。确认仅对应本机的授权和策略版本。</p>
      <p>本人在 App 配置 Bot 空间和外发范围，需节点支持并复核资源权限。管理他人空间时，策略接口只允许停用和收窄权限。</p></details>
    <p class="muted">本人在 App 创建、改名、编辑提示词和删除 Bot。以下显示 ${view.bots.length} / ${historyCount} 条历史记录，最多 128 条。已删除和创建失败不占名额，仍保留原节点绑定。</p>
    ${consoleTable('该账号已创建的 Bot', ['Bot', '所属节点', '创建时间', '状态', '最近操作 ID', '操作'], botRecords, '该账号尚未创建任何 Bot。')}
  </section>`;
}
