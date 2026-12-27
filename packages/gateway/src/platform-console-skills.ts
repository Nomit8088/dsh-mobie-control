import { CAP_RESOURCES_V1, CAP_SKILL_LIBRARY_V1, SKILL_LIBRARY_HEADER } from '@dsh-mobile/protocol';
import { sha256 } from './platform-common.ts';
import { CONSOLE_ROUTES, escape, page, type ConsoleContext } from './platform-console.ts';

export function consoleSkills({ principal, csrf }: ConsoleContext, library = false, names: Record<string, string> = {}) {
  const tabs = library
    ? [['library','个人技能库'], ['health','各电脑同步健康度'], ['conflicts','冲突与待发布'], ['computers','电脑实装'], ['library-history','历史与恢复']]
    : [['catalog','技能目录'], ['review','候选审核'], ['installs','目标实装'], ['history','版本与下架'], ['upstream','副本与上游']];
  const title = library ? '技能库' : '技能中心';
  const intro = library
    ? '仅本人个人项。上传可能自动发布，包括首发和脚本变更。符合条件的电脑会自动补装，实装以各端回报为准。'
    : '只列出当前账号可见的技能。管理员仅对内置项额外拥有维护权。';
  const body = `<div id="skills" data-account="${escape(principal.account.accountId)}" data-csrf="${escape(csrf)}" data-session="${sha256(principal.loginSessionId)}"${library ? ` data-hosts="${escape(JSON.stringify(names))}"` : ''}>
    <noscript>需要启用 JavaScript 才能读取技能和核对操作回执。</noscript>
    <div class="entity-hero-row">
      <div><span class="pill owner">${library ? '个人技能库模式' : '标准模式'}</span> ${intro}</div>
      <div class="table-tools">${library ? '' : `<label>归属 <select id="ownership"><option value="">全部</option><option value="personal">个人</option><option value="shared">共享</option><option value="builtin">内置</option></select></label>`}
        <button type="button" id="reload">刷新</button><button type="button" id="reconcile" hidden>查询原操作</button></div>
    </div>
    <div id="feedback">
      <div id="skill-receipt" role="status" class="notice" tabindex="-1" hidden></div>
      <p id="skill-state" role="status" tabindex="-1" class="muted">正在读取技能…</p>
      <button type="button" id="retry-list" hidden>仅重读列表</button>
    </div>
    <div data-tab-group>
      <nav class="tabs" role="tablist" aria-label="${title}分区">${tabs.map(([key, label], i) => `<button type="button" role="tab" aria-selected="${i === 0}" data-tab-target="${key}">${label}</button>`).join('')}</nav>
      ${tabs.map(([key], i) => `<div data-tab-panel="${key}">${i === 0 && library ? '<div id="hosts-health" aria-label="各电脑同步健康度"></div>' : ''}<div id="${i === 0 ? 'catalog' : 'skills-' + key}"></div></div>`).join('')}
    </div>
    <div class="actions" id="skills-pagination"><button type="button" id="previous" hidden>上一页</button><span id="skill-page" class="muted"></span><button type="button" id="next" hidden>下一页</button></div>
    <dialog id="skill-detail" aria-labelledby="skill-detail-title"></dialog>
    <dialog id="preview" aria-labelledby="preview-title"></dialog>
  </div>`;
  return page(title, body, { principal, csrf }, CONSOLE_ROUTES.skills, `<script>${library ? LIBRARY_SCRIPT : SKILLS_SCRIPT}</script>`);
}

