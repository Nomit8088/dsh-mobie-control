'use strict';

const $ = (selector, parent = document) => parent.querySelector(selector);
const fixture = JSON.parse($('#app-fixture').textContent);
const screen = $('#screen');
const phone = $('#phone');
const modal = $('#modal');
const brand = $('.wordmark img').getAttribute('src');
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
const demoAccount = 'demo@cetus.example';
const demoPassword = 'cetus-demo';
const stages = [
  ['login', '登录', '平台账号与密码', 'key'], ['admission', '手机接入', '登记与审核', 'phone'],
  ['home', '选择电脑', '托管实例与权限', 'laptop'], ['sessions', '工作区与会话', '筛选与新建', 'folder'],
  ['chat', '会话窗口', '对话、活动与发送方式', 'chat'], ['demo', '离线演示', '思考、审批与交付', 'chat'],
  ['settings', '设置', '账号、外观与更新', 'settings'],
];
const scenarios = [
  ['multiple', '多台实例 · 手动选择'], ['single', '单台可用 · 自动连接'], ['none', '没有已分配实例'],
  ['denied', '手机缺少实例授权'], ['query-error', '无法查询电脑'], ['blocked', '手机接入受限'],
];
const phases = {
  idle: ['正在查询手机登记', '', 'busy'],
  unregistered: ['尚未登记', '登记此手机后，管理员可以为你分配实例。', ''],
  pending: ['等待管理员审核', '登记已提交。审核通过后，Cetus 会自动连接托管网络。', 'warn'],
  blocked: ['手机暂时无法接入', '请联系管理员核对登记和网络状态。', 'danger'],
  enrolling: ['正在连接托管网络', '', 'busy'],
  reporting: ['正在确认网络节点', '', 'busy'],
  retrying: ['正在重试接入', '暂时无法确认接入状态。', 'busy'],
};
const paths = {
  key: 'M14 9a4 4 0 1 0-3 3.9L2 22h5v-3h3v-3l4-4M17 7h.01',
  phone: 'M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm3 17h2',
  laptop: 'M4 17V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v11M2 17h20l-1 3H3z',
  folder: 'M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z',
  chat: 'M21 11q0 7-8 8H8l-5 3v-6q-1-2-1-5 0-7 9-8 10 0 10 8Z',
  settings: 'm9 3-1 3-3 1-2 3 2 2v3l2 3h3l2 3 3-1 1-3 3-1 2-3-2-2V8l-2-3h-3L12 2Zm3 6a3 3 0 1 1 0 6 3 3 0 0 1 0-6Z',
  menu: 'M3 6h18M3 12h18M3 18h18', search: 'M15 15l5 5M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
  refresh: 'M20 7v5h-5M20 12a8 8 0 1 0-2 6', down: 'm6 9 6 6 6-6', left: 'm15 5-7 7 7 7',
  right: 'm9 5 7 7-7 7', plus: 'M12 5v14M5 12h14', close: 'm6 6 12 12M18 6 6 18',
  more: 'M5 12h.01M12 12h.01M19 12h.01', tune: 'M6 4v4m0 4v8m6-16v9m0 4v3m6-16v2m0 4v10M3 8h6m0 5h6m0-7h6',
  send: 'M12 19V5M6 11l6-6 6 6', attach: 'm8 13 6-6a3 3 0 0 1 4 4l-8 8a5 5 0 1 1-7-7l8-8',
  clock: 'M12 6v6l4 2M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z',
  power: 'M12 2v10m5-8a8 8 0 1 1-10 0', file: 'M5 21V3h9l5 5v13zm9-18v6h5M8 13h8m-8 4h6',
  wifi: 'M2 8a15 15 0 0 1 20 0M5 12a10 10 0 0 1 14 0m-11 4q4-4 8 0m-4 4h.01',
  battery: 'M2 7h18v10H2zm20 3v4M5 10h11v4H5z', info: 'M12 10v7m0-10h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z',
  stop: 'M7 7h10v10H7z', mic: 'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0Zm-3 6v1a6 6 0 0 0 12 0v-1m-6 7v3m-3 0h6',
  bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0',
};
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const icon = (name) => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"></path></svg>`;
const data = (action, value = '') => `data-action="${action}"${value ? ` data-value="${esc(value)}"` : ''}`;
const button = (title, action, { style = '', symbol = '', value = '', disabled = false } = {}) => `<button type="button" class="btn ${style}" ${data(action, value)} ${disabled ? 'disabled' : ''}>${symbol ? icon(symbol) : ''}${esc(title)}</button>`;
const iconButton = (title, symbol, action, value = '', disabled = false) => `<button type="button" class="icon-btn" aria-label="${esc(title)}" ${data(action, value)} ${disabled ? 'disabled' : ''}>${icon(symbol)}</button>`;
const pill = (title, action, value = '', symbol = '', selected, disabled = false) => `<button type="button" class="pill" ${data(action, value)} ${selected === undefined ? '' : `aria-pressed="${selected}"`} ${disabled ? 'disabled' : ''}>${symbol ? icon(symbol) : ''}${esc(title)}</button>`;
const dot = (type = '') => `<span class="status-dot ${type}" aria-hidden="true"></span>`;
const row = (title, action, { note = '', symbol = '', value = '', disabled = false, selected, danger = false, arrow = false } = {}) => `<button type="button" class="row${danger ? ' danger' : ''}" ${data(action, value)} ${disabled ? 'disabled' : ''} ${selected === undefined ? '' : `aria-pressed="${selected}"`}>${symbol ? icon(symbol) : ''}<span class="row-text"><span>${esc(title)}</span>${note ? `<small class="sub">${esc(note)}</small>` : ''}</span>${arrow ? icon('right') : ''}</button>`;
const submit = (title, disabled = false) => `<button type="submit" class="btn primary" ${disabled ? 'disabled' : ''}>${esc(title)}</button>`;
const textInput = (name, label, settings = {}) => `<label class="field"><span${settings.hideLabel ? ' class="sr-only"' : ''}>${esc(label)}</span><input name="${name}" type="${settings.type ?? 'text'}" value="${esc(settings.value)}" placeholder="${esc(settings.placeholder)}" ${settings.autocomplete ? `autocomplete="${settings.autocomplete}"` : ''} ${settings.required ? 'required' : ''} maxlength="${settings.max ?? 200}"></label>`;
const textarea = (name, label, value = '', placeholder = '', max = 4000) => `<label class="field"><span class="sr-only">${esc(label)}</span><textarea name="${name}" placeholder="${esc(placeholder)}" rows="${name === 'message' ? 1 : 3}" maxlength="${max}">${esc(value)}</textarea></label>`;
const entry = (title, content) => `<div class="scroll entry"><div class="entry-content"><div><div class="brand"><img src="${brand}" alt="">Cetus</div><h2 tabindex="-1">${title}</h2></div>${content}</div></div>`;
const titled = (title, { subtitle = '', status = '', extra = '', chat = false, back = 'back' } = {}) => `<div class="toolbar titled${chat ? ' chat' : ''}">${iconButton('返回', 'left', back)}<div class="title"><h2 tabindex="-1" class="truncate">${esc(title)}</h2>${subtitle || status ? `<div class="title-meta"><p class="sub truncate">${esc(subtitle)}</p>${status}</div>` : ''}</div>${extra}</div>`;
const homeToolbar = (connected) => `<div class="toolbar home">${iconButton('打开菜单', 'menu', 'drawer')}<img src="${brand}" alt="Cetus">${connected ? iconButton('搜索会话', 'search', 'search-open') : iconButton('刷新电脑', 'refresh', 'hosts-refresh')}</div>`;
const visible = (items, selected) => items.map(([value, label]) => `<option value="${esc(value)}" ${value === selected ? 'selected' : ''}>${esc(label)}</option>`).join('');

function freshState(scenario = 'multiple') {
  return {
    route: 'login', phase: 'unregistered', scenario, account: demoAccount, username: '', loginError: '', busy: false,
    hosts: structuredClone(fixture.hosts), host: '', connecting: '', tried: false, hostError: '', hostScroll: 0, workspace: '', session: '',
    search: false, query: '', results: null, drafts: new Map(), scroll: new Map(), sequence: 0,
    theme: 'system', font: 'standard', simple: false, platformDiagnostics: false, diagnostics: false,
    permissions: {}, sourceEnabled: {}, accessPaused: false, confirmSubmission: true, audit: [], source: 'local',
    update: 'idle', progress: 0, updateCase: 'available', files: [], assistant: [], assistantModel: '', subpageBack: 'settings',
    pendingFocus: '', approvalConfirm: false, chatScroll: new Map(), draftFiles: new Map(),
    overview: null, overviewBusy: false, ack: 'accepted', following: true, chatNotice: '', demo: null,
    detailHostId: '', webhookBack: 'notifications', webhookHostId: '', webhookScopeFilter: 'all',
    webhookDraft: null, computerPrefs: {},
    webhooks: [
      {
        id: 'wh_demo_1',
        name: '工作飞书群',
        channel: 'feishu',
        urlMask: 'https://open.feishu.cn/open-apis/***',
        hasSecret: true,
        enabled: true,
        hostIds: ['desk'],
        kinds: ['approval/request', 'question/request'],
        whenOfflineOnly: true,
        cooldownSeconds: 0,
        circuitOpen: false,
        lastError: '',
      },
      {
        id: 'wh_demo_2',
        name: '个人 Bark',
        channel: 'bark',
        urlMask: 'https://api.day.app/***',
        hasSecret: false,
        enabled: true,
        hostIds: [],
        kinds: ['approval/request', 'question/request', 'session/turn-ended'],
        whenOfflineOnly: true,
        cooldownSeconds: 30,
        circuitOpen: false,
        lastError: '',
      },
    ],
  };
}
let state = freshState();
let sheet = null;
let generation = 0;
let toastTimer;
const host = () => state.hosts.find((item) => item.id === state.host);
const session = (id = state.session) => host()?.sessions.find((item) => item.id === id);
const workspaceName = (id) => host()?.workspaces.find((item) => item.id === id)?.name ?? '未分组';
const draftKey = () => `${state.host}/${state.session}`;
const listedHosts = () => state.scenario === 'none' || state.scenario === 'query-error' ? [] : state.scenario === 'single' ? state.hosts.filter((item) => item.id === 'desk' || item.status === 'offline') : state.hosts;
const stepForRoute = () => state.route === 'home' && state.host ? 'sessions' : ['device', 'assistant', 'notifications', 'computers', 'computer_detail', 'webhooks'].includes(state.route) ? 'settings' : state.route;

