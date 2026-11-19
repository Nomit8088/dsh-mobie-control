import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PlatformAuth } from './platform-auth.ts';
import type { PlatformControl } from './platform-control.ts';
import { PlatformHttpError, platformId, requirePlatform } from './platform-common.ts';
import { checkCsrf, emptyBody, formBody, header, htmlResponse, jsonResponse } from './platform-http-wire.ts';
import type { PlatformReleaseCatalog } from './platform-release.ts';
import { PlatformReleaseError, RELEASE_PRODUCTS, releaseIdIsValid, type PlatformRelease, type ReleaseFeed,
  type ReleaseOperation, type ReleaseOperationInput, type ReleaseProduct } from './platform-release-contract.ts';
import type { PlatformStore } from './platform-store.ts';
import { platformWebSession } from './platform-web.ts';
import type { PlatformVersionInventory, PlatformVersionInventoryItem, PlatformVersionInventoryQuery,
  PlatformVersionProduct } from './platform-version.ts';

const ROOT = '/console/releases';
const RELEASE_DETAIL = /^\/console\/releases\/items\/([A-Za-z0-9_-]{1,128})(?:\/(apk|manifest|validate|register|discard-upload))?$/;
const OPERATION_DETAIL = /^\/console\/releases\/operations\/([A-Za-z0-9_-]{1,128})$/;
const RESULT = `${ROOT}/operations`;
const STYLE = `:root{color-scheme:light dark;font:100%/1.55 system-ui}body{margin:0 auto;max-width:70rem;padding:1.25rem}nav{display:flex;flex-wrap:wrap;gap:1rem}main{margin-block:1.5rem}section,fieldset{margin-block:1rem;padding:1rem;border:1px solid GrayText;border-radius:.45rem}h1,h2,h3{line-height:1.2}form{max-width:43rem;margin-block:1rem}label{display:block;margin-block:.7rem}input,textarea,select,button{font:inherit;max-width:100%;padding:.45rem}input:not([type=hidden]),textarea,select{display:block;box-sizing:border-box;min-block-size:3rem}textarea{inline-size:100%}button{min-block-size:3rem}:focus-visible{outline:3px solid Highlight;outline-offset:3px}.scroll{overflow:auto;max-block-size:32rem}table{border-collapse:separate;border-spacing:0;width:100%}thead{position:sticky;inset-block-start:0;background:Canvas}th,td{text-align:start;padding:.55rem;border-block-end:1px solid GrayText;vertical-align:top}code,td{overflow-wrap:anywhere}dd{margin-inline-start:1rem;white-space:pre-wrap}.error{border:2px solid;padding:.75rem}`;
const UPLOAD_SCRIPT = `document.querySelectorAll('[data-upload]').forEach(form => {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('button');
    const status = form.querySelector('[role=status]');
    button.disabled = true;
    status.textContent = 'Uploading…';
    try {
      const result = await fetch(form.action, { method: 'POST', body: form.elements.file.files[0],
        headers: { 'Content-Type': 'application/octet-stream', 'X-CSRF-Token': form.elements.csrf.value }, redirect: 'error' });
      if (result.ok) { window.location.reload(); return; }
      const body = await result.json();
      status.textContent = 'Upload rejected: ' + body.error;
    } catch { status.textContent = 'Upload response unavailable. Refresh to check the stored digest, then retry the same file.'; }
    finally { button.disabled = false; }
  });
});`;
const products = [...RELEASE_PRODUCTS, 'dsh'] as const;
const html = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]!));
const time = (value: number | null) => value === null ? '—' : new Date(value).toISOString();
const hidden = (name: string, value: unknown) => `<input type="hidden" name="${name}" value="${html(value)}">`;
const operationLink = (id: string) => `${RESULT}/${id}`;
const releaseLink = (id: string) => `${ROOT}/items/${id}`;
const productName = (product: string) => ({ app: 'App', bridge: 'Bridge', gateway: 'Gateway', dsh: 'DSH' })[product] ?? product;
const number = (value: string | undefined) => {
  requirePlatform(value !== undefined && /^(?:0|[1-9][0-9]*)$/.test(value) && Number.isSafeInteger(Number(value)));
  return Number(value);
};
function fields(form: Record<string, string>, allowed: string[]) {
  requirePlatform(Object.keys(form).every(name => allowed.includes(name) || name === 'csrf'));
}
function redirect(res: ServerResponse, location: string) {
  res.writeHead(303, { Location: location });
  res.end();
}
function page(res: ServerResponse, title: string, content: string, admin: boolean,
  options: { status?: number; upload?: boolean } = {}) {
  const nonce = randomBytes(18).toString('base64');
  res.setHeader('Content-Security-Policy', `default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; style-src 'nonce-${nonce}'${options.upload ? `; script-src 'nonce-${nonce}'; connect-src 'self'; require-trusted-types-for 'script'` : ''}`);
  const nav = `<a href="/me">My account</a><a href="/me/versions">My versions</a>${admin ? `<a href="/console">Overview</a><a href="${ROOT}">Releases</a><a href="/console/versions">Version inventory</a>` : ''}`;
  htmlResponse(res, options.status ?? 200, `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} · Cetus</title><style nonce="${nonce}">${STYLE}</style><nav aria-label="Platform">${nav}</nav><main><h1>${title}</h1>${content}</main>${options.upload ? `<script nonce="${nonce}">${UPLOAD_SCRIPT}</script>` : ''}</html>`);
}
function table(title: string, columns: string[], rows: string[]) {
  if (!rows.length) return '<p>No matching records.</p>';
  return `<div class="scroll" role="region" tabindex="0" aria-label="${html(title)}"><table><caption>${html(title)}</caption><thead><tr>${columns.map(label => `<th scope="col">${label}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}
