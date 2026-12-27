import { UPGRADE_SCRIPT } from "./platform-console-upgrade-script.js";
import { CONSOLE_FILTER_SCRIPT } from "./platform-console-filter-script.js";
// Static bytes, hashed by platform-http-wire. Account data never becomes script source.
export const CONSOLE_UI_SCRIPT = String.raw `(() => {
  'use strict';
  const root = document.documentElement;
  const byId = id => document.getElementById(id);
  const session = document.body.dataset.viewSession;
  const viewKey = name => 'cetus-view-' + session + '-' + name;
  function readView(name) {
    try { return session && JSON.parse(sessionStorage.getItem(viewKey(name))); } catch { return null; }
  }
  function saveView(name, obj) {
    if (!session) return;
    try {
      if (obj) {
        if (name.startsWith('filter-')) {
          const filters = Object.keys(sessionStorage).filter(k => k.startsWith(viewKey('filter-')));
          if (filters.length >= 40 && !filters.includes(viewKey(name))) sessionStorage.removeItem(filters[0]);
        }
        sessionStorage.setItem(viewKey(name), JSON.stringify(obj));
      }
      else sessionStorage.removeItem(viewKey(name));
    } catch { /* Storage restrictions must not prevent navigation. */ }
  }
  const forgetView = () => {
    try {
      for (const key of Object.keys(sessionStorage)) if (key.startsWith('cetus-view-')) sessionStorage.removeItem(key);
    } catch {}
  };
  if (!session && location.pathname === '/login') forgetView();
  if (session) {
    try {
      for (const key of Object.keys(sessionStorage)) if (key.startsWith('cetus-view-') && !key.startsWith(viewKey(''))) sessionStorage.removeItem(key);
    } catch {}
  }
  root.classList.add('enhanced');
  const theme = byId('console-theme-toggle');
  const font = byId('console-font-toggle');
  const media = matchMedia('(prefers-color-scheme: dark)');
  const dark = () => root.dataset.theme ? root.dataset.theme === 'dark' : media.matches;
  try {
    const preference = localStorage.getItem('cetus-gateway-theme');
    if (preference === 'dark' || preference === 'light') root.dataset.theme = preference;
    root.classList.toggle('large-text', localStorage.getItem('cetus-gateway-large') === 'true');
  } catch {}
  function syncPreferences() {
    theme.setAttribute('aria-pressed', String(dark()));
    theme.querySelector('span').textContent = dark() ? '浅色' : '深色';
    theme.title = dark() ? '切换为浅色模式' : '切换为深色模式';
    theme.setAttribute('aria-label', theme.title);
    font.setAttribute('aria-pressed', String(root.classList.contains('large-text')));
    font.title = root.classList.contains('large-text') ? '恢复默认字号' : '增大字号';
    theme.hidden = font.hidden = false;
  }
  theme.onclick = () => {
    root.dataset.theme = dark() ? 'light' : 'dark';
    try { localStorage.setItem('cetus-gateway-theme', root.dataset.theme); } catch {}
    syncPreferences();
  };
  font.onclick = () => {
    const big = root.classList.toggle('large-text');
    try { localStorage.setItem('cetus-gateway-large', String(big)); } catch {}
    syncPreferences();
  };
  media.addEventListener?.('change', syncPreferences);
  syncPreferences();

  const nav = byId('console-nav-drawer');
  const navOpen = byId('console-nav-open');
  const jump = byId('console-jump');
  const jumpOpen = byId('console-jump-open');
  if (nav && typeof nav.showModal === 'function') {
    navOpen.hidden = jumpOpen.hidden = false;
    navOpen.onclick = () => nav.showModal();
    byId('console-nav-close').onclick = () => nav.close();
    nav.onclick = event => { if (event.target === nav || event.target.closest('a')) nav.close(); };
    const filter = byId('jump-filter');
    const choices = [...jump.querySelectorAll('a')];
    filter.oninput = () => {
      const terms = filter.value.trim().toLowerCase().split(/\s+/);
      for (const a of choices) a.hidden = !terms.every(term => a.textContent.toLowerCase().includes(term));
      jump.querySelector('[role=status]').hidden = choices.some(a => !a.hidden);
    };
    filter.onkeydown = event => {
      if (event.isComposing) return;
      if (event.key === 'Escape') { event.preventDefault(); jump.close(); }
      if (event.key === 'Enter') choices.find(a => !a.hidden)?.click();
      if (event.key === 'ArrowDown') choices.find(a => !a.hidden)?.focus();
    };
    jump.onkeydown = event => {
      if (!event.target.matches('a') || !['ArrowUp','ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const items = choices.filter(link => !link.hidden);
      const index = items.indexOf(event.target) + (event.key === 'ArrowUp' ? -1 : 1);
      (items[index] || filter).focus();
    };
    jump.addEventListener('click', e => { if (e.target.closest('a')) jump.close(); });
    jump.onclose = () => { filter.value = ''; filter.oninput(); };
    document.addEventListener('keydown', e => {
      if (e.key === '/' && !e.ctrlKey && !e.altKey && !e.metaKey && !document.querySelector('dialog[open]')
        && !e.target.closest('input,select,textarea,[contenteditable]')) {
        e.preventDefault();
        jumpOpen.focus();
        jump.showModal();
      }
    });
    const selected = document.querySelector('.sidebar .side [aria-current]');
    if (selected) selected.scrollIntoView({block:'nearest'});
  }

  let toastTimer;
  const showToast = message => {
    let toast = byId('console-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'console-toast';
      toast.className = 'toast';
      toast.setAttribute('role', 'status');
    }
    (document.querySelector('dialog:modal') || document.body).append(toast);
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 2500);
  };
  for (const button of document.querySelectorAll('[data-copy]')) {
    button.hidden = false;
    button.onclick = async () => {
      try {
        await navigator.clipboard.writeText(button.dataset.copy);
        showToast(button.dataset.copyLabel || '已复制');
      } catch { showToast('复制失败，请手动选中复制'); }
    };
  }
  const clock = new Intl.DateTimeFormat('zh-CN', { dateStyle:'short', timeStyle:'medium', hour12: false });
  for (const el of document.querySelectorAll('time[datetime]')) {
    const at = new Date(el.dateTime);
    if (!Number.isFinite(at.getTime())) continue;
    const age = Date.now() - at.getTime();
    const precise = clock.format(at) + ' ' + clock.resolvedOptions().timeZone;
    el.title = at.toISOString();
    if (el.hasAttribute('data-precise') || el.hasAttribute('data-absolute') || age < 0 || el.closest('.secret-box')) {
      el.textContent = precise;
    } else if (age >= 0 && age < 86400000) {
      el.textContent = age < 60000 ? '刚刚' : age < 3600000 ? Math.floor(age/60000) + ' 分钟前' : Math.floor(age/3600000) + ' 小时前';
    } else el.textContent = clock.format(at);
    const label = el.textContent;
    el.setAttribute('aria-label', label + '，' + precise + '，' + el.title);
    if (!el.closest('button,a,summary,label')) {
      el.setAttribute('role', 'button');
      el.tabIndex = 0;
      el.setAttribute('aria-expanded', 'false');
      el.onclick = () => {
        const expand = el.getAttribute('aria-expanded') === 'false';
        el.textContent = expand ? precise + ' · ' + el.title : label;
        el.setAttribute('aria-expanded', String(expand));
      };
      el.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.click(); } };
    }
  }

  const focusTarget = el => {
    if (!el || !el.isConnected || !el.getClientRects().length) el = byId('main');
    if (el.tabIndex < 0) el.tabIndex = -1;
    el.focus();
  };
  function clearRestrictedPage() {
    forgetView();
    const alert = document.createElement('p');
    alert.setAttribute('role','alert');
    alert.textContent = '登录或管理权限已失效。请重新登录后核对原操作。';
    const link = document.createElement('a');
    link.href = '/login'; link.textContent = '返回登录';
    document.body.replaceChildren(alert,link);
    focusTarget(alert);
  }
  document.addEventListener('cetus-session-denied', clearRestrictedPage);
  const dialogs = new Map();
  // Keep native disclosure and POST fallback. Moving the original fields retains listeners and values.
  if (typeof HTMLDialogElement !== 'undefined' && HTMLDialogElement.prototype.showModal) {
    for (const [i, details] of [...document.querySelectorAll('details[data-drawer]')].entries()) {
      const summary = details.querySelector(':scope > summary');
      if (!summary) continue;
      const dialog = document.createElement('dialog');
      dialog.className = 'drawer';
      dialog.id = 'console-detail-' + i;
      const header = document.createElement('div');
      header.className = 'drawer-head';
      const title = document.createElement('h2');
      title.id = dialog.id + '-title';
      title.textContent = details.dataset.drawer || summary.textContent.trim();
      dialog.setAttribute('aria-labelledby', title.id);
      const close = document.createElement('button');
      close.type = 'button'; close.textContent = '关闭'; close.dataset.dialogClose = '';
      header.append(title, close);
      dialog.append(header);
      for (const child of [...details.childNodes]) if (child !== summary) dialog.append(child);
      document.body.append(dialog);
      dialogs.set(details, dialog);
      summary.setAttribute('aria-haspopup', 'dialog');
      summary.setAttribute('aria-controls', dialog.id);
      const startOpen = details.open;
      details.open = false;
      summary.onclick = e => { e.preventDefault(); showDetail(details, summary); };
      if (startOpen && details.id !== 'create-account') showDetail(details, summary);
    }
  }
  function showDetail(target, trigger) {
    const dialog = dialogs.get(target) || target;
    if (!(dialog instanceof HTMLDialogElement) || !dialog.showModal || dialog.open) return false;
    const prior = trigger || target.querySelector('summary') || document.activeElement;
    dialog.showModal();
    dialog.scrollTop = 0;
    const field = dialog.querySelector('[autofocus], [role=alert]:not([hidden])') || dialog.querySelector('input:not([type=hidden],[type=checkbox],[type=radio],[disabled],[readonly])');
    const initial = field?.getClientRects().length ? field : dialog.querySelector('[data-dialog-close]');
    initial?.focus({ preventScroll: true });
    // On deep links the browser can try to focus the inert fragment after showModal().
    if (!trigger && document.readyState !== 'complete') window.addEventListener('pageshow', () => {
      if (dialog.open && document.activeElement === document.body) initial?.focus({ preventScroll: true });
    }, { once: true });
    dialog.addEventListener('close', () => {
      for (const input of dialog.querySelectorAll('input[type=password]')) input.value = '';
      if (target.id && location.hash === '#' + target.id) history.replaceState(history.state, '', location.pathname + location.search);
      focusTarget(prior);
    }, { once: true });
    return true;
  }
  document.addEventListener('click', e => {
    const close = e.target.closest('[data-dialog-close]');
    if (close) { e.preventDefault(); close.closest('dialog')?.close(); return; }
    const opener = e.target.closest('[data-dialog-open],a[href^="#"]');
    if (!opener || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const target = byId(opener.dataset.dialogOpen || opener.hash?.slice(1));
    if (target && showDetail(target, opener)) e.preventDefault();
  });
  for (const drawer of document.querySelectorAll('dialog[data-drawer-dialog]')) {
    const close = drawer.querySelector('[data-close]');
    if (!drawer.showModal) continue;
    drawer.removeAttribute('open');
    drawer.showModal();
    if (close?.href) drawer.addEventListener('close', () => location.assign(close.href));
    else if (close) close.onclick = () => drawer.close();
  }

  ${CONSOLE_FILTER_SCRIPT}
  const revealAnchor = () => {
    const anchor = byId(location.hash.slice(1));
    if (!anchor || showDetail(anchor)) return;
    if (anchor.tagName === 'DETAILS') anchor.open = true;
    if (anchor.matches('details, .fragment-notice, #review-receipt')) {
      focusTarget(anchor.querySelector('input:not([type=hidden])') || anchor);
      anchor.scrollIntoView({ block: 'nearest' });
    }
  };
  window.addEventListener('hashchange', revealAnchor);
  revealAnchor();

  for (const picker of document.querySelectorAll('[data-audit-picker]')) {
    const destination = byId(picker.dataset.auditPicker);
    if (destination) picker.onchange = () => { destination.value = picker.value; };
  }

  for (const form of document.querySelectorAll('form[data-release-draft-form]')) {
    const { product, artifacts } = form.elements;
    const target = form.querySelector('[data-art-target]');
    const ref = form.querySelector('[data-art-ref]');
    const emptyList = () => !artifacts.value.trim() || /^\s*\[\s*\]\s*$/.test(artifacts.value);
    const sync = () => {
      for (const block of form.querySelectorAll('[data-for-product]')) {
        block.hidden = !block.dataset.forProduct.split(',').includes(product.value);
        for (const input of block.querySelectorAll('input,textarea,select')) {
          input.disabled = block.hidden;
          input.required = !block.hidden && ['versionCode','dsh','minDatabaseVersion','instructions'].includes(input.name);
        }
      }
      if (!target || !ref || !artifacts) return;
      const quick = product.value === 'gateway' && emptyList();
      const partial = quick && (!!ref.value.trim() !== !!target.value.trim());
      target.setCustomValidity(partial && !target.value.trim() ? '请补充目标平台。' : '');
      ref.setCustomValidity(partial && !ref.value.trim() ? '请补充镜像引用。' : '');
    };
    form.addEventListener('input', sync);
    product.addEventListener('change', sync);
    sync();
    form.addEventListener('formdata', e => {
      if (product.value === 'gateway' && target?.value.trim() && ref?.value.trim() && emptyList()) {
        e.formData.set('artifacts', JSON.stringify([{ target:target.value.trim(), kind:'image', reference:ref.value.trim() }]));
      }
    });
  }

  const confirmation = byId('console-confirm');
  const accept = byId('confirm-apply');
  let edited = false;
  for (const event of ['input','change']) document.addEventListener(event, () => { edited = true; });
  for (const select of document.querySelectorAll('select[name=role],select[name=status]')) {
    if (!['user.role.set', 'user.status.set'].includes(select.form?.elements.type?.value)) continue;
    const button = select.form.querySelector('button[type=submit]');
    const changed = () => { button.disabled = select.selectedOptions[0]?.defaultSelected; };
    select.addEventListener('change', changed);
    changed();
  }
  for (const input of document.querySelectorAll('#new-account-name,#profile-display-name,input[aria-describedby=account-name-hint]')) {
    const validate = () => {
      const value = input.value.trim();
      input.setCustomValidity(!value ? '请输入显示名称。' : Array.from(value).length > 80 ? '显示名称最多 80 个字符。' : '');
    };
    input.addEventListener('input', validate);
  }
  let approved;
  window.addEventListener('submit', e => {
    const form = e.target, submitter = e.submitter;
    if (e.defaultPrevented || form.method !== 'post') return;
    if (form.dataset.submitting) { e.preventDefault(); return; }
    const fields = form.elements;
    const creatingAdmin = byId('new-account-role')?.form === form && fields.role.value === 'admin';
    const impact = creatingAdmin ? '将为 ' + fields.displayName.value + ' (@' + fields.username.value + ') 签发管理员激活码。激活后该账号可管理全站账号、设备、资源与签名。'
      : submitter?.dataset.confirm || form.dataset.confirm;
    if (impact && approved !== form) {
      e.preventDefault();
      if (confirmation.open) return;
      const selected = form.querySelector('select[data-confirm-subject]')?.selectedOptions[0];
      const key = form.querySelector('#trust-revoke-kid')?.selectedOptions[0];
      byId('confirm-impact').textContent = impact + (selected ? '\n所选账号　' + selected.textContent + ' · ' + selected.value : '')
        + (key ? '\n所选密钥　' + key.textContent : '');
      accept.textContent = '确认' + (submitter?.textContent.trim().replace(/^确认/, '') || '变更');
      confirmation.showModal();
      accept.onclick = () => {
        confirmation.close();
        approved = form;
        try { form.requestSubmit(submitter || undefined); } finally { approved = null; }
      };
      return;
    }
    if (fields.type?.value === 'fixed-owner.claim') saveView('claim', { id: fields.operationId.value, host: fields.target.value, owner: fields.accountId.value });
    if (form.getAttribute('action') === '/logout') forgetView();
    // Let module-specific asynchronous handlers cancel the native submission first.
    queueMicrotask(() => {
      if (e.defaultPrevented) return;
      form.dataset.submitting = 'true';
      form.setAttribute('aria-busy', 'true');
      if (submitter) { submitter.setAttribute('aria-disabled', 'true'); submitter.textContent = '正在' + submitter.textContent.trim() + '…'; }
    });
  });
  window.addEventListener('pagehide', () => {
    for (const el of document.querySelectorAll('input[type=password]')) el.value = '';
    for (const row of document.querySelectorAll('.secret-code-row')) row.remove();
  });
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    const original = document.querySelector('form[data-submitting]');
    if (session || original) {
      const { pathname } = location;
      const target = pathname.startsWith('/admin/users/') ? '/console/users'
        : pathname.startsWith('/admin/') ? '/console' : pathname === '/me/profile' || pathname === '/me/password' ? '/me'
          : pathname === '/me/webhooks/save' ? '/me/webhooks' : pathname;
      location.replace(target + (target === pathname ? location.hash : ''));
    }
  });

  const claim = readView('claim');
  const auto = document.querySelector('form[data-auto-submit="owner-member"]');
  if (auto && location.hash === '#auto-member' && claim?.id && claim.id === auto.dataset.autoParent
    && claim.owner === auto.elements.accountId.value && claim.host === auto.elements.target.value) {
    saveView('claim', null);
    history.replaceState(history.state, '', location.pathname);
    auto.requestSubmit();
  }
  for (const el of document.querySelectorAll('[data-poll-op]')) {
    const op = el.dataset.pollOp;
    const line = el.querySelector('[data-poll-status]');
    if (!line || !/^op_[\w-]{22}$/.test(op)) continue;
    let attempts = 0;
    const tick = async () => {
      if (!el.isConnected) return;
      try {
        const res = await fetch('/api/v1/admin/operations/' + op + '/receipt', { redirect:'error', cache:'no-store', signal: AbortSignal.timeout(8000) });
        if (res.status === 403 || res.status === 401) {
          clearRestrictedPage();
          return;
        }
        if (!res.ok) throw Error();
        const result = await res.json();
        if (result.operationId !== op || !Array.isArray(result.deliveries)) throw Error();
        const failed = state => state === 'failed' || state === 'blocked';
        if (failed(result.status) || result.deliveries.some(failed)) {
          line.textContent = '有操作失败或被阻止。请按原号核对每台电脑的结果。';
          return;
        }
        if (result.tracking !== 'recorded' || !result.deliveries.length || [result.status, ...result.deliveries].includes('unknown')) {
          line.textContent = result.tracking === 'restricted' ? '当前权限无法查看投递记录，请核对原操作。'
            : result.tracking === 'historical' ? '缺少历史投递记录，请按原号查询并核对审计。'
            : '结果未知或缺少投递记录，请按原号查询并核对审计。';
          return;
        }
        if (result.status === 'applied' && result.deliveries.every(state => state === 'applied')) {
          line.textContent = '已收到应用回执。请另查实际业务状态。';
          el.classList.remove('is-syncing');
          if (el.dataset.pollReload && !edited && !document.querySelector('dialog[open],form:focus-within,details[open]:focus-within')) {
            const url = new URL(el.dataset.pollReload, location.href);
            if (url.origin !== location.origin) return;
            if (location.hash === '#auto-member' && claim?.id === op && location.pathname.endsWith('/receipt/' + op)) location.reload();
            else {
              if (location.hash.startsWith('#tab-')) url.hash = location.hash;
              location.replace(url);
            }
          }
          return;
        }
        line.textContent = '主操作已受理，仍有回执待确认。';
      } catch { line.textContent = '未读到最新回执，正在重查原操作。'; }
      if (++attempts < 20) setTimeout(tick, 1500);
      else line.textContent = '仍未核实全部回执。请按原号查询，避免重复提交。';
    };
    setTimeout(tick, 1500);
  }
  ${UPGRADE_SCRIPT}
})();`;
