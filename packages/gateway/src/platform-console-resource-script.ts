export const RESOURCE_DRAWER_SCRIPT = `(() => {
  const drawer = document.querySelector('dialog.drawer');
  if (!drawer) return;
  const close = drawer.querySelector('[data-close]');
  if (typeof drawer.showModal === 'function') {
    drawer.removeAttribute('open');
    drawer.showModal();
    drawer.addEventListener('close', () => location.assign(close.href));
  }
  const query = drawer.querySelector('input[type="search"]');
  const accounts = Array.from(drawer.querySelectorAll('[data-account]'));
  query.addEventListener('input', () => {
    const text = query.value.trim().toLocaleLowerCase();
    for (const row of accounts) row.hidden = !row.dataset.account.toLocaleLowerCase().includes(text);
    drawer.querySelector('[data-empty]').hidden = accounts.some(row => !row.hidden);
  });
  drawer.querySelectorAll('[data-cancel]').forEach(button => {
    button.hidden = false;
    button.addEventListener('click', () => {
      const details = button.closest('details');
      details.open = false;
      details.querySelector('summary').focus();
    });
  });
})();`;
