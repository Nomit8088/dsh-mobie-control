import {
  BOT_PERSONAL_MAX_PER_ACCOUNT,
  BOT_QUOTA_BOUNDS,
  DEFAULT_BOT_ACCOUNT_PERMISSIONS,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  type BotModelMetadata,
  type BotNodeCapabilitiesReport,
  type BotPersonalState,
} from '@dsh-mobile/protocol';
import { platformId } from './platform-common.ts';
import type { AccountBotManagementView } from './platform-bots.ts';
import type { PlatformBotDsh } from './platform-bot-dsh.ts';
import { code, consoleTable, escape, form, hidden, time, type ConsoleContext } from './platform-console.ts';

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

function usageCard(label: string, used: number, max: number, unit = ''): string {
  const ratio = max > 0 ? used / max : 0;
  const tone = ratio >= 1 ? ' is-full' : ratio >= 0.8 ? ' is-warn' : '';
  const suffix = unit ? ` ${unit}` : '';
  return `<div class="usage-card">
    <span>${escape(label)}</span>
    <strong>${escape(formatNumber(used))} / ${escape(formatNumber(max))}${escape(suffix)}</strong>
    <progress class="quota-progress${tone}" value="${Math.min(used, Math.max(max, 1))}" max="${Math.max(max, 1)}"></progress>
  </div>`;
}

