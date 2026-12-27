// Included in the CSP-hashed UI script. Search terms stay in this tab and are scoped to the login.
export const CONSOLE_FILTER_SCRIPT = String.raw `
  function prepareTable(table) {
    const headers = table.tHead?.rows[0]?.cells;
    if (!headers?.length) return;
    for (const body of table.tBodies) {
      for (const row of body.rows) for (const cell of row.cells) {
        if (!cell.hasAttribute('data-label')) cell.dataset.label = headers[cell.cellIndex]?.textContent.trim() || '';
      }
    }
    table.classList.add('stackable');
  }
  for (const table of document.querySelectorAll('main table')) prepareTable(table);
  // Skill and environment results arrive after initial rendering.
  const observer = new MutationObserver(records => {
    const tables = new Set();
    for (const change of records) for (const node of change.addedNodes) {
      if (node.nodeType !== 1) continue;
      if (node.matches('table,thead,tbody,tr,td')) tables.add(node.closest('table'));
      for (const table of node.querySelectorAll('table')) tables.add(table);
    }
    for (const table of tables) if (table) prepareTable(table);
  });
  observer.observe(document.getElementById('main'), { childList: true, subtree: true });

  for (const card of document.querySelectorAll('[data-table-filter], [data-list-filter]')) {
    const tools = card.querySelector('.table-tools');
    const field = tools?.querySelector('input');
    if (!field) continue;
    const status = tools.querySelector('[role=status]');
    const empty = card.querySelector('.filter-empty');
    const parent = card.parentElement.dataset;
    const selector = card.hasAttribute('data-table-filter') ? '.frame > table > tbody > tr' : 'li, [data-filter-item]';
    const rows = Array.from(card.querySelectorAll(selector), row => [row, row.textContent.toLowerCase()]);
    const size = Number(parent.pageSize) || Infinity;
    const key = parent.filterKey && 'filter-' + parent.filterKey;
    const saved = key && readView(key);
    if (saved && typeof saved.term === 'string') field.value = saved.term;
    if (empty && parent.filterEmpty) empty.textContent = parent.filterEmpty;
    let page = Number.isSafeInteger(saved?.page) && saved.page > 0 ? saved.page : 0;
    const previous = document.createElement('button');
    const next = document.createElement('button');
    if (rows.length > size) {
      previous.type = next.type = 'button';
      previous.textContent = '上一页';
      next.textContent = '下一页';
      tools.append(previous, next);
    }
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'button-quiet';
    clear.textContent = '清空筛选';
    tools.append(clear);
    const filterRows = () => {
      const terms = field.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const matches = rows.filter(([, text]) => terms.every(term => text.includes(term)));
      const count = matches.length;
      const pages = Math.max(1, Math.ceil(count / size));
      page = Math.min(pages - 1, page);
      const visible = new Set(size === Infinity ? matches : matches.slice(page * size, (page + 1) * size));
      for (const row of rows) row[0].hidden = !visible.has(row);
      if (empty) empty.hidden = count !== 0;
      if (status) status.textContent = (terms.length ? '匹配 ' + count + ' / ' : '共 ') + rows.length + ' 条'
        + (pages > 1 ? ' · 第 ' + (page + 1) + ' / ' + pages + ' 页' : '');
      previous.disabled = page === 0;
      next.disabled = page + 1 >= pages;
      clear.hidden = !field.value;
      if (key) saveView(key, field.value || page ? { term: field.value.slice(0, 512), page } : null);
    };
    previous.onclick = () => { page--; filterRows(); if (previous.disabled) next.focus(); };
    next.onclick = () => { page++; filterRows(); if (next.disabled) previous.focus(); };
    clear.onclick = () => { field.value = ''; page = 0; filterRows(); field.focus(); };
    field.addEventListener('input', () => { page = 0; filterRows(); });
    filterRows();
    tools.hidden = false;
  }

  for (const [index, group] of Array.from(document.querySelectorAll('[data-tab-group]')).entries()) {
    const owned = selector => [...group.querySelectorAll(selector)].filter(el => el.closest('[data-tab-group]') === group);
    const buttons = owned('[role=tab][data-tab-target]');
    const panels = owned('[data-tab-panel]');
    if (!buttons.length || !panels.length) continue;
    const activate = (target, updateHash) => {
      const selected = buttons.find(b => b.dataset.tabTarget === target) || buttons[0];
      for (const button of buttons) {
        button.setAttribute('aria-selected', String(button === selected));
        button.tabIndex = button === selected ? 0 : -1;
      }
      for (const panel of panels) panel.hidden = panel.dataset.tabPanel !== selected.dataset.tabTarget;
      if (updateHash) history.replaceState(history.state, '', '#tab-' + selected.dataset.tabTarget);
    };
    const fromHash = () => {
      const hash = location.hash.slice(1);
      if (hash.startsWith('tab-')) return hash.slice(4);
      if (hash === 'personal-bots') return 'bots';
      const target = document.getElementById(hash) || group.querySelector('[role=alert][autofocus]');
      return target?.closest('[data-tab-panel]')?.dataset.tabPanel || buttons.find(b => b.getAttribute('aria-selected') === 'true')?.dataset.tabTarget;
    };
    for (const [i, button] of buttons.entries()) {
      const panel = panels.find(el => el.dataset.tabPanel === button.dataset.tabTarget);
      if (!panel) continue;
      button.id ||= 'tab-button-' + index + '-' + i;
      panel.id ||= 'tab-panel-' + index + '-' + i;
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-labelledby', button.id);
      panel.tabIndex = 0;
      button.setAttribute('aria-controls', panel.id);
      button.addEventListener('click', () => activate(button.dataset.tabTarget, true));
      button.addEventListener('keydown', event => {
        const n = buttons.length;
        const dest = { ArrowLeft: (i+n-1)%n, ArrowRight: (i+1)%n, Home: 0, End: n-1 }[event.key];
        if (typeof dest !== 'number') return;
        event.preventDefault();
        buttons[dest].focus();
      });
    }
    window.addEventListener('hashchange', () => activate(fromHash(), false));
    activate(fromHash(), false);
  }`;
