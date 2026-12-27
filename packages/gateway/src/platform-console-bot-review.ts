import { BOT_LOCAL_REVIEW_TTL_MS } from '@dsh-mobile/protocol';
import { escape } from './platform-console.ts';

export function botReviewDrawer(csrf: string): string {
  return `<dialog id="bot-review" class="drawer" aria-labelledby="review-title" data-csrf="${escape(csrf)}">
    <div class="drawer-head"><h2 id="review-title">独立本地审核</h2>
      <button type="button" id="review-close" class="button-quiet" autofocus>关闭</button></div>
    <p class="drawer-header-meta" id="review-node"></p>
    <div class="actions">
      <button type="button" id="review-refresh">刷新状态</button>
      <button type="button" id="review-probe" disabled>测试连通性</button>
    </div>
    <p id="review-message" role="status" class="notice" hidden></p>
    <div id="review-content" hidden>
      <div class="status-group"><span id="review-health"></span><span id="review-sync"></span></div>
      <p id="review-availability"></p>
      <dl>
        <dt>审核修订</dt><dd id="review-revisions"></dd>
        <dt>节点策略修订</dt><dd id="review-policy"></dd>
        <dt>审批执行策略（只读）</dt><dd id="review-stage"></dd>
        <dt>最近探测</dt><dd><span id="review-sample"></span><br><small id="review-expiry"></small></dd>
      </dl>
      <details class="fold"><summary>模型与用量诊断</summary>
        <p>连通性测试只等新报告，不触发推理。报告有效期 ${BOT_LOCAL_REVIEW_TTL_MS / 1000} 秒。</p>
        <dl><dt>报告接收时间</dt><dd id="review-received"></dd>
          <dt>引擎与探测耗时</dt><dd id="review-engine"></dd>
          <dt>本次进程用量</dt><dd id="review-stats"></dd>
          <dt>上次上报的模型</dt><dd id="review-models"></dd>
        </dl>
        <a id="review-audit">查看此节点的审计记录</a>
      </details>
      <label class="check-card"><input type="checkbox" id="review-enabled">启用本地审核</label>
      <label for="review-model">默认审核模型</label><select id="review-model"></select>
      <fieldset class="bot-fieldset"><legend>审核授权账号</legend>
        <small>仅限启用此节点 Bot 策略、拥有电脑权限的有效管理员。实际可用性还需宿主确认。</small><div id="review-accounts"></div>
      </fieldset>
      <details class="fold"><summary>审批范围与个人选择</summary>
        <p>服务安装、驻留和执行级别由宿主配置。临时关闭保留模型、名单与个人偏好，不卸载组件。移除授权后需本人重新确认偏好。</p>
        <p>App 默认逐次确认。本人可选择节点默认、当前 Bot 模型或已获授权的聊天模型。独立审核不可用时转人工。</p>
        <p>任务信任由本人在 App 授予或撤销，仅限原任务、范围和有效期内的后续低风险操作。当前卡片和敏感动作仍需人工处理。断线后请先重读原回合，分别核对建议、决定和执行结果。</p>
      </details>
      <p id="review-hint" class="muted" aria-live="polite"></p>
      <button type="button" class="button-primary" id="review-save" disabled>保存审核设置</button>
    </div>
  </dialog>
  <dialog id="review-confirm" class="compact-dialog" aria-labelledby="review-confirm-title" aria-describedby="review-impact">
    <h2 id="review-confirm-title">核对审核变更</h2><p id="review-impact"></p>
    <div class="actions"><button type="button" data-dialog-close autofocus>取消</button><button type="button" class="button-danger" id="review-apply">确认</button></div>
  </dialog>`;
}

