export const RELATIONSHIP_SCRIPT = String.raw `(() => {
  'use strict';
  const get = id => document.getElementById('relationship-' + id);
  const dataNode = get('data');
  if (!dataNode) return;
  const data = JSON.parse(dataNode.textContent);
  data.botNodes ||= [];
  data.bots ||= [];
  const nodes = new Map([...data.accounts, ...data.phones, ...data.hosts, ...data.resources, ...data.nas, ...data.botNodes, ...data.bots].map(node => [node.id, node]));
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
  model.account ||= data.accounts[0];
  if (model.selected?.kind === 'phone' && model.selected.accountId !== model.account.id) model.selected = null;
  model.selected ||= model.account;
  if (['nas', 'resource'].includes(model.selected.kind)) model.view = 'resources';
  else if (['botNode', 'bot'].includes(model.selected.kind)) model.view = 'bots';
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
  const nasPathState = (path, host) => {
    if (!host || host.approval !== 'approved' || host.status !== 'enabled') return '实例未启用';
    if (path.state !== 'ready') return label(path.state);
    return host.contact === 'offline' ? '实例离线' : host.contact === 'unobserved' ? '尚无实例联系' : label(path.state);
  };
  const member = (host, account) => host?.members.find(item => item.accountId === account.id);
  const phoneGrant = (host, phone) => host?.grants.find(item => item.registrationId === phone.id);
  const botGrant = (bot, account) => bot?.grants.find(item => item.accountId === account.id);
  const accountHasAnyBotGrant = account => data.bots.some(bot => bot.grants.some(g => g.accountId === account.id && g.status === 'enabled'));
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
    if (source.kind === 'bot') {
      const botNode = nodes.get(source.nodeId);
      const current = botGrant(source, receiver);
      if (receiver.kind !== 'account' || !botNode || botNode.approval !== 'approved' || botNode.status !== 'enabled'
        || source.status !== 'enabled' || current?.status === 'enabled') return null;
      const firstHint = !accountHasAnyBotGrant(receiver)
        ? ' 首次授予 Bot 访问权：请确保该账号使用的 App 已升级至 ' + (data.botMinAppVersion || '0.2.0') + ' 或更高版本。'
        : '';
      return { source, receiver, action: data.relationshipControl, fields: { type: 'bot.grant.set', nodeId: source.nodeId, botId: source.botId,
        accountId: receiver.id, status: 'enabled', role: 'user', operationId: controlId() },
        title: '授予账号 Bot 访问', impact: '该账号下已审核且启用的手机将可连接此 Bot。' + firstHint };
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
    const impact = isPhone ? '只变更这台手机访问所选实例的权限。'
      : enabled ? '账号获得实例成员资格。每台手机仍需单独授权。' : '该账号及其手机将无法继续访问此实例。';
    return { source: host, receiver, action: data.control, fields, title, impact };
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
    else if (node.kind === 'botNode' || node.kind === 'bot') model.view = 'bots';
    render();
    document.querySelector('[data-node="' + node.id + '"]')?.focus({ preventScroll: true });
  }

  function confirm(next) {
    if (!next) return;
    model.pending = next;
    model.selected = next.source;
    model.view = next.source.kind === 'host' ? 'instances' : (next.source.kind === 'bot' || next.source.kind === 'botNode') ? 'bots' : 'resources';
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
    const colors = { identity: '#8799af', owner: '#6d56c0', access: '#158470', pending: '#b17925', blocked: '#8a95a7' };
    for (const edge of connections) {
      const from = marker.get(edge.from)?.getBoundingClientRect();
      const to = marker.get(edge.to)?.getBoundingClientRect();
      if (!from || !to) continue;
      const x1 = from.right - viewport.left, x2 = to.left - viewport.left;
      const y1 = from.top - viewport.top + from.height / 2 + edge.offset * zoom;
      const y2 = to.top - viewport.top + to.height / 2 + edge.offset * zoom;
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
    const edge = (from, to, tone, offset = 0, loop) => connections.push({ from: from.id, to: to.id, tone, offset, loop });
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
        : node.kind === 'phone' ? label(node.approval) + ' · ' + label(node.status)
        : node.kind === 'host' ? label(node.mode) + ' · ' + label(node.contact)
        : node.kind === 'botNode' ? label(node.approval) + ' · ' + label(node.contact)
        : node.kind === 'bot' ? node.botId + ' · ' + label(node.status)
        : node.kind === 'nas' ? '共享目录' : node.type + ' · ' + label(node.status);
      title.append(make('small', '', subtitle));
      identity.append(title);
      element.append(identity);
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
      const visibleBots = data.bots.filter(b => b.id === model.selected.id || b.nodeId === model.selected.id || botGrant(b, account));
      const botNodeIds = new Set(visibleBots.map(b => b.nodeId));
      if (model.selected.kind === 'botNode') botNodeIds.add(model.selected.id);
      const visibleNodes = data.botNodes.filter(n => botNodeIds.has(n.id) || n.approval === 'pending');
      column('账号', [account], '');
      column('Bot', visibleBots, '暂无已授权 Bot');
      column('Bot 节点', visibleNodes, '暂无已登记 Bot 节点');
      for (const bot of visibleBots) {
        const grant = botGrant(bot, account);
        if (grant) edge(account, bot, grant.applied ? 'access' : grant.status === 'enabled' ? 'pending' : 'blocked');
        const botNode = nodes.get(bot.nodeId);
        if (botNode) edge(bot, botNode, 'identity');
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
          edge(account, resource, granted ? 'owner' : 'blocked');
          for (const path of resource.paths) {
            const host = nodes.get(path.hostId);
            if (!host) continue;
            const ready = nasPathState(path, host) === '可读取';
            edge(resource, host, ready ? 'access' : 'pending');
          }
        } else {
          const grant = resource.grants.find(item => item.accountId === account.id);
          edge(account, resource, grant?.applied ? 'owner' : grant?.pendingOperationId ? 'pending' : 'blocked');
          const host = nodes.get(resource.hostId);
          if (host) edge(resource, host, 'identity');
        }
      }
    } else {
      const hosts = data.hosts.filter(host => host.id === model.selected.id || host.owner === account.id || member(host, account)
        || host.grants.some(grant => grant.accountId === account.id));
      column('手机登记', phoneNodes, '暂无手机登记');
      column('账号', [account], '');
      column('DSH 实例', hosts, '暂无实例关系');
      for (const phone of phoneNodes) edge(phone, account, 'identity');
      for (const host of hosts) {
        const membership = member(host, account);
        const owns = host.owner === account.id;
        if (owns) edge(account, host, 'owner', membership ? -6 : 0);
        if (membership) edge(account, host, accessTone(membership), owns ? 6 : 0);
        if (model.selected.kind === 'phone') {
          const grant = phoneGrant(host, model.selected);
          if (grant) edge(model.selected, host, accessTone(grant), 21, loops++);
        }
      }
    }
    graph.style.paddingBottom = (24 + loops * 16) + 'px';
    graph.style.zoom = String(zoom);
    get('zoom').value = Math.round(zoom * 100) + '%';
    const legend = model.view === 'resources' ? [['owner', '账号授权'], ['access', '实例读取'], ['identity', '实例上报']]
      : model.view === 'bots' ? [['access', '已生效 Bot 授权'], ['identity', '所属 Bot 节点']]
      : [['identity', '手机登记'], ['owner', '固定所有者'], ['access', model.selected.kind === 'phone' ? '成员与手机授权' : '实例成员']];
    get('legend').replaceChildren(...[...legend, ['pending', '待同步或不可用']].map(([tone, text]) => make('span', 'legend-' + tone, text)));
    requestAnimationFrame(draw);
  }

  function renderTrays() {
    const receiver = get('receiver');
    const instances = model.view === 'instances';
    const resourcesView = model.view === 'resources';
    const botsView = model.view === 'bots';
    receiver.closest('label').hidden = !instances;
    get('host-shelf').hidden = !instances;
    get('nas-shelf').hidden = !resourcesView;
    get('resource-shelf').hidden = !resourcesView;
    get('bot-shelf').hidden = !botsView;
    get('create').hidden = !resourcesView;
    const active = document.activeElement === receiver;
    receiver.replaceChildren(...[model.account, ...matchingPhones()].map(node => {
      const option = make('option', '', node.name + ' · ' + label(node.kind));
      option.value = node.id;
      return option;
    }));
    receiver.value = model.receiver.id;
    if (active) receiver.focus({ preventScroll: true });
    const explainUnavailable = (source, target) => {
      if (model.account.status !== 'active') return '账号未启用';
      if (source.kind === 'host') {
        if (source.approval !== 'approved') return '电脑待审核';
        if (source.status !== 'enabled') return '电脑已停用';
        if (!source.mode) return '需先在电脑详情绑定固定所有者';
        if (!source.settled) return '等待 Bridge 策略同步';
        if (source.mode === 'exclusive' && source.owner !== model.account.id) return '归属其他账号独享';
        if (target.kind === 'phone' && (target.approval !== 'approved' || target.status !== 'enabled')) return '手机需先批准启用';
        if (target.kind === 'phone' && !activeAccess(member(source, model.account))) return '需先启用账号实例成员资格';
      } else if (source.kind === 'bot') {
        const botNode = nodes.get(source.nodeId);
        if (!botNode || botNode.approval !== 'approved') return '所属 Bot 节点待审核';
        if (botNode.status !== 'enabled') return '所属 Bot 节点已停用';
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
      if (id === 'bot-tray') {
        const select = make('select', 'relationship-library');
        select.setAttribute('aria-label', '查看 Bot 节点');
        select.append(make('option', '', '查看 Bot 节点'));
        for (const botNode of data.botNodes) {
          const option = make('option', '', botNode.name + ' · ' + label(botNode.approval));
          option.value = botNode.id;
          select.append(option);
        }
        select.addEventListener('change', () => focus(nodes.get(select.value)));
        if (data.botNodes.length) container.append(select);
      }
      if (!container.childElementCount) {
        if (blocked.length) {
          const hint = blocked.slice(0, 3).map(([src, reason]) => src.name + '（' + reason + '）').join('；');
          container.append(make('small', '', '暂不可直接连线：' + hint));
        } else {
          container.append(make('small', '', empty));
        }
      }
    };
    if (instances) tray('host-tray', data.hosts, model.receiver, '暂无可关联实例。点击画布中的实例可查看和变更现有权限。');
    else if (botsView) tray('bot-tray', data.bots, model.account, '暂无待授权 Bot。审核并启用 Bot 节点后可在此为账号连线授权。');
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
      details.append(make('h2', '', '设备审核'), make('p', 'muted', '管理员账号无需审核。此处处理手机和实例的设备登记。'));
      for (const item of pendingReviews()) {
        details.append(button(label(item.kind) + ' · ' + item.name, () => {
          if (item.kind === 'phone') model.account = nodes.get(item.accountId);
          model.view = item.kind === 'botNode' ? 'bots' : 'instances';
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
    if (node.kind === 'account') {
      details.append(facts([['账号角色', node.role === 'admin' ? '管理员' : '普通用户'], ['状态', label(node.status)]]));
      const hosts = data.hosts.filter(host => member(host, node));
      if (hosts.length) details.append(make('h3', '', '实例成员'));
      for (const host of hosts) renderRelationLink(details, host, member(host, node));
    } else if (node.kind === 'phone') {
      details.append(facts([['登记账号', nodes.get(node.accountId)?.name || node.accountId], ['设备审核', label(node.approval)],
        ['访问状态', label(node.status)], ['入网状态', node.overlay ? label(node.overlay) : '尚未入网']]));
      const hosts = data.hosts.filter(host => phoneGrant(host, node) || plan(host, node));
      if (hosts.length) details.append(make('h3', '', '实例授权'));
      for (const host of hosts) renderRelationLink(details, host, phoneGrant(host, node));
    } else if (node.kind === 'host') renderHostAccess(node, details);
    else if (node.kind === 'nas') renderNas(node, details);
    else if (node.kind === 'botNode') renderBotNode(node, details);
    else if (node.kind === 'bot') renderBot(node, details);
    else if (node.kind === 'resource') {
      details.append(facts([['类型', node.type], ['上报实例', nodes.get(node.hostId)?.name || node.hostId], ['连接', label(node.status)]]));
    }
    if ((node.kind === 'phone' || node.kind === 'host') && node.status !== 'revoked') renderReview(node, details);
    if (node.href) {
      const more = link('打开完整详情', node.href);
      more.className = 'relationship-more';
      details.append(more);
    }
  }

  function renderRelationLink(details, host, entry) {
    const item = button('', () => focus(host), 'relationship-item relationship-access-link');
    item.append(make('span', '', host.name), badge(accessState(entry, host), 'relation-' + accessTone(entry)));
    details.append(item);
  }

  function renderHostAccess(host, details) {
    details.append(facts([['连接', label(host.contact)], ['策略同步', syncState[host.sync]], ['设备审核', label(host.approval)], ['访问状态', label(host.status)]]));
    if (!host.settled) {
      const sync = make('p', 'relationship-sync');
      sync.append('恢复或新增授权需等 Bridge 回执。', link('查看同步记录', host.href + '/operations'), ' · ',
        link('刷新状态', '/console/relationships/' + model.account.id + '#' + host.id));
      details.append(sync);
    }
    const access = (receiver, entry) => {
      const row = make('div', 'relationship-access-row');
      const headline = make('div', 'relationship-access-link');
      headline.append(make('strong', '', receiver.name), badge(accessState(entry, host), 'relation-' + accessTone(entry)));
      row.append(headline);
      const change = plan(host, receiver);
      const stop = entry?.desired === 'enabled' ? instancePermission(host, receiver, false) : null;
      const actions = make('div', 'relationship-form');
      for (const action of [change, stop]) if (action) actions.append(button(action.title, () => confirm(action), stop === action ? 'button-quiet' : ''));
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
    const isPending = node.approval === 'pending';
    const wrapper = make(isPending ? 'div' : 'details', 'relationship-review-box');
    wrapper.append(make(isPending ? 'h3' : 'summary', '', isPending ? '处理设备登记' : '更改设备审核决定'));
    const type = node.kind === 'phone' ? 'registration.approval.set' : 'instance.approval.set';
    const form = submitForm(data.control, { type, target: node.id, expectedRevision: node.revision, operationId: controlId() }, '保存审核决定');
    const heading = make('label', '', '审核决定');
    const selector = make('select');
    selector.name = 'approval';
    selector.required = true;
    for (const [value, text] of [['', '选择审核决定'], ['yes', '批准'], ['no', '拒绝']]) {
      if ((value === 'yes' && node.approval === 'approved') || (value === 'no' && node.approval === 'rejected')) continue;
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

  function renderBotNode(node, details) {
    details.append(facts([
      ['节点 ID', node.id],
      ['传输通道', node.transport],
      ['在线状态', label(node.contact)],
      ['节点审核', label(node.approval)],
      ['访问状态', label(node.status)],
      ['策略修订', node.appliedRevision + ' / ' + node.revision + ' · ' + label(node.policy)],
      ['运行时版本', node.runtimeVersion],
      ['个人 Bot 名额已占用', String(node.personalBotCount)],
    ]));
    if (node.status !== 'revoked') {
      const isPending = node.approval === 'pending';
      const box = make(isPending ? 'div' : 'details', 'relationship-review-box');
      box.append(make(isPending ? 'h3' : 'summary', '', isPending ? '审核 Bot 节点' : '更改 Bot 节点审核'));
      const reviewForm = submitForm(data.relationshipControl, {
        type: 'bot.node.approval.set', nodeId: node.id, expectedRevision: node.revision, operationId: controlId(),
      }, '保存审核决定');
      const heading = make('label', '', '审核决定');
      const selector = make('select');
      selector.name = 'approval';
      selector.required = true;
      for (const [value, text] of [['', '选择审核决定'], ['yes', '批准'], ['no', '拒绝']]) {
        if ((value === 'yes' && node.approval === 'approved') || (value === 'no' && node.approval === 'rejected')) continue;
        const option = make('option', '', text);
        option.value = value;
        selector.append(option);
      }
      heading.append(selector);
      reviewForm.prepend(heading);
      box.append(reviewForm);
      details.append(box);

      const statusBox = make('details', 'relationship-review-box');
      statusBox.append(make('summary', '', '启停或吊销节点'));
      const statusForm = submitForm(data.relationshipControl, {
        type: 'bot.node.status.set', nodeId: node.id, expectedRevision: node.revision, operationId: controlId(),
      }, '更新节点状态');
      const statusLabel = make('label', '', '目标状态');
      const statusSel = make('select');
      statusSel.name = 'status';
      statusSel.required = true;
      for (const [value, text] of [['enabled', '启用'], ['disabled', '停用'], ['revoked', '永久吊销']]) {
        if (value === node.status) continue;
        const option = make('option', '', text);
        option.value = value;
        statusSel.append(option);
      }
      statusLabel.append(statusSel);
      statusForm.prepend(statusLabel);
      statusBox.append(statusForm);
      details.append(statusBox);
    }
    const nodeBots = data.bots.filter(b => b.nodeId === node.id);
    details.append(make('h3', '', '上报 Bot 目录'));
    if (!nodeBots.length) details.append(make('p', 'muted', '该节点尚未上报 Bot。'));
    for (const bot of nodeBots) {
      const item = button('', () => focus(bot), 'relationship-item relationship-access-link');
      item.append(make('span', '', bot.name), badge(label(bot.status), bot.status === 'enabled' ? 'relation-access' : 'relation-blocked'));
      details.append(item);
    }
  }

  function renderBot(bot, details) {
    const botNode = nodes.get(bot.nodeId);
    const grant = botGrant(bot, model.account);
    details.append(facts([
      ['Bot ID', bot.botId],
      ['所属节点', botNode?.name || bot.nodeId],
      ['简介', bot.description || '无'],
      ['状态', label(bot.status)],
      ['能力包', bot.capabilityPacks.length ? bot.capabilityPacks.join(', ') : '无'],
      ['允许模型', bot.allowedModels.length ? bot.allowedModels.join(', ') : '无'],
      ['当前账号授权', grant ? label(grant.status) + (grant.applied ? ' · 已同步' : ' · 待同步') : '未授权'],
    ]));
    const grantPlan = plan(bot, model.account);
    if (grantPlan) details.append(button('授予当前账号访问权', () => confirm(grantPlan), 'relationship-item'));
    if (grant && grant.status === 'enabled') {
      details.append(button('撤销当前账号 Bot 授权', () => confirm({
        source: bot, receiver: model.account, action: data.relationshipControl,
        fields: { type: 'bot.grant.set', nodeId: bot.nodeId, botId: bot.botId, accountId: model.account.id, status: 'revoked', role: grant.role, operationId: controlId() },
        title: '撤销 Bot 授权', impact: '该账号将立即失去此 Bot 的访问权限，进行中的会话与定时任务将被挂起。',
      }), 'relationship-item'));
    }
    if (botNode) details.append(button('查看所属节点：' + botNode.name, () => focus(botNode), 'button-quiet'));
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
        badge(pb.enabled ? '个人 Bot 自建：已开启' : '个人 Bot 自建：已关闭', pb.enabled ? 'active' : 'off'),
        make('span', '', '名额已占用 ' + pb.used + ' / ' + pb.limit),
        make('small', 'muted', '默认节点 ' + pb.nodeId + ' / ' + pb.templateId),
      );
    } else {
      info.append(badge('个人 Bot 自建：未开启', ''), make('small', 'muted', '可在账号详情中分配节点模板与名额'));
    }
    const manage = link('管理自建配额 →', model.account.href + '#personal-bots');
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
  if (accountFilter) {
    accountFilter.addEventListener('input', () => {
      const q = accountFilter.value.trim().toLowerCase();
      const select = get('account');
      for (const option of select.options) {
        option.hidden = Boolean(q) && !option.textContent.toLowerCase().includes(q) && option.value !== model.account.id;
      }
    });
  }
  get('account').addEventListener('change', event => {
    model.account = nodes.get(event.currentTarget.value);
    focus(model.account);
  });
  get('receiver').addEventListener('change', event => focus(nodes.get(event.currentTarget.value)));
  for (const view of ['instances', 'resources', 'bots']) get(view).addEventListener('click', () => {
    model.view = view;
    focus(model.account);
  });
  get('review').addEventListener('click', () => {
    model.pending = null;
    model.review = !model.review;
    render();
    if (model.review && matchMedia('(max-width: 1060px)').matches) get('inspector').scrollIntoView({ block: 'start' });
  });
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
  function fitCanvas() {
    const width = get('grid').getBoundingClientRect().width / zoom;
    changeZoom(Math.min(1, canvasView.clientWidth / width));
    canvasView.scrollTo(0, 0);
  }
  get('fit').addEventListener('click', fitCanvas);
  document.getElementById('relationship').addEventListener('submit', () => {
    try { sessionStorage.setItem('cetus-relationship-viewport:' + model.account.id,
      JSON.stringify({ zoom, top: canvasView.scrollTop, left: canvasView.scrollLeft })); } catch { /* optional viewport state */ }
  });
  render();
  if (Number.isFinite(savedViewport?.left) && Number.isFinite(savedViewport?.top)) canvasView.scrollTo(savedViewport.left, savedViewport.top);
  else if (canvasView.scrollWidth > canvasView.clientWidth) fitCanvas();
})();`;
