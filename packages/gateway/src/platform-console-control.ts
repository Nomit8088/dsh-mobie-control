import type { ControlOperation, PlatformStatus } from '@dsh-mobile/protocol';
import type { PlatformAccount } from './platform-auth.ts';
import { accountLabel, code, CONSOLE_ROUTES as routes, escape, form, hidden, operationForm, page, rows, time, type ConsoleContext } from './platform-console.ts';
import type { ConsoleDelivery, ConsoleHost, ConsoleHostAccess, ConsoleInventory, ConsoleOperation, ConsolePhone, PlatformControl } from './platform-control.ts';
import { wholeDomainConsent } from './platform-fixed-domain.ts';
import type { PlatformVersionInventoryItem } from './platform-version.ts';

export const hostPath = (id: string) => `${routes.instances}/${id}`;
export const phonePath = (id: string) => `${routes.devices}/${id}`;
export const userPath = (id: string) => `${routes.users}/${id}`;
export const operationPath = (id: string) => `${routes.operations}/${id}`;

export function section(title: string, body: string): string {
  return `<section><h2>${escape(title)}</h2>${body}</section>`;
}

export function list(items: string[], empty: string): string {
  return items.length ? `<ul>${items.map(item => `<li>${item}</li>`).join('')}</ul>` : `<p>${escape(empty)}</p>`;
}

export function link(path: string, label: string): string {
  return `<a href="${escape(path)}">${escape(label)}</a>`;
}

const syncLabels: Record<ConsoleHost['sync'], string> = {
  synced: 'Applied revision matches', pending: 'Pending sync', unverified: 'Awaiting verification',
  diverged: 'Desired and applied revisions differ', unconfirmed: 'Mode unconfirmed',
};
const contactLabels: Record<ConsoleHost['contact'], string> = {
  online: 'Online · recent signed contact', offline: 'Offline · no recent signed contact',
  unobserved: 'Unobserved since Gateway start',
};
const operationLabels: Record<ControlOperation['status'], string> = {
  submitted: 'Submitted', pending_sync: 'Pending sync', applying: 'Applying', applied: 'Applied', blocked: 'Blocked',
  failed: 'Failed', unknown: 'Awaiting verification',
};
const hostLabel = ({ host }: ConsoleHost) => `${host.displayName} · ${host.hostId}`;
const phoneLabel = (phone: ConsolePhone) => `${phone.deviceId} · ${phone.registrationId}`;
const hostLink = (view: ConsoleHost) => link(hostPath(view.host.hostId), hostLabel(view));
const phoneLink = (phone: ConsolePhone) => link(phonePath(phone.registrationId), phoneLabel(phone));
const userLink = (id: string, accounts: readonly PlatformAccount[]) => {
  const account = accounts.find(account => account.accountId === id);
  return link(userPath(id), account ? accountLabel(account) : id);
};

const versionProduct: Record<PlatformVersionInventoryItem['product'], string> = { app: 'App', bridge: 'Bridge', dsh: 'DSH', gateway: 'Gateway' };
const versionNumber = (report: PlatformVersionInventoryItem | undefined) => report?.version
  ? escape(report.version) + (report.versionCode === null ? '' : ` · build ${report.versionCode}`) : 'Unreported';

export function consoleOverview(context: ConsoleContext, hosts: ConsoleHost[], phones: ConsolePhone[], operations: ConsoleOperation[], versions: PlatformVersionInventoryItem[]): string {
  const versionCounts = new Map<string, number>();
  for (const report of versions) {
    const label = `${versionProduct[report.product]} ${versionNumber(report)}`;
    versionCounts.set(label, (versionCounts.get(label) ?? 0) + 1);
  }
  return page('Administration overview', `<p>Signed in as ${escape(accountLabel(context.principal.account))}.</p>
    ${section('Pending review', list([
      ...hosts.filter(({ host }) => host.approval === 'pending').map(hostLink),
      ...phones.filter(phone => phone.approval === 'pending').map(phone => `${phoneLink(phone)} · account ${code(phone.accountId)}`),
    ], 'No devices awaiting review.'))}
    ${section('Instance health', list(hosts.map(view => `${hostLink(view)} · ${contactLabels[view.contact]} · policy ${view.policy} · ${syncLabels[view.sync]} · last signed contact ${time(view.lastContactAt)}`), 'No registered instances.'))}
    ${section('Pending or unverified operations', list(operations.map(operationListItem), 'No operations awaiting confirmation.'))}
    ${section('Reported versions', list([...versionCounts].map(([label, count]) => `${label} · ${count}`), 'No versions reported.') + `<p>${link(routes.versions, 'Open version inventory')}</p>`)}`, context, routes.overview);
}