function later(fn, delay) {
  const owner = generation;
  setTimeout(() => { if (generation === owner) fn(); }, delay);
}
function toast(message) {
  const target = $('#toast');
  clearTimeout(toastTimer);
  target.textContent = message;
  target.hidden = false;
  toastTimer = setTimeout(() => { target.hidden = true; }, 2500);
}
function reset(scenario = state.scenario) {
  generation += 1;
  state = freshState(scenario);
  closeSheet();
  $('#toast').hidden = true;
}
function applyAppearance() {
  phone.dataset.scheme = state.theme === 'system' ? (systemTheme.matches ? 'dark' : 'light') : state.theme;
  phone.dataset.simple = String(state.simple);
  phone.style.setProperty('--scale', { small: .9, standard: 1, large: 1.13 }[state.font]);
}
function drawControls() {
  const stage = stepForRoute();
  $('#steps').innerHTML = stages.map(([id, title, hint, mark]) => `<li><button type="button" class="stage" ${data('stage', id)} ${stage === id ? 'aria-current="step"' : ''}>${icon(mark)}<span><strong>${title}</strong><small>${hint}</small></span></button></li>`).join('');
  const actions = [['reset', '重新开始']];
  if (state.route === 'login') actions.unshift(['demo-fill', '填入演示账号']);
  if (state.route === 'admission' && state.phase === 'pending') actions.unshift(['approve-phone', '模拟管理员批准']);
  if (state.route === 'chat' && host().write) {
    actions.unshift(['follow-toggle', state.following ? '模拟更新断开' : '模拟更新恢复']);
    if (session().running) actions.unshift(['turn-end', '模拟当前回合结束']);
  }
  const sendCases = state.route === 'chat' && host().write ? `<label for="ack" class="sub">发送结果</label><select id="ack">${visible([['accepted','已确认'],['unknown','确认超时'],['rejected','主机拒绝']], state.ack)}</select>` : '';
  $('#controls').innerHTML = `<label class="sr-only" for="scenario">实例场景</label><select id="scenario">${visible(scenarios, state.scenario)}</select>${sendCases}<div class="actions">${actions.map(([action, name]) => `<button class="deck-action" type="button" ${data(action)}>${name}</button>`).join('')}</div>${state.route === 'settings' ? `<label for="update-case" class="sub">Gateway 更新结果</label><select id="update-case" ${['checking','downloading','verifying'].includes(state.update) ? 'disabled' : ''}>${visible([['available','有可用版本'],['current','已是最新版本'],['invalid','清单签名无效']], state.updateCase)}</select>` : ''}`;
}
function render(focus = false) {
  const previous = $('.scroll', screen)?.scrollTop ?? 0;
  const last = document.activeElement;
  const focusAction = last?.closest('button[data-action]');
  const editingMessage = last?.matches('textarea[name="message"]') && screen.contains(last);
  const caret = editingMessage ? [last.selectionStart, last.selectionEnd] : [];
  const routeChanged = screen.dataset.route !== state.route;
  const transcriptId = state.route === 'chat' ? draftKey() : state.route === 'demo' ? 'demo' : '';
  const openGroups = new Set(transcriptId && screen.dataset.transcript === transcriptId ? [...screen.querySelectorAll('.tool-group[open]')].map((group) => group.dataset.message) : []);
  applyAppearance();
  drawControls();
  const views = { login: loginPage, admission: admissionPage, home: homePage, chat: chatPage, demo: demoPage, settings: settingsPage, device: devicePage, assistant: assistantPage, notifications: notificationsPage, computers: computersPage, computer_detail: computerDetailPage, webhooks: webhooksPage };
  screen.innerHTML = views[state.route]();
  screen.dataset.route = state.route;
  screen.dataset.transcript = transcriptId;
  for (const group of screen.querySelectorAll('.tool-group')) group.open = openGroups.has(group.dataset.message);
  const scroller = $('.scroll', screen);
  if (scroller) scroller.scrollTop = routeChanged ? (state.route === 'home' ? state.scroll.get(state.host) ?? 0 : 0) : previous;
  const rail = $('.computer-rail', screen);
  if (rail) rail.scrollLeft = state.hostScroll;
  $('#screen-caption').textContent = `Cetus · ${{ login: '登录平台账号', admission: '手机接入', home: state.host ? `${host().name} · 工作区与会话` : '选择电脑', chat: '独立会话窗口', demo: '离线演示', settings: '设置', device: '手机能力与授权', assistant: '本地助手', notifications: '通知与后台', computers: '电脑管理', computer_detail: '电脑设置', webhooks: 'Webhook 离线提醒' }[state.route]}`;
  syncLatestShortcut();
  if (focus && !modal.open) $('h2', screen)?.focus({ preventScroll: true });
  else if (!routeChanged && editingMessage && !modal.open) {
    const message = $('textarea[name="message"]', screen);
    message?.focus({ preventScroll: true });
    message?.setSelectionRange(...caret);
  } else if (focusAction && !focusAction.isConnected && !modal.open) {
    const replacement = [...document.querySelectorAll('button[data-action]')].find((item) => item.dataset.action === focusAction.dataset.action && item.dataset.value === focusAction.dataset.value);
    replacement?.focus({ preventScroll: true });
  }
}
function go(route) {
  if (state.route === 'home') state.scroll.set(state.host, $('.scroll', screen)?.scrollTop ?? 0);
  if (state.route === 'chat') state.chatScroll.set(draftKey(), $('.messages', screen)?.scrollTop ?? 0);
  if (state.route === 'demo' && route !== 'demo') state.demo = null;
  state.route = route;
  closeSheet();
  render(true);
}
function positionSheet() {
  const box = phone.getBoundingClientRect();
  const edge = phone.clientLeft;
  phone.style.setProperty('--phone-x', `${box.left + edge}px`);
  phone.style.setProperty('--phone-top', `${box.top + edge}px`);
  phone.style.setProperty('--phone-w', `${phone.clientWidth}px`);
  phone.style.setProperty('--phone-h', `${phone.clientHeight}px`);
  phone.style.setProperty('--phone-bottom', `${Math.max(0, innerHeight - box.top - edge - phone.clientHeight)}px`);
}
function openSheet(kind, value = '') {
  const opener = sheet?.opener ?? document.activeElement;
  sheet = { kind, value, opener };
  renderSheet();
}
function renderSheet() {
  const [title, subtitle, contents] = sheetContents();
  modal.classList.toggle('drawer', sheet.kind === 'drawer');
  modal.innerHTML = `<header class="modal-header split"><div><h2 id="modal-title" tabindex="-1">${esc(title)}</h2>${subtitle ? `<small class="sub">${esc(subtitle)}</small>` : ''}</div>${iconButton('关闭', 'close', 'sheet-close')}</header><div class="modal-body">${contents}</div>`;
  positionSheet();
  if (!modal.open) modal.showModal();
  ($('#modal-title') ?? modal).focus({ preventScroll: true });
}
function closeSheet() {
  const opener = sheet?.opener;
  if (sheet?.kind === 'computers') {
    state.overview = null;
    state.overviewBusy = false;
  }
  sheet = null;
  if (modal.open) modal.close();
  if (opener?.isConnected) opener.focus({ preventScroll: true });
}
function goHome() {
  state.phase = 'ready';
  state.hostError = state.scenario === 'query-error' ? '查询电脑失败，请重试' : '';
  go('home');
  const choices = listedHosts().filter((item) => item.status === 'online');
  if (choices.length === 1 && !state.tried) {
    state.tried = true;
    connect(choices[0].id);
  }
}
function connect(id) {
  const choice = listedHosts().find((item) => item.id === id);
  if (!choice || choice.status !== 'online' || state.connecting || state.host === id) return;
  state.connecting = id;
  state.tried = true;
  state.hostError = '';
  closeSheet();
  render();
  later(() => {
    if (state.connecting !== id) return;
    state.connecting = '';
    if (state.scenario === 'denied' && id === 'desk') {
      state.hostError = '此手机没有连接该实例的授权，请联系平台管理员。';
      render();
      return;
    }
    state.host = id;
    state.workspace = '';
    state.search = false;
    state.query = '';
    state.results = null;
    render(true);
    if (state.route === 'home') {
      $('.scroll', screen).scrollTop = 0;
      const rail = $('.computer-rail', screen);
      const activeChip = $('.computer-chip[aria-pressed="true"]', rail);
      const chipBounds = activeChip.getBoundingClientRect();
      const railBounds = rail.getBoundingClientRect();
      if (chipBounds.left < railBounds.left) rail.scrollLeft += chipBounds.left - railBounds.left - 8;
      if (chipBounds.right > railBounds.right) rail.scrollLeft += chipBounds.right - railBounds.right + 8;
    }
  }, 500);
}
function stageJump(name) {
  const scenario = state.scenario;
  reset(scenario);
  if (name === 'login') return go('login');
  if (name === 'admission') {
    state.phase = scenario === 'blocked' ? 'blocked' : 'unregistered';
    return go('admission');
  }
  if (name === 'home') {
    if (scenario === 'blocked') { state.phase = 'blocked'; return go('admission'); }
    return goHome();
  }
  state.phase = 'ready';
  state.host = 'desk';
  state.tried = true;
  if (name === 'chat') return openChat('nav');
  if (name === 'demo') return startDemo();
  go(name === 'sessions' ? 'home' : name);
}
function advanceAdmission() {
  $('#toast').hidden = true;
  state.phase = 'enrolling';
  render();
  later(() => {
    state.phase = 'reporting';
    render();
    later(goHome, 700);
  }, 700);
}