function renderCapabilityHint(nodeId: string, capabilities: BotNodeCapabilitiesReport | null, active: boolean, showComputer = false): string {
  const hiddenAttr = active ? '' : ' hidden';
  if (!capabilities) {
    return `<p class="muted" data-node-cap-hint="${escape(nodeId)}"${hiddenAttr}>该节点尚未上报能力状态；权限将在节点连接后按实际能力取交集生效。</p>`;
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
  items.push(['跨账号 Bot 群聊', capabilities.multiUserGroups === true]);
  const pills = items.map(([label, ready]) =>
    `<span class="pill ${ready ? 'active' : ''}">${escape(label)}：${ready ? '就绪' : '未启用'}</span>`,
  ).join(' ');
  return `<div class="status-group" data-node-cap-hint="${escape(nodeId)}"${hiddenAttr}><small class="muted">节点物理能力：</small>${pills}</div>`;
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
  options: { saved?: boolean; isAdmin?: boolean; dshGrants?: ReturnType<PlatformBotDsh['activeForConsole']> } = {},
): string {
  const action = personalBotAdminPath(accountId);
  const isAdmin = options.isAdmin === true;
  const policy = view.policy;
  const perms = policy?.permissions ?? DEFAULT_BOT_ACCOUNT_PERMISSIONS;
  const quotas = policy?.quotas ?? DEFAULT_BOT_ACCOUNT_QUOTAS;
  const allowedModels = policy?.allowedModels ?? [];
  const allowedSet = new Set(allowedModels);
  const hasExistingBots = view.bots.length > 0;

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
    ${usageCard('今日 Token', usage?.tokensUsed ?? 0, quotas.maxDailyTokens)}
    ${usageCard('今日回合数', usage?.turnsCount ?? 0, quotas.maxDailyTurns, '次')}
    ${usageCard('今日搜索量', usage?.searchCalls ?? 0, quotas.maxDailySearches, '次')}
    ${usageCard('今日浏览器页数', usage?.browserPages ?? 0, quotas.maxDailyBrowserPages, '页')}
    ${usageCard('活跃定时任务', usage?.activeSchedules ?? 0, quotas.maxActiveSchedules, '个')}
  </div>
  <p class="muted">统计周期：${code(view.dayKey)}（每日 UTC 00:00 自动重置，账号下所有 Bot 共享额度）· 最近节点上报：${time(usage?.updatedAt ?? null, '今日尚无用量上报', true)}</p>`;

  const nodeOptions = selectableNodes.map(node => {
    const suffix = !node.available ? '' : ` · ${node.online ? '在线' : '离线'} · ${node.models.length} 个模型`;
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
    ? `<div data-bot-policy-form>${form(
        action,
        context.csrf,
        hidden('type', 'policy')
        + hidden('expectedRevision', String(policy?.revision ?? 0))
        + `<fieldset class="bot-fieldset"><legend>1. 基础归属与自建名额</legend>
            <div class="edit-grid">
              <p><label for="bot-policy-node">托管 Bot 节点</label>
                <select id="bot-policy-node" name="nodeId" required>${nodeOptions}</select>
                ${hasExistingBots ? '<small>该账号名下已有 Bot，删除全部 Bot 后方可更换节点。</small>' : ''}</p>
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
            </div>
          </fieldset>
          <fieldset class="bot-fieldset"><legend>2. 功能权限（账号级）</legend>
            <p class="muted">基础对话与图片/文件附件（core）随账号启用自动开放；宿主 Shell 与脚本执行永久禁止。</p>
            ${selectableNodes.map(node => renderCapabilityHint(node.nodeId, node.capabilities, node.nodeId === selectedNodeId, isAdmin)).join('')}
            <div class="check-grid">
              ${permCheck('permSearch', '联网搜索与网页读取 (search)', 'DeepSeek 联网搜索与公开网页读取', perms.search)}
              ${permCheck('permBrowser', '受控只读浏览器 (browser)', '隔离 Chromium、截图与受控下载', perms.browser)}
              ${permCheck('permSchedules', '定时任务与审批 (schedules)', '创建/管理定时对话与后台唤醒', perms.schedules)}
              ${permCheck('permConnectors', '连接器总开关 (connectors)', '允许账号使用 Bot 节点上的应用连接器与自定义远程 MCP', perms.connectors)}
              ${permCheck('permEnterpriseConnectors', '企业连接器 (enterpriseConnectors)', '允许使用 CTeam，需同时开启连接器总开关', perms.enterpriseConnectors === true)}
              ${permCheck('permIntranetConnectors', '内网连接器 (intranetConnectors)', '允许连接器访问节点明确放行的内网主机，需同时开启连接器总开关', perms.intranetConnectors === true)}
              ${computerPermHtml}
              ${permCheck('permDshDispatch', 'DSH 工作台调度', '节点须支持调度，固定所有者须在 App 内逐台授权。', perms.dshDispatch === true)}
              ${permCheck('permMultiUserGroups', '跨账号 Bot 群聊', '允许在支持该能力的托管节点创建群聊和使用邀请加入群聊。', perms.multiUserGroups === true)}
            </div>
          </fieldset>
          <fieldset class="bot-fieldset"><legend>3. 可用模型分配</legend>
            ${selectableNodes.map((node, idx) => renderModelCheckboxes(node.nodeId, idx, node.models, allowedSet, node.nodeId === selectedNodeId)).join('')}
            <p><label for="bot-policy-default-model">默认模型</label>
              <select id="bot-policy-default-model" name="defaultModel">${defaultModelOptions}</select>
              <small>用户未手动指定模型或原选模型被移除时自动回落至此模型。</small></p>
          </fieldset>
          <fieldset class="bot-fieldset"><legend>4. 每日配额与限额（UTC 00:00 重置）</legend>
            <div class="edit-grid">
              ${quotaInput('maxDailyTokens', '每日最大 Token 量', quotas.maxDailyTokens, 'Tokens')}
              ${quotaInput('maxDailyTurns', '每日最大对话回合', quotas.maxDailyTurns, '回合')}
              ${quotaInput('maxDailySearches', '每日最大搜索次数', quotas.maxDailySearches, '次')}
              ${quotaInput('maxDailyBrowserPages', '每日最大浏览器页数', quotas.maxDailyBrowserPages, '页')}
              ${quotaInput('maxBrowserMinutesPerTurn', '单回合浏览器时长上限', quotas.maxBrowserMinutesPerTurn, '分钟')}
              ${quotaInput('maxActiveSchedules', '活跃定时任务上限', quotas.maxActiveSchedules, '个')}
              ${quotaInput('minScheduleIntervalSec', '定时任务最小间隔', quotas.minScheduleIntervalSec, '秒')}
            </div>
          </fieldset>`,
        '保存账号 Bot 策略',
        { buttonClass: 'button-primary' },
      )}</div>`
    : '<p class="muted">暂无已批准并启用的 Bot 节点。请先在「Bot 与节点」页面批准节点接入。</p>';

  const botRecords = view.bots.map(bot => {
    const canDisable = bot.state === 'ready' || bot.state === 'preparing';
    const canEnable = bot.state === 'disabled' && policy?.status === 'enabled' && policy.nodeId === bot.nodeId;
    let actionHtml = '';
    if (canDisable) {
      actionHtml = `<details class="danger-fold"><summary>停用此 Bot</summary><div class="confirm"><p>停用后将收回「${escape(bot.displayName)}」的访问权，并挂起在途任务。</p>${form(
        action,
        context.csrf,
        hidden('type', 'disable')
        + hidden('nodeId', bot.nodeId)
        + hidden('botId', bot.botId)
        + hidden('expectedRevision', String(bot.revision))
        + hidden('operationId', platformId('op_')),
        '确认停用',
        { buttonClass: 'button-danger-solid' },
      )}</div></details>`;
    } else if (canEnable) {
      actionHtml = form(
        action,
        context.csrf,
        hidden('type', 'enable')
        + hidden('nodeId', bot.nodeId)
        + hidden('botId', bot.botId)
        + hidden('expectedRevision', String(bot.revision))
        + hidden('operationId', platformId('op_')),
        '重新启用',
        { buttonClass: 'button-primary' },
      );
    }
    const wait = (bot.state === 'disabled' || bot.state === 'preparing') && !bot.applied ? ' · 等待节点确认' : '';
    return [
      `<strong class="entity">${escape(bot.displayName)}</strong><small class="identifier">${code(bot.botId)}</small>`,
      `${escape(bot.nodeName)}<small class="identifier">${code(bot.nodeId)}</small>`,
      time(bot.createdAt, '—', true),
      escape(stateLabels[bot.state] + wait),
      code(bot.operationId),
      actionHtml,
    ];
  });

  const dshRows = (options.dshGrants ?? []).map(grant => [
    `<strong class="entity">${escape(grant.name)}</strong><small class="identifier">${code(grant.hostId)}</small>`,
    code(grant.nodeId),
    grant.configPolicy ? `<strong>${grant.configPolicy.mandatory ? '强制派发前配置' : '兼容旧派发'}</strong>`
      + `<small>策略版本 ${grant.configPolicy.revision} · ${grant.configPolicy.acknowledged ? '主机已确认生效' : '已提交，待主机确认'}</small>`
      + form(action, context.csrf, hidden('type', 'dsh-config') + hidden('nodeId', grant.nodeId)
        + hidden('hostId', grant.hostId) + hidden('expectedGrantRevision', grant.revision)
        + hidden('expectedRevision', grant.configPolicy.revision) + hidden('mandatory', grant.configPolicy.mandatory ? 'no' : 'yes'),
      grant.configPolicy.mandatory ? '恢复兼容旧派发' : '强制派发前配置') : '当前授权不适用',
    form(action, context.csrf, hidden('type', 'dsh-revoke') + hidden('nodeId', grant.nodeId)
      + hidden('hostId', grant.hostId) + hidden('expectedRevision', grant.revision), '撤销授权', { buttonClass: 'button-danger-solid' }),
  ]);
  const savedBanner = options.saved
    ? '<p class="notice" role="status">账号 Bot 策略已保存并推送至托管节点。</p>'
    : '';

  return `<section id="personal-bots">
    <div class="entity-hero-row">
      <h2>账号 Bot 权限、模型与配额</h2>
      <span class="pill ${summaryTone}">${escape(summary)}</span>
    </div>
    ${savedBanner}
    <p class="muted">所有远程 Bot 均由用户在 App 内自行创建、配置名称/提示词与删除；本页配置的权限、可用模型与每日配额对该账号名下全部 Bot 统一生效。</p>
    ${usageSection}
    ${policyForm}
    ${dshRows.length ? `<p class="muted">默认允许新版配置和旧派发。开启强制策略前，请确认节点和电脑 Bridge 支持配对租约且已启用派发配置。开启后立即停止签发旧租约，恢复兼容需等待主机确认。请刷新查看生效状态。</p>`
      + consoleTable('DSH 工作台授权', ['电脑', '所属节点', '派发策略', '授权操作'], dshRows, '') : ''}
    ${consoleTable('该账号已创建的 Bot', ['Bot', '所属节点', '创建时间', '状态', '最近操作 ID', '操作'], botRecords, '该账号尚未创建任何 Bot。')}
  </section>`;
}