export function consoleDevices(context: ConsoleContext, accounts: readonly PlatformAccount[], hosts: ConsoleHost[], phones: ConsolePhone[], appVersions: ReadonlyMap<string, PlatformVersionInventoryItem>): string {
  return page('Devices', section('Computers', list(hosts.map(view => [hostLink(view), code(view.host.hostKeyFingerprint),
    `Bridge ${escape(view.host.bridgeVersion)} · DSH ${escape(view.host.dshVersion)}`, view.host.approval, view.host.status,
    contactLabels[view.contact], time(view.lastContactAt)].join(' · ')), 'No registered computers.')) + section('Account phone registrations',
    list(phones.map(phone => [phoneLink(phone), userLink(phone.accountId, accounts), code(phone.deviceKeyFingerprint),
      `App ${versionNumber(appVersions.get(phone.registrationId))}`, phone.approval, phone.status,
      `last App activity ${time(phone.lastAppActivityAt)}`].join(' · ')), 'No registered phones.')), context, routes.devices);
}

function select(name: string, label: string, options: [string, string][], selected?: string): string {
  return `<p><label>${escape(label)} <select name="${escape(name)}" required>
    <option value="">Choose ${escape(label.toLowerCase())}</option>
    ${options.map(([value, text]) => `<option value="${escape(value)}"${value === selected ? ' selected' : ''}>${escape(text)}</option>`).join('')}
    </select></label></p>`;
}

const accessOptions: [PlatformStatus, string][] = [['enabled', 'Enabled'], ['disabled', 'Disabled'], ['revoked', 'Revoked']];
const approvals = () => select('approval', 'Review decision', [['yes', 'Approve'], ['no', 'Reject']]);
const accessStatus = (selected?: PlatformStatus, options = accessOptions) => select('status', 'Access status', options, selected);
const accountOptions = (accounts: readonly PlatformAccount[]): [string, string][] => accounts.map(account => [account.accountId, accountLabel(account)]);

function reviewForms(context: ConsoleContext, kind: 'instance' | 'registration', id: string, revision: number, status: PlatformStatus): string {
  if (status === 'revoked') return '<p>Revoked device. Review and access controls are closed for this identity.</p>';
  return operationForm(context.csrf, `${kind}.approval.set`, id, revision, approvals(), 'Save review decision')
    + operationForm(context.csrf, `${kind}.status.set`, id, revision, accessStatus(status), 'Save device access');
}

export function consolePhone(context: ConsoleContext, phone: ConsolePhone, peers: ConsolePhone[], accounts: readonly PlatformAccount[], instances: string, report: PlatformVersionInventoryItem | undefined): string {
  const related = peers.filter(peer => peer.registrationId !== phone.registrationId && peer.deviceId === phone.deviceId);
  const changed = related.some(peer => peer.accountId === phone.accountId && peer.deviceKeyFingerprint !== phone.deviceKeyFingerprint);
  return page('Phone registration', `${rows([['Registration', code(phone.registrationId)], ['Device ID', code(phone.deviceId)],
    ['Account', userLink(phone.accountId, accounts)], ['Key fingerprint', code(phone.deviceKeyFingerprint)],
    ['Approval', phone.approval], ['Enablement', phone.status], ['Last App activity', time(phone.lastAppActivityAt)],
    ['Reported App version', versionNumber(report)], ['Last version report', time(report?.lastReportedAt ?? null)],
    ['Last review', time(phone.reviewedAt)], ['Reviewed by', phone.reviewedBy ? userLink(phone.reviewedBy, accounts) : 'Not reviewed'],
    ['Registered', time(phone.createdAt)], ['Revision', code(phone.revision)]])}
    ${changed ? '<p><strong>Key fingerprint changed for this account and device ID.</strong> Verify the new identity before approving it.</p>' : ''}
    ${related.length ? section('Other registrations for this device ID', '<p>Each registration has its own account and review decision.</p>' + list(related.map(peer => `${phoneLink(peer)} · ${userLink(peer.accountId, accounts)} · ${code(peer.deviceKeyFingerprint)} · ${peer.approval} · ${peer.status}`), '')) : ''}
    ${section('Review and enablement', reviewForms(context, 'registration', phone.registrationId, phone.revision, phone.status))}
    ${section('Instance authorizations', instances)}`, context, routes.devices);
}

