import { randomBytes } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { CAP_ENVIRONMENTS_V1, ENVIRONMENT_CHECKS, ENVIRONMENT_HEADER, ENVIRONMENT_PATHS, ENVIRONMENT_TTL } from '@dsh-mobile/protocol';
import { CAP_ENVIRONMENT_SETUP_V1, ENVIRONMENT_SETUP_HEADER, ENVIRONMENT_SETUP_PATHS, SETUP_RECIPE_IDS, SETUP_RISKS, SETUP_STEP_IDS, SETUP_TERMINAL_STATES } from '@dsh-mobile/protocol';
import { CONSOLE_STYLE_SOURCE } from './platform-console-style.ts';
import { CONSOLE_ROUTES, escape, page, type ConsoleContext } from './platform-console.ts';
import { environmentReceiptPath, setupReceiptPath } from './platform-environments.ts';
import { htmlResponse } from './platform-http-wire.ts';

export const environmentPage = '/me/environments';

export function renderEnvironmentPage(res: ServerResponse, context: ConsoleContext) {
  const nonce = randomBytes(18).toString('base64');
  res.setHeader('Content-Security-Policy', `default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; img-src 'self'; style-src ${CONSOLE_STYLE_SOURCE}; script-src 'nonce-${nonce}'; connect-src 'self'; require-trusted-types-for 'script'`);
  htmlResponse(res, 200, page('我的研发环境', `<div class="page-heading" id="environment-nav" data-csrf="${escape(context.csrf)}" data-actor="${escape(context.principal.account.accountId)}">
      <div class="actions" role="group" aria-label="环境视图"><button data-view="template">模板</button><button data-view="host">主机</button><button data-view="instance">项目</button></div>
      <div class="actions"><span class="muted">仅本人 · 固定独享主机</span><button id="reload">刷新</button></div></div>
    <noscript>管理环境需要启用 JavaScript。可先在<a href="${CONSOLE_ROUTES.me}">个人中心</a>核对主机授权。</noscript>
    <div id="environment-summary"><div id="environment-feedback"><p id="environment-status" tabindex="-1" role="status" class="notice">正在读取环境…</p>
      <div id="environment-pending" role="status" tabindex="-1" hidden></div></div></div>
    <div id="environment-content"></div>
    <dialog class="drawer drawer-wide" id="environment-drawer" aria-labelledby="environment-title"></dialog>`, context, environmentPage, `<script nonce="${nonce}">${script}</script>`));
}