function cells(values: string[]) { return `<tr>${values.map(value => `<td>${value}</td>`).join('')}</tr>`; }
function label(text: string, input: string) { return `<label>${text}${input}</label>`; }
function input(name: string, attributes = '', value = '') { return `<input name="${name}" ${attributes} value="${html(value)}">`; }
function draftForm(csrf: string) {
  const example = '[{"target":"linux-amd64","kind":"image","reference":"ghcr.io/nomit8088/dsh-gateway@sha256:…"}]';
  return `<section><h2 id="draft-heading">Create draft</h2><form action="${ROOT}/draft" method="post" aria-labelledby="draft-heading">${hidden('csrf', csrf)}
    ${label('Product', `<select name="product">${RELEASE_PRODUCTS.map(product => `<option value="${product}">${productName(product)}</option>`).join('')}</select>`)}
    ${label('Version (major.minor.patch)', input('version', 'required maxlength="64"'))}
    ${label('Android versionCode (App only)', input('versionCode', 'type="number" min="1" max="2100000000"'))}
    ${label('Declared protocol support', input('protocol', 'required maxlength="128"'))}
    ${label('Declared capabilities (comma separated)', input('capabilities', 'maxlength="3200"'))}
    ${label('Declared DSH range (required for Bridge)', input('dsh', 'maxlength="256"'))}
    ${label('Tested combinations and manual upgrade steps (required for Bridge and Gateway)', '<textarea name="instructions" maxlength="4000"></textarea>')}
    ${label('Controlled non-App artifacts (JSON array, one object per target)', '<textarea name="artifacts" maxlength="16000" aria-describedby="artifact-example"></textarea>')}
    <p id="artifact-example">For example <code>${html(example)}</code>. Bridge package entries require <code>sha256</code> and <code>sizeBytes</code>.</p>
    <button type="submit">Create draft</button></form></section>`;
}
function catalogView(csrf: string, snapshot: ReturnType<PlatformReleaseCatalog['list']>) {
  return `${table('Feeds', ['Product', 'Revision', 'Live release', 'Live digest', 'Write status'], snapshot.feeds.map(feed => cells([
    productName(feed.product), String(feed.revision), feed.releaseId ? `<a href="${releaseLink(feed.releaseId)}">${html(feed.releaseId)}</a>` : '—',
    `<code>${html(feed.digest ?? '—')}</code>`, feed.frozen ? 'Frozen · investigate live digest' : 'Ready',
  ])))}${table('Release catalog', ['Product and version', 'State', 'Revision', 'Validated', 'Published', 'Withdrawn'], snapshot.releases.map(release => cells([
    `<a href="${releaseLink(release.releaseId)}">${productName(release.product)} ${html(release.version)}</a>`, release.status,
    String(release.revision), time(release.validatedAt), time(release.publishedAt), time(release.withdrawnAt),
  ])))}<section><h2 id="lookup-heading">Find original operation</h2><form action="${RESULT}/lookup" method="post" aria-labelledby="lookup-heading">${hidden('csrf', csrf)}
  ${label('Operation ID', input('operationId', 'required maxlength="128"'))}<button type="submit">Look up</button></form>
  ${table('Release operation history', ['Operation ID', 'Action', 'Phase', 'Submitted', 'Finished'], snapshot.operations.map(op => cells([
    `<a href="${operationLink(op.operationId)}"><code>${html(op.operationId)}</code></a>`, op.action, op.phase, time(op.createdAt), time(op.finishedAt),
  ])))}</section>${draftForm(csrf)}`;
}
function uploadForm(release: PlatformRelease, kind: 'apk' | 'manifest', csrf: string) {
  const action = `${releaseLink(release.releaseId)}/${kind}`;
  const title = kind === 'apk' ? 'APK' : 'Offline-signed manifest';
  return `<form action="${action}" method="post" enctype="multipart/form-data" data-upload aria-label="Upload ${title}">${hidden('csrf', csrf)}
    ${label(title, `<input type="file" name="file"${kind === 'apk' ? ' accept=".apk"' : ''} required>`)}
    <button type="submit">Upload ${title}</button><p role="status" aria-live="polite"></p></form>`;
}
function operationForm(intent: ReleaseOperationInput, csrf: string, text: string) {
  return `<form action="${RESULT}" method="post" aria-label="${text}">${hidden('csrf', csrf)}
    ${Object.entries(intent).map(([key, value]) => hidden(key, value)).join('')}
    <p>Operation ID <a href="${operationLink(intent.operationId)}"><code>${html(intent.operationId)}</code></a></p>
    <p>Expected release revision ${intent.expectedRevision} · expected feed revision ${intent.expectedFeedRevision}</p>
    <button type="submit">${text}</button></form>`;
}
function releaseView(release: PlatformRelease, feed: ReleaseFeed, csrf: string, now: number) {
  const link = releaseLink(release.releaseId);
  const expired = release.expiresAt !== null && release.expiresAt <= now;
  const action = release.status === 'draft' && release.validatedAt !== null && !expired ? 'publish'
    : release.status === 'published' && release.withdrawnAt === null ? 'withdraw' : null;
  return `<p><a href="${ROOT}">All releases</a></p><dl><dt>Product</dt><dd>${productName(release.product)}</dd><dt>Release ID</dt><dd><code>${release.releaseId}</code></dd>
    <dt>State and revision</dt><dd>${release.status} · ${release.revision}</dd><dt>Feed revision</dt><dd>${feed.revision}${feed.frozen ? ' · Frozen' : ''}</dd>
    <dt>Android versionCode</dt><dd>${release.versionCode ?? '—'}</dd><dt>Last validation</dt><dd>${time(release.validatedAt)}</dd><dt>Signed manifest expires</dt><dd>${time(release.expiresAt)}</dd>
    <dt>Declared protocol and capabilities</dt><dd>${html(release.compatibility.protocol)} ${html(release.compatibility.capabilities?.join(', '))}</dd>
    <dt>Declared DSH range</dt><dd>${html(release.compatibility.dsh ?? '—')}</dd><dt>Tested combinations and upgrade guidance</dt><dd>${html(release.upgradeInstructions ?? '—')}</dd></dl>
    ${table('Artifacts', ['Target', 'Kind', 'Reference', 'SHA-256', 'Bytes', 'Action'], release.artifacts.map(artifact => cells([
      html(artifact.target), artifact.kind, `<code>${html(artifact.reference)}</code>`, `<code>${html(artifact.sha256)}</code>`, String(artifact.sizeBytes ?? '—'),
      release.product === 'app' && release.status === 'draft' && release.validatedAt === null
        ? `<form action="${link}/discard-upload" method="post" aria-label="Discard staged ${html(artifact.target)}">${hidden('csrf', csrf)}${hidden('target', artifact.target)}${hidden('expectedRevision', release.revision)}<button type="submit">Discard staged file</button></form>` : '—',
    ])))}${release.status === 'draft' ? `<section><h2>Prepare release</h2>${release.product === 'app' && release.validatedAt === null ? `${uploadForm(release, 'apk', csrf)}${uploadForm(release, 'manifest', csrf)}` : ''}${expired ? `<p>Sign a fresh manifest for the same APK and download name, then upload it here.</p>${uploadForm(release, 'manifest', csrf)}` : ''}
    ${release.product !== 'app' ? `<form action="${link}/register" method="post" aria-label="Register artifact target">${hidden('csrf', csrf)}
      ${label('Target', input('target', 'required maxlength="64"'))}${label('Controlled package or image reference', input('reference', 'required maxlength="300"'))}
      ${label('SHA-256 (required for Bridge)', input('sha256', 'maxlength="64"'))}${label('Size in bytes (required for Bridge)', input('sizeBytes', 'type="number" min="1"'))}
      <button type="submit">Register artifact target</button></form>` : ''}
    <form action="${link}/validate" method="post">${hidden('csrf', csrf)}<button type="submit">Validate artifacts</button></form></section>` : ''}
    ${action && !feed.frozen ? operationForm({ operationId: platformId('op_'), releaseId: release.releaseId,
      expectedRevision: release.revision, expectedFeedRevision: feed.revision, action }, csrf, action === 'publish' ? 'Publish release' : 'Withdraw release') : ''}`;
}
function operationView(operation: ReleaseOperation, csrf: string) {
  const { operationId, releaseId, phase, actor, createdAt, finishedAt, previousFeedDigest, targetFeedDigest, error,
    action, expectedRevision, expectedFeedRevision } = operation;
  const pending = ['prepared', 'materialized', 'activated', 'unknown'].includes(phase);
  return `<p><a href="${releaseLink(releaseId)}">Release details</a> · <a href="${operationLink(operationId)}">Refresh this operation</a></p>
  <dl><dt>Operation ID</dt><dd><code>${html(operationId)}</code></dd><dt>Action</dt><dd>${action}</dd><dt>Phase</dt><dd>${phase}${phase === 'reconciled' ? ' · Effective' : ''}</dd>
  <dt>Actor</dt><dd><code>${html(actor)}</code></dd><dt>Submitted</dt><dd>${time(createdAt)}</dd><dt>Finished</dt><dd>${time(finishedAt)}</dd>
  <dt>Previous live digest</dt><dd><code>${html(previousFeedDigest ?? 'No file')}</code></dd><dt>Target live digest</dt><dd><code>${html(targetFeedDigest)}</code></dd>
  <dt>Recorded result</dt><dd>${html(error ?? '—')}</dd></dl>${pending ? `<p>Check actual distribution before creating another operation. Recovery uses the original ID.</p>${operationForm({ operationId, releaseId, action, expectedRevision, expectedFeedRevision }, csrf, 'Reconcile original operation')}` : ''}`;
}