// Both pages use the same operation ledger, cursor semantics and evidence views. Only the deployed mode is rendered.
function skillsScript(library: boolean) {
  return String.raw`(() => {
  'use strict';
  const library = ${library};
  const byId = id => document.getElementById(id);
  const root = byId('skills'), detail = byId('skill-detail'), preview = byId('preview');
  const { account, csrf, session } = root.dataset;
  const hosts = new Map(Object.entries(JSON.parse(root.dataset.hosts || '{}')));
  root.removeAttribute('data-hosts');
  const filter = byId('ownership'), feedback = byId('skill-state'), receipt = byId('skill-receipt');
  const panels = [byId('catalog'), byId(library ? 'skills-conflicts' : 'skills-review'), byId(library ? 'skills-computers' : 'skills-installs'),
    byId(library ? 'skills-library-history' : 'skills-history'), byId(library ? 'skills-health' : 'skills-upstream')];
  const storage = 'skill-operation-' + session;
  let pending = JSON.parse(sessionStorage.getItem(storage) || 'null'), busy = false;
  let pages = [undefined], next, retry, heartbeats, sampledAt;
  const role = { use:'使用', suggest:'建议', maintain:'维护' };
  const owner = { personal:'个人', shared:'共享', builtin:'内置' };
  const mode = { confirm:'逐次确认', auto:'低风险自动发布' };
  const kindLabel = { computer:'仅电脑', bot:'Bot 直接执行', dispatch:'Bot 发起、电脑执行' };
  const upstreamState = { current:'已跟踪最新上游', available:'上游有新版本', ignored:'已忽略本次上游更新', unavailable:'上游不可访问，已停止比较' };
  const changes = { added:'新增', removed:'移除', modified:'修改' };
  const risks = { grants:'授权', targets:'分发范围', dependencies:'依赖', publishMode:'发布模式', executors:'执行端', resources:'资源', scripts:'脚本', metadata:'基本信息', connectors:'连接器', platforms:'平台', modelInvocable:'模型入口' };
  const errors = { 'permission/denied':'权限或目标已失效，请核对授权和技能限制。', 'revision/conflict':'修订冲突，请刷新并重新预览。',
    'operation/conflict':'操作参数冲突，请核对原操作。', 'request/invalid':'请检查 ID、重复项、配置格式及是否已有变化。',
    'auth/invalid':'登录已失效，请重新登录。', 'capability/unavailable':'技能能力或运行模式已变化，请重新打开此页。',
    'receipt/mismatch':'原操作的回执或参数摘要不匹配。' };
  const date = value => new Date(value).toLocaleString('zh-CN', { hour12:false, timeZoneName:'short' });
  const canonical = data => JSON.stringify(data,(_,v) => !v || typeof v !== 'object' || Array.isArray(v)
    ? v : Object.fromEntries(Object.keys(v).sort().map(key => [key,v[key]])));
  const lostAccess = error => error.code === 'permission/denied' || error.code === 'auth/invalid';
  function add(parent, tag, text = '', css = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    node.className = css;
    parent.append(node);
    return node;
  }
  const small = (parent, text) => add(parent,'small',text,'muted');
  const actions = parent => add(parent,'div','','actions');
  const pill = (parent, text, css = '') => add(parent,'span',text,'pill' + (css ? ' ' + css : ''));
  function button(parent, label, run, css = '') {
    const btn = add(parent,'button',label,css);
    btn.type = 'button';
    btn.onclick = () => { if (btn.isConnected) return perform(run); };
    return btn;
  }
  function field(parent, label, value, options) {
    const line = add(parent,'label',label + ' ');
    const input = add(line,options ? 'select' : 'input');
    if (options) for (const [key,text] of Object.entries(options)) add(input,'option',text).value = key;
    input.value = value;
    return input;
  }
  function note(text, error = false) {
    feedback.textContent = text;
    feedback.className = error ? 'confirm' : 'muted';
    if (error) feedback.focus();
  }
  function close(box) {
    if (box.open) box.close();
    box.replaceChildren();
  }
  function dismiss() { close(preview); close(detail); }
  for (const box of [detail, preview]) box.oncancel = event => {
    event.preventDefault();
    if (!busy) close(box);
  };
  function drawer(box, title, item) {
    close(box);
    const head = add(box,'div','','drawer-head');
    const heading = add(head,'h2',title);
    heading.id = box.id + '-title';
    heading.tabIndex = -1;
    button(head,'关闭',() => close(box),'button-quiet');
    if (item) {
      add(box,'strong',item.name + ' · ' + item.slug);
      add(box,'code',item.skillId + ' · 编辑修订 ' + item.revision,'identifier');
      add(box,'p',item.currentReleaseId ? '当前版本 ' + item.currentVersion + ' · ' + item.currentReleaseId : '尚未发布');
      if (item.retiredRevision) pill(box,'已全局下架 · 删除修订 ' + item.retiredRevision,'off');
    }
    box.showModal();
    heading.focus();
    box.scrollTop = 0;
    return box;
  }
  function clearPage() {
    dismiss();
    for (const panel of panels) panel.replaceChildren();
    byId('skill-page').textContent = '';
    byId('previous').hidden = byId('next').hidden = true;
  }
  function revoke() {
    clearPage();
    hosts.clear();
    heartbeats = sampledAt = next = retry = undefined;
    pages = [undefined];
    byId('hosts-health')?.replaceChildren();
    receipt.replaceChildren();
    receipt.hidden = true;
  }
  async function perform(run) {
    if (busy) return;
    busy = true;
    root.setAttribute('aria-busy','true');
    if (filter) filter.disabled = true;
    const inputs = detail.querySelectorAll('input,select');
    for (const input of inputs) input.disabled = true;
    try { await run(); }
    catch (error) {
      dismiss();
      if (lostAccess(error)) revoke();
      else if (error.code === 'revision/conflict') clearPage();
      const hint = pending && !lostAccess(error) ? ' 请查询原操作，勿重复提交。' + pending.method + ' · ' + pending.operationId : '';
      note((errors[error.code] || (pending ? '写入结果未知。' : '读取失败，请重新核对。')) + hint,true);
    } finally {
      for (const input of inputs) input.disabled = false;
      byId('reconcile').hidden = !pending;
      byId('retry-list').hidden = !retry;
      if (filter) filter.disabled = false;
      root.removeAttribute('aria-busy');
      busy = false;
    }
  }
  async function request(method, data) {
    const response = await fetch('/api/v1/admin/resources/skills/' + method, {
      method:'POST', credentials:'same-origin', redirect:'error', signal:AbortSignal.timeout(15000),
      headers:{'content-type':'application/json','x-csrf-token':csrf,'x-cetus-resources':'${CAP_RESOURCES_V1}'${library ? `,'${SKILL_LIBRARY_HEADER}':'${CAP_SKILL_LIBRARY_V1}'` : ''}}, body:canonical(data)
    });
    if (!response.ok) {
      const result = await response.json().catch(() => null);
      const code = response.status === 401 || result?.error === 'auth/invalid' ? 'auth/invalid' : response.status === 403 ? 'permission/denied' : result?.error;
      throw { code, definitive:response.status >= 400 && response.status < 500 && response.status !== 408 };
    }
    if (response.headers.get('x-cetus-resources') !== '${CAP_RESOURCES_V1}') throw {code:'capability/unavailable'};
    const result = await response.json();
    if (library && method === 'list' && result.library !== true) throw {code:'capability/unavailable'};
    return result;
  }
  function clearOperation() {
    sessionStorage.removeItem(storage);
    pending = null;
  }
  function checkResult(method, result) {
    if (!Number.isSafeInteger(result?.revision)
      || (method === 'preview' && (!result.confirmationId || !result.changeDigest || !result.diff || !Number.isFinite(result.expiresAt)))
      || (method === 'review' && !['rejected','conflict'].includes(result.state) && !(result.state === 'published' && result.releaseId))
      || (method === 'fork' && !result.skillId)) throw {code:'receipt/mismatch'};
  }
  async function write(method, fields) {
    if (pending) throw Error();
    const operationId = 'operation_' + crypto.randomUUID().replaceAll('-','');
    const body = {...fields,operationId};
    const hash = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical(body)));
    const parameterDigest = Array.from(new Uint8Array(hash),byte => byte.toString(16).padStart(2,'0')).join('');
    pending = {method,operationId,parameterDigest};
    sessionStorage.setItem(storage,JSON.stringify(pending));
    try {
      const result = await request(method,body);
      checkResult(method,result);
      clearOperation();
      return {method,operationId,result};
    } catch (error) {
      if (error.definitive) clearOperation();
      throw error;
    }
  }
  // A subsequent list failure must never erase a confirmed write or turn it into an unknown operation.
  async function saved({method,operationId,result}, title, item) {
    dismiss();
    const conflict = result.state === 'conflict';
    const summary = conflict ? '基线冲突，候选未发布。' : method === 'preview' ? '原预览已生成，尚未提交。请重新预览并确认。'
      : title ? title + '成功' : '已核实原操作成功';
    receipt.replaceChildren();
    receipt.className = conflict ? 'confirm' : 'notice';
    add(receipt,'strong',summary + ' · 修订 ' + result.revision);
    add(receipt,'code',method + ' · ' + operationId,'identifier');
    if (item) add(receipt,'div',item.name + ' · ' + item.skillId);
    if (result.releaseId) add(receipt,'div','发布 ID · ' + result.releaseId);
    if (method === 'fork') add(receipt,'div','已创建个人副本 · ' + result.skillId + '，未配置分发目标。');
    if (result.state === 'adopted') add(receipt,'div',result.releaseId ? '副本已更新，逐目标核对实装。' : '仅更新跟踪基线，保留副本内容。');
    if (result.state === 'ignored') add(receipt,'div','仅忽略本次上游更新。');
    if (result.state === 'rejected') add(receipt,'div','候选已拒绝，当前版未变。' + (library ? '请到原电脑核对本机文件与冲突。' : ''));
    if (method === 'kind' && !result.releaseId) add(receipt,'div','仅调整 Bot 范围，发布 ID 未变。');
    if (!conflict && !['fork','preview','track'].includes(method) && result.state !== 'rejected') {
      add(receipt,'div','Gateway 已记录。安装或移除结果请逐目标核对回报。');
    }
    receipt.hidden = false;
    receipt.focus();
    if (method === 'fork' && filter) filter.value = '';
    await load(method === 'fork' ? [undefined] : pages);
  }
  async function reconcile() {
    if (!pending) return;
    const {method, operationId, parameterDigest} = pending;
    const result = await request('status',{method,operationId});
    if (result.state !== 'succeeded') {
      const labels = {unknown:'结果未知',pending:'仍在处理',cancelled:'已取消',failed:'失败'};
      if (result.state === 'cancelled' || result.state === 'failed') clearOperation();
      note((labels[result.state] || '结果未知') + ' · ' + operationId + (pending ? '。请核对审计与当前修订，勿重复提交。' : ''));
      return;
    }
    const found = result.receipt;
    if (found?.method !== method || found.operationId !== operationId || found.parameterDigest !== parameterDigest) throw {code:'receipt/mismatch'};
    checkResult(method,found.result);
    clearOperation();
    await saved(found);
  }
  ${impactScript}
  ${tableScript}
  ${library ? libraryScript : standardScript}
  ${catalogScript}
})();`;
}

