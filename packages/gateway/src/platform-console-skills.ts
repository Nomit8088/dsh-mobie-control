import { CAP_RESOURCES_V1 } from '@dsh-mobile/protocol';
import { sha256 } from './platform-common.ts';
import { CONSOLE_ROUTES, escape, page, type ConsoleContext } from './platform-console.ts';

export function consoleSkills({ principal, csrf }: ConsoleContext) {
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
  const actionLabel = {publish:'发布', reject:'拒绝', configure:'保存配置'};
  const status = {applied:'已实装', deferred:'已延后', pending:'等待实装', failed:'失败', unknown:'结果未知', revoked:'授权已失效', conflict:'冲突或依赖不可用'};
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
    note(method === 'preview' ? '原预览已生成，尚未提交。请重新预览并确认。' : '已核实原操作成功 · 修订 ' + receipt.result.revision);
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
      const saved = await write(config ? 'configure' : 'review',{expectedRevision,changeDigest,confirmationId,...change,...(config ? {} : {action})});
      await load();
      note(actionLabel[action] + '成功 · 修订 ' + saved.revision);
    },action === 'reject' ? 'button-danger-solid' : 'button-primary');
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
    if (item.upstreamId) add(card,'p','上游 · ' + item.upstreamId + ' · 基线 ' + item.baseReleaseId);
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
      if (item.role === 'maintain') {
        if (!conflict) button(actions,'预览发布',() => propose(item,'publish',{candidateId}),'button-primary');
        button(actions,'预览拒绝',() => propose(item,'reject',{candidateId}));
      }
    }
    for (const install of item.installs || []) {
      const row = add(card,'div','','panel');
      add(row,'strong',status[install.state],install.state === 'applied' ? 'pill active' : ['pending','deferred'].includes(install.state) ? 'pill pending' : 'pill off');
      add(row,'p',targetName(install.target));
      add(row,'div','期望版本 ' + install.desiredVersion + ' · 修订 ' + install.desiredRevision + ' · ' + install.desiredReleaseId);
      add(row,'div',install.appliedReleaseId ? '最近实装 ' + install.appliedVersion + ' · 修订 ' + (install.appliedRevision || '未知') + ' · ' + install.appliedReleaseId : '暂无成功实装回报');
      if (install.observedDigest) add(row,'code',install.observedDigest);
      if (install.error) add(row,'p','失败原因 · ' + install.error,'confirm');
    }
    if (item.role === 'maintain' && item.grants && item.targets) editor(card,item);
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
