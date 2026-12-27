export const RELATIONSHIP_SCRIPT = String.raw `(() => {
  'use strict';
  const get = id => document.getElementById('relationship-' + id);
  const dataNode = get('data');
  if (!dataNode) return;
  const data = JSON.parse(dataNode.textContent);
  data.botNodes ||= [];
  const nodes = new Map([...data.accounts, ...data.phones, ...data.hosts, ...data.resources, ...data.nas, ...data.botNodes].map(node => [node.id, node]));
  const labels = {
    account: '账号', phone: '手机登记', host: 'DSH 实例', resource: '上报资源', nas: 'NAS 共享目录',
    botNode: 'Bot 节点', bot: 'Bot',
    active: '已启用', invited: '待激活', disabled: '已停用', enabled: '已启用', revoked: '已撤销',
    approved: '已批准', rejected: '已拒绝', pending: '待审核', shared: '共享', exclusive: '独享',
    online: '在线', offline: '离线', unobserved: '尚无联系', unknown: '尚无联系', current: '有效', expired: '已过期', unconfirmed: '待确认',
    waiting: '等待读取上报', ready: '可读取', unavailable: '共享目录不可读', stale: '读取上报已过期',
    enrolled: '已入网', revoke_pending: '节点待撤销', user: '普通用户', manager: 'Bot 管理员',
  };
  const label = value => labels[value] || '待确认';
  const overlay = value => ({ pending: '等待入网', enrolled: '已入网', revoke_pending: '节点待清理', revoked: '节点已清理' })[value] || '尚未入网';
  const at = value => Number.isFinite(value) ? new Date(value).toISOString() : '尚未上报';
  const short = node => node.name + ' · ' + (node.username ? '@' + node.username : node.id.slice(-8));
  const full = node => node.name + (node.username ? ' · @' + node.username : '') + ' · ' + node.id;
  const revisions = node => '已应用 r' + node.appliedRevision + ' / 目标 r' + node.revision;
  const pendingGrant = grant => (grant.desired ? '授予' : '撤销') + (grant.pendingState === 'unknown' ? '结果未知，待核实' : '待电脑回执');
  const make = (tag, className, value) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (value !== undefined) element.textContent = value;
    return element;
  };
  const button = (text, action, className) => {
    const element = make('button', className, text);
    element.type = 'button';
    element.addEventListener('click', action);
    return element;
  };
  const link = (text, href) => {
    const element = make('a', '', text);
    element.href = href;
    return element;
  };
  const badge = (text, tone = '') => make('span', 'pill ' + tone, text);
  const model = { account: nodes.get(data.selectedAccount), selected: nodes.get(data.selectedNode || location.hash.slice(1)), view: 'instances', receiver: null, pending: null, review: false };
  const fromPost = location.pathname.startsWith('/admin/');
  model.account ||= data.accounts[0];
  if ((model.selected?.kind === 'phone' && model.selected.accountId !== model.account.id) || model.selected?.kind === 'account') model.selected = null;
  model.selected ||= model.account;
  if (['nas', 'resource'].includes(model.selected.kind)) model.view = 'resources';
  else if (['botNode', 'bot'].includes(model.selected.kind)) model.view = 'bots';
  else if (model.selected === model.account && ['#resources', '#bots'].includes(location.hash)) model.view = location.hash.slice(1);
  model.receiver = model.selected.kind === 'phone' ? model.selected : model.account;
  let marker;
  let connections = [];
  let drag;
  let zoom = 1;
  const viewportKey = () => 'cetus-relationship-viewport:' + model.account.id;
  function restoreViewport() {
    let saved;
    try { saved = JSON.parse(sessionStorage.getItem(viewportKey())); } catch { /* optional viewport state */ }
    zoom = Number.isFinite(saved?.zoom) && saved.zoom >= .55 && saved.zoom <= 1.5 ? saved.zoom : 1;
    render();
    if (Number.isFinite(saved?.left) && Number.isFinite(saved?.top)) canvasView.scrollTo(saved.left, saved.top);
    else if (canvasView.scrollWidth > canvasView.clientWidth) fitCanvas();
    else canvasView.scrollTo(0, 0);
  }
  const activeAccess = entry => entry?.current === true;
  const accessState = (entry, host) => {
    if (!entry) return '未授权';
    if (entry.current) return '已生效';
    if (entry.desired !== 'enabled') return label(entry.desired);
    if (!host.settled) return '待 Bridge 同步';
    if (host.policy === 'expired') return '实例策略已过期';
    if (entry.applied !== 'enabled') return '未生效';
    return '当前不可用';
  };
  const accessTone = entry => entry?.current ? 'access' : entry?.desired === 'enabled' ? 'pending' : 'blocked';
  const syncState = { synced: '已同步', pending: '待 Bridge 同步', unverified: '待 Bridge 回执', diverged: '修订未一致', unconfirmed: '待配置访问模式' };
  const member = (host, account) => host?.members.find(item => item.accountId === account.id);
  const phoneGrant = (host, phone) => host?.grants.find(item => item.registrationId === phone.id);
  const usablePhone = phone => phone.approval === 'approved' && phone.status === 'enabled' && phone.overlay === 'enrolled';
  const matchingPhones = () => data.phones.filter(phone => phone.accountId === model.account.id);
  const controlId = () => 'op_' + btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
    .replaceAll('+','-').replaceAll('/','_').replaceAll('=','');

  function submitForm(action, fields, text) {
    const form = make('form', 'relationship-form');
    form.method = 'post';
    form.action = action;
    for (const [name, value] of Object.entries({ csrf: data.csrf, workspaceAccount: model.account.id, ...fields })) {
      const field = make('input');
      field.type = 'hidden';
      field.name = name;
      field.value = String(value);
      form.append(field);
    }
    const submit = make('button', 'button-primary', text);
    submit.type = 'submit';
    form.append(submit);
    form.addEventListener('submit', event => {
      if (submit.disabled) event.preventDefault();
      submit.disabled = true;
    });
    return form;
  }

  function plan(source, receiver) {
    if (model.account.status !== 'active') return null;
    if (source.kind === 'nas') {
      if (receiver.kind !== 'account' || source.accounts.includes(receiver.id)) return null;
      return { source, receiver, action: data.relationshipControl, fields: { type: 'nas.grant.set', resourceId: source.id, accountId: receiver.id, granted: 'yes', expectedRevision: source.revision },
        title: '授予账号读取权限', impact: source.grantImpact };
    }
    if (source.kind === 'resource') {
      const host = nodes.get(source.hostId);
      if (receiver.kind !== 'account' || host?.approval !== 'approved' || host.status !== 'enabled'
        || source.grants.some(item => item.accountId === receiver.id && (item.desired || item.applied || item.pendingOperationId))) return null;
      return { source, receiver, action: data.control, fields: { type: 'resource.grant.set', target: source.hostId, resourceId: source.resourceId,
        accountId: receiver.id, granted: 'yes', expectedRevision: source.revision }, title: '授予接入资源访问',
        impact: '电脑 ' + full(host) + '。从未授权改为授予访问，等待电脑回执。不增加成员或手机权限。' };
    }
    if (source.kind !== 'host' || !source.settled || !source.mode || source.approval !== 'approved' || source.status !== 'enabled'
      || (source.mode === 'exclusive' && source.owner !== model.account.id)) return null;
    const membership = member(source, model.account);
    const entry = receiver.kind === 'account' ? membership : phoneGrant(source, receiver);
    if (entry?.desired === 'enabled' && entry.applied === 'enabled') return null;
    if (receiver.kind === 'account') return instancePermission(source, receiver, true);
    if (receiver.kind === 'phone' && receiver.accountId === model.account.id && receiver.approval === 'approved' && receiver.status === 'enabled'
      && activeAccess(membership)) return instancePermission(source, receiver, true);
    return null;
  }

  function instancePermission(host, receiver, enabled) {
    const isPhone = receiver.kind === 'phone';
    const type = isPhone ? 'instance.phone-grant.set' : 'instance.member.set';
    const subject = isPhone ? { registrationId: receiver.id } : { accountId: receiver.id };
    const fields = { type, target: host.id, expectedRevision: host.revision, status: enabled ? 'enabled' : 'disabled', ...subject };
    const title = isPhone ? (enabled ? '授权此手机' : '停用手机授权') : (enabled ? '启用实例成员' : '停用实例成员');
    const impact = isPhone ? '仅变更这台手机在此电脑上的授权。入网状态为' + overlay(receiver.overlay) + '，请另查电脑回执与实际连接。'
      : enabled ? '账号获得实例成员资格。每台手机仍需单独授权。' : '该账号及其手机将无法继续访问此实例，关联调度需复核。涉及登记 '
        + (matchingPhones().filter(p => phoneGrant(host, p)?.desired === 'enabled').map(short).join('、') || '无') + '。';
    return { source: host, receiver, action: data.control, fields, title, impact, danger: !enabled };
  }

  function focus(node, keepFocus = false, restore = false) {
    if (!node) return;
    model.pending = null;
    model.review = false;
    model.selected = node;
    if (node.kind === 'phone') {
      model.receiver = node;
      model.view = 'instances';
    } else if (node.kind === 'account') model.receiver = model.account;
    else if (node.kind === 'nas' || node.kind === 'resource') model.view = 'resources';
    else if (node.kind === 'botNode' || node.kind === 'bot') model.view = 'bots';
    if (!fromPost) history.replaceState(null, '', '/console/relationships/' + model.account.id + '#' + (node === model.account ? model.view : node.id));
    if (restore) restoreViewport(); else render();
    if (!keepFocus) {
      if (matchMedia('(max-width: 1060px)').matches) get('inspector').focus();
      else marker.get(node.id)?.focus({ preventScroll: true });
    }
  }

  function confirm(next) {
    if (!next) return;
    model.pending = { ...next, previous: model.selected, fromTray: !!document.activeElement?.dataset.source };
    model.selected = next.source;
    model.view = ['phone', 'host'].includes(next.source.kind) ? 'instances' : next.source.kind === 'botNode' ? 'bots' : 'resources';
    model.review = false;
    render();
    get('confirm')?.focus();
  }

  function cancel() {
    const { previous, source, receiver, fromTray, title } = model.pending;
    model.pending = null;
    model.selected = previous;
    render();
    const action = fromTray ? document.querySelector('[data-source="' + source.id + '"]')
      : Array.from(get('inspector').querySelectorAll('button')).find(el => el.textContent === title && (!el.dataset.receiver || el.dataset.receiver === receiver?.id));
    (action || marker.get(previous.id) || get('inspector')).focus();
  }

  function draw() {
    const canvas = get('wires');
    const grid = get('grid');
    const center = grid.getBoundingClientRect();
    const view = get('canvas');
    const viewport = view.getBoundingClientRect();
    canvas.style.left = view.scrollLeft + 'px';
    canvas.style.top = view.scrollTop + 'px';
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.ceil(view.clientWidth * ratio);
    canvas.height = Math.ceil(view.clientHeight * ratio);
    canvas.style.width = view.clientWidth + 'px';
    canvas.style.height = view.clientHeight + 'px';
    ctx.scale(ratio, ratio);
    // Use the legend's resolved color. Canvas cannot resolve the theme's light-dark() tokens.
    const colors = { blocked: getComputedStyle(get('legend')).color };
    for (const item of get('legend').children) colors[item.dataset.tone] = getComputedStyle(item, '::before').borderTopColor;
    for (const edge of connections) {
      const from = marker.get(edge.from)?.getBoundingClientRect();
      const to = marker.get(edge.to)?.getBoundingClientRect();
      if (!from || !to) continue;
      const x1 = from.right - viewport.left, x2 = to.left - viewport.left;
      const y1 = from.top - viewport.top + from.height / 2 + edge.offset * zoom;
      const y2 = to.top - viewport.top + to.height / 2 + edge.offset * zoom;
      const middle = (x1 + x2) / 2;
      const color = colors[edge.tone] || colors.blocked;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.setLineDash(['pending', 'blocked'].includes(edge.tone) ? [4,4] : []);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      const loopY = edge.loop === undefined ? null : center.bottom - viewport.top - 15 - edge.loop * 19;
      if (loopY === null) ctx.bezierCurveTo(middle, y1, middle, y2, x2, y2);
      else {
        const step = (18 + edge.loop * 6) * zoom;
        ctx.bezierCurveTo(x1 + step, y1, x1 + step, loopY, x1 + step + 10, loopY);
        ctx.lineTo(x2 - step - 10, loopY);
        ctx.bezierCurveTo(x2 - step, loopY, x2 - step, y2, x2, y2);
      }
      ctx.stroke();
      ctx.fillStyle = color;
      for (const [x, y] of [[x1,y1], [x2,y2]]) {
        ctx.beginPath();
        ctx.arc(x, y, 2.6, 0, 2 * Math.PI);
        ctx.fill();
      }
    }
  }

  function renderGraph() {
    const account = model.account;
    const phoneNodes = matchingPhones();
    const graph = get('grid');
    graph.replaceChildren();
    marker = new Map();
    connections = [];
    let loops = 0;
    const list = get('list');
    list.replaceChildren();
    const edge = (from, to, tone, text, offset = 0, loop) => {
      connections.push({ from: from.id, to: to.id, tone, offset, loop });
      const row = make('p');
      row.append(button(short(from), () => focus(from), 'button-quiet'), ' · ' + text + ' · ', button(short(to), () => focus(to), 'button-quiet'));
      list.append(row);
    };
    const card = node => {
      const element = button('', () => focus(node), 'relationship-node');
      element.dataset.node = node.id;
      element.dataset.kind = node.kind;
      element.setAttribute('aria-pressed', String(node.id === model.selected.id));
      const identity = make('span', 'relationship-node-identity');
      identity.append(make('span', 'relationship-symbol', ({ account: '@', phone: '▯', host: '▤', resource: '▱', nas: '▱', botNode: '◈', bot: '◎' })[node.kind]));
      identity.firstChild.setAttribute('aria-hidden', 'true');
      const title = make('span', 'relationship-node-title');
      title.append(make('strong', '', node.name));
      const subtitle = node.kind === 'account' ? '@' + node.username + ' · ' + (node.role === 'admin' ? '管理员' : '普通用户')
        : node.kind === 'phone' ? label(node.approval) + ' · ' + label(node.status) + ' · ' + overlay(node.overlay)
        : node.kind === 'host' ? label(node.mode) + ' · ' + label(node.contact)
        : node.kind === 'botNode' ? label(node.approval) + ' · ' + label(node.contact)
        : node.kind === 'bot' ? node.botId + ' · ' + label(node.status)
        : node.kind === 'nas' ? '共享目录' : node.type + ' · ' + label(node.status);
      title.append(make('small', '', subtitle), make('small', '', node.id.slice(-8)));
      identity.append(title);
      element.append(identity);
      if (node.kind === 'phone' && node.changedKeys.length) element.append(badge('换钥待核对', 'pending'));
      if (node.kind === 'botNode') {
        element.append(badge(account.personalBot?.nodeId === node.id ? '已配置' : '未分配', 'relation-owner'),
          make('small', '', revisions(node) + ' · ' + label(node.policy)),
          make('small', '', node.reportedAt ? '上报模型 ' + node.modelCount + ' 个' : '模型未上报'));
      }
      if (node.kind === 'resource') {
        const grant = node.grants.find(g => g.accountId === account.id);
        element.append(badge(grant?.applied ? '已授权' : '未授权'));
        if (grant?.pendingOperationId) element.append(badge(pendingGrant(grant), 'pending'));
      }
      if (node.kind === 'host' && model.view === 'instances') {
        const tags = make('span', 'relationship-node-tags');
        const membership = member(node, account);
        if (node.owner === account.id) tags.append(badge('固定所有者', 'relation-owner'));
        if (membership) tags.append(badge('成员 · ' + accessState(membership, node), 'relation-' + accessTone(membership)));
        const phone = model.selected.kind === 'phone' ? model.selected : null;
        const grant = phone && phoneGrant(node, phone);
        if (grant) tags.append(badge('手机 · ' + accessState(grant, node), 'relation-' + accessTone(grant)));
        if (tags.childElementCount) element.append(tags);
      }
      marker.set(node.id, element);
      return element;
    };
    const column = (title, items, empty) => {
      const element = make('div', 'relationship-column');
      element.append(make('h2', '', title));
      const stack = make('div', 'relationship-stack');
      stack.append(...(items.length ? items.map(card) : [make('p', 'relationship-empty', empty)]));
      element.append(stack);
      graph.append(element);
    };
    if (model.view === 'bots') {
      const assignedNodeId = account.personalBot?.nodeId;
      const visibleNodes = data.botNodes.filter(n => n.id === assignedNodeId || n.id === model.selected.id || n.approval === 'pending');
      column('账号', [account], '');
      column('Bot 节点', visibleNodes, '暂无已分配或待审核 Bot 节点');
      if (assignedNodeId) {
        const botNode = nodes.get(assignedNodeId);
        if (botNode) {
          edge(account, botNode, 'owner', '已配置 Bot 托管 · 账号开关' + (account.personalBot.enabled ? '已启用' : '已停用'));
        }
      }
    } else if (model.view === 'resources') {
      const resources = [...data.nas.filter(node => node.accounts.includes(account.id) || node.id === model.selected.id),
        ...data.resources.filter(node => node.id === model.selected.id || node.grants.some(item => item.accountId === account.id && (item.applied || item.pendingOperationId)))];
      const hostIds = new Set(resources.flatMap(resource => resource.kind === 'nas' ? resource.paths.map(path => path.hostId) : [resource.hostId]));
      const hosts = data.hosts.filter(host => hostIds.has(host.id));
      column('账号', [account], '');
      column('资源', resources, '暂无资源授权');
      column('读取实例', hosts, '暂无实例路径');
      for (const resource of resources) {
        if (resource.kind === 'nas') {
          const granted = resource.accounts.includes(account.id);
          edge(account, resource, granted ? 'owner' : 'blocked', granted ? '已授予读取权' : '未授予读取权');
          for (const path of resource.paths) {
            const host = nodes.get(path.hostId);
            if (!host) continue;
            edge(resource, host, path.ready ? 'access' : 'pending', '读取路径 · ' + path.label);
          }
        } else {
          const grant = resource.grants.find(item => item.accountId === account.id);
          edge(account, resource, grant?.pendingOperationId ? 'pending' : grant?.applied ? 'owner' : 'blocked',
            (grant?.applied ? '已授权' : '未授权') + (grant?.pendingOperationId ? ' · ' + pendingGrant(grant) : ''));
          const host = nodes.get(resource.hostId);
          if (host) edge(resource, host, 'identity', '实例上报');
        }
      }
    } else {
      const hosts = data.hosts.filter(host => host.id === model.selected.id || host.owner === account.id || member(host, account)
        || host.grants.some(grant => grant.accountId === account.id));
      column('手机登记', phoneNodes, '暂无手机登记');
      column('账号', [account], '');
      column('DSH 实例', hosts, '暂无实例关系');
      for (const phone of phoneNodes) edge(phone, account, 'identity', '登记 · ' + overlay(phone.overlay));
      for (const host of hosts) {
        const membership = member(host, account);
        const owns = host.owner === account.id;
        if (owns) edge(account, host, 'owner', '固定所有者', membership ? -6 : 0);
        if (membership) edge(account, host, accessTone(membership), '成员 · ' + accessState(membership, host), owns ? 6 : 0);
        if (model.selected.kind === 'phone') {
          const grant = phoneGrant(host, model.selected);
          if (grant) edge(model.selected, host, accessTone(grant), '逐机授权 · ' + accessState(grant, host), 21, loops++);
        }
      }
    }
    graph.style.paddingBottom = (24 + loops * 16) + 'px';
    if (!connections.length) list.append(make('p', 'muted', '当前视图暂无关联。'));
    graph.style.zoom = String(zoom);
    get('zoom').value = Math.round(zoom * 100) + '%';
    get('zoom-out').disabled = zoom <= .55;
    get('zoom-in').disabled = zoom >= 1.5;
    const legend = model.view === 'resources' ? [['owner', '账号授权'], ['access', '可读挂载'], ['identity', '实例上报']]
      : model.view === 'bots' ? [['owner', '已配置 Bot 托管，另查节点回执']]
      : [['identity', '手机登记'], ['owner', '固定所有者'], ['access', model.selected.kind === 'phone' ? '成员与手机授权' : '实例成员']];
    if (model.view !== 'bots') legend.push(['pending', '待同步或受限']);
    get('legend').replaceChildren(...legend.map(([tone, text]) => {
      const item = make('span', 'legend-' + tone, text);
      item.dataset.tone = tone;
      return item;
    }));
    requestAnimationFrame(draw);
  }

  function renderTrays() {
    const receiver = get('receiver');
    const instances = model.view === 'instances';
    const resourcesView = model.view === 'resources';
    const botsView = model.view === 'bots';
    get('tray-title').textContent = botsView ? '节点查询' : '可关联';
    receiver.closest('label').hidden = !instances;
    get('host-shelf').hidden = !instances;
    get('nas-shelf').hidden = !resourcesView;
    get('resource-shelf').hidden = !resourcesView;
    get('bot-shelf').hidden = !botsView;
    get('create').hidden = !resourcesView;
    const active = document.activeElement === receiver;
    receiver.replaceChildren(...[model.account, ...matchingPhones()].map(node => {
      const option = make('option', '', short(node) + ' · ' + (node.kind === 'phone' ? '逐机授权' : '成员资格'));
      option.value = node.id;
      return option;
    }));
    receiver.value = model.receiver.id;
    if (active) receiver.focus({ preventScroll: true });
    const explainUnavailable = (source, target) => {
      if (model.account.status !== 'active') return '账号未启用';
      if (source.kind === 'host') {
        if (source.status !== 'enabled') return '电脑' + label(source.status);
        if (source.approval !== 'approved') return '电脑' + label(source.approval);
        if (!source.mode) return '需先在电脑详情绑定固定所有者';
        if (!source.settled) return '等待 Bridge 策略同步';
        if (source.mode === 'exclusive' && source.owner !== model.account.id) return '归属其他账号独享';
        if (target.kind === 'phone' && (target.approval !== 'approved' || target.status !== 'enabled')) return '手机需先批准启用';
        if (target.kind === 'phone' && !activeAccess(member(source, model.account))) return '需先启用账号实例成员资格';
      } else if (source.kind === 'resource') {
        const host = nodes.get(source.hostId);
        if (host?.approval !== 'approved' || host.status !== 'enabled') return '电脑未获批或未启用';
        const grant = source.grants.find(item => item.accountId === target.id);
        if (grant?.pendingOperationId) return pendingGrant(grant);
      }
      return '';
    };
    const tray = (id, choices, target, empty) => {
      const container = get(id);
      container.replaceChildren();
      const blocked = [];
      for (const source of choices) {
        const next = plan(source, target);
        if (!next) {
          const reason = explainUnavailable(source, target);
          if (reason) blocked.push([source, reason]);
          continue;
        }
        const name = source.kind === 'resource' ? short(source) + ' · ' + short(nodes.get(source.hostId)) : short(source);
        const element = button(name, () => confirm(next), 'relationship-source');
        element.dataset.source = source.id;
        element.setAttribute('aria-label', name + ' · ' + next.title);
        element.addEventListener('pointerdown', event => beginDrag(event, element, next));
        container.append(element);
      }
      if (id === 'nas-tray') {
        const select = make('select', 'relationship-library');
        select.setAttribute('aria-label', '查看 NAS 共享目录');
        select.append(make('option', '', '查看 NAS 目录'));
        for (const resource of data.nas) {
          const option = make('option', '', short(resource));
          option.value = resource.id;
          select.append(option);
        }
        select.addEventListener('change', () => focus(nodes.get(select.value)));
        if (data.nas.length) container.append(select);
      }
      if (id === 'bot-tray') {
        const select = make('select', 'relationship-library');
        select.setAttribute('aria-label', '查看 Bot 节点');
        select.append(make('option', '', '查看 Bot 节点'));
        for (const botNode of data.botNodes) {
          const option = make('option', '', short(botNode) + ' · ' + label(botNode.approval));
          option.value = botNode.id;
          select.append(option);
        }
        select.addEventListener('change', () => focus(nodes.get(select.value)));
        if (data.botNodes.length) container.append(select);
      }
      if (blocked.length) {
        const info = make('details');
        info.append(make('summary', '', '暂不可关联 · ' + blocked.length));
        for (const [src, reason] of blocked) info.append(button(short(src) + ' · ' + reason, () => focus(src), 'relationship-item'));
        container.append(info);
      } else if (!container.childElementCount) container.append(make('small', '', empty));
    };
    if (instances) tray('host-tray', data.hosts, model.receiver, '暂无可关联实例。点击画布中的实例可查看和变更现有权限。');
    else if (botsView) tray('bot-tray', [], model.account, '在账号详情中配置 Bot 权限、可用模型与配额，或从右侧选择 Bot 节点审核。');
    else {
      tray('nas-tray', data.nas, model.account, '暂无待授权 NAS');
      tray('resource-tray', data.resources, model.account, '暂无待授权资源');
    }
  }

  function facts(values) {
    const list = make('dl');
    for (const [name, value] of values) list.append(make('dt', '', name), make('dd', '', value));
    return list;
  }

  function renderInspector() {
    const details = get('inspector');
    const node = model.selected;
    details.replaceChildren();
    if (model.review) {
      const all = pendingReviews();
      details.append(make('h2', '', '全站设备审核'), make('p', 'muted', ['phone', 'host', 'botNode'].map(kind => label(kind) + ' ' + all.filter(item => item.kind === kind).length).join(' · ')),
        make('small', 'muted', '选择手机将切换到登记所属账号。'));
      for (const item of all) {
        const owner = item.kind === 'phone' ? nodes.get(item.accountId) : null;
        const who = owner ? ' · ' + short(owner) + (item.changedKeys.length ? ' · 换钥需核对' : '') : '';
        details.append(button(label(item.kind) + ' · ' + short(item) + who, () => {
          const changed = owner && switchAccount(owner);
          model.view = item.kind === 'botNode' ? 'bots' : 'instances';
          model.receiver = model.account;
          focus(item, false, changed);
        }, 'relationship-item'));
      }
      if (!all.length) details.append(make('p', '', '暂无待审核登记。'));
      return;
    }
    details.append(make('small', 'relationship-kind', label(node.kind) + ' · 工作账号 @' + model.account.username), make('h2', '', node.name),
      make('code', '', node.resourceId || node.id));
    if (model.pending) {
      const next = model.pending;
      const heading = make('h3', '', '确认' + next.title);
      heading.id = 'relationship-confirm';
      heading.tabIndex = -1;
      const block = make('div', 'relationship-confirm');
      const nodeAction = next.source.kind === 'botNode';
      const targets = next.receiver ? [['接收方', full(next.receiver)], ['关联对象', full(next.source)]]
        : [['操作对象', full(next.source)], ['影响范围', nodeAction ? '全站 · 整个节点' : next.source.kind === 'host' ? '整台电脑' : '此手机登记']];
      block.append(heading, facts([...targets, ['预览修订', 'r' + next.fields.expectedRevision]]), make('p', '', next.impact));
      const fields = next.action === data.control || nodeAction ? { ...next.fields, operationId: controlId() } : next.fields;
      const form = submitForm(next.action, fields, '确认' + next.title);
      if (next.danger) form.querySelector('button').className = 'button-danger-solid';
      if (fields.status === 'revoked') {
        const review = make('label', '', '输入完整节点 ID 确认永久吊销');
        const input = make('input');
        input.name = 'confirmNodeId';
        input.required = true;
        input.autocomplete = 'off';
        input.pattern = node.id;
        review.append(input);
        form.prepend(review);
      }
      form.append(button('取消', cancel));
      block.append(form);
      details.append(block);
      return;
    }
    if (node.kind === 'account') {
      details.append(facts([['账号角色', node.role === 'admin' ? '管理员' : '普通用户'], ['状态', label(node.status)]]));
      const hosts = data.hosts.filter(host => member(host, node));
      if (hosts.length) details.append(make('h3', '', '实例成员'));
      for (const host of hosts) renderRelationLink(details, host, member(host, node));
    } else if (node.kind === 'phone') {
      details.append(facts([['登记账号', full(model.account)], ['设备审核', label(node.approval)],
        ['访问状态', label(node.status)], ['入网状态', overlay(node.overlay)], ['当前指纹', node.fingerprint]]));
      if (node.changedKeys.length) {
        const warning = make('div', 'relationship-sync');
        warning.append(make('strong', '', '同一设备换钥，请核对登记和指纹。'));
        for (const id of node.changedKeys) warning.append(make('p', '', '其他登记 ' + id), make('code', '', nodes.get(id).fingerprint));
        warning.append(make('p', '', '新登记不继承原有逐机授权。'), link('打开登记详情核对指纹', node.href));
        details.append(warning);
      }
      const hosts = data.hosts.filter(host => phoneGrant(host, node) || plan(host, node));
      if (hosts.length) details.append(make('h3', '', '实例授权'));
      for (const host of hosts) renderRelationLink(details, host, phoneGrant(host, node));
    } else if (node.kind === 'host') renderHostAccess(node, details);
    else if (node.kind === 'nas') renderNas(node, details);
    else if (node.kind === 'botNode') renderBotNode(node, details);
    else if (node.kind === 'resource') {
      const grant = node.grants.find(item => item.accountId === model.account.id);
      const host = nodes.get(node.hostId);
      details.append(facts([['类型', node.type], ['上报实例', host ? full(host) : node.hostId], ['联系', label(node.status)],
        ['当前授权', grant?.applied ? '已授权' : '未授权'], ['变更', grant?.pendingOperationId ? pendingGrant(grant) : '暂无未决操作']]));
      if (grant?.pendingOperationId) details.append(link('核对原操作 ' + grant.pendingOperationId, '/console/operations/' + grant.pendingOperationId));
      const next = plan(node, model.account);
      if (next) details.append(button(next.title, () => confirm(next), 'relationship-item'));
    }
    if ((node.kind === 'phone' || node.kind === 'host') && node.status !== 'revoked') renderReview(node, details);
    if (node.href) {
      const more = link('打开完整详情', node.href + (node.kind === 'resource' ? '#' + model.account.id : ''));
      more.className = 'relationship-more';
      details.append(more);
    }
  }

  function renderRelationLink(details, host, entry) {
    const item = button('', () => focus(host), 'relationship-item relationship-access-link');
    item.append(make('span', '', short(host)), badge(accessState(entry, host), 'relation-' + accessTone(entry)));
    details.append(item);
  }

  function renderHostAccess(host, details) {
    details.append(facts([['最近联系', label(host.contact) + ' · ' + at(host.lastContactAt)], ['策略同步', syncState[host.sync]], ['修订', revisions(host)],
      ['策略期限', label(host.policy) + ' · ' + at(host.policyExpiresAt)], ['设备审核', label(host.approval)], ['访问状态', label(host.status)]]));
    const refresh = link('刷新状态', '/console/relationships/' + model.account.id + '#' + host.id);
    if (refresh.href === location.href && !fromPost) refresh.onclick = event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      location.reload();
    };
    details.append(link(host.mode ? '查看同步记录' : '打开接入向导', host.href + (host.mode ? '/operations' : '')), ' · ', refresh);
    if (!host.settled) {
      const sync = make('p', 'relationship-sync');
      sync.append('恢复或新增授权需等 Bridge 回执。收紧权限仍可提交。');
      details.append(sync);
    }
    const access = (receiver, entry) => {
      const row = make('div', 'relationship-access-row');
      const headline = make('div', 'relationship-access-link');
      headline.append(make('strong', '', short(receiver)), badge(accessState(entry, host), 'relation-' + accessTone(entry)));
      row.append(headline);
      if (entry) row.append(make('small', 'muted', '目标' + label(entry.desired) + ' · 电脑' + (entry.applied ? label(entry.applied) : '尚未确认')));
      if (receiver.kind === 'phone') row.append(make('small', 'muted', ' · ' + overlay(receiver.overlay)));
      const change = plan(host, receiver);
      const stop = entry?.desired === 'enabled' ? instancePermission(host, receiver, false) : null;
      const actions = make('div', 'relationship-form');
      for (const action of [change, stop]) if (action) {
        const trigger = button(action.title, () => confirm(action), action.danger ? 'button-danger' : '');
        trigger.dataset.receiver = receiver.id;
        actions.append(trigger);
      }
      if (actions.childElementCount) row.append(actions);
      details.append(row);
    };
    const membership = member(host, model.account);
    details.append(make('h3', '', '实例成员'));
    access(model.account, membership);
    const phones = matchingPhones();
    details.append(make('h3', '', '手机授权'));
    if (!phones.length) details.append(make('p', 'muted', '该账号暂无手机登记。'));
    else if (!activeAccess(membership)) details.append(make('p', 'muted', '新增手机授权需要已生效的实例成员资格。'));
    for (const phone of phones) access(phone, phoneGrant(host, phone));
  }

  function renderReview(node, details) {
    const phone = node.kind === 'phone';
    const type = phone ? 'registration.approval.set' : 'instance.approval.set';
    const actions = make('div', 'relationship-form');
    for (const approved of [true, false]) {
      if (approved ? node.approval === 'approved' || phone && node.changedKeys.length : node.approval === 'rejected') continue;
      const title = (approved ? '批准' : '拒绝') + (phone ? '手机登记' : '电脑登记');
      const effect = phone ? approved ? '仍需核对启用、入网和逐机授权。' : '收紧此登记对所有电脑的访问，已入网节点需另查清理进度。'
        : approved ? '请继续核对固定所有者和策略回执。' : '影响整台电脑的 ' + node.members.filter(m => m.desired === 'enabled').length + ' 个已配置成员及关联调度。请核对策略回执。';
      const impact = (phone ? full(model.account) + ' · 指纹 ' + node.fingerprint + '。' : '') + label(node.approval) + ' → ' + (approved ? '批准' : '拒绝') + '。' + effect;
      actions.append(button(title, () => confirm({ source: node, action: data.control, title, impact, danger: !approved,
        fields: { type, target: node.id, expectedRevision: node.revision, approval: approved ? 'yes' : 'no' } }), approved ? 'button-primary' : 'button-danger'));
    }
    if (actions.childElementCount) details.append(make('h3', '', node.approval === 'pending' ? '处理设备登记' : '更改设备审核决定'), actions);
  }

  function renderNas(node, details) {
    const hasGrant = node.accounts.includes(model.account.id);
    details.append(facts([['当前账号', hasGrant ? '有读取权限' : '未授权'], ['可读 / 已配置', node.readyCount + ' / ' + node.paths.length]]),
      link('查看 NAS 审计', '/console/audit/' + node.id), ' · ', link('目录与授权', '/console/nas#' + node.id));
    const grantPlan = plan(node, model.account);
    if (grantPlan) details.append(button(grantPlan.title, () => confirm(grantPlan), 'relationship-item'));
    if (hasGrant) details.append(button('撤销当前账号读取权限', () => confirm({ source: node, receiver: model.account,
      action: data.relationshipControl, fields: { type: 'nas.grant.set', resourceId: node.id, accountId: model.account.id, granted: 'no', expectedRevision: node.revision },
      title: '撤销当前账号读取权限', impact: node.revokeImpact, danger: true }), 'relationship-item button-danger'));
    details.append(make('h3', '', '实例读取路径'), make('p', 'muted', '逐机核对成员和已入网的授权手机。请用目标手机验证实际读取。'));
    if (!node.paths.length) details.append(make('p', '', '尚未添加读取电脑。'));
    for (const path of node.paths) {
      const host = nodes.get(path.hostId);
      if (!host) continue;
      const isMember = activeAccess(member(host, model.account));
      const phones = matchingPhones().filter(phone => usablePhone(phone) && activeAccess(phoneGrant(host, phone)));
      const available = model.account.status === 'active' && hasGrant && path.ready && isMember && phones.length > 0;
      const item = make('div', 'relationship-route');
      item.append(link(short(host), host.href + '/members'), badge(available ? '条件匹配，待实测' : '条件未齐', available ? 'active' : 'pending'),
        facts([['路径', path.label], ['最近上报', at(path.reportedAt)], ['成员', isMember ? '当前有效' : '未生效'],
          ['获权入网手机', phones.map(full).join('、') || '无匹配登记']]));
      const remove = button('移除此读取路径', () => confirm({ source: node, receiver: host, action: data.relationshipControl,
        fields: { type: 'nas.path.set', resourceId: node.id, hostId: host.id, enabled: 'no', expectedRevision: node.revision },
        title: '移除此读取路径', impact: path.removeImpact, danger: true }), 'button-danger');
      remove.dataset.receiver = host.id;
      item.append(remove);
      details.append(item);
    }
    const selector = make('select');
    selector.setAttribute('aria-label', '新增读取实例');
    const none = make('option', '', '选择读取实例');
    none.value = '';
    selector.append(none);
    for (const host of data.hosts) {
      if (host.approval !== 'approved' || host.status !== 'enabled' || node.paths.some(path => path.hostId === host.id)) continue;
      const option = make('option', '', short(host) + (host.nasSlots <= 0 ? ' · 名额已满' : ''));
      option.disabled = host.nasSlots <= 0;
      option.value = host.id;
      selector.append(option);
    }
    if (selector.options.length > 1) {
      const add = button('添加读取路径', () => {
        const host = nodes.get(selector.value);
        if (host) confirm({ source: node, receiver: host, action: data.relationshipControl,
          fields: { type: 'nas.path.set', resourceId: node.id, hostId: host.id, enabled: 'yes', expectedRevision: node.revision },
          title: '添加读取路径', impact: data.addPathImpact });
      });
      add.disabled = true;
      selector.addEventListener('change', () => { add.disabled = !selector.value; });
      const controls = make('div', 'relationship-form');
      controls.append(selector, add);
      details.append(controls);
    }
  }

  function renderBotNode(node, details) {
    const assigned = model.account.personalBot?.nodeId === node.id;
    details.append(facts([
      ['工作账号', label(model.account.status) + ' · ' + (assigned ? '已配置此节点' : '未分配此节点')],
      ['传输通道', node.transport],
      ['在线状态', label(node.contact)],
      ['最近联系', at(node.lastContactAt)],
      ['节点审核', label(node.approval)],
      ['访问状态', label(node.status)],
      ['节点回执', revisions(node)],
      ['策略期限', label(node.policy) + ' · ' + at(node.policyExpiresAt)],
      ['运行时版本', node.runtimeVersion || '未上报'],
      ['已上报模型数', node.reportedAt ? node.modelCount + ' · ' + at(node.reportedAt) : '尚未上报'],
      ['已分配账号数', String(node.assignedAccountCount ?? 0)],
      ['托管用户 Bot 数', String(node.personalBotCount ?? 0)],
    ]));
    details.append(link('前往 Bot 管理总览 →', '/console/bots#node-' + node.id));
    if (node.status === 'revoked') {
      details.append(make('p', 'muted', '节点身份已永久吊销，无法恢复。'));
      return;
    }
    const scope = node.assignedAccountCount + ' 个账号（策略已启用）、' + node.personalBotCount + ' 个 Bot（占用名额）、' + node.groupCount + ' 个群聊、'
      + node.dispatchGrantCount + ' 条已启用的逐机授权';
    const action = (title, change, danger = false) => {
      const review = !!change.approval;
      const target = review ? (change.approval === 'yes' ? '批准' : '拒绝') : label(change.status);
      const impact = label(review ? node.approval : node.status) + ' → ' + target + '。全站涉及 ' + scope
        + '。节点代次变更会重置本地审核名单与模型，重新核查逐机授权。'
        + (change.status === 'revoked' ? '节点身份不可恢复，节点上的群聊将退役。' : danger ? '新请求和定时任务将受限。' : '审核与启用分别生效，请等待节点回执。');
      return button(title, () => confirm({ source: node, action: data.relationshipControl, title, impact, danger,
        fields: { type: review ? 'bot.node.approval.set' : 'bot.node.status.set', nodeId: node.id, expectedRevision: node.revision, ...change } }),
        danger ? 'button-danger' : 'button-quiet');
    };
    const controls = make('div', 'relationship-form');
    if (node.approval !== 'approved') controls.append(action('批准节点', { approval: 'yes' }));
    if (node.approval !== 'rejected') controls.append(action('拒绝节点', { approval: 'no' }, true));
    controls.append(node.status === 'enabled' ? action('停用节点', { status: 'disabled' }, true) : action('启用节点', { status: 'enabled' }));
    const danger = make('div', 'confirm');
    danger.append(make('p', '', '不可恢复，所有关联群聊将退役。'), action('永久吊销节点', { status: 'revoked' }, true));
    details.append(make('h3', '', '全站节点管理'), make('p', 'muted', scope), controls, danger);
  }

  const pendingReviews = () => [...data.phones, ...data.hosts, ...data.botNodes].filter(node => node.approval === 'pending' && node.status !== 'revoked');

  function renderPersonalBotStrip() {
    const strip = get('pbot-strip');
    if (!strip) return;
    if (model.view !== 'bots') { strip.hidden = true; return; }
    strip.hidden = false;
    strip.replaceChildren();
    const info = make('div', 'relationship-pbot-info');
    const pb = model.account.personalBot;
    if (pb) {
      info.append(
        badge(pb.enabled ? (pb.canCreate ? '账号开关已启用' : '账号开关已启用（禁新建）') : '账号开关已停用', pb.enabled ? '' : 'off'),
        make('span', '', 'Bot ' + pb.used + ' / ' + pb.limit + ' · 模型 ' + pb.modelCount + ' 个'),
        make('small', 'muted', '托管节点 ' + pb.nodeId),
      );
    } else {
      info.append(badge('Bot 权限：未配置', ''), make('small', 'muted', '可在账号详情中分配节点、模型与配额'));
    }
    const manage = link('配置 Bot 权限与模型 →', model.account.href + '#tab-bots');
    manage.className = 'button button-quiet';
    strip.append(info, manage);
  }

  function render() {
    get('account').value = model.account.id;
    const create = get('create').querySelector('[name=workspaceAccount]');
    if (create) create.value = model.account.id;
    const count = pendingReviews().length;
    get('review-count').hidden = count === 0;
    get('review-count').textContent = String(count);
    get('review').setAttribute('aria-pressed', String(model.review));
    get('instances').setAttribute('aria-pressed', String(model.view === 'instances'));
    get('resources').setAttribute('aria-pressed', String(model.view === 'resources'));
    get('bots').setAttribute('aria-pressed', String(model.view === 'bots'));
    renderPersonalBotStrip();
    renderGraph();
    renderTrays();
    renderInspector();
  }

  function beginDrag(event, element, next) {
    if (!event.isPrimary || event.button !== 0) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, next, element };
    element.setPointerCapture(event.pointerId);
  }
  function moveDrag(event) {
    if (drag?.id !== event.pointerId) return;
    if (!drag.ghost && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) >= 7) {
      drag.ghost = make('span', 'relationship-ghost', drag.next.source.name);
      drag.ghost.setAttribute('aria-hidden', 'true');
      document.body.append(drag.ghost);
      marker.get(drag.next.receiver.id)?.classList.add('relationship-target');
    }
    if (drag.ghost) drag.ghost.style.transform = 'translate(' + (event.clientX + 10) + 'px,' + (event.clientY + 12) + 'px)';
  }
  function endDrag(event) {
    if (drag?.id !== event.pointerId) return;
    const { next, element, ghost } = drag;
    drag = null;
    if (!ghost) return;
    ghost.remove();
    marker.get(next.receiver.id)?.classList.remove('relationship-target');
    const landing = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-node]');
    const suppressClick = cancel => cancel.stopImmediatePropagation();
    element.addEventListener('click', suppressClick, { capture: true, once: true });
    setTimeout(() => element.removeEventListener('click', suppressClick, true), 0);
    if (event.type === 'pointerup' && landing?.dataset.node === next.receiver.id) confirm(next);
  }
  get('trays').addEventListener('pointermove', moveDrag);
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) get('trays').addEventListener(type, endDrag);
  const accountFilter = get('account-filter');
  function filterAccounts() {
    const q = accountFilter.value.trim().toLowerCase();
    let count = 0;
    for (const option of get('account').options) {
      const match = (option.textContent + ' ' + option.value).toLowerCase().includes(q);
      option.hidden = !match && option.value !== model.account.id;
      if (match) count++;
    }
    get('matches').textContent = q ? '匹配 ' + count + '，保留工作账号' : '';
  }
  accountFilter.addEventListener('input', filterAccounts);
  function switchAccount(account) {
    if (account.id === model.account.id) return false;
    model.account = account;
    get('create').querySelector('form').reset();
    get('create').open = false;
    filterAccounts();
    for (const banner of document.querySelectorAll('#main > .notice, #main > [role=alert], #review-receipt')) banner.hidden = true;
    return true;
  }
  get('account').addEventListener('change', event => {
    switchAccount(nodes.get(event.currentTarget.value));
    focus(model.account, true, true);
  });
  get('receiver').addEventListener('change', event => focus(nodes.get(event.currentTarget.value), true));
  for (const view of ['instances', 'resources', 'bots']) get(view).addEventListener('click', () => {
    model.view = view;
    focus(model.account, true);
  });
  get('review').addEventListener('click', () => {
    model.pending = null;
    model.review = !model.review;
    render();
    if (model.review) get('inspector').focus();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && model.pending) cancel();
    else if (event.key === 'Escape' && model.review) { model.review = false; render(); get('review').focus(); }
  });
  document.getElementById('relationship').hidden = false;
  new ResizeObserver(draw).observe(get('grid'));
  new MutationObserver(draw).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', draw);
  const canvasView = get('canvas');
  canvasView.addEventListener('scroll', () => requestAnimationFrame(draw), { passive: true });
  function changeZoom(next) {
    zoom = Math.max(.55, Math.min(1.5, next));
    renderGraph();
  }
  get('zoom-out').addEventListener('click', () => changeZoom(zoom / 1.15));
  get('zoom-in').addEventListener('click', () => changeZoom(zoom * 1.15));
  function fitCanvas() {
    const width = get('grid').getBoundingClientRect().width / zoom;
    changeZoom(Math.min(1, canvasView.clientWidth / width));
    canvasView.scrollTo(0, 0);
  }
  get('fit').addEventListener('click', fitCanvas);
  document.getElementById('relationship').addEventListener('submit', () => {
    try { sessionStorage.setItem(viewportKey(),
      JSON.stringify({ zoom, top: canvasView.scrollTop, left: canvasView.scrollLeft })); } catch { /* optional viewport state */ }
  });
  restoreViewport();
})();`;
