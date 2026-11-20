// The complete table remains available if JavaScript is disabled.
export const CONSOLE_FILTER_SCRIPT = `
for (const card of document.querySelectorAll('[data-table-filter]')) {
  const tools = card.querySelector('.table-tools');
  const field = tools.querySelector('input');
  const status = tools.querySelector('[role=status]');
  const empty = card.querySelector('.filter-empty');
  const rows = Array.from(card.querySelectorAll('tbody tr'), row => [row, row.textContent.toLowerCase()]);
  function filterRows() {
    const terms = field.value.trim().toLowerCase().split(/\\s+/).filter(Boolean);
    let count = 0;
    for (const [row, text] of rows) {
      row.hidden = !terms.every(term => text.includes(term));
      if (!row.hidden) count++;
    }
    empty.hidden = count !== 0;
    status.textContent = terms.length ? '匹配 ' + count + ' / ' + rows.length + ' 条' : '共 ' + rows.length + ' 条';
  }
  field.addEventListener('input', filterRows);
  filterRows();
  tools.hidden = false;
}
`;
