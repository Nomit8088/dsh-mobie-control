// Server-rendered forms also work without script. Keep changed credentials in the original
// document during review, never in the preview response, a URL or browser storage.
export const WEBHOOK_SCRIPT = String.raw `(() => {
  const editor = document.getElementById('wh-editor-form');
  const title = document.getElementById('wh-title');
  const originalTitle = title?.textContent;
  const field = name => editor.elements.namedItem(name);
  if (editor) {
    const refresh = () => {
      document.getElementById('wh-hosts').hidden = field('range').value === 'all';
      document.getElementById('wh-bots').hidden = field('includeBots').value !== 'on';
      document.getElementById('wh-groups').hidden = field('includeGroups').value !== 'on';
      const option = field('channel').selectedOptions[0];
      document.getElementById('wh-hint').textContent = option.dataset.hint;
      const tokenRequired = option.value === 'gotify' && (!field('clearSecret') || field('clearSecret').checked);
      if (tokenRequired || option.value !== option.parentElement.dataset.original) document.getElementById('wh-target').open = true;
      field('secret').required = tokenRequired;
    };
    editor.addEventListener('change', refresh);
    refresh();
  }
  const result = document.getElementById('webhook-result');
  if (result) result.focus();
  else if (/^#wh-(new|edit-)/.test(location.hash)) document.getElementById(location.hash.slice(1))?.focus();

  const back = () => {
    document.getElementById('wh-review').remove();
    editor.hidden = false;
    title.textContent = originalTitle;
    editor.querySelector('button[type=submit]').focus();
  };
  let busy = false;
  document.addEventListener('submit', async e => {
    const form = e.target;
    if (!form.matches('form[data-wh]') || e.defaultPrevented) return;
    e.preventDefault();
    if (busy || form.dataset.locked === 'true') return;
    const preview = form === editor;
    const data = new FormData(form);
    const button = form.querySelector('button[type=submit]');
    const error = form.closest('dialog,article').querySelector('[data-wh-error]');
    error.hidden = true;
    busy = true;
    button.disabled = true;
    form.setAttribute('aria-busy', 'true');
    const fail = (message, lock) => {
      error.querySelector('span').textContent = message;
      error.hidden = false;
      error.focus();
      if (lock) form.dataset.locked = 'true';
    };
    try {
      const response = await fetch(form.action, { method: 'POST', credentials: 'same-origin', redirect: 'error',
        headers: { 'Accept': preview ? 'text/html' : 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(data).toString() });
      if (response.status === 401 || response.status === 403) {
        document.dispatchEvent(new Event('cetus-session-denied'));
        return;
      }
      if (!preview && response.ok) {
        const receipt = await response.json();
        if (!/^\/me\/webhooks\/receipt\/[1-9]\d*#webhook-result$/.test(receipt.location)) throw Error();
        form.dataset.locked = 'true';
        location.assign(receipt.location);
        return;
      }
      const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
      if (!response.ok) {
        const message = doc.querySelector('[data-wh-message]')?.textContent;
        if (response.status >= 500 && !message) throw Error();
        if (response.status === 404 || doc.querySelector('[data-wh-off]')) {
          form.hidden = true;
          if (editor) editor.remove();
        }
        fail(message || '当前身份或表单已失效，请重新读取。', response.status !== 400 && response.status !== 429);
        return;
      }
      const review = doc.getElementById('wh-review');
      if (!preview || !review) throw Error();
      for (const name of ['url', 'secret']) review.elements.namedItem(name).value = data.get(name);
      review.querySelector('[data-reenter]').hidden = true;
      review.querySelector('[data-wh-back]').addEventListener('click', e => { e.preventDefault(); if (!busy) back(); });
      editor.hidden = true;
      editor.after(review);
      title.textContent = '核对通知范围';
      title.focus();
    } catch {
      fail(preview ? '未能读取预览，尚未保存。请检查连接后重新核对。'
        : '操作结果未知。请先重新读取通道和最近记录，避免重复新增、删除或试发。', !preview);
    } finally {
      busy = false;
      form.removeAttribute('aria-busy');
      button.disabled = form.dataset.locked === 'true';
    }
  }, true);
})();`;
