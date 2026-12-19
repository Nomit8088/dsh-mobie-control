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

  // Format UTC ISO <time> tags into local time with relative hints; preserve exact UTC ISO in title.
  const pad2 = n => String(n).padStart(2, '0');
  const formatLocalTime = date => {
    const now = Date.now();
    const diff = now - date.getTime();
    const local = date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate())
      + ' ' + pad2(date.getHours()) + ':' + pad2(date.getMinutes());
    if (diff >= 0 && diff < 60_000) return '刚刚';
    if (diff >= 60_000 && diff < 3_600_000) return Math.floor(diff / 60_000) + ' 分钟前';
    if (diff >= 3_600_000 && diff < 86_400_000) {
      const today = new Date(now);
      if (today.getDate() === date.getDate() && today.getMonth() === date.getMonth()) {
        return '今天 ' + pad2(date.getHours()) + ':' + pad2(date.getMinutes());
      }
    }
    return local;
  };
  for (const el of document.querySelectorAll('time[datetime]')) {
    const iso = el.getAttribute('datetime');
    if (!iso) continue;
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) continue;
    if (!el.getAttribute('title')) el.setAttribute('title', iso);
    el.textContent = formatLocalTime(parsed);
  }

  for (const table of document.querySelectorAll('.bot-catalog table, .trust-dashboard table')) {
    const headers = table.tHead.rows[0].cells;
    for (const row of table.tBodies[0].rows) {
      for (const cell of row.cells) cell.dataset.label = headers[cell.cellIndex].textContent;
    }
    table.classList.add('stackable');
  }

  // Filter tables
  for (const card of document.querySelectorAll('[data-table-filter]')) {
    const tools = card.querySelector('.table-tools');
    const field = tools && tools.querySelector('input');
    const status = tools && tools.querySelector('[role=status]');
    const empty = card.querySelector('.filter-empty');
    if (!tools || !field || !status || !empty) continue;
    const rows = Array.from(card.querySelectorAll('tbody tr'), row => [row, row.textContent.toLowerCase()]);
    const size = Number(card.parentElement.dataset.pageSize) || Infinity;
    let page = 0;
    const previous = document.createElement('button');
    const next = document.createElement('button');
    if (rows.length > size) {
      previous.type = next.type = 'button';
      previous.textContent = '上一页';
      next.textContent = '下一页';
      tools.append(previous, next);
    }
    const filterRows = () => {
      const terms = field.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      let count = 0;
      for (const [row, text] of rows) {
        const match = terms.every(term => text.includes(term));
        row.hidden = !match || Math.floor(count / size) !== page;
        if (match) count++;
      }
      empty.hidden = count !== 0;
      status.textContent = terms.length ? '匹配 ' + count + ' / ' + rows.length + ' 条' : '共 ' + rows.length + ' 条';
      previous.disabled = page === 0;
      next.disabled = (page + 1) * size >= count;
      if (count > size) status.textContent += ' · 第 ' + (page + 1) + ' / ' + Math.ceil(count / size) + ' 页';
    };
    previous.onclick = () => { page--; filterRows(); };
    next.onclick = () => { page++; filterRows(); };
    field.addEventListener('input', () => { page = 0; filterRows(); });
    filterRows();
    tools.hidden = false;
  }

  // Filter generic lists (e.g. audit list, bot grant drawer)
  for (const container of document.querySelectorAll('[data-list-filter]')) {
    const tools = container.querySelector('.table-tools');
    const field = tools && tools.querySelector('input');
    const status = tools && tools.querySelector('[role=status]');
    const empty = container.querySelector('.filter-empty');
    if (!tools || !field) continue;
    const items = Array.from(container.querySelectorAll('li, [data-filter-item]'), el => [el, el.textContent.toLowerCase()]);
    const filterItems = () => {
      const terms = field.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      let count = 0;
      for (const [item, text] of items) {
        item.hidden = !terms.every(term => text.includes(term));
        if (!item.hidden) count++;
      }
      if (empty) empty.hidden = count !== 0;
      if (status) status.textContent = terms.length ? '匹配 ' + count + ' / ' + items.length + ' 条' : '共 ' + items.length + ' 条';
    };
    field.addEventListener('input', filterItems);
    filterItems();
    tools.hidden = false;
  }

  // Progressive 5-tab switcher (e.g. Account Detail page)
  for (const group of document.querySelectorAll('[data-tab-group]')) {
    const buttons = Array.from(group.querySelectorAll('[role=tab][data-tab-target]'));
    const panels = Array.from(group.querySelectorAll('[data-tab-panel]'));
    if (!buttons.length || !panels.length) continue;
    const activate = (target, updateHash) => {
      let matched = false;
      for (const button of buttons) {
        const active = button.getAttribute('data-tab-target') === target;
        if (active) matched = true;
        button.setAttribute('aria-selected', String(active));
      }
      const resolved = matched ? target : buttons[0].getAttribute('data-tab-target');
      if (!matched) buttons[0].setAttribute('aria-selected', 'true');
      for (const panel of panels) {
        panel.hidden = panel.getAttribute('data-tab-panel') !== resolved;
      }
      if (updateHash && history.replaceState) {
        history.replaceState(null, '', '#tab-' + resolved);
      }
    };
    const fromHash = () => {
      const hash = location.hash.slice(1);
      if (hash.startsWith('tab-')) return hash.slice(4);
      if (hash === 'personal-bots') return 'bots';
      if (hash) {
        const anchor = document.getElementById(hash);
        const owner = anchor && anchor.closest('[data-tab-panel]');
        if (owner) return owner.getAttribute('data-tab-panel');
      }
      return buttons[0].getAttribute('data-tab-target');
    };
    for (const button of buttons) {
      button.addEventListener('click', () => activate(button.getAttribute('data-tab-target'), true));
    }
    window.addEventListener('hashchange', () => activate(fromHash(), false));
    activate(fromHash(), false);
  }

  // Auto-open <details id="name-editor"> when navigated with #name-editor
  const openTargetedDetails = () => {
    if (!location.hash) return;
    const target = document.getElementById(location.hash.slice(1));
    if (target && target.tagName === 'DETAILS') {
      target.open = true;
      const input = target.querySelector('input:not([type=hidden])');
      if (input) input.focus();
    }
  };
  openTargetedDetails();
  window.addEventListener('hashchange', openTargetedDetails);

  // Native <dialog class="drawer" data-drawer-dialog> modal enhancement
  for (const drawer of document.querySelectorAll('dialog.drawer[data-drawer-dialog]')) {
    const closeLink = drawer.querySelector('[data-close]');
    if (typeof drawer.showModal === 'function') {
      drawer.removeAttribute('open');
      drawer.showModal();
      drawer.addEventListener('close', () => {
        if (closeLink && closeLink.href) location.assign(closeLink.href);
      });
    }
  }

  // Audit quick object picker
  for (const picker of document.querySelectorAll('[data-audit-picker]')) {
    const inputId = picker.getAttribute('data-audit-picker');
    const input = inputId && document.getElementById(inputId);
    if (!input) continue;
    picker.addEventListener('change', () => {
      if (!picker.value) return;
      input.value = picker.value;
      const parentForm = input.closest('form');
      if (parentForm) parentForm.submit();
    });
  }

  // Release draft product-aware form fields + structured artifact serializer
  for (const draftForm of document.querySelectorAll('[data-release-draft-form]')) {
    const productSelect = draftForm.querySelector('select[name=product]');
    const syncProductFields = () => {
      const product = productSelect ? productSelect.value : 'app';
      for (const el of draftForm.querySelectorAll('[data-for-product]')) {
        const allowed = (el.getAttribute('data-for-product') || '').split(',');
        el.hidden = !allowed.includes(product);
      }
    };
    if (productSelect) {
      productSelect.addEventListener('change', syncProductFields);
      syncProductFields();
    }
    const targetField = draftForm.querySelector('[data-art-target]');
    const refField = draftForm.querySelector('[data-art-ref]');
    const shaField = draftForm.querySelector('[data-art-sha]');
    const sizeField = draftForm.querySelector('[data-art-size]');
    const rawArtifacts = draftForm.querySelector('textarea[name=artifacts]');
    if (targetField && refField && rawArtifacts) {
      draftForm.addEventListener('submit', () => {
        const product = productSelect ? productSelect.value : 'app';
        if (product === 'app' || rawArtifacts.value.trim()) return;
        const target = targetField.value.trim();
        const reference = refField.value.trim();
        if (!target || !reference) return;
        const entry = { target, kind: product === 'gateway' ? 'image' : 'package', reference };
        if (shaField && shaField.value.trim()) entry.sha256 = shaField.value.trim();
        if (sizeField && sizeField.value.trim()) entry.sizeBytes = Number(sizeField.value.trim());
        rawArtifacts.value = JSON.stringify([entry]);
      });
    }
  }

  // Live auto-poller for pending Bridge control operations
  const pollEl = document.querySelector('[data-poll-op]');
  if (pollEl) {
    const opId = pollEl.getAttribute('data-poll-op');
    const reloadUrl = pollEl.getAttribute('data-poll-reload') || location.href;
    const statusSlot = pollEl.querySelector('[data-poll-status]');
    let attempts = 0;
    const tick = async () => {
      if (!opId || attempts >= 24) return;
      attempts += 1;
      try {
        const res = await fetch('/api/v1/admin/operations/' + encodeURIComponent(opId), {
          credentials: 'same-origin', headers: { Accept: 'application/json' },
        });
        if (!res.ok) return;
        const op = await res.json();
        if (op && !['submitted', 'pending_sync', 'applying'].includes(op.status)) {
          if (statusSlot) statusSlot.textContent = op.status === 'applied' ? '已生效，正在刷新…' : '已收到回执，正在刷新…';
          location.assign(reloadUrl);
          return;
        }
      } catch { /* retry on transient network error */ }
      setTimeout(tick, 1500);
    };
    setTimeout(tick, 1500);
  }

  // Wizard step continuation: after fixed-owner claim settles via #auto-member, submit owner member activation once
  if (location.hash === '#auto-member') {
    const autoForm = document.querySelector('form[data-auto-submit="owner-member"]');
    if (autoForm) {
      if (history.replaceState) history.replaceState(null, '', location.pathname);
      autoForm.submit();
    }
  }

  // Account Bot policy form: switch node model pool and keep defaultModel options synced
  for (const policyForm of document.querySelectorAll('[data-bot-policy-form]')) {
    const nodeSelect = policyForm.querySelector('select[name=nodeId]');
    const defaultSelect = policyForm.querySelector('select[name=defaultModel]');
    const modelGroups = Array.from(policyForm.querySelectorAll('[data-node-models]'));
    const capHints = Array.from(policyForm.querySelectorAll('[data-node-cap-hint]'));
    const computerCard = policyForm.querySelector('[data-computer-perm-card]');
    const computerNodes = computerCard
      ? new Set((computerCard.getAttribute('data-computer-nodes') || '').split(',').filter(Boolean))
      : null;
    const syncDefaultModels = () => {
      if (!defaultSelect) return;
      const activeNode = nodeSelect ? nodeSelect.value : '';
      const activeGroup = modelGroups.find(g => g.getAttribute('data-node-models') === activeNode) || modelGroups[0];
      const currentValue = defaultSelect.value;
      const checked = activeGroup
        ? Array.from(activeGroup.querySelectorAll('input[type=checkbox]:checked')).map(cb => ({
            id: cb.value,
            label: cb.getAttribute('data-model-label') || cb.value,
          }))
        : [];
      defaultSelect.replaceChildren();
      const autoOpt = document.createElement('option');
      autoOpt.value = '';
      autoOpt.textContent = '自动（使用第一个已分配模型）';
      defaultSelect.append(autoOpt);
      let matched = false;
      for (const item of checked) {
        const opt = document.createElement('option');
        opt.value = item.id;
        opt.textContent = item.label;
        if (item.id === currentValue) { opt.selected = true; matched = true; }
        defaultSelect.append(opt);
      }
      if (!matched) defaultSelect.value = '';
    };
    const syncNode = () => {
      const activeNode = nodeSelect ? nodeSelect.value : '';
      for (const group of modelGroups) {
        const active = group.getAttribute('data-node-models') === activeNode;
        group.hidden = !active;
        for (const cb of group.querySelectorAll('input[type=checkbox]')) {
          cb.disabled = !active;
        }
      }
      for (const hint of capHints) {
        hint.hidden = hint.getAttribute('data-node-cap-hint') !== activeNode;
      }
      if (computerCard && computerNodes) {
        const supported = computerNodes.has(activeNode);
        computerCard.hidden = !supported;
        const cb = computerCard.querySelector('input[type=checkbox]');
        if (cb) {
          cb.disabled = !supported;
          if (!supported) cb.checked = false;
        }
      }
      syncDefaultModels();
    };
    if (nodeSelect) nodeSelect.addEventListener('change', syncNode);
    for (const group of modelGroups) {
      group.addEventListener('change', event => {
        if (event.target && event.target.type === 'checkbox') syncDefaultModels();
      });
      const allBtn = group.querySelector('[data-select-all-models]');
      const clearBtn = group.querySelector('[data-clear-all-models]');
      if (allBtn) {
        allBtn.hidden = false;
        allBtn.addEventListener('click', () => {
          for (const cb of group.querySelectorAll('input[type=checkbox]:not(:disabled)')) cb.checked = true;
          syncDefaultModels();
        });
      }
      if (clearBtn) {
        clearBtn.hidden = false;
        clearBtn.addEventListener('click', () => {
          for (const cb of group.querySelectorAll('input[type=checkbox]:not(:disabled)')) cb.checked = false;
          syncDefaultModels();
        });
      }
    }
    syncNode();
  }
})();`;