function loginPage() {
  return entry('登录平台账号', `<form class="stack" data-form="login">${textInput('username', '账号', { value: state.username, required: true, autocomplete: 'username' })}${textInput('password', '密码', { type: 'password', required: true, autocomplete: 'current-password' })}${state.loginError ? `<p class="error" role="alert">${esc(state.loginError)}</p>` : ''}${submit(state.busy ? '正在登录…' : '登录', state.busy)}</form>${button('体验离线演示', 'demo-start')}`);
}
function admissionPage() {
  const [title, detail, mark] = phases[state.phase];
  const action = state.phase === 'unregistered' ? button('登记此手机', 'register', { style: 'primary' }) : button('刷新状态', 'admission-refresh', { disabled: mark === 'busy' });
  return entry('手机接入', `<div class="stack"><div class="card admission-card stack tight" role="status"><h3 class="line">${dot(mark)}${title}</h3>${detail ? `<p class="sub">${detail}</p>` : ''}</div>${action}${button('退出平台账号', 'logout', { style: 'ghost' })}</div>`);
}
function homePage() {
  const current = host();
  const computers = listedHosts();
  const chips = computers.map((computer) => {
    const selected = computer.id === state.host;
    const connecting = computer.id === state.connecting;
    const online = computer.status === 'online';
    const status = connecting ? '正在连接' : selected ? '已连接' : online ? '在线，可连接' : '离线';
    return `<li><button type="button" class="pill computer-chip" ${data('host-switch', computer.id)} aria-pressed="${selected}" aria-label="${esc(computer.name)}，${status}" ${!online || state.connecting ? 'disabled' : ''}>${dot(connecting ? 'warn' : online ? 'online' : '')}${icon('laptop')}<span class="truncate">${esc(computer.name)}</span></button></li>`;
  }).join('');
  const header = `${homeToolbar(current && !state.connecting)}${computers.length ? `<ul class="computer-rail" role="list" aria-label="电脑">${chips}<li>${iconButton('电脑管理与任务概览', 'more', 'computers', '', !!state.connecting)}</li></ul>` : ''}`;
  if (!current || state.connecting) {
    const title = state.connecting ? '正在连接电脑…' : state.hostError && state.scenario === 'query-error' ? '暂时无法查询电脑' : listedHosts().length ? '选择一台电脑' : '暂无可用电脑';
    const note = state.hostError || (!listedHosts().length ? '请联系平台管理员分配电脑。' : '');
    return `${header}<div class="scroll blank"><div class="stack tight">${icon('laptop')}<h2 tabindex="-1">${title}</h2>${note ? `<p class="sub" role="status">${esc(note)}</p>` : ''}${state.scenario === 'query-error' ? button('重新查询', 'hosts-refresh') : ''}</div></div>`;
  }
  const search = state.search ? `<form class="search-row" data-form="search"><label class="sr-only" for="query">搜索会话</label><input id="query" type="search" name="query" maxlength="200" value="${esc(state.query)}" placeholder="搜索会话" required><button type="submit" class="icon-btn" aria-label="执行搜索">${icon('search')}</button>${iconButton('关闭搜索', 'close', 'search-close')}</form>` : '';
  const searchResult = state.results !== null;
  const inWorkspace = current.sessions.filter((item) => !item.archived && (!state.workspace || item.workspace === state.workspace));
  const rows = searchResult ? current.sessions.filter((item) => item.title.toLocaleLowerCase().includes(state.results)) : inWorkspace;
  const selectedWorkspace = state.workspace ? workspaceName(state.workspace) : '全部工作区';
  const workspace = `<button type="button" class="workspace-picker" ${data('workspaces')}>${icon('folder')}<span class="workspace-label">工作区</span><strong class="truncate">${esc(selectedWorkspace)}</strong><small class="workspace-count">${current.workspaces.length} 个工作区 · ${inWorkspace.length} 个会话</small>${icon('right')}</button>`;
  const schedules = current.write && !state.search ? button('定时计划', 'schedules', { style: 'schedule-entry ghost', symbol: 'clock' }) : '';
  const pending = state.search ? [] : current.sessions.filter((item) => !item.archived && item.pending);
  const pendingRows = pending.length ? `<div class="list-heading warn"><h2 tabindex="-1">待处理 · ${pending.length}</h2></div><ul class="flat">${pending.map((item) => `<li class="pending-row">${row(item.pending === 'approval' ? '等待审批' : '需要回答', 'pending-open', { note: `${item.title} · ${workspaceName(item.workspace)}`, value: item.id, arrow: true })}</li>`).join('')}</ul>` : '';
  return `${header}${state.hostError ? `<p class="hint" role="status">${esc(state.hostError)}</p>` : ''}${workspace}${search}
    <div class="scroll home-list">${pendingRows}<div class="list-heading"><h2 tabindex="-1">${searchResult ? '搜索结果' : '会话'} · ${rows.length}</h2><div class="actions session-actions">${schedules}${iconButton('刷新会话', 'refresh', 'sessions-refresh')}${current.write ? pill('新建', 'draft', '', 'plus') : ''}</div></div>
    ${rows.length ? `<ul class="flat">${rows.map((item) => {
      const note = [item.pending && (item.pending === 'approval' ? '等待审批' : '需要回答'), item.running && '运行中', !item.pending && !item.running && item.recent, item.pinned && '置顶', item.archived && '已归档', workspaceName(item.workspace), item.time].filter(Boolean).join(' · ');
      return `<li class="session-item"><button type="button" class="row" ${data('chat-open', item.id)}>${dot(item.pending ? 'warn' : item.running ? 'online' : '')}<span class="row-text"><span>${esc(item.title)}</span><small class="sub">${esc(note)}</small></span></button>${current.write ? iconButton(`管理会话 ${item.title}`, 'tune', 'manage', item.id) : ''}</li>`;
    }).join('')}</ul>` : `<p class="hint">${searchResult ? '没有匹配的会话' : '这个工作区还没有可见会话'}</p>`}</div>`;
}
function markdown(source) {
  const inlines = (nodes) => nodes.map((node) => {
    if (node.type === 'text') return esc(node.content);
    if (node.type === 'code') return `<code>${esc(node.content)}</code>`;
    if (node.type === 'link') return `<a href="${esc(node.destination)}" target="_blank" rel="noopener noreferrer">${inlines(node.children)}</a>`;
    const tag = { strong: 'strong', emphasis: 'em', delete: 'del' }[node.type];
    return `<${tag}>${inlines(node.children)}</${tag}>`;
  }).join('');
  const blocks = (nodes) => nodes.map((node) => {
    switch (node.type) {
      case 'paragraph': return `<p>${inlines(node.children)}</p>`;
      case 'heading': {
        const level = Math.min(6, node.level + 2);
        return `<h${level}>${inlines(node.children)}</h${level}>`;
      }
      case 'rule': return '<hr>';
      case 'quote': return `<blockquote>${blocks(node.children)}</blockquote>`;
      case 'code': return `<div class="code-block"><div class="split"><span class="sub">${esc(node.language || '代码')}</span>${button('复制', 'copy-code', { style: 'ghost small' })}</div><pre tabindex="0"><code>${esc(node.content)}</code></pre></div>`;
      case 'list': {
        const tag = node.ordered ? 'ol' : 'ul';
        return `<${tag}${node.ordered ? ` start="${node.start}"` : ''}>${node.items.map((entry) => `<li>${entry.checked === undefined ? '' : `<input type="checkbox" disabled ${entry.checked ? 'checked' : ''} aria-label="任务完成状态">`}${blocks(entry.children)}</li>`).join('')}</${tag}>`;
      }
      case 'table': {
        const cells = (values, tag) => values.map((value, index) => `<${tag} style="text-align:${node.alignments[index] ?? 'left'}">${inlines(value)}</${tag}>`).join('');
        return `<div class="table-scroll" tabindex="0" role="region" aria-label="表格"><table><thead><tr>${cells(node.header, 'th')}</tr></thead><tbody>${node.rows.map((values) => `<tr>${cells(values, 'td')}</tr>`).join('')}</tbody></table></div>`;
      }
    }
  }).join('');
  return `<div class="markdown">${blocks(parseMarkdown(source))}</div>`;
}

const toolLabels = { running: '运行中', failed: '失败', cancelled: '已取消', done: '完成' };
const dateFormat = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });
const timeFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const messageIds = new WeakMap();
let nextMessageId = 0;

function appendMessage(item, role, content) {
  item.messages.push([role, content, new Date().toISOString()]);
}

function toolGroup(tools, index, id) {
  const items = Object.entries({ failed: '失败', running: '运行中', cancelled: '已取消' }).map(([status, label]) => {
    const count = tools.filter((tool) => tool.status === status).length;
    return count ? `<span${status === 'failed' ? ' class="danger"' : ''}>${count} 项${label}</span>` : '';
  }).filter(Boolean);
  return `<details class="tool-group" data-message="${id}"><summary>${icon('right')}<span>${tools.length} 次工具调用${items.map((item) => ` · ${item}`).join('')}</span></summary><div>${tools.map((tool, toolIndex) => row(tool.name, 'tool-detail', { note: [Object.values(tool.args)[0], toolLabels[tool.status ?? 'done']].filter(Boolean).join(' · '), value: `${index}/${toolIndex}`, arrow: true })).join('')}</div></details>`;
}

function transcript(item) {
  let previousDay = '';
  return item.messages.map((message, index) => {
    const [role, content, timestamp] = message;
    if (!messageIds.has(message)) messageIds.set(message, ++nextMessageId);
    const id = messageIds.get(message);
    const instant = new Date(timestamp);
    const dated = Number.isFinite(instant.getTime());
    const day = dated ? dateFormat.format(instant) : '';
    const divider = day && day !== previousDay ? `<div class="date-divider"><time datetime="${instant.getFullYear()}-${String(instant.getMonth() + 1).padStart(2, '0')}-${String(instant.getDate()).padStart(2, '0')}">${esc(day)}</time></div>` : '';
    if (day) previousDay = day;
    if (role === 'tools') return divider + toolGroup(content, index, id);
    if (role === 'file') return divider + `<div data-message="${id}">${deliveryCard(content)}</div>`;
    if (role === 'status') return divider + `<p class="sub" data-message="${id}" role="status">${esc(content)}</p>`;
    const time = dated ? `<time class="message-time" datetime="${instant.toISOString()}">${timeFormat.format(instant)}</time>` : '';
    const body = role === 'assistant' ? markdown(content) : esc(content);
    return `${divider}<article class="message ${role}" data-message="${id}"><span class="sr-only">${role === 'user' ? '你：' : 'Cetus：'}</span><div class="message-body">${body}</div>${time}</article>`;
  }).join('') || '<p class="sub">暂无消息</p>';
}

function deliveryCard(id) {
  const file = fixture.deliveries[id];
  return row(file.name, 'artifact', { note: '交付文件 · 点击预览', value: id, symbol: 'file', arrow: true });
}

function pendingCard(item, demo = false) {
  const focused = state.pendingFocus === item.id;
  const disabled = !demo && !state.following;
  const attrs = `class="card decision stack tight${focused ? ' focused' : ''}" id="pending-card" tabindex="-1"`;
  if (item.pending === 'approval') {
    const confirmation = demo ? item.confirm : state.approvalConfirm;
    const decision = demo ? 'demo-approval' : 'approval';
    return `<section ${attrs}><h3>审批待处理</h3><p class="sub">${demo ? '允许生成示例巡检报告？' : '会话请求运行 Android 构建检查。'}</p><code>${demo ? '生成 巡检报告.md' : 'pnpm build:app'}</code><div class="actions">${button(confirmation ? '确认允许一次' : '允许一次', confirmation ? decision : 'approval-confirm', { style: 'primary', value: 'allow', disabled })}${button(confirmation ? '取消确认' : '拒绝', confirmation ? 'approval-cancel' : decision, { value: 'deny', disabled })}</div></section>`;
  }
  return item.pending === 'question' ? `<section ${attrs}><h3>提问待处理</h3><p class="sub">先核对哪一部分？</p><div class="actions">${['构建日志', '安装包信息'].map((answer) => button(answer, 'answer', { value: answer, disabled })).join('')}</div></section>` : '';
}

function chatStatus(item) {
  const writable = host().write;
  const live = writable && state.following;
  const task = item.pending ? '1 项待处理' : item.running ? (live ? '运行中' : '上次运行中') : '';
  const connection = writable ? (live ? '实时更新' : '更新已断开') : '历史记录';
  return `<div class="chat-status" role="status">${task ? `<span${item.pending ? ' class="warn"' : ''}>${task}</span>` : ''}<span class="chat-connection">${dot(live ? 'online' : '')}${connection}</span></div>`;
}

function chatStatistics(stats) {
  if (!stats) return '';
  const { turns, steps, tokensPerSecond, totalTokens, cacheHit, contextUsed } = stats;
  const counts = new Intl.NumberFormat('zh-CN');
  const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
  return `<section class="session-stats" aria-labelledby="session-stats-heading"><div class="split"><h3 id="session-stats-heading">运行统计</h3><small class="sub">演示数据</small></div><dl>
    <div><dt>执行记录</dt><dd>${counts.format(turns)} 轮 · ${counts.format(steps)} 步 <span>${counts.format(tokensPerSecond)} tok/s</span></dd></div>
    <div><dt>用量</dt><dd>${compact.format(totalTokens)} tok <span>缓存命中 ${counts.format(cacheHit)}%</span></dd></div>
    <div><dt>上下文占用</dt><dd><meter min="0" max="100" value="${contextUsed}" aria-label="上下文占用"></meter> ${counts.format(contextUsed)}%</dd></div>
  </dl></section>`;
}

