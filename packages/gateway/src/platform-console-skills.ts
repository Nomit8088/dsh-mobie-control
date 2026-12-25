import { CAP_RESOURCES_V1, CAP_SKILL_LIBRARY_V1, SKILL_LIBRARY_HEADER } from '@dsh-mobile/protocol';
import { sha256 } from './platform-common.ts';
import { CONSOLE_ROUTES, escape, page, type ConsoleContext } from './platform-console.ts';

export function consoleSkills({ principal, csrf }: ConsoleContext, library = false, names: Record<string, string> = {}) {
  if (library) return consoleLibrary({ principal, csrf }, names);
  return page('技能中心', `<p class="muted">只列出当前账号可见的技能。发布或变更权限前，请核对候选、风险和分发范围。</p>
    <div id="skills" data-account="${escape(principal.account.accountId)}" data-csrf="${escape(csrf)}" data-session="${sha256(principal.loginSessionId)}">
      <div class="actions"><label>归属 <select id="ownership"><option value="">全部</option><option value="personal">个人</option><option value="shared">共享</option><option value="builtin">内置</option></select></label>
        <button id="reload">刷新</button><button id="reconcile" hidden>查询原操作</button></div>
      <p id="feedback" role="status" class="notice">正在读取技能…</p><div id="preview"></div><div id="catalog"></div>
      <button id="next" hidden>下一页</button></div>`, { principal, csrf }, CONSOLE_ROUTES.skills, `<script>${SKILLS_SCRIPT}</script>`);
}

