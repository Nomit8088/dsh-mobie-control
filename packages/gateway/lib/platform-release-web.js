import { randomBytes } from 'node:crypto';
import { BRIDGE_RELEASE_DSH } from '@dsh-mobile/protocol';
import { PlatformHttpError, platformId, requirePlatform } from "./platform-common.js";
import { checkCsrf, emptyBody, formBody, header, htmlResponse, jsonResponse } from "./platform-http-wire.js";
import { compareVersion, PlatformReleaseError, RELEASE_PRODUCTS, releaseIdIsValid } from "./platform-release-contract.js";
import { platformWebSession } from "./platform-web.js";
import { consoleTable as table, page as consolePage } from "./platform-console.js";
import { CONSOLE_STYLE_SOURCE } from "./platform-console-style.js";
const ROOT = '/console/releases';
const RELEASE_DETAIL = /^\/console\/releases\/items\/([A-Za-z0-9_-]{1,128})(?:\/(apk|manifest|validate|register|discard-upload|discard-draft))?$/;
const OPERATION_DETAIL = /^\/console\/releases\/operations\/([A-Za-z0-9_-]{1,128})$/;
const RESULT = `${ROOT}/operations`;
const UPLOAD_SCRIPT = `document.querySelectorAll('[data-upload]').forEach(form => {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('button');
    const status = form.querySelector('[role=status]');
    button.disabled = true;
    status.textContent = '正在上传…';
    try {
      const result = await fetch(form.action, { method: 'POST', body: form.elements.file.files[0],
        headers: { 'Content-Type': 'application/octet-stream', 'X-CSRF-Token': form.elements.csrf.value }, redirect: 'error' });
      if (result.ok) { window.location.reload(); return; }
      const body = await result.json();
      status.textContent = '上传被拒绝：' + body.error;
    } catch { status.textContent = '未收到上传响应。请刷新页面核对已保存的摘要，再重试上传同一文件。'; }
    finally { button.disabled = false; }
  });
});`;
const releaseStates = { draft: '草稿', published: '已发布', withdrawn: '已撤回' };
const unsupportedBridge = (release) => release.product === 'bridge' && release.compatibility.dsh !== BRIDGE_RELEASE_DSH;
const releaseState = (release) => releaseStates[release.status]
    + (release.status !== 'withdrawn' && unsupportedBridge(release) ? ' · 宿主不兼容，仅供查证' : '');