function composer(item) {
  const draft = state.drafts.get(draftKey()) ?? '';
  const disabled = !draft.trim() && !state.files.length;
  const attachments = state.files.map((name, index) => button(name + ' ×', 'file-remove', { style: 'small', value: String(index) })).join('');
  const queue = item.queue?.length ?? 0;
  const busy = item.running && state.following;
  const send = busy
    ? `<button type="submit" class="btn" name="mode" value="steer" ${disabled ? 'disabled' : ''}>现在介入</button><button type="submit" class="btn primary" name="mode" value="queue" ${disabled ? 'disabled' : ''}>排队发送</button>`
    : `<button type="submit" class="icon-btn send" aria-label="发送" ${disabled || !state.following ? 'disabled' : ''}>${icon('send')}</button>`;
  return `<footer class="composer">${queue ? pill(`发送队列 · ${queue}`, 'chat-queue') : ''}${state.chatNotice ? `<p class="sub send-notice" role="status">${esc(state.chatNotice)}</p>` : ''}<form data-form="chat">${attachments ? `<div class="actions">${attachments}</div>` : ''}${textarea('message', '消息', draft, '输入消息', 16000)}<div class="split"><div class="line">${iconButton('添加附件', 'plus', 'attachments', '', !state.following)}${iconButton(busy ? '停止当前回合' : '语音输入', busy ? 'stop' : 'mic', busy ? 'turn-stop' : 'voice', '', !state.following)}</div><div class="actions">${send}</div></div></form></footer>`;
}

function chatPage() {
  const item = session();
  const context = [host().name, workspaceName(item.workspace)].join(' / ');
  const extra = iconButton(host().write && !state.following ? '重新连接会话更新' : '刷新会话', 'refresh', 'chat-refresh') + iconButton('会话详情', 'info', 'chat-menu');
  const older = item.older?.length ? button('加载更早的消息', 'load-older', { style: 'older' }) : '';
  const shortcut = item.pending ? '待处理 · 1' : '回到最新';
  const thought = item.running && item.thinking && state.following ? button('深度思考中 · 点击查看', 'thought') : '';
  return `${titled(item.title, { subtitle: context, status: chatStatus(item), extra, chat: true })}<div class="chat-viewport"><div class="scroll messages" tabindex="0" aria-label="会话消息">${older}${transcript(item)}${thought}${item.artifact ? deliveryCard(item.artifact) : ''}${pendingCard(item)}</div><button type="button" class="pill latest" ${data('latest')} hidden>${icon('down')}${shortcut}</button></div>${host().write ? composer(item) : '<p class="hint">此实例当前仅提供会话查看权限。</p>'}`;
}

function demoPage() {
  const item = state.demo;
  const extra = iconButton('重新开始演示', 'refresh', 'demo-start');
  const progress = item.phase === 'thinking' ? button('深度思考中 · 点击查看', 'thought', { value: 'demo' }) : '';
  const draft = item.draft ?? '';
  return `${titled('离线演示', { subtitle: '巡检报告 · 本机样例', extra, chat: true, back: 'demo-exit' })}<div class="chat-viewport"><div class="scroll messages" tabindex="0" aria-label="演示消息">${transcript(item)}${progress}${pendingCard(item, true)}</div><button type="button" class="pill latest" ${data('latest')} hidden>${icon('down')}回到最新</button></div><footer class="composer"><form data-form="demo">${textarea('message', '演示消息', draft, '生成一份巡检报告')}<div class="split">${pill('填入示例消息', 'demo-fill-message', '', '', undefined, item.phase !== 'ready')}<button type="submit" class="icon-btn send" aria-label="发送演示消息" ${item.phase !== 'ready' || !draft.trim() ? 'disabled' : ''}>${icon('send')}</button></div></form></footer>`;
}