const script = String.raw`(() => {
  const byId = id => document.getElementById(id);
  const nav = byId('environment-nav'), content = byId('environment-content'), note = byId('environment-status');
  const drawer = byId('environment-drawer'), notices = byId('environment-feedback'), recovery = byId('environment-pending');
  const paths = ${JSON.stringify({ list: ENVIRONMENT_PATHS.list, save: ENVIRONMENT_PATHS.save, receipt: environmentReceiptPath })};
  const setupPaths = ${JSON.stringify({ prepare: ENVIRONMENT_SETUP_PATHS.prepare, apply: ENVIRONMENT_SETUP_PATHS.apply, status: ENVIRONMENT_SETUP_PATHS.status, cancel: ENVIRONMENT_SETUP_PATHS.cancel, resume: ENVIRONMENT_SETUP_PATHS.resume, attest: ENVIRONMENT_SETUP_PATHS.attest, receipt: setupReceiptPath })};
  const checks = ${JSON.stringify(ENVIRONMENT_CHECKS)};
  const platforms = {darwin:'macOS',win32:'Windows',linux:'Linux'};
  const architectures = ['arm64','x64','x86_64','ia32','x86'];
  const kinds = {template:'模板',host:'主机',instance:'实例'};
  const actions = {inspect:'分析',test:'测试',deliver:'交付'};
  const states = {ready:'就绪',partial:'部分就绪',blocked:'受阻',unknown:'未知'};
  const labels = {volume:'卷身份',path:'目录边界',workspace:'工作区',git:'Git',repoIdentity:'仓库身份',versionMatch:'版本族',branch:'分支',worktree:'工作树',
    python:'Python',poetry:'Poetry',uv:'uv',task:'Task',privateDependencies:'私有依赖',testConfig:'测试配置',testDb:'测试数据库',gitlabAuth:'GitLab 登录',glab:'glab',suiteEvidence:'项目测试证据'};
  const advice = {volume:'重新连接原卷并确认身份',path:'检查根引用与链接边界',workspace:'核对已注册工作区 ID',repoIdentity:'重选正确仓库并核实摘要',versionMatch:'重选匹配版本的项目',
    branch:'核对目标分支',worktree:'检查工作树与独立环境',python:'检查本项目解释器、版本与架构',privateDependencies:'在主机补齐私有依赖',testConfig:'在主机核对测试配置',
    testDb:'核对测试库可用性',gitlabAuth:'在主机核实 GitLab 登录',suiteEvidence:'核实项目完整测试结果'};
  const runtime = {none:'仅源码',native:'原生','native-rosetta':'Rosetta',container:'容器'};
  const operationNames = {prepare:'生成计划',apply:'确认执行',resume:'继续',cancel:'取消初始化',attest:'结清旧执行'};
  const filters = {template:'',host:'',instance:''}, latest = new Map();
  const time = value => new Date(value).toLocaleString('zh-CN',{dateStyle:'medium',timeStyle:'long'});
  const newOperation = () => 'op_' + crypto.randomUUID().replaceAll('-','');
  let view = 'template', items = [], pending, busy = false, loaded = false, setup, editing, summary = '', lastReceipt, draft;
  const records = kind => items.filter(item => item.kind === kind);
  const values = kind => records(kind).map(item => item.value);
  const findTemplate = id => values('template').find(t => t.templateId === id);
  const availableHosts = () => values('candidate').filter(c => !values('host').some(h => h.hostId === c.hostId));
  const hostName = id => values('candidate').find(h => h.hostId === id)?.displayName;
  const hostLabel = id => [hostName(id),id].filter(Boolean).join(' · ');
  function add(parent, tag, text = '', css = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    node.className = css;
    parent.append(node);
    return node;
  }
  function button(parent, text, action, css = '') {
    const b = add(parent,'button',text,css);
    b.type = 'button';
    b.onclick = action;
    return b;
  }
  function feedback(message, focus = true) {
    const related = !drawer.open || (lastReceipt?.instanceId && setup?.item?.value.instanceId === lastReceipt.instanceId);
    note.textContent = [related && lastReceipt?.text,message].filter(Boolean).join('　');
    note.hidden = !note.textContent;
    if (focus) note.focus();
  }
  function dismiss(force = false) {
    if (!force && (busy || (editing?.dirty && !confirm('放弃尚未保存的修改并返回清单？')))) return;
    setup = editing = undefined;
    if (drawer.open) drawer.close();
    byId('environment-summary').append(notices);
    drawer.replaceChildren();
    feedback(summary,false);
    recover();
    return true;
  }
  function openDrawer(title, closeLabel) {
    drawer.replaceChildren();
    const top = add(drawer,'div','','drawer-head'), heading = add(top,'h2',title);
    heading.id = 'environment-title'; heading.tabIndex = -1;
    button(top,closeLabel,() => dismiss(true));
    drawer.append(notices);
    note.textContent = ''; note.hidden = true;
    const box = add(drawer,'div');
    if (!drawer.open) drawer.showModal();
    drawer.scrollTop = 0;
    heading.focus();
    return box;
  }
  drawer.oncancel = e => { e.preventDefault(); dismiss(); };
  function lock() {
    content.inert = busy;
    drawer.inert = busy;
    content.setAttribute('aria-busy', String(busy));
    for (const b of nav.querySelectorAll('button')) b.disabled = busy || (!loaded && b.hasAttribute('data-view'));
    for (const b of content.querySelectorAll('[data-write]')) b.disabled = !!pending;
    recovery.inert = busy;
  }
  const canonical = data => JSON.stringify(data, (_, x) => x && typeof x === 'object' && !Array.isArray(x)
    ? Object.fromEntries(Object.keys(x).sort().map(k => [k,x[k]])) : x);
  async function request(method, data, init = false) {
    const [header,cap] = init ? ['${ENVIRONMENT_SETUP_HEADER}','${CAP_ENVIRONMENT_SETUP_V1}'] : ['${ENVIRONMENT_HEADER}','${CAP_ENVIRONMENTS_V1}'];
    const response = await fetch((init ? setupPaths : paths)[method], {method:'POST', credentials:'same-origin', redirect:'error', cache:'no-store',
      body:canonical(data), signal:AbortSignal.timeout(30000), headers:{'Content-Type':'application/json','x-csrf-token':nav.dataset.csrf,[header]:cap}});
    if (response.status === 401) throw 'expired';
    if (response.status === 403) throw 'denied';
    const echoed = response.headers.get(header) === cap;
    if (response.status >= 500 || response.status === 408) throw echoed ? 'unknown' : 'noEcho';
    if (response.status === 409) throw 'conflict';
    if (response.status === 404) throw 'legacy';
    if (!echoed) throw response.ok && data.operationId && method !== 'receipt' ? 'noEcho' : 'legacy';
    if (!response.ok) throw 'invalid';
    return response.json();
  }
  const lostAccess = error => error === 'expired' || error === 'denied';
  function discardList() {
    loaded = false;
    items = [];
    latest.clear();
    content.replaceChildren();
  }
  function clearList(error) {
    discardList();
    if (lostAccess(error)) {
      pending = draft = undefined;
      lastReceipt = undefined;
      for (const k of Object.keys(filters)) filters[k] = '';
    }
    summary = ({expired:'登录已过期，请重新登录后核对原操作。',denied:'授权已失效，请核对本人主机、成员资格和策略同步。共用模板须重新核对所有关联主机。',
      legacy:'当前网关不支持环境管理或缺少能力回显，请核对部署版本。',conflict:'修订冲突，请刷新后比对最新配置和默认实例。',
      invalid:'清单分页不完整，请重新读取。'})[error] || '清单读取失败，请刷新重试。';
    dismiss(true);
    if (error === 'expired') add(content,'a','重新登录','button').href = '${CONSOLE_ROUTES.login}';
    if (error === 'denied') add(content,'a','返回个人中心核对授权','button').href = '${CONSOLE_ROUTES.me}';
    lock();
    note.focus();
  }
  async function sync() {
    if (busy) return;
    if (drawer.open && !dismiss()) return;
    if (pending) pending.checked = false;
    busy = true;
    lock();
    try {
      const next = [], seen = new Set();
      let cursor;
      do {
        feedback('正在读取第 ' + (seen.size + 1) + ' 批环境记录…',false);
        const started = Date.now();
        const result = await request('list',cursor ? {cursor} : {});
        if (!Array.isArray(result.items) || seen.has(result.nextCursor) || (result.nextCursor != null && !/^[a-f0-9]{64}$/.test(result.nextCursor))) throw 'invalid';
        for (const item of result.items) {
          if (item.kind === 'instance' && !item.stale) {
            item.expires = started + (Number.isFinite(item.remainingMs) ? Math.min(item.remainingMs,${ENVIRONMENT_TTL}) : 0);
          }
          next.push(item);
        }
        cursor = result.nextCursor;
        if (cursor) seen.add(cursor);
      } while (cursor);
      items = next;
      loaded = true;
      latest.clear();
      summary = '模板 ' + values('template').length + ' · 主机 ' + values('host').length + ' · 项目实例 ' + values('instance').length + ' · 刷新于 ' + time(Date.now());
      feedback(summary,false);
      draw();
      return true;
    } catch (error) { clearList(error); }
    finally { busy = false; lock(); }
  }
  const isStale = item => item.stale || item.expires <= Date.now() || (item.observedRevision != null && item.observedRevision !== item.environmentRevision);
  function result(parent, item, details = false) {
    const {probe, readiness, environmentRevision} = item;
    const stale = isStale(item);
    const current = !!probe && !stale;
    const state = name => states[current ? readiness[name] : 'unknown'] || states.unknown;
    parent.replaceChildren();
    add(parent,'span',state('overall'),'pill ' + (current && readiness.overall === 'ready' ? 'active' : 'pending'));
    add(parent,'small','环境修订 ' + environmentRevision + ' · ' + (probe ? 'Bridge 检测 ' + time(probe.observedAt) : '尚未检测') + (stale && probe ? '（已过期，仅供参考）' : ''));
    add(parent,'p',Object.entries(actions).map(([key,label]) => label + ' · ' + state(key)).join(' / '));
    if (!probe) return;
    const missing = probe.checks.filter(c => checks.includes(c.name) && c.state !== 'ready');
    if (!details) {
      if (missing.length) add(parent,'small',(stale ? '上次缺项' : '待核对') + ' · ' + missing.map(c => labels[c.name]).join('、'));
      return;
    }
    if (stale && item.observedRevision) add(parent,'p','上次检测对应环境修订 ' + item.observedRevision,'muted');
    const facts = [probe.branch, probe.head?.slice(0,12), probe.dirty == null ? '修改情况未知' : probe.dirty ? '有未提交修改' : '未发现未提交修改'].filter(Boolean);
    add(parent,'p',facts.join(' · '),'muted');
    const req = findTemplate(item.value.templateId)?.requirements;
    if (!req) return;
    const groups = {inspect:[...checks.slice(0,8),...req.inspect],test:['python','task',...req.test],deliver:['glab','gitlabAuth','suiteEvidence',...req.deliver]};
    const listed = new Set();
    for (const [key,names] of Object.entries(groups)) {
      add(parent,'h3',(stale ? '上次检测 · ' : '') + actions[key] + (key === 'inspect' ? '' : key === 'test' ? ' · 另需满足分析条件' : ' · 另需满足测试条件'));
      const before = listed.size;
      for (const name of names) {
        const check = probe.checks.find(c => c.name === name);
        if (check?.state === 'ready' || listed.has(name)) continue;
        listed.add(name);
        const suggestion = check?.reason === 'source-only' ? '仅源码模式，需另行配置运行环境' : advice[name] || '核对 DSH 宿主进程可见的工具';
        add(parent,'p',labels[name] + ' · ' + (states[check?.state] || '未知') + '。' + suggestion + '。');
      }
      if (before === listed.size) add(parent,'p','本组没有新增缺项。','muted');
    }
    for (const c of missing) if (!listed.has(c.name)) add(parent,'p',labels[c.name] + ' · ' + (states[c.state] || '未知') + '。' + (advice[c.name] || '请在主机核对工具') + '。');
  }
  function inspect(item) {
    const v = item.value, box = openDrawer('环境检测 · ' + v.workspaceId,'返回');
    add(box,'p',v.projectId + ' · ' + hostLabel(v.hostId) + ' · ' + v.instanceId,'muted');
    add(box,'p','Bridge 按本机映射与注册工作区只读检测。样本最多有效 5 分钟，失联或配置变化后须等新报告。刷新只读取已有证据，不授予执行权限。','notice');
    const report = add(box,'div');
    report.dataset.report = v.instanceId;
    result(report,item,true);
    button(box,'刷新清单',sync);
    recover();
  }
  setInterval(() => {
    for (const item of items) if (!item.stale && item.expires <= Date.now()) {
      item.stale = true;
      for (const cell of document.querySelectorAll('[data-report]')) if (cell.dataset.report === item.value.instanceId) result(cell,item,drawer.contains(cell));
    }
    if (!busy && setup?.expires <= Date.now()) renderSetup(setup);
  }, 1000);
  function table(parent, name, headings) {
    const frame = add(parent,'div','','frame');
    frame.tabIndex = 0;
    frame.setAttribute('role','region'); frame.setAttribute('aria-label',name);
    const table = add(frame,'table','','stackable'), head = add(add(table,'thead'),'tr'), body = add(table,'tbody');
    for (const text of headings) add(head,'th',text).scope = 'col';
    return () => {
      const row = add(body,'tr');
      return headings.map(text => { const cell = add(row,'td'); cell.dataset.label = text; return cell; });
    };
  }
  const idOf = (v,kind) => kind === 'instance' ? v.instanceId : kind === 'template' ? v.templateId : v.hostId;
  function lookupRun(parent,item) {
    const form = add(parent,'form','','actions');
    form.method = 'post';
    const input = field(form,'runId',item ? '本实例运行号' : '本人运行号','');
    input.pattern = 'es_[a-f0-9]{32}'; input.placeholder = 'es_ 开头的完整运行号';
    add(form,'button','查找运行').type = 'submit';
    form.onsubmit = e => { e.preventDefault(); setupView(item,input.value); };
  }
  function draw() {
    content.replaceChildren();
    for (const b of nav.querySelectorAll('[data-view]')) {
      b.setAttribute('aria-pressed',String(b.dataset.view === view));
      b.className = b.dataset.view === view ? 'button-primary' : '';
    }
    const title = kinds[view], list = records(view), candidates = values('candidate');
    const blocked = !candidates.length ? '暂无已获授权的固定所有者主机。请核对主机已获批启用、由本人固定独享、成员有效且策略已同步。管理员不能代办。'
      : view === 'host' && !availableHosts().length ? '所有获授权主机均已配置。可编辑现有映射。'
      : view === 'instance' && (!values('host').length || !values('template').length) ? '请先保存模板和主机映射，再绑定注册工作区。' : '';
    if (blocked) {
      const help = add(content,'p',blocked + ' ','muted');
      if (!candidates.length) add(help,'a','到个人中心核对授权').href = '${CONSOLE_ROUTES.me}';
    }
    const card = add(content,'div','','table-card'), top = add(card,'div','','table-heading');
    add(top,'h3',({template:'项目模板',host:'主机映射',instance:'项目绑定'})[view]);
    const tools = add(top,'div','','table-tools');
    const search = list.length && field(tools,'filter',({template:'搜索项目或版本',host:'查找主机',instance:'筛选项目、版本、主机、实例或工作区'})[view],filters[view],null,false);
    if (!blocked) button(tools,'新建' + title,() => edit({}),'button-primary').dataset.write = '';
    const headings = {template:['项目','版本族','适用平台','已绑定','操作'],host:['固定主机','平台与架构','并发','逻辑根','操作'],instance:['工作区','项目与环境','检测结果','初始化','操作']};
    const row = list.length && table(card,title + '清单',headings[view]), entries = [];
    for (const item of list) {
      const v = item.value, [name,detail,status,meta,ops] = row();
      const key = idOf(v,view);
      entries.push([name.parentElement,[key,v.projectId,v.versionFamily,findTemplate(v.templateId)?.versionFamily,v.hostId,hostName(v.hostId),v.workspaceId].join(' ').toLowerCase()]);
      const line = add(ops,'div','','actions');
      button(line,'编辑' + title,() => edit(v)).dataset.write = key;
      add(ops,'small','配置修订 ' + v.revision);
      if (view === 'template') {
        add(name,'strong',v.projectId); add(name,'code',key,'identifier');
        detail.textContent = v.versionFamily;
        status.textContent = v.platforms.map(p => platforms[p]).join(' / ');
        meta.textContent = values('instance').filter(i => i.templateId === key).length + ' 个实例';
        const extra = add(name,'details'); add(extra,'summary','查看附加检查');
        for (const [action,label] of Object.entries(actions)) add(extra,'p',label + ' · ' + (v.requirements[action].map(c => labels[c]).join('、') || '无'));
      } else if (view === 'host') {
        add(name,'strong',hostName(key) || '已获授权'); add(name,'code',key,'identifier');
        detail.textContent = platforms[v.platform] + ' / ' + v.arch;
        status.textContent = v.maxParallel + ' · 写入 ' + v.maxWriters;
        meta.textContent = v.roots.map(r => r.ref).join('、'); add(meta,'small','工作树根 ' + v.worktreeRootRef);
        const linked = records('instance').filter(i => i.value.hostId === v.hostId);
        if (!linked.length) add(name,'small','尚未绑定项目，暂无检测结果。');
        else button(line,'已绑定项目（' + linked.length + '）',() => {
          filters.instance = v.hostId;
          view = 'instance'; draw(); content.querySelector('[name=filter]').focus();
        });
      } else {
        add(name,'strong',v.workspaceId); add(name,'code',key,'identifier');
        if (v.preferred) add(name,'small','默认实例','pill owner');
        add(detail,'strong',v.projectId + ' · ' + (findTemplate(v.templateId)?.versionFamily || '版本未知'));
        add(detail,'small',[hostName(v.hostId),runtime[v.runtime],v.rootRef].filter(Boolean).join(' · '));
        add(detail,'code',v.hostId,'identifier');
        status.dataset.report = key; result(status,item);
        button(line,'检测',() => inspect(item));
        meta.dataset.setup = key; meta.textContent = latest.get(key) || '未读取';
        button(line,'初始化',() => setupView(item));
      }
    }
    const empty = add(card,'p',list.length ? '没有匹配的' + title + '。' : '暂无' + title + '。','empty');
    if (search) {
      search.type = 'search';
      const count = add(tools,'span'); count.setAttribute('role','status');
      search.oninput = () => {
        filters[view] = search.value;
        for (const [row,words] of entries) row.hidden = !words.includes(search.value.trim().toLowerCase());
        const shown = entries.filter(([row]) => !row.hidden).length;
        count.textContent = shown + ' / ' + list.length;
        empty.hidden = !!shown;
      };
      search.oninput();
    }
    if (view === 'instance') {
      add(content,'p','只读检测由主机上报。选择实例后可按原运行号核对初始化状态。','muted');
      lookupRun(content);
    }
    if (draft && draft.kind === view) showDraft();
    recover();
    lock();
  }
  function options(select, choices, value) {
    select.replaceChildren();
    for (const [key,label] of choices) add(select,'option',label).value = key;
    if (value !== undefined) select.value = value;
  }
  function field(parent, name, label, value, choices, required = true) {
    const wrap = add(parent,'label',label + ' ');
    const input = add(wrap,choices ? 'select' : 'input');
    input.name = name;
    input.required = required;
    if (choices) options(input,choices,value);
    else input.value = value ?? '';
    return input;
  }
  function checkbox(parent, name, label, checked, value) {
    const wrap = add(parent,'label'), input = add(wrap,'input');
    input.type = 'checkbox'; input.name = name; input.checked = checked; input.value = value;
    wrap.append(' ' + label);
    return input;
  }
  function templateForm(form, v, linked) {
    const grid = add(form,'div','','detail-grid');
    const project = field(grid,'projectId','项目标识',v.projectId);
    project.placeholder = '英文字母或数字开头，例如 client-app';
    project.readOnly = !!linked.length;
    const version = field(grid,'versionFamily','版本族',v.versionFamily);
    version.placeholder = '例如 4.5.x 或 5.3.1';
    version.pattern = /\d{1,4}(?:\.\d{1,4}){0,2}(?:\.x)?/.source;
    const fieldset = add(form,'fieldset'); add(fieldset,'legend','适用平台 · 至少选择一项');
    const line = add(fieldset,'div','','actions');
    for (const [key,label] of Object.entries(platforms)) checkbox(line,'platforms',label,v.platforms?.includes(key) ?? false,key);
    add(form,'p','Linux 可登记。当前受信初始化配方仅覆盖部分 macOS 和 Windows 环境。','muted');
    add(form,'p','分析须核对卷、目录、工作区、Git、仓库身份、版本、分支和工作树。测试另需 Python 和 Task，交付还需 glab、GitLab 登录和完整测试证据。附加检查不替代基础条件。','muted');
    for (const [key,label] of Object.entries(actions)) {
      const group = add(form,'details','','fold');
      add(group,'summary',label + '附加检查');
      const row = add(group,'div','','actions');
      for (const c of checks) checkbox(row,key,labels[c],v.requirements?.[key].includes(c) ?? false,c);
    }
    return data => {
      const platforms = data.getAll('platforms');
      if (!platforms.length) throw '请选择适用平台。';
      if (linked.some(i => !platforms.includes(values('host').find(h => h.hostId === i.hostId)?.platform))) throw '不能移除已绑定主机的平台，请先核对关联实例。';
      return {...(v.templateId ? {templateId:v.templateId} : {}),projectId:data.get('projectId').trim(),versionFamily:data.get('versionFamily').trim(),platforms,
        requirements:Object.fromEntries(Object.keys(actions).map(key => [key,data.getAll(key)]))};
    };
  }
  function hostForm(form, v, linked) {
    const grid = add(form,'div','','detail-grid');
    field(grid,'hostId','获授权主机',v.hostId,(v.hostId ? [v] : availableHosts()).map(h => [h.hostId,hostLabel(h.hostId)]));
    field(grid,'platform','平台',v.platform,[['','请选择平台'],...Object.entries(platforms)]);
    field(grid,'arch','架构',v.arch,[['','请选择架构'],...architectures.map(a => [a,a])]);
    field(grid,'worktreeRootRef','工作树根引用',v.worktreeRootRef ?? 'workspace.worktreeRoot');
    for (const [key,label] of [['maxParallel','最大并发'],['maxWriters','最大写入并发']]) {
      const n = field(grid,key,label,v[key] ?? 1);
      n.type = 'number'; n.min = '1'; n.step = '1';
    }
    add(form,'p','并发上限仅保存配置，不申请运行锁。优先留空路径，由本机解析逻辑引用。必要时只填本平台非敏感绝对路径。移除引用不会删除目录。','muted');
    const roots = add(form,'div');
    const more = button(form,'添加根引用',() => { if (roots.childElementCount < 32) addRoot({}).focus(); });
    function addRoot(r) {
      const line = add(roots,'div','','actions');
      const ref = field(line,'ref','根引用',r.ref);
      const path = field(line,'path','路径（可选）',r.path,null,false);
      path.autocomplete = 'off'; path.maxLength = 1024;
      const used = linked.filter(i => i.rootRef === r.ref);
      if (used.length) add(line,'small','使用中 · ' + used.map(i => i.workspaceId).join('、'));
      button(line,'移除此行',() => { line.remove(); more.disabled = false; editing.dirty = true; more.focus(); });
      more.disabled = roots.childElementCount >= 32;
      return ref;
    }
    (v.roots ?? [{ref:'project.root'},{ref:'workspace.worktreeRoot'}]).forEach(addRoot);
    more.addEventListener('click',() => { editing.dirty = true; });
    add(form,'small','最多 32 行。引用须唯一，并且包含工作树根与项目正在使用的根。');
    return data => {
      const maxParallel = Number(data.get('maxParallel')), maxWriters = Number(data.get('maxWriters'));
      if (![maxParallel,maxWriters].every(n => Number.isSafeInteger(n) && n > 0) || maxWriters > maxParallel) throw '并发上限须为正整数，写入并发不能超过最大并发。';
      const refs = data.getAll('ref').map(x => x.trim()), paths = data.getAll('path'), worktreeRootRef = data.get('worktreeRootRef').trim();
      const platform = data.get('platform');
      refs.forEach((ref,i) => {
        if (refs.indexOf(ref) !== i || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(ref)) throw '第 ' + (i + 1) + ' 行根引用重复或格式错误。';
        const path = paths[i];
        if (path && (!(platform === 'win32' ? /^[A-Za-z]:[\\/][^\\/]/ : /^\/[^/]/).test(path) || /[\x00-\x1f$\x60%]/.test(path)
          || path.split(/[\\/]/).some(p => p === '.' || p === '..'))) throw '第 ' + (i + 1) + ' 行请填写所选平台的绝对路径，或留空。';
      });
      if (!refs.includes(worktreeRootRef)) throw '至少保留一行，且须包含工作树根引用。';
      for (const i of linked) {
        if (!refs.includes(i.rootRef)) throw i.workspaceId + ' 仍在使用根引用 ' + i.rootRef + '。';
        if (!findTemplate(i.templateId)?.platforms.includes(platform)) throw i.workspaceId + ' 的模板不支持所选平台。';
      }
      return {hostId:data.get('hostId'),platform:data.get('platform'),arch:data.get('arch'),maxParallel,maxWriters,worktreeRootRef,
        roots:refs.map((ref,i) => paths[i] ? {ref,path:paths[i]} : {ref})};
    };
  }
  function instanceForm(form,v) {
    const grid = add(form,'div','','detail-grid');
    const host = field(grid,'hostId','主机',v.hostId,values('host').filter(h => !v.hostId || h.hostId === v.hostId).map(h => [h.hostId,hostLabel(h.hostId)]));
    const template = field(grid,'templateId','项目与版本模板',undefined,[]);
    const root = field(grid,'rootRef','项目根引用',undefined,[]);
    const mismatch = add(grid,'div','','notice');
    add(mismatch,'p','该主机没有匹配平台的模板。请先编辑模板，再绑定项目。');
    button(mismatch,'返回模板',() => { if (dismiss()) { view = 'template'; draw(); } });
    function update() {
      const h = values('host').find(h => h.hostId === host.value);
      options(template,values('template').filter(t => t.platforms.includes(h.platform) && (!v.projectId || t.projectId === v.projectId))
        .map(t => [t.templateId,t.projectId + ' · ' + t.versionFamily + ' · ' + t.templateId]),v.templateId);
      options(root,h.roots.map(r => [r.ref,r.ref]),v.rootRef);
      mismatch.hidden = !!template.options.length;
      template.required = mismatch.hidden;
    }
    host.onchange = update;
    update();
    field(grid,'workspaceId','已注册工作区 ID',v.workspaceId);
    const repo = field(grid,'repoKey','仓库身份摘要（SHA-256）',v.repoKey);
    repo.pattern = '[a-f0-9]{64}'; repo.placeholder = '64 位小写十六进制，勿填仓库地址';
    field(grid,'runtime','运行方式',v.runtime,Object.entries(runtime));
    field(grid,'pythonArch','Python 架构',v.pythonArch,[['','未指定'],...architectures.map(a => [a,a])],false);
    field(grid,'branch','预期分支（可选）',v.branch,null,false);
    checkbox(form,'preferred','设为本机该项目的默认实例',v.preferred,'yes');
    add(form,'p','请在主机通过 environmentRepoKey 对去除凭据的远端生成摘要。登记后仍须由 Bridge 核对工作区和仓库身份。仅源码可选分析范围，容器暂无受信配方。','muted');
    add(form,'p','切换默认实例时先取消并保存原默认项，再将新实例设为默认。两次保存之间可没有默认项。','muted');
    return data => {
      if (!template.value) throw '请先选择与主机匹配的模板。';
      const hostId = data.get('hostId'), templateId = data.get('templateId'), projectId = findTemplate(templateId).projectId;
      const preferred = data.has('preferred'), pythonArch = data.get('pythonArch'), branch = data.get('branch').trim();
      const siblings = values('instance').filter(i => i.instanceId !== v.instanceId && i.hostId === hostId && i.projectId === projectId);
      const old = siblings.find(i => i.preferred);
      if (preferred && old) throw '请先取消本机该项目已有的默认实例 ' + old.workspaceId + '，保存后再切换。';
      if (siblings.some(i => i.workspaceId === data.get('workspaceId').trim())) throw '本机该项目已绑定这个工作区，不能重复登记。';
      return {...(v.instanceId ? {instanceId:v.instanceId} : {}),hostId,templateId,projectId,preferred,workspaceId:data.get('workspaceId').trim(),
        repoKey:data.get('repoKey').trim(),rootRef:data.get('rootRef'),runtime:data.get('runtime'),...(pythonArch ? {pythonArch} : {}),...(branch ? {branch} : {})};
    };
  }
  function showDraft() {
    const old = draft, current = values(view).find(v => idOf(v,view) === old.id);
    if (!current) return;
    const box = add(content,'details','','fold');
    add(box,'summary','比对上次未保存的修改 · ' + old.id + ' · 修订 ' + old.revision + ' → ' + current.revision);
    add(box,'p','只暂存本页可恢复的配置。路径按当前主机保留，请重新核对后再保存。','muted');
    const fields = {projectId:'项目',versionFamily:'版本族',platforms:'适用平台',requirements:'附加检查',platform:'平台',arch:'架构',
      worktreeRootRef:'工作树根',maxParallel:'最大并发',maxWriters:'写入并发',workspaceId:'工作区',templateId:'模板',rootRef:'项目根',
      runtime:'运行方式',pythonArch:'Python 架构',branch:'分支',preferred:'默认实例'};
    const changes = Object.keys(old.fields).filter(k => fields[k] && canonical(old.fields[k]) !== canonical(current[k]));
    for (const k of changes) add(box,'p',fields[k] + ' · 当前 ' + (canonical(current[k]) ?? '未设置') + ' → 上次输入 ' + canonical(old.fields[k]));
    if (!changes.length) add(box,'p','暂存的非敏感字段与当前配置一致。');
    button(box,'将上次输入带回编辑',() => edit({...current,...old.fields})).dataset.write = '';
    button(box,'放弃上次输入',() => { draft = undefined; box.remove(); });
  }
  function edit(v) {
    if (busy || pending) return;
    const box = openDrawer((v.revision ? '编辑' : '新建') + kinds[view],'取消');
    editing = {dirty:false};
    const id = idOf(v,view), linked = id ? values('instance').filter(i => idOf(i,view) === id) : [];
    if (id) add(box,'code',id + ' · 配置修订 ' + v.revision,'identifier');
    if (linked.length) {
      add(box,'p','保存将更新 ' + new Set(linked.map(i => i.hostId)).size + ' 台主机上 ' + linked.length + ' 个可见实例的环境修订。原检测需重做，未开始的旧计划可能失效，执行中的运行须核对主机回执。','notice');
      const list = add(box,'ul');
      for (const i of linked) add(list,'li',i.projectId + ' · ' + i.workspaceId + ' · ' + hostLabel(i.hostId) + ' · ' + i.instanceId);
    }
    const form = add(box,'form');
    form.autocomplete = 'off';
    form.method = 'post';
    form.oninput = () => { editing.dirty = true; };
    const collect = {template:templateForm,host:hostForm,instance:instanceForm}[view](form,v,linked);
    const line = add(form,'div','','drawer-actions actions');
    add(line,'button','保存' + kinds[view],'button-primary').type = 'submit';
    button(line,'放弃修改',() => dismiss(true));
    form.onsubmit = e => {
      e.preventDefault();
      if (busy || pending) return;
      try {
        const value = collect(new FormData(form));
        submit('save',{kind:view,operationId:newOperation(),expectedRevision:v.revision ?? 0,value});
      } catch (error) { feedback(typeof error === 'string' ? error : '请检查配置。'); }
    };
  }
  // --- Authorized setup: plan, host preview, per-risk confirmation, receipts. Only the owner's me API is called. ---
  const riskRules = ${JSON.stringify(SETUP_RISKS)};
  const finalStates = ${JSON.stringify(SETUP_TERMINAL_STATES)};
  const scopes = {inspect:'分析',test:'测试'};
  const runStates = {abandoned:'已核实停止并结清','awaiting-preview':'等待主机预览',previewed:'已预览，待确认',blocked:'预览受阻',approved:'已确认，等待执行','cancel-requested':'已请求取消',
    expired:'确认已过期',superseded:'已失效',running:'执行中',paused:'已暂停','waiting-login':'等待本机登录','waiting-manual':'等待人工步骤',
    'needs-verification':'待核实',succeeded:'已完成',failed:'失败','rolling-back':'回退中','rolled-back':'已回退',cancelled:'已取消',revoked:'已撤权'};
  const stepNames = {precheck:'预检',tools:'工具',repository:'仓库',runtime:'独立运行环境',dependencies:'依赖',workspace:'工作区注册',selfcheck:'自检'};
  const stepGuide = {precheck:'只读核对映射、原卷、目录边界与已有环境。',tools:'核对固定来源，按需暂存工具，不做系统级安装。',
    repository:'核对仓库摘要和分支，遇到冲突即停止。认证须在原主机完成。',runtime:'仅创建本次独立环境，不覆盖原环境。',
    dependencies:'按锁文件在本次环境中处理依赖，私有源须在原主机核对。',workspace:'核对共享登记与目标位置，登记需要人工撤销。',
    selfcheck:'自检只核对仓库与适用的运行条件。完整测试和交付证据另查。'};
  const riskNames = {'creates-directories':'将创建目录','network-access':'需要网络访问','login-may-be-required':'可能需要本机登录','private-index-manual':'私有依赖需人工处理',
    'rosetta-runtime':'使用 Rosetta 运行环境','shared-registry':'写入共享工作区登记','disk-unknown':'磁盘占用未知','staged-tool':'使用暂存工具',
    'manual-registration':'工作区需人工登记','disk-insufficient':'磁盘空间不足','target-not-empty':'目标目录非空','target-indirect':'目标经链接或间接路径',
    'volume-changed':'卷身份已变化','environment-mismatch':'运行环境不匹配','source-changed':'来源已变化','existing-environment':'已有运行环境',
    'occupancy-unknown':'占用情况未知','resource-busy':'资源被占用'};
  const manualNames = {'git-login':'Git 登录','private-index':'私有依赖源','workspace-registration':'工作区登记','local-mapping':'本机映射','test-services':'测试服务',
    'delivery-login':'交付登录','install-tool':'安装工具'};
  const previewStates = {present:'已存在',absent:'将创建',blocked:'受阻',manual:'需人工',unknown:'未知','not-applicable':'不适用'};
  const stepStates = {pending:'待执行',running:'执行中',done:'完成',skipped:'跳过',failed:'失败','needs-verification':'待核实','waiting-login':'等待登录',
    'waiting-manual':'等待人工',cancelled:'已取消','rolled-back':'已回退','rollback-skipped':'未回退'};
  const access = {read:'只读',create:'创建',modify:'修改'};
  const rollbacks = {none:'无需回退','remove-created':'移除本次创建',manual:'人工回退'};
  const boundaries = {'created-by-run-only':'仅回收本次创建','existing-untouched':'不改动已有内容','shared-untouched':'不改动共享资源',
    'workspace-registration-manual':'工作区登记需人工撤销','no-system-install':'不做系统级安装','no-database-init':'不初始化数据库','no-privilege-escalation':'不提权'};
  const notes = {revoked:'主机已失去授权，不可执行。','executor-disabled':'该主机仅支持预览，不能确认执行。',
    'preview-expired':'预览已过期或主机曾离线，请等待主机重新预览后再确认。','environment-changed':'配置已变更，不再下发执行。请核实主机状态。',
    'authority-changed':'主机授权已变化，不再下发执行。','approval-expired':'确认已过期，不再下发执行。仍须等主机回执，必要时申请取消。'};
  const setupErrors = {legacy:'当前网关不支持初始化或缺少能力回显，请核对部署版本。',conflict:'状态或修订已变化，请刷新后重新核对计划与预览。',
    invalid:'请求未被接受，请核对配方、相对路径与需确认的风险。'};
  const risk = code => (riskNames[code] || code) + (riskRules[code]?.blocks ? '（阻断）' : riskRules[code]?.ack ? '（需确认）' : '');
  const list = (values, names) => values.map(x => names[x] || x).join('、') || '无';
  const disk = d => d.estimate === 'none' ? '无' : d.estimate === 'bounded' ? '约 ' + Math.round(d.bytes / 1048576) + ' MiB' : '未知';
  function sameInstance(op,item) {
    const v = item?.value;
    return !!v && op.actor === nav.dataset.actor && op.hostId === v.hostId && op.projectId === v.projectId && op.instanceId === v.instanceId;
  }
  function canRetry(op) {
    if (!loaded || pending !== op || !op.checked || op.actor !== nav.dataset.actor) return false;
    if (op.method === 'save') {
      const { kind, value, expectedRevision } = op.body;
      const saved = values(kind).find(v => idOf(v,kind) === idOf(value,kind));
      return !drawer.open && !!values('candidate').length && (saved?.revision || 0) === expectedRevision
        && (!op.hostId || values('candidate').some(v => v.hostId === op.hostId));
    }
    if (!sameInstance(op,setup?.item) || setup.query || !setup.data || setup.restricted) return false;
    const { available, items } = setup.data;
    if (op.method === 'prepare') return available?.environmentRevision === op.body.expectedRevision && items[0]?.runId === op.latest
      && (!op.latest || (!!op.revision && op.revision === items[0].revision))
      && available.recipes.some(r => r.recipeId === op.body.recipeId && r.scopes.includes(op.body.scope)) && !activeRun(items);
    const run = items.find(r => r.runId === op.body.runId);
    return run && !!op.revision && run.revision === op.revision && allowed(run,op.method)
      && (op.method !== 'apply' || run.preview.previewDigest === op.body.previewDigest && run.recipeDigest === op.body.recipeDigest)
      && (op.method !== 'attest' || run.evidence.evidenceId === op.body.evidenceId);
  }
  function recover() {
    const op = pending;
    recovery.replaceChildren();
    recovery.hidden = !op;
    if (!op) return;
    recovery.className = 'notice';
    const save = op.method === 'save';
    const here = save ? !drawer.open : sameInstance(op,setup?.item) && !setup.query;
    add(recovery,'strong',op.label + '结果未知 · ' + op.body.operationId);
    add(recovery,'p',op.target);
    if (op.warning) add(recovery,'p',op.warning);
    if (!here) {
      const original = records('instance').find(i => sameInstance(op,i));
      if (original) button(recovery,'返回 ' + original.value.workspaceId + ' 核对原操作',() => setupView(original));
      else add(recovery,'p','请刷新清单核对原主机授权。仅本人可按原运行号查阅状态。');
      return;
    }
    add(recovery,'p','请保留本页。查询只读取原会话的回执和当前状态，核对前不会重发。');
    const line = add(recovery,'div','','actions');
    button(line,'查询原操作',() => verify(op));
    if (op.checked) {
      const can = canRetry(op);
      add(recovery,'p',can ? '暂未查到回执。可按原号和原内容重试，已受理的操作只会返回原回执。' : '暂未查到回执，当前条件已变化。请按最新记录重新核对。');
      if (can) button(line,'重试原操作 · ' + op.label,() => send(op),'button-primary');
      button(line,'结束本次核对',() => {
        if (!confirm('结束对 ' + op.body.operationId + ' 的核对？这不会取消请求，后续请核对最新记录。')) return;
        pending = undefined; recover(); lock();
        if (setup) loadSetup(setup); else sync();
      });
    }
  }
  function received(op, receipt, lookup = false) {
    const { method, body } = op;
    if (method === 'save') {
      const id = idOf(body.value,body.kind);
      if (!receipt?.id || (id && receipt.id !== id) || receipt.revision !== body.expectedRevision + 1) throw 'unknown';
      lastReceipt = {text:'已保存。' + op.label + ' · ' + receipt.id + ' · 配置修订 ' + receipt.revision + ' · 操作号 ' + body.operationId};
      draft = undefined;
    } else {
      if (!/^es_[a-f0-9]{32}$/.test(receipt?.runId) || (body.runId && body.runId !== receipt.runId)) throw 'unknown';
      const state = receipt.state;
      const messages = {
        prepare: state === 'awaiting-preview' && '计划已生成，等待主机预览。',
        apply: state === 'approved' && '已确认，等待主机执行。',
        cancel: state === 'cancelled' ? '已提交取消，未开始的初始化已取消。' : state === 'cancel-requested' && '已提交取消，等待主机回执。',
        resume: ['waiting-login','waiting-manual'].includes(state) && Number.isSafeInteger(receipt.resume) && '已通知主机继续，等待步骤回执。',
        attest: state === 'abandoned' && '原执行已结清。请重新生成计划并预览。',
      };
      if (!messages[method]) throw 'unknown';
      if (!lookup && method === 'prepare' && (receipt.recipe?.instanceId !== op.instanceId || receipt.recipe.hostId !== op.hostId || !receipt.recipeDigest)) throw 'unknown';
      if (!lookup && method === 'apply' && (receipt.approval?.runId !== body.runId || receipt.approval.hostId !== op.hostId
        || receipt.approval.accountId !== op.actor || receipt.approval.previewDigest !== body.previewDigest || receipt.approval.recipeDigest !== body.recipeDigest)) throw 'unknown';
      lastReceipt = {instanceId:op.instanceId,text:op.label + '回执 · ' + messages[method] + ' 运行号 ' + receipt.runId + ' · 操作号 ' + body.operationId};
    }
    pending = undefined;
    recover();
    feedback('',false);
  }
  async function verify(op) {
    if (busy || pending !== op || op.actor !== nav.dataset.actor || (op.method !== 'save' && !sameInstance(op,setup?.item))) return;
    busy = true; op.checked = false; lock();
    const init = op.method !== 'save';
    try {
      const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical(op.body)));
      const digest = Array.from(new Uint8Array(bytes),b => b.toString(16).padStart(2,'0')).join('');
      const query = {method:op.method,operationId:op.body.operationId,digest};
      if (init) Object.assign(query,{hostId:op.hostId,instanceId:op.instanceId,...(op.body.runId ? {runId:op.body.runId} : {})});
      const result = await request('receipt',query,init);
      if (Object.keys(query).some(key => result[key] !== query[key])) throw 'unknown';
      if (result.receipt !== null) received(op,result.receipt,true);
      op.warning = '';
    } catch (error) {
      if (lostAccess(error)) clearList(error);
      else {
        op.warning = error === 'legacy' ? '网关不支持原号查询或没有回显能力，请先核对部署版本。' : error === 'conflict' ? '操作号或摘要冲突，请核对原记录，不能重试。' : '未能核实原回执，请稍后再次查询。';
        recover();
      }
      return;
    } finally { busy = false; lock(); }
    const ok = init ? await loadSetup(setup) : await sync();
    if (ok && pending === op) { op.checked = true; recover(); }
  }
  function submit(method,body,run) {
    if (pending || busy) return;
    const v = method === 'save' ? body.value : setup.item.value;
    const label = method === 'save' ? '保存' + kinds[body.kind] : operationNames[method];
    const target = [v.projectId,v.workspaceId,v.hostId,v.instanceId,v.versionFamily,body.runId || (method === 'prepare' ? '待分配运行号' : ''),body.target?.relativePath].filter(Boolean).join(' · ');
    send({method,body,label,target,actor:nav.dataset.actor,hostId:v.hostId,projectId:v.projectId,instanceId:v.instanceId,
      revision:run?.revision ?? setup?.data?.items[0]?.revision,latest:setup?.data?.items[0]?.runId});
  }
  async function send(op) {
    if (busy || (pending && !canRetry(op))) return;
    const { body, method } = op, init = method !== 'save';
    if (init && !sameInstance(op,setup?.item)) return;
    busy = true; lock(); lastReceipt = undefined;
    feedback('正在提交' + op.label + ' · ' + op.target,false);
    try {
      received(op,await request(method,body,init));
    } catch (error) {
      pending = undefined;
      if (lostAccess(error)) { clearList(error); return; }
      if (error === 'invalid') {
        feedback(init ? setupErrors.invalid : '请核对字段格式、根引用、工作区与默认实例。');
        recover(); return;
      }
      if (error === 'conflict' || error === 'legacy') {
        if (!init) {
          if (error === 'conflict' && body.expectedRevision) {
            const {roots,repoKey,...fields} = body.value;
            draft = {kind:body.kind,id:idOf(body.value,body.kind),revision:body.expectedRevision,fields};
          }
          clearList(error); return;
        }
        setup.data = undefined; setup.box.replaceChildren();
        feedback(setupErrors[error]); recover(); return;
      }
      op.checked = false;
      op.warning = error === 'noEcho' ? '本次响应缺少能力回显，须重新核对网关与原回执。' : '未取得可核对的写入回执。';
      pending = op;
      if (!init) dismiss(true);
      else { setup.data = undefined; setup.box.replaceChildren(); feedback('',false); }
      recover();
      return;
    } finally {
      busy = false; lock();
      if (pending) recovery.focus();
    }
    if (init) await loadSetup(setup);
    else { dismiss(true); await sync(); }
  }
  function setupPlan(parent, run, open) {
    const r = run.recipe, box = add(parent,'details','','fold');
    box.open = open;
    add(box,'summary','计划详情 · 七步');
    add(box,'p',r.projectId + ' · ' + r.versionFamily + ' · ' + r.workspaceId + ' · 配方修订 ' + r.recipeRevision);
    add(box,'p',platforms[r.platform] + ' · ' + r.arch + ' · ' + runtime[r.runtime] + ' · ' + r.manager + ' · Python ' + r.python.version + '（' + r.python.arch + '）· 工具 ' + r.tools.join('、'));
    add(box,'code','仓库身份 ' + r.repoKey,'identifier');
    add(box,'code','配方摘要 ' + run.recipeDigest,'identifier');
    const steps = add(box,'ol');
    for (const s of r.steps) {
      const row = add(steps,'li'), parts = [];
      add(row,'strong',stepNames[s.stepId]);
      if (!s.applicable) parts.push('不适用 · ' + (s.notApplicable === 'source-only' ? '仅源码' : '本次范围不需要'));
      else {
        add(row,'small',stepGuide[s.stepId]);
        if (s.sources.length) parts.push('来源 ' + s.sources.map(x => x.name + (x.version ? ' ' + x.version : '') + (x.arch ? '（' + x.arch + '）' : '') + (x.branch ? ' @' + x.branch : '')).join('、'));
        parts.push('资源 ' + s.resources.map(x => x.ref + (x.path ? ' / ' + x.path : '') + '（' + access[x.access] + (x.shared ? '，共享' : '') + '）').join('、'));
        parts.push('磁盘 ' + disk(s.diskImpact));
        if (s.prerequisites.length) parts.push('前提 ' + list(s.prerequisites, stepNames));
        if (s.manual.length) parts.push('人工 ' + list(s.manual, manualNames));
        parts.push(rollbacks[s.rollback]);
      }
      add(row,'p',parts.join(' · '));
    }
    add(box,'p','人工步骤 ' + list(r.manual, manualNames) + ' · 不适用 ' + list(r.notApplicable, stepNames));
    add(box,'p','回退边界 ' + list(r.rollbackBoundary, boundaries));
    add(box,'p','风险 ' + (r.risks.map(risk).join('、') || '无'));
  }
  const reasonNames = {'not-required':'范围不需要','source-only':'仅源码','platform-mismatch':'平台不符','arch-mismatch':'架构不符','runtime-mismatch':'运行方式不符',
    'volume-missing':'找不到原卷','path-denied':'目录边界不符','target-present':'目标已存在','repo-mismatch':'仓库身份不符','tool-missing':'缺少工具',
    'interpreter-missing':'缺少解释器','digest-mismatch':'摘要不符','login-required':'请在原主机登录','registration-unavailable':'登记能力不可用',
    'mapping-missing':'主机缺少映射','authority-changed':'授权已变','approval-expired':'确认已过期','preview-changed':'预览已变化',cancelled:'已取消',
    'external-change':'检测到外部改动','outcome-unknown':'结果未知','step-failed':'步骤失败',offline:'主机离线','not-observed':'尚未观察到'};
  const reason = code => code ? ' · ' + (reasonNames[code] || riskNames[code] || '请在原主机核对原因') : '';
  const riskHelp = {'volume-changed':'重新连接并核对原卷','target-indirect':'检查根引用和链接边界','target-not-empty':'换用已核实的空目标',
    'source-changed':'重新核对本机工具和仓库来源','environment-mismatch':'检查平台、架构和运行方式','existing-environment':'保留原环境，另选目标',
    'occupancy-unknown':'等待可信的占用证据','resource-busy':'等占用结束并复核','disk-insufficient':'先在主机核对可用空间'};
  const stepOrder = ${JSON.stringify(SETUP_STEP_IDS)};
  const activeRun = runs => runs.some(r => !finalStates.includes(r.state) && !['awaiting-preview','previewed'].includes(r.state));
  const fresh = expiresAt => Number.isFinite(expiresAt) && expiresAt > Date.now();
  function allowed(run,method) {
    if (finalStates.includes(run.state) || run.derived.authority !== 'active') return false;
    if (method === 'attest') return run.occupied && run.sealed && fresh(run.evidence?.expiresAt);
    if (run.sealed || run.evidence) return false;
    if (method === 'cancel') return !['cancel-requested','rolling-back'].includes(run.state);
    if (run.derived.reason) return false;
    if (method === 'resume') return ['waiting-login','waiting-manual'].includes(run.state) && fresh(run.approval?.expiresAt);
    const p = run.preview;
    return run.state === 'previewed' && run.derived.approvable && p?.executor === 'enabled' && fresh(p.expiresAt)
      && ['sufficient','unknown'].includes(p.disk) && !p.blocking.length && p.steps.length === stepOrder.length
      && p.steps.every((s,i) => s.stepId === stepOrder[i] && s.stepId === run.recipe.steps[i].stepId && ['absent','present','manual','not-applicable'].includes(s.status))
      && [...run.recipe.risks,...p.risks].every(c => riskRules[c] && !riskRules[c].blocks && (!riskRules[c].ack || p.acknowledgements.includes(c)));
  }
  function setupRun(box, run, readOnly) {
    const closed = finalStates.includes(run.state);
    const card = closed ? add(box,'details','','fold') : add(box,'div','','panel');
    add(card,closed ? 'summary' : 'h3',(runStates[run.state] || '未知') + ' · ' + run.runId);
    if (closed && setup.query) card.open = true;
    if (run.derived.authority !== 'active') {
      add(card,'p',notes.revoked + (run.occupied ? '初始化占用仍保留。' : ''),'notice');
      return;
    }
    add(card,'p',run.request.recipeId + ' · ' + scopes[run.request.scope] + ' · 环境修订 ' + run.environmentRevision + ' · 目标 ' + run.recipe.target.rootRef + ' / ' + run.recipe.target.relativePath);
    add(card,'small','创建于 ' + time(run.createdAt) + ' · 更新于 ' + time(run.updatedAt));
    if (run.state === 'superseded') add(card,'p','原计划已被替代或配置已变化。请重新生成计划并等待预览。');
    if (run.state === 'awaiting-preview') add(card,'p','等待主机只读预览。请核对原主机已联网、已配置映射且已开启预览。');
    if (run.state === 'succeeded') add(card,'p','自检已完成。请返回刷新清单，分别核对分析、测试和交付证据。');
    if (['rolling-back','rolled-back','failed','cancelled','needs-verification','cancel-requested'].includes(run.state)) {
      add(card,'p','主机按逆序核实并回收本次创建的资源。移到同卷隔离区后仍占磁盘。已有、共享、外部改动或无法确认的内容保留，工作区登记须人工撤销。','notice');
    }
    if (run.state === 'abandoned') add(card,'p','已结清逻辑占用，保留本机文件。旧执行不能继续或回退，须重新生成计划。');
    if (run.occupied) {
      const seen = run.lastContactAt ? '最后可信联系 ' + time(run.lastContactAt) : '最后可信联系时间未知';
      const age = run.contact === 'online' ? '在线' : run.offlineMs == null ? '离线时长未知' : '离线约 ' + Math.floor(run.offlineMs / 60000) + ' 分钟';
      add(card,'p',seen + ' · ' + age + ' · 初始化占用保留。停止下发、失联或批准过期均不能证明主机已停止。','notice');
      add(card,'p','结清前，请本人在原主机核对日志、卷与资源。确认执行者及全部后代已退出且无占用后，在原机输入完整运行号封存并上报，再刷新。主机丢失、缺少核实工具或证据不全时保持阻断。');
      add(card,'code','主机 ' + run.hostId + ' · 实例 ' + run.instanceId + ' · 核实修订 ' + run.revision,'identifier');
      if (run.sealed && !fresh(run.evidence?.expiresAt)) add(card,'p','旧执行已封存，当前证据不可用或已过期。封存不会因回执丢失而撤销。请在原主机重新联网核对并提交新证据。','notice');
      if (!readOnly && allowed(run,'attest')) {
        const form = add(card,'form');
        add(form,'p','原执行已封存。证据有效期 2 分钟，截止 ' + time(run.evidence.expiresAt) + '。结清只解除本实例的逻辑占用，保留本机文件。旧运行不能继续或回退。');
        add(form,'code','封存证据 ' + run.evidence.evidenceId,'identifier');
        checkbox(form,'confirmed','我已在原主机核实停止且无占用',false,'yes');
        add(form,'button','结清并允许重新预览','button-primary').type = 'submit';
        form.onsubmit = e => {
          e.preventDefault();
          if (!allowed(run,'attest')) return feedback('证据已过期，请在原主机重新核实。');
          if (new FormData(form).get('confirmed') !== 'yes') return feedback('请先在原主机完成核实。');
          submit('attest',{operationId:newOperation(),runId:run.runId,hostId:run.hostId,instanceId:run.instanceId,
            revision:run.revision,evidenceId:run.evidence.evidenceId,confirmed:true},run);
        };
      }
    }
    if (!run.sealed && run.state === 'waiting-login') add(card,'p','请本人在目标主机为当前步骤完成一次受限登录。不要在网页输入凭据。缺少本机代理或仍未认证时须继续等待。');
    if (!run.sealed && run.state === 'waiting-manual') add(card,'p','请本人在原主机核对工作区登记位置和步骤回执，完成当前人工项后再继续。');
    if (run.derived.reason) add(card,'p',notes[run.derived.reason] || '当前不可执行。','notice');
    else if (!closed && run.approval && !fresh(run.approval.expiresAt)) add(card,'p',notes['approval-expired'],'notice');
    setupPlan(card, run, !closed && !run.preview);
    const p = run.preview;
    if (p) {
      add(card,'h4','主机预览');
      add(card,'p',time(p.observedAt) + ' · 磁盘 ' + ({sufficient:'充足',insufficient:'不足',unknown:'未知'}[p.disk]) + ' · ' + (p.executor === 'enabled' ? '主机已启用执行器' : '仅预览'),'muted');
      add(card,'p','预览有效至 ' + time(p.expiresAt));
      if (run.state === 'previewed' && !fresh(p.expiresAt)) add(card,'p',notes['preview-expired'],'notice');
      const steps = add(card,'ul');
      for (const s of p.steps) add(steps,'li',stepNames[s.stepId] + ' · ' + (previewStates[s.status] || '未知') + reason(s.reason)
        + (s.version ? ' · ' + s.version : '') + (s.manual?.length ? ' · ' + list(s.manual,manualNames) : ''));
      add(card,'p','预览风险 ' + (p.risks.map(risk).join('、') || '无'));
      add(card,'p','需确认 ' + (p.acknowledgements.map(risk).join('、') || '无') + ' · 阻断 ' + (p.blocking.map(risk).join('、') || '无'));
      for (const code of p.blocking) if (riskHelp[code]) add(card,'p',risk(code) + ' · ' + riskHelp[code],'notice');
      if (p.steps.some(s => ['blocked','unknown'].includes(s.status)) || p.disk === 'insufficient') add(card,'p','磁盘不足、步骤受阻或结果未知时不能批准。请核对主机后重新预览。','notice');
    }
    if (run.approval) add(card,'p','确认 ' + run.approval.approvalId + ' · 有效至 ' + time(run.approval.expiresAt) + ' · 已确认 ' + (run.approval.acknowledgements.map(risk).join('、') || '无'));
    if (run.journal) {
      add(card,'h4','步骤回执 · 序号 ' + run.journal.journalSeq + ' · ' + (runStates[run.journal.state] || '未知'));
      const row = table(card,'步骤回执',['步骤','主机结论','尝试次数','最近更新']);
      for (const s of run.journal.steps) {
        const [step,status,attempt,at] = row();
        step.textContent = stepNames[s.stepId]; status.textContent = (stepStates[s.state] || '未知') + reason(s.reason);
        attempt.textContent = s.attempt; at.textContent = time(s.updatedAt);
      }
    }
    if (run.resume) add(card,'small','已请求继续 ' + run.resume + ' 次');
    if (readOnly) return;
    if (allowed(run,'apply')) {
      const form = add(card,'form');
      form.autocomplete = 'off';
      add(form,'h4','确认执行');
      add(form,'p','将按本次预览写入上述目标，可能访问网络并写入共享登记。只能回收已核实的本次创建项，工作区登记须人工撤销。请逐项核对风险。','notice');
      add(form,'code','预览摘要 ' + p.previewDigest,'identifier');
      const row = add(form,'div','','actions');
      for (const code of p.acknowledgements) checkbox(row,'ack',risk(code),false,code);
      const ttl = field(form,'ttl','确认有效期','600000',[['600000','10 分钟'],['1800000','30 分钟'],['3600000','60 分钟']]);
      const until = add(form,'small');
      ttl.onchange = () => { until.textContent = '若现在批准，预计截止 ' + time(Date.now() + Number(ttl.value)) + '。最终以网关回执为准。'; };
      ttl.onchange();
      add(form,'button','确认并执行','button-primary').type = 'submit';
      form.onsubmit = e => {
        e.preventDefault();
        if (!allowed(run,'apply')) return feedback(notes['preview-expired']);
        const data = new FormData(form), acknowledgements = data.getAll('ack');
        if (acknowledgements.length !== p.acknowledgements.length) return feedback('请逐项确认全部需确认的风险。');
        submit('apply',{operationId:newOperation(),runId:run.runId,recipeDigest:run.recipeDigest,previewDigest:p.previewDigest,acknowledgements,ttlMs:Number(data.get('ttl'))},run);
      };
    }
    if (allowed(run,'resume')) {
      button(card,run.state === 'waiting-login' ? '已完成登录，继续' : '已完成登记或人工步骤，继续',() => {
        if (!allowed(run,'resume')) return feedback(notes['approval-expired']);
        submit('resume',{operationId:newOperation(),runId:run.runId},run);
      },'button-primary');
    }
    if (allowed(run,'cancel')) {
      const line = add(card,'div','','actions');
      const cancel = button(line,'取消初始化',() => {
        cancel.hidden = true;
        const confirmation = add(line,'div','','confirm');
        add(confirmation,'p',run.hostId + ' · ' + run.instanceId + ' · ' + run.runId);
        add(confirmation,'p',run.approval ? '若已下发执行，仅请求取消，主机回执前保留占用。只回收本次可核实资源，保留已有和共享资源。' : '该计划尚未获批。取消后计划结束，无需主机回收。');
        button(confirmation,'暂不取消',() => { confirmation.remove(); cancel.hidden = false; cancel.focus(); }).focus();
        button(confirmation,'确认取消初始化',() => submit('cancel',{operationId:newOperation(),runId:run.runId},run),'button-danger');
      },'button-danger');
    }
  }
  const trustedRecipes = ${JSON.stringify(SETUP_RECIPE_IDS)};
  function planForm(ctx) {
    const { box, data, item } = ctx, { environmentRevision } = data.available;
    const recipes = data.available.recipes.filter(r => trustedRecipes.includes(r.recipeId) && r.scopes.length && r.scopes.every(s => Object.hasOwn(scopes,s)));
    if (environmentRevision !== item.environmentRevision) return add(box,'p','环境修订已变化，请刷新清单，核对新配置后再生成计划。','notice');
    if (activeRun(data.items)) return add(box,'p','有进行中的初始化。请核对原运行，收到终态前不能另开计划。','notice');
    if (!recipes.length) return add(box,'p','没有适用的受信配方。请核对平台、架构、运行方式和依赖管理器，容器暂无受信配方。','muted');
    const old = data.items.find(r => ['awaiting-preview','previewed','blocked'].includes(r.state));
    const panel = old ? add(box,'details','','fold') : box;
    if (old) add(panel,'summary','重新生成计划');
    const form = add(panel,'form','','panel');
    form.autocomplete = 'off';
    form.method = 'post';
    if (old) add(form,'p','生成后会替代原计划 ' + old.runId + '。新计划仍需主机预览和本人确认。','notice');
    else add(form,'h3','生成初始化计划');
    add(form,'p','生成计划只在网关登记。主机预览默认关闭，当前 Bridge 启用后仅支持只读预览。','muted');
    const grid = add(form,'div','','detail-grid');
    const recipe = field(grid,'recipeId','受信配方',recipes[0].recipeId,recipes.map(r => [r.recipeId,r.recipeId]));
    const scope = field(grid,'scope','范围',undefined,[]);
    recipe.onchange = () => options(scope,(recipes.find(r => r.recipeId === recipe.value)?.scopes || []).map(s => [s,scopes[s]]));
    recipe.onchange();
    const target = field(form,'relativePath','目标相对路径','');
    target.maxLength = 255; target.placeholder = '例如 src/project';
    add(form,'small','位于项目根 ' + item.value.rootRef + ' 下，填写 1 至 4 段普通目录名，各段用 / 分隔。');
    add(form,'button','生成计划','button-primary').type = 'submit';
    form.onsubmit = e => {
      e.preventDefault();
      const relativePath = target.value.trim(), parts = relativePath.split('/');
      if (parts.length > 4 || parts.some(p => !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(p) || /\.$/.test(p) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?$/i.test(p))) {
        return feedback('请填写 1 至 4 段合法相对路径。各段以英文字母或数字开头，不能使用保留名或以点结尾。');
      }
      submit('prepare',{operationId:newOperation(),instanceId:item.value.instanceId,expectedRevision:environmentRevision,
        recipeId:recipe.value,scope:scope.value,target:{relativePath}});
    };
  }
  function renderSetup(ctx) {
    const { data, box, item, query } = ctx;
    ctx.expires = Infinity;
    box.replaceChildren();
    if (!data) return;
    const restricted = ctx.restricted = (!!item && (!loaded || !data.available?.environmentRevision)) || data.items.some(run => run.derived.authority !== 'active');
    const readOnly = !!pending || !!query || restricted;
    if (restricted) {
      if (item) {
        // A 200 status can still report revocation. Discard the old list and its editable paths immediately.
        discardList(); draft = undefined;
        if (pending && sameInstance(pending,item)) pending = undefined;
        lastReceipt = undefined;
        for (const key of Object.keys(filters)) filters[key] = '';
        ctx.meta.replaceChildren(); byId('environment-title').textContent = '初始化 · 本人运行';
        summary = '主机绑定或授权已失效。请刷新清单，核对当前主机和授权。';
        feedback('',false); lock();
        if (data.items.every(r => r.derived.authority === 'active')) {
          add(box,'p','请先刷新清单，重新核对绑定和主机授权。','notice');
          recover(); return;
        }
      }
      add(box,'p','主机绑定或授权已失效。请刷新清单并核对主机。原运行仍可按号查阅，不能据此恢复执行。','notice');
    }
    if (query) {
      add(box,'p','正在按本人运行号只读核对 · ' + query,'muted');
      const original = records('instance').find(i => data.items[0]?.instanceId === i.value.instanceId && data.items[0]?.hostId === i.value.hostId);
      if (original && data.items[0]?.derived.authority === 'active') button(box,'返回该实例初始化',() => setupView(original));
    }
    if (!readOnly) planForm(ctx);
    const title = add(box,'h3','运行记录 · ' + data.items.length + (data.nextCursor ? ' 条已读取' : ' 条'));
    title.tabIndex = -1;
    if (!data.items.length) add(box,'p',query ? '未找到当前账号可查的运行，请核对完整运行号。' : '暂无初始化记录。','muted');
    for (const run of data.items) {
      if (!finalStates.includes(run.state)) {
        for (const deadline of [run.preview?.expiresAt,run.approval?.expiresAt,run.evidence?.expiresAt]) if (fresh(deadline)) ctx.expires = Math.min(ctx.expires,deadline);
      }
      setupRun(box,run,readOnly);
    }
    if (data.nextCursor) button(box,'加载更早记录',() => loadSetup(ctx,data.nextCursor));
    if (!query) lookupRun(box,item);
    recover();
  }
  async function loadSetup(ctx, cursor) {
    if (!ctx || setup !== ctx || busy) return;
    const { item, query, box } = ctx, v = item?.value;
    const previous = cursor ? ctx.data?.items : [];
    if (!cursor) ctx.cursors.clear();
    const generation = ++ctx.generation;
    ctx.expires = Infinity; ctx.data = undefined;
    if (pending) pending.checked = false;
    recover();
    feedback('',false);
    box.replaceChildren(); add(box,'p','正在读取初始化状态…','muted');
    try {
      const params = {...(v ? {instanceId:v.instanceId} : {}),...(query ? {runId:query} : {}),...(cursor ? {cursor} : {})};
      const result = await request('status',params,true);
      if (setup !== ctx || ctx.generation !== generation) return;
      if (!Array.isArray(result.items) || (result.nextCursor && (ctx.cursors.has(result.nextCursor) || !/^[0-9a-f]{64}$/.test(result.nextCursor)))) throw 'mismatch';
      const ids = new Set(previous.map(r => r.runId));
      for (const run of result.items) {
        if (ids.has(run.runId) || (query && run.runId !== query) || (v && (run.hostId !== v.hostId || run.instanceId !== v.instanceId))
          || run.recipe?.instanceId !== run.instanceId || run.recipe.hostId !== run.hostId) throw 'mismatch';
        ids.add(run.runId);
      }
      if (result.nextCursor) ctx.cursors.add(result.nextCursor);
      ctx.data = {...result,items:[...previous,...result.items]};
      if (v && !cursor && !query) {
        const first = result.items[0];
        const text = !result.available?.environmentRevision ? '授权或绑定失效' : first ? '上次读取 · ' + (runStates[first.state] || '未知') : '暂无记录';
        latest.set(v.instanceId,text);
        for (const cell of content.querySelectorAll('[data-setup]')) if (cell.dataset.setup === v.instanceId) cell.textContent = text;
      }
      renderSetup(ctx);
      if (cursor) box.querySelectorAll('details.fold > summary')[previous.length]?.focus();
      return true;
    } catch (error) {
      if (setup !== ctx || ctx.generation !== generation) return;
      if (lostAccess(error)) { clearList(error); return; }
      ctx.data = undefined; ctx.expires = Infinity; box.replaceChildren();
      feedback(setupErrors[error] || (error === 'mismatch' ? '记录与原实例、运行号或分页不符，请重新核对。' : '初始化状态读取失败，请刷新初始化状态。'));
    }
  }
  function setupView(item,query) {
    if (busy) return;
    const v = item?.value;
    const panel = openDrawer(v ? '初始化 · ' + v.projectId + ' · ' + v.workspaceId : '查找本人初始化运行','返回');
    const meta = add(panel,'div');
    if (v) {
      add(meta,'p',hostLabel(v.hostId) + ' · 实例 ' + v.instanceId,'identifier');
      add(meta,'p','环境修订 ' + item.environmentRevision + ' · ' + (findTemplate(v.templateId)?.versionFamily || '版本未知') + ' · ' + v.rootRef,'muted');
    }
    const line = add(panel,'div','','actions');
    const ctx = setup = {item,query,meta,box:add(panel,'div'),generation:0,cursors:new Set()};
    button(line,'刷新初始化状态',() => loadSetup(ctx));
    button(line,'刷新清单',sync);
    loadSetup(ctx);
  }
  for (const b of nav.querySelectorAll('[data-view]')) b.onclick = () => {
    if (drawer.open && !dismiss()) return;
    view = b.dataset.view; draw();
  };
  byId('reload').onclick = sync;
  sync();
})();`;
