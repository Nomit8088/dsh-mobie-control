// Progressive enhancements for the Gateway Web console (strict CSP hash compliant, zero inline handlers).
export const CONSOLE_UI_SCRIPT = String.raw `(() => {
  'use strict';
  const root = document.documentElement;
  const themeKey = 'cetus-gateway-theme';
  const stored = (() => { try { return localStorage.getItem(themeKey); } catch { return null; } })();
  if (stored === 'light' || stored === 'dark') root.dataset.theme = stored;

  const isDark = () => root.dataset.theme === 'dark'
    || (!root.dataset.theme && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);

  const themeBtn = document.getElementById('console-theme-toggle');
  const syncThemeBtn = () => {
    if (!themeBtn) return;
    const dark = isDark();
    themeBtn.setAttribute('aria-pressed', String(dark));
    themeBtn.textContent = dark ? '浅色' : '深色';
    themeBtn.title = dark ? '切换为浅色模式' : '切换为深色模式';
  };
  if (themeBtn) {
    themeBtn.hidden = false;
    syncThemeBtn();
    themeBtn.addEventListener('click', () => {
      const next = isDark() ? 'light' : 'dark';
      root.dataset.theme = next;
      try { localStorage.setItem(themeKey, next); } catch { /* ignore storage restrictions */ }
      syncThemeBtn();
    });
  }

  const navDrawer = document.getElementById('console-nav-drawer');
  const navOpen = document.getElementById('console-nav-open');
  const navClose = document.getElementById('console-nav-close');
  if (navDrawer && navOpen && typeof navDrawer.showModal === 'function') {
    navOpen.addEventListener('click', () => navDrawer.showModal());
    if (navClose) navClose.addEventListener('click', () => navDrawer.close());
    navDrawer.addEventListener('click', event => {
      if (event.target === navDrawer) navDrawer.close();
    });
  }

  let toastTimer;
  const showToast = message => {
    let toast = document.getElementById('console-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'console-toast';
      toast.className = 'toast';
      toast.setAttribute('role', 'status');
      toast.setAttribute('aria-live', 'polite');
      document.body.append(toast);
    }
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 2200);
  };

  for (const button of document.querySelectorAll('[data-copy]')) {
    button.hidden = false;
    button.addEventListener('click', async () => {
      const text = button.getAttribute('data-copy') || '';
      const label = button.getAttribute('data-copy-label') || '已复制';
      try {
        await navigator.clipboard.writeText(text);
        showToast(label);
      } catch {
        showToast('复制失败，请手动选中复制');
      }
    });
  }

  for (const card of document.querySelectorAll('[data-table-filter]')) {
    const tools = card.querySelector('.table-tools');
    const field = tools && tools.querySelector('input');
    const status = tools && tools.querySelector('[role=status]');
    const empty = card.querySelector('.filter-empty');
    if (!tools || !field || !status || !empty) continue;
    const rows = Array.from(card.querySelectorAll('tbody tr'), row => [row, row.textContent.toLowerCase()]);
    const filterRows = () => {
      const terms = field.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      let count = 0;
      for (const [row, text] of rows) {
        row.hidden = !terms.every(term => text.includes(term));
        if (!row.hidden) count++;
      }
      empty.hidden = count !== 0;
      status.textContent = terms.length ? '匹配 ' + count + ' / ' + rows.length + ' 条' : '共 ' + rows.length + ' 条';
    };
    field.addEventListener('input', filterRows);
    filterRows();
    tools.hidden = false;
  }
})();`;