export const BOT_REVIEW_SCRIPT = String.raw`(() => {
  const scope = document.querySelector('[data-bot-scope]');
  if (scope) {
    scope.parentElement.hidden = false;
    scope.onchange = () => location.assign(scope.value);
  }
  const drawer = document.getElementById('bot-review');
  if (!drawer) return;
  const field = name => document.getElementById('review-' + name);
  const content = field('content'), message = field('message'), refresh = field('refresh'), probe = field('probe');
  const enabled = field('enabled'), model = field('model'), accounts = field('accounts'), save = field('save');
  const stamp = time => time == null ? '尚无报告' : new Date(time).toLocaleString('zh-CN', { timeZoneName: 'short' });
  const errors = {
    'revision/conflict': '审核修订冲突，请核对最新设置后重新操作。',
    'request/invalid': '模型或设置无效，请核对后重新选择。',
    'permission/denied': '权限不足，请核对管理权限和账号的电脑授权。',
    'bot/personal-unavailable': '节点或模型不可用，请重新测试连通性。',
    'auth/invalid': '登录已失效，请重新登录。',
    'resource/not-found': '找不到节点或网关不支持本地审核，请刷新节点列表并核对版本。',
  };
  const states = { absent: '未安装', preparing: '准备中', ready: '已就绪', invalid_config: '配置错误', unavailable: '不可用' };
  const stages = { false: '关闭', shadow: '仅建议，仍需本人确认', enforce: '用户授权后可按规则自动执行' };
  let url, generation = 0, expiry, view, deadline, dirty = false;
  const online = d => d.nodeEnabled && d.supported && d.contact === 'online';
  const fresh = () => view.fresh && view.observation && performance.now() < deadline;
  const ready = () => online(view) && fresh() && view.observation.state === 'ready';
  const hasModel = (data, key) => data.observation?.models.some(m => m.ready && m.key === key);
  const needsReady = ids => !view.settings.enabled || model.value !== view.settings.reviewerKey || ids.some(id => !view.settings.accountIds.includes(id));
  const selected = () => Array.from(accounts.querySelectorAll('input:checked'), input => input.value).sort();
  function note(text) {
    message.textContent = text;
    message.hidden = !text;
  }
  function confirmChange(title, detail, proceed) {
    const dialog = field('confirm'), token = generation;
    field('confirm-title').textContent = title;
    field('impact').textContent = field('node').textContent + '。' + detail;
    field('apply').onclick = () => {
      dialog.close();
      if (token === generation && drawer.open) proceed();
    };
    dialog.showModal();
  }
  function pill(name, text, tone) {
    const el = field(name);
    el.className = 'pill ' + tone;
    el.textContent = text;
  }
  function describe() {
    const { settings: s, observation: report, appliedReviewRevision: applied } = view;
    const state = !view.nodeEnabled ? '节点未启用' : !view.supported ? '需升级' : view.contact === 'offline' ? '离线'
      : !online(view) || !fresh() ? '状态未知' : ready() && s.enabled && !hasModel(view, s.reviewerKey) ? '默认模型不可用' : states[report.state];
    pill('health', state, state === states.ready ? 'active' : 'off');
    const synced = applied === s.revision;
    const sync = synced ? '已应用' : s.revision === 0 && applied === null ? '默认设置' : '待同步';
    pill('sync', (s.enabled ? '期望开启' : '期望关闭') + ' · ' + sync, synced ? '' : 'pending');
    const unavailable = {
      '节点未启用': '请先批准并启用此节点。', '需升级': '请升级 Bot 节点以支持独立本地审核。', '离线': '节点恢复连接后才能同步。',
      '状态未知': report ? '探测报告已过期或无法核实，请重新测试连通性。' : '等待节点上报探测结果。',
      '未安装': '请运维人员在 Bot 宿主机加装审核服务和模型。', '准备中': '请等待节点校验模型。',
      '配置错误': '请运维人员检查节点审核配置。', '不可用': '请检查本地推理服务和模型版本。',
      '默认模型不可用': '默认模型已移除或不可用，请核对已就绪的其他模型。',
    }[state];
    field('availability').textContent = unavailable ? unavailable + (s.enabled ? ' 相关审批转人工。' : '')
      : !synced && s.revision ? '等待节点应用审核修订。未确认前请继续人工核对。' : !s.enabled ? '当前未启用本地审核。'
      : !view.policyCurrent ? '控制联系过期、策略失效或限制待同步，暂不可用。相关审批转人工。'
      : !report.stage ? '节点已关闭智能审批。' : view.desiredRevision !== view.appliedRevision
      ? '审核修订已应用，节点策略仍待同步。请核对主机回执并继续人工确认。' : '本地审核可供获准账号使用。';
    field('stage').textContent = report ? stages[report.stage] + (online(view) && fresh() ? '' : '（上次报告）') : '未知';
    edit();
  }
  function edit() {
    const s = view.settings;
    const canAdd = ready() && view.observation.models.some(m => m.ready) && view.eligibleAccounts.length > 0;
    enabled.disabled = !s.enabled && !canAdd;
    if (enabled.disabled) enabled.checked = false;
    model.disabled = !canAdd || !enabled.checked;
    if (model.disabled) model.value = s.reviewerKey || '';
    for (const input of accounts.querySelectorAll('input')) {
      input.disabled = !input.defaultChecked && model.disabled;
      if (input.disabled) input.checked = false;
    }
    const ids = selected();
    const removing = s.accountIds.some(id => !ids.includes(id));
    const closing = s.enabled && (!enabled.checked || !ids.length);
    dirty = enabled.checked !== s.enabled || model.value !== (s.reviewerKey || '') || removing || ids.length !== s.accountIds.length;
    const missing = enabled.checked && !closing && (!ids.length || (needsReady(ids) && !hasModel(view, model.value)));
    save.disabled = !dirty || missing;
    save.textContent = closing ? '确认关闭本地审核' : !s.enabled && enabled.checked ? '确认启用本地审核' : '保存审核设置';
    const hints = [];
    if (!view.eligibleAccounts.length) hints.push('暂无可新增授权的账号。');
    if (missing) hints.push('请选择就绪的默认审核模型和至少一个账号。');
    if (!s.enabled && enabled.checked) hints.push('启用后，已有的智能审批偏好将对后续合格任务生效。');
    if (removing) hints.push('撤销 ' + s.accountIds.filter(id => !ids.includes(id)).length + ' 人的授权，将清除相应账号的节点智能审批偏好。');
    if (closing) hints.push(!ids.length ? '移除最后一个账号将同时关闭审核。' : '关闭后保留其余授权和偏好。');
    field('hint').textContent = hints.join(' ');
    probe.disabled = dirty || !online(view);
  }
  function render(data, testing) {
    view = data;
    const { settings: s, observation: report, appliedReviewRevision: applied } = data;
    const stats = report?.stats;
    field('sample').textContent = stamp(report?.sampledAt);
    field('received').textContent = stamp(data.receivedAt);
    field('engine').textContent = (report?.engine || '未知') + ' · ' + (report?.latencyMs == null ? '未测' : report.latencyMs + ' ms');
    field('stats').textContent = stats ? '调用 ' + stats.calls + ' · 超时 ' + stats.timeouts + ' · 转人工 ' + stats.manual : '未知';
    field('revisions').textContent = '期望 r' + s.revision + ' · ' + (applied == null ? '尚无回执' : '已应用 r' + applied);
    field('policy').textContent = '期望 r' + data.desiredRevision + ' · 已应用 r' + data.appliedRevision
      + (data.desiredRevision !== data.appliedRevision ? ' · 待同步' : !data.policyCurrent ? ' · 控制状态待核对' : '');
    const models = report?.models || [];
    field('models').textContent = models.map(m => m.name + ' · ' + m.version + (m.ready ? ' · 就绪' : ' · 不可用') + '\n' + m.key).join('\n') || '无';
    enabled.checked = s.enabled;
    model.replaceChildren(new Option('请选择审核模型', ''));
    model.options[0].disabled = true;
    for (const m of models) {
      const option = new Option(m.name + ' · ' + m.version + ' · ' + m.key.slice(-8) + (m.ready ? '' : '（不可用）'), m.key);
      option.disabled = !m.ready;
      model.add(option);
    }
    if (s.reviewerKey && !models.some(m => m.key === s.reviewerKey)) {
      const option = new Option('未上报 · ' + s.reviewerKey, s.reviewerKey);
      option.disabled = true;
      model.add(option);
    }
    model.value = s.reviewerKey || '';
    accounts.replaceChildren();
    const names = new Map(data.eligibleAccounts.map(a => [a.accountId, '@' + a.username]));
    for (const id of s.accountIds) if (!names.has(id)) names.set(id, id + '（仅可撤销）');
    for (const [id, name] of names) {
      const label = document.createElement('label'), input = document.createElement('input');
      label.className = 'check-card';
      input.type = 'checkbox';
      input.value = id;
      input.defaultChecked = s.accountIds.includes(id);
      label.append(input, name);
      const link = document.createElement('a');
      link.href = '/console/users/' + encodeURIComponent(id) + '#tab-bots';
      link.textContent = '核对账号权限';
      const row = document.createElement('div');
      row.className = 'actions';
      row.append(label, link);
      accounts.append(row);
    }
    describe();
    content.hidden = false;
    function countdown() {
      const remaining = deadline - performance.now();
      field('expiry').textContent = fresh() ? '有效期剩余 ' + Math.ceil(remaining / 1000) + ' 秒' : '无有效新报告';
      if (fresh()) expiry = setTimeout(countdown, Math.min(1000, remaining + 1));
      else {
        describe();
        if (testing && report && data.fresh) note('探测结果已过期，请重新测试。');
      }
    }
    countdown();
  }
  async function request(endpoint, update, timeout = 10000) {
    const response = await fetch(endpoint, {
      mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(timeout),
      ...(update && { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': drawer.dataset.csrf }, body: JSON.stringify(update) }),
    });
    const result = await response.json();
    if (!response.ok) throw { code: result.error };
    if (!Number.isSafeInteger(result.settings?.revision)) throw Error();
    return result;
  }
  async function load(update, testing = false) {
    const token = ++generation, endpoint = url;
    clearTimeout(expiry);
    dirty = false;
    content.hidden = probe.disabled = true;
    accounts.replaceChildren();
    model.replaceChildren();
    field('models').textContent = '';
    refresh.disabled = !testing;
    refresh.textContent = testing ? '取消测试并刷新' : '刷新状态';
    note(testing ? '正在等待节点下一次探测…' : update ? '正在保存…关闭不会取消提交，请回原节点核对。' : '正在读取…');
    let result = '';
    if (update) {
      try {
        const receipt = await request(endpoint, update);
        result = '已保存审核设置 r' + receipt.settings.revision + '。';
      } catch (error) {
        result = errors[error.code] || '未收到有效回执，保存结果未知。';
      }
      if (token !== generation) return;
    }
    try {
      const end = performance.now() + 30000;
      let baseline;
      while (token === generation) {
        const start = performance.now();
        const data = await request(endpoint, null, testing ? Math.min(10000, Math.ceil(end - start)) : 10000);
        if (token !== generation) return;
        deadline = start + Math.min(data.remainingMs, ${BOT_LOCAL_REVIEW_TTL_MS});
        if (testing && online(data)) {
          // Read a baseline at click time so a previously unseen cached report cannot pass the test.
          const sample = data.observation?.sampledAt || 0;
          if (baseline === undefined) {
            baseline = sample;
            note('已读取当前报告，正在等待节点下一次探测（最多 30 秒）…');
          }
          if (data.fresh && sample > baseline && performance.now() < deadline) {
            const connected = data.observation.state === 'ready' && (!data.settings.enabled || hasModel(data, data.settings.reviewerKey));
            result = (connected ? '连通性正常' : '新探测未就绪') + ' · ' + stamp(sample);
          } else {
            await new Promise(resolve => setTimeout(resolve, Math.min(2000, end - performance.now())));
            if (token !== generation) return;
            if (performance.now() < end) continue;
            data.fresh = false;
            result = '等待新探测超时，状态未知。';
          }
        }
        render(data, testing);
        note(result + (update ? ' 已重新读取当前设置。' : ''));
        return;
      }
    } catch (error) {
      if (token !== generation) return;
      const reason = errors[error.code] || (testing ? '未取得新探测，状态未知，请刷新核对。' : '读取失败，请刷新核对后再操作。');
      note((result === reason ? '' : result) + reason);
    } finally {
      if (token === generation) {
        refresh.disabled = false;
        refresh.textContent = '刷新状态';
      }
    }
  }
  content.addEventListener('change', edit);
  function submit() {
    if (content.hidden || save.disabled) return;
    const s = view.settings, accountIds = selected();
    const active = enabled.checked && accountIds.length > 0;
    if (active && needsReady(accountIds) && !ready()) {
      describe();
      return;
    }
    // The wire requires canonical JSON key order. A close cannot also switch models or grant access.
    load({ accountIds, enabled: active, expectedRevision: s.revision, reviewerKey: active ? model.value : s.reviewerKey });
  }
  save.onclick = () => {
    const ids = selected(), removed = view.settings.accountIds.filter(id => !ids.includes(id));
    if (!removed.length) return submit();
    confirmChange(!ids.length && view.settings.enabled ? '撤销最后一人并关闭审核' : '撤销审核授权',
      '将移除 ' + removed.length + ' 人的授权并清除节点智能审批偏好。' + removed.join('、'), submit);
  };
  probe.onclick = () => load(null, true);
  const discard = proceed => dirty ? confirmChange('放弃未保存的更改？', '将丢弃本次模型与名单选择。', proceed) : proceed();
  refresh.onclick = () => discard(() => load());
  field('close').onclick = () => discard(() => drawer.close());
  drawer.oncancel = event => { if (dirty) { event.preventDefault(); field('close').click(); } };
  drawer.onclose = () => {
    if (drawer.open) return;
    generation++;
    clearTimeout(expiry);
  };
  for (const button of document.querySelectorAll('[data-review-node], [data-review-from]')) {
    button.hidden = false;
    button.onclick = () => {
      const id = button.dataset.reviewNode || button.dataset.reviewFrom;
      url = '/api/v1/admin/bot-nodes/' + encodeURIComponent(id) + '/review';
      field('node').textContent = button.dataset.name + ' · ' + id;
      field('audit').href = '/console/audit/' + encodeURIComponent(id);
      drawer.querySelectorAll('details').forEach(el => { el.open = false; });
      drawer.showModal();
      drawer.scrollTop = 0;
      load();
    };
  }
})();`;