const impactScript = String.raw`
  const targetName = t => (t.targetKind === 'host' ? (hosts.get(t.targetId) || '电脑') + ' · ' + t.targetId
    : '节点 ' + t.targetId + ' · Bot ' + t.botId + ' · 空间 ' + t.spaceId) + ' · 账号 ' + t.accountId;
  const grantName = g => g.subjectId + ' · ' + role[g.role] + (g.allowFork ? ' · 可复制' : ' · 禁止复制');
  function difference(values, retained) {
    const keys = new Set(retained.map(canonical));
    return values.filter(value => !keys.has(canonical(value)));
  }
  function scope(box, label, entries, format = targetName) {
    add(box,'h3',label + ' · ' + entries.length + ' 项');
    for (const entry of entries) add(box,'div',format(entry),'operation-meta');
  }
  function files(box, list) {
    for (const file of list) add(box,'div',changes[file.change] + ' · ' + file.path,file.path.startsWith('scripts/') ? 'confirm' : '');
  }
  function showDiff(item, diff, title, action, change = {}) {
    const box = drawer(preview,title,item);
    const candidate = item.candidates?.find(c => c.candidateId === change.candidateId);
    if (candidate) {
      add(box,'p','所选候选 ' + candidate.version + ' · ' + candidate.candidateId + ' · 基线 ' + (candidate.baseReleaseId || '无'));
      if (action === 'publish') add(box,'p',candidate.state === 'conflict' ? '采用所选候选，替换当前发布版。两边的修改不会自动合并。'
        : item.currentReleaseId ? '更新当前版，同一基线的其他待审候选将转为冲突。'
        : library ? '首次发布至符合条件的电脑。' : '首次分发按候选上传时记录的初始目标核对。','notice');
      if (action === 'reject') add(box,'p','只拒绝所选候选，保留当前版。本机文件替换、备份与合并需回原电脑处理。','confirm');
    }
    if (action === 'rollback') add(box,'p','回退到 ' + change.releaseId + '，以更高的分发修订重新下发。其他待审候选将转为冲突。','confirm');
    if (action === 'remove') add(box,'p',change.mode === 'local'
      ? '影响本人在此端的所有相关范围，包括同一节点的多个 Bot 和空间。恢复本机安装前，后续发布会跳过这些范围。'
      : '全局下架将请求所有受影响的电脑和节点移除，保留版本历史，可恢复。实际移除须等待各端回报。','confirm');
    if (action === 'restore') add(box,'p',change.mode === 'local'
      ? '解除本机卸载限制。仅当前目标中仍获授权的范围会重发当前版。'
      : '恢复上架后按当前授权重新分发，仍处于本机卸载状态的范围继续排除。','notice');
    if (action === 'track') add(box,'p',change.decision === 'ignore' ? '仅忽略上游 ' + change.upstreamReleaseId + '，保留副本及基线。'
      : item.upstream.modified ? '仅更新跟踪基线，保留本地修改和当前发布版，不生成分发。' : '生成副本新发布版并按目标分发。','notice');
    if (action === 'compare-upstream') add(box,'p','只比较跟踪基线与上游新版，不含副本本地修改。' + item.baseReleaseId + ' → ' + item.upstream.releaseId,'notice');
    if (action === 'kind') kindImpact(box,item,change,diff);
    if (diff.scopeChanges.length) add(box,'p','需核对 · ' + diff.scopeChanges.map(key => risks[key] || key).join('、'),'confirm');
    if (diff.threeWay) {
      const three = diff.threeWay;
      add(box,'h3','三方核对 · 共同基线 ' + (three.baseId || '无'));
      const labels = action === 'track' ? ['上游版','个人副本'] : library ? ['Gateway 版','本机候选'] : ['当前发布版','所选候选'];
      const grid = add(box,'div','','cards');
      for (const [label,id,list] of [[labels[0],three.theirsId,three.theirs],[labels[1],three.oursId,three.ours]]) {
        const card = add(grid,'div','','card');
        add(card,'strong','基线 → ' + label);
        add(card,'code',id,'identifier');
        if (list.length) files(card,list); else small(card,'无文件变化');
      }
    }
    const config = diff.configuration;
    if (config) {
      add(box,'p','整份替换授权、目标和发布策略。移除目标会停止许可，已有目录仍保留。','confirm');
      const removed = difference(config.previous.targets,config.proposed.targets);
      if (removed.length) scope(box,'停止许可',removed);
      const fewer = difference(config.previous.grants,config.proposed.grants);
      if (fewer.length) scope(box,'移除或变更的原授权',fewer,grantName);
      const granted = difference(config.proposed.grants,config.previous.grants);
      if (granted.length) scope(box,'新增或调整的授权',granted,grantName);
      const added = difference(config.proposed.targets,config.previous.targets);
      if (added.length) scope(box,'新增目标',added);
    }
    if (diff.before || diff.after || config) {
      const grid = add(box,'div','','cards');
      for (const [label, snapshot, settings] of [['原值',diff.before,config?.previous],['新值',diff.after,config?.proposed]]) {
        if (!snapshot && !settings) continue;
        const card = add(grid,'div','','card');
        add(card,'h3',label);
        if (settings) {
          add(card,'div','发布模式 · ' + mode[settings.publishMode]);
          scope(card,'授权',settings.grants,grantName);
          scope(card,'目标',settings.targets);
        }
        if (snapshot) {
          add(card,'strong',snapshot.name + ' · ' + snapshot.version);
          add(card,'p',snapshot.description);
          for (const key of ['executors','platforms','requiredConnectors','requiresSkills','resources']) {
            add(card,'div',(risks[key] || (key === 'requiresSkills' ? '依赖' : '连接器')) + ' · ' + (snapshot[key]?.join('，') || '无'));
          }
          add(card,'div','模型入口 · ' + (snapshot.modelInvocable ? '开放' : '禁止'));
        }
      }
    }
    if (diff.targets && action !== 'kind') {
      const removal = action === 'remove';
      const local = change.mode === 'local';
      scope(box,local ? '影响范围' : removal ? '待移除范围' : '本次分发范围',diff.targets);
      if (local && action === 'restore') {
        const excluded = difference(diff.targets,item.targets || []);
        if (excluded.length) scope(box,'已移出目标，仅解除限制',excluded);
      } else if (action === 'restore') {
        const excluded = difference(item.targets || [],diff.targets);
        if (excluded.length) scope(box,'未列入本次恢复，请核对授权和卸载记录',excluded);
      }
      if (library && !removal) small(box,'按当前授权和本机卸载记录处理。仅记录发起范围的 Bot 不接收节点安装分发。');
    }
    for (const dep of diff.dependencies || []) add(box,'p','依赖 · ' + dep.skillId + ' · ' + dep.releaseId + ' · 修订 ' + dep.revision);
    if (diff.files.length) {
      add(box,'h3','文件差异');
      files(box,diff.files);
      small(box,'仅按清单摘要比较，不执行脚本或合并正文。');
    }
    return box;
  }
  function actionName(action, change) {
    if (action === 'remove') return change.mode === 'local' ? '本机卸载' : '全局下架';
    if (action === 'restore') return change.mode === 'local' ? '恢复本机安装' : '恢复上架';
    if (action === 'track') return change.decision === 'ignore' ? '忽略本次更新' : '采用上游';
    return { publish:library ? '发布本机版' : '发布', reject:library ? '保留 Gateway 版' : '拒绝', configure:'保存配置', rollback:'回退', kind:'修改种类' }[action];
  }
  async function propose(item, action, change) {
    close(preview);
    const expectedRevision = item.revision, title = actionName(action, change);
    const {result} = await write('preview',{action,change,expectedRevision});
    const {confirmationId,changeDigest,expiresAt} = result;
    const box = showDiff(item,result.diff,'预览' + title,action,change);
    add(box,'p','变更摘要 · ' + changeDigest);
    add(box,'p','确认有效至 ' + date(expiresAt) + '，五分钟内一次有效。返回修改后需重新预览。');
    const row = add(box,'div','','drawer-actions');
    const danger = ['reject','remove','rollback'].includes(action) || result.diff.threeWay;
    button(row,'确认' + title,async () => {
      dismiss();
      if (Date.now() >= expiresAt) { note('确认已过期，请重新预览。',true); return; }
      const review = action === 'publish' || action === 'reject';
      const fields = { expectedRevision,confirmationId,...change,...(review ? {action} : {}),
        ...(review || action === 'configure' || action === 'kind' ? {changeDigest} : {}) };
      note('正在提交' + title + ' · ' + item.name);
      await saved(await write(review ? 'review' : action,fields),title,item);
    },danger ? 'button-danger-solid' : 'button-primary');
    button(row,'取消',() => { close(preview); note('已取消，未提交。'); });
  }
  function editableRows(box, values, label, render) {
    const list = add(box,'div'), items = new Map();
    function insert(value) {
      const row = actions(list);
      items.set(row,render(row,value));
      button(row,label === 'Bot' ? '移除 Bot' : '移除',() => { row.remove(); items.delete(row); close(preview); },'button-danger');
    }
    values.forEach(insert);
    button(box,label === 'Bot' ? '添加 Bot' : '添加' + label,() => { close(preview); insert({}); });
    return () => Array.from(items.values(),read => read());
  }
  function targetEditor(row,t,nodeOnly = false) {
    const kind = nodeOnly ? null : field(row,'目标类型',t.targetKind || 'host',{host:'主机',node:'节点'});
    const id = field(row,nodeOnly ? '节点 ID' : '目标 ID',t.targetId || '');
    const bot = field(row,'Bot ID',t.botId || '');
    const space = field(row,'空间 ID',t.spaceId || '');
    if (kind) {
      kind.onchange = () => { bot.parentNode.hidden = space.parentNode.hidden = kind.value !== 'node'; };
      kind.onchange();
    }
    const accountId = t.accountId || account;
    small(row,'账号 · ' + accountId);
    return () => ({targetKind:kind?.value || 'node',targetId:id.value.trim(),accountId,
      ...(kind?.value === 'host' ? {} : {botId:bot.value.trim(),spaceId:space.value.trim()})});
  }
  function validateTargets(targets) {
    if (targets.some(t => t.accountId !== account)) return '目标包含其他账号。请核对原有范围，不能改为本人目标后直接保存。';
    if (targets.some(t => !t.targetId || (t.targetKind === 'node' && (!t.botId || !t.spaceId)))) return '请填全目标、Bot 和空间 ID。';
    if (new Set(targets.map(canonical)).size !== targets.length) return '存在重复目标，请核对。';
  }
  function invalid(box,text) {
    let alert = box.querySelector('[role=alert]');
    if (!alert) {
      alert = add(box,'p','','confirm');
      alert.setAttribute('role','alert');
      alert.tabIndex = -1;
    }
    alert.textContent = text;
    alert.focus();
  }`;