const releaseActions = { publish: '发布', withdraw: '撤回' };
const releasePhases = { prepared: '准备就绪', materialized: '制品已生成', activated: '已激活', reconciled: '已核对', failed: '失败', unknown: '结果未知' };
const products = [...RELEASE_PRODUCTS, 'dsh'];
const html = (value) => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));
const time = (value) => value === null ? '—' : new Date(value).toISOString();
const hidden = (name, value) => `<input type="hidden" name="${name}" value="${html(value)}">`;
const operationLink = (id) => `${RESULT}/${id}`;
const releaseLink = (id) => `${ROOT}/items/${id}`;
const productName = (product) => ({ app: 'App', bridge: 'Bridge', 'bot-runtime': 'Bot Runtime', gateway: 'Gateway', dsh: 'DSH' })[product] ?? product;
const number = (value) => {
    requirePlatform(value !== undefined && /^(?:0|[1-9][0-9]*)$/.test(value) && Number.isSafeInteger(Number(value)));
    return Number(value);
};
function fields(form, allowed) {
    requirePlatform(Object.keys(form).every(name => allowed.includes(name) || name === 'csrf'));
}
function redirect(res, location) {
    res.writeHead(303, { Location: location });
    res.end();
}
function label(text, input) { return `<label>${text}${input}</label>`; }
function input(name, attributes = '', value = '') { return `<input name="${name}" ${attributes} value="${html(value)}">`; }
const releaseErrorLabels = {
    'release/artifact-list-invalid': '受控制品列表格式无效。请核对目标名称、制品引用以及 Bridge 的 SHA-256 和字节大小。',
    'release/version-conflict': '该产品的版本号已存在，请使用新的版本号或前往已有草稿继续操作。',
    'release/version-code-regression': 'App 的 Android versionCode 必须高于当前分发源已发布的最高构建号。',
    'release/invalid-version-code': 'Android versionCode 必须为正整数。',
    'release/not-validated': '请先完成制品上传并点击「校验制品」，校验通过后再发布。',
    'release/feed-frozen': '该产品分发源已冻结，请核对当前 live 摘要后再操作。',
    'release/manifest-expired': '离线签名清单已过期，请重新签署并上传新的清单文件。',
};
function draftForm(csrf) {
    const example = '[{"target":"linux-amd64","kind":"image","reference":"ghcr.io/nomit8088/dsh-gateway@sha256:…"}]';
    return `<details class="fold" id="create-draft"><summary id="draft-heading">创建草稿</summary><form action="${ROOT}/draft" method="post" aria-labelledby="draft-heading" data-release-draft-form>${hidden('csrf', csrf)}
    ${label('产品', `<select name="product">${RELEASE_PRODUCTS.map(product => `<option value="${product}">${productName(product)}</option>`).join('')}</select>`)}
    ${label('版本号（主版本.次版本.修订号）', input('version', 'required maxlength="64" placeholder="例如 0.7.2"'))}
    <div data-for-product="app">${label('Android versionCode（仅 App）', input('versionCode', 'type="number" min="1" max="2100000000"'))}</div>
    ${label('声明支持的协议', input('protocol', 'required maxlength="128" placeholder="例如 mobile/v3"'))}
    ${label('声明的能力（使用逗号分隔，顺序与清单一致）', input('capabilities', 'maxlength="3200"'))}
    <div data-for-product="bridge">${label('Bridge 包的 engines.dsh', input('dsh', `maxlength="256" placeholder="${BRIDGE_RELEASE_DSH}"`))}</div>
    <div data-for-product="bot-runtime">${label('最低数据库版本', input('minDatabaseVersion', 'type="number" min="1"'))}</div>
    <div data-for-product="bridge,bot-runtime,gateway">${label('已测试的组合与手动升级步骤（非 App 必填）', '<textarea name="instructions" maxlength="4000"></textarea>')}</div>
    <p data-for-product="bridge,bot-runtime">先创建草稿，在详情页粘贴离线签名清单，逐个登记目标。平台只保存引用和清单。</p>
    <p data-for-product="bridge">DSH 仅支持 ${BRIDGE_RELEASE_DSH}。能力栏留空兼容清单中省略能力或空数组，签名后请勿改写。</p>
    <div data-for-product="gateway" class="artifact-builder">
      <strong>快捷登记首个受控制品（自动生成下方 JSON）</strong>
      <label>目标平台（target）<input type="text" data-art-target maxlength="64" placeholder="例如 linux-amd64"></label>
      <label>镜像或软件包引用（reference）<input type="text" data-art-ref maxlength="300" placeholder="ghcr.io/nomit8088/dsh-gateway@sha256:..."></label>
      <details><summary>或直接编辑原始制品 JSON 数组</summary>
        ${label('非 App 的受控制品（JSON 数组，每个目标一个对象）', '<textarea name="artifacts" maxlength="16000" aria-describedby="artifact-example"></textarea>')}
        <p id="artifact-example">示例：<code>${html(example)}</code>。</p>
      </details>
    </div>
    <button type="submit" class="button-primary">创建草稿</button></form></details>`;
}
function catalogView(csrf, snapshot) {
    return `${table('分发源', ['产品', '修订号', '当前发布', '当前摘要', '写入状态'], snapshot.feeds.map(feed => [
        productName(feed.product), String(feed.revision), feed.releaseId ? `<a href="${releaseLink(feed.releaseId)}">${html(feed.releaseId)}</a>` : '—',
        `<code>${html(feed.digest ?? '—')}</code>`, feed.frozen ? '已冻结，请核查当前摘要' : '就绪',
    ]))}${table('发布目录', ['产品与版本', '状态', '修订号', '校验时间', '发布时间', '撤回时间'], snapshot.releases.map(release => [
        `<a href="${releaseLink(release.releaseId)}">${productName(release.product)} ${html(release.version)}</a>`, releaseState(release),
        String(release.revision), time(release.validatedAt), time(release.publishedAt), time(release.withdrawnAt),
    ]))}<section><h2 id="lookup-heading">查询原操作</h2><form action="${RESULT}/lookup" method="post" aria-labelledby="lookup-heading">${hidden('csrf', csrf)}
  ${label('操作 ID', input('operationId', 'required maxlength="128"'))}<button type="submit">查询</button></form>
  ${table('发布操作历史', ['操作 ID', '操作', '阶段', '提交时间', '完成时间'], snapshot.operations.map(op => [
        `<a href="${operationLink(op.operationId)}"><code>${html(op.operationId)}</code></a>`, releaseActions[op.action], releasePhases[op.phase], time(op.createdAt), time(op.finishedAt),
    ]))}</section>${draftForm(csrf)}`;
}
function uploadForm(release, kind, csrf) {
    const action = `${releaseLink(release.releaseId)}/${kind}`;
    const title = kind === 'apk' ? 'APK' : '离线签名清单';
    return `<form action="${action}" method="post" enctype="multipart/form-data" data-upload aria-label="上传 ${title}">${hidden('csrf', csrf)}
    ${label(title, `<input type="file" name="file"${kind === 'apk' ? ' accept=".apk"' : ''} required>`)}
    <button type="submit">上传 ${title}</button><p role="status" aria-live="polite"></p></form>`;
}
function operationForm(intent, csrf, text) {
    return `<form action="${RESULT}" method="post" aria-label="${text}">${hidden('csrf', csrf)}
    ${Object.entries(intent).map(([key, value]) => hidden(key, value)).join('')}
    <p>操作 ID <a href="${operationLink(intent.operationId)}"><code>${html(intent.operationId)}</code></a></p>
    <p>预期发布修订号 ${intent.expectedRevision} · 预期分发源修订号 ${intent.expectedFeedRevision}</p>
    <button type="submit">${text}</button></form>`;
}
function releaseView(release, feed, csrf, now) {
    const link = releaseLink(release.releaseId);
    const expired = release.expiresAt !== null && release.expiresAt <= now;
    const obsolete = unsupportedBridge(release);
    const action = release.status === 'draft' && !obsolete && release.validatedAt !== null && !expired ? 'publish'
        : release.status === 'published' && release.withdrawnAt === null ? 'withdraw' : null;
    return `<p><a href="${ROOT}">返回发布目录</a></p><dl><dt>产品</dt><dd>${productName(release.product)}</dd><dt>发布 ID</dt><dd><code>${release.releaseId}</code></dd>
    <dt>状态与修订号</dt><dd>${releaseState(release)} · ${release.revision}</dd><dt>分发源修订号</dt><dd>${feed.revision}${feed.frozen ? ' · 已冻结' : ''}</dd>
    <dt>Android versionCode</dt><dd>${release.versionCode ?? '—'}</dd><dt>上次校验</dt><dd>${time(release.validatedAt)}</dd><dt>签名清单有效期至</dt><dd>${time(release.expiresAt)}</dd>
    <dt>声明的协议与能力</dt><dd>${html(release.compatibility.protocol)} ${html(release.compatibility.capabilities?.join(', '))}</dd>
    <dt>声明支持的 DSH 范围</dt><dd>${html(release.compatibility.dsh ?? '—')}</dd><dt>最低数据库版本</dt><dd>${html(release.compatibility.minDatabaseVersion ?? '—')}</dd><dt>已测试的组合与升级说明</dt><dd>${html(release.upgradeInstructions ?? '—')}</dd></dl>
    ${table('制品', ['目标', '类型', '引用', 'SHA-256', '字节数', '操作'], release.artifacts.map(artifact => [
        html(artifact.target), artifact.kind, `<code>${html(artifact.reference)}</code>`, `<code>${html(artifact.sha256)}</code>`, String(artifact.sizeBytes ?? '—'),
        release.product === 'app' && release.status === 'draft' && release.validatedAt === null
            ? `<form action="${link}/discard-upload" method="post" aria-label="移除暂存文件 ${html(artifact.target)}">${hidden('csrf', csrf)}${hidden('target', artifact.target)}${hidden('expectedRevision', release.revision)}<button type="submit">移除暂存文件</button></form>` : '—',
    ]))}${release.status === 'draft' ? `<section>${obsolete ? `<h2>旧版草稿</h2><p>当前仅支持 DSH ${BRIDGE_RELEASE_DSH}，请另建草稿。</p>` : `<h2>准备发布</h2>${release.product === 'app' && release.validatedAt === null ? `${uploadForm(release, 'apk', csrf)}${uploadForm(release, 'manifest', csrf)}` : ''}${expired && release.product === 'app' ? `<p>请为同一 APK 和下载文件名重新签署清单，然后在此处上传。</p>${uploadForm(release, 'manifest', csrf)}` : ''}
    ${release.product === 'bridge' || release.product === 'bot-runtime' ? `<form action="${link}/register" method="post">${hidden('csrf', csrf)}
      ${label('完整离线签名清单（JSON）', '<textarea name="manifest" maxlength="16000" required></textarea>')}<button type="submit">登记签名制品</button></form>` : ''}
    ${release.product === 'gateway' ? `<form action="${link}/register" method="post" aria-label="登记制品目标">${hidden('csrf', csrf)}
      ${label('目标', input('target', 'required maxlength="64"'))}${label('受控软件包或镜像引用', input('reference', 'required maxlength="300"'))}
      ${label('SHA-256', input('sha256', 'maxlength="64"'))}${label('大小（字节）', input('sizeBytes', 'type="number" min="1"'))}
      <button type="submit">登记制品目标</button></form>` : ''}
    <form action="${link}/validate" method="post">${hidden('csrf', csrf)}<button type="submit">校验制品</button></form>`}
    <details class="danger-fold"><summary>废弃整个草稿</summary><form action="${link}/discard-draft" method="post">${hidden('csrf', csrf)}${hidden('expectedRevision', release.revision)}
    <p>移除此草稿的全部制品，释放无其他引用的暂存文件。</p><button type="submit">确认废弃整个草稿</button></form></details></section>` : ''}
    ${action && !feed.frozen ? (action === 'withdraw'
        ? `<details class="danger-fold"><summary>撤回版本</summary><div class="confirm"><p>撤回后客户端将停止获取该版本分发。</p>${operationForm({ operationId: platformId('op_'), releaseId: release.releaseId,
            expectedRevision: release.revision, expectedFeedRevision: feed.revision, action }, csrf, '确认撤回版本')}</div></details>`
        : operationForm({ operationId: platformId('op_'), releaseId: release.releaseId,
            expectedRevision: release.revision, expectedFeedRevision: feed.revision, action }, csrf, '发布版本')) : ''}`;
}
function operationView(operation, csrf) {
    const { operationId, releaseId, phase, actor, createdAt, finishedAt, previousFeedDigest, targetFeedDigest, error, action, expectedRevision, expectedFeedRevision } = operation;
    const pending = ['prepared', 'materialized', 'activated', 'unknown'].includes(phase);
    return `<p><a href="${releaseLink(releaseId)}">发布详情</a> · <a href="${operationLink(operationId)}">刷新操作状态</a></p>
  <dl><dt>操作 ID</dt><dd><code>${html(operationId)}</code></dd><dt>操作</dt><dd>${releaseActions[action]}</dd><dt>阶段</dt><dd>${releasePhases[phase]}${phase === 'reconciled' ? ' · 已生效' : ''}</dd>
  <dt>操作者</dt><dd><code>${html(actor)}</code></dd><dt>提交时间</dt><dd>${time(createdAt)}</dd><dt>完成时间</dt><dd>${time(finishedAt)}</dd>
  <dt>变更前摘要</dt><dd><code>${html(previousFeedDigest ?? '无文件')}</code></dd><dt>目标摘要</dt><dd><code>${html(targetFeedDigest)}</code></dd>
  <dt>记录结果</dt><dd>${html(error ?? '—')}</dd></dl>${pending ? `<p>新建操作前请核对实际分发状态。恢复时请使用原操作 ID。</p>${operationForm({ operationId, releaseId, action, expectedRevision, expectedFeedRevision }, csrf, '核对并恢复原操作')}` : ''}`;
}
function upgrade(item, live, frozen, now) {
    if (item.product === 'dsh')
        return '仅记录版本';
    if (item.product !== 'app')
        return '仅展示库存';
    if (frozen)
        return '需核对分发源';
    if (!live)
        return '暂无已发布的推荐版本';
    if (live.expiresAt !== null && live.expiresAt <= now)
        return '签名更新清单已过期';
    if (!item.version)
        return '已安装版本未知';
    const compare = item.product === 'app' && live.versionCode !== null && item.versionCode !== null
        ? live.versionCode - item.versionCode : compareVersion(item.version, live.version);
    if (compare === null)
        return '请在升级前核实版本';
    if (compare <= 0)
        return '暂无更新版本';
    return '请在 App 中检查更新';
}
function inventoryTable(inventory, filters, snapshot, actorIsAdmin, csrf, now, instanceReports = []) {
    const { items, nextCursor } = inventory.list(filters);
    const path = actorIsAdmin ? '/console/versions' : '/me/versions';
    const feeds = snapshot?.feeds ?? [];
    const live = (product) => {
        const feed = feeds.find(candidate => candidate.product === product);
        return feed && !feed.frozen ? snapshot?.releases.find(release => release.releaseId === feed.releaseId
            && release.status === 'published' && !unsupportedBridge(release)) : undefined;
    };
    const latest = actorIsAdmin ? products.map(product => {
        const release = live(product);
        const guidance = release ? `${release.compatibility.protocol}${release.compatibility.dsh ? ` · DSH ${release.compatibility.dsh}` : ''}` : '—';
        return [productName(product), release ? `<a href="${releaseLink(release.releaseId)}">${html(release.version)}</a>` : '—', html(guidance)];
    }) : [];
    const rows = [...items, ...instanceReports].map(item => {
        const release = live(item.product);
        const id = item.nodeId ?? item.hostId ?? item.registrationId ?? item.deviceId ?? 'Gateway 运行实例';
        const freshness = item.status === 'never' ? '从未上报' : item.status === 'offline' ? '上报已过期' : '已上报';
        const contact = item.hostContact === 'online' ? '主机在线' : item.hostContact === 'offline' ? '主机离线'
            : item.hostContact === 'unobserved' ? 'Gateway 启动后尚未联系' : '—';
        return [productName(item.product), `<code>${html(id)}</code>${actorIsAdmin && item.accountId ? `<br><code>${html(item.accountId)}</code>` : ''}`,
            html(item.version === null ? '—' : `${item.version}${item.versionCode === null ? '' : ` (${item.versionCode})`}`), time(item.lastReportedAt),
            freshness, time(item.lastSeenAt), contact, html(release?.version ?? '—'), upgrade(item, release, feeds.some(feed => feed.product === item.product && feed.frozen), now)];
    });
    const query = ['product', 'hostId', 'nodeId', 'accountId', 'registrationId', 'deviceId'];
    const select = `<select name="product"><option value="">全部</option>${products.map(product => `<option value="${product}"${filters.product === product ? ' selected' : ''}>${productName(product)}</option>`).join('')}</select>`;
    return `${actorIsAdmin ? table('当前分发版本', ['产品', '版本', '声明的兼容性'], latest) : ''}
    ${actorIsAdmin ? `<form action="${path}" method="post" aria-label="筛选已安装版本">${hidden('csrf', csrf)}${label('产品', select)}
    ${label('主机 ID', input('hostId', '', filters.hostId))}${label('Bot 节点 ID', input('nodeId', '', filters.nodeId))}${label('账号 ID', input('accountId', '', filters.accountId))}
    ${label('手机登记 ID', input('registrationId', '', filters.registrationId))}${label('手机设备 ID', input('deviceId', '', filters.deviceId))}
    <button type="submit">筛选版本</button></form>` : ''}
    ${table('已安装版本上报', ['产品', '标识', '最近上报版本', '最近上报时间（UTC）', '上报状态', '最近联系时间（UTC）', '当前联系状态', '已发布版本', '升级说明'], rows)}
    ${nextCursor ? `<form action="${path}" method="post" aria-label="更多已安装版本">${hidden('csrf', csrf)}${hidden('cursor', nextCursor)}${actorIsAdmin ? query.map(key => hidden(key, filters[key])).join('') : ''}<button type="submit">下一页</button></form>` : ''}`;
}
export class PlatformReleaseWeb {
    store;
    auth;
    control;
    versions;
    releases;
    constructor(store, auth, control, versions, releases) {
        this.store = store;
        this.auth = auth;
        this.control = control;
        this.versions = versions;
        this.releases = releases;
    }
    async handle(req, res, path) {
        const inventory = path === '/console/versions' || path === '/me/versions';
        if (!inventory && path !== ROOT && !path.startsWith(`${ROOT}/`))
            return false;
        const admin = path !== '/me/versions';
        const session = platformWebSession(req);
        requirePlatform(session && header(req, 'authorization') === undefined, 'auth/invalid');
        const principal = this.auth.webPrincipal(session.token);
        requirePlatform(principal, 'auth/invalid');
        if (admin)
            requirePlatform(principal.account.role === 'admin', 'permission/denied');
        const actor = principal.account.accountId;
        const authorize = () => {
            const current = this.auth.webPrincipal(session.token, false);
            requirePlatform(current?.account.role === 'admin' && current.account.accountId === actor, 'permission/denied');
        };
        const { csrf } = session;
        const currentRoute = inventory ? path : ROOT;
        const render = (title, content, options = {}) => {
            let script = '';
            if (options.upload) {
                const nonce = randomBytes(18).toString('base64');
                res.setHeader('Content-Security-Policy', `default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; img-src 'self'; style-src ${CONSOLE_STYLE_SOURCE}; script-src 'nonce-${nonce}'; connect-src 'self'; require-trusted-types-for 'script'`);
                script = `<script nonce="${nonce}">${UPLOAD_SCRIPT}</script>`;
            }
            htmlResponse(res, options.status ?? 200, consolePage(title, content, { principal, csrf }, currentRoute, script));
        };
        const detail = RELEASE_DETAIL.exec(path);
        const operationPath = OPERATION_DETAIL.exec(path);
        const upload = detail?.[2] === 'apk' || detail?.[2] === 'manifest' ? detail[2] : null;
        let operationId;
        try {
            requirePlatform(req.method === 'GET' || req.method === 'POST');
            if (req.method === 'GET')
                emptyBody(req);
            else
                requirePlatform(header(req, 'origin') === this.store.origin, 'permission/denied');
            if (!inventory && !this.releases)
                throw new PlatformHttpError('resource/not-found');
            if (req.method === 'POST' && upload && detail) {
                checkCsrf(csrf, header(req, 'x-csrf-token'));
                await this.releases.upload(detail[1], upload, req, actor, authorize);
                jsonResponse(res, 200, { stored: true });
                return true;
            }
            const form = req.method === 'POST' ? await formBody(req) : null;
            if (form)
                checkCsrf(csrf, form.csrf);
            if (inventory) {
                const filters = {};
                if (form) {
                    fields(form, admin ? ['product', 'hostId', 'nodeId', 'accountId', 'registrationId', 'deviceId', 'cursor'] : ['cursor']);
                    requirePlatform(!form.product || products.includes(form.product));
                    if (form.product)
                        filters.product = form.product;
                    for (const key of ['hostId', 'nodeId', 'accountId', 'registrationId', 'deviceId', 'cursor'])
                        if (form[key])
                            filters[key] = form[key];
                }
                if (!admin)
                    filters.accountId = actor;
                const current = this.auth.webPrincipal(session.token, false);
                requirePlatform(current?.account.accountId === actor && (!admin || current.account.role === 'admin'), 'permission/denied');
                const instances = admin || filters.cursor ? [] : this.control.consoleHosts(actor, Date.now())
                    .filter(host => this.control.consoleHostAccess(actor, host).members.some(member => member.desired === 'enabled'))
                    .flatMap(({ host }) => ['bridge', 'dsh'].flatMap(product => this.versions.list({ product, hostId: host.hostId, limit: 1 }).items));
                render(admin ? '版本清单' : '我的版本', inventoryTable(this.versions, filters, this.releases?.list(), admin, csrf, this.store.trustedNow(), instances));
                return true;
            }
            const releases = this.releases;
            if (form) {
                authorize();
                if (path === `${ROOT}/draft`) {
                    fields(form, ['product', 'version', 'versionCode', 'protocol', 'capabilities', 'dsh', 'minDatabaseVersion', 'instructions', 'artifacts']);
                    let artifacts;
                    try {
                        artifacts = form.artifacts?.trim() ? JSON.parse(form.artifacts) : undefined;
                    }
                    catch {
                        throw new PlatformReleaseError('release/artifact-list-invalid', 400);
                    }
                    const release = releases.createDraft({ product: form.product, version: form.version,
                        ...(form.versionCode ? { versionCode: number(form.versionCode) } : {}),
                        compatibility: { protocol: form.protocol, ...(form.dsh ? { dsh: form.dsh } : {}),
                            ...(form.minDatabaseVersion ? { minDatabaseVersion: number(form.minDatabaseVersion) } : {}),
                            ...(form.capabilities || form.product === 'bot-runtime' ? { capabilities: (form.capabilities ?? '').split(',').map(value => value.trim()).filter(Boolean) } : {}) },
                        ...(form.instructions?.trim() ? { upgradeInstructions: form.instructions } : {}),
                        ...(artifacts === undefined ? {} : { artifacts }) }, actor, authorize);
                    redirect(res, releaseLink(release.releaseId));
                }
                else if (detail?.[2] === 'register') {
                    fields(form, ['target', 'reference', 'sha256', 'sizeBytes', 'manifest']);
                    const release = releases.getRelease(detail[1]);
                    let manifest;
                    if (form.manifest) {
                        try {
                            manifest = JSON.parse(form.manifest);
                        }
                        catch {
                            throw new PlatformReleaseError('release/manifest-invalid', 400);
                        }
                    }
                    releases.registerArtifact(release.releaseId, { target: form.target ?? manifest?.target, reference: form.reference ?? manifest?.reference,
                        kind: release.product === 'bridge' ? 'package' : 'image', ...(form.manifest ? { manifest } : {}),
                        sha256: form.sha256 || manifest?.sha256, sizeBytes: form.sizeBytes ? number(form.sizeBytes) : manifest?.sizeBytes }, actor, authorize);
                    redirect(res, releaseLink(release.releaseId));
                }
                else if (detail?.[2] === 'discard-draft') {
                    fields(form, ['expectedRevision']);
                    releases.discardDraft(detail[1], number(form.expectedRevision), actor, authorize);
                    redirect(res, ROOT);
                }
                else if (detail?.[2] === 'discard-upload') {
                    fields(form, ['target', 'expectedRevision']);
                    releases.discardStagedUpload(detail[1], form.target ?? '', number(form.expectedRevision), actor, authorize);
                    redirect(res, releaseLink(detail[1]));
                }
                else if (detail?.[2] === 'validate') {
                    fields(form, []);
                    await releases.validate(detail[1], actor, authorize);
                    redirect(res, releaseLink(detail[1]));
                }
                else if (path === `${RESULT}/lookup`) {
                    fields(form, ['operationId']);
                    requirePlatform(releaseIdIsValid(form.operationId));
                    redirect(res, operationLink(form.operationId));
                }
                else if (path === RESULT) {
                    fields(form, ['operationId', 'releaseId', 'action', 'expectedRevision', 'expectedFeedRevision']);
                    requirePlatform(releaseIdIsValid(form.operationId));
                    operationId = form.operationId;
                    releases.operate({ operationId, releaseId: form.releaseId, action: form.action,
                        expectedRevision: number(form.expectedRevision), expectedFeedRevision: number(form.expectedFeedRevision) }, actor, authorize);
                    redirect(res, operationLink(operationId));
                }
                else
                    throw new PlatformHttpError('resource/not-found');
                return true;
            }
            const snapshot = releases.list();
            if (path === ROOT)
                render('发布目录', catalogView(csrf, snapshot));
            else if (detail && !detail[2]) {
                const release = snapshot.releases.find(row => row.releaseId === detail[1]);
                requirePlatform(release, 'resource/not-found');
                const feed = snapshot.feeds.find(row => row.product === release.product);
                const status = release.product === 'app' && release.publishedAt !== null
                    ? { available: 'APK 对象摘要已核实', archived: '历史 APK 已归档，保留签名清单与准入证据',
                        missing: 'APK 对象意外缺失', invalid: 'APK 对象损坏或不可读' }[releases.apkObjectStatus(release.releaseId)] : null;
                render(`${productName(release.product)} ${html(release.version)}`, (status ? `<p>${status}</p>` : '') + releaseView(release, feed, csrf, this.store.trustedNow()), { upload: release.product === 'app' && release.status === 'draft' });
            }
            else if (operationPath) {
                const operation = snapshot.operations.find(row => row.operationId === operationPath[1]);
                requirePlatform(operation, 'resource/not-found');
                render('发布操作', operationView(operation, csrf));
            }
            else
                throw new PlatformHttpError('resource/not-found');
            return true;
        }
        catch (error) {
            if (!(error instanceof PlatformHttpError || error instanceof PlatformReleaseError))
                throw error;
            if (!req.complete)
                res.setHeader('Connection', 'close');
            if (upload)
                jsonResponse(res, error.status, { error: error.code });
            else {
                const back = operationId ? `<p><a href="${operationLink(operationId)}">查看原操作 <code>${html(operationId)}</code></a></p>` : '';
                const refresh = error.status === 409 ? '<p>请核对当前修订号与状态后再提交。</p>' : '';
                const friendly = releaseErrorLabels[error.code];
                const summary = friendly ? `${html(friendly)}（<code>${html(error.code)}</code>）` : `<code>${html(error.code)}</code>`;
                render('请求未完成', `<p class="error" role="alert" tabindex="-1" autofocus>${summary}</p>${refresh}${back}
          <p><a href="${inventory ? path : detail ? releaseLink(detail[1]) : ROOT}">返回详情</a></p>`, { status: error.status });
            }
            return true;
        }
    }
}
