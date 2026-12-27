import { randomBytes } from 'node:crypto';
import { BRIDGE_RELEASE_DSH } from '@dsh-mobile/protocol';
import { PlatformHttpError, platformId, requirePlatform } from "./platform-common.js";
import { checkCsrf, emptyBody, formBody, header, htmlResponse, jsonResponse } from "./platform-http-wire.js";
import { compareVersion, MAX_MANIFEST_BYTES, PlatformReleaseError, RELEASE_PRODUCTS, releaseIdIsValid } from "./platform-release-contract.js";
import { platformWebSession } from "./platform-web.js";
import { code, consoleTable as table, copyButton, escape as html, page as consolePage, rows, time as showTime } from "./platform-console.js";
import { CONSOLE_STYLE_SOURCE } from "./platform-console-style.js";
import { MAX_ARTIFACT_BYTES } from "./updates.js";
const ROOT = '/console/releases';
const RELEASE_DETAIL = /^\/console\/releases\/items\/([A-Za-z0-9_-]{1,128})(?:\/(apk|manifest|validate|register|discard-upload|discard-draft))?$/;
const OPERATION_DETAIL = /^\/console\/releases\/operations\/([A-Za-z0-9_-]{1,128})$/;
const RESULT = `${ROOT}/operations`;
const UPLOAD_SCRIPT = `document.querySelectorAll('[data-upload]').forEach(form => {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('button');
    const status = form.querySelector('[role=status]');
    if (button.disabled) return;
    const file = form.elements.file.files[0];
    if (!file || !file.size || file.size > Number(form.dataset.upload)) {
      status.textContent = '文件为空或超过大小限制，请重新选择。';
      return;
    }
    button.disabled = true;
    status.textContent = '正在上传…';
    try {
      const result = await fetch(form.action, { method: 'POST', body: file,
        headers: { 'Content-Type': 'application/octet-stream', 'X-CSRF-Token': form.elements.csrf.value }, redirect: 'error' });
      const body = await result.json();
      if (result.ok && body.stored === true) { window.location.reload(); return; }
      if (result.ok || result.status >= 500) throw new Error();
      status.textContent = '上传被拒绝（' + (body.error || result.status) + '）。请核对当前修订、大小和文件内容。';
      button.disabled = false;
    } catch { status.textContent = '未收到可靠上传回执。请刷新核对当前修订及文件摘要，避免重复提交。'; }
  });
});`;
const releaseActions = { publish: '发布', withdraw: '撤回' };
const releasePhases = { prepared: '准备就绪', materialized: '制品已生成，待切换', activated: '已激活，待对账', reconciled: '已核对', failed: '失败', unknown: '结果未知' };
const products = [...RELEASE_PRODUCTS, 'dsh'];
const time = (value) => showTime(value, '—', true);
const hidden = (name, value) => `<input type="hidden" name="${name}" value="${html(String(value ?? ''))}">`;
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
    'release/artifact-list-invalid': '制品 JSON 无法解析，请核对数组格式和镜像引用。',
    'release/invalid-draft': '请核对产品及三段整数版本号。',
    'release/compatibility-required': '请核对协议、有序能力和所选产品的兼容声明。',
    'release/upgrade-instructions-required': '请填写已测试组合与手动升级步骤。',
    'release/version-exists': '该产品的版本号已存在，请从目录核对已有记录。',
    'release/version-code-not-newer': 'Android versionCode 必须高于历史发布最高构建号，包含已撤回版本。',
    'release/invalid-version-code': '仅 App 需要 Android versionCode，须为 1 到 2100000000 的整数。',
    'release/invalid-artifact': '请核对目标、受控引用、制品类型、摘要和字节数。',
    'release/target-exists': '该目标已存在，请核对原记录及摘要。',
    'release/not-validated-draft': '请先上传或登记制品，校验通过后再发布。',
    'release/artifacts-required': '尚未备齐制品。App 需要同时暂存 APK 和离线清单。',
    'release/apk-verifier-unconfigured': '请运维核实 APK 验签器和预期证书配置。',
    'release/apk-admission-required': '未通过当前 APK 签名准入，请重新核对并校验。',
    'release/manifest-artifact-mismatch': '请核对 APK 文件名、字节数及摘要。',
    'release/manifest-version-mismatch': '签名清单版本或构建号与草稿不符。',
    'release/manifest-invalid': '签名清单格式无效，请核实离线签名原件。',
    'release/offline-manifest-unconfigured': '未配置离线发布公钥，请联系运维。',
    'release/offline-manifest-invalid': '离线签名或声明不符，请核对原件、引用及能力顺序。',
    'release/offline-manifest-expired': '离线清单已过期，请重新签署并登记有效目标。',
    'release/feed-frozen': '该产品分发源已冻结。保留账本、文件和审计，交运维核查。',
    'release/operation-pending': '同一产品已有在途操作，请查询原发布回执。',
    'release/operation-conflict': '原操作的身份、动作、目标或修订不符。请核对原回执。',
    'release/unknown': '暂时无法确认，请先按原操作 ID 查账。已入账的结果未知只能由运维核查，禁止重发。',
    'release/manifest-expired': '离线签名清单已过期，请重新签署并上传新的清单文件。',
};
const highWater = (snapshot) => snapshot.releases.reduce((max, r) => r.product === 'app' && r.publishedAt !== null
    ? Math.max(max, r.versionCode ?? 0) : max, 0);