const tableScript = String.raw`
  // Server cursors page complete skills. Search and paging here only narrow the rows of the current page.
  function table(parent,title,headers,rows,draw,search,empty) {
    const card = add(parent,'div','','table-card');
    const heading = add(card,'div','','table-heading');
    add(heading,'h3',title);
    const tools = add(heading,'div','','table-tools');
    const query = search && rows.length ? field(tools,'本页搜索','') : null;
    if (query) {
      query.type = 'search';
      query.placeholder = '名称、标识或状态';
      query.setAttribute('aria-label',title + ' · 本页搜索');
      query.autocomplete = 'off';
      query.oninput = () => { offset = 0; drawPage(); };
    }
    const count = small(tools,'');
    count.setAttribute('role','status');
    let offset = 0;
    const previous = button(tools,'前一组',() => { offset -= 20; drawPage(); });
    const nextGroup = button(tools,'后一组',() => { offset += 20; drawPage(); });
    const frame = add(card,'div','','frame');
    frame.tabIndex = 0;
    frame.setAttribute('role','region');
    frame.setAttribute('aria-label',title);
    const grid = add(frame,'table','','stackable');
    const header = add(add(grid,'thead'),'tr');
    for (const label of headers) add(header,'th',label).scope = 'col';
    const body = add(grid,'tbody');
    const missing = add(card,'p','','empty filter-empty');
    function drawPage() {
      body.replaceChildren();
      const term = query?.value.trim().toLowerCase();
      const filtered = term ? rows.filter(row => search(row).toLowerCase().includes(term)) : rows;
      frame.hidden = !filtered.length;
      missing.hidden = !!filtered.length;
      missing.textContent = filtered.length ? '' : rows.length ? '本页没有匹配项，请更换关键词。' : empty || '本页暂无记录。';
      count.textContent = filtered.length > 20 ? (offset + 1) + '–' + Math.min(offset + 20,filtered.length) + ' / ' + filtered.length : filtered.length + ' 条';
      previous.hidden = offset === 0;
      nextGroup.hidden = offset + 20 >= filtered.length;
      if (previous.hidden && document.activeElement === previous) nextGroup.focus();
      if (nextGroup.hidden && document.activeElement === nextGroup) previous.focus();
      for (const row of filtered.slice(offset,offset + 20)) {
        const tr = add(body,'tr');
        draw(row,headers.map(label => {
          const cell = add(tr,'td');
          cell.dataset.label = label;
          return cell;
        }));
      }
      frame.scrollTop = 0;
    }
    drawPage();
  }
  function nameLink(cell,item) {
    button(cell,item.name,() => showSkill(item),'button-quiet entity');
    small(cell,item.slug + ' · ' + item.skillId.slice(-6));
  }
  function hostLink(cell,id) {
    const link = add(cell,'a',(hosts.get(id) || '未命名电脑') + ' · ' + id.slice(-6),'entity');
    link.href = '/console/instances/' + encodeURIComponent(id);
    link.title = id;
  }
  const stateLabel = { applied:'已实装', deferred:'已延后', pending:'等待实装', failed:'实装失败', unknown:'结果未知', revoked:'授权已失效',
    conflict:'冲突或依赖不可用', removed:'已移除', missing:'无安装记录' };
  const guidance = { applied:'运行前仍需复核许可和依赖。', deferred:'请查看宿主忙闲、同名占用和依赖。', pending:'等待目标拉取并回报。',
    failed:'请到目标端核对安装环境，最近成功版单独列出。', unknown:'按原分发核对回报，不能据此推断已安装。',
    revoked:'检查账号、授权代次和策略有效期。授权恢复后请重新核对目标。', conflict:'核对版本、同名技能和依赖许可。',
    removed:'已收到移除回报。', missing:'请核对固定所有者、独享模式、成员资格、策略回执及同名占用。' };
  const intent = { install:'安装', rollback:'回退', remove:'移除' };
  function reports(item) {
    const records = item.installs || [];
    if (!library) return records;
    const map = new Map(Array.from(hosts.keys(),id => [id,{ target:{targetKind:'host',targetId:id,accountId:account}, state:'missing' }]));
    for (const row of records) if (row.target.targetKind === 'host') map.set(row.target.targetId,row);
    return Array.from(map.values());
  }
  function observation(item,r) {
    const removing = r.action === 'remove';
    if (removing && r.state === 'pending') return ['等待移除','pending'];
    if (r.state === 'applied') {
      if (removing || !item.currentReleaseId || r.appliedReleaseId !== item.currentReleaseId) return ['版本待核对','pending'];
      return [library ? '与当前版一致' : '已实装','active'];
    }
    return [stateLabel[r.state] || '结果未知',['pending','deferred','unknown'].includes(r.state) ? 'pending' : ['removed','missing'].includes(r.state) ? '' : 'off'];
  }
  function reportEvidence(box,item,r) {
    const removing = r.action === 'remove';
    add(box,'p',targetName(r.target));
    const [label,tone] = observation(item,r);
    pill(box,label + (r.action ? ' · ' + intent[r.action] : ''),tone);
    add(box,'p',label === '版本待核对' ? '当前发布 ID 与成功实装证据未能匹配。' : guidance[r.state],'muted');
    if (r.state === 'missing') return;
    add(box,'div',(removing ? '移除修订 ' : '期望版本 ' + r.desiredVersion + ' · 分发修订 ') + r.desiredRevision);
    if (r.desiredReleaseId) add(box,'code',r.desiredReleaseId);
    add(box,'div',r.appliedReleaseId ? '最近成功实装 ' + r.appliedVersion + ' · 修订 ' + (r.appliedRevision ?? '未知') : '暂无成功实装回报');
    if (r.appliedReleaseId) add(box,'code',r.appliedReleaseId);
    if (r.observedDigest) add(box,'p','观测摘要 · ' + r.observedDigest);
    if (r.error) add(box,'p','失败原因 · ' + r.error,'confirm');
    if (!library && !removing && r.target.accountId === account) {
      button(actions(box),'预览本机卸载',() => propose(item,'remove',{skillId:item.skillId,mode:'local',targetId:r.target.targetId}),'button-danger');
    }
  }
  function reportTable(box,items,one = false) {
    const rows = items.flatMap(item => reports(item).map(report => ({ item,report })));
    const title = library ? one ? '电脑安装情况 · ' + rows.length + ' 台' : '电脑安装情况' : '目标实装回报';
    const heads = ['目标','期望分发','最近成功实装','回报状态','证据'];
    table(box,title,one ? heads : ['技能',...heads],rows,({item,report:r},cells) => {
      if (!one) {
        const name = cells.shift();
        nameLink(name,item);
        small(name,'编辑修订 ' + item.revision);
      }
      const [target,desired,applied,status,view] = cells;
      if (library) hostLink(target,r.target.targetId); else add(target,'div',targetName(r.target));
      add(desired,'div',r.action === 'remove' ? '移除' : r.desiredVersion ? '目标版本 ' + r.desiredVersion : '—');
      if (r.desiredRevision != null) small(desired,(intent[r.action] || '分发') + ' · 修订 ' + r.desiredRevision);
      add(applied,'div',r.appliedReleaseId ? '已装版本 ' + r.appliedVersion : '无成功回报');
      if (r.appliedReleaseId) small(applied,'修订 ' + (r.appliedRevision ?? '未知'));
      pill(status,...observation(item,r));
      if (r.error) small(status,r.error);
      button(view,'查看回报',() => reportEvidence(drawer(detail,'实装证据',item),item,r),'button-quiet');
    },({item,report}) => searchText(item) + ' ' + targetName(report.target) + ' ' + observation(item,report)[0] + ' ' + canonical(report),
      library ? '没有可显示的关联电脑或主机实装记录。' : '本页暂无目标实装回报。');
  }
  const candidateLabel = c => c.state === 'conflict' ? library ? '冲突 · 本机版' : '基线冲突' : library ? '未发布的本机版' : '待审核';
  function candidateButtons(parent,item,c,compare = true) {
    const row = actions(parent);
    const {candidateId} = c, conflict = c.state === 'conflict';
    if (compare && item.currentReleaseId) button(row,library ? '与 Gateway 版比较' : '与当前版比较',async () => {
      const diff = await request('diff',{skillId:item.skillId,fromId:item.currentReleaseId,toId:candidateId});
      const box = showDiff(item,diff,'文件与范围差异','compare',{candidateId});
      candidateButtons(box,item,c,false);
    },'button-quiet');
    if (item.role !== 'maintain') return;
    if (!item.retiredRevision) button(row,library ? '预览发布本机版' : conflict ? '预览三方核对发布' : '预览发布',
      () => propose(item,'publish',{candidateId}),'button-primary');
    if (!library || (conflict && !item.retiredRevision)) button(row,library ? '预览保留 Gateway 版' : '预览拒绝',
      () => propose(item,'reject',{candidateId}),'button-danger');
  }
  function candidateTable(box,items) {
    const rows = items.flatMap(item => (item.candidates || []).map(c => ({item,c})));
    add(box,'p',library ? '每项最多显示最近 50 个已送达的候选。心跳冲突计数独立上报，无法据此判断来源。缺少候选时请回原电脑比较，必要时补传。'
      : '每项最多显示最近 50 个候选。建议者仅见本人提交的候选。全局下架后仍可核对和拒绝已有候选。','muted');
    table(box,library ? '冲突与待发布' : '候选审核',['技能','候选','基线','当前版本','核对与处理'],rows,({item,c},[name,candidate,base,current,act]) => {
      nameLink(name,item);
      pill(candidate,candidateLabel(c) + ' ' + c.version,c.state === 'conflict' ? 'off' : 'pending');
      add(candidate,'code',c.candidateId,'identifier');
      add(base,'code',c.baseReleaseId || '无');
      add(current,'div',item.currentVersion || '尚未发布');
      if (item.retiredRevision) pill(current,'已下架','off');
      candidateButtons(act,item,c);
    },({item,c}) => searchText(item) + ' ' + candidateLabel(c) + ' ' + canonical(c),'本页没有待处理的候选。');
  }
  function historyAction(row,item) {
    if (item.role !== 'maintain' || (library && !item.currentReleaseId && !item.retiredRevision)) return;
    const retired = !!item.retiredRevision;
    button(row,retired ? '预览恢复上架' : '预览全局下架',() => propose(item,retired ? 'restore' : 'remove',{skillId:item.skillId,mode:'retire'}),
      retired ? 'button-primary' : 'button-danger');
  }
  function historyDetail(item) {
    const box = drawer(detail,'历史与恢复',item);
    if (item.role === 'maintain') {
      add(box,'h3','最近 20 个发布版');
      for (const release of item.releases || []) {
        const row = actions(box);
        add(row,'strong',release.version);
        add(row,'code',release.releaseId);
        small(row,date(release.createdAt));
        if (release.releaseId === item.currentReleaseId) pill(row,'当前版本','active');
        else if (!item.retiredRevision) button(row,'预览回退至 ' + release.version,() => propose(item,'rollback',{skillId:item.skillId,releaseId:release.releaseId}));
      }
    }
    add(box,'h3','移除与恢复记录');
    small(box,'显示最近记录，最多 20 条。回退会重新分发历史版本，失败后保留旧版不会触发回退。');
    for (const record of item.removals || []) {
      const row = add(box,'div','','panel');
      pill(row,(record.mode === 'retire' ? '全局下架' : '本机卸载') + (record.restoredAt ? ' · 已恢复' : ' · 生效中'),record.restoredAt ? '' : 'off');
      if (record.target) add(row,'p',targetName(record.target));
      add(row,'div','删除修订 ' + record.revision + ' · ' + date(record.removedAt)
        + (record.restoredAt ? ' · 恢复修订 ' + record.restoreRevision + ' · ' + date(record.restoredAt) : ''));
      if (!library && record.mode === 'local' && !record.restoredAt && !item.retiredRevision && record.target?.accountId === account) {
        button(actions(row),'预览恢复本机安装',() => propose(item,'restore',{skillId:item.skillId,mode:'local',targetId:record.target.targetId}),'button-primary');
      }
    }
    historyAction(actions(box),item);
  }
  function historyTable(box,items) {
    table(box,'发布与移除记录',['技能','当前版本','可见目标','状态','操作'],items.filter(item => item.role === 'maintain' || item.removals?.length),
      (item,[name,current,targets,status,act]) => {
        nameLink(name,item);
        add(current,'div',item.currentVersion || '尚未发布');
        add(targets,'div',(item.targets?.length || 0) + ' 项');
        const local = item.removals?.some(r => r.mode === 'local' && !r.restoredAt);
        pill(status,item.retiredRevision ? '已全局下架 · 删除修订 ' + item.retiredRevision : local ? '含本机卸载' : item.currentReleaseId ? '已发布' : '未发布',item.retiredRevision ? 'off' : '');
        const row = actions(act);
        button(row,'历史与恢复',() => historyDetail(item),'button-quiet');
        historyAction(row,item);
      },searchText);
  }`;

