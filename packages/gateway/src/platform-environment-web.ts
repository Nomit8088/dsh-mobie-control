import { randomBytes } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { CAP_ENVIRONMENTS_V1, ENVIRONMENT_CHECKS, ENVIRONMENT_HEADER, ENVIRONMENT_PATHS } from '@dsh-mobile/protocol';
import { CONSOLE_STYLE_SOURCE } from './platform-console-style.ts';
import { CONSOLE_ROUTES, escape, page, type ConsoleContext } from './platform-console.ts';
import { htmlResponse } from './platform-http-wire.ts';

export const environmentPage = '/me/environments';

export function renderEnvironmentPage(res: ServerResponse, context: ConsoleContext) {
  const nonce = randomBytes(18).toString('base64');
  res.setHeader('Content-Security-Policy', `default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; img-src 'self'; style-src ${CONSOLE_STYLE_SOURCE}; script-src 'nonce-${nonce}'; connect-src 'self'; require-trusted-types-for 'script'`);
  htmlResponse(res, 200, page('我的研发环境', `<p class="muted">先定义模板，再配置已授权主机，最后将项目绑定到已注册的工作区。检测结果仅供判断环境条件，不授予执行权限。</p>
    <div class="actions" id="environment-nav" data-csrf="${escape(context.csrf)}">
      <button data-view="template">模板</button><button data-view="host">主机</button><button data-view="instance">项目</button>
      <button id="reload">刷新</button><button id="retry" hidden>重试原操作</button></div>
    <p id="environment-status" tabindex="-1" role="status" class="notice">正在读取环境…</p>
    <div id="environment-content"></div>`, context, CONSOLE_ROUTES.me, `<script nonce="${nonce}">${script}</script>`));
}