function segment(label, action, value, items) {
  return `<div class="stack tight"><h3>${label}</h3><div class="segment" role="group" aria-label="${label}">${items.map(([id, name]) => `<button type="button" ${data(action, id)} aria-pressed="${id === value}">${name}</button>`).join('')}</div></div>`;
}
const toggle = (label, action, checked, value = '') => `<button class="toggle" type="button" role="switch" aria-label="${label}" aria-checked="${checked}" ${data(action, value)}><span aria-hidden="true"></span></button>`;
function updateCard() {
  const labels = {
    idle: ['', '检查更新'], checking: ['正在检查更新…', ''], current: ['已是最新版本', '检查更新'],
    available: ['发现演示版本 · 28.4 MB', '下载并安装'], downloading: [`正在下载… ${state.progress}%`, ''],
    verifying: ['正在校验安装包…', ''], ready: ['安装包已通过校验，可继续安装', '立即安装'], failed: ['更新清单签名无效', '重试'],
    installed: ['已完成演示安装', '检查更新'],
  };
  const [notice, action] = labels[state.update];
  return `<section class="card stack tight" aria-labelledby="update-heading"><h3 id="update-heading">应用更新</h3>${notice ? `<p class="sub" role="status">${notice}</p>` : ''}${state.update === 'downloading' ? `<progress aria-label="下载进度" max="100" value="${state.progress}"></progress>` : ''}${action ? button(action, 'update', { style: 'small' }) : ''}</section>`;
}
function settingsPage() {
  return `${titled('设置')}<div class="scroll pad stack">
    <section class="card stack tight"><h3>平台账号</h3><p class="sub">${esc(state.account)}</p><h3>托管网络</h3><p class="sub">手机已登记，托管网络就绪</p>${button('刷新托管网络状态', 'network-refresh', { style: 'small' })}${button(state.platformDiagnostics ? '收起平台诊断' : '查看平台诊断', 'platform-diagnostics', { style: 'small' })}${state.platformDiagnostics ? '<p class="sub">演示 · 平台账号会话有效<br>手机登记有效 · 托管网络就绪</p>' : ''}${button('退出平台账号', 'logout', { style: 'danger small' })}</section>
    <section class="stack tight"><h3 class="section-label">通用</h3><div class="card">${row('通知与后台', 'notifications', { note: '系统通知权限、Webhook 与后台连接', symbol: 'bell', arrow: true })}${row('手机能力与授权', 'device', { note: '按本机助手或配对电脑分别授权', symbol: 'phone', arrow: true })}</div></section>
    <section class="stack tight"><h3 class="section-label">外观与显示</h3><div class="card stack">${segment('深色模式', 'theme', state.theme, [['system','跟随系统'], ['light','浅色'], ['dark','深色']])}${segment('字号大小', 'font', state.font, [['small','小'], ['standard','标准'], ['large','大']])}<div class="split"><div><h3>简化渲染</h3><p class="sub">减少阴影与图层效果</p></div>${toggle('简化渲染', 'simplify', state.simple)}</div></div></section>
    <section class="stack tight"><h3 class="section-label">关于</h3><div class="card stack tight"><h3>Cetus v${esc(fixture.version)} (${fixture.versionCode})</h3><p class="sub">DeepSeek Harness 原生移动端控制台</p></div>${updateCard()}<div class="card stack tight"><h3>诊断</h3>${button(state.diagnostics ? '收起诊断' : '查看诊断', 'diagnostics', { style: 'small' })}${state.diagnostics ? '<p class="sub">演示运行正常 · 当前平台 Gateway 可访问</p>' : ''}</div></section></div>`;
}
const webhookChannelLabels = { feishu: '飞书', wecom: '企业微信', dingtalk: '钉钉', bark: 'Bark', gotify: 'Gotify', generic: '通用' };
const webhookKindLabels = { 'approval/request': '待审批', 'question/request': '待回答', 'session/turn-ended': '回合完成' };
const webhookMatchesHost = (hook, hostId) => hook.hostIds.length === 0 || hook.hostIds.includes(hostId);
function summarizeWebhooks(hostId = '') {
  const matched = hostId ? state.webhooks.filter((item) => webhookMatchesHost(item, hostId)) : state.webhooks;
  const enabled = matched.filter((item) => item.enabled);
  if (matched.length === 0) return { value: '未配置', note: '飞书、企业微信、钉钉、Bark、Gotify、通用 Webhook' };
  if (enabled.length === 0) return { value: '已停用', note: `已关联 ${matched.length} 个通道，当前均已停用` };
  const channels = [...new Set(enabled.map((item) => webhookChannelLabels[item.channel]))].join('、');
  return { value: `${enabled.length} 个已启用`, note: hostId ? `已关联 ${channels}` : `已启用：${channels}` };
}
function notificationsPage() {
  const summary = summarizeWebhooks();
  return `${titled('通知与后台')}<div class="scroll pad stack">
    <section class="stack tight"><h3 class="section-label">系统通知</h3><div class="card">${row('系统通知权限', 'network-refresh', { note: '已允许' })}${row('试发通知', 'test-local-notify', { note: '使用会话结果通道', symbol: 'bell' })}</div></section>
    <section class="stack tight"><h3 class="section-label">独立推送</h3><div class="card">${row('推送通道', 'notifications', { note: 'FCM 未配置（使用 Webhook 离线提醒）' })}${row('Webhook 离线提醒', 'open-webhooks', { note: `${summary.value} · ${summary.note}`, symbol: 'bell', arrow: true })}${row('管理各电脑的提醒', 'open-computers', { symbol: 'laptop', arrow: true })}</div></section>
    <section class="stack tight"><h3 class="section-label">后台连接</h3><div class="card">${row('本机前台服务', 'notifications', { note: '运行中' })}${row('管理各电脑的连接', 'open-computers', { symbol: 'laptop', arrow: true })}</div></section>
  </div>`;
}
function computersPage() {
  const rowsHtml = state.hosts.map((computer) => {
    const status = computer.status === 'online' ? (computer.id === state.host ? '当前连接' : '电脑在线 · 手机未连接') : '电脑离线';
    return row(computer.name, 'open-computer-detail', { value: computer.id, note: `${computer.mode} · ${status}`, symbol: 'laptop', arrow: true });
  }).join('');
  return `${titled('电脑管理', { back: 'back-notifications' })}<div class="scroll pad stack">
    <section class="stack tight"><h3 class="section-label">当前账号的电脑</h3><div class="card">${rowsHtml}</div></section>
  </div>`;
}
function computerPref(hostId) {
  return state.computerPrefs[hostId] ?? { background: true, reminders: true, push: true };
}
function computerDetailPage() {
  const target = state.hosts.find((item) => item.id === state.detailHostId) ?? state.hosts[0];
  const pref = computerPref(target.id);
  const summary = summarizeWebhooks(target.id);
  const status = target.status === 'online' ? (target.id === state.host ? '当前连接' : '电脑在线 · 手机未连接') : '电脑离线';
  return `${titled('电脑设置', { back: 'open-computers' })}<div class="scroll pad stack">
    <section class="card stack tight"><h3>${esc(target.name)}</h3><p class="sub">${esc(target.mode)} · ${esc(status)}</p></section>
    <section class="stack tight"><h3 class="section-label">连接</h3><div class="card stack">
      <div class="split"><div><h3>后台长连接</h3><p class="sub">${pref.background ? '后台已连接' : '已关闭'}</p></div>${toggle('后台长连接', 'toggle-host-bg', pref.background, target.id)}</div>
    </div></section>
    <section class="stack tight"><h3 class="section-label">通知</h3><div class="card">
      <div class="row"><span class="row-text"><span>提醒</span><small class="sub">${pref.reminders ? '可接收在线提醒' : '已关闭'}</small></span>${toggle('提醒', 'toggle-host-reminders', pref.reminders, target.id)}</div>
      <div class="row"><span class="row-text"><span>独立推送</span><small class="sub">${pref.push ? '已开启' : '已关闭'}</small></span>${toggle('独立推送', 'toggle-host-push', pref.push, target.id)}</div>
      ${row('Webhook 离线提醒', 'open-host-webhooks', { value: target.id, note: `${summary.value} · ${summary.note}`, arrow: true })}
    </div></section>
  </div>`;
}
function webhooksPage() {
  const draft = state.webhookDraft;
  const targetHost = state.webhookHostId ? state.hosts.find((item) => item.id === state.webhookHostId) : null;
  if (draft) {
    return `${titled(draft.id ? '编辑通知通道' : '新增通知通道', { back: 'webhook-cancel-draft' })}<div class="scroll pad stack">
      <p class="sub">仅发送脱敏提醒（电脑名称、事件类型与时间），不传输任何会话正文、命令或代码 Diff。</p>
      <form class="stack" data-form="webhook-save">
        <section class="stack tight"><h3 class="section-label">基础配置</h3><div class="card stack">
          <div class="stack tight"><span class="sub">通道类型</span><div class="pill-group">${Object.entries(webhookChannelLabels).map(([ch, label]) => pill(label, 'webhook-draft-channel', ch, '', draft.channel === ch)).join('')}</div></div>
          ${textInput('name', '通道名称', { value: draft.name, placeholder: '例如：个人 Bark / 飞书群机器人', required: true })}
          ${textInput('url', 'Webhook URL（仅公网 HTTPS）', { value: draft.url, placeholder: draft.id ? `当前：${draft.urlMask}（留空保持不变）` : 'https://...', type: 'url' })}
          ${textInput('secret', draft.channel === 'gotify' ? 'App Token（必填）' : '签名密钥 / Token（可选）', { value: draft.secret, placeholder: draft.hasSecret ? '已配置密钥（留空保持不变）' : '可选', type: 'password' })}
        </div></section>
        <section class="stack tight"><h3 class="section-label">范围与事件</h3><div class="card stack">
          <div class="stack tight"><span class="sub">订阅事件</span><div class="pill-group">${Object.entries(webhookKindLabels).map(([kind, label]) => pill(label, 'webhook-draft-kind', kind, '', draft.kinds.includes(kind))).join('')}</div></div>
          <div class="stack tight"><span class="sub">电脑范围</span><div class="pill-group">${pill('全部电脑', 'webhook-draft-host', '', '', draft.hostIds.length === 0)}${state.hosts.map((item) => pill(item.name, 'webhook-draft-host', item.id, '', draft.hostIds.includes(item.id))).join('')}</div></div>
        </div></section>
        <section class="stack tight"><h3 class="section-label">触发策略</h3><div class="card">
          <div class="row"><span class="row-text"><span>仅在手机离线时发送</span><small class="sub">当该账号的手机已连线该电脑时，避免重复推送</small></span>${toggle('仅在手机离线时发送', 'webhook-draft-offline', draft.whenOfflineOnly)}</div>
          <div class="row"><span class="row-text"><span>启用该通道</span></span>${toggle('启用该通道', 'webhook-draft-enabled', draft.enabled)}</div>
        </div></section>
        <div class="split actions">${button('取消', 'webhook-cancel-draft')}${submit('保存通道')}</div>
      </form>
    </div>`;
  }
  const filtered = targetHost && state.webhookScopeFilter === 'host'
    ? state.webhooks.filter((item) => webhookMatchesHost(item, targetHost.id))
    : state.webhooks;
  const filterSegment = targetHost ? `<div class="segment" role="group" aria-label="通道筛选范围">
    <button type="button" ${data('webhook-filter', 'host')} aria-pressed="${state.webhookScopeFilter === 'host'}">覆盖「${esc(targetHost.name)}」</button>
    <button type="button" ${data('webhook-filter', 'all')} aria-pressed="${state.webhookScopeFilter === 'all'}">全部通道（${state.webhooks.length}）</button>
  </div>` : '';
  const listTitle = targetHost && state.webhookScopeFilter === 'host'
    ? `覆盖「${targetHost.name}」的通道（${filtered.length}）`
    : `已配置通道（${state.webhooks.length} / 8）`;
  const cards = filtered.length === 0
    ? `<div class="row"><span class="row-text"><span>${targetHost && state.webhookScopeFilter === 'host' ? '当前电脑尚未关联通知通道' : '尚未添加通知通道'}</span><small class="sub">点击下方按钮新建一个通道</small></span></div>`
    : filtered.map((item) => {
      const scope = item.hostIds.length === 0 ? '全部电脑' : item.hostIds.map((id) => state.hosts.find((h) => h.id === id)?.name ?? id).join('、');
      const events = item.kinds.map((k) => webhookKindLabels[k]).join(' / ');
      const badgeClass = !item.enabled ? '' : item.circuitOpen ? 'danger' : 'online';
      const badgeText = !item.enabled ? '已停用' : item.circuitOpen ? '已熔断' : '正常';
      return `<article class="webhook-item">
        <div class="split">
          <div class="row-text">
            <div class="line"><strong>${esc(item.name)}</strong><span class="badge ${badgeClass}">${badgeText}</span></div>
            <small class="sub">${esc(webhookChannelLabels[item.channel])} · ${esc(item.urlMask)}</small>
          </div>
          ${toggle(`启用或停用 ${item.name}`, 'webhook-toggle', item.enabled, item.id)}
        </div>
        <p class="sub">范围：${esc(scope)} · 事件：${esc(events)} · ${item.whenOfflineOnly ? '仅离线发送' : '始终发送'}</p>
        <div class="actions">${button('试发测试', 'webhook-test', { value: item.id, style: 'small' })}${button('编辑', 'webhook-edit', { value: item.id, style: 'small' })}${button('删除', 'webhook-delete', { value: item.id, style: 'danger small' })}</div>
      </article>`;
    }).join('');
  return `${titled('Webhook 离线提醒', { back: 'webhook-back', extra: iconButton('刷新通知通道', 'refresh', 'webhook-refresh') })}<div class="scroll pad stack">
    <p class="sub">在国内无 GMS / FCM 环境下，可通过飞书、企业微信、钉钉、Bark、Gotify 或通用 Webhook 接收离线待审批、待回答和回合完成提醒。Gateway 仅发送脱敏提示，绝不泄露会话正文、命令或 Diff。</p>
    ${filterSegment}
    <section class="stack tight"><h3 class="section-label">${esc(listTitle)}</h3><div class="card">${cards}</div></section>
    ${button(targetHost && state.webhookScopeFilter === 'host' ? `为「${targetHost.name}」添加通知通道` : '添加通知通道', 'webhook-new', { style: 'primary' })}
  </div>`;
}
const capabilities = { calendar: '日历', media: '相册', directory: '文件与目录' };
const sources = { local: '本机助手', desk: '我的电脑' };
const grantKey = (id) => `${state.source}/${id}`;
function devicePage() {
  return `${titled('手机能力与授权', { back: 'device-back' })}<div class="scroll pad stack">
    <section class="card stack tight"><h3>能力总览</h3>${Object.entries(capabilities).map(([id, label]) => row(label, 'capability', { value: id, arrow: true })).join('')}</section>
    <section class="card stack tight"><h3>访问管理</h3>${row('控制来源', 'sources', { note: '按本机助手或配对电脑分别授权', arrow: true })}${row('当前任务', 'tasks', { note: '当前没有任务控制手机界面', arrow: true })}<div class="split"><strong>暂停全部模型访问</strong>${toggle('暂停全部模型访问', 'access-paused', state.accessPaused)}</div></section>
    <section class="card stack tight">${row('执行策略', 'policy', { note: state.confirmSubmission ? '提交前确认' : '授权范围内自动执行', arrow: true })}${row('数据与访问记录', 'audit', { note: `${state.audit.length} 条`, arrow: true })}</section></div>`;
}
function sheetContents() {
  const current = host();
  const item = session();
  const { kind, value } = sheet;
  switch (kind) {
    case 'drawer':
      return ['Cetus', '', `<p class="section-label">应用</p>${row('本地助手', 'assistant', { symbol: 'chat' })}${row('设置', 'settings', { symbol: 'settings' })}`];
    case 'computers': {
      const computers = listedHosts();
      const overview = state.overview;
      const rows = computers.map((computer) => {
        const selected = computer.id === state.host;
        const available = computer.status === 'online';
        const status = selected ? '已连接' : available ? '未连接 · 可连接' : '离线';
        const summary = overview && (available
          ? `${overview.counts[computer.id].pending} 项待处理 · ${overview.counts[computer.id].running} 个运行中 · ${overview.time}`
          : '任务状态未知');
        return row(computer.name, 'host-connect', { value: computer.id, symbol: 'laptop', selected, disabled: !available || !!state.connecting, note: [computer.mode, status, summary].filter(Boolean).join(' · ') });
      }).join('');
      const action = computers.some((computer) => computer.status === 'online') ? button(state.overviewBusy ? '正在读取任务概览…' : overview ? '刷新任务概览' : '查看各电脑任务', 'overview', { disabled: state.overviewBusy }) : '';
      return ['选择电脑', '', `${action}${rows || '<p class="hint">暂无可用电脑</p>'}${state.hostError ? `<p class="hint" role="status">${esc(state.hostError)}</p>` : ''}${row('刷新电脑', 'hosts-refresh', { symbol: 'refresh' })}${current ? row('断开当前电脑', 'disconnect', { symbol: 'power', danger: true }) : ''}`];
    }
    case 'workspaces':
      return ['工作区', '', row('全部工作区', 'workspace', { selected: !state.workspace }) + current.workspaces.map((workspace) => row(workspace.name, 'workspace', { value: workspace.id, selected: workspace.id === state.workspace, note: `${current.sessions.filter((entry) => !entry.archived && entry.workspace === workspace.id).length} 个可见会话` })).join('')];
    case 'draft':
      return ['新建会话', workspaceName(state.workspace), `<form class="stack" data-form="draft">${textarea('first', '首条消息', '', '输入首条消息')}${submit('创建并发送', true)}</form>`];
    case 'manage': {
      const target = session(value);
      return ['管理会话', target.title, `<form class="stack tight" data-form="rename">${textInput('title', '会话标题', { value: target.title, required: true })}${submit('重命名')}</form>${row(target.archived ? '取消归档' : '归档', 'archive', { value })}${row(target.pinned ? '取消置顶' : '置顶', 'pin', { value })}${state.results === null ? row('移到列表末尾', 'reorder', { value }) : ''}`];
    }
    case 'schedules':
      return ['定时计划', `${current.name} · ${current.schedules.length} 项`, `<div class="stack tight">${row('刷新定时计划', 'schedules-refresh', { symbol: 'refresh' })}${current.schedules.length ? current.schedules.map((task) => `<div class="card stack tight"><h3>${esc(task.title)}</h3><p class="sub">${task.active ? '已启用' : '已暂停'} · ${esc(task.time)}</p><div class="actions">${button(task.active ? '暂停' : '继续', 'schedule-toggle', { value: task.id, style: 'small' })}${button('运行一次', 'schedule-run', { style: 'small' })}${button('删除', 'schedule-delete', { value: task.id, style: 'danger small' })}</div></div>`).join('') : '<p class="hint">暂无定时计划</p>'}</div>`];
    case 'chat-menu':
      return ['会话详情', item.title, `<div class="session-context"><span class="sub">${esc(current.name)} / ${esc(workspaceName(item.workspace))}</span>${chatStatus(item)}</div>` + chatStatistics(item.stats) + row('交付文件', 'chat-files', { note: item.artifact ? '1 个文件' : '', arrow: true }) + (current.write ? row('目标与活动', 'chat-activity', { arrow: true }) + row('发送队列', 'chat-queue', { note: item.queue?.length ? `${item.queue.length} 条` : '队列为空', arrow: true }) : '') + row('重新同步会话', 'chat-refresh') + row('更多操作', 'chat-more', { arrow: true })];
    case 'chat-more':
      return ['更多操作', item.title, row('命令与技能', 'chat-commands', { arrow: true }) + row('插件交互', 'chat-plugins', { arrow: true }) + (current.write ? row('访问与分叉', 'chat-access', { arrow: true }) : '') + row('导出会话', 'chat-export')];
    case 'chat-commands':
      return ['命令与技能', item.title, '<p class="hint">样例电脑未提供命令与技能列表。</p>'];
    case 'chat-plugins':
      return ['插件交互', item.title, '<p class="hint">当前样例没有插件交互。</p>'];
    case 'chat-activity':
      return ['目标与活动', item.title, `<p class="hint">${item.pending ? '会话有待处理事项' : item.running ? '当前回合运行中' : '暂无运行中的后台任务'}</p>${row('刷新会话活动', 'chat-refresh')}`];
    case 'chat-queue':
      return ['发送队列', item.title, item.queue?.length ? `<div class="stack">${item.queue.map((entry) => `<div class="card stack tight"><p class="queue-text">${esc(entry.text)}</p><div class="actions">${button('编辑', 'queue-edit', { value: String(entry.id) })}${button('移除', 'queue-remove', { value: String(entry.id) })}${item.running && state.following ? button('提前执行', 'queue-steer', { value: String(entry.id) }) : ''}</div></div>`).join('')}</div>` : '<p class="hint">队列为空</p>'];
    case 'queue-edit':
      return ['编辑排队消息', item.title, `<form class="stack" data-form="queue-edit">${textarea('queued', '排队消息', item.queue.find((entry) => String(entry.id) === value).text)}${submit('保存')}</form>`];
    case 'chat-access':
      return ['访问与分叉', item.title, `<p class="hint">当前实例 · ${current.mode}</p>${row('分叉会话', 'fork')}`];
    case 'chat-files':
      return ['交付文件', item.title, item.artifact ? deliveryCard(item.artifact) : '<p class="hint">暂无交付文件</p>'];
    case 'artifact': {
      const file = fixture.deliveries[value];
      return [file.name, file.description, `<div class="stack">${markdown(file.source)}${button('保存文件', 'save-artifact', { style: 'primary', value })}</div>`];
    }
    case 'tool-detail': {
      const [index, position] = value.split('/').map(Number);
      const tool = (state.route === 'demo' ? state.demo : item).messages[index][1][position];
      return [tool.name, toolLabels[tool.status ?? 'done'], `<div class="stack"><h3>参数</h3><pre>${esc(JSON.stringify(tool.args, null, 2))}</pre><h3>输出</h3><pre>${esc(tool.output)}</pre></div>`];
    }
    case 'thought':
      return ['深度思考中', '实时片段', `<p class="sub">${esc(state.route === 'demo' ? '核对巡检样例中的服务与磁盘状态，准备生成报告。' : item.thinking)}</p>`];
    case 'attachments':
      return ['添加附件', '', row('拍照', 'attachment-pick', { value: '现场照片.jpg' }) + row('从相册选择', 'attachment-pick', { value: '构建截图.png' }) + row('选择文件', 'attachment-pick', { value: 'build-notes.txt', symbol: 'file' })];
    case 'installer':
      return ['系统安装器 · 演示', '安装包已通过完整性校验', `<div class="stack">${button('安装', 'install', { style: 'primary' })}${button('取消', 'sheet-close')}</div>`];
    case 'sources':
      return ['控制来源', '', Object.entries(sources).map(([id, label]) => row(label, 'source', { note: state.sourceEnabled[id] === false ? '已停用' : '已启用', value: id, arrow: true })).join('')];
    case 'source':
      return [sources[state.source], '资源权限', `<div class="split"><strong>允许此来源访问</strong>${toggle('允许此来源访问', 'source-toggle', state.sourceEnabled[state.source] !== false)}</div>${Object.entries(capabilities).map(([id, label]) => row(label, 'permission', { value: id, note: state.permissions[grantKey(id)] ? '1 项长期授权' : '0 项长期授权', arrow: true })).join('')}`];
    case 'capability':
      return [capabilities[value], '来源授权', Object.entries(sources).map(([id, label]) => row(label, 'capability-source', { note: state.permissions[`${id}/${value}`] ? '已授权' : '未授权', value: `${id}/${value}`, arrow: true })).join('')];
    case 'permission':
      return [capabilities[value], sources[state.source], `<div class="stack"><p class="sub">${state.permissions[grantKey(value)] ? '此来源已获得读取授权' : '此来源尚未获得读取授权'}</p>${button(state.permissions[grantKey(value)] ? '撤销授权' : '保存授权', 'grant', { value, style: state.permissions[grantKey(value)] ? 'danger' : 'primary', disabled: state.sourceEnabled[state.source] === false })}</div>`];
    case 'tasks':
      return ['当前任务', '', '<p class="hint">暂无任务</p>'];
    case 'policy':
      return ['执行策略', '', `<div class="split"><strong>最终提交前确认</strong>${toggle('最终提交前确认', 'policy-toggle', state.confirmSubmission)}</div>`];
    case 'audit':
      return ['数据与访问记录', '', state.audit.length ? `<ul class="flat stack tight">${state.audit.map((entry) => `<li class="card">${esc(entry)}</li>`).join('')}</ul>` : '<p class="hint">暂无访问记录</p>'];
    case 'assistant-settings':
      return ['本地助手设置', '', `<form class="stack" data-form="model">${textInput('model', '模型 ID', { value: state.assistantModel, placeholder: '例如 deepseek-flash', required: true })}${submit('保存')}</form>`];
    default:
      throw new Error(`Unknown sheet ${kind}`);
  }
}