function compareVersion(installed: string, available: string): number | null {
  const pattern = /^(\d+)\.(\d+)\.(\d+)$/;
  const a = pattern.exec(installed);
  const b = pattern.exec(available);
  if (!a || !b) return null;
  for (const i of [1, 2, 3]) {
    const difference = BigInt(b[i]!) - BigInt(a[i]!);
    if (difference !== 0n) return difference > 0n ? 1 : -1;
  }
  return 0;
}
function upgrade(item: PlatformVersionInventoryItem, live: PlatformRelease | undefined, frozen: boolean, now: number): string {
  if (item.product === 'dsh') return 'Inventory only';
  if (frozen) return 'Feed requires reconciliation';
  if (!live) return 'No live recommendation';
  if (live.expiresAt !== null && live.expiresAt <= now) return 'Signed update manifest expired';
  if (!item.version) return 'Installed version unknown';
  const compare = item.product === 'app' && live.versionCode !== null && item.versionCode !== null
    ? live.versionCode - item.versionCode : compareVersion(item.version, live.version);
  if (compare === null) return 'Verify versions before upgrading';
  if (compare <= 0) return 'No newer live version';
  return item.product === 'app' ? 'Check for updates in the App'
    : `${html(live.upgradeInstructions)} · Verify compatibility for this host`;
}
function inventoryTable(inventory: PlatformVersionInventory, filters: PlatformVersionInventoryQuery,
  snapshot: ReturnType<PlatformReleaseCatalog['list']> | undefined, actorIsAdmin: boolean, csrf: string, now: number,
  instanceReports: PlatformVersionInventoryItem[] = []) {
  const { items, nextCursor } = inventory.list(filters);
  const path = actorIsAdmin ? '/console/versions' : '/me/versions';
  const feeds = snapshot?.feeds ?? [];
  const live = (product: string) => {
    const feed = feeds.find(candidate => candidate.product === product);
    return feed && !feed.frozen ? snapshot?.releases.find(release => release.releaseId === feed.releaseId && release.status === 'published') : undefined;
  };
  const latest = actorIsAdmin ? products.map(product => {
    const release = live(product);
    const guidance = release ? `${release.compatibility.protocol}${release.compatibility.dsh ? ` · DSH ${release.compatibility.dsh}` : ''}` : '—';
    return cells([productName(product), release ? `<a href="${releaseLink(release.releaseId)}">${html(release.version)}</a>` : '—', html(guidance)]);
  }) : [];
  const rows = [...items, ...instanceReports].map(item => {
    const release = live(item.product);
    const id = item.hostId ?? item.registrationId ?? item.deviceId ?? 'Gateway runtime';
    const freshness = item.status === 'never' ? 'Never reported' : item.status === 'offline' ? 'Report is stale' : 'Reported';
    const contact = item.hostContact === 'online' ? 'Host online' : item.hostContact === 'offline' ? 'Host offline'
      : item.hostContact === 'unobserved' ? 'No contact since Gateway start' : '—';
    return cells([productName(item.product), `<code>${html(id)}</code>${actorIsAdmin && item.accountId ? `<br><code>${html(item.accountId)}</code>` : ''}`,
      html(item.version === null ? '—' : `${item.version}${item.versionCode === null ? '' : ` (${item.versionCode})`}`), time(item.lastReportedAt),
      freshness, time(item.lastSeenAt), contact, html(release?.version ?? '—'), upgrade(item, release, feeds.some(feed => feed.product === item.product && feed.frozen), now)]);
  });
  const query = ['product', 'hostId', 'accountId', 'registrationId', 'deviceId'] as const;
  const select = `<select name="product"><option value="">All</option>${products.map(product => `<option value="${product}"${filters.product === product ? ' selected' : ''}>${productName(product)}</option>`).join('')}</select>`;
  return `${actorIsAdmin ? table('Published versions selected by live feeds', ['Product', 'Version', 'Declared compatibility'], latest) : ''}
    ${actorIsAdmin ? `<form action="${path}" method="post" aria-label="Filter installed versions">${hidden('csrf', csrf)}${label('Product', select)}
    ${label('Host ID', input('hostId', '', filters.hostId))}${label('Account ID', input('accountId', '', filters.accountId))}
    ${label('Phone registration ID', input('registrationId', '', filters.registrationId))}${label('Phone device ID', input('deviceId', '', filters.deviceId))}
    <button type="submit">Filter versions</button></form>` : ''}
    ${table('Installed version reports', ['Product', 'Identity', 'Last reported version', 'Last reported at (UTC)', 'Version report', 'Last contact (UTC)', 'Current host contact', 'Published version', 'Upgrade guidance'], rows)}
    ${nextCursor ? `<form action="${path}" method="post" aria-label="More installed versions">${hidden('csrf', csrf)}${hidden('cursor', nextCursor)}${actorIsAdmin ? query.map(key => hidden(key, filters[key])).join('') : ''}<button type="submit">Next page</button></form>` : ''}`;
}