const script = String.raw`(() => {
  const byId = id => document.getElementById(id);
  const nav = byId('environment-nav'), content = byId('environment-content'), note = byId('environment-status');
  const paths = ${JSON.stringify({ list: ENVIRONMENT_PATHS.list, save: ENVIRONMENT_PATHS.save })};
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
  let view = 'template', items = [], pending, busy = false, loaded = false;
  const records = kind => items.filter(item => item.kind === kind);
  const values = kind => records(kind).map(item => item.value);
  const findTemplate = id => values('template').find(t => t.templateId === id);
  const availableHosts = () => values('candidate').filter(c => !values('host').some(h => h.hostId === c.hostId));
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
  function feedback(message) { note.textContent = message; note.focus(); }
  function lock() {
    content.inert = busy || !!pending;
    content.setAttribute('aria-busy', String(busy));
    for (const b of nav.querySelectorAll('button')) b.disabled = busy || (!!pending && b.id !== 'retry') || (!loaded && b.hasAttribute('data-view'));
    byId('retry').hidden = !pending;
  }
  async function request(method, data) {
    const body = JSON.stringify(data, (_, x) => x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.keys(x).sort().map(k => [k,x[k]])) : x);
    const response = await fetch(paths[method], {method:'POST', credentials:'same-origin', redirect:'error', cache:'no-store', body,
      headers:{'Content-Type':'application/json','x-csrf-token':nav.dataset.csrf,'${ENVIRONMENT_HEADER}':'${CAP_ENVIRONMENTS_V1}'}});
    if (response.status === 401 || response.status === 403) throw 'denied';
    if (response.status >= 500) throw 'unknown';
    if (response.headers.get('${ENVIRONMENT_HEADER}') !== '${CAP_ENVIRONMENTS_V1}' || response.status === 404) throw 'legacy';
    if (response.status === 409) throw 'conflict';
    if (!response.ok) throw 'invalid';
    return response.json();
  }
  async function sync(write = false) {
    if (busy) return;
    busy = true;
    lock();
    let saved = false;
    try {
      if (write) {
        const receipt = await request('save',pending);
        if (!receipt.id || !Number.isSafeInteger(receipt.revision)) throw 'unknown';
        pending = undefined;
        saved = true;
      }
      const next = [], seen = new Set();
      let cursor;
      do {
        const started = Date.now();
        const result = await request('list',cursor ? {cursor} : {});
        if (!Array.isArray(result.items) || seen.has(result.nextCursor)) throw 'invalid';
        for (const item of result.items) {
          if (item.kind === 'instance' && !item.stale && Number.isFinite(item.remainingMs)) {
            item.expires = started + item.remainingMs;
          }
          next.push(item);
        }
        cursor = result.nextCursor;
        if (cursor) seen.add(cursor);
      } while (cursor);
      items = next;
      loaded = true;
      draw();
      note.textContent = (saved ? '已保存。' : '') + '模板 ' + values('template').length + ' · 主机 ' + values('host').length + ' · 项目实例 ' + values('instance').length;
    } catch (error) {
      if (error === 'invalid' && pending) {
        pending = undefined;
        feedback('请核对字段格式、根引用、工作区与默认实例。');
        return;
      }
      loaded = false;
      items = [];
      content.replaceChildren();
      if (['denied','legacy','conflict'].includes(error)) pending = undefined;
      const messages = {denied:'登录或授权已失效，请重新登录并核对授权。',legacy:'当前网关不支持环境管理。',conflict:'修订冲突，请刷新后核对最新配置和默认实例。'};
      feedback(messages[error] || (pending ? '保存结果未知。重试原操作将使用相同操作号核对。' : (saved ? '已保存。' : '') + '读取失败，请刷新。'));
    } finally { busy = false; lock(); }
  }
  function result(parent, item) {
    const {probe, readiness, environmentRevision} = item;
    const stale = item.stale || item.expires <= Date.now();
    const current = !!probe && !stale;
    const state = name => states[current ? readiness[name] : 'unknown'] || states.unknown;
    add(parent,'p','环境修订 ' + environmentRevision + ' · ' + state('overall') + ' · ' + (probe ? 'Bridge 宿主检测 ' + new Date(probe.observedAt).toLocaleString() : '尚未检测') + (stale && probe ? '（已过期，仅供参考）' : ''),'muted');
    add(parent,'p',Object.entries(actions).map(([key,label]) => label + ' · ' + state(key)).join('　 / 　'));
    if (!probe) return;
    if (stale && item.observedRevision) add(parent,'p','上次检测对应环境修订 ' + item.observedRevision,'muted');
    const facts = [probe.branch, probe.head?.slice(0,12), probe.dirty === true ? '有未提交修改' : ''].filter(Boolean);
    if (facts.length) add(parent,'p',facts.join(' · '),'muted');
    for (const check of probe.checks) {
      if (check.state === 'ready' || !checks.includes(check.name)) continue;
      const suggestion = check.reason === 'source-only' ? '仅源码模式，需另行配置运行环境' : advice[check.name] || '核对 DSH 宿主进程可见的工具';
      add(parent,'p',(stale ? '上次检测 · ' : '') + labels[check.name] + ' · ' + (states[check.state] || '未知') + '。' + suggestion + '。');
    }
  }
  setInterval(() => {
    if (busy || pending || content.querySelector('form')) return;
    const expired = items.filter(item => !item.stale && item.expires <= Date.now());
    if (expired.length) {
      for (const item of expired) item.stale = true;
      draw();
    }
  }, 1000);
  function draw() {
    content.replaceChildren();
    for (const b of nav.querySelectorAll('[data-view]')) {
      b.setAttribute('aria-pressed',String(b.dataset.view === view));
      b.className = b.dataset.view === view ? 'button-primary' : '';
    }
    const title = kinds[view], list = records(view);
    const blocked = !values('candidate').length ? '暂无已获授权的固定所有者主机。'
      : view === 'host' && !availableHosts().length ? '没有待配置的获授权主机。'
      : view === 'instance' && (!values('host').length || !values('template').length) ? '请先保存模板和主机。' : '';
    if (blocked) add(content,'p',blocked,'muted');
    else button(content,'新建' + title,() => edit({}),'button-primary');
    if (!list.length) add(content,'p','暂无' + title + '。');
    if (view === 'instance' && list.length > 1) {
      add(content,'p','请按主机、项目和工作区选择实例。切换默认实例前，请先取消原默认项。','muted');
      const search = field(content,'filter','筛选项目、版本、主机或工作区', '', null, false);
      search.type = 'search';
      const empty = add(content,'p','没有匹配的项目实例。','muted');
      empty.hidden = true;
      search.oninput = () => {
        const cards = content.querySelectorAll('section');
        cards.forEach((card,i) => {
          const v = list[i].value;
          card.hidden = ![v.projectId,findTemplate(v.templateId)?.versionFamily,v.hostId,v.workspaceId].join(' ').toLowerCase().includes(search.value.trim().toLowerCase());
        });
        empty.hidden = Array.from(cards).some(card => !card.hidden);
      };
    }
    for (const item of list) {
      const v = item.value, card = add(content,'section');
      if (view === 'template') {
        add(card,'h2',v.projectId + ' · ' + v.versionFamily);
        add(card,'p',v.platforms.map(p => platforms[p]).join(' / ') + ' · 已绑定 ' + values('instance').filter(i => i.templateId === v.templateId).length + ' 个实例','muted');
        for (const [key,label] of Object.entries(actions)) add(card,'p',label + '附加检查 · ' + (v.requirements[key].map(c => labels[c]).join('、') || '无'));
      } else if (view === 'host') {
        add(card,'h2',platforms[v.platform] + ' · ' + v.arch + ' · ' + v.hostId);
        add(card,'p','根引用 ' + v.roots.map(r => r.ref).join('、') + ' · 工作树根 ' + v.worktreeRootRef + ' · 并发 ' + v.maxParallel + ' · 写入 ' + v.maxWriters);
        const linked = records('instance').filter(i => i.value.hostId === v.hostId);
        if (!linked.length) add(card,'p','尚未绑定项目，暂无检测结果。','muted');
        for (const i of linked) {
          add(card,'h3',i.value.projectId + ' · ' + i.value.workspaceId);
          result(card,i);
        }
      } else {
        add(card,'h2',v.projectId + ' · ' + (findTemplate(v.templateId)?.versionFamily || '版本未知') + (v.preferred ? ' · 默认' : ''));
        add(card,'p',v.instanceId,'muted');
        add(card,'p',v.hostId + ' · ' + v.workspaceId + ' · ' + v.rootRef + ' · ' + v.runtime);
        result(card,item);
      }
      const line = add(card,'div','','actions');
      button(line,'编辑' + title,() => edit(v));
      add(line,'small','配置修订 ' + v.revision);
    }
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
  }
  function templateForm(form, v) {
    const grid = add(form,'div','','detail-grid');
    field(grid,'projectId','项目标识',v.projectId);
    field(grid,'versionFamily','版本族',v.versionFamily).placeholder = '4.5.x';
    add(form,'h3','适用平台');
    const line = add(form,'div','','actions');
    for (const [key,label] of Object.entries(platforms)) checkbox(line,'platforms',label,v.platforms?.includes(key) ?? false,key);
    add(form,'p','以下为附加检查。基础检查始终生效，测试依赖分析条件，交付还需要完整测试证据和登录。','muted');
    for (const [key,label] of Object.entries(actions)) {
      const group = add(form,'details','','fold');
      add(group,'summary',label + '附加检查');
      const row = add(group,'div','','actions');
      for (const c of checks) checkbox(row,key,labels[c],v.requirements?.[key].includes(c) ?? false,c);
    }
    return data => {
      const platforms = data.getAll('platforms');
      if (!platforms.length) throw '请选择适用平台。';
      return {...(v.templateId ? {templateId:v.templateId} : {}),projectId:data.get('projectId').trim(),versionFamily:data.get('versionFamily').trim(),platforms,
        requirements:Object.fromEntries(Object.keys(actions).map(key => [key,data.getAll(key)]))};
    };
  }
  function hostForm(form, v) {
    const grid = add(form,'div','','detail-grid');
    field(grid,'hostId','获授权主机',v.hostId,(v.hostId ? [v] : availableHosts()).map(h => [h.hostId,h.hostId]));
    field(grid,'platform','平台',v.platform,Object.entries(platforms));
    field(grid,'arch','架构',v.arch,architectures.map(a => [a,a]));
    field(grid,'worktreeRootRef','工作树根引用',v.worktreeRootRef ?? 'workspace.worktreeRoot');
    for (const [key,label] of [['maxParallel','最大并发'],['maxWriters','最大写入并发']]) {
      const n = field(grid,key,label,v[key] ?? 1);
      n.type = 'number'; n.min = '1'; n.step = '1';
    }
    add(form,'p','优先留空路径，由本机解析引用。仅在必要时填写非敏感绝对路径，完整路径仅本人可见。','muted');
    const roots = add(form,'div');
    function addRoot(r) {
      const line = add(roots,'div','','actions');
      field(line,'ref','根引用',r.ref);
      field(line,'path','路径（可选）',r.path,null,false).autocomplete = 'off';
      button(line,'移除此行',() => line.remove());
    }
    (v.roots ?? [{ref:'project.root'},{ref:'workspace.worktreeRoot'}]).forEach(addRoot);
    button(form,'添加根引用',() => addRoot({}));
    return data => {
      const maxParallel = Number(data.get('maxParallel')), maxWriters = Number(data.get('maxWriters'));
      if (![maxParallel,maxWriters].every(n => Number.isSafeInteger(n) && n > 0) || maxWriters > maxParallel) throw '并发上限须为正整数，写入并发不能超过最大并发。';
      const refs = data.getAll('ref').map(x => x.trim()), paths = data.getAll('path'), worktreeRootRef = data.get('worktreeRootRef').trim();
      if (!refs.includes(worktreeRootRef) || new Set(refs).size !== refs.length) throw '根引用不能重复，且须包含工作树根引用。';
      return {hostId:data.get('hostId'),platform:data.get('platform'),arch:data.get('arch'),maxParallel,maxWriters,worktreeRootRef,
        roots:refs.map((ref,i) => paths[i] ? {ref,path:paths[i]} : {ref})};
    };
  }
  function instanceForm(form,v) {
    const grid = add(form,'div','','detail-grid');
    const host = field(grid,'hostId','主机',v.hostId,values('host').filter(h => !v.hostId || h.hostId === v.hostId).map(h => [h.hostId,h.hostId]));
    const template = field(grid,'templateId','项目与版本模板',undefined,[]);
    const root = field(grid,'rootRef','项目根引用',undefined,[]);
    function update() {
      const h = values('host').find(h => h.hostId === host.value);
      options(template,values('template').filter(t => t.platforms.includes(h.platform) && (!v.projectId || t.projectId === v.projectId))
        .map(t => [t.templateId,t.projectId + ' · ' + t.versionFamily + ' · ' + t.templateId]),v.templateId);
      options(root,h.roots.map(r => [r.ref,r.ref]),v.rootRef);
      if (!template.options.length) feedback('该主机没有匹配平台的模板，请先编辑模板。');
    }
    host.onchange = update;
    update();
    field(grid,'workspaceId','已注册工作区 ID',v.workspaceId);
    const repo = field(grid,'repoKey','仓库身份摘要（SHA-256）',v.repoKey);
    repo.pattern = '[a-f0-9]{64}'; repo.placeholder = '64 位小写十六进制，勿填仓库地址';
    field(grid,'runtime','运行方式',v.runtime,[['none','仅源码'],['native','原生'],['native-rosetta','Rosetta'],['container','容器']]);
    field(grid,'pythonArch','Python 架构',v.pythonArch,[['','未指定'],...architectures.map(a => [a,a])],false);
    field(grid,'branch','预期分支（可选）',v.branch,null,false);
    checkbox(form,'preferred','设为本机该项目的默认实例',v.preferred,'yes');
    return data => {
      const hostId = data.get('hostId'), templateId = data.get('templateId'), projectId = findTemplate(templateId).projectId;
      const preferred = data.has('preferred'), pythonArch = data.get('pythonArch'), branch = data.get('branch').trim();
      if (preferred && values('instance').some(i => i.instanceId !== v.instanceId && i.hostId === hostId && i.projectId === projectId && i.preferred)) throw '请先取消本机该项目已有的默认实例。';
      return {...(v.instanceId ? {instanceId:v.instanceId} : {}),hostId,templateId,projectId,preferred,workspaceId:data.get('workspaceId').trim(),
        repoKey:data.get('repoKey').trim(),rootRef:data.get('rootRef'),runtime:data.get('runtime'),...(pythonArch ? {pythonArch} : {}),...(branch ? {branch} : {})};
    };
  }
  function edit(v) {
    content.replaceChildren();
    const form = add(content,'form','','panel');
    form.autocomplete = 'off';
    form.method = 'post';
    const heading = add(form,'h2',(v.revision ? '编辑' : '新建') + kinds[view]);
    heading.tabIndex = -1;
    heading.focus();
    const collect = {template:templateForm,host:hostForm,instance:instanceForm}[view](form,v);
    const line = add(form,'p','','actions');
    add(line,'button','保存' + kinds[view],'button-primary').type = 'submit';
    button(line,'取消',draw);
    form.onsubmit = e => {
      e.preventDefault();
      if (busy || pending) return;
      try {
        const value = collect(new FormData(form));
        pending = {kind:view,operationId:'op_' + crypto.randomUUID().replaceAll('-',''),expectedRevision:v.revision ?? 0,value};
        sync(true);
      } catch (error) { feedback(typeof error === 'string' ? error : '请检查配置。'); }
    };
  }
  for (const b of nav.querySelectorAll('[data-view]')) b.onclick = () => { view = b.dataset.view; draw(); };
  byId('retry').onclick = () => sync(true);
  byId('reload').onclick = () => sync();
  sync();
})();`;
