import { PLATFORM_KEY_PREPUBLISH_MS, TRUST_DOMAINS } from '@dsh-mobile/protocol';
import { CONSOLE_ROUTES, code, consoleTable, escape, form, hidden, icon, notice, page, rows, time, type ConsoleContext } from './platform-console.ts';
import { section } from './platform-console-control.ts';
import type { TrustKeyState, TrustStatus } from './trust-authority.ts';

const levelCopy = { green: ['正常', 'active'], yellow: ['需要关注', 'pending'], red: ['即将影响业务', 'off'] } as const;
const keyStateCopy: Record<TrustKeyState, [string, string]> = {
  pending: ['待生效', 'pending'], active: ['签发中', 'active'], standby: ['可签发（已有后继）', ''],
  retiring: ['仅验证', ''], revoked: ['已撤销', 'off'],
};
const reasonCopy: Record<TrustStatus['impactReason'], string> = {
  'dsh-signing': 'DSH 叶子密钥签名期', 'bot-signing': 'Bot 叶子密钥签名期', 'keyset-freshness': '密钥集文档新鲜度',
};
const domainCopy: Record<string, string> = { dsh: 'DSH 电脑', bot: 'Bot' };

function duration(ms: number): string {
  if (ms <= 0) return '已到期';
  if (ms < 3_600_000) return '不足 1 小时';
  const hours = Math.floor(ms / 3_600_000);
  return hours >= 48 ? `约 ${Math.floor(hours / 24)} 天` : `约 ${hours} 小时`;
}
const short = (kid: string) => code(kid.slice(0, 12));
type TrustBanner = { kind: 'notice' | 'error'; message: string };

export function trustActionBanner(status: TrustStatus, form: Record<string, string>): TrustBanner {
  const { now, planner, keyset, keys } = status;
  const failure = planner.lastError ? '规划器运行失败，请核对上次成功时间及密钥集。' : '';
  if (form.action === 'revoke') {
    // Revocation commits before the planner publishes the next keyset.
    const revoked = keys.find(k => k.kid === form.kid && k.state === 'revoked');
    if (!revoked) return { kind: 'error', message: `当前列表未找到撤销记录。${failure}替代签发能力未确认，请核对密钥集和撤销审计，避免重复操作。` };
    const active = keys.find(k => k.domain === revoked.domain && k.state === 'active' && k.kid !== form.kid
      && k.notBefore <= now && now <= k.signUntil);
    const ready = !failure && keyset && keyset.issuedAt <= now && now < keyset.expiresAt && active;
    const label = `${domainCopy[revoked.domain] ?? revoked.domain} · ${revoked.kid.slice(0, 12)}`;
    return { kind: ready ? 'notice' : 'error', message: `${label} 密钥已撤销。${failure}${ready
      ? `同域已有签发密钥 ${active.kid.slice(0, 12)}，请核对密钥集版本 ${keyset.version}。`
      : '替代签发能力未确认，请运维核对同域签发窗口、文档及撤销审计。'}客户端恢复需另行确认。` };
  }
  let action = form.action === 'resign' ? '已重签密钥集。' : failure ? '' : '规划器已运行。';
  if (form.action === 'rotate') {
    const successor = keys.find(k => k.domain === form.domain && k.state === 'pending')
      ?? keys.find(k => k.domain === form.domain && k.state === 'active');
    action = `已生成并预发布 ${domainCopy[form.domain!] ?? ''} 密钥。${successor
      ? `${successor.kid.slice(0, 12)} 生效时间 ${new Date(successor.notBefore).toISOString()}。` : '请核对实际生效时间。'}`;
  }
  return { kind: failure ? 'error' : 'notice', message: action + failure };
}

/**
 * Admin-only "签名与信任" page. Shows public identities and schedule only; the
 * actions call the same TrustAuthority methods as the planner timer.
 */