const standardScript = String.raw`
  function configure(item) {
    const box = drawer(detail,'授权、目标与发布策略',item);
    const publishMode = field(box,'发布模式',item.publishMode,mode);
    add(box,'p','低风险自动发布限已发布、范围和依赖不变的维护者更新。首发、主机或建议者提交、脚本变更、扩权或有未知实装时仍需审核。','muted');
    add(box,'h3','账号授权');
    small(box,'所有者无需自授。只有共享项可授予维护权，允许复制需单独设置。');
    const grants = editableRows(box,item.grants,'授权',(row,g) => {
      const id = field(row,'账号 ID',g.subjectId || '');
      const level = field(row,'权限',g.role || 'use',item.ownerKind === 'shared' ? role : {use:role.use,suggest:role.suggest});
      const fork = field(row,'复制',g.allowFork ? 'yes' : 'no',{no:'禁止',yes:'允许'});
      return () => ({subjectId:id.value.trim(), role:level.value, allowFork:fork.value === 'yes'});
    });
    add(box,'h3','分发目标');
    add(box,'p',item.currentReleaseId ? '仅限本人获授权的独享电脑或节点上的 Bot 和空间。请核对成员、审批、策略有效期和应用修订。移除目标会停止许可，保留已有目录。'
      : '尚未发布。首次分发以候选上传时记录的目标为准。','muted');
    const targets = item.currentReleaseId ? editableRows(box,item.targets,'目标',targetEditor) : () => item.targets;
    button(actions(box),'预览配置',() => {
      const entries = grants(), scopes = targets();
      if (entries.some(g => !g.subjectId || g.subjectId === item.ownerId) || new Set(entries.map(g => g.subjectId)).size !== entries.length) {
        return invalid(box,'请填写有效且不重复的账号 ID，不能向所有者自授。');
      }
      const error = validateTargets(scopes);
      if (error) return invalid(box,error);
      return propose(item,'configure',{skillId:item.skillId,grants:entries,targets:scopes,publishMode:publishMode.value});
    },'button-primary');
  }
  function fork(item) {
    const box = drawer(preview,'创建个人副本',item);
    add(box,'p','副本获得独立 ID，归本人所有，不会自动安装或替换原版。分发前请检查同名占用。','notice');
    const row = add(box,'div','','drawer-actions');
    button(row,'确认创建副本',async () => {
      dismiss();
      const result = await write('fork',{skillId:item.skillId,releaseId:item.currentReleaseId,expectedRevision:item.revision});
      await saved(result,'创建个人副本',item);
    },'button-primary');
    button(row,'取消',() => { close(preview); note('已取消，未提交。'); });
  }
  function upstreamActions(box,item,compare = true) {
    const up = item.upstream;
    if (up?.state !== 'available' || item.role !== 'maintain' || item.retiredRevision) return;
    const row = actions(box);
    if (compare) button(row,'比较上游',async () => {
      const diff = await request('diff',{skillId:item.skillId,fromId:item.baseReleaseId,toId:up.releaseId});
      upstreamActions(showDiff(item,diff,'上游变化 · ' + up.version,'compare-upstream'),item,false);
    },'button-quiet');
    const track = decision => propose(item,'track',{skillId:item.skillId,upstreamReleaseId:up.releaseId,decision});
    button(row,'预览采用上游',() => track('adopt'),'button-primary');
    button(row,'预览忽略本次更新',() => track('ignore'));
  }
  function upstreamTable(box,items) {
    add(box,'p','采用上游时，有本地修改的副本只更新跟踪基线。内容未改的副本将生成独立发布版并分发。','muted');
    table(box,'副本与上游',['个人副本','副本版本','上游与基线','更新状态','操作'],items.filter(item => item.upstream),
      (item,[name,version,base,status,act]) => {
        nameLink(name,item);
        add(version,'div',item.currentVersion);
        small(version,item.upstream.modified ? '有本地修改' : '内容未改');
        add(base,'code',item.upstreamId,'identifier');
        small(base,'基线 ' + item.baseReleaseId);
        pill(status,upstreamState[item.upstream.state],item.upstream.state === 'available' ? 'pending' : '');
        if (item.upstream.releaseId) small(status,item.upstream.version + ' · ' + item.upstream.releaseId);
        upstreamActions(act,item);
      },searchText);
  }`;