const inProgress = (op) => ['prepared', 'materialized', 'activated'].includes(op.phase);
const held = (snapshot, product) => snapshot.operations.find(op => op.product === product && (inProgress(op) || op.phase === 'unknown'));
const receipt = (id) => `<a href="${operationLink(id)}">${code(id)}</a>`;
const releaseName = (release) => `${productName(release.product)} ${release.version}`;
const unsupportedBridge = (release) => release.product === 'bridge' && release.compatibility.dsh !== BRIDGE_RELEASE_DSH;
const identity = (actor) => `${actor === 'service:app-release-key' ? '自动发布服务 ' : ''}${code(actor)}`;
function state(release, feed, now) {
    if (release.status === 'withdrawn')
        return '已撤回';
    const published = release.releaseId === feed.releaseId ? '当前发布' : '历史发布';
    if (unsupportedBridge(release))
        return `${release.status === 'draft' ? '草稿' : published} · 宿主不兼容，仅供查证`;
    if (release.status === 'published')
        return published;
    if (release.expiresAt !== null && release.expiresAt <= now)
        return '草稿 · 清单过期';
    return release.validatedAt === null ? '草稿 · 待校验' : '已校验草稿';
}
function draftForm(csrf, snapshot) {
    const enabled = (product) => !snapshot.feeds.some(f => f.product === product && f.frozen) && !held(snapshot, product);
    if (!RELEASE_PRODUCTS.some(enabled))
        return '<p role="alert">所有分发源均待核查，暂不能创建草稿。</p>';
    return `<details class="fold" id="create-draft" data-drawer><summary id="draft-heading">创建草稿</summary><form action="${ROOT}/draft" method="post" aria-labelledby="draft-heading" data-release-draft-form>${hidden('csrf', csrf)}
    <p>按产品分别登记。创建草稿后，在详情页准备制品并校验。</p>
    ${label('产品', `<select name="product">${RELEASE_PRODUCTS.map(product => {
        const blocked = !enabled(product);
        return `<option value="${product}"${blocked ? ' disabled' : ''}>${productName(product)}${blocked ? ' · 请先核对分发源' : ''}</option>`;
    }).join('')}</select>`)}
    ${label('版本号（主版本.次版本.修订号）', input('version', 'required maxlength="64" placeholder="例如 0.7.2"'))}
    <div data-for-product="app">${label('Android versionCode（仅 App）', input('versionCode', 'type="number" min="1" max="2100000000"'))}<small>发布时必须超过历史最高构建号 ${highWater(snapshot) || '（暂无发布）'}，包含已撤回版本。</small></div>
    ${label('声明支持的协议', input('protocol', 'required maxlength="128" placeholder="例如 mobile/v3"'))}
    ${label('声明的能力（使用逗号分隔，顺序与清单一致）', input('capabilities', 'maxlength="3200"'))}
    <div data-for-product="bridge">${label('Bridge 包的 engines.dsh', input('dsh', `maxlength="256" placeholder="${BRIDGE_RELEASE_DSH}"`))}</div>
    <div data-for-product="bot-runtime">${label('最低数据库版本', input('minDatabaseVersion', 'type="number" min="1"'))}</div>
    <div data-for-product="bridge,bot-runtime,gateway">${label('已测试的组合与手动升级步骤（非 App 必填）', '<textarea name="instructions" maxlength="4000"></textarea>')}</div>
    <p data-for-product="bridge,bot-runtime">在详情页粘贴完整离线签名清单，逐个登记目标。平台只保存引用和清单。能力顺序须与签名原件一致。</p>
    <p data-for-product="bridge">DSH 仅支持 ${BRIDGE_RELEASE_DSH}。能力栏留空兼容清单中省略能力或空数组，签名后请勿改写。</p>
    <p data-for-product="bot-runtime">最低数据库版本须为正整数。单节点升级要求候选只有一个镜像目标。</p>
    <div data-for-product="gateway" class="artifact-builder">
      <strong>快捷登记首个 Gateway 镜像（选填）</strong><p>仅登记元数据。原始数组非空时优先采用数组，忽略快捷项。</p>
      <label>目标平台（target）<input type="text" data-art-target maxlength="64" placeholder="例如 linux-amd64"></label>
      <label>固定摘要镜像引用（reference）<input type="text" data-art-ref maxlength="300" placeholder="ghcr.io/nomit8088/dsh-gateway@sha256:..."></label>
      <details><summary>或直接编辑原始制品 JSON 数组</summary>
        ${label('Gateway 镜像（JSON 数组，每个目标一个对象）', '<textarea name="artifacts" maxlength="16000" aria-describedby="artifact-example"></textarea>')}
        <p id="artifact-example">每个对象包含 target、kind 和 reference。kind 固定为 image，reference 使用受控仓库及完整 SHA-256 引用。</p>
      </details>
    </div>
    <button type="submit" class="button-primary">创建草稿</button></form></details>`;
}
function recordLink(release, id) {
    if (!id)
        return '无当前发布';
    if (!release)
        return `目录中无此记录 ${code(id)}`;
    return `<a href="${releaseLink(id)}">${html(releaseName(release))}</a><small>${code(id)}</small>`;
}
function liveDigest(digest) {
    if (digest === 'unreadable')
        return '暂不可读，请刷新核对';
    if (digest === 'invalid')
        return '分发标记无效，请运维核查';
    return code(digest ?? '无文件');
}
function catalogView(csrf, snapshot, catalog, now) {
    const feeds = table('分发源', ['产品', '当前分发版本', '源修订', '写入状态', '当前摘要'], snapshot.feeds.map(feed => {
        const current = snapshot.releases.find(r => r.releaseId === feed.releaseId);
        const pending = held(snapshot, feed.product);
        const actual = catalog.consoleLiveDigest(feed.product);
        const issue = feed.frozen ? '已冻结，请运维核查' : pending ? '等待对账' : actual === 'unreadable' ? '暂不可读' : actual !== feed.digest ? '实际摘要与账本不一致' : '';
        const recent = pending ?? snapshot.operations.find(op => op.product === feed.product);
        return [productName(feed.product), recordLink(current, feed.releaseId), String(feed.revision),
            issue ? `<span class="pill ${pending && !feed.frozen ? 'pending' : 'off'}">${issue}</span>` : '<span class="pill active">就绪</span>',
            `<details data-drawer="${productName(feed.product)} 分发源"><summary>核对分发源 ${code(feed.digest ? feed.digest.slice(0, 12) + '…' : '无文件')}</summary>
        ${rows([['当前指针', recordLink(current, feed.releaseId)], ['源修订', String(feed.revision)], ['账本摘要', code(feed.digest ?? '无文件')],
                ['实际 live 摘要', liveDigest(actual)], ['最近操作', recent ? receipt(recent.operationId) : '暂无记录']])}
        <p>${issue ? '请保留现场，按原操作 ID 对照账本及实际文件。仅此产品受影响。' : '指针决定分发内容。设备安装状态须另行核实。'}</p></details>`];
    }));
    return `<div class="actions"><a href="/console/upgrades">升级中心</a><a href="${RESULT}">查询原操作</a></div>${draftForm(csrf, snapshot)}${feeds}
    <div data-page-size="50">${table('发布目录', ['产品与版本', '状态', '修订号', '校验时间', '发布 / 撤回', '操作'], snapshot.releases.map(release => [
        recordLink(release, release.releaseId), state(release, snapshot.feeds.find(feed => feed.product === release.product), now),
        String(release.revision), time(release.validatedAt), `${time(release.publishedAt)}${release.withdrawnAt === null ? '' : `<small>撤回 ${time(release.withdrawnAt)}</small>`}`,
        `<a href="${releaseLink(release.releaseId)}">${release.status === 'draft' ? '准备发布' : '查看详情'}</a>`,
    ]), '暂无发布记录。', '筛选产品、版本或发布 ID')}</div>`;
}
function receiptsView(csrf, snapshot) {
    const releases = new Map(snapshot.releases.map(r => [r.releaseId, r]));
    return `<section id="release-receipts"><h2 id="lookup-heading">查询原发布操作</h2>
    <p>输入发布或撤回操作 ID。控制与资源请查<a href="/console/operations">操作记录</a>，Bot 升级请查<a href="/console/upgrades#upgrade-history">升级记录</a>。</p>
    <form action="${RESULT}/lookup" method="post" aria-labelledby="lookup-heading">${hidden('csrf', csrf)}
    ${label('操作 ID', input('operationId', 'required maxlength="128" spellcheck="false"'))}<button type="submit">查询原操作</button></form></section>
    <div data-page-size="50">${table('发布操作历史', ['操作 ID', '产品与版本', '动作', '阶段', '操作者', '提交 / 完成'], snapshot.operations.map(op => [
        receipt(op.operationId), recordLink(releases.get(op.releaseId), op.releaseId), releaseActions[op.action], releasePhases[op.phase],
        identity(op.actor), `${time(op.createdAt)}<small>完成 ${time(op.finishedAt)}</small>`,
    ]), '暂无发布或撤回记录。', '筛选发布与撤回记录')}</div>`;
}
function uploadForm(release, kind, csrf) {
    const action = `${releaseLink(release.releaseId)}/${kind}`;
    const title = kind === 'apk' ? 'APK' : '离线签名清单';
    return `<form action="${action}" method="post" enctype="multipart/form-data" data-upload="${kind === 'apk' ? MAX_ARTIFACT_BYTES : MAX_MANIFEST_BYTES}" aria-label="上传 ${title}">${hidden('csrf', csrf)}
    ${label(`${title} · 最大 ${kind === 'apk' ? `${MAX_ARTIFACT_BYTES / 1048576} MiB` : `${MAX_MANIFEST_BYTES / 1024} KiB`}`, `<input type="file" name="file"${kind === 'apk' ? ' accept=".apk"' : ''} required>`)}
    <button type="submit">上传 ${title}</button><p role="status" aria-live="polite"></p></form>`;
}
function operationForm(intent, csrf, text, impact) {
    return `<form action="${RESULT}" method="post" aria-label="${text}" data-confirm="${html(impact)} 操作 ID ${html(intent.operationId)}">${hidden('csrf', csrf)}
    ${Object.entries(intent).map(([key, value]) => hidden(key, value)).join('')}
    <p>操作 ID ${receipt(intent.operationId)} ${copyButton(intent.operationId)}</p>
    <p>预期发布修订号 ${intent.expectedRevision} · 预期分发源修订号 ${intent.expectedFeedRevision}</p>
    <button type="submit" class="${intent.action === 'withdraw' ? 'danger' : 'button-primary'}">${text}</button></form>`;
}
function releaseView(release, snapshot, csrf, now) {
    const link = releaseLink(release.releaseId);
    const feed = snapshot.feeds.find(f => f.product === release.product);
    const current = snapshot.releases.find(r => r.releaseId === feed.releaseId);
    const pending = held(snapshot, release.product);
    const recent = snapshot.operations.find(op => op.releaseId === release.releaseId);
    const locked = feed.frozen || !!pending;
    const app = release.product === 'app';
    const gateway = release.product === 'gateway';
    const ceiling = app ? highWater(snapshot) : 0;
    const regression = app && (release.versionCode ?? 0) <= ceiling;
    const expired = release.expiresAt !== null && release.expiresAt <= now;
    const draft = release.status === 'draft';
    const writable = draft && !locked;
    const title = `${releaseName(release)} · ${release.releaseId} · 修订 ${release.revision}`;
    const active = recordLink(current, feed.releaseId);
    const block = locked ? `<p role="alert">${feed.frozen || pending?.phase === 'unknown' ? '本产品分发源已冻结。保留文件、账本和审计，交运维核查。' : '同一产品有在途操作，请先查原发布回执。'} ${pending ? receipt(pending.operationId) : ''}</p>` : '';
    const header = `<div class="actions"><a href="${ROOT}">返回发布目录</a><a href="${link}">刷新详情</a><a href="/console/audit/${release.releaseId}">查看审计事件</a>
    ${recent ? `最近回执 ${receipt(recent.operationId)}` : ''}</div>${block}
    <div class="detail-grid"><section><h2>所选记录</h2>${rows([
        ['产品与版本', html(releaseName(release))], ['发布 ID', code(release.releaseId)], ['状态与修订号', `${state(release, feed, now)} · ${release.revision}`],
        ['当前分发', active], ['分发源修订号', String(feed.revision)], ['上次校验', time(release.validatedAt)], ['签名清单有效期至', time(release.expiresAt)],
    ])}</section><section><h2>兼容性与升级说明</h2>${rows([
        ['声明的协议与能力', `${html(release.compatibility.protocol)} · ${html(release.compatibility.capabilities?.join('、') || '无')}`],
        app ? ['Android versionCode', `${release.versionCode} · 历史发布最高 ${ceiling || '暂无'}`]
            : release.product === 'bridge' ? ['engines.dsh', html(release.compatibility.dsh ?? '未知')]
                : gateway ? ['登记范围', '仅元数据，不部署 Gateway'] : ['最低数据库版本', String(release.compatibility.minDatabaseVersion ?? '未知')],
        ['已测试的组合与升级说明', html(release.upgradeInstructions ?? '—')],
    ])}</section></div>`;
    const artifacts = table('制品与摘要', ['目标', '类型', '引用', 'SHA-256', '字节数', '操作'], release.artifacts.map(artifact => [
        html(artifact.target), artifact.kind, code(artifact.reference), code(artifact.sha256), String(artifact.sizeBytes ?? '—'),
        app && writable && release.validatedAt === null
            ? `<form action="${link}/discard-upload" method="post" aria-label="移除暂存文件 ${html(artifact.target)}" data-confirm="仅移除 ${html(title)} 的 ${html(artifact.target)}，SHA-256 ${html(artifact.sha256)}。其他引用保留。">${hidden('csrf', csrf)}${hidden('target', artifact.target)}${hidden('expectedRevision', release.revision)}<button type="submit">移除暂存文件</button></form>` : '—',
    ]), '尚未登记制品。');
    const obsolete = unsupportedBridge(release);
    const prepare = writable ? `<section><h2>${obsolete ? '旧版草稿' : '准备发布'}</h2>
    ${obsolete ? `<p>当前仅支持 DSH ${BRIDGE_RELEASE_DSH}，请另建草稿。</p>` : `
    ${app ? `<p>暂存后请逐一核对摘要。校验将复查清单签名、文件名、APK 字节、构建号和签名证书。</p>
      ${release.validatedAt === null ? `<div class="cards">${uploadForm(release, 'apk', csrf)}${uploadForm(release, 'manifest', csrf)}</div>`
        : expired ? `<p role="alert">请为同一 APK 和下载文件名重新签署清单，然后在此处上传。请核对上表原文件名和摘要。</p>${uploadForm(release, 'manifest', csrf)}` : ''}
      ${regression ? `<p role="alert">构建号必须高于历史最高值 ${ceiling}，当前草稿无法发布。</p>` : ''}`
        : gateway ? `<form action="${link}/register" method="post" aria-label="登记制品目标">${hidden('csrf', csrf)}
        ${label('目标', input('target', 'required maxlength="64"'))}${label('固定摘要的 Gateway 镜像引用', input('reference', 'required maxlength="300"'))}
        ${label('SHA-256（选填）', input('sha256', 'pattern="[0-9a-f]{64}" maxlength="64"'))}${label('大小（字节，选填）', input('sizeBytes', 'type="number" min="1"'))}
        <button type="submit">登记制品目标</button></form>`
            : `<p>逐目标核对离线签名、有效期、引用、声明和摘要。Gateway 不下载包或镜像。${release.product === 'bridge' ? '请在目标主机核实 Git 市场来源。' : '登记多个镜像会阻止单节点预检。'}</p>
        <form action="${link}/register" method="post">${hidden('csrf', csrf)}
        ${label('完整离线签名清单（JSON）', '<textarea name="manifest" maxlength="16000" required></textarea>')}<button type="submit">登记签名制品</button></form>`}
    <form action="${link}/validate" method="post">${hidden('csrf', csrf)}<button type="submit">${release.validatedAt === null ? '校验制品' : '再次校验制品'}</button></form>`}
    <details class="danger-fold" data-drawer><summary>废弃整个草稿</summary><form action="${link}/discard-draft" method="post" data-confirm="确认废弃 ${html(title)} 的全部制品？此操作不可撤销。">${hidden('csrf', csrf)}${hidden('expectedRevision', release.revision)}
      <p>${html(title)} · 全部目标 ${html(release.artifacts.map(a => a.target).join('、') || '无')}</p>
      <p>释放版本号及无其他引用的暂存文件。共享引用、审计和已有操作证据保留。重建后发布 ID 会改变。</p>
      <label><input type="checkbox" required>已核对全部目标</label><button type="submit" class="danger">确认废弃整个草稿</button></form></details></section>` : '';
    const publish = draft && !obsolete && release.validatedAt !== null && !expired && !regression;
    if (locked || (!publish && release.status !== 'published'))
        return header + artifacts + prepare;
    const historical = !publish && feed.releaseId !== release.releaseId;
    const impact = publish ? { app: '更新 App 分发源，请在手机上检查更新。', bridge: '更新候选，仍由本机用户确认市场来源和升级。',
        'bot-runtime': '更新候选，升级仍需单节点预检和密码复核。', gateway: '只登记元数据，运行中的 Gateway 保持原版。' }[release.product]
        : historical ? '仅撤回所选历史版本。当前指针保持不变，分发源修订仍会推进。'
            : `清空当前指针，不会自动切回旧版。${app ? '新下载返回 404，已打开的下载可完成。' : '请另行核查在途操作。'}`;
    const text = publish ? '发布版本' : '确认撤回版本';
    const change = `<details class="${publish ? 'fold' : 'danger-fold'}" data-drawer><summary>${publish ? '发布版本' : historical ? '撤回历史版本' : '撤回当前版本'}</summary>
    ${rows([['所选记录', html(title)], ['当前分发', active], ['变更后', publish ? recordLink(release, release.releaseId) : historical ? active : '无当前发布'], ['有效期至', time(release.expiresAt)]])}
    <p>${impact} 已安装客户端和运行容器保持原状。请保存本次操作 ID，响应丢失时只查原号。</p>
    ${operationForm({ operationId: platformId('op_'), releaseId: release.releaseId, expectedRevision: release.revision,
        expectedFeedRevision: feed.revision, action: publish ? 'publish' : 'withdraw' }, csrf, text, `${text} ${title}。当前分发 ${current ? releaseName(current) : '无'}。${impact}`)}</details>`;
    return header + artifacts + prepare + change;
}
function operationView(operation, csrf, accountId, snapshot, catalog) {
    const { operationId, releaseId, phase, actor, createdAt, finishedAt, previousFeedDigest, targetFeedDigest, error, action, expectedRevision, expectedFeedRevision } = operation;
    const product = operation.product;
    const feed = snapshot.feeds.find(f => f.product === product);
    const release = snapshot.releases.find(r => r.releaseId === releaseId);
    const target = catalog.consoleOperationTarget(operationId);
    const actual = catalog.consoleLiveDigest(product);
    const frozen = phase === 'unknown' || feed.frozen;
    const matching = actor === accountId && release?.revision === expectedRevision && feed.revision === expectedFeedRevision;
    const pending = inProgress(operation);
    const safe = !frozen && pending && matching && feed.digest === previousFeedDigest && (actual === previousFeedDigest || actual === targetFeedDigest);
    const message = frozen ? `<p role="alert">${phase === 'unknown' ? '持久未知。' : ''}${productName(product)} 分发源已冻结，只读核查。保留文件、账本和审计，交运维核查。禁止重发或网页解冻。${product === 'app' ? '新下载可能返回 503。' : ''}</p>`
        : pending ? `<p class="notice">仅原操作者可使用原 ID 和原修订恢复。命中前值且证据完整才能继续，已切换时补结算。${!matching ? '当前身份或修订不符。' : !safe ? '请先核对实际分发摘要。' : ''}</p>`
            : phase === 'failed' ? '<p role="alert">操作失败，请核实原因和当前分发状态。</p>' : '<p class="notice">当次目录操作已对账，实际安装及运行状态需在终端核实。</p>';
    return `<div class="actions"><a href="${RESULT}">返回发布回执</a><a href="${operationLink(operationId)}">刷新操作状态</a><a href="/console/audit/${releaseId}">查看发布审计</a></div>
    ${message}<div class="detail-grid"><section><h2>原操作</h2>${rows([
        ['操作 ID', `${code(operationId)} ${copyButton(operationId)}`], ['操作', `${releaseActions[action]} · ${productName(product)}`],
        ['阶段', `${releasePhases[phase]}${phase === 'reconciled' ? ' · 已生效' : ''} ${code(phase)}`], ['操作者', identity(actor)],
        ['提交 / 完成', `${time(createdAt)} / ${time(finishedAt)}`], ['发布记录', recordLink(release, releaseId)],
        ['预期修订', `发布 ${expectedRevision} · 分发源 ${expectedFeedRevision}`], ['记录结果', code(error ?? '—')],
    ])}</section><section><h2>分发源核查</h2>${rows([
        ['当次目标', recordLink(snapshot.releases.find(r => r.releaseId === target), target)], ['变更前摘要', code(previousFeedDigest ?? '无文件')],
        ['目标摘要', code(targetFeedDigest)], ['当前指针', recordLink(snapshot.releases.find(r => r.releaseId === feed.releaseId), feed.releaseId)],
        ['当前账本摘要', code(feed.digest ?? '无文件')], ['实际 live 摘要', liveDigest(actual)],
    ])}</section></div>${safe ? operationForm({ operationId, releaseId, action, expectedRevision, expectedFeedRevision }, csrf, '核对并恢复原操作', `使用原修订核对并恢复 ${productName(product)} ${releaseActions[action]} ${releaseId}，可能继续切换分发源。`) : ''}`;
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
function inventoryTable(inventory, filters, snapshot, actorIsAdmin, csrf, now, instanceReports, previous) {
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
        const state = product === 'dsh' ? '仅记录版本' : !snapshot ? '目录未启用' : feeds.some(f => f.product === product && f.frozen)
            ? '分发源已冻结' : !release ? '暂无发布' : release.expiresAt !== null && release.expiresAt <= now ? '清单已过期' : '已发布';
        const tab = product === 'bot-runtime' ? 'bot' : product;
        return [productName(product), release ? `<a href="${releaseLink(release.releaseId)}">${html(release.version)}${release.versionCode ? ` (${release.versionCode})` : ''}</a>` : '—',
            html(guidance), state, product === 'dsh' ? '不分发' : `<a href="/console/upgrades#tab-${tab}">查看升级说明</a>`];
    }) : [];
    const reportRows = (records) => records.map(item => {
        const release = live(item.product);
        const id = item.nodeId ?? item.hostId ?? item.registrationId ?? item.deviceId ?? 'Gateway 运行实例';
        const freshness = item.status === 'never' ? '从未上报' : item.status === 'offline' ? '上报已过期' : '已上报';
        const contact = item.hostContact === 'online' ? '主机在线' : item.hostContact === 'offline' ? '主机离线'
            : item.hostContact === 'unobserved' ? 'Gateway 启动后尚未联系' : '—';
        const app = item.product === 'app';
        const device = app && !item.registrationId ? '未关联登记' : app && item.deviceId ? code(item.deviceId) : '';
        return [`${productName(item.product)}<small>${code(id)} ${device}</small>${actorIsAdmin && item.accountId ? `<small>${code(item.accountId)}</small>` : ''}`,
            html(item.version === null ? '未知' : `${item.version}${item.versionCode === null ? '' : ` (${item.versionCode})`}`),
            `${time(item.lastReportedAt)}<small>${freshness}</small>`, `${time(item.lastSeenAt)}<small>${app ? '同上报时间' : contact}</small>`,
            release ? `${html(release.version)}${release.versionCode ? ` (${release.versionCode})` : ''}` : '—',
            upgrade(item, release, feeds.some(feed => feed.product === item.product && feed.frozen), now)];
    });
    const query = ['product', 'hostId', 'nodeId', 'accountId', 'registrationId', 'deviceId'];
    const select = `<select name="product"><option value="">全部</option>${products.map(product => `<option value="${product}"${filters.product === product ? ' selected' : ''}>${productName(product)}</option>`).join('')}</select>`;
    const heads = ['产品与标识', '登记版本', '最近上报', '最近联系', '已发布版本', '升级说明'];
    const pageForm = (text, cursor, history) => `<form action="${path}" method="post">${hidden('csrf', csrf)}${hidden('cursor', cursor)}${hidden('previous', history.join(','))}
    ${actorIsAdmin ? query.map(key => hidden(key, filters[key])).join('') : ''}<button type="submit">${text}</button></form>`;
    const pager = `<div class="actions"><span>本页 ${items.length} 条 · 每页最多 50 条${actorIsAdmin ? '' : '手机记录'}</span>
    ${filters.cursor ? pageForm('上一页', previous.at(-1) ?? '', previous.slice(0, -1)) : ''}
    ${nextCursor ? pageForm('下一页', nextCursor, filters.cursor ? [...previous, filters.cursor].slice(-100) : []) : ''}</div>`;
    return `${actorIsAdmin ? table('当前分发版本', ['产品', '版本', '声明的兼容性', '状态', '升级边界'], latest)
        : '<p class="notice">仅本人可见。电脑按期望启用的成员关系列出，实际授权和连接需另行核实。Bridge 由本机用户确认升级。</p>'}
    <p class="muted">版本登记和最近联系独立更新。手机报告满 24 小时标为过期，仅供参考。优先比较 versionCode，缺少构建号时对照三段版本。${actorIsAdmin ? 'Gateway 时间取自启动。' : '请在实际设备核验安装情况。'}</p>
    ${actorIsAdmin ? `<details class="fold" data-drawer><summary>筛选版本</summary><p>按精确 ID 组合查询。主机条件也会匹配存在对应授权记录的手机。</p><form action="${path}" method="post" aria-label="筛选已安装版本">${hidden('csrf', csrf)}${label('产品', select)}
    ${label('主机 ID', input('hostId', '', filters.hostId))}${label('Bot 节点 ID', input('nodeId', '', filters.nodeId))}${label('账号 ID', input('accountId', '', filters.accountId))}
    ${label('手机登记 ID', input('registrationId', '', filters.registrationId))}${label('手机设备 ID', input('deviceId', '', filters.deviceId))}
    <button type="submit">筛选版本</button></form></details>${query.some(key => filters[key]) ? `<p>已选条件 ${query.flatMap(key => filters[key] ? [code(filters[key])] : []).join(' · ')} <a href="${path}">清除筛选</a></p>` : ''}`
        : filters.cursor ? '<p>本页仅显示手机。<a href="/me/versions">返回首页查看电脑</a></p>'
            : table('本人电脑 · Bridge 与 DSH', heads, reportRows(instanceReports), '暂无可见电脑。', '筛选本人电脑')}
    ${table(actorIsAdmin ? '已安装版本上报' : '本人手机 · App 上报', heads, reportRows(items), '暂无匹配的版本记录。', '搜索本页产品、版本或标识')}
    ${pager}${actorIsAdmin ? '' : '<a href="/me">返回个人中心</a>'}`;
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
        if (req.method === 'GET' && !header(req, 'authorization') && (!session || !this.auth.webPrincipal(session.token, false))) {
            redirect(res, '/login');
            return true;
        }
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
        // Upload and validation can outlive the state shown when the drawer was opened.
        const draftAccess = (product) => () => {
            authorize();
            this.releases.requireConsoleDraftWrite(product);
        };
        const { csrf } = session;
        const currentRoute = inventory ? path : path === RESULT || path.startsWith(`${RESULT}/`) ? RESULT : ROOT;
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
            if (!inventory && !this.releases) {
                if (req.method !== 'GET' || (path !== ROOT && path !== RESULT))
                    throw new PlatformHttpError('resource/not-found');
                render(path === ROOT ? '发布目录' : '发布回执', '<p class="notice">发布目录未启用。仍可<a href="/console/versions">查看版本清单</a>。</p>');
                return true;
            }
            if (req.method === 'POST' && upload && detail) {
                checkCsrf(csrf, header(req, 'x-csrf-token'));
                await this.releases.upload(detail[1], upload, req, actor, draftAccess('app'));
                jsonResponse(res, 200, { stored: true });
                return true;
            }
            const form = req.method === 'POST' ? await formBody(req) : null;
            if (form)
                checkCsrf(csrf, form.csrf);
            if (inventory) {
                const filters = {};
                if (form) {
                    fields(form, admin ? ['product', 'hostId', 'nodeId', 'accountId', 'registrationId', 'deviceId', 'cursor', 'previous'] : ['cursor', 'previous']);
                    requirePlatform(!form.previous || /^[\w-]{1,128}(?:,[\w-]{1,128}){0,99}$/.test(form.previous));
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
                const instances = admin || filters.cursor ? [] : this.control.consoleHosts(actor, this.store.trustedNow())
                    .filter(host => this.control.consoleHostAccess(actor, host).members.some(member => member.desired === 'enabled'))
                    .flatMap(({ host }) => ['bridge', 'dsh'].flatMap(product => this.versions.list({ product, hostId: host.hostId, limit: 1 }).items));
                render(admin ? '版本清单' : '我的版本', inventoryTable(this.versions, filters, this.releases?.list(), admin, csrf, this.store.trustedNow(), instances, form?.previous?.split(',') ?? []));
                return true;
            }
            const releases = this.releases;
            if (form) {
                authorize();
                const draft = detail ? releases.getRelease(detail[1]) : null;
                const authorizeDraft = draft ? draftAccess(draft.product) : draftAccess(form.product);
                if (path === `${ROOT}/draft`) {
                    fields(form, ['product', 'version', 'versionCode', 'protocol', 'capabilities', 'dsh', 'minDatabaseVersion', 'instructions', 'artifacts']);
                    requirePlatform((!form.versionCode || form.product === 'app') && (!form.dsh || form.product === 'bridge')
                        && (!form.minDatabaseVersion || form.product === 'bot-runtime'));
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
                        ...(artifacts === undefined ? {} : { artifacts }) }, actor, authorizeDraft);
                    redirect(res, releaseLink(release.releaseId));
                }
                else if (detail?.[2] === 'register') {
                    fields(form, ['target', 'reference', 'sha256', 'sizeBytes', 'manifest']);
                    const release = draft;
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
                        sha256: form.sha256 || manifest?.sha256, sizeBytes: form.sizeBytes ? number(form.sizeBytes) : manifest?.sizeBytes }, actor, authorizeDraft);
                    redirect(res, releaseLink(release.releaseId));
                }
                else if (detail?.[2] === 'discard-draft') {
                    fields(form, ['expectedRevision']);
                    releases.discardDraft(detail[1], number(form.expectedRevision), actor, authorizeDraft);
                    redirect(res, ROOT);
                }
                else if (detail?.[2] === 'discard-upload') {
                    fields(form, ['target', 'expectedRevision']);
                    releases.discardStagedUpload(detail[1], form.target ?? '', number(form.expectedRevision), actor, authorizeDraft);
                    redirect(res, releaseLink(detail[1]));
                }
                else if (detail?.[2] === 'validate') {
                    fields(form, []);
                    await releases.validate(detail[1], actor, authorizeDraft);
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
                render('发布目录', catalogView(csrf, snapshot, releases, this.store.trustedNow()));
            else if (path === RESULT)
                render('发布回执', receiptsView(csrf, snapshot));
            else if (detail && !detail[2]) {
                const release = snapshot.releases.find(row => row.releaseId === detail[1]);
                requirePlatform(release, 'resource/not-found');
                const status = release.product === 'app' && release.publishedAt !== null
                    ? { available: 'APK 对象摘要已核实', archived: '历史 APK 已归档，保留签名清单与准入证据',
                        missing: 'APK 对象意外缺失', invalid: 'APK 对象损坏或不可读' }[releases.apkObjectStatus(release.releaseId)] : null;
                render(releaseName(release), (status ? `<p>${status}。当前版外默认另保留两版历史 APK，撤回计入保留数。归档无法还原字节。</p>` : '') + releaseView(release, snapshot, csrf, this.store.trustedNow()), { upload: release.product === 'app' && release.status === 'draft' });
            }
            else if (operationPath) {
                const operation = snapshot.operations.find(row => row.operationId === operationPath[1]);
                requirePlatform(operation, 'resource/not-found');
                render('发布操作', operationView(operation, csrf, actor, snapshot, releases));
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
                const friendly = operationPath && error.status === 404 ? '未找到该发布操作。请核对来源和完整 ID，预生成的 ID 可能尚未入账，请勿据此重发。'
                    : releaseErrorLabels[error.code];
                const summary = friendly ? `${html(friendly)}（<code>${html(error.code)}</code>）` : `<code>${html(error.code)}</code>`;
                render('请求未完成', `<p class="error" role="alert" tabindex="-1" autofocus>${summary}</p>${refresh}${back}
          <p><a href="${inventory ? path : detail && error.status !== 404 ? releaseLink(detail[1]) : operationPath ? RESULT : ROOT}">返回${operationPath ? '发布回执' : inventory ? '版本清单' : '发布目录与详情'}</a></p>`, { status: error.status });
            }
            return true;
        }
    }
}
