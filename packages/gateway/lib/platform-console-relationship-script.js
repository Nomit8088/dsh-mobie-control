export const RELATIONSHIP_SCRIPT = String.raw `(() => {
  'use strict';
  const get = id => document.getElementById('relationship-' + id);
  const dataNode = get('data');
  if (!dataNode) return;
  const data = JSON.parse(dataNode.textContent);
  const nodes = new Map([...data.accounts, ...data.phones, ...data.hosts, ...data.resources, ...data.nas].map(node => [node.id, node]));
  const labels = {
    account: '账号', phone: '手机登记', host: 'DSH 实例', resource: '上报资源', nas: 'NAS 共享目录',
    active: '已启用', invited: '待激活', disabled: '已停用', enabled: '已启用', revoked: '已撤销',
    approved: '已批准', rejected: '已拒绝', pending: '待审核', shared: '共享', exclusive: '独享',
    online: '在线', offline: '离线', unobserved: '尚无联系', current: '有效', expired: '已过期', unconfirmed: '待确认',
    waiting: '等待读取上报', ready: '可读取', unavailable: '共享目录不可读', stale: '读取上报已过期',
    enrolled: '已入网', revoke_pending: '节点待撤销',
  };
  const label = value => labels[value] || '待确认';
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
  const model = { account: nodes.get(data.selectedAccount), selected: nodes.get(location.hash.slice(1)), view: 'instances', receiver: null, pending: null, review: false };
  model.account ||= data.accounts[0];
  if (model.selected?.kind === 'phone' && model.selected.accountId !== model.account.id) model.selected = null;
  model.selected ||= model.account;
  if (['nas', 'resource'].includes(model.selected.kind)) model.view = 'resources';
  model.receiver = model.selected.kind === 'phone' ? model.selected : model.account;
  let marker;
  let connections = [];
  let drag;
  let zoom = 1;
  const viewportKey = 'cetus-relationship-viewport:' + data.selectedAccount;
  let savedViewport;
  try { savedViewport = JSON.parse(sessionStorage.getItem(viewportKey)); } catch { /* optional viewport state */ }
  const validZoom = value => Number.isFinite(value) && value >= .55 && value <= 1.5;
  if (validZoom(savedViewport?.zoom)) zoom = savedViewport.zoom;
  const activeAccess = entry => entry?.current === true;
  const edgeState = entry => entry?.current ? '当前有效' : entry?.desired === 'enabled' && entry.applied !== 'enabled' ? '待 Bridge 确认' : '受限';
  const nasPathState = (path, host) => {
    if (!host || host.approval !== 'approved' || host.status !== 'enabled') return '实例未启用';
    if (path.state !== 'ready') return label(path.state);
    return host.contact === 'offline' ? '实例离线' : host.contact === 'unobserved' ? '尚无实例联系' : label(path.state);
  };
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
    form.addEventListener('submit', () => { submit.disabled = true; });
    return form;
  }

  function plan(source, receiver) {
    if (model.account.status !== 'active') return null;
    if (source.kind === 'nas') {
      if (receiver.kind !== 'account' || source.accounts.includes(receiver.id)) return null;
      return { source, receiver, action: data.relationshipControl, fields: { type: 'nas.grant.set', resourceId: source.id, accountId: receiver.id, granted: 'yes' },
        title: '授予账号读取权限', impact: '账号可以经已验证且可连接的实例读取此共享目录。' };
    }
    if (source.kind === 'resource') {
      const host = nodes.get(source.hostId);
      if (receiver.kind !== 'account' || host?.approval !== 'approved' || host.status !== 'enabled'
        || source.grants.some(item => item.accountId === receiver.id && (item.desired || item.applied || item.pendingOperationId))) return null;
      return { source, receiver, action: data.control, fields: { type: 'resource.grant.set', target: source.hostId, resourceId: source.resourceId,
        accountId: receiver.id, granted: 'yes', expectedRevision: source.revision }, title: '授予接入资源访问', impact: '只变更这项资源的账号访问权。' };
    }
    if (source.kind !== 'host' || !source.settled || !source.mode || source.approval !== 'approved' || source.status !== 'enabled'
      || (source.mode === 'exclusive' && source.owner !== model.account.id)) return null;
    const membership = member(source, model.account);
    const fields = { target: source.id, expectedRevision: source.revision, status: 'enabled' };
    if (receiver.kind === 'account' && membership?.desired !== 'enabled') {
      return { source, receiver, action: data.control, fields: { ...fields, type: 'instance.member.set', accountId: receiver.id },
        title: '启用实例成员', impact: '账号获得实例成员资格。每台手机仍需单独授权。' };
    }
    if (receiver.kind === 'phone' && receiver.accountId === model.account.id && receiver.approval === 'approved' && receiver.status === 'enabled'
      && activeAccess(membership) && phoneGrant(source, receiver)?.desired !== 'enabled') {
      return { source, receiver, action: data.control, fields: { ...fields, type: 'instance.phone-grant.set', registrationId: receiver.id },
        title: '授权此手机', impact: '只授权选中的手机访问此实例。' };
    }
    return null;
  }

  function focus(node) {
    if (!node) return;
    model.pending = null;
    model.review = false;
    model.selected = node;
    if (node.kind === 'phone') {
      model.receiver = node;
      model.view = 'instances';
    } else if (node.kind === 'account') model.receiver = model.account;
    else if (node.kind === 'nas' || node.kind === 'resource') model.view = 'resources';
    render();
    document.querySelector('[data-node="' + node.id + '"]')?.focus({ preventScroll: true });
  }

  function confirm(next) {
    if (!next) return;
    model.pending = next;
    model.selected = next.fields.type === 'nas.path.set' ? next.source : next.receiver;
    model.review = false;
    render();
    get('confirm')?.focus();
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
    ctx.font = '600 11px system-ui';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const colors = { identity: '#3866ae', owner: '#724aa4', access: '#217565', pending: '#906015', blocked: '#a14e51' };
    for (const edge of connections) {
      const from = marker.get(edge.from)?.getBoundingClientRect();
      const to = marker.get(edge.to)?.getBoundingClientRect();
      if (!from || !to) continue;
      const x1 = from.right - viewport.left, x2 = to.left - viewport.left;
      const y1 = from.top - viewport.top + from.height / 2 + edge.offset;
      const y2 = to.top - viewport.top + to.height / 2 + edge.offset;
      const middle = (x1 + x2) / 2;
      const color = colors[edge.tone];
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.setLineDash(['pending', 'blocked'].includes(edge.tone) ? [4,4] : []);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      const loopY = edge.loop === undefined ? null : center.bottom - viewport.top - 15 - edge.loop * 19;
      if (loopY === null) ctx.bezierCurveTo(middle, y1, middle, y2, x2, y2);
      else {
        const step = 8 + edge.loop % 3 * 5;
        ctx.lineTo(x1 + step, y1);
        ctx.lineTo(x1 + step, loopY);
        ctx.lineTo(x2 - step, loopY);
        ctx.lineTo(x2 - step, y2);
        ctx.lineTo(x2, y2);
      }
      ctx.stroke();
      ctx.fillStyle = color;
      for (const [x, y] of [[x1,y1], [x2,y2]]) {
        ctx.beginPath();
        ctx.arc(x, y, 2.6, 0, 2 * Math.PI);
        ctx.fill();
      }
      const word = ctx.measureText(edge.label).width;
      const y = loopY ?? ((y1 + y2) / 2 - 10);
      ctx.fillStyle = '#f8fbfc';
      ctx.fillRect(middle - word / 2 - 3, y - 6, word + 6, 13);
      ctx.fillStyle = color;
      ctx.fillText(edge.label, middle, y);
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
    const edge = (from, to, label, tone, offset = 0, loop) => connections.push({ from: from.id, to: to.id, label, tone, offset, loop });
    const card = node => {
      const element = button('', () => focus(node), 'relationship-node');
      element.dataset.node = node.id;
      element.dataset.kind = node.kind;
      element.setAttribute('aria-pressed', String(node.id === model.selected.id));
      element.append(make('small', 'relationship-kind', label(node.kind)), make('strong', '', node.name));
      if (node.kind === 'account') element.append(make('small', '', '@' + node.username + ' · ' + label(node.status)));
      if (node.kind === 'phone') element.append(make('small', '', label(node.approval) + ' · ' + label(node.status)));
      if (node.kind === 'host') element.append(make('small', '', label(node.mode) + ' · ' + label(node.contact)));
      if (node.kind === 'resource') element.append(make('small', '', node.type + ' · ' + label(node.status)));
      marker.set(node.id, element);
      return element;
    };
    const column = (title, items, empty) => {
      const element = make('div', 'relationship-column');
      element.append(make('h2', '', title + ' · ' + items.length));
      const stack = make('div', 'relationship-stack');
      stack.append(...(items.length ? items.map(card) : [make('p', 'relationship-empty', empty)]));
      element.append(stack);
      graph.append(element);
    };
    if (model.view === 'resources') {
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
          edge(account, resource, granted ? '账号有权限' : '账号未授权', granted ? 'owner' : 'blocked');
          for (const path of resource.paths) {
            const host = nodes.get(path.hostId);
            if (!host) continue;
            const ready = nasPathState(path, host) === '可读取';
            edge(resource, host, ready ? '实例可读取' : '实例待就绪', ready ? 'access' : 'pending');
          }
        } else {
          const grant = resource.grants.find(item => item.accountId === account.id);
          edge(account, resource, grant?.applied ? '账号有权限' : grant?.pendingOperationId ? '授权待确认' : '账号未授权', grant?.applied ? 'owner' : grant?.pendingOperationId ? 'pending' : 'blocked');
          const host = nodes.get(resource.hostId);
          if (host) edge(resource, host, '实例上报', 'identity');
        }
      }
    } else {
      const hosts = data.hosts.filter(host => host.id === model.selected.id || host.owner === account.id || member(host, account)
        || host.grants.some(grant => grant.accountId === account.id));
      column('手机登记', phoneNodes, '暂无手机登记');
      column('账号', [account], '');
      column('DSH 实例', hosts, '暂无实例关系');
      for (const phone of phoneNodes) edge(phone, account, '登记账号', 'identity');
      for (const host of hosts) {
        const membership = member(host, account);
        if (host.owner === account.id) edge(account, host, '固定所有者', 'owner', membership ? -14 : 0);
        if (membership) edge(account, host, membership.current ? '实例成员' : membership.applied === null ? '成员待确认' : '成员受限',
          membership.current ? 'access' : membership.applied === null ? 'pending' : 'blocked', host.owner === account.id ? 14 : 0);
        for (const phone of phoneNodes) {
          const grant = phoneGrant(host, phone);
          if (grant) edge(phone, host, '手机授权 · ' + edgeState(grant), grant.current ? 'access' : grant.applied === null ? 'pending' : 'blocked', 11, loops++);
        }
      }
    }
    graph.style.paddingBottom = (30 + loops * 19) + 'px';
    graph.style.zoom = String(zoom);
    get('zoom').value = Math.round(zoom * 100) + '%';
    get('legend').textContent = model.view === 'resources' ? '账号授权 · 实例读取 · 虚线表示待处理或条件未满足' : '登记账号 · 固定所有者 · 实例成员 · 手机授权';
    requestAnimationFrame(draw);
  }

  function renderTrays() {
    const receiver = get('receiver');
    const active = document.activeElement === receiver;
    receiver.replaceChildren(...[model.account, ...matchingPhones()].map(node => {
      const option = make('option', '', node.name + ' · ' + label(node.kind));
      option.value = node.id;
      return option;
    }));
    receiver.value = model.receiver.id;
    if (active) receiver.focus({ preventScroll: true });
    const tray = (id, choices, target, empty) => {
      const container = get(id);
      container.replaceChildren();
      for (const source of choices) {
        const next = plan(source, target);
        if (!next) continue;
        const element = button(source.name, () => confirm(next), 'relationship-source');
        element.dataset.source = source.id;
        element.setAttribute('aria-label', source.name + ' · ' + next.title);
        element.addEventListener('pointerdown', event => beginDrag(event, element, next));
        container.append(element);
      }
      if (id === 'nas-tray') {
        const select = make('select', 'relationship-library');
        select.setAttribute('aria-label', '查看 NAS 共享目录');
        select.append(make('option', '', '查看 NAS 目录'));
        for (const resource of data.nas) {
          const option = make('option', '', resource.name);
          option.value = resource.id;
          select.append(option);
        }
        select.addEventListener('change', () => focus(nodes.get(select.value)));
        if (data.nas.length) container.append(select);
      }
      if (!container.childElementCount) container.append(make('small', '', empty));
    };
    tray('host-tray', data.hosts, model.receiver, '暂无可关联实例');
    tray('nas-tray', data.nas, model.account, '暂无待授权 NAS');
    tray('resource-tray', data.resources, model.account, '暂无待授权资源');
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
      details.append(make('h2', '', '待审核登记'));
      for (const item of pendingReviews()) {
        details.append(button(label(item.kind) + ' · ' + item.name, () => {
          if (item.kind === 'phone') model.account = nodes.get(item.accountId);
          model.view = 'instances';
          model.receiver = model.account;
          focus(item);
        }, 'relationship-item'));
      }
      if (!pendingReviews().length) details.append(make('p', '', '暂无待审核登记。'));
      return;
    }
    details.append(make('small', 'relationship-kind', label(node.kind)), make('h2', '', node.name));
    if (model.pending) {
      const next = model.pending;
      const heading = make('h3', '', '确认' + next.title);
      heading.id = 'relationship-confirm';
      heading.tabIndex = -1;
      const block = make('div', 'relationship-confirm');
      block.append(heading, facts([['接收方', next.receiver.name], ['关联对象', next.source.name]]), make('p', '', next.impact));
      const form = submitForm(next.action, next.action === data.control ? { ...next.fields, operationId: controlId() } : next.fields, '确认' + next.title);
      form.append(button('取消', () => { model.pending = null; render(); }));
      block.append(form);
      details.append(block);
    }
    if (node.href) details.append(link('打开完整详情', node.href));
    if (node.kind === 'account') {
      details.append(facts([['用户名', '@' + node.username], ['状态', label(node.status)]]));
      for (const host of data.hosts) {
        const row = member(host, node);
        if (row) details.append(button(host.name + ' · 实例成员 · ' + edgeState(row), () => focus(host), 'relationship-item'));
      }
    } else if (node.kind === 'phone') {
      details.append(facts([['登记账号', nodes.get(node.accountId)?.name || node.accountId], ['审核状态', label(node.approval)],
        ['访问状态', label(node.status)], ['Overlay', label(node.overlay)]]));
      for (const host of data.hosts) {
        const grant = phoneGrant(host, node);
        if (grant) details.append(button(host.name + ' · 手机授权 · ' + edgeState(grant), () => focus(host), 'relationship-item'));
      }
    } else if (node.kind === 'host') {
      details.append(facts([['模式', label(node.mode)], ['审核状态', label(node.approval)], ['访问状态', label(node.status)], ['连接', label(node.contact)]]));
      for (const phone of matchingPhones()) {
        const grant = phoneGrant(node, phone);
        if (grant) details.append(button(phone.name + ' · 手机授权 · ' + edgeState(grant), () => focus(phone), 'relationship-item'));
      }
    } else if (node.kind === 'nas') renderNas(node, details);
    else if (node.kind === 'resource') {
      details.append(facts([['类型', node.type], ['上报实例', nodes.get(node.hostId)?.name || node.hostId], ['连接', label(node.status)]]));
    }
    if ((node.kind === 'phone' || node.kind === 'host') && node.status !== 'revoked') renderReview(node, details);
  }

  function renderReview(node, details) {
    const wrapper = make('div', 'relationship-review-box');
    wrapper.append(make('h3', '', '登记审核'));
    const type = node.kind === 'phone' ? 'registration.approval.set' : 'instance.approval.set';
    const form = submitForm(data.control, { type, target: node.id, expectedRevision: node.revision, operationId: controlId() }, '保存审核决定');
    const heading = make('label', '', '审核决定');
    const selector = make('select');
    selector.name = 'approval';
    selector.required = true;
    for (const [value, text] of [['', '选择审核决定'], ['yes', '批准'], ['no', '拒绝']]) {
      const option = make('option', '', text);
      option.value = value;
      selector.append(option);
    }
    heading.append(selector);
    form.prepend(heading);
    wrapper.append(form);
    details.append(wrapper);
  }

  function renderNas(node, details) {
    const hasGrant = node.accounts.includes(model.account.id);
    details.append(facts([['资源 ID', node.id], ['当前账号', hasGrant ? '有读取权限' : '未授权']]), link('查看 NAS 审计', '/console/audit/' + node.id));
    const grantPlan = plan(node, model.account);
    if (grantPlan) details.append(button('授予当前账号读取权限', () => confirm(grantPlan), 'relationship-item'));
    if (hasGrant) details.append(button('撤销当前账号读取权限', () => confirm({ source: node, receiver: model.account,
      action: data.relationshipControl, fields: { type: 'nas.grant.set', resourceId: node.id, accountId: model.account.id, granted: 'no' },
      title: '撤销读取权限', impact: '此账号将无法再通过任何实例读取该共享目录。' }), 'relationship-item'));
    details.append(make('h3', '', '实例读取路径'));
    for (const path of node.paths) {
      const host = nodes.get(path.hostId);
      if (!host) continue;
      const pathState = nasPathState(path, host);
      const canConnect = activeAccess(member(host, model.account)) && matchingPhones().some(phone => usablePhone(phone) && activeAccess(phoneGrant(host, phone)));
      const available = model.account.status === 'active' && hasGrant && pathState === '可读取' && canConnect;
      const item = make('div', 'relationship-route');
      item.append(make('strong', '', host.name), badge(available ? 'App 有可用路径' : pathState !== '可读取' ? pathState : !hasGrant ? '账号未授权' : '暂无已授权手机可连接', available ? 'active' : 'pending'));
      item.append(button('移除此读取路径', () => confirm({ source: node, receiver: host, action: data.relationshipControl,
        fields: { type: 'nas.path.set', resourceId: node.id, hostId: host.id, enabled: 'no' },
        title: '移除读取路径', impact: '此实例将停止通过 App 提供该共享目录。' }), 'button-quiet'));
      details.append(item);
    }
    const selector = make('select');
    selector.setAttribute('aria-label', '新增读取实例');
    const none = make('option', '', '选择读取实例');
    none.value = '';
    selector.append(none);
    for (const host of data.hosts) {
      if (host.approval !== 'approved' || host.status !== 'enabled' || node.paths.some(path => path.hostId === host.id)) continue;
      const option = make('option', '', host.name);
      option.value = host.id;
      selector.append(option);
    }
    if (selector.options.length > 1) {
      const add = button('添加读取路径', () => {
        const host = nodes.get(selector.value);
        if (host) confirm({ source: node, receiver: host, action: data.relationshipControl,
          fields: { type: 'nas.path.set', resourceId: node.id, hostId: host.id, enabled: 'yes' },
          title: '添加读取路径', impact: '把此资源 ID 与本机只读挂载配置到所选 Bridge。收到读取上报后，已授权账号才能通过该实例浏览。' });
      });
      add.disabled = true;
      selector.addEventListener('change', () => { add.disabled = !selector.value; });
      const controls = make('div', 'relationship-form');
      controls.append(selector, add);
      details.append(controls);
    }
  }

  const pendingReviews = () => [...data.phones, ...data.hosts].filter(node => node.approval === 'pending' && node.status !== 'revoked');

  function render() {
    get('account').value = model.account.id;
    const create = get('create').querySelector('[name=workspaceAccount]');
    if (create) create.value = model.account.id;
    get('review-count').textContent = String(pendingReviews().length);
    get('instances').setAttribute('aria-pressed', String(model.view === 'instances'));
    get('resources').setAttribute('aria-pressed', String(model.view === 'resources'));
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
  get('account').addEventListener('change', event => {
    model.account = nodes.get(event.currentTarget.value);
    focus(model.account);
  });
  get('receiver').addEventListener('change', event => focus(nodes.get(event.currentTarget.value)));
  for (const view of ['instances', 'resources']) get(view).addEventListener('click', () => {
    model.view = view;
    focus(model.account);
  });
  get('review').addEventListener('click', () => { model.pending = null; model.review = !model.review; renderInspector(); });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && model.pending) { model.pending = null; render(); }
  });
  document.getElementById('relationship').hidden = false;
  new ResizeObserver(draw).observe(get('grid'));
  const canvasView = get('canvas');
  canvasView.addEventListener('scroll', () => requestAnimationFrame(draw), { passive: true });
  function changeZoom(next) {
    zoom = Math.max(.55, Math.min(1.5, next));
    renderGraph();
  }
  get('zoom-out').addEventListener('click', () => changeZoom(zoom / 1.15));
  get('zoom-in').addEventListener('click', () => changeZoom(zoom * 1.15));
  get('fit').addEventListener('click', () => {
    const width = get('grid').getBoundingClientRect().width / zoom;
    changeZoom(Math.min(1, canvasView.clientWidth / width));
    canvasView.scrollTo(0, 0);
  });
  document.getElementById('relationship').addEventListener('submit', () => {
    try { sessionStorage.setItem('cetus-relationship-viewport:' + model.account.id,
      JSON.stringify({ zoom, top: canvasView.scrollTop, left: canvasView.scrollLeft })); } catch { /* optional viewport state */ }
  });
  render();
  if (Number.isFinite(savedViewport?.left) && Number.isFinite(savedViewport?.top)) canvasView.scrollTo(savedViewport.left, savedViewport.top);
})();`;
