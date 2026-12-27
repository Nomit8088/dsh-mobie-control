// The shared drawer enhancement moves each disclosure's original children into a dialog.
export const UPGRADE_SCRIPT = String.raw `(() => {
  const center = document.getElementById('bot-upgrades');
  if (!center) return;
  const api = '/api/v1/admin/upgrades/';
  const valid = id => /^uop_[\w-]{22}$/.test(id);
  const panels = new Map();
  const busy = new Set();
  const buttons = (scope, disabled) => {
    for (const button of scope.querySelectorAll('form[data-upgrade] button[type=submit]')) button.disabled = disabled;
  };
  const eventLine = event => {
    const li = document.createElement('li');
    li.textContent = ['#' + event.seq, new Date(event.at).toISOString(), event.phase, event.actor, event.errorCode, event.detail].filter(Boolean).join(' · ');
    return li;
  };
  async function detail(id) {
    const response = await fetch(api + encodeURIComponent(id), { mode: 'same-origin', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(12000) });
    if (response.status === 401 || response.status === 403) clearRestrictedPage();
    if (!response.ok) throw new Error();
    const op = await response.json();
    if (op.operationId !== id || !Array.isArray(op.events)) throw new Error();
    return op;
  }
  for (const panel of center.querySelectorAll('details[data-operation]')) {
    const dialog = document.getElementById(panel.querySelector('summary').getAttribute('aria-controls')) || panel;
    const timeline = dialog.querySelector('ol');
    const status = dialog.querySelector('[data-timeline-status]');
    panels.set(dialog, panel);
    let generation = 0;
    const load = async () => {
      const current = ++generation;
      buttons(dialog, true);
      if (!dialog.open || busy.has(dialog)) return;
      timeline.replaceChildren();
      status.textContent = '正在核对原操作与事件…';
      try {
        const op = await detail(panel.id);
        if (current !== generation || !dialog.open) return;
        if (op.targetId !== panel.dataset.target) throw new Error();
        for (const event of op.events) timeline.append(eventLine(event));
        if (op.phase !== panel.dataset.operation || op.updatedAt !== Number(panel.dataset.updated) || String(op.intentDelivered) !== panel.dataset.delivered) {
          status.textContent = '状态已变更为 ' + op.phase + '，请刷新原操作。';
          return;
        }
        if (op.phase === 'unknown' && (!op.node?.authorized || op.node.nodeId !== op.targetId || !op.node.observation?.actualReference
          || !op.node.version || op.node.observedAt <= op.updatedAt || op.node.version !== panel.dataset.observedVersion
          || op.node.observation.actualReference !== panel.dataset.observedReference)) {
          status.textContent = '转未知后的观测缺失或已改变。保留目标锁，请刷新原操作。';
          return;
        }
        status.textContent = op.events.length ? '' : '暂无事件。';
        buttons(dialog, false);
      } catch {
        if (current === generation) status.textContent = '读取事件失败，请刷新原操作，核对前暂停提交。';
      }
    };
    dialog.addEventListener('toggle', load);
    dialog.addEventListener('close', () => { generation++; buttons(dialog, true); });
    load();
  }
  for (const form of document.querySelectorAll('form[data-upgrade]')) {
    const scope = form.closest('dialog,details[data-operation]') || form;
    const owner = panels.get(scope);
    const button = form.querySelector('button[type=submit]');
    const status = form.querySelector('[role=status]');
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (button.disabled || busy.has(scope)) return;
      busy.add(scope);
      buttons(scope, true);
      status.textContent = '正在提交…';
      const fields = Object.fromEntries(new FormData(form));
      const password = form.querySelector('input[type=password]');
      if (password) password.value = '';
      try {
        const response = await fetch(form.action, {
          method: 'POST', redirect: 'error', mode: 'same-origin', signal: AbortSignal.timeout(30000),
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': center.dataset.requestToken },
          // The API requires canonical order. All upgrade form values are strings.
          body: JSON.stringify(fields, Object.keys(fields).sort()),
        });
        if (response.status === 401 || response.status === 403) { clearRestrictedPage(); return; }
        const result = await response.json();
        if (response.status >= 500) throw new Error();
        if (!response.ok) {
          const denied = response.status === 409;
          status.textContent = '请求被拒绝（' + (result.error || response.status) + '）。请刷新并核对状态。';
          if (!denied) { busy.delete(scope); buttons(scope, false); }
          return;
        }
        const original = owner?.id || fields.operationId;
        const target = owner?.dataset.target || fields.targetId;
        if (fields.agentId) {
          if (result.agentId !== fields.agentId || result.nodeId !== fields.nodeId || result.fingerprint !== fields.fingerprint) throw new Error();
        } else if (!valid(result.operationId) || (original && result.operationId !== original) || result.targetId !== target
          || (fields.releaseId && fields.releaseId !== result.releaseId)) throw new Error();
        if (scope.tagName === 'DIALOG' && !scope.open) {
          status.textContent = '已收到回执，请刷新并核对 ' + (result.operationId || result.agentId);
          return;
        }
        history.replaceState(null, '', '#' + (result.operationId || 'agent-' + fields.agentId));
        location.reload();
      } catch {
        status.textContent = '无法确认提交结果。请刷新核对原操作和目标锁，避免重复提交。';
      }
    });
    if (!owner) button.disabled = false;
  }
  for (const link of document.querySelectorAll('[data-refresh-upgrade]')) link.addEventListener('click', event => {
    event.preventDefault();
    history.replaceState(null, '', link.hash || location.hash || '#tab-bot');
    location.reload();
  });
  const lookup = center.querySelector('[data-upgrade-lookup]');
  const archive = center.querySelector('[data-upgrade-archive]');
  const input = lookup.querySelector('input');
  const message = lookup.querySelector('[role=status]');
  let search = 0;
  async function find(id) {
    const current = ++search;
    archive.hidden = true;
    archive.replaceChildren();
    message.textContent = '';
    if (!valid(id)) { message.textContent = '请填写 uop_ 开头的完整升级 ID。'; return; }
    const existing = document.getElementById(id);
    if (existing) { existing.querySelector('summary').click(); return; }
    center.querySelector('[data-tab-target=history]').click();
    history.replaceState(null, '', '#' + id);
    message.textContent = '正在查询原操作…';
    try {
      const op = await detail(id);
      if (search !== current || location.hash !== '#' + id) return;
      const heading = document.createElement('h3');
      heading.textContent = '原操作 · ' + id + ' · ' + op.phase;
      const dl = document.createElement('dl');
      const fields = [['节点', op.targetId], ['代理', op.executorId], ['发起人', op.actor], ['原版本', op.currentVersion], ['目标版本', op.targetVersion],
        ['目标 OCI',op.targetReference], ['恢复点',op.rollbackReference], ['回报版本',op.actualVersion], ['回报 OCI',op.actualReference],
        ['回报 JS',op.actualBuildReference], ['原因',op.errorCode], ['结案人',op.resolvedBy], ['现场版本',op.observedVersion],
        ['现场 JS',op.observedReference], ['说明',op.resolutionNote], ['证据摘要',op.evidenceDigest]];
      for (const [label, value] of fields) {
        if (value == null) continue;
        const dt = document.createElement('dt'), dd = document.createElement('dd');
        dt.textContent = label;
        dd.textContent = value;
        dl.append(dt, dd);
      }
      const list = document.createElement('ol');
      for (const event of op.events) list.append(eventLine(event));
      const audit = document.createElement('a');
      audit.href = '/console/audit/' + id;
      audit.textContent = '查看审计事件';
      archive.append(heading, dl, list, audit);
      archive.hidden = false;
      message.textContent = '只读账本与事件时间线';
    } catch {
      if (search === current) message.textContent = '未取得原升级记录，请核对编号、权限和连接，勿重复发起。';
    }
  }
  lookup.hidden = false;
  lookup.querySelector('button').onclick = () => find(input.value.trim());
  input.addEventListener('keydown', event => { if (event.key === 'Enter') find(input.value.trim()); });
  const fromHash = () => {
    const id = location.hash.slice(1);
    if (valid(id) && !document.getElementById(id)) { input.value = id; find(id); }
  };
  window.addEventListener('hashchange', fromHash);
  fromHash();
})();`;