export function consoleInstances(context: ConsoleContext, hosts: ConsoleHost[]): string {
  return page('Instances & access', list(hosts.map(view => `${hostLink(view)} · ${view.host.mode ?? 'Mode unconfirmed'} · desired ${view.host.desiredRevision} / applied ${view.host.appliedRevision} · ${syncLabels[view.sync]}`), 'No registered instances.'), context, routes.instances);
}

function hostFacts(view: ConsoleHost, owner: string): string {
  const { host } = view;
  return rows([['Host ID', code(host.hostId)], ['Approval', host.approval], ['Enablement', host.status], ['Online state', contactLabels[view.contact]],
    ['Last signed contact', time(view.lastContactAt)], ['Applied mode', host.mode ?? 'Unconfirmed'], ['Exclusive owner', owner],
    ['Synchronization', syncLabels[view.sync]], ['Desired revision', code(host.desiredRevision)], ['Applied revision', code(host.appliedRevision)],
    ['Policy status', view.policy], ['Policy issued', time(host.policyIssuedAt)], ['Policy expires', time(host.policyExpiresAt)]]);
}

const authorization = (entry: { desired: PlatformStatus; applied: PlatformStatus | null; current: boolean }) =>
  `Desired ${entry.desired} · applied ${entry.applied ?? 'unconfirmed'} · ${entry.current ? 'policy authorization current' : 'policy authorization unavailable'}`;

function hostAccess(context: ConsoleContext, view: ConsoleHost, access: ConsoleHostAccess, accounts: readonly PlatformAccount[], phones: ConsolePhone[]): string {
  const { host } = view;
  const form = (kind: string, fields: string, submit: string) => operationForm(context.csrf, kind, host.hostId, host.desiredRevision, fields, submit);
  const memberById = new Map(access.members.map(member => [member.accountId, member]));
  const selectable = accounts.filter(account => account.status === 'active' && (host.mode === 'shared' || host.exclusiveOwnerAccountId === account.accountId));
  const add = selectable.length && host.mode && host.status === 'enabled' && host.approval === 'approved'
    ? form('instance.member.set', select('accountId', 'Account', accountOptions(selectable)) + hidden('status', 'enabled'), 'Enable member') : '';
  const members = list(access.members.map(member => `${userLink(member.accountId, accounts)} · ${authorization(member)}
    ${form('instance.member.set', hidden('accountId', member.accountId) + accessStatus(undefined, accessOptions.slice(1)), 'Restrict membership')}`), 'No members.');
  const registered = phones.filter(phone => memberById.has(phone.accountId));
  const grantsByPhone = new Map(access.grants.map(grant => [grant.registrationId, grant]));
  const grants = list(registered.map(phone => {
    const grant = grantsByPhone.get(phone.registrationId);
    const canEnable = phone.approval === 'approved' && phone.status === 'enabled' && host.approval === 'approved' && host.status === 'enabled'
      && memberById.get(phone.accountId)?.desired === 'enabled' && selectable.some(account => account.accountId === phone.accountId);
    const edit = (canEnable || grant) ? form('instance.phone-grant.set', hidden('registrationId', phone.registrationId)
      + accessStatus(undefined, canEnable ? accessOptions : accessOptions.slice(1)), 'Save phone authorization') : '';
    return `${phoneLink(phone)} · ${userLink(phone.accountId, accounts)} · ${phone.approval} · ${phone.status} · ${grant ? authorization(grant) : 'No phone authorization'}${edit}`;
  }), 'No phone registrations for the instance members.');
  return section('Membership', `${host.mode === 'exclusive' ? '<p>Only the exclusive owner can be enabled. Switch to shared mode before adding another member when the instance supports that change.</p>' : ''}${members}${add}`)
    + section('Phone authorization', grants);
}