export const SKILLS_SCRIPT = `(() => {
  const byId = id => document.getElementById(id);
  const {account, csrf, session} = byId('skills').dataset;
  const catalog = byId('catalog'), preview = byId('preview'), feedback = byId('feedback');
  const storage = 'skill-operation-' + session;
  let busy = false, cursor, pending = JSON.parse(sessionStorage.getItem(storage) || 'null');
  const role = {use:'使用', suggest:'建议', maintain:'维护'};
  const owner = {personal:'个人', shared:'共享', builtin:'内置'};
  const mode = {confirm:'逐次确认', auto:'低风险自动发布'};
  const actionLabel = {publish:'发布', reject:'拒绝', configure:'保存配置', rollback:'回退', remove:'移除', restore:'恢复', track:'处理上游更新'};
  const status = {applied:'已实装', deferred:'已延后', pending:'等待实装', failed:'失败', unknown:'结果未知', revoked:'授权已失效', conflict:'冲突或依赖不可用', removed:'已移除'};
  const kinds = {install:'安装', rollback:'回退', remove:'移除'};
  const upstreamState = {current:'已跟踪最新上游', available:'上游有新版本', ignored:'已忽略本次上游更新', unavailable:'上游不可访问，已停止比较'};
  const lifecycle = ['rollback','remove','restore','track'];
  const changes = {added:'新增', removed:'移除', modified:'修改'};
  const risks = {grants:'授权', targets:'分发范围', dependencies:'依赖', publishMode:'发布模式', executors:'执行端', resources:'资源', scripts:'脚本', metadata:'基本信息', connectors:'连接器', platforms:'平台', modelInvocable:'模型入口'};
  const errors = {'permission/denied':'权限或目标已失效，请刷新并核对授权。', 'revision/conflict':'修订冲突，请刷新并重新预览。', 'operation/conflict':'操作参数冲突，请核对原操作。', 'request/invalid':'请检查 ID、重复项和配置格式。', 'auth/invalid':'登录已失效，请重新登录。'};
  function add(parent, tag, text = '', css = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    node.className = css;
    parent.append(node);
    return node;
  }
  function button(parent, label, run, css = '') {
    const btn = add(parent,'button',label,css);
    btn.type = 'button';
    btn.onclick = () => perform(run);
    return btn;
  }
  function field(parent, label, value, options) {
    const line = add(parent,'label',label + ' ');
    const input = add(line,options ? 'select' : 'input');
    if (options) for (const [key,text] of Object.entries(options)) add(input,'option',text).value = key;
    input.value = value;
    return input;
  }
  function note(text) { feedback.textContent = text; }
  async function perform(run) {
    if (busy) return;
    busy = true;
    byId('skills').setAttribute('aria-busy','true');
    byId('ownership').disabled = true;
    try { await run(); }
    catch (error) {
      if (error.code === 'permission/denied' || error.code === 'auth/invalid') catalog.replaceChildren();
      preview.replaceChildren();
      note((errors[error.code] || '未能取得可靠结果。') + (pending ? ' 请查询原操作，勿重复提交。' + pending.operationId : ''));
      feedback.scrollIntoView({block:'nearest'});
    } finally {
      byId('reconcile').hidden = !pending;
      byId('ownership').disabled = false;
      byId('skills').removeAttribute('aria-busy');
      busy = false;
    }
  }
  const canonical = data => JSON.stringify(data,(_,v) => !v || typeof v !== 'object' || Array.isArray(v)
    ? v : Object.fromEntries(Object.keys(v).sort().map(key => [key,v[key]])));
  async function request(method, data) {
    const response = await fetch('/api/v1/admin/resources/skills/' + method, {
      method:'POST', credentials:'same-origin', redirect:'error', signal:AbortSignal.timeout(15000),
      headers:{'content-type':'application/json','x-csrf-token':csrf,'x-cetus-resources':'${CAP_RESOURCES_V1}'}, body:canonical(data)
    });
    const result = await response.json();
    if (!response.ok) throw {code: result.error, definitive: response.status >= 400 && response.status < 500};
    if (response.headers.get('x-cetus-resources') !== '${CAP_RESOURCES_V1}') throw Error();
    return result;
  }
  function clearOperation() {
    sessionStorage.removeItem(storage);
    pending = null;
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
      clearOperation();
      return result;
    } catch (error) {
      if (error.definitive) clearOperation();
      throw error;
    }
  }
  async function reconcile() {
    if (!pending) return;
    const {method, operationId, parameterDigest} = pending;
    const result = await request('status',{method,operationId});
    if (result.state !== 'succeeded') {
      const labels = {unknown:'结果未知',pending:'仍在处理',cancelled:'已取消',failed:'失败'};
      if (result.state === 'cancelled' || result.state === 'failed') clearOperation();
      note((labels[result.state] || '结果未知') + ' · ' + operationId);
      return;
    }
    const receipt = result.receipt;
    if (receipt.method !== method || receipt.operationId !== operationId || receipt.parameterDigest !== parameterDigest) throw Error();
    clearOperation();
    await load();
    note(method === 'preview' ? '原预览已生成，尚未提交。请重新预览并确认。'
      : '已核实原操作成功 · 修订 ' + receipt.result.revision + (receipt.result.state ? ' · ' + receipt.result.state : ''));
  }
  const targetName = t => (t.targetKind === 'host' ? '主机 ' : '节点 ') + t.targetId + ' · ' + t.accountId + (t.botId ? ' · Bot ' + t.botId + ' · ' + t.spaceId : '');
  const grantName = g => g.subjectId + ' · ' + role[g.role] + (g.allowFork ? ' · 可复制' : ' · 禁止复制');
  function describe(parent, config) {
    add(parent,'p','发布模式 · ' + mode[config.publishMode]);
    add(parent,'p','授权 · ' + (config.grants.map(grantName).join('，') || '无'));
    add(parent,'p','目标 · ' + (config.targets.map(targetName).join('，') || '无'));
  }
  function showDiff(item, diff, title) {
    preview.replaceChildren();
    const panel = add(preview,'section');
    add(panel,'h2',item.slug + ' · ' + title);
    add(panel,'code',item.skillId + ' · 编辑修订 ' + item.revision);
    if (diff.scopeChanges.length) add(panel,'p','需核对 · ' + diff.scopeChanges.map(key => risks[key]).join('、'),'confirm');
    const grid = add(panel,'div','','cards');
    for (const [label, snapshot, config] of [['原值',diff.before,diff.configuration?.previous],['新值',diff.after,diff.configuration?.proposed]]) {
      if (!snapshot && !config) continue;
      const card = add(grid,'div','','card');
      add(card,'h3',label);
      if (config) describe(card,config);
      if (snapshot) {
        add(card,'strong',snapshot.name + ' · ' + snapshot.version);
        add(card,'p',snapshot.description);
        for (const key of ['executors','platforms','requiredConnectors','requiresSkills','resources']) {
          add(card,'div',(risks[key] || (key === 'requiresSkills' ? '依赖' : '连接器')) + ' · ' + (snapshot[key].join('，') || '无'));
        }
        add(card,'div','模型入口 · ' + (snapshot.modelInvocable ? '开放' : '禁止'));
      }
    }
    if (diff.targets) add(panel,'p','本次分发 · ' + (diff.targets.map(targetName).join('，') || '无'));
    if (diff.threeWay) {
      const three = diff.threeWay;
      add(panel,'p','三方核对 · 基线 ' + (three.baseId || '无') + ' · 对方 ' + three.theirsId + ' · 本方 ' + three.oursId,'confirm');
      for (const [label, list] of [['基线 → 对方',three.theirs],['基线 → 本方',three.ours]]) {
        add(panel,'div',label + ' · ' + (list.map(file => changes[file.change] + ' ' + file.path).join('，') || '无变化'));
      }
    }
    for (const dep of diff.dependencies || []) add(panel,'p','依赖 · ' + dep.skillId + ' · ' + dep.releaseId + ' · 修订 ' + dep.revision);
    for (const file of diff.files) add(panel,'div',changes[file.change] + ' · ' + file.path,file.path.startsWith('scripts/') ? 'confirm' : '');
    panel.scrollIntoView({block:'start'});
    return panel;
  }
  async function propose(item, action, change) {
    const expectedRevision = item.revision;
    preview.replaceChildren();
    const result = await write('preview',{action, change, expectedRevision});
    const panel = showDiff(item,result.diff,'预览' + actionLabel[action]);
    if (change.candidateId) add(panel,'p','候选 · ' + change.candidateId);
    const {confirmationId, changeDigest, expiresAt} = result;
    add(panel,'p','变更摘要 · ' + changeDigest);
    add(panel,'p','确认有效至 ' + new Date(expiresAt).toLocaleString());
    const buttons = add(panel,'div','','actions');
    button(buttons,'确认' + actionLabel[action],async () => {
      if (!panel.isConnected) return;
      preview.replaceChildren();
      if (Date.now() >= expiresAt) { note('确认已过期，请重新预览。'); return; }
      const config = action === 'configure';
      // Lifecycle commits carry only the confirmation. The server recomputes and compares the full change.
      const saved = lifecycle.includes(action) ? await write(action,{expectedRevision,confirmationId,...change})
        : await write(config ? 'configure' : 'review',{expectedRevision,changeDigest,confirmationId,...change,...(config ? {} : {action})});
      await load();
      note(actionLabel[action] + '成功 · 修订 ' + saved.revision + (saved.state ? ' · ' + saved.state : ''));
    },['reject','remove'].includes(action) ? 'button-danger-solid' : 'button-primary');
    button(buttons,'取消',() => { preview.replaceChildren(); note('已取消，未提交。'); });
    note('请核对预览。配置变更后请重新预览。');
  }
  function editor(parent,item) {
    const box = add(parent,'details','','fold');
    add(box,'summary','授权、目标与发布策略');
    box.oninput = () => preview.replaceChildren();
    const publishMode = field(box,'发布模式',item.publishMode,mode);
    add(box,'p','首次发布、脚本变更或扩权仍需本人确认。分发目标限本人已获授权的主机或 Bot。','muted');
    function rows(title, values, render) {
      add(box,'h3',title);
      const list = add(box,'div');
      const items = new Map();
      function insert(value) {
        const row = add(list,'p','','actions');
        items.set(row,render(row,value));
        button(row,'移除',() => { row.remove(); items.delete(row); preview.replaceChildren(); });
      }
      values.forEach(insert);
      button(box,'添加' + title,() => { preview.replaceChildren(); insert({}); });
      return () => Array.from(items.values(),read => read());
    }
    const grants = rows('授权',item.grants,(row,g) => {
      const id = field(row,'账号 ID',g.subjectId || '');
      const level = field(row,'权限',g.role || 'use',item.ownerKind === 'shared' ? role : {use:role.use,suggest:role.suggest});
      const fork = field(row,'复制',g.allowFork ? 'yes' : 'no',{no:'禁止',yes:'允许'});
      return () => ({subjectId:id.value.trim(), role:level.value, allowFork:fork.value === 'yes'});
    });
    const targets = rows('目标',item.targets,(row,t) => {
      const kind = field(row,'目标类型',t.targetKind || 'host',{host:'主机',node:'节点'});
      const id = field(row,'目标 ID',t.targetId || '');
      const bot = field(row,'Bot ID',t.botId || '');
      const space = field(row,'空间 ID',t.spaceId || '');
      kind.onchange = () => { bot.parentNode.hidden = space.parentNode.hidden = kind.value !== 'node'; };
      kind.onchange();
      add(row,'small','账号 · ' + (t.accountId || account));
      return () => ({targetKind:kind.value,targetId:id.value.trim(),accountId:t.accountId || account,
        ...(kind.value === 'node' ? {botId:bot.value.trim(),spaceId:space.value.trim()} : {})});
    });
    button(add(box,'p'),'预览配置',() => propose(item,'configure',{skillId:item.skillId,grants:grants(),targets:targets(),publishMode:publishMode.value}),'button-primary');
  }
  function render(item) {
    const card = add(catalog,'section');
    add(card,'h2',item.name + ' · ' + item.slug);
    add(card,'p',item.description);
    add(card,'p',owner[item.ownerKind] + ' · ' + item.ownerId + ' · ' + role[item.role] + ' · ' + mode[item.publishMode]);
    add(card,'code',item.skillId + ' · 编辑修订 ' + item.revision);
    add(card,'p',item.currentReleaseId ? '当前版本 ' + item.currentVersion + ' · ' + item.currentReleaseId : '尚未发布');
    const maintain = item.role === 'maintain';
    if (item.retiredRevision) {
      add(card,'p','已全局下架 · 删除修订 ' + item.retiredRevision,'pill off');
      if (maintain) button(add(card,'div','','actions'),'预览恢复上架',() => propose(item,'restore',{skillId:item.skillId,mode:'retire'}),'button-primary');
    }
    if (item.upstreamId) {
      add(card,'p','上游 · ' + item.upstreamId + ' · 基线 ' + item.baseReleaseId);
      const up = item.upstream;
      if (up) {
        add(card,'p',upstreamState[up.state] + (up.version ? ' · ' + up.version : '') + (up.modified ? ' · 副本有本地修改' : ''),up.state === 'available' ? 'pill pending' : '');
        if (up.state === 'available' && maintain && !item.retiredRevision) {
          const row = add(card,'div','','actions');
          button(row,'比较上游',async () => {
            const diff = await request('diff',{skillId:item.skillId,fromId:item.baseReleaseId,toId:up.releaseId});
            showDiff(item,diff,'上游变化 · ' + up.version);
          });
          const change = decision => ({skillId:item.skillId,upstreamReleaseId:up.releaseId,decision});
          button(row,'预览忽略本次更新',() => propose(item,'track',change('ignore')));
          button(row,'预览采用上游',() => propose(item,'track',change('adopt')),'button-primary');
        }
      }
    }
    if (item.canFork) button(add(card,'div','','actions'),'创建个人副本',() => {
      // A fork changes no existing content or distribution. Show its exact source before the single write.
      preview.replaceChildren();
      const panel = add(preview,'section');
      add(panel,'h2',item.slug + ' · 创建个人副本');
      add(panel,'p','来源 ' + item.skillId + ' · 版本 ' + item.currentVersion + ' · ' + item.currentReleaseId);
      add(panel,'p','副本获得独立 ID，归本人所有，不会自动安装或替换原版。','muted');
      const row = add(panel,'div','','actions');
      button(row,'确认创建副本',async () => {
        if (!panel.isConnected) return;
        preview.replaceChildren();
        const saved = await write('fork',{skillId:item.skillId,releaseId:item.currentReleaseId,expectedRevision:item.revision});
        await load();
        note('已创建个人副本 · ' + saved.skillId);
      },'button-primary');
      button(row,'取消',() => { preview.replaceChildren(); note('已取消，未提交。'); });
      panel.scrollIntoView({block:'start'});
    });
    for (const candidate of item.candidates || []) {
      const row = add(card,'div','','panel');
      const conflict = candidate.state === 'conflict';
      add(row,'strong',(conflict ? '基线冲突' : '待审核') + ' · ' + candidate.version,conflict ? 'pill off' : 'pill pending');
      add(row,'p',candidate.candidateId + ' · 基线 ' + (candidate.baseReleaseId || '无'));
      const actions = add(row,'div','','actions');
      const {candidateId} = candidate;
      if (item.currentReleaseId) button(actions,'与当前版比较',async () => {
        const diff = await request('diff',{skillId:item.skillId,fromId:item.currentReleaseId,toId:candidateId});
        showDiff(item,diff,'文件与范围差异 · ' + candidate.version);
      });
      if (item.role === 'maintain' && !item.retiredRevision) {
        // A conflict keeps both versions. Publishing it requires the three-way preview and explicit confirmation.
        button(actions,conflict ? '预览三方核对发布' : '预览发布',() => propose(item,'publish',{candidateId}),'button-primary');
      }
      if (item.role === 'maintain') button(actions,'预览拒绝',() => propose(item,'reject',{candidateId}));
    }
    for (const install of item.installs || []) {
      const row = add(card,'div','','panel');
      const removing = install.action === 'remove';
      add(row,'strong',(removing && install.state === 'pending' ? '等待移除' : status[install.state]) + (install.action ? ' · ' + kinds[install.action] : ''),
        install.state === 'applied' ? 'pill active' : ['pending','deferred'].includes(install.state) ? 'pill pending' : 'pill off');
      add(row,'p',targetName(install.target));
      add(row,'div',removing ? '移除修订 ' + install.desiredRevision : '期望版本 ' + install.desiredVersion + ' · 修订 ' + install.desiredRevision + ' · ' + install.desiredReleaseId);
      // Only the target's own account can uninstall it locally.
      if (!removing && install.target.accountId === account) {
        button(add(row,'div','','actions'),'预览本机卸载',() => propose(item,'remove',{skillId:item.skillId,mode:'local',targetId:install.target.targetId}));
      }
      add(row,'div',install.appliedReleaseId ? '最近实装 ' + install.appliedVersion + ' · 修订 ' + (install.appliedRevision || '未知') + ' · ' + install.appliedReleaseId : '暂无成功实装回报');
      if (install.observedDigest) add(row,'code',install.observedDigest);
      if (install.error) add(row,'p','失败原因 · ' + install.error,'confirm');
    }
    for (const record of item.removals || []) {
      const row = add(card,'div','','panel');
      add(row,'strong',(record.mode === 'retire' ? '全局下架' : '本机卸载') + (record.restoredAt ? ' · 已恢复' : ' · 生效中'),record.restoredAt ? 'pill' : 'pill off');
      if (record.target) add(row,'p',targetName(record.target));
      add(row,'div','删除修订 ' + record.revision + ' · ' + new Date(record.removedAt).toLocaleString()
        + (record.restoredAt ? ' · 恢复修订 ' + record.restoreRevision + ' · ' + new Date(record.restoredAt).toLocaleString() : ''));
      if (record.mode === 'local' && !record.restoredAt && !item.retiredRevision && record.target?.accountId === account) {
        button(add(row,'div','','actions'),'预览恢复本机安装',() => propose(item,'restore',{skillId:item.skillId,mode:'local',targetId:record.target.targetId}),'button-primary');
      }
    }
    if (maintain && !item.retiredRevision) {
      const box = add(card,'details','','fold');
      add(box,'summary','版本历史、回退与下架');
      for (const release of item.releases || []) {
        const row = add(box,'p',release.version + ' · ' + release.releaseId + ' · ' + new Date(release.createdAt).toLocaleString(),'actions');
        if (release.releaseId === item.currentReleaseId) add(row,'span','当前版本','pill active');
        else button(row,'预览回退至 ' + release.version,() => propose(item,'rollback',{skillId:item.skillId,releaseId:release.releaseId}));
      }
      add(box,'p','回退以更高的分发修订重新下发历史版本。全局下架会移除所有目标，保留版本与恢复记录。','muted');
      button(add(box,'p'),'预览全局下架',() => propose(item,'remove',{skillId:item.skillId,mode:'retire'}),'button-danger-solid');
    }
    if (item.role === 'maintain' && item.grants && item.targets && !item.retiredRevision) editor(card,item);
  }
  async function load(next) {
    preview.replaceChildren();
    catalog.replaceChildren();
    byId('next').hidden = true;
    const ownerKind = byId('ownership').value;
    const data = await request('list',{...(ownerKind ? {ownerKind} : {}),...(next ? {cursor:next} : {})});
    data.items.forEach(render);
    cursor = data.nextCursor;
    byId('next').hidden = !cursor;
    note(pending ? '上次操作结果待核对 · ' + pending.operationId : data.items.length ? '本页共 ' + data.items.length + ' 项' : '暂无可见技能。');
  }
  byId('next').onclick = () => perform(() => load(cursor));
  byId('ownership').onchange = byId('reload').onclick = () => perform(() => load());
  byId('reconcile').onclick = () => perform(reconcile);
  perform(() => load());
})();`;

