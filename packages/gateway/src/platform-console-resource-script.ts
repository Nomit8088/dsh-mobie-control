export const NAS_DIRECTORY_SCRIPT = `(() => {
  const index = document.getElementById('nas-index');
  const create = document.getElementById('create-nas');
  if (create.querySelector('[aria-haspopup=dialog]')) create.hidden = true;
  const panels = Array.from(document.querySelectorAll('[data-nas-directory]'));
  for (const refresh of document.querySelectorAll('[data-nas-directory] [data-refresh]')) {
    refresh.onclick = event => {
      if (location.pathname !== refresh.pathname || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      location.reload();
    };
  }
  const show = () => {
    const target = document.getElementById(location.hash.slice(1)) || document.querySelector('[data-nas-error]');
    const panel = target?.closest('[data-nas-directory]');
    index.hidden = !!panel;
    for (const item of panels) item.hidden = item !== panel;
    if (!panel) {
      if (target === index) index.focus();
      return;
    }
    const tab = target.dataset.nasTab || 'overview';
    panel.querySelector('[data-refresh]').hash = target.id;
    for (const a of panel.querySelectorAll('nav a')) {
      if (a.hash === '#' + target.id) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
    panel.querySelector('[data-paths]').hidden = tab === 'grants' || tab === 'check';
    panel.querySelector('[data-grants]').hidden = tab === 'paths';
    for (const state of panel.querySelectorAll('[data-check-state]')) state.hidden = tab !== 'check';
    for (const field of panel.querySelectorAll('[name=returnTo]')) field.value = '/console/nas#' + target.id;
    if (!panel.hasAttribute('data-nas-error')) panel.focus();
  };
  window.addEventListener('hashchange', show);
  show();
})();`;

export const RESOURCE_DRAWER_SCRIPT = `(() => {
  const drawer = document.querySelector('dialog[aria-labelledby="resource-title"]');
  const anchor = location.hash.slice(1);
  if (!drawer) {
    if (anchor.startsWith('res_')) document.getElementById(anchor)?.focus();
    return;
  }
  const close = drawer.querySelector('[data-close]');
  if (typeof drawer.showModal === 'function') {
    drawer.removeAttribute('open');
    drawer.showModal();
    drawer.addEventListener('close', () => location.assign(close.href));
  }
  const query = drawer.querySelector('input[type="search"]');
  if (!query) return;
  const accounts = Array.from(drawer.querySelectorAll('[data-account]'));
  const filter = () => {
    const text = query.value.trim().toLocaleLowerCase();
    for (const row of accounts) row.hidden = !row.dataset.account.toLocaleLowerCase().includes(text);
    drawer.querySelector('[data-empty]').hidden = accounts.some(row => !row.hidden);
  };
  query.addEventListener('input', filter);
  if (accounts.some(row => row.dataset.accountId === anchor)) {
    query.value = anchor;
    filter();
    const source = drawer.querySelector('[data-source-account]');
    source.append('已按来源账号筛选，清空可查看其他账号。');
    const back = document.createElement('a');
    back.href = '/console/users/' + anchor + '#tab-resources';
    back.textContent = '返回账号资源页';
    source.append(back);
  }
  drawer.querySelectorAll('[data-cancel]').forEach(button => {
    button.hidden = false;
    button.addEventListener('click', () => {
      const details = button.closest('details');
      details.open = false;
      details.querySelector('summary').focus();
    });
  });
})();`;
