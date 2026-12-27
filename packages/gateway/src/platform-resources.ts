import { platformCanonicalJson } from '@dsh-mobile/protocol';
import { requirePlatform } from './platform-common.ts';
import type { PlatformControl } from './platform-control.ts';
import { accountCheck, exact, hostIdCheck, idCheck, integerCheck, operationIdCheck, positiveCheck } from './platform-http-wire.ts';
import type { PlatformStore } from './platform-store.ts';

export const resourceIdCheck = idCheck('res_');
const flag = (v: unknown): v is boolean => typeof v === 'boolean';
const label = (v: unknown): v is string => typeof v === 'string' && v.trim() === v && v.length > 0 && v.length <= 128 && !/[\u0000-\u001f\u007f]/u.test(v);
type Availability = 'online' | 'offline' | 'removed';
type AckStatus = 'applied' | 'failed' | 'unknown';
const availability = (v: unknown): v is Availability => v === 'online' || v === 'offline' || v === 'removed';
const ackStatus = (v: unknown): v is AckStatus => v === 'applied' || v === 'failed' || v === 'unknown';
const target = { operationId: operationIdCheck, resourceId: resourceIdCheck, accountId: accountCheck, granted: flag };
export interface ResourceIntent { operationId: string; hostId: string; resourceId: string; accountId: string; granted: boolean; expectedRevision: number }
export interface ResourceAck { operationId: string; resourceId: string; accountId: string; granted: boolean; revision: number; status: AckStatus }
export interface ResourceOperation extends ResourceIntent { revision: number; actorAccountId: string; requestedAt: number; state: 'pending' | 'removed' | AckStatus; ack: ResourceAck | null; ackAt: number | null }
export interface ResourceView { hostId: string; hostApproved: boolean; resourceId: string; displayName: string; resourceType: string; status: Availability; revision: number; lastReportedAt: number;
  grants: { accountId: string; desired: boolean; applied: boolean; pendingOperationId: string | null; pendingState: 'pending' | 'unknown' | null }[] }
type Filter = { hostId?: string; accountId?: string };
type Row = { operation_id: string; intent: string; actor_id: string; state: ResourceOperation['state']; requested_at: number; delivered: number; ack: string | null; ack_at: number | null };
function operationView(row: Row): ResourceOperation {
  const intent: ResourceIntent = JSON.parse(row.intent);
  return { ...intent, revision: intent.expectedRevision + 1, actorAccountId: row.actor_id, requestedAt: row.requested_at,
    state: row.state, ack: row.ack === null ? null : JSON.parse(row.ack), ackAt: row.ack_at };
}

export class PlatformResources {
  private readonly store: PlatformStore;
  private readonly control: PlatformControl;
  constructor(store: PlatformStore, control: PlatformControl) { this.store = store; this.control = control; }

  private administrator(actor: string): boolean {
    const user = this.store.db.prepare('SELECT role,status FROM platform_users WHERE account_id=?').get(actor);
    requirePlatform(user?.status === 'active', 'permission/denied');
    return user.role === 'admin';
  }

  private approvedHost(hostId: string): void { requirePlatform(this.control.hostShareKey(hostId), 'permission/denied'); }

  private row(operationId: string): Row | undefined {
    return this.store.db.prepare('SELECT * FROM platform_resource_operations WHERE operation_id=?').get(operationId) as Row | undefined;
  }

  emptyReportTime(actor: string, hostId: string): number | null {
    requirePlatform(this.administrator(actor), 'permission/denied');
    const row = this.store.db.prepare('SELECT reported_at FROM platform_resource_empty_reports WHERE host_id=?').get(hostId);
    return row ? Number(row.reported_at) : null;
  }

