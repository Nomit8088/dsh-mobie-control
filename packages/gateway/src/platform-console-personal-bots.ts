import { BOT_PERSONAL_MAX_PER_ACCOUNT, type BotPersonalState } from '@dsh-mobile/protocol';
import { platformId } from './platform-common.ts';
import type { PersonalBotAccountView } from './platform-bots.ts';
import { code, consoleTable, escape, form, hidden, time, type ConsoleContext } from './platform-console.ts';

export function personalBotAdminPath(accountId: string): string {
  return `/admin/users/${encodeURIComponent(accountId)}/personal-bots`;
}

const stateLabels: Record<BotPersonalState, string> = {
  preparing: '正在准备', ready: '可使用', failed: '创建失败', disabled: '已停用', deleting: '正在删除', deleted: '已删除',
};

export function consolePersonalBots(context: ConsoleContext, accountId: string, view: PersonalBotAccountView): string {
  const action = personalBotAdminPath(accountId);
  const settings = view.settings;
  const assigned = settings ? `${settings.nodeId}/${settings.templateId}` : '';
  const choices = view.nodes.map(node => {
    const value = `${node.nodeId}/${node.templateId}`;
    return `<option value="${escape(value)}"${value === assigned ? ' selected' : ''}>${escape(`${node.nodeName} · ${node.templateId}`)}</option>`;
  });
  if (settings && !view.nodes.some(node => node.nodeId === settings.nodeId && node.templateId === settings.templateId)) {
    choices.unshift(`<option value="${escape(assigned)}" selected>${escape(`${settings.nodeId} · ${settings.templateId} · 暂不可用`)}</option>`);
  }
  const settingsForm = choices.length ? form(action, context.csrf, hidden('type', 'settings') + hidden('expectedRevision', String(settings?.revision ?? 0))
    + `<div class="edit-grid">
        <p><label for="personal-bot-target">默认节点与模板</label><select name="target" id="personal-bot-target" required>${choices.join('')}</select></p>
        <p><label for="personal-bot-limit">账号 Bot 名额</label><input id="personal-bot-limit" name="limit" type="number" min="1" max="${BOT_PERSONAL_MAX_PER_ACCOUNT}" value="${settings?.limit ?? 5}" required></p>
        <p><label for="personal-bot-creation">自建资格</label><select name="enabled" id="personal-bot-creation">
          <option value="yes"${!settings || settings.enabled ? ' selected' : ''}>允许创建</option>
          <option value="no"${settings && !settings.enabled ? ' selected' : ''}>关闭自建</option></select></p>
      </div>`, '保存自建资格', { buttonClass: 'button-primary' })
    : '<p class="muted">暂无提供个人 Bot 模板的在线节点。</p>';
  const records = view.bots.map(bot => {
    const canDisable = bot.state === 'ready' || bot.state === 'preparing';
    const disable = canDisable ? `<details class="danger-fold"><summary>停用此 Bot</summary><div class="confirm"><p>停用后将收回该 Bot 的使用权，并停止在途任务。</p>${form(action, context.csrf,
      hidden('type', 'disable') + hidden('nodeId', bot.nodeId) + hidden('botId', bot.botId)
      + hidden('expectedRevision', String(bot.revision)) + hidden('operationId', platformId('op_')), '确认停用', { buttonClass: 'button-danger-solid' })}</div></details>` : '';
    const wait = bot.state === 'disabled' && !bot.applied ? ' · 等待节点确认' : '';
    return [code(bot.botId), code(bot.nodeId), code(bot.templateId), time(bot.createdAt),
      escape(stateLabels[bot.state] + wait), code(bot.operationId), disable];
  });
  const summary = settings ? `已占用 ${view.used} / ${settings.limit} · ${settings.enabled ? '允许创建' : '自建已关闭'}` : '尚未授予自建资格';
  return `<section id="personal-bots">
    <div class="entity-hero-row">
      <h2>个人 Bot</h2>
      <span class="pill ${settings?.enabled ? 'active' : ''}">${escape(summary)}</span>
    </div>
    <p class="muted">个人 Bot 仅所有者本人可见，不可分发给他人；关闭自建资格后，已创建的 Bot 仍可继续使用。</p>
    ${settingsForm}
    ${consoleTable('个人 Bot 记录', ['Bot ID', '节点', '模板', '创建时间', '状态', '最近操作 ID', '操作'], records, '该账号暂无个人 Bot。')}</section>`;
}