/**
 * Personal library view. Only the owner's personal skills, published automatically to all of the owner's computers.
 * Ownership filter, grants, per-target editing, publish mode, forks, upstream tracking and review rejection stay hidden.
 */
function consoleLibrary({ principal, csrf }: ConsoleContext, names: Record<string, string>) {
  return page('技能库', `<p class="muted">技能自动分发到符合条件的电脑。安装状态以电脑最近一次回报为准。修改种类可指定哪些 Bot 能使用技能。</p>
    <div id="skills" data-hosts="${escape(JSON.stringify(names))}" data-account="${escape(principal.account.accountId)}" data-csrf="${escape(csrf)}" data-session="${sha256(principal.loginSessionId)}">
      <div class="actions"><button id="reload">刷新</button><button id="reconcile" hidden>查询原操作</button></div>
      <p id="feedback" role="status" class="notice">正在读取技能…</p><div id="preview"></div><section id="hosts-health" class="panel" aria-label="各电脑同步健康度"><h2>各电脑同步健康度</h2><p class="muted">正在读取电脑健康状态…</p></section><div id="catalog"></div>
      <button id="next" hidden>下一页</button></div>`, { principal, csrf }, CONSOLE_ROUTES.skills, `<script>${LIBRARY_SCRIPT}</script>`);
}