function syncLatestShortcut() {
  const list = $('.chat-viewport .messages', screen);
  const shortcut = $('.latest', screen);
  if (!list || !shortcut) return;
  shortcut.hidden = list.scrollHeight - list.clientHeight - list.scrollTop <= 112;
}
function scrollMessages() {
  const list = $('.messages', screen);
  if (list) list.scrollTop = list.scrollHeight;
  syncLatestShortcut();
}
function focusPending() {
  scrollMessages();
  $('#pending-card', screen)?.focus({ preventScroll: true });
}
function openChat(id, focusPendingCard = false) {
  if (!session(id)) return;
  if (state.route === 'chat') state.chatScroll.set(draftKey(), $('.messages', screen).scrollTop);
  state.session = id;
  state.files = state.draftFiles.get(draftKey()) ?? [];
  state.draftFiles.set(draftKey(), state.files);
  state.following = true;
  state.pendingFocus = focusPendingCard ? id : '';
  state.approvalConfirm = false;
  state.chatNotice = '';
  state.route = 'chat';
  closeSheet();
  render(true);
  const saved = state.chatScroll.get(draftKey());
  if (focusPendingCard) focusPending();
  else if (saved === undefined) scrollMessages();
  else {
    $('.messages', screen).scrollTop = saved;
    syncLatestShortcut();
  }
}
function startDemo() {
  state.demo = { id: 'demo', phase: 'ready', messages: [], draft: '' };
  for (const [role, content] of fixture.demo.messages) appendMessage(state.demo, role, content);
  go('demo');
  scrollMessages();
}
function afterDemo(item, update, delay) {
  later(() => {
    if (state.route !== 'demo' || state.demo !== item) return;
    update();
    render();
    scrollMessages();
  }, delay);
}
function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function startUpdate() {
  if (state.update === 'ready') return openSheet('installer');
  if (state.update === 'available') {
    state.update = 'downloading';
    state.progress = 0;
    render();
    const progress = () => {
      state.progress += 25;
      if (state.progress < 100) {
        if (state.route === 'settings') render();
        later(progress, 320);
        return;
      }
      state.update = 'verifying';
      if (state.route === 'settings') render();
      later(() => {
        state.update = 'ready';
        if (state.route === 'settings') { render(); openSheet('installer'); }
      }, 650);
    };
    later(progress, 320);
    return;
  }
  state.update = 'checking';
  render();
  later(() => {
    state.update = { available: 'available', current: 'current', invalid: 'failed' }[state.updateCase];
    if (state.route === 'settings') render();
  }, 630);
}
function finishSessionAction(note) {
  closeSheet();
  render();
  toast(note);
}
function loadOverview() {
  const request = sheet;
  state.overviewBusy = true;
  renderSheet();
  later(() => {
    if (sheet !== request) return;
    const counts = Object.fromEntries(listedHosts().map((computer) => [computer.id, {
      pending: computer.sessions.filter((item) => !item.archived && item.pending).length,
      running: computer.sessions.filter((item) => !item.archived && item.running).length,
    }]));
    const snapshot = { counts, time: new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date()) };
    state.overview = snapshot;
    state.overviewBusy = false;
    renderSheet();
    later(() => {
      if (state.overview !== snapshot) return;
      state.overview = null;
      if (sheet?.kind === 'computers') renderSheet();
    }, 90000);
  }, 430);
}
function finishTurn(stopped = false) {
  const item = session();
  if (!item.running || !state.following) return;
  item.running = false;
  item.pending = '';
  item.recent = stopped ? '已停止' : '刚完成';
  if (stopped) appendMessage(item, 'status', '当前回合已停止');
  else if (item.id === 'nav') item.artifact = 'build-notes';
  if (item.queue?.length) {
    const next = item.queue.shift();
    appendMessage(item, 'user', next.text);
    replyToDemoMessage(item);
  }
  state.chatNotice = '';
  render();
  scrollMessages();
}
function sendChat(values) {
  const text = [String(values.get('message') ?? '').trim(), ...state.files.map((name) => `附件 · ${name}`)].filter(Boolean).join('\n');
  if (!text || !state.following || !host().write) return;
  const item = session();
  const mode = values.get('mode');
  if (state.ack !== 'accepted') {
    state.chatNotice = state.ack === 'unknown' ? '发送结果未确认，请先重新同步会话。草稿已保留。' : '主机拒绝发送。草稿已保留。';
    render();
    return;
  }
  if (mode === 'steer' && !item.running) {
    state.chatNotice = '当前回合已结束。草稿已保留。';
    render();
    return;
  }
  state.drafts.delete(draftKey());
  state.files.length = 0;
  if (item.running && mode !== 'steer') {
    (item.queue ??= []).push({ id: ++state.sequence, text });
    state.chatNotice = '已加入发送队列';
    render();
    return;
  }
  appendMessage(item, 'user', text);
  state.chatNotice = mode === 'steer' ? '已介入当前回合' : '';
  render();
  scrollMessages();
  replyToDemoMessage(item);
}
const actions = {
  stage: (name) => {
    stageJump(name);
    if (matchMedia('(max-width: 730px)').matches) phone.scrollIntoView({ block: 'start' });
  },
  reset: () => stageJump('login'),
  'demo-fill': () => {
    $('[name="username"]', screen).value = demoAccount;
    $('[name="password"]', screen).value = demoPassword;
    $('button[type="submit"]', screen).focus();
  },
  register: () => { state.phase = 'pending'; render(true); },
  'approve-phone': advanceAdmission,
  'admission-refresh': () => toast(state.phase === 'pending' ? '仍在等待管理员审核' : '已刷新接入状态'),
  logout: () => {
    const preferences = { theme: state.theme, font: state.font, simple: state.simple };
    reset();
    Object.assign(state, preferences);
    go('login');
  },
  'host-switch': connect,
  'host-connect': (id) => { if (state.host === id) closeSheet(); else connect(id); },
  overview: loadOverview,
  'hosts-refresh': () => {
    if (state.scenario === 'query-error') {
      state.hostError = '正在查询电脑…';
      render();
      later(() => { state.hostError = '查询电脑失败，请重试'; render(); }, 480);
    } else toast('电脑列表已刷新');
  },
  disconnect: () => {
    state.host = state.workspace = state.query = '';
    state.search = false;
    state.results = null;
    go('home');
    toast('已断开当前电脑');
  },
  'search-open': () => { state.search = true; render(); $('#query')?.focus(); },
  'search-close': () => { state.search = false; state.query = ''; state.results = null; render(true); },
  workspace: (id) => {
    Object.assign(state, { workspace: id, search: false, query: '', results: null });
    go('home');
    $('.scroll', screen).scrollTop = 0;
  },
  'sessions-refresh': () => toast('会话列表已刷新'),
  'chat-open': openChat,
  'pending-open': (id) => openChat(id, true),
  'chat-refresh': () => { state.following = true; state.chatNotice = ''; closeSheet(); render(); toast('会话已刷新'); },
  'follow-toggle': () => { state.following = !state.following; render(); },
  'turn-end': () => finishTurn(),
  'turn-stop': () => finishTurn(true),
  latest: () => { if (state.route === 'chat' && session().pending) focusPending(); else scrollMessages(); },
  'load-older': () => {
    const item = session();
    const list = $('.messages', screen);
    const first = $('[data-message]', list);
    const oldTop = first?.getBoundingClientRect().top ?? 0;
    item.messages.unshift(...item.older);
    item.older = [];
    render();
    const updated = $('.messages', screen);
    if (first) {
      const anchor = $(`[data-message="${first.dataset.message}"]`, updated);
      if (anchor) updated.scrollTop += anchor.getBoundingClientRect().top - oldTop;
    }
    syncLatestShortcut();
  },
  'attachment-pick': (name) => { state.files.push(name); closeSheet(); render(); },
  'file-remove': (index) => { state.files.splice(Number(index), 1); render(); },
  voice: () => toast('语音输入需在 Android App 中体验'),
  'approval-confirm': () => {
    if (state.route === 'demo') state.demo.confirm = true;
    else state.approvalConfirm = true;
    render();
    focusPending();
  },
  'approval-cancel': () => {
    if (state.route === 'demo') state.demo.confirm = false;
    else state.approvalConfirm = false;
    render();
    focusPending();
  },
  approval: (decision) => {
    if (!state.following || session().pending !== 'approval') return;
    const target = session();
    target.pending = '';
    appendMessage(target, 'status', decision === 'allow' ? '审批已处理 · 允许一次' : '审批已处理 · 已拒绝');
    render();
    scrollMessages();
  },
  answer: (answer) => {
    if (!state.following || session().pending !== 'question') return;
    session().pending = '';
    appendMessage(session(), 'assistant', `已收到你的选择：${answer}。`);
    render();
    scrollMessages();
  },
  'queue-remove': (id) => { session().queue = session().queue.filter((entry) => String(entry.id) !== id); render(); renderSheet(); },
  'queue-steer': (id) => {
    const item = session();
    if (!item.running || !state.following) return;
    if (state.ack !== 'accepted') return sheetNotice(state.ack === 'unknown' ? '结果未确认，消息仍在发送队列。' : '主机拒绝操作，消息仍在发送队列。');
    const entry = item.queue.find((candidate) => String(candidate.id) === id);
    item.queue = item.queue.filter((candidate) => candidate !== entry);
    appendMessage(item, 'user', entry.text);
    state.chatNotice = '已介入当前回合';
    closeSheet();
    render();
    scrollMessages();
    replyToDemoMessage(item);
  },
  'demo-start': startDemo,
  'demo-exit': () => go('login'),
  'demo-fill-message': () => {
    state.demo.draft = '生成一份巡检报告';
    render();
    $('textarea', screen).focus({ preventScroll: true });
  },
  'demo-approval': (decision) => {
    const item = state.demo;
    item.pending = '';
    item.phase = 'working';
    appendMessage(item, 'status', decision === 'allow' ? '已允许一次' : '已拒绝生成报告');
    render();
    scrollMessages();
    afterDemo(item, () => {
      item.phase = 'finished';
      if (decision === 'allow') {
        appendMessage(item, 'assistant', '**巡检报告**已整理完成。');
        appendMessage(item, 'file', 'inspection');
      } else appendMessage(item, 'assistant', '已按你的选择停止生成报告。');
    }, 550);
  },
  'copy-code': async (_value, trigger) => {
    const source = trigger.closest('.code-block')?.querySelector('pre')?.textContent;
    if (source === undefined) return;
    try {
      await navigator.clipboard.writeText(source);
      if (modal.open) sheetNotice('已复制代码'); else toast('已复制代码');
    } catch {
      if (modal.open) sheetNotice('无法写入剪贴板，可以选中代码复制。'); else toast('无法写入剪贴板，可以选中代码复制。');
    }
  },
  'save-artifact': (id) => { const file = fixture.deliveries[id]; download(file.name, file.source); sheetNotice('已打开浏览器保存流程'); },
  archive: (id) => { const target = session(id); target.archived = !target.archived; finishSessionAction(target.archived ? '已归档' : '已取消归档'); },
  pin: (id) => { const target = session(id); target.pinned = !target.pinned; finishSessionAction(target.pinned ? '已置顶' : '已取消置顶'); },
  reorder: (id) => {
    const list = host().sessions;
    list.push(...list.splice(list.findIndex((item) => item.id === id), 1));
    finishSessionAction('顺序已更新');
  },
  'schedules-refresh': () => sheetNotice('定时计划已刷新'),
  'schedule-toggle': (id) => {
    const task = host().schedules.find((entry) => entry.id === id);
    task.active = !task.active;
    renderSheet();
  },
  'schedule-delete': (id) => { host().schedules = host().schedules.filter((task) => task.id !== id); renderSheet(); sheetNotice('已删除'); },
  'schedule-run': () => sheetNotice('已请求运行一次'),
  fork: () => {
    const clone = structuredClone(session());
    Object.assign(clone, { id: `draft-${++state.sequence}`, title: `${clone.title} · 分叉`, pending: '', pinned: false });
    host().sessions.unshift(clone);
    openChat(clone.id);
    toast('已创建分叉');
  },
  'chat-export': () => {
    const entries = session().messages.map(([role, text]) => role === 'tools'
      ? text.map((tool) => `- ${tool.name} · ${toolLabels[tool.status ?? 'done']}`).join('\n')
      : `${role === 'user' ? '你' : 'Cetus'}\n\n${text}`);
    download('cetus-demo-session.md', entries.join('\n\n'));
    closeSheet();
    toast('已导出演示会话');
  },
  'sheet-close': closeSheet,
  back: () => { go('home'); state.session = ''; state.files = []; },
  settings: () => go('settings'),
  notifications: () => go('notifications'),
  'back-notifications': () => go('notifications'),
  'open-computers': () => go('computers'),
  'open-computer-detail': (id) => { state.detailHostId = id; go('computer_detail'); },
  'test-local-notify': () => toast('已试发本地演示通知'),
  'toggle-host-bg': (id) => { const p = computerPref(id); state.computerPrefs[id] = { ...p, background: !p.background }; render(); },
  'toggle-host-reminders': (id) => { const p = computerPref(id); state.computerPrefs[id] = { ...p, reminders: !p.reminders }; render(); },
  'toggle-host-push': (id) => { const p = computerPref(id); state.computerPrefs[id] = { ...p, push: !p.push }; render(); },
  'open-webhooks': () => { state.webhookBack = 'notifications'; state.webhookHostId = ''; state.webhookScopeFilter = 'all'; state.webhookDraft = null; go('webhooks'); },
  'open-host-webhooks': (id) => { state.webhookBack = 'computer_detail'; state.detailHostId = id; state.webhookHostId = id; state.webhookScopeFilter = 'host'; state.webhookDraft = null; go('webhooks'); },
  'webhook-back': () => { state.webhookDraft = null; go(state.webhookBack || 'notifications'); },
  'webhook-refresh': () => toast('已刷新通知通道'),
  'webhook-filter': (mode) => { state.webhookScopeFilter = mode; render(); },
  'webhook-toggle': (id) => {
    const target = state.webhooks.find((item) => item.id === id);
    if (!target) return;
    target.enabled = !target.enabled;
    render();
    toast(target.enabled ? '已启用通知通道' : '已停用通知通道');
  },
  'webhook-test': (id) => {
    const target = state.webhooks.find((item) => item.id === id);
    if (!target) return;
    toast(`测试提醒已送达「${target.name}」`);
  },
  'webhook-delete': (id) => {
    state.webhooks = state.webhooks.filter((item) => item.id !== id);
    render();
    toast('已删除通知通道');
  },
  'webhook-new': () => {
    const defaultHosts = state.webhookHostId && state.webhookScopeFilter === 'host' ? [state.webhookHostId] : [];
    state.webhookDraft = { id: null, name: '', channel: 'feishu', url: '', urlMask: '', secret: '', hasSecret: false, hostIds: defaultHosts, kinds: ['approval/request', 'question/request'], whenOfflineOnly: true, enabled: true };
    render();
  },
  'webhook-edit': (id) => {
    const item = state.webhooks.find((entry) => entry.id === id);
    if (!item) return;
    state.webhookDraft = { id: item.id, name: item.name, channel: item.channel, url: '', urlMask: item.urlMask, secret: '', hasSecret: item.hasSecret, hostIds: [...item.hostIds], kinds: [...item.kinds], whenOfflineOnly: item.whenOfflineOnly, enabled: item.enabled };
    render();
  },
  'webhook-cancel-draft': () => { state.webhookDraft = null; render(); },
  'webhook-draft-channel': (ch) => { if (state.webhookDraft) { state.webhookDraft.channel = ch; render(); } },
  'webhook-draft-kind': (kind) => {
    if (!state.webhookDraft) return;
    const has = state.webhookDraft.kinds.includes(kind);
    state.webhookDraft.kinds = has ? state.webhookDraft.kinds.filter((k) => k !== kind) : [...state.webhookDraft.kinds, kind];
    render();
  },
  'webhook-draft-host': (id) => {
    if (!state.webhookDraft) return;
    if (!id) { state.webhookDraft.hostIds = []; render(); return; }
    const has = state.webhookDraft.hostIds.includes(id);
    state.webhookDraft.hostIds = has ? state.webhookDraft.hostIds.filter((h) => h !== id) : [...state.webhookDraft.hostIds, id];
    render();
  },
  'webhook-draft-offline': () => { if (state.webhookDraft) { state.webhookDraft.whenOfflineOnly = !state.webhookDraft.whenOfflineOnly; render(); } },
  'webhook-draft-enabled': () => { if (state.webhookDraft) { state.webhookDraft.enabled = !state.webhookDraft.enabled; render(); } },
  assistant: () => go('assistant'),
  device: () => { state.subpageBack = 'settings'; go('device'); },
  'assistant-device': () => { state.subpageBack = 'assistant'; go('device'); },
  'device-back': () => go(state.subpageBack),
  'network-refresh': () => toast('手机已登记，托管网络就绪'),
  'platform-diagnostics': () => { state.platformDiagnostics = !state.platformDiagnostics; render(); },
  diagnostics: () => { state.diagnostics = !state.diagnostics; render(); },
  theme: (value) => { state.theme = value; render(); },
  font: (value) => { state.font = value; render(); },
  simplify: () => { state.simple = !state.simple; render(); },
  update: startUpdate,
  install: () => { state.update = 'installed'; closeSheet(); render(); toast('演示安装完成'); },
  'access-paused': () => { state.accessPaused = !state.accessPaused; render(); },
  'policy-toggle': () => { state.confirmSubmission = !state.confirmSubmission; renderSheet(); },
  'source-toggle': () => { state.sourceEnabled[state.source] = state.sourceEnabled[state.source] === false; renderSheet(); },
  source: (id) => { state.source = id; openSheet('source'); },
  'capability-source': (key) => { const [id, capability] = key.split('/'); state.source = id; openSheet('permission', capability); },
  grant: (id) => {
    const key = grantKey(id);
    const allowed = !state.permissions[key];
    state.permissions[key] = allowed;
    state.audit.unshift(`${sources[state.source]} · ${capabilities[id]} · ${allowed ? '已保存读取授权' : '已撤销授权'}`);
    render();
    renderSheet();
  },
};
const sheetActions = new Set(['drawer', 'computers', 'workspaces', 'draft', 'manage', 'schedules', 'chat-menu', 'chat-more', 'chat-commands', 'chat-plugins', 'chat-activity', 'chat-queue', 'queue-edit', 'chat-access', 'chat-files', 'artifact', 'attachments', 'tool-detail', 'thought', 'sources', 'capability', 'permission', 'tasks', 'policy', 'audit', 'assistant-settings']);
function sheetNotice(message) {
  let notice = $('.sheet-notice', modal);
  if (!notice) {
    notice = document.createElement('p');
    notice.className = 'sheet-notice hint';
    notice.setAttribute('role', 'status');
    $('.modal-body', modal).prepend(notice);
  }
  notice.textContent = message;
}