const libraryScript = String.raw`
  const gatewayState = { unknown:'未知', supported:'支持', unsupported:'不支持', offline:'离线' };
  const configIssue = { 'private-root-missing':'缺少私有根目录', 'user-root-not-absolute':'用户目录不是绝对路径',
    'root-overlap':'根目录重叠', 'platform-plane-missing':'平台控制面未就绪', 'control-disabled':'平台控制已关闭' };
  const nextAction = {
    none:'无需操作', 'enable-library':'启用个人技能库', 'set-private-root':'设置私有根目录绝对路径', 'set-user-root':'设置用户技能根目录绝对路径',
    'separate-roots':'分离私有目录与用户技能目录', 'enable-platform-control':'开启平台控制', 'configure-platform':'配置平台控制面',
    'fix-config':'检查本机技能库配置', 'restore-user-root':'恢复用户技能根目录', 'restore-private-root':'恢复私有根目录',
    'recover-state':'恢复技能库状态文件', 'repair-state':'修复技能库状态文件', 'verify-user-root':'核验用户技能根目录',
    'review-missing-skills':'核查缺失技能', 'resolve-pause':'解除同步暂停', 'restore-authorization':'恢复电脑授权',
    'upgrade-gateway':'升级 Gateway 至支持个人技能库的版本', 'check-gateway':'检查 Gateway 连接', 'check-host-tools':'检查主机工具注册状态',
    'enable-approval-hook':'启用审批钩子', 'takeover-required':'完成技能库接管', 'resolve-conflicts':'处理技能冲突',
    'review-deletions':'核查待删除技能', 'review-failures':'核查同步失败技能', 'run-sync':'执行一次同步'
  };
  const suggestion = h => Object.hasOwn(nextAction,h.nextAction) ? nextAction[h.nextAction] : '未知建议（' + h.nextAction + '）';
  const libMode = h => h.configState === 'invalid' ? '配置错误' : h.enabled ? '已启用' : '未启用';
  const hooks = h => h.toolRegistered && h.approvalHookRegistered ? '已注册'
    : !h.toolRegistered && !h.approvalHookRegistered ? '未注册' : !h.toolRegistered ? '工具缺失' : '审批钩子缺失';
  const counts = c => '托管 ' + c.managed + ' · 冲突 ' + c.conflict + ' · 未接管 ' + c.unmanaged + ' · 排除 ' + c.excluded;
  function overallHealth(h,stale,old) {
    if (!h.enabled || h.configState === 'disabled') return ['未启用',''];
    if (h.configState === 'invalid') return ['配置错误','off'];
    if (h.paused || h.revoked) return ['已暂停','off'];
    if (!h.platformControlEnabled || !h.takenOver || h.gateway !== 'supported' || !h.toolRegistered || !h.approvalHookRegistered) return ['部分降级','pending'];
    if (h.skillsCount?.conflict > 0) return ['有冲突','pending'];
    if (stale) return ['心跳超时','pending'];
    if (old || !Number.isFinite(h.reportedAt)) return [old ? '旧快照' : '心跳时间未知','pending'];
    return ['健康','active'];
  }
  function relativeAge(diff) {
    if (!Number.isFinite(diff)) return '未知';
    if (diff < 60000) return Math.floor(diff / 1000) + ' 秒前';
    if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前';
    if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前';
    return Math.floor(diff / 86400000) + ' 天前';
  }
  // Tick only the age and status. Keep keyboard focus, search, paging and open details intact.
  const clocks = new Map();
  function heartbeat(cell,h,old) {
    const badge = pill(cell,''), timeout = pill(cell,'','pending'), age = small(cell,'');
    if (Number.isFinite(h.reportedAt)) age.title = date(h.reportedAt);
    function tick() {
      const diff = Math.max(0,Date.now() - h.reportedAt), stale = diff > 300000;
      const [label,tone] = overallHealth(h,stale,old);
      badge.textContent = label;
      badge.className = tone ? 'pill ' + tone : 'pill';
      timeout.hidden = !stale || label === '心跳超时';
      timeout.textContent = timeout.hidden ? '' : '心跳超时';
      age.textContent = '最近心跳 · ' + relativeAge(diff);
    }
    tick();
    clocks.set(age,tick);
  }
  function updateClocks() {
    for (const [node,tick] of clocks) {
      if (node.isConnected) tick(); else clocks.delete(node);
    }
  }
  setInterval(updateClocks,1000);
  document.addEventListener('visibilitychange',updateClocks);
  function handoff() {
    const box = drawer(detail,'在 DSH 本机接管');
    for (const [title,text] of [
      ['1　核对开关和目录','Gateway 和 Bridge 分别开启个人库。核对独享电脑、固定所有者、平台控制与策略。私有目录和用户根需使用独立绝对路径。'],
      ['2　只读扫描和预览','在原电脑的 DSH 同步工具中扫描，核查同名、缺失和敏感项，再预览接管范围。排除和重新纳入只影响本机。'],
      ['3　本人审批和备份','接管和外部导入需在 DSH 审批卡确认，核对备份。工具或审批钩子缺失时请先修复。'],
      ['4　核对冲突和同步','比较、补传候选、人工合并、同步和失败重试均在本机处理。可在本机恢复缺失文件，确认删除会全局下架。批量缺失时先排查暂停原因。']
    ]) { add(box,'h3',title); add(box,'p',text); }
    button(box,'查看已上传候选',showConflicts);
  }
  function showConflicts() {
    dismiss();
    const tab = root.querySelector('[data-tab-target=conflicts]');
    tab.click();
    tab.focus();
  }
  function healthDetail(h,old) {
    const box = drawer(detail,'同步健康度');
    hostLink(box,h.hostId);
    add(box,'code',h.hostId,'identifier');
    heartbeat(add(box,'div','','status-group'),h,old);
    add(box,'p',(old ? '刷新失败，以下为旧快照。' : '') + '最后成功读取 ' + date(sampledAt),old ? 'confirm' : 'muted');
    const values = add(box,'dl');
    for (const [label,value] of [
      ['心跳采样',Number.isFinite(h.reportedAt) ? date(h.reportedAt) : '未知'],['库模式',libMode(h)],['平台控制',h.platformControlEnabled ? '已开启' : '已关闭'],
      ['Gateway',gatewayState[h.gateway] || '未知'],['接管',h.takenOver ? '已接管' : '未接管'],['授权',h.revoked ? '已吊销' : '正常'],
      ['同步工具',h.toolRegistered ? '已注册' : '未注册'],['审批钩子',h.approvalHookRegistered ? '已注册' : '缺失'],
      ['配置问题',configIssue[h.configIssue]],['暂停原因',h.paused],['工具问题',h.toolIssue],['技能统计',h.skillsCount && counts(h.skillsCount)],['建议操作',suggestion(h)]
    ]) if (value) { add(values,'dt',label); add(values,'dd',value); }
    const row = actions(box);
    button(row,'本机接管指引',handoff);
    button(row,'查看冲突候选',showConflicts);
  }
  function renderHealth(old = false) {
    clocks.clear();
    for (const [box,compact] of [[byId('hosts-health'),true],[panels[4],false]]) {
      box.replaceChildren();
      if (old) add(box,'p',sampledAt ? '刷新失败，以下为旧快照。最后成功读取 ' + date(sampledAt) : '暂时无法读取电脑健康状态。','confirm');
      if (!heartbeats?.length) {
        add(box,'h3','各电脑同步健康度');
        if (!old) add(box,'p','暂无电脑上报个人技能库健康状态。','muted');
      } else {
        const rows = compact ? heartbeats.slice(0,3) : heartbeats;
        table(box,'各电脑同步健康度',['电脑及尾号','最近心跳','接管与授权',...(compact ? [] : ['库模式','工具/审批钩子']),'建议操作','核对'],rows,
          (h,[name,age,auth,...rest]) => {
            const title = button(name,(hosts.get(h.hostId) || '未命名电脑') + ' · ' + h.hostId.slice(-6),() => healthDetail(h,old),'button-quiet entity');
            title.title = h.hostId;
            heartbeat(age,h,old);
            add(auth,'div',h.takenOver ? '已接管' : '未接管');
            small(auth,h.revoked ? '授权已吊销' : '授权正常');
            if (!compact) {
              const lib = rest.shift();
              add(lib,'div',libMode(h));
              small(lib,'Gateway · ' + (gatewayState[h.gateway] || '未知'));
              add(rest.shift(),'div',hooks(h));
              if (Number.isFinite(h.reportedAt)) small(age,date(h.reportedAt));
            }
            const [advice,inspect] = rest;
            add(advice,'div',suggestion(h));
            if (h.configIssue) small(advice,configIssue[h.configIssue]);
            if (h.paused) small(advice,'暂停原因 · ' + h.paused);
            if (h.toolIssue) small(advice,'工具问题 · ' + h.toolIssue);
            if (h.skillsCount && !compact) small(advice,counts(h.skillsCount));
            button(inspect,'详情',() => healthDetail(h,old),'button-quiet');
            if (h.skillsCount?.conflict) button(inspect,'排查冲突',showConflicts,'button-quiet');
          },compact ? null : h => [h.hostId,hosts.get(h.hostId),suggestion(h),libMode(h),hooks(h),overallHealth(h,Date.now() - h.reportedAt > 300000,old)[0]].join(' '));
      }
      if (compact && heartbeats?.length > 3) button(box,'查看全部 ' + heartbeats.length + ' 条心跳',() => root.querySelector('[data-tab-target=health]').click());
      if (!old) small(box,'最后成功读取 ' + date(sampledAt) + ' · 本人电脑只读心跳，超过 5 分钟标为超时。');
      if (!compact) {
        add(box,'p','最多显示 64 条有心跳的电脑记录。未上报时请在原机核对开关和连接。刷新仅重读数据。','muted');
        button(box,'本机接管指引',handoff);
      }
    }
  }
  const kindHelp = {
    computer:'在电脑上的 DSH 中使用。普通跨电脑同步选这一项即可，原有节点副本将请求移除。',
    bot:'指定的 Bot 在自己的节点上直接运行，电脑也能使用。技能须允许模型调用、不含脚本，并通过严格的声明式内容检查。',
    dispatch:'由电脑上的 DSH 执行。这里只记录可发起的 Bot，不向节点分发技能。请另验派发权限、连接器和电脑实装。'
  };
  const kindOf = (executors,targets) => executors.includes('bot') ? 'bot' : targets.some(t => t.targetKind === 'node') ? 'dispatch' : 'computer';
  function kindImpact(box,item,change,diff) {
    const before = item.targets.filter(t => t.targetKind === 'node'), after = change.bots;
    const kind = kindOf(change.executors,after), rebuild = diff.scopeChanges.includes('executors');
    add(box,'p','原种类 · ' + kindLabel[item.kind] + ' → 新种类 · ' + kindLabel[kind]);
    add(box,'p',rebuild ? '执行端改变，重新打包并签发新版本。' : '只调整 Bot 范围，保留发布 ID 和版本号。','notice');
    add(box,'p',kindHelp[kind]);
    scope(box,'原 Bot',before);
    scope(box,'新 Bot',after);
    const removed = difference(before,after), added = difference(after,before);
    if (removed.length) scope(box,'移出使用范围',removed);
    if (added.length) scope(box,'新增使用范围',added);
    const remove = item.kind === 'bot' ? (kind === 'bot' ? removed : before) : [];
    if (remove.length) scope(box,'节点副本待移除，请核对回报',remove);
    scope(box,'变更后目标',diff.targets || []);
  }
  function editKind(item) {
    const box = drawer(detail,'修改种类',item);
    const kind = field(box,'种类',item.kind,kindLabel);
    const help = add(box,'p','','notice');
    help.setAttribute('aria-live','polite');
    const section = add(box,'div');
    const original = item.targets.filter(t => t.targetKind === 'node');
    const rows = editableRows(section,original,'Bot',(row,t) => targetEditor(row,t,true));
    kind.onchange = () => {
      help.textContent = kindHelp[kind.value];
      section.hidden = kind.value === 'computer';
    };
    kind.onchange();
    button(actions(box),'预览修改种类',() => {
      const bots = kind.value === 'computer' ? [] : rows();
      if (kind.value === 'dispatch' && !bots.length) return invalid(box,'请添加允许发起的 Bot。空目标等同于仅电脑。');
      const error = validateTargets(bots);
      if (error) return invalid(box,error);
      if (kind.value === item.kind && canonical(original) === canonical(bots)) return invalid(box,'种类和 Bot 范围都没有变化。');
      return propose(item,'kind',{skillId:item.skillId,executors:kind.value === 'bot' ? ['bot','dsh'] : ['dsh'],bots});
    },'button-primary');
  }`;