export function consoleTrust(context: ConsoleContext, status: TrustStatus, banner?: TrustBanner): string {
  const [levelLabel, levelClass] = levelCopy[status.level];
  const left = status.impactAt - status.now;
  const bannerHtml = banner ? (banner.kind === 'error' ? `<p role="alert" tabindex="-1" autofocus>${escape(banner.message)}</p>` : notice(banner.message)) : '';
  const overview = `<section class="trust-health ${levelClass}">
    <div>${icon('key')}<h3>签名${levelLabel}</h3></div>
    <div><small>${escape(reasonCopy[status.impactReason])} · 影响业务时间</small><strong>${duration(left)}</strong> ${time(status.impactAt, '—', true)}</div>
    <div><small>自动规划器 · 每 10 分钟检查</small>${status.planner.lastError
      ? `<strong class="error">运行失败</strong>${code(status.planner.lastError)} ${time(status.planner.lastRunAt, '—', true)}<br>` : ''}
      上次成功 ${time(status.planner.lastOkAt, '暂无成功记录', true)}</div>
    <details><summary>平台身份与指纹</summary>${rows([['平台 ID', code(status.issuer)], ['Root 指纹', code(status.root.kid)], ['已轮换', `${status.root.sequence} 次`]])}
      <p>Root 只签密钥集和根轮换声明。根身份轮换由运维在本机处理。业务签名与 APK、市场发行的离线签名分开管理。</p></details>
  </section>`;
  const keyset = section('密钥集文档', status.keyset ? rows([
    ['版本', code(status.keyset.version)],
    ['签发', time(status.keyset.issuedAt, '—', true)],
    ['到期', time(status.keyset.expiresAt, '—', true)],
    ['下次自动重签', time(status.keyset.nextResignAt, '—', true)],
  ]) : '<p role="alert">尚未签发密钥集文档。</p>');
  const dialogs: string[] = [];
  const keyTables = consoleTable('签名密钥', ['签名域 / kid 前缀', '状态', '发布 / 生效', '签名截止', '验证截止', '已签对象最晚到期'],
    status.keys.map(key => {
      const [label, cls] = keyStateCopy[key.state];
      const id = `key-${escape(key.kid)}`;
      const title = `${escape(domainCopy[key.domain] ?? key.domain)} 叶子密钥`;
      dialogs.push(`<dialog class="drawer" id="${id}" aria-labelledby="${id}-heading"><div class="split"><h2 id="${id}-heading">${title}</h2><button type="button" data-dialog-close>关闭</button></div>
        ${rows([['公开 kid', code(key.kid)], ['当前状态', escape(label)], ['生效时间', time(key.notBefore)], ['签名截止', time(key.signUntil)], ['验证截止', time(key.verifyUntil)],
          ['撤销时间', time(key.revokedAt, '未撤销')], ['撤销原因', escape(key.revokeReason ?? '—')]])}
        <p>全站账号共用此签名域。验证期可能长于签名期。</p><a href="${CONSOLE_ROUTES.trust}#trust-maintenance">查看全站签名维护</a></dialog>`);
      return [`<button type="button" class="button-quiet" data-dialog-open="${id}">${title}</button><small>${short(key.kid)}</small><noscript>${code(key.kid)}</noscript>`, `<span class="pill ${cls}">${escape(label)}</span>`, `${time(key.publishedAt, '—', true)}<small>${time(key.notBefore, '—', true)} 生效</small>`,
        time(key.signUntil, '—', true), time(key.verifyUntil, '—', true), time(key.maxSignedExpiresAt || null, '尚未签发', true)];
    }), '暂无已发布密钥。', '搜索签名域、kid 前缀或状态');
  const plan = section('密钥生成计划', status.nextActions.length ? `<ul class="trust-schedule">${status.nextActions.map(action =>
    `<li>${escape(domainCopy[action.domain] ?? action.domain)} ${time(action.at, '—', true)}</li>`).join('')}</ul>` : '<p class="muted">暂无生成计划</p>');
  const action = CONSOLE_ROUTES.trustAction;
  const csrf = context.csrf;
  const revocable = status.keys.filter(key => key.state !== 'revoked');
  const actions = section('全站签名维护', `
    <p>所有账号共用签名密钥，系统自动续期和轮换。核对文档版本与规划器状态后再操作。</p>
    <div class="actions">
      ${form(action, csrf, hidden('action', 'resign'), '立即重签密钥集', { confirm: '重新签发全站密钥集文档，不会重签发行清单。确认立即重签？' })}
      ${form(action, csrf, hidden('action', 'run'), '立即运行规划器', { confirm: '检查全站两域密钥，按需生成、退役或重签。确认运行规划器？' })}
    </div>
    <details class="fold"><summary>提前轮换</summary>
    <p>通常提前 24 小时预发布。当前签发期更早结束时会提前接替，无活跃密钥时立即生效。提交后以回执和签名表为准。</p>
    <div class="cards">
      ${TRUST_DOMAINS.map(domain => {
        const pending = status.keys.find(k => k.domain === domain && k.state === 'pending');
        const active = status.keys.find(k => k.domain === domain && k.state === 'active');
        const takeover = active ? Math.min(status.now + PLATFORM_KEY_PREPUBLISH_MS, active.signUntil) : status.now;
        const name = domainCopy[domain]!;
        return `<section><h3>${name}</h3><p>当前签发 ${active ? short(active.kid) : '无'}</p>${pending
          ? `<p>已有后继 ${short(pending.kid)}，${time(pending.notBefore)} 生效</p>`
          : form(action, csrf, hidden('action', 'rotate') + hidden('domain', domain)
            + `<p>预计生效 ${time(takeover)}</p><p><label><input type="checkbox" name="confirm" value="yes" required> 确认提前轮换 ${name} 密钥</label></p>`,
            `提前轮换 ${name} 密钥`, { confirm: `将为全站 ${name} 签名域提前生成后继密钥。确认轮换？` })}</section>`;
      }).join('')}
    </div></details>
    <details class="danger-fold trust-revoke"><summary>紧急撤销 · 仅限密钥泄露时</summary>
    <p role="alert">撤销会影响全站所有使用该密钥的账号。相应租约失效，受影响的手机需要重新绑定。请先核对签名域、编号和状态，撤销后核对规划器、同域签发能力和客户端恢复情况。</p>
    ${revocable.length ? form(action, csrf, hidden('action', 'revoke') + `
      <p><label for="trust-revoke-kid">签名域、状态和完整 kid</label>
        <select id="trust-revoke-kid" name="kid" required autocomplete="off"><option value="">请选择签名域和密钥</option>${revocable.map(key =>
          `<option value="${escape(key.kid)}">${escape(domainCopy[key.domain] ?? key.domain)} · ${escape(keyStateCopy[key.state][0])} · ${escape(key.kid)}</option>`).join('')}</select></p>
      <p><label for="trust-revoke-prefix">再次输入 kid 前 12 位</label>
        <input id="trust-revoke-prefix" name="kidPrefix" required minlength="12" maxlength="12" autocomplete="off" spellcheck="false"></p>
      <p><label for="trust-revoke-reason">原因（最多 200 字，请勿填写凭据）</label>
        <textarea id="trust-revoke-reason" name="reason" rows="2" autocomplete="off" required maxlength="200"></textarea></p>
      <p><label for="trust-revoke-password">管理员密码</label>
        <input id="trust-revoke-password" name="password" type="password" autocomplete="off" required></p>`, '撤销密钥',
        { buttonClass: 'danger', confirm: '紧急撤销所选签名域的叶子密钥会使全站使用它的租约失效，受影响手机需重新绑定。已核实完整编号和影响并确认撤销？' }) : '<p>没有可撤销的密钥。</p>'}</details>`);
  return page('签名与信任', `${bannerHtml}<div class="trust-dashboard">${overview}
    <div class="actions"><a href="${CONSOLE_ROUTES.trust}">刷新签名状态</a><a href="${CONSOLE_ROUTES.audit}">查看审计日志</a></div>
    <div data-tab-group><div class="tabs" role="tablist" aria-label="签名与信任">
      <button type="button" role="tab" data-tab-target="keys" aria-selected="true">签名密钥</button>
      <button type="button" role="tab" data-tab-target="maintenance" aria-selected="false">全站签名维护</button></div>
      <div data-tab-panel="keys"><div class="cards">${keyset}${plan}</div><p class="muted">密钥集文档每小时重签，有效期 72 小时。各域叶子密钥的签名和验证截止时间单独计算。</p>${keyTables}${dialogs.join('')}</div>
      <div data-tab-panel="maintenance" id="trust-maintenance">${actions}</div>
    </div></div>`, context, CONSOLE_ROUTES.trust);
}

/** Overview banner: shown only when the trust health is not green. */
export function trustOverviewBanner(status: TrustStatus): string {
  if (status.level === 'green') return '';
  const [label] = levelCopy[status.level];
  return `<p role="alert">平台签名信任${escape(label)}，${escape(reasonCopy[status.impactReason])} · ${escape(duration(status.impactAt - status.now))}。${status.planner.lastError ? '规划器运行失败。' : ''}
    <a href="${CONSOLE_ROUTES.trust}">查看签名与信任</a></p>`;
}