function replyToDemoMessage(item) {
  const owner = state.host;
  later(() => {
    appendMessage(item, 'assistant', '已收到消息。演示会话已保留这条记录。');
    if (state.route === 'chat' && state.host === owner && state.session === item.id && state.following) {
      const atLatest = $('.latest', screen).hidden;
      render();
      if (atLatest) scrollMessages();
    }
  }, 520);
}
const forms = {
  login: (values) => {
    if (state.busy) return;
    const username = String(values.get('username')).trim();
    state.username = username;
    state.loginError = '';
    if (username !== demoAccount || values.get('password') !== demoPassword) {
      state.loginError = '账号或密码不正确。可用左侧的演示账号重试。';
      render();
      $('[name="password"]', screen).focus();
      return;
    }
    state.busy = true;
    render();
    later(() => {
      state.busy = false;
      state.phase = state.scenario === 'blocked' ? 'blocked' : 'unregistered';
      go('admission');
    }, 550);
  },
  search: (values) => { state.query = String(values.get('query')); state.results = state.query.trim().toLocaleLowerCase(); render(true); },
  draft: (values) => {
    const text = String(values.get('first')).trim();
    if (!text) return;
    const item = { id: `draft-${++state.sequence}`, title: Array.from(text).slice(0, 34).join(''), workspace: state.workspace, messages: [] };
    appendMessage(item, 'user', text);
    host().sessions.unshift(item);
    openChat(item.id);
    replyToDemoMessage(item);
  },
  rename: (values) => {
    const title = String(values.get('title')).trim();
    if (!title) return;
    session(sheet.value).title = title;
    finishSessionAction('标题已更新');
  },
  chat: sendChat,
  'queue-edit': (values) => {
    const text = String(values.get('queued')).trim();
    if (!text) return;
    session().queue.find((entry) => String(entry.id) === sheet.value).text = text;
    openSheet('chat-queue');
  },
  demo: (values) => {
    const item = state.demo;
    const text = String(values.get('message')).trim();
    if (!text || item.phase !== 'ready') return;
    item.draft = '';
    item.phase = 'working';
    appendMessage(item, 'user', text);
    render();
    scrollMessages();
    afterDemo(item, () => { item.phase = 'thinking'; }, 700);
    afterDemo(item, () => {
      if (sheet?.kind === 'thought') closeSheet();
      item.phase = 'approval';
      item.pending = 'approval';
    }, 2200);
  },
  assistant: (values) => {
    const text = String(values.get('message')).trim();
    if (!text) return;
    state.assistant.push(['user', text], ['assistant', '这是本地助手的演示回复。']);
    render();
    scrollMessages();
  },
  model: (values) => { state.assistantModel = String(values.get('model')).trim(); closeSheet(); toast('已保存演示模型'); },
  'webhook-save': (values) => {
    const draft = state.webhookDraft;
    if (!draft) return;
    const name = String(values.get('name')).trim();
    const url = String(values.get('url')).trim();
    const secret = String(values.get('secret')).trim();
    if (!name) { toast('请填写通道名称'); return; }
    if (!draft.id && !url) { toast('请填写 HTTPS Webhook 地址'); return; }
    if (url && !url.startsWith('https://')) { toast('仅支持公网 HTTPS 地址'); return; }
    if (draft.kinds.length === 0) { toast('请至少选择一种提醒事件'); return; }
    if (draft.channel === 'gotify' && !secret && !draft.hasSecret) { toast('Gotify 通道必须填写 App Token'); return; }
    let urlMask = draft.urlMask;
    if (url) {
      try { const u = new URL(url); urlMask = `${u.origin}/***`; } catch { urlMask = 'https://***'; }
    }
    if (draft.id) {
      const target = state.webhooks.find((item) => item.id === draft.id);
      if (target) Object.assign(target, { name, channel: draft.channel, urlMask, hasSecret: draft.hasSecret || !!secret, hostIds: [...draft.hostIds], kinds: [...draft.kinds], whenOfflineOnly: draft.whenOfflineOnly, enabled: draft.enabled });
    } else {
      state.webhooks.push({ id: `wh_demo_${++state.sequence}`, name, channel: draft.channel, urlMask, hasSecret: !!secret, enabled: draft.enabled, hostIds: [...draft.hostIds], kinds: [...draft.kinds], whenOfflineOnly: draft.whenOfflineOnly, cooldownSeconds: 0, circuitOpen: false, lastError: '' });
    }
    state.webhookDraft = null;
    render();
    toast('通知通道已保存');
  },
};

