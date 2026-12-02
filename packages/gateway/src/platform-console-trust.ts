import { CONSOLE_ROUTES, code, consoleTable, escape, form, hidden, notice, page, rows, time, type ConsoleContext } from './platform-console.ts';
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
  const hours = Math.floor(ms / 3_600_000);
  return hours >= 48 ? `约 ${Math.floor(hours / 24)} 天` : `约 ${hours} 小时`;
}
const short = (kid: string) => code(kid.slice(0, 12));

/**
 * Admin-only "签名与信任" page. Shows public identities and schedule only; the
 * actions call the same TrustAuthority methods as the planner timer.
 */
export function consoleTrust(context: ConsoleContext, status: TrustStatus, banner?: { kind: 'notice' | 'error'; message: string }): string {
  const [levelLabel, levelClass] = levelCopy[status.level];
  const left = status.impactAt - status.now;
  const bannerHtml = banner ? (banner.kind === 'error' ? `<p role="alert" tabindex="-1" autofocus>${escape(banner.message)}</p>` : notice(banner.message)) : '';
  const overview = section('总体状态', rows([
    ['状态', `<span class="pill ${levelClass}">${levelLabel}</span>`],
    ['离影响业务', `${duration(left)}（${escape(reasonCopy[status.impactReason])}，${time(status.impactAt, '—', true)}）`],
    ['平台 ID', code(status.issuer)],
    ['Root 指纹', `${code(status.root.kid)}${status.root.sequence > 0 ? ` · 第 ${status.root.sequence} 次轮换后` : ''}`],
    ['自动规划器', status.planner.lastError
      ? `<span class="pill off">失败</span> ${code(status.planner.lastError)} · 上次运行 ${time(status.planner.lastRunAt, '—', true)}`
      : `上次成功 ${time(status.planner.lastOkAt, '尚未运行', true)}`],
  ]));
  const keyset = section('密钥集文档', status.keyset ? rows([
    ['版本', code(status.keyset.version)],
    ['签发', time(status.keyset.issuedAt, '—', true)],
    ['到期（新鲜度）', time(status.keyset.expiresAt, '—', true)],
    ['下次自动重签', time(status.keyset.nextResignAt, '—', true)],
  ]) : '<p role="alert">尚未签发密钥集文档。</p>');
  const keyTables = Object.keys(domainCopy).map(domain => consoleTable(`${domainCopy[domain]} 叶子密钥`,
    ['kid', '状态', '发布', '生效', '签名截止', '验证截止', '已签对象最晚到期'],
    status.keys.filter(key => key.domain === domain).map(key => {
      const [label, cls] = keyStateCopy[key.state];
      return [short(key.kid), `<span class="pill ${cls}">${escape(label)}</span>`, time(key.publishedAt, '—', true), time(key.notBefore, '—', true),
        time(key.signUntil, '—', true), time(key.verifyUntil, '—', true), time(key.maxSignedExpiresAt || null, '尚未签发', true)];
    }), '暂无已发布密钥。')).join('');
  const plan = section('下一步计划', `<ul>${status.nextActions.map(action =>
    `<li>${time(action.at, '—', true)} 生成下一把 ${escape(domainCopy[action.domain] ?? action.domain)} 密钥</li>`).join('')}</ul>`);
  const action = CONSOLE_ROUTES.trustAction;
  const csrf = context.csrf;
  const revocable = status.keys.filter(key => key.state !== 'revoked');
  const actions = section('操作', `
    <p>续期、轮换和退役全部自动完成。以下操作只让自动流程立即执行，或在泄露时撤销密钥；有效期和参数不可在此修改。</p>
    <div class="cards">
      ${form(action, csrf, hidden('action', 'resign'), '立即重签密钥集')}
      ${form(action, csrf, hidden('action', 'run'), '立即运行规划器')}
    </div>
    <h3>提前轮换</h3>
    <p>立即生成并预发布下一把密钥，24 小时后接替，不中断业务。</p>
    <div class="cards">
      ${['dsh', 'bot'].map(domain => form(action, csrf, hidden('action', 'rotate') + hidden('domain', domain)
        + `<p><label><input type="checkbox" name="confirm" value="yes" required> 确认提前轮换 ${escape(domainCopy[domain]!)} 密钥</label></p>`,
        `提前轮换 ${domainCopy[domain]} 密钥`)).join('')}
    </div>
    <h3>紧急撤销</h3>
    <p role="note">撤销后该密钥签发的租约全部失效，手机需要重新绑定；同域下一把密钥立即启用。</p>
    ${revocable.length ? form(action, csrf, hidden('action', 'revoke') + `
      <p><label for="trust-revoke-kid">密钥</label>
        <select id="trust-revoke-kid" name="kid" required>${revocable.map(key =>
          `<option value="${escape(key.kid)}">${escape(domainCopy[key.domain] ?? key.domain)} · ${escape(key.kid.slice(0, 12))} · ${escape(keyStateCopy[key.state][0])}</option>`).join('')}</select></p>
      <p><label for="trust-revoke-prefix">再次输入 kid 前 12 位</label>
        <input id="trust-revoke-prefix" name="kidPrefix" required minlength="12" maxlength="12" autocomplete="off" spellcheck="false"></p>
      <p><label for="trust-revoke-reason">原因</label>
        <input id="trust-revoke-reason" name="reason" required maxlength="200"></p>
      <p><label for="trust-revoke-password">管理员密码</label>
        <input id="trust-revoke-password" name="password" type="password" autocomplete="current-password" required></p>`, '撤销密钥') : '<p>没有可撤销的密钥。</p>'}`);
  return page('签名与信任', `${bannerHtml}${overview}<div class="cards">${keyset}${plan}</div>${keyTables}${actions}`, context, CONSOLE_ROUTES.trust);
}

/** Overview banner: shown only when the trust health is not green. */
export function trustOverviewBanner(status: TrustStatus): string {
  if (status.level === 'green') return '';
  const [label] = levelCopy[status.level];
  return `<p role="alert">平台签名信任：${escape(label)}，${escape(duration(status.impactAt - status.now))}后影响业务（${escape(reasonCopy[status.impactReason])}）。
    <a href="${CONSOLE_ROUTES.trust}">查看签名与信任</a></p>`;
}