  report(hostId: string, body: unknown) {
    if (body && typeof body === 'object' && Object.hasOwn(body, 'resources')) {
      exact(body, { resources: (value): value is [] => Array.isArray(value) && value.length === 0 });
      return this.store.transaction(now => {
        this.approvedHost(hostId);
        // An empty report cannot implicitly remove a live registration or its grants.
        const live = this.store.db.prepare("SELECT 1 FROM platform_resource_registrations WHERE host_id=? AND status!='removed' LIMIT 1").get(hostId);
        requirePlatform(!live, 'revision/conflict');
        this.store.db.prepare(`INSERT INTO platform_resource_empty_reports VALUES (?,?)
          ON CONFLICT(host_id) DO UPDATE SET reported_at=excluded.reported_at`).run(hostId, now);
        return { reportedAt: now };
      });
    }
    const input = exact(body, { resourceId: resourceIdCheck, reportRevision: positiveCheck, status: availability, displayName: label, resourceType: label });
    return this.store.transaction(now => {
      this.approvedHost(hostId);
      const db = this.store.db;
      const key = [hostId, input.resourceId];
      const old = db.prepare('SELECT * FROM platform_resource_registrations WHERE host_id=? AND resource_id=?').get(...key);
      const receipt = { resourceId: input.resourceId, reportRevision: input.reportRevision };
      if (old?.report_revision === input.reportRevision) {
        requirePlatform(old.status === input.status && old.resource_type === input.resourceType && old.display_name === input.displayName, 'revision/conflict');
        return receipt;
      }
      requirePlatform(!old || (old.status !== 'removed' && Number(old.report_revision) < input.reportRevision && old.resource_type === input.resourceType), 'revision/conflict');
      db.prepare(`INSERT INTO platform_resource_registrations(host_id,resource_id,display_name,resource_type,status,report_revision,reported_at)
        VALUES(?,?,?,?,?,?,?) ON CONFLICT(host_id,resource_id) DO UPDATE SET display_name=excluded.display_name,
        status=excluded.status,report_revision=excluded.report_revision,reported_at=excluded.reported_at`).run(...key,input.displayName,input.resourceType,input.status,input.reportRevision,now);
      if (input.status === 'removed') {
        db.prepare(`UPDATE platform_resource_operations SET state='removed' WHERE host_id=? AND resource_id=? AND state IN ('pending','unknown')`).run(...key);
        db.prepare('UPDATE platform_resource_grants SET desired=0,applied=0,pending_id=NULL WHERE host_id=? AND resource_id=?').run(...key);
      }
      if (!old || input.status === 'removed') this.store.audit(now, `resource.${input.status === 'removed' ? 'remove' : 'register'}`,hostId,input.resourceId);
      return receipt;
    });
  }

  list(actor: string, filter: Filter = {}): ResourceView[] {
    return this.store.transaction(now => {
      const admin = this.administrator(actor);
      requirePlatform(admin || !filter.accountId || filter.accountId === actor, 'permission/denied');
      const account = admin ? filter.accountId ?? null : actor;
      const rows = this.store.db.prepare(`SELECT r.* FROM platform_resource_registrations r WHERE (? IS NULL OR host_id=?) AND
        (? IS NULL OR EXISTS(SELECT 1 FROM platform_resource_grants g WHERE g.host_id=r.host_id AND g.resource_id=r.resource_id AND account_id=?
        AND (applied=1 OR (? AND pending_id IS NOT NULL)))) ORDER BY host_id,display_name,resource_id`).all(filter.hostId ?? null,filter.hostId ?? null,account,account,Number(admin));
      const grants = this.store.db.prepare(`SELECT g.account_id,g.desired,g.applied,g.pending_id,o.state FROM platform_resource_grants g
        LEFT JOIN platform_resource_operations o ON o.operation_id=g.pending_id
        WHERE g.host_id=? AND g.resource_id=? AND (? IS NULL OR g.account_id=?) ORDER BY g.account_id`);
      return rows.map(row => {
        const hostId = String(row.host_id), resourceId = String(row.resource_id);
        const hostApproved = !!this.control.hostShareKey(hostId);
        const status = row.status === 'online' && (this.control.hostContact(hostId, now).contact !== 'online' || !hostApproved) ? 'offline' : row.status as Availability;
        return { hostId, hostApproved, resourceId, displayName: String(row.display_name), resourceType: String(row.resource_type), status,
          revision: Number(row.revision), lastReportedAt: Number(row.reported_at), grants: grants.all(hostId,resourceId,admin ? null : actor,actor).map(g => ({
            accountId: String(g.account_id), desired: !!g.desired, applied: !!g.applied, pendingOperationId: g.pending_id as string | null,
            pendingState: !g.pending_id ? null : g.state === 'pending' ? 'pending' as const : 'unknown' as const })) };
      });
    });
  }