function hostMode(context: ConsoleContext, view: ConsoleHost, mode: ReturnType<PlatformControl['consoleMode']>, accounts: readonly PlatformAccount[]): string {
  const { host } = view;
  const form = (kind: string, fields: string, submit: string) => operationForm(context.csrf, kind, host.hostId, host.desiredRevision, fields, submit);
  if (host.pendingModeOperationId) return `<p>${link(operationPath(host.pendingModeOperationId), 'Check pending mode operation')}</p>`;
  if (mode.claimed) return '<p>This instance is reserved to a fixed owner for the whole reported desktop domain.</p>';
  if (host.approval !== 'approved' || host.status !== 'enabled') return '<p>Approve and enable this instance before requesting a mode.</p>';
  const active = accountOptions(accounts.filter(account => account.status === 'active'));
  const claim = host.mode === null && mode.domainId && active.length ? `<p>Reported desktop domain ${code(mode.domainId)}</p>
    ${form('fixed-owner.claim', hidden('domainId', mode.domainId) + select('accountId', 'Owner account', active)
      + `<p><label><input name="consent" type="checkbox" value="${wholeDomainConsent}" required> I authorize this account for all existing history and future desktop business in the reported domain.</label></p>`, 'Claim fixed owner')}` : '';
  const coordinated = mode.coordinated ? [
    host.mode !== 'shared' ? form('instance.mode.set', hidden('mode', 'shared') + hidden('accountId', ''), 'Request shared mode') : '',
    active.length ? form('instance.mode.set', hidden('mode', 'exclusive') + select('accountId', 'Exclusive owner account', active), 'Request exclusive mode') : '',
  ].join('') : '';
  return claim + coordinated || '<p>No mode change is available for this instance.</p>';
}

function inventoryForms(context: ConsoleContext, view: ConsoleHost, inventory: ConsoleInventory, owners: readonly PlatformAccount[]): string {
  const revision = inventory.policyRevision === null ? 'Unconfirmed' : code(inventory.policyRevision);
  const facts = rows([['Last inventory report', time(inventory.observedAt)], ['Reported policy revision', revision]]);
  const refresh = `<p>${link(`${hostPath(view.host.hostId)}#first-assignment`, 'Refresh instance inventory')}</p>`;
  if (!inventory.supported) return `${facts}<p>First assignment requires a supported, approved and enabled shared instance.</p>${refresh}`;
  if (view.contact !== 'online' || !inventory.fresh) {
    const explanation = inventory.observedAt === null ? 'Awaiting a signed inventory report since Gateway start.'
      : 'Inventory is stale or the Bridge is offline. Wait for a fresh signed report before assigning.';
    return `${facts}<p role="status">${explanation}</p>${refresh}`;
  }
  return `${facts}<p>Fresh signed inventory</p>${list(inventory.sessions.map(session => {
    const assign = session.status === 'unassigned' && owners.length ? operationForm(context.csrf, 'session.owner.assign',
      view.host.hostId, view.host.desiredRevision, hidden('sessionId', session.sessionId) + hidden('aclRevision', session.aclRevision)
      + select('accountId', 'Owner account', accountOptions(owners)), 'Request first assignment') : '';
    return `${rows([['Session ID', code(session.sessionId)], ['Workspace ID', session.workspaceId === null ? 'Unreported' : code(session.workspaceId)],
      ['Created', time(session.createdAt)], ['Ownership', session.status], ['ACL revision', session.aclRevision === null ? 'Unconfirmed' : code(session.aclRevision)]])}${assign}`;
  }), 'No sessions reported for first assignment.')}${owners.length ? '' : '<p>No active members with current policy authorization are eligible.</p>'}${refresh}`;
}

