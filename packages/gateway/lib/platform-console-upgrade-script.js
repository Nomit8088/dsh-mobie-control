// Part of the existing CSP-hashed console script. Only the operation ID survives a refresh.
export const UPGRADE_SCRIPT = String.raw `(() => {
  const center = document.getElementById('bot-upgrades');
  if (!center) return;
  for (const form of center.querySelectorAll('form[data-upgrade]')) {
    const button = form.querySelector('button');
    const status = form.querySelector('[role=status]');
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (button.disabled) return;
      button.disabled = true;
      status.textContent = '正在提交…';
      const fields = Object.fromEntries(new FormData(form));
      const password = form.querySelector('input[type=password]');
      if (password) password.value = '';
      try {
        const response = await fetch(form.action, {
          method: 'POST', redirect: 'error', mode: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': center.dataset.requestToken },
          // All upgrade form values are strings. The API requires canonical key order.
          body: JSON.stringify(fields, Object.keys(fields).sort()),
        });
        const result = await response.json();
        if (response.status >= 500) throw new Error();
        if (!response.ok) {
          status.textContent = '请求被拒绝（' + (result.error || response.status) + '）。请刷新并核对状态。';
          button.disabled = false;
          return;
        }
        if (result.operationId && !/^uop_[\w-]+$/.test(result.operationId)) throw new Error();
        history.replaceState(null, '', '#' + (result.operationId || 'bot-agents'));
        location.reload();
      } catch {
        status.textContent = '无法确认提交结果。请刷新核对账本，避免重复提交。';
      }
    });
    button.disabled = false;
  }
  for (const panel of center.querySelectorAll('details[data-operation]')) {
    const timeline = panel.querySelector('ol');
    const status = panel.querySelector('[data-timeline-status]');
    const load = async () => {
      if (!panel.open || timeline.childElementCount || timeline.hasAttribute('aria-busy')) return;
      timeline.setAttribute('aria-busy', 'true');
      status.textContent = '正在读取事件…';
      try {
        const response = await fetch('/api/v1/admin/upgrades/' + encodeURIComponent(panel.id), { redirect: 'error' });
        if (!response.ok) throw new Error();
        const op = await response.json();
        if (op.operationId !== panel.id) throw new Error();
        for (const event of op.events) {
          const li = document.createElement('li');
          li.textContent = ['#' + event.seq, new Date(event.at).toLocaleString(), event.phase, event.actor, event.errorCode, event.detail].filter(Boolean).join(' · ');
          timeline.append(li);
        }
        status.textContent = op.events.length ? '' : '暂无事件。';
        if (op.phase !== panel.dataset.operation) {
          status.textContent = '状态已变更为 ' + op.phase + '，请刷新后再操作。';
          for (const button of panel.querySelectorAll('button')) button.disabled = true;
        }
      } catch {
        status.textContent = '读取事件失败，请刷新重试。';
      } finally {
        timeline.removeAttribute('aria-busy');
      }
    };
    panel.addEventListener('toggle', load);
    if (location.hash === '#' + panel.id) panel.open = true;
    load();
  }
})();`;