const catalogScript = String.raw`
  const editable = item => item.role === 'maintain' && !item.retiredRevision && item.targets
    && (library ? item.currentReleaseId && item.kind : item.grants);
  function itemActions(row,item) {
    if (editable(item)) button(row,library ? '修改种类' : '权限与目标',() => library ? editKind(item) : configure(item),'button-quiet');
    if (!library && item.canFork && !item.retiredRevision && item.currentReleaseId) button(row,'创建个人副本',() => fork(item));
    if (item.role === 'maintain' || item.removals?.length) button(row,'历史',() => historyDetail(item),'button-quiet');
  }
  function showSkill(item) {
    const box = drawer(detail,'技能详情',item);
    add(box,'p',item.description);
    if (library) {
      add(box,'p',kindText(item));
      const info = add(box,'details','','fold');
      add(info,'summary','技能与电脑 ID');
      add(info,'code',item.skillId);
      for (const {target} of reports(item)) add(info,'p',targetName(target));
    } else {
      add(box,'p',owner[item.ownerKind] + ' · ' + item.ownerId + ' · ' + role[item.role] + ' · ' + mode[item.publishMode]);
      if (item.upstream) {
        add(box,'p','上游 · ' + item.upstreamId + ' · 基线 ' + item.baseReleaseId);
        add(box,'p',upstreamState[item.upstream.state] + (item.upstream.releaseId ? ' · ' + item.upstream.version + ' · ' + item.upstream.releaseId : '')
          + (item.upstream.modified ? ' · 副本有本地修改' : ' · 内容未改'));
        upstreamActions(box,item);
      }
    }
    itemActions(actions(box),item);
    for (const c of item.candidates || []) {
      const row = add(box,'div','','panel');
      pill(row,candidateLabel(c) + ' ' + c.version,c.state === 'conflict' ? 'off' : 'pending');
      add(row,'p',c.candidateId + ' · 基线 ' + (c.baseReleaseId || '无'));
      candidateButtons(row,item,c);
    }
    reportTable(box,[item],true);
    if (library) {
      const nodes = item.installs?.filter(r => r.target.targetKind === 'node') || [];
      if (nodes.length) {
        const info = add(box,'details','','fold');
        add(info,'summary','节点回报 · ' + nodes.length + ' 项');
        for (const r of nodes) reportEvidence(add(info,'div','','panel'),item,r);
      }
    }
  }
  const kindText = item => !item.currentReleaseId ? '待发布' : item.kind ? '种类 · ' + kindLabel[item.kind] : '种类暂不可读';
  const hasConflict = item => item.candidates?.some(c => c.state === 'conflict');
  function summary(item) {
    if (item.retiredRevision) return '已全局下架 · 删除修订 ' + item.retiredRevision;
    if (hasConflict(item)) return '基线冲突';
    if (item.candidates?.length) return library ? '待发布' : '待审核';
    if (!library && item.upstream) return upstreamState[item.upstream.state];
    return (item.targets?.length || 0) + ' 个目标';
  }
  function searchText(item) {
    return [item.name,item.slug,item.skillId,item.currentVersion,item.currentReleaseId,summary(item),library ? kindText(item) : owner[item.ownerKind],
      ...(item.targets || []).map(targetName),...(!library ? [item.ownerId,role[item.role],item.upstreamId,item.baseReleaseId,item.upstream?.version] : [])].join(' ');
  }
  function render(items,empty) {
    const [catalog,candidates,installs,history,extra] = panels;
    table(catalog,library ? '我的技能' : '技能目录',['技能与尾号',library ? '种类' : '归属与权限','Gateway 版本','待办与范围','操作'],items,
      (item,[name,ownership,version,status,act]) => {
        nameLink(name,item);
        if (library) {
          add(ownership,'div',kindText(item));
          if (item.currentReleaseId && !item.kind) small(ownership,'刷新后再修改种类');
        } else {
          add(ownership,'div',owner[item.ownerKind] + ' · ' + role[item.role]);
          small(ownership,mode[item.publishMode]);
        }
        add(version,'div',item.currentVersion || '尚未发布');
        small(version,'编辑修订 ' + item.revision);
        pill(status,summary(item),item.retiredRevision || hasConflict(item) ? 'off' : item.candidates?.length || item.upstream?.state === 'available' ? 'pending' : '');
        const row = actions(act);
        const label = item.retiredRevision ? '查看详情' : hasConflict(item) ? '处理冲突' : item.candidates?.length ? '核对候选' : '详情';
        button(row,label,() => showSkill(item),'button-quiet');
        itemActions(row,item);
      },searchText,empty);
    candidateTable(candidates,items);
    add(installs,'p',library ? '按打开本页时关联的电脑和主机回报列出。仅成功实装且发布 ID 与 Gateway 当前版相同才标为一致。别名或成员变更后请重新打开此页。'
      : '编辑修订、期望分发和最近成功实装分别记录。只能卸载本人的目标。移除目标会停止许可，保留已有目录。','muted');
    reportTable(installs,items);
    historyTable(history,items);
    if (!library) upstreamTable(extra,items);
  }
  async function load(path = [undefined]) {
    clearPage();
    retry = undefined;
    note('正在读取技能…');
    const cursor = path.at(-1), ownerKind = library ? 'personal' : filter.value;
    let data, items;
    try {
      data = await request('list',{...(ownerKind ? {ownerKind} : {}),...(cursor ? {cursor} : {})});
      if (!Array.isArray(data.items)) throw Error();
      items = library ? data.items.filter(item => item.ownerKind === 'personal' && item.ownerId === account) : data.items;
      if (library) {
        sampledAt = Date.now();
        heartbeats = data.hostsHealth || [];
        renderHealth();
        // The current list contract has no executor field. A missing manifest only disables that item's kind editor.
        await Promise.all(items.map(async item => {
          if (!item.currentReleaseId) return;
          try {
            const {after} = await request('diff',{skillId:item.skillId,fromId:item.currentReleaseId,toId:item.currentReleaseId});
            if (after?.executors?.length && item.targets) item.kind = kindOf(after.executors,item.targets);
          } catch (error) { if (lostAccess(error)) throw error; }
        }));
      }
    } catch (error) {
      if (lostAccess(error)) throw error;
      const conflict = error.code === 'revision/conflict';
      retry = conflict ? [undefined] : path;
      if (library) renderHealth(true);
      note('列表未刷新。' + (conflict ? '分页修订冲突，请从首页重新读取。' : errors[error.code] || '请仅重读列表，勿重复提交。'),true);
      return;
    }
    pages = path;
    next = data.nextCursor;
    const empty = library ? next || cursor ? '本页没有本人技能。' : '暂无技能。' : '暂无可见技能。';
    render(items,empty);
    byId('previous').hidden = pages.length < 2;
    byId('next').hidden = !next;
    byId('skill-page').textContent = '目录第 ' + pages.length + ' 页 · 每页最多 20 项，按完整配置分页。';
    note(pending ? '上次操作结果待核对 · ' + pending.method + ' · ' + pending.operationId + '。请在原登录会话和标签页查询原操作，勿重复提交。'
      : items.length ? '本页共 ' + items.length + ' 项' + (next ? '，还有下一页。' : '') : empty + (next ? '请继续查看下一页。' : ''));
  }
  detail.oninput = () => { close(preview); detail.querySelector('[role=alert]')?.remove(); };
  byId('next').onclick = () => perform(() => load([...pages,next]));
  byId('previous').onclick = () => perform(() => load(pages.slice(0,-1)));
  byId('reload').onclick = () => perform(() => load());
  if (filter) filter.onchange = byId('reload').onclick;
  byId('reconcile').onclick = () => perform(reconcile);
  byId('retry-list').onclick = () => perform(() => load(retry));
  perform(() => load());`;

export const SKILLS_SCRIPT = skillsScript(false);
export const LIBRARY_SCRIPT = skillsScript(true);