export function consoleInstance(context: ConsoleContext, view: ConsoleHost, peers: ConsoleHost[], accounts: readonly PlatformAccount[], phones: ConsolePhone[],
  access: ConsoleHostAccess, mode: ReturnType<PlatformControl['consoleMode']>, inventory: ConsoleInventory, versionReportAt: number | null): string {
  const { host } = view;
  const duplicates = peers.filter(peer => peer.host.hostId !== host.hostId && peer.host.displayName === host.displayName);
  const eligible = new Set(access.members.filter(member => member.current).map(member => member.accountId));
  return page(host.displayName, `${hostFacts(view, host.exclusiveOwnerAccountId ? userLink(host.exclusiveOwnerAccountId, accounts) : 'None')}
    ${rows([['Key fingerprint', code(host.hostKeyFingerprint)], ['Description', escape(host.description)], ['OS version', escape(host.osVersion)],
      ['DSH version', escape(host.dshVersion)], ['Bridge version', escape(host.bridgeVersion)], ['Last version report', time(versionReportAt)]])}
    ${duplicates.length ? section('Other computers with this name', '<p><strong>Verify the host ID and key fingerprint.</strong> These are separate identities.</p>'
      + list(duplicates.map(peer => `${hostLink(peer)} · ${code(peer.host.hostKeyFingerprint)}`), '')) : ''}
    ${section('Review and enablement', reviewForms(context, 'instance', host.hostId, host.desiredRevision, host.status))}
    ${section('Mode changes', hostMode(context, view, mode, accounts))}
    ${hostAccess(context, view, access, accounts, phones)}
    <section id="first-assignment"><h2>Session first assignment</h2>${inventoryForms(context, view, inventory, accounts.filter(account => eligible.has(account.accountId)))}</section>`, context, routes.instances);
}

export function relatedAccountAccess(phones: ConsolePhone[], instances: { view: ConsoleHost; access: ConsoleHostAccess }[]): string {
  return section('Registered phones', list(phones.map(phone => `${phoneLink(phone)} · ${phone.approval} · ${phone.status}`), 'No registered phones.'))
    + section('Instance memberships', list(instances.map(({ view, access }) => `${hostLink(view)} · ${authorization(access.members[0]!)}`), 'No instance memberships.'));
}

export function phoneAuthorizations(registrationId: string, hosts: { view: ConsoleHost; access: ConsoleHostAccess }[]): string {
  return list(hosts.flatMap(({ view, access }) => access.grants.filter(grant => grant.registrationId === registrationId)
    .map(grant => `${hostLink(view)} · ${authorization(grant)}`)), 'No instance authorizations for this registration.');
}

export function personalAccess(accountId: string, phones: ConsolePhone[], instances: { view: ConsoleHost; access: ConsoleHostAccess }[], appVersions: ReadonlyMap<string, PlatformVersionInventoryItem>): string {
  return section('My phone registrations', '<p>Request a phone registration from the signed-in Cetus Mobile App. Each registration is reviewed for this account.</p>'
    + list(phones.map(phone => {
      const report = appVersions.get(phone.registrationId);
      return rows([['Registration', code(phone.registrationId)], ['Device ID', code(phone.deviceId)],
        ['Key fingerprint', code(phone.deviceKeyFingerprint)], ['Approval', phone.approval], ['Enablement', phone.status],
        ['Last App activity', time(phone.lastAppActivityAt)], ['Reported App version', versionNumber(report)], ['Last version report', time(report?.lastReportedAt ?? null)]]);
    }), 'No phone registrations for this account.'))
    + section('My instances & authorization', list(instances.flatMap(({ view, access }) => {
      const membership = access.members[0];
      if (!membership) return [];
      const membershipStatus = rows([['Membership authorization', authorization(membership)]]);
      if (membership.desired !== 'enabled') {
        return [`<h3>Restricted membership</h3>${membershipStatus}
          ${list(access.grants.map(grant => `${code(grant.registrationId)} · ${authorization(grant)}`), 'No phone authorizations.')}`];
      }
      const owner = view.host.exclusiveOwnerAccountId === accountId ? 'This account' : view.host.mode === 'exclusive' ? 'Another account' : 'None';
      return [`<h3>${escape(view.host.displayName)}</h3>${hostFacts(view, owner)}${membershipStatus}
        ${list(phones.map(phone => {
          const grant = access.grants.find(grant => grant.registrationId === phone.registrationId);
          return `${code(phone.registrationId)} · ${grant ? authorization(grant) : 'No phone authorization'}`;
        }), 'No phones to authorize.')}`];
    }), 'No instance memberships for this account.'));
}