document.addEventListener('click', (event) => {
  const trigger = event.target.closest('button[data-action]');
  if (!trigger || trigger.disabled) return;
  const { action, value = '' } = trigger.dataset;
  if (sheetActions.has(action)) openSheet(action, value);
  else actions[action]?.(value, trigger);
});
document.addEventListener('submit', (event) => {
  event.preventDefault();
  const form = event.target;
  forms[form.dataset.form]?.(event.submitter ? new FormData(form, event.submitter) : new FormData(form));
});
document.addEventListener('input', (event) => {
  const input = event.target;
  if (input.id === 'query') state.query = input.value;
  if (input.matches('textarea[name="message"]') && state.route === 'chat') {
    state.drafts.set(draftKey(), input.value);
    for (const send of input.form.querySelectorAll('button[type="submit"]')) send.disabled = !state.following || (!input.value.trim() && !state.files.length);
  }
  if (input.matches('textarea[name="message"]') && state.route === 'demo') {
    state.demo.draft = input.value;
    $('button[type="submit"]', input.form).disabled = state.demo.phase !== 'ready' || !input.value.trim();
  }
  if (input.name === 'first') $('button[type="submit"]', input.form).disabled = !input.value.trim();
});
document.addEventListener('change', (event) => {
  if (event.target.id === 'scenario') {
    const stage = stepForRoute();
    state.scenario = event.target.value;
    stageJump(stage === 'sessions' ? 'home' : stage);
  }
  if (event.target.id === 'update-case') { state.updateCase = event.target.value; state.update = 'idle'; render(); $('#update-case').focus(); }
  if (event.target.id === 'ack') state.ack = event.target.value;
});
screen.addEventListener('scroll', (event) => {
  if (event.target.matches('.computer-rail')) state.hostScroll = event.target.scrollLeft;
  else syncLatestShortcut();
}, { capture: true, passive: true });
modal.addEventListener('close', () => { if (!modal.open && sheet) closeSheet(); });
if (!('closedBy' in modal)) {
  modal.addEventListener('click', (event) => {
    if (event.target !== modal) return;
    const box = modal.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) closeSheet();
  });
}
window.addEventListener('resize', positionSheet);
window.addEventListener('scroll', positionSheet, { passive: true });
systemTheme.addEventListener('change', applyAppearance);
$('#status-icons').innerHTML = `5G ${icon('wifi')} ${icon('battery')}`;
render();

function assistantPage() {
  return `${titled('本地助手', { extra: iconButton('本地助手设置', 'settings', 'assistant-settings') })}<div class="scroll messages">${state.assistant.length ? state.assistant.map(([role, text]) => `<article class="message ${role}">${esc(text)}</article>`).join('') : '<p class="sub">本机助手可以处理手机任务和简短问答。</p>'}</div><footer class="composer"><form data-form="assistant">${textarea('message', '本机助手消息', '', '例如：明天下午3点提醒我开会')}<div class="split">${iconButton('手机能力与授权', 'phone', 'assistant-device')}<button type="submit" class="icon-btn send" aria-label="发送">${icon('send')}</button></div></form></footer>`;
}
