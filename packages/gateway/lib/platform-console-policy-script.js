export const BOT_POLICY_SCRIPT = String.raw `document.addEventListener('DOMContentLoaded', () => {
  const refresh = document.querySelector('[data-refresh-bots]');
  refresh?.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    history.replaceState(history.state, '', refresh.hash);
    location.reload();
  });
  const panel = document.querySelector('[data-bot-policy-form]');
  if (!panel) return;
  const form = panel.querySelector('form'), fields = form.elements;
  const node = fields.nodeId, initialNode = node.value, model = fields.defaultModel;
  const groups = [...form.querySelectorAll('[data-node-models]')];
  const computer = form.querySelector('[data-computer-perm-card]');
  const selected = () => groups.find(g => g.dataset.nodeModels === node.value);
  const checked = () => [...selected().querySelectorAll('input:checked')];
  const summary = form.querySelector('[data-model-summary]');

  function syncModels() {
    const value = model.value, choices = checked();
    model.replaceChildren(new Option('自动（使用第一个已分配模型）', ''));
    for (const item of choices) model.add(new Option(item.dataset.modelLabel, item.value, false, item.value === value));
    summary.textContent = choices.length ? '已选 ' + choices.length + ' 个 · 默认 ' + (model.value || choices[0].value)
      : '未分配聊天模型，对话和定时任务可能无法执行。';
  }
  function syncNode() {
    for (const group of groups) {
      group.hidden = group !== selected();
      for (const checkbox of group.querySelectorAll('input')) checkbox.disabled = group.hidden;
    }
    for (const hint of form.querySelectorAll('[data-node-cap-hint]')) hint.hidden = hint.dataset.nodeCapHint !== node.value;
    if (computer) {
      computer.hidden = !computer.dataset.computerNodes.split(',').includes(node.value);
      fields.permComputer.disabled = computer.hidden;
      if (computer.hidden) fields.permComputer.checked = false;
    }
    syncModels();
  }
  for (const group of groups) {
    group.addEventListener('change', syncModels);
    for (const button of group.querySelectorAll('button')) {
      button.hidden = false;
      button.onclick = () => {
        if (group !== selected()) return;
        for (const checkbox of group.querySelectorAll('input:enabled')) checkbox.checked = button.hasAttribute('data-select-all-models');
        syncModels();
      };
    }
  }
  node.addEventListener('change', syncNode);
  model.addEventListener('change', syncModels);
  syncNode();

  function preview() {
    const changes = [], moving = initialNode !== node.value;
    const disabled = fields.status.value === 'disabled';
    const stopping = disabled && !fields.status.selectedOptions[0].defaultSelected;
    const revoked = name => fields[name]?.defaultChecked && !fields[name].checked;
    if (moving) changes.push('托管节点由 ' + initialNode + ' 改为 ' + node.value + '。');
    if (stopping) changes.push('停用账号下全部 Bot，收回访问并重核调度和群聊资格。');
    if (moving || stopping || revoked('permMultiUserGroups')) changes.push(panel.dataset.groups);
    if (moving || stopping || revoked('permDshDispatch')) changes.push(panel.dataset.dispatch);
    if (moving || stopping || revoked('permComputer') || panel.dataset.computerLost) changes.push('失去电脑控制资格将清除关联的审核授权与节点智能审批偏好。');
    if (!disabled && fields.permComputer?.checked && !fields.permComputer.defaultChecked) changes.push('授予管理员在指定宿主机控制电脑的资格，实际操作仍须节点和本人授权。');
    if (!fields.permConnectors.checked && (fields.permEnterpriseConnectors.checked || fields.permIntranetConnectors.checked)) changes.push('连接器总开关已关闭，企业和内网许可保留但不生效。');
    if (Number(fields.limit.value) < Number(panel.dataset.used)) changes.push('上限低于已占名额，不删除现有 Bot，暂时无法新建。');
    if (panel.dataset.missingModels || form.querySelector('[data-node-models] input[checked]:not(:checked)')) changes.push('移除原已分配的聊天模型，使用这些模型的 Bot 和定时任务可能受影响。');
    if (!disabled && !checked().length) changes.push('未分配聊天模型，对话和定时任务可能无法执行。');
    if (changes.length) form.dataset.confirm = '保存 ' + panel.dataset.account + ' 的整份 Bot 策略？\n节点 ' + node.value + '\n' + changes.join('\n');
    else delete form.dataset.confirm;
  }
  form.addEventListener('submit', preview);
});`;