  setGrant(actor: string, body: ResourceIntent): ResourceOperation {
    const intent = exact(body, { ...target, hostId: hostIdCheck, expectedRevision: integerCheck });
    return this.store.transaction(now => {
      requirePlatform(this.administrator(actor), 'permission/denied');
      const db = this.store.db;
      const encoded = platformCanonicalJson(intent);
      const prior = this.row(intent.operationId);
      if (prior) {
        requirePlatform(prior.actor_id === actor && prior.intent === encoded, 'operation/conflict');
        return operationView(prior);
      }
      this.approvedHost(intent.hostId);
      const key = [intent.hostId,intent.resourceId];
      const resource = db.prepare('SELECT status,revision FROM platform_resource_registrations WHERE host_id=? AND resource_id=?').get(...key);
      requirePlatform(resource && resource.status !== 'removed', 'resource/not-found');
      requirePlatform(resource.revision === intent.expectedRevision && positiveCheck(intent.expectedRevision + 1), 'revision/conflict');
      const account = db.prepare('SELECT status FROM platform_users WHERE account_id=?').get(intent.accountId);
      requirePlatform(account && (!intent.granted || account.status === 'active'), 'permission/denied');
      const grantKey = [...key,intent.accountId];
      const previous = db.prepare('SELECT applied,pending_id FROM platform_resource_grants WHERE host_id=? AND resource_id=? AND account_id=?').get(...grantKey);
      requirePlatform(!previous?.pending_id && !!previous?.applied !== intent.granted, 'operation/conflict');
      db.prepare(`INSERT INTO platform_resource_grants VALUES(?,?,?,?,0,?) ON CONFLICT(host_id,resource_id,account_id) DO UPDATE SET
        desired=excluded.desired,pending_id=excluded.pending_id`).run(...grantKey,Number(intent.granted),intent.operationId);
      db.prepare('UPDATE platform_resource_registrations SET revision=revision+1 WHERE host_id=? AND resource_id=?').run(...key);
      db.prepare(`INSERT INTO platform_resource_operations(operation_id,host_id,resource_id,account_id,actor_id,intent,requested_at,state)
        VALUES(?,?,?,?,?,?,?,'pending')`).run(intent.operationId,...grantKey,actor,encoded,now);
      this.store.audit(now, intent.granted ? 'resource.grant' : 'resource.revoke',actor,intent.resourceId,intent.operationId);
      return operationView(this.row(intent.operationId)!);
    });
  }

  operation(actor: string, operationId: string): ResourceOperation | null {
    return this.store.transaction(() => {
      requirePlatform(this.administrator(actor), 'permission/denied');
      const row = this.row(operationId);
      return row ? operationView(row) : null;
    });
  }

  operations(actor: string, filter: Filter = {}): ResourceOperation[] {
    return this.store.transaction(() => {
      requirePlatform(this.administrator(actor), 'permission/denied');
      return (this.store.db.prepare(`SELECT * FROM platform_resource_operations WHERE (? IS NULL OR host_id=?) AND (? IS NULL OR account_id=?)
        ORDER BY requested_at DESC,rowid DESC`).all(filter.hostId ?? null,filter.hostId ?? null,filter.accountId ?? null,filter.accountId ?? null) as Row[]).map(operationView);
    });
  }

  poll(hostId: string) {
    return this.store.transaction(() => {
      this.approvedHost(hostId);
      const rows = this.store.db.prepare(`SELECT * FROM platform_resource_operations WHERE host_id=? AND state='pending' ORDER BY rowid LIMIT 16`).all(hostId) as Row[];
      const delivered = this.store.db.prepare('UPDATE platform_resource_operations SET delivered=1 WHERE operation_id=?');
      const operations = rows.map(row => {
        delivered.run(row.operation_id);
        const intent: ResourceIntent = JSON.parse(row.intent);
        return { ...intent, revision: intent.expectedRevision + 1 };
      });
      return { operations };
    });
  }

  ack(hostId: string, body: unknown): ResourceOperation {
    const ack = exact(body, { ...target, revision: positiveCheck, status: ackStatus });
    return this.store.transaction(now => {
      this.approvedHost(hostId);
      const row = this.row(ack.operationId);
      requirePlatform(row && row.delivered, 'resource/not-found');
      const op = operationView(row);
      requirePlatform(op.hostId === hostId && op.resourceId === ack.resourceId && op.accountId === ack.accountId && op.granted === ack.granted && op.revision === ack.revision, 'operation/conflict');
      const bytes = platformCanonicalJson(ack);
      if (row.ack === bytes) return op;
      requirePlatform(op.state === 'pending' || (op.state === 'unknown' && ack.status !== 'unknown'), 'operation/conflict');
      const db = this.store.db;
      if (ack.status !== 'unknown') {
        const changed = db.prepare(`UPDATE platform_resource_grants SET applied=CASE WHEN ?='applied' THEN desired ELSE applied END,
          desired=CASE WHEN ?='failed' THEN applied ELSE desired END,pending_id=NULL WHERE host_id=? AND resource_id=? AND account_id=? AND pending_id=?`)
          .run(ack.status,ack.status,hostId,op.resourceId,op.accountId,op.operationId);
        requirePlatform(changed.changes === 1, 'operation/conflict');
      }
      db.prepare('UPDATE platform_resource_operations SET state=?,ack=?,ack_at=? WHERE operation_id=?').run(ack.status,bytes,now,op.operationId);
      this.store.audit(now,`resource.ack.${ack.status}`,hostId,op.resourceId,op.operationId);
      return operationView(this.row(op.operationId)!);
    });
  }
}