export const LIBRARY_SCRIPT = `(() => {
  const byId = id => document.getElementById(id);
  const {account, csrf, session} = byId('skills').dataset;
  const catalog = byId('catalog'), preview = byId('preview'), feedback = byId('feedback'), hostsHealth = byId('hosts-health');
  const storage = 'skill-operation-' + session;
  let busy = false, cursor, pending = JSON.parse(sessionStorage.getItem(storage) || 'null');
  const actionLabel = {publish:'发布本机版', reject:'保留 Gateway 版', rollback:'回退', remove:'删除', restore:'恢复', kind:'修改种类'};
  const status = {applied:'已实装', deferred:'已延后', pending:'等待实装', failed:'失败', unknown:'结果未知', revoked:'授权已失效', conflict:'冲突或依赖不可用', removed:'已移除'};
  const kindLabel = {computer:'仅电脑', bot:'Bot 直接执行', dispatch:'Bot 发起、电脑执行'};
  const changes = {added:'新增', removed:'移除', modified:'修改'};
  const risks = {targets:'分发范围', dependencies:'依赖', executors:'执行端', resources:'资源', scripts:'脚本', metadata:'基本信息', connectors:'连接器', platforms:'平台', modelInvocable:'模型入口'};
  const errors = {'permission/denied':'权限、目标或技能内容不允许此操作，请刷新并核对。', 'revision/conflict':'修订冲突，请刷新并重新预览。', 'operation/conflict':'操作参数冲突，请核对原操作。', 'request/invalid':'请检查输入，种类可能没有变化。', 'auth/invalid':'登录已失效，请重新登录。'};
  function add(parent, tag, text = '', css = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    node.className = css;
    parent.append(node);
    return node;
  }
  function button(parent, label, run, css = '') {
    const btn = add(parent,'button',label,css);
    btn.type = 'button';
    btn.onclick = () => perform(run);
    return btn;
  }
  function field(parent, label, value, options) {
    const line = add(parent,'label',label + ' ');
    const input = add(line,options ? 'select' : 'input');
    if (options) for (const [key,text] of Object.entries(options)) add(input,'option',text).value = key;
    input.value = value;
    return input;
  }
  function note(text) { feedback.textContent = text; }
  async function perform(run) {
    if (busy) return;
    busy = true;
    byId('skills').setAttribute('aria-busy','true');
    try { await run(); }
    catch (error) {
      if (error.code === 'permission/denied' || error.code === 'auth/invalid') { catalog.replaceChildren(); renderHostsHealth([]); }
      preview.replaceChildren();
      note((errors[error.code] || '未能取得可靠结果。') + (pending ? ' 请查询原操作，勿重复提交。' + pending.operationId : ''));
      feedback.scrollIntoView({block:'nearest'});
    } finally {
      byId('reconcile').hidden = !pending;
      byId('skills').removeAttribute('aria-busy');
      busy = false;
    }
  }
  const canonical = data => JSON.stringify(data,(_,v) => !v || typeof v !== 'object' || Array.isArray(v)
    ? v : Object.fromEntries(Object.keys(v).sort().map(key => [key,v[key]])));
  async function request(method, data) {
    const response = await fetch('/api/v1/admin/resources/skills/' + method, {
      method:'POST', credentials:'same-origin', redirect:'error', signal:AbortSignal.timeout(15000),
      headers:{'content-type':'application/json','x-csrf-token':csrf,'x-cetus-resources':'${CAP_RESOURCES_V1}','${SKILL_LIBRARY_HEADER}':'${CAP_SKILL_LIBRARY_V1}'}, body:canonical(data)
    });
    const result = await response.json();
    if (!response.ok) throw {code: result.error, definitive: response.status >= 400 && response.status < 500};
    if (response.headers.get('x-cetus-resources') !== '${CAP_RESOURCES_V1}') throw Error();
    return result;
  }
  function clearOperation() {
    sessionStorage.removeItem(storage);
    pending = null;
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
      clearOperation();
      return result;
    } catch (error) {
      if (error.definitive) clearOperation();
      throw error;
    }
  }
  async function reconcile() {
    if (!pending) return;
    const {method, operationId, parameterDigest} = pending;
    const result = await request('status',{method,operationId});
    if (result.state !== 'succeeded') {
      const labels = {unknown:'结果未知',pending:'仍在处理',cancelled:'已取消',failed:'失败'};
      if (result.state === 'cancelled' || result.state === 'failed') clearOperation();
      note((labels[result.state] || '结果未知') + ' · ' + operationId);
      return;
    }
    const receipt = result.receipt;
    if (receipt.method !== method || receipt.operationId !== operationId || receipt.parameterDigest !== parameterDigest) throw Error();
    clearOperation();
    await load();
    note(method === 'preview' ? '原预览已生成，尚未提交。请重新预览并确认。' : '已核实原操作成功 · 修订 ' + receipt.result.revision);
  }
  const hosts = new Map(Object.entries(JSON.parse(byId('skills').dataset.hosts)));
  const targetName = t => t.targetKind === 'host' ? (hosts.get(t.targetId) || '电脑') + ' · ' + t.targetId : 'Bot ' + t.botId + ' · 节点 ' + t.targetId + ' · 空间 ' + t.spaceId;
  const gatewayStateLabel = {unknown:'未知', supported:'支持', unsupported:'不支持', offline:'离线'};
  const configIssueLabel = {
    'private-root-missing':'缺少私有根目录',
    'user-root-not-absolute':'用户目录不是绝对路径',
    'root-overlap':'根目录重叠',
    'platform-plane-missing':'平台控制面未就绪',
    'control-disabled':'平台控制已关闭'
  };
  const nextActionLabel = {
    none:'无需操作',
    'enable-library':'启用个人技能库',
    'set-private-root':'设置私有根目录绝对路径',
    'set-user-root':'设置用户技能根目录绝对路径',
    'separate-roots':'分离私有目录与用户技能目录',
    'enable-platform-control':'开启平台控制',
    'configure-platform':'配置平台控制面',
    'fix-config':'检查本机技能库配置',
    'restore-user-root':'恢复用户技能根目录',
    'restore-private-root':'恢复私有根目录',
    'recover-state':'恢复技能库状态文件',
    'repair-state':'修复技能库状态文件',
    'verify-user-root':'核验用户技能根目录',
    'review-missing-skills':'核查缺失技能',
    'resolve-pause':'解除同步暂停',
    'restore-authorization':'恢复电脑授权',
    'upgrade-gateway':'升级 Gateway 至支持个人技能库的版本',
    'check-gateway':'检查 Gateway 连接',
    'check-host-tools':'检查主机工具注册状态',
    'enable-approval-hook':'启用审批钩子',
    'takeover-required':'完成技能库接管',
    'resolve-conflicts':'处理技能冲突',
    'review-deletions':'核查待删除技能',
    'review-failures':'核查同步失败技能',
    'run-sync':'执行一次同步'
  };
  const HEARTBEAT_STALE_MS = 300000;
  function isStaleHeartbeat(ts) {
    return typeof ts === 'number' && Number.isFinite(ts) && Date.now() - ts > HEARTBEAT_STALE_MS;
  }
  function overallHealth(h) {
    if (!h.enabled || h.configState === 'disabled') return ['未启用','pill'];
    if (h.configState === 'invalid') return ['配置错误','pill off'];
    if (h.paused || h.revoked) return ['已暂停','pill off'];
    if (!h.platformControlEnabled || !h.takenOver || h.gateway !== 'supported' || !h.toolRegistered || !h.approvalHookRegistered) return ['部分降级','pill pending'];
    if ((h.skillsCount?.conflict ?? 0) > 0) return ['有冲突','pill pending'];
    if (isStaleHeartbeat(h.reportedAt)) return ['心跳超时','pill pending'];
    return ['健康','pill active'];
  }
  function relativeAge(ts) {
    if (typeof ts !== 'number' || !Number.isFinite(ts)) return '未知';
    const diff = Math.max(0, Date.now() - ts);
    if (diff < 60000) return Math.floor(diff / 1000) + ' 秒前';
    if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前';
    if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前';
    return Math.floor(diff / 86400000) + ' 天前';
  }
  function renderHostsHealth(list) {
    if (!hostsHealth) return;
    hostsHealth.replaceChildren();
    add(hostsHealth,'h2','各电脑同步健康度');
    if (!Array.isArray(list) || !list.length) {
      add(hostsHealth,'p','暂无电脑上报个人技能库健康状态。','muted');
      return;
    }
    const grid = add(hostsHealth,'div','','cards');
    for (const h of list) {
      const card = add(grid,'div','','card');
      const head = add(card,'div','','status-group');
      const title = add(head,'strong',(hosts.get(h.hostId) || '未命名电脑') + ' · ' + h.hostId.slice(-6));
      title.title = h.hostId;
      const [statusText, statusClass] = overallHealth(h);
      add(head,'span',statusText,statusClass);
      const pills = add(card,'div','','status-group');
      const libPill = h.configState === 'invalid' ? ['配置错误','pill off'] : h.enabled ? ['已启用','pill active'] : ['未启用','pill'];
      add(pills,'span','库模式 · ' + libPill[0],libPill[1]);
      add(pills,'span','接管 · ' + (h.takenOver ? '已接管' : '未接管'),h.takenOver ? 'pill active' : 'pill pending');
      add(pills,'span','授权 · ' + (h.revoked ? '已吊销' : '正常'),h.revoked ? 'pill off' : 'pill active');
      const hookText = h.toolRegistered && h.approvalHookRegistered ? '已注册'
        : !h.toolRegistered && !h.approvalHookRegistered ? '未注册'
        : !h.toolRegistered ? '工具缺失' : '审批钩子缺失';
      add(pills,'span','工具/审批钩子 · ' + hookText,h.toolRegistered && h.approvalHookRegistered ? 'pill active' : 'pill pending');
      add(pills,'span','Gateway · ' + (gatewayStateLabel[h.gateway] || h.gateway),h.gateway === 'supported' ? 'pill active' : h.gateway === 'unsupported' ? 'pill off' : 'pill pending');
      if (h.configIssue) add(card,'p','配置问题 · ' + (configIssueLabel[h.configIssue] || h.configIssue),'confirm');
      if (h.paused) add(card,'p','暂停原因 · ' + h.paused,'confirm');
      if (h.toolIssue) add(card,'p','工具问题 · ' + h.toolIssue,'confirm');
      if (h.skillsCount) {
        const c = h.skillsCount;
        add(card,'p','技能统计 · 托管 ' + c.managed + ' · 冲突 ' + c.conflict + ' · 未接管 ' + c.unmanaged + ' · 排除 ' + c.excluded,'muted');
      }
      add(card,'p','建议操作 · ' + (Object.hasOwn(nextActionLabel, h.nextAction) ? nextActionLabel[h.nextAction] : '未知建议（' + h.nextAction + '）'),'muted');
      const ageRow = add(card,'div','','status-group');
      const age = add(ageRow,'small','最近心跳 · ' + relativeAge(h.reportedAt),'muted');
      if (typeof h.reportedAt === 'number' && Number.isFinite(h.reportedAt)) age.title = new Date(h.reportedAt).toLocaleString();
      if (isStaleHeartbeat(h.reportedAt)) add(ageRow,'span','心跳超时','pill pending');
    }
  }
  const kindHelp = {
    computer:'在电脑上的 DSH 中使用。普通跨电脑同步选这一项即可，Bot 不能调用。',
    bot:'指定的 Bot 在自己的节点上直接运行，电脑也能使用。技能须允许模型调用且不含脚本。',
    dispatch:'指定的 Bot 可发起任务，由电脑上的 DSH 执行。适合需要电脑本地文件或工具的技能。'
  };
  const kindOf = (executors, targets) => executors.includes('bot') ? 'bot' : targets.some(t => t.targetKind === 'node') ? 'dispatch' : 'computer';
  function showDiff(item, diff, title) {
    preview.replaceChildren();
    const panel = add(preview,'section');
    add(panel,'h2',item.slug + ' · ' + title);
    add(panel,'code',item.skillId + ' · 编辑修订 ' + item.revision);
    if (diff.scopeChanges.length) add(panel,'p','需核对 · ' + diff.scopeChanges.map(key => risks[key] || key).join('、'),'confirm');
    const grid = add(panel,'div','','cards');
    for (const [label, snapshot] of [['原值',diff.before],['新值',diff.after]]) {
      if (!snapshot) continue;
      const card = add(grid,'div','','card');
      add(card,'h3',label);
      add(card,'strong',snapshot.name + ' · ' + snapshot.version);
      add(card,'div','执行端 · ' + snapshot.executors.join('，'));
      add(card,'div','模型入口 · ' + (snapshot.modelInvocable ? '开放' : '禁止'));
    }
    if (diff.targets) add(panel,'p','本次分发 · ' + (diff.targets.map(targetName).join('，') || '无'));
    if (diff.threeWay) {
      const three = diff.threeWay;
      add(panel,'p','三方核对 · 基线 ' + (three.baseId || '无') + ' · Gateway 版 ' + three.theirsId + ' · 本机版 ' + three.oursId,'confirm');
      for (const [label, list] of [['基线 → Gateway 版',three.theirs],['基线 → 本机版',three.ours]]) {
        add(panel,'div',label + ' · ' + (list.map(file => changes[file.change] + ' ' + file.path).join('，') || '无变化'));
      }
    }
    for (const file of diff.files) add(panel,'div',changes[file.change] + ' · ' + file.path,file.path.startsWith('scripts/') ? 'confirm' : '');
    panel.scrollIntoView({block:'start'});
    return panel;
  }
  async function propose(item, action, change) {
    const expectedRevision = item.revision;
    preview.replaceChildren();
    const result = await write('preview',{action, change, expectedRevision});
    const panel = showDiff(item,result.diff,'预览' + actionLabel[action]);
    const {confirmationId, changeDigest, expiresAt} = result;
    add(panel,'p','变更摘要 · ' + changeDigest);
    add(panel,'p','确认有效至 ' + new Date(expiresAt).toLocaleString());
    const buttons = add(panel,'div','','actions');
    button(buttons,'确认' + actionLabel[action],async () => {
      if (!panel.isConnected) return;
      preview.replaceChildren();
      if (Date.now() >= expiresAt) { note('确认已过期，请重新预览。'); return; }
      const saved = action === 'publish' || action === 'reject'
        ? await write('review',{expectedRevision,changeDigest,confirmationId,...change,action})
        : await write(action,{expectedRevision,confirmationId,...change,...(action === 'kind' ? {changeDigest} : {})});
      await load();
      note(actionLabel[action] + '成功 · 修订 ' + saved.revision + (saved.releaseId ? ' · 新版本 ' + saved.releaseId : ''));
    },action === 'remove' ? 'button-danger-solid' : 'button-primary');
    button(buttons,'取消',() => { preview.replaceChildren(); note('已取消，未提交。'); });
    note('请核对预览后确认。');
  }
  function kindEditor(parent, item, executors) {
    const box = add(parent,'details','','fold');
    add(box,'summary','修改种类');
    box.oninput = () => preview.replaceChildren();
    const current = kindOf(executors,item.targets);
    const kind = field(box,'种类',current,kindLabel);
    const help = add(box,'p','','muted');
    help.setAttribute('aria-live','polite');
    const list = add(box,'div');
    const rows = new Map();
    function insert(t) {
      const row = add(list,'p','','actions');
      const node = field(row,'节点 ID',t.targetId || '');
      const bot = field(row,'Bot ID',t.botId || '');
      const space = field(row,'空间 ID',t.spaceId || '');
      rows.set(row,() => ({targetKind:'node',targetId:node.value.trim(),accountId:account,botId:bot.value.trim(),spaceId:space.value.trim()}));
      button(row,'移除 Bot',() => { row.remove(); rows.delete(row); preview.replaceChildren(); });
    }
    item.targets.filter(t => t.targetKind === 'node').forEach(insert);
    const more = button(box,'添加 Bot',() => { preview.replaceChildren(); insert({}); });
    kind.onchange = () => {
      help.textContent = kindHelp[kind.value];
      list.hidden = more.hidden = kind.value === 'computer';
    };
    kind.onchange();
    button(add(box,'p'),'预览修改种类',() => propose(item,'kind',{skillId:item.skillId,
      executors:kind.value === 'bot' ? ['bot','dsh'] : ['dsh'], bots:kind.value === 'computer' ? [] : Array.from(rows.values(),read => read())}),'button-primary');
  }
  async function render(item) {
    const card = add(catalog,'section');
    add(card,'h2',item.name === item.slug ? item.name : item.name + ' · ' + item.slug);
    add(card,'p',item.description);
    const meta = add(card,'div','','actions');
    add(meta,'strong',item.currentReleaseId ? 'Gateway 当前版本 ' + item.currentVersion : '尚未发布');
    let executors = [];
    if (item.currentReleaseId) {
      executors = (await request('diff',{skillId:item.skillId,fromId:item.currentReleaseId,toId:item.currentReleaseId})).after.executors;
      add(meta,'span','种类 · ' + kindLabel[kindOf(executors,item.targets)],'pill');
    }
    if (item.retiredRevision) {
      add(card,'p','已删除 · 删除修订 ' + item.retiredRevision,'pill off');
      button(add(card,'div','','actions'),'预览恢复',() => propose(item,'restore',{skillId:item.skillId,mode:'retire'}),'button-primary');
    }
    for (const candidate of item.candidates || []) {
      const row = add(card,'div','','panel');
      const conflict = candidate.state === 'conflict';
      add(row,'strong',(conflict ? '冲突 · 本机版 ' : '未发布的本机版 · ') + candidate.version,conflict ? 'pill off' : 'pill pending');
      add(row,'p',candidate.candidateId + ' · 基线 ' + (candidate.baseReleaseId || '无'));
      const actions = add(row,'div','','actions');
      const {candidateId} = candidate;
      if (item.currentReleaseId) button(actions,'与 Gateway 版比较',async () => {
        const diff = await request('diff',{skillId:item.skillId,fromId:item.currentReleaseId,toId:candidateId});
        showDiff(item,diff,'差异 · ' + candidate.version);
      });
      if (!item.retiredRevision) {
        button(actions,'预览发布本机版',() => propose(item,'publish',{candidateId}),'button-primary');
        if (conflict) button(actions,'预览保留 Gateway 版',() => propose(item,'reject',{candidateId}));
      }
    }
    const installs = new Map((item.installs || []).filter(i => i.target.targetKind === 'host').map(i => [i.target.targetId,i]));
    const ids = new Set([...hosts.keys(), ...installs.keys()]);
    const panel = add(card,'div','','panel');
    add(panel,'strong','电脑安装情况 · ' + ids.size + ' 台');
    for (const id of ids) {
      const install = installs.get(id);
      const row = add(panel,'p','','actions');
      const name = add(row,'a',(hosts.get(id) || '未命名电脑') + ' · ' + id.slice(-6));
      name.href = '/console/instances/' + encodeURIComponent(id);
      name.title = id;
      if (!install) {
        add(row,'span','无安装记录','pill');
        continue;
      }
      const removing = install.action === 'remove';
      const current = !removing && install.state === 'applied' && item.currentReleaseId && install.appliedReleaseId === item.currentReleaseId;
      const label = current ? '与当前版一致' : removing && install.state === 'pending' ? '等待移除'
        : install.state === 'applied' ? '版本待核对' : status[install.state];
      add(row,'span',label,current ? 'pill active' : ['pending','deferred','applied'].includes(install.state) ? 'pill pending' : 'pill off');
      if (install.state !== 'removed') {
        add(row,'code',install.appliedVersion ? '已装版本 ' + install.appliedVersion : '暂无成功安装回报');
        if (!current && !removing && install.desiredVersion) add(row,'span','目标版本 ' + install.desiredVersion,'muted');
      }
      if (install.error) add(row,'span','失败原因 · ' + install.error,'confirm');
    }
    const info = add(card,'details','','fold');
    add(info,'summary','技能与电脑 ID');
    add(info,'code',item.skillId + ' · 编辑修订 ' + item.revision);
    for (const id of ids) add(info,'p',targetName({targetKind:'host',targetId:id}));
    if (!item.retiredRevision && item.currentReleaseId) {
      kindEditor(card,item,executors);
      const box = add(card,'details','','fold');
      add(box,'summary','历史版本与删除');
      for (const release of item.releases || []) {
        const row = add(box,'p',release.version + ' · ' + new Date(release.createdAt).toLocaleString(),'actions');
        if (release.releaseId === item.currentReleaseId) add(row,'span','当前版本','pill active');
        else button(row,'预览回退至 ' + release.version,() => propose(item,'rollback',{skillId:item.skillId,releaseId:release.releaseId}));
      }
      add(box,'p','删除会从所有电脑移除，保留版本与恢复记录。','muted');
      button(add(box,'p'),'预览删除',() => propose(item,'remove',{skillId:item.skillId,mode:'retire'}),'button-danger-solid');
    }
  }
  async function load(next) {
    preview.replaceChildren();
    catalog.replaceChildren();
    byId('next').hidden = true;
    const data = await request('list',{ownerKind:'personal',...(next ? {cursor:next} : {})});
    renderHostsHealth(data.hostsHealth);
    const items = data.items.filter(item => item.ownerId === account);
    for (const item of items) await render(item);
    cursor = data.nextCursor;
    byId('next').hidden = !cursor;
    note(pending ? '上次操作结果待核对 · ' + pending.operationId : items.length ? '本页共 ' + items.length + ' 项' : '暂无技能。');
  }
  byId('next').onclick = () => perform(() => load(cursor));
  byId('reload').onclick = () => perform(() => load());
  byId('reconcile').onclick = () => perform(reconcile);
  perform(() => load());
})();`;