export class PlatformReleaseWeb {
  private readonly store: PlatformStore;
  private readonly auth: PlatformAuth;
  private readonly control: PlatformControl;
  private readonly versions: PlatformVersionInventory;
  private readonly releases?: PlatformReleaseCatalog;

  constructor(store: PlatformStore, auth: PlatformAuth, control: PlatformControl, versions: PlatformVersionInventory,
    releases?: PlatformReleaseCatalog) {
    this.store = store;
    this.auth = auth;
    this.control = control;
    this.versions = versions;
    this.releases = releases;
  }

  async handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
    const inventory = path === '/console/versions' || path === '/me/versions';
    if (!inventory && path !== ROOT && !path.startsWith(`${ROOT}/`)) return false;
    const admin = path !== '/me/versions';
    const session = platformWebSession(req);
    requirePlatform(session && header(req, 'authorization') === undefined, 'auth/invalid');
    const principal = this.auth.webPrincipal(session.token);
    requirePlatform(principal, 'auth/invalid');
    if (admin) requirePlatform(principal.account.role === 'admin', 'permission/denied');
    const actor = principal.account.accountId;
    const authorize = () => {
      const current = this.auth.webPrincipal(session.token, false);
      requirePlatform(current?.account.role === 'admin' && current.account.accountId === actor, 'permission/denied');
    };
    const { csrf } = session;
    const detail = RELEASE_DETAIL.exec(path);
    const operationPath = OPERATION_DETAIL.exec(path);
    const upload = detail?.[2] === 'apk' || detail?.[2] === 'manifest' ? detail[2] : null;
    let operationId: string | undefined;
    try {
      requirePlatform(req.method === 'GET' || req.method === 'POST');
      if (req.method === 'GET') emptyBody(req);
      else requirePlatform(header(req, 'origin') === this.store.origin, 'permission/denied');
      if (!inventory && !this.releases) throw new PlatformHttpError('resource/not-found');
      if (req.method === 'POST' && upload && detail) {
        checkCsrf(csrf, header(req, 'x-csrf-token'));
        await this.releases!.upload(detail[1]!, upload, req, actor, authorize);
        jsonResponse(res, 200, { stored: true });
        return true;
      }
      const form = req.method === 'POST' ? await formBody(req) : null;
      if (form) checkCsrf(csrf, form.csrf);
      if (inventory) {
        const filters: PlatformVersionInventoryQuery = {};
        if (form) {
          fields(form, admin ? ['product', 'hostId', 'accountId', 'registrationId', 'deviceId', 'cursor'] : ['cursor']);
          requirePlatform(!form.product || products.includes(form.product as PlatformVersionProduct));
          if (form.product) filters.product = form.product as PlatformVersionProduct;
          for (const key of ['hostId', 'accountId', 'registrationId', 'deviceId', 'cursor'] as const) if (form[key]) filters[key] = form[key];
        }
        if (!admin) filters.accountId = actor;
        const current = this.auth.webPrincipal(session.token, false);
        requirePlatform(current?.account.accountId === actor && (!admin || current.account.role === 'admin'), 'permission/denied');
        const instances = admin || filters.cursor ? [] : this.control.consoleHosts(actor, Date.now())
          .filter(host => this.control.consoleHostAccess(actor, host).members.some(member => member.desired === 'enabled'))
          .flatMap(({ host }) => (['bridge', 'dsh'] as const).flatMap(product =>
            this.versions.list({ product, hostId: host.hostId, limit: 1 }).items));
        page(res, admin ? 'Version inventory' : 'My versions',
          inventoryTable(this.versions, filters, this.releases?.list(), admin, csrf, this.store.trustedNow(), instances), admin);
        return true;
      }
      const releases = this.releases!;
      if (form) {
        authorize();
        if (path === `${ROOT}/draft`) {
          fields(form, ['product', 'version', 'versionCode', 'protocol', 'capabilities', 'dsh', 'instructions', 'artifacts']);
          let artifacts: unknown;
          try { artifacts = form.artifacts?.trim() ? JSON.parse(form.artifacts) : undefined; }
          catch { throw new PlatformReleaseError('release/artifact-list-invalid', 400); }
          const release = releases.createDraft({ product: form.product, version: form.version,
            ...(form.versionCode ? { versionCode: number(form.versionCode) } : {}),
            compatibility: { protocol: form.protocol, ...(form.dsh ? { dsh: form.dsh } : {}),
              ...(form.capabilities ? { capabilities: form.capabilities.split(',').map(value => value.trim()).filter(Boolean) } : {}) },
            ...(form.instructions?.trim() ? { upgradeInstructions: form.instructions } : {}),
            ...(artifacts === undefined ? {} : { artifacts }) }, actor, authorize);
          redirect(res, releaseLink(release.releaseId));
        } else if (detail?.[2] === 'register') {
          fields(form, ['target', 'reference', 'sha256', 'sizeBytes']);
          const release = releases.getRelease(detail[1]!);
          releases.registerArtifact(release.releaseId, { target: form.target, reference: form.reference,
            kind: release.product === 'gateway' ? 'image' : 'package',
            ...(form.sha256 ? { sha256: form.sha256 } : {}), ...(form.sizeBytes ? { sizeBytes: number(form.sizeBytes) } : {}) }, actor, authorize);
          redirect(res, releaseLink(release.releaseId));
        } else if (detail?.[2] === 'discard-upload') {
          fields(form, ['target', 'expectedRevision']);
          releases.discardStagedUpload(detail[1]!, form.target ?? '', number(form.expectedRevision), actor, authorize);
          redirect(res, releaseLink(detail[1]!));
        } else if (detail?.[2] === 'validate') {
          fields(form, []);
          await releases.validate(detail[1]!, actor, authorize);
          redirect(res, releaseLink(detail[1]!));
        } else if (path === `${RESULT}/lookup`) {
          fields(form, ['operationId']);
          requirePlatform(releaseIdIsValid(form.operationId));
          redirect(res, operationLink(form.operationId));
        } else if (path === RESULT) {
          fields(form, ['operationId', 'releaseId', 'action', 'expectedRevision', 'expectedFeedRevision']);
          requirePlatform(releaseIdIsValid(form.operationId));
          operationId = form.operationId;
          releases.operate({ operationId, releaseId: form.releaseId, action: form.action,
            expectedRevision: number(form.expectedRevision), expectedFeedRevision: number(form.expectedFeedRevision) }, actor, authorize);
          redirect(res, operationLink(operationId));
        } else throw new PlatformHttpError('resource/not-found');
        return true;
      }
      const snapshot = releases.list();
      if (path === ROOT) page(res, 'Release catalog', catalogView(csrf, snapshot), true);
      else if (detail && !detail[2]) {
        const release = snapshot.releases.find(row => row.releaseId === detail[1]);
        requirePlatform(release, 'resource/not-found');
        const feed = snapshot.feeds.find(row => row.product === release.product)!;
        page(res, `${productName(release.product)} ${html(release.version)}`, releaseView(release, feed, csrf, this.store.trustedNow()), true,
          { upload: release.product === 'app' && release.status === 'draft' });
      } else if (operationPath) {
        const operation = snapshot.operations.find(row => row.operationId === operationPath[1]);
        requirePlatform(operation, 'resource/not-found');
        page(res, 'Release operation', operationView(operation, csrf), true);
      } else throw new PlatformHttpError('resource/not-found');
      return true;
    } catch (error) {
      if (!(error instanceof PlatformHttpError || error instanceof PlatformReleaseError)) throw error;
      if (!req.complete) res.setHeader('Connection', 'close');
      if (upload) jsonResponse(res, error.status, { error: error.code });
      else {
        const back = operationId ? `<p><a href="${operationLink(operationId)}">Check original operation <code>${html(operationId)}</code></a></p>` : '';
        const refresh = error.status === 409 ? '<p>Review the current revision and status before resubmitting.</p>' : '';
        page(res, 'Request could not complete', `<p class="error" role="alert" tabindex="-1" autofocus>${html(error.code)}</p>${refresh}${back}
          <p><a href="${inventory ? path : detail ? releaseLink(detail[1]!) : ROOT}">Return to details</a></p>`, admin, { status: error.status });
      }
      return true;
    }
  }
}