const deliveryLabels: Record<ConsoleDelivery['state'], string> = {
  pending: 'Pending sync', unverified: 'Awaiting verification', unknown: 'Awaiting verification · Bridge reported unknown',
  applied: 'Applied', blocked: 'Blocked', failed: 'Failed',
};

function operationListItem(view: ConsoleOperation): string {
  const { operation, deliveries, deliveryTracking } = view;
  const counts = new Map<string, number>();
  for (const delivery of deliveries) {
    const label = deliveryLabels[delivery.state];
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const summary = [...counts].map(([label, count]) => `${label} (${count})`).join(', ');
  const bridge = summary ? ` · Bridge deliveries ${summary}` : deliveryTracking === 'historical' ? ' · Bridge delivery history unavailable' : '';
  if (!operation) return `${link(operationPath(view.revocation.operationId), view.revocation.operationId)} · Login revocation${bridge}`;
  return `${link(operationPath(operation.operationId), operation.operationId)} · ${escape(operation.type)} · ${operationStatus(operation, deliveries)}${bridge}`;
}

const deliveryKinds: Record<ConsoleDelivery['kind'], string> = {
  operation: 'Host operation', policy: 'Policy projection', 'login-revocation': 'Login revocation',
};

function operationStatus(operation: ControlOperation, deliveries: ConsoleDelivery[]): string {
  return operation.status === 'applied' && !deliveries.some(delivery => delivery.kind === 'operation')
    ? 'Recorded at Gateway' : operationLabels[operation.status];
}

function exactDelivery(delivery: ConsoleDelivery): string {
  const { terminalAck, provisionalAck } = delivery;
  const ack = terminalAck ?? provisionalAck;
  const fields: [string, string][] = [['Instance', link(hostPath(delivery.hostId), delivery.hostId)],
    ['Bridge delivery ID', code(delivery.operationId)], ['Delivery kind', deliveryKinds[delivery.kind]],
    ['Delivery status', deliveryLabels[delivery.state]], ['Queued at', time(delivery.queuedAt)],
    ['Delivery base applied revision', code(delivery.baseAppliedRevision)], ['Delivery target revision', code(delivery.desiredRevision)],
    ['Delivery cursor', code(delivery.cursor)], ['Current instance desired revision', code(delivery.hostDesiredRevision)],
    ['Current instance applied revision', code(delivery.hostAppliedRevision)], ['Current instance contact', contactLabels[delivery.contact]]];
  const ackFacts: [string, string][] = ack ? [['Acknowledged operation ID', code(ack.operationId)], ['ACK status', code(ack.status)],
    ['Control cursor', code(ack.controlCursor)], ['Result revision', ack.resultRevision === null ? 'None' : code(ack.resultRevision)],
    ['Result digest', code(ack.resultDigest)], ['Reason', ack.error ? code(ack.error) : 'None']] : [];
  if (terminalAck) ackFacts.push([terminalAck.status === 'applied' ? 'Effective confirmed at Gateway' : 'Terminal ACK recorded at', time(delivery.terminalAckAt)]);
  if (provisionalAck) ackFacts.push(['Provisional ACK recorded at', time(delivery.provisionalAckAt)]);
  return `<article><h3>Delivery ${escape(delivery.operationId)}</h3>${rows(fields)}
    ${ack ? `<h4>${terminalAck ? 'Exact Bridge ACK' : 'Provisional Bridge ACK'}</h4>${rows(ackFacts)}` : ''}
    ${terminalAck ? '' : '<p>Awaiting the Bridge’s persistent terminal confirmation for this delivery ID.</p>'}</article>`;
}

function operationDeliveries({ deliveries, deliveryTracking }: ConsoleOperation): string {
  if (deliveries.length) return deliveries.map(exactDelivery).join('');
  if (deliveryTracking === 'historical') return '<p>Per-instance delivery history is unavailable for this earlier request.</p>';
  if (deliveryTracking === 'restricted') return '<p>Per-instance delivery history is available to administrators.</p>';
  return '<p>No Bridge delivery was queued for this operation.</p>';
}

export function consoleOperations(context: ConsoleContext, views: ConsoleOperation[]): string {
  return page('Control operations', form(routes.operations, context.csrf,
    '<p><label>Original operation ID <input name="operationId" required maxlength="25" spellcheck="false" autocomplete="off"></label></p>', 'Find operation')
    + section('Recent operations', list(views.map(operationListItem), 'No control operations.')), context, routes.operations);
}

export function consoleOperation(context: ConsoleContext, view: ConsoleOperation): string {
  const { operation, deliveries } = view;
  if (!operation) {
    const { operationId, accountId, revokedAt } = view.revocation;
    return page('Login revocation result', `${rows([
      ['Original delivery ID', code(operationId)], ['Affected account', link(userPath(accountId), accountId)],
      ['Login revoked at Gateway', time(revokedAt)],
    ])}${section('Bridge deliveries', operationDeliveries(view))}
    <p>${link(`${routes.audit}/${operationId}`, 'Find audit events')}</p>`, context, routes.operations);
  }
  const { payload } = operation;
  const admin = context.principal.account.role === 'admin';
  const status = operationStatus(operation, deliveries);
  const stopsIssuance = operation.status === 'applied' && (
    (operation.type === 'user.status.set' && operation.payload.status !== 'active')
    || (operation.type === 'registration.status.set' && operation.payload.status !== 'enabled')
    || (operation.type === 'registration.approval.set' && !operation.payload.approved)
  );
  const fields: [string, string][] = [['Operation ID', code(operation.operationId)], ['Requested action', code(operation.type)],
    ['Requested by', admin ? link(userPath(operation.requestedBy), operation.requestedBy) : code(operation.requestedBy)], ['Submitted at', time(operation.requestedAt)],
    ['Operation status', status], ['Expected revision at submission', code(operation.expectedRevision)],
    ['Target desired revision', code(operation.desiredRevision)], ['Operation result revision', operation.resultRevision === null ? 'Unconfirmed' : code(operation.resultRevision)],
    ['Result recorded at', time(operation.updatedAt)], ['Last reconciled', time(operation.lastReconciledAt)],
    ...(stopsIssuance ? [['Gateway lease issuance', `Stopped for this target at ${time(operation.updatedAt)}`] as [string, string]] : []),
    ['Request digest', code(operation.payloadHash)], ['Result reason', operation.error ? code(operation.error) : 'None']];
  const details = Object.entries(payload).map(([name, value]): [string, string] => [name, value === null ? 'None' : code(String(value))]);
  const followUp = 'hostId' in payload ? `<p>${link(hostPath(payload.hostId), 'Open current instance detail')}
    ${operation.type === 'session.owner.assign' ? ` · ${link(`${hostPath(payload.hostId)}#first-assignment`, 'Refresh session inventory')}` : ''}</p>`
    : 'registrationId' in payload ? `<p>${link(phonePath(payload.registrationId), 'Open current phone registration')}</p>`
      : `<p>${link(userPath(payload.accountId), 'Open current account')}</p>`;
  const auditLink = admin ? ` · ${link(`${routes.audit}/${operation.operationId}`, 'Find audit events')}` : '';
  return page('Control operation result', `${rows(fields)}${section('Requested target', rows(details))}
    ${section('Bridge deliveries', operationDeliveries(view))}
    <p>${link(operationPath(operation.operationId), 'Check the original operation ID')}${auditLink}</p>${admin ? followUp : ''}`, context, routes.operations);
}
