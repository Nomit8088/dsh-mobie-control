import type { IncomingMessage } from 'node:http';
import type { SQLInputValue } from 'node:sqlite';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import {
  APP_EVENT_STREAM_AUTH_TIMEOUT_MS,
  APP_EVENT_STREAM_CLOSE_CODES,
  APP_EVENT_STREAM_HEARTBEAT_MS,
  APP_EVENT_STREAM_HELLO,
  APP_EVENT_STREAM_MAX_BYTES,
  APP_EVENT_STREAM_MAX_LIFETIME_MS,
  APP_EVENT_STREAM_MAX_RETAINED_PER_ACCOUNT,
  APP_EVENT_STREAM_PATH,
  APP_EVENT_STREAM_PROTOCOL,
  APP_EVENT_STREAM_RETENTION_MS,
  APP_EVENT_STREAM_TIMEOUT_MS,
  appEventTargetKey,
  isAppEventUrgentKind,
  isValidAppEventTargetKey,
  parseAppEventClientFrame,
  parseAppEventServerFrame,
  parseAppEventTarget,
  platformCanonicalJson,
  type AppEventBotGroupTarget,
  type AppEventBotTarget,
  type AppEventClientState,
  type AppEventDomain,
  type AppEventDshTarget,
  type AppEventKind,
  type AppEventRevokedFrame,
  type AppEventServerFrame,
  type AppEventSignalFrame,
  type AppEventTarget,
} from '@dsh-mobile/protocol';
import type { PlatformAuth } from './platform-auth.ts';
import type { PlatformBots } from './platform-bots.ts';
import { PlatformHttpError, requirePlatform, sha256 } from './platform-common.ts';
import type { PlatformControl } from './platform-control.ts';
import { header } from './platform-http-wire.ts';
import { PlatformProofs, type ProofIdentity } from './platform-proof.ts';
import type { PlatformStore } from './platform-store.ts';

const MAX_CONNECTIONS = 128;
const MAX_CONNECTIONS_PER_ACCOUNT = 8;
const MAINTENANCE_INTERVAL_MS = 60_000;
const HELLO_BODY_DIGEST = sha256(platformCanonicalJson(APP_EVENT_STREAM_HELLO));

type AppEventRow = {
  account_id: string;
  seq: number;
  event_id: string;
  domain: AppEventDomain;
  kind: AppEventKind;
  urgent: number;
  target_json: string;
  occurred_at: number;
  expires_at: number;
  revoked: number;
  revoked_at: number | null;
  retain_until: number;
};

type ActiveConnection = {
  readonly privateApproval: boolean;
  readonly ws: WebSocket;
  readonly accountId: string;
  readonly loginSessionId: string;
  readonly registrationId: string;
  readonly registrationEpoch: number;
  readonly accountEpoch: number;
  readonly deviceId: string;
  readonly deviceKeyFingerprint: string;
  clientState: AppEventClientState;
  close(code?: number, reason?: string): void;
};

export interface RecordAppEventSignalInput {
  readonly privateApproval?: true;
  readonly accountId: string;
  readonly eventId: string;
  readonly domain: AppEventDomain;
  readonly kind: AppEventKind;
  readonly target: AppEventTarget;
  readonly occurredAt: number;
  readonly expiresAt: number;
  readonly urgent?: boolean;
}

// Keep the capability fence on disk through replay/revocation. Older readers reject
// this envelope as an invalid target on rollback. Never send it over the wire.
function storedTarget(row: AppEventRow): { privateApproval: boolean; target: unknown } {
  const value = JSON.parse(row.target_json);
  return row.domain === 'bot' && row.kind === 'bot/confirm-request' && value?.privateApproval === true
    ? { privateApproval: true, target: value.target } : { privateApproval: false, target: value };
}

export interface PlatformAppEventsOptions {
  readonly expectedHost: string;
  readonly heartbeatMs?: number;
  readonly idleTimeoutMs?: number;
  readonly authTimeoutMs?: number;
  readonly maxLifetimeMs?: number;
  readonly maxRetainedPerAccount?: number;
  readonly retentionMs?: number;
}

/**
 * Gateway unified lightweight App event stream (`GET /api/v1/app/events`).
 *
 * Security invariants:
 *  - Zero content: stores and emits ONLY desensitized event coordinates.
 *  - Query-free URL + first-frame `event/auth` reusing platform login tokens and
 *    single-use `app-proof` device PoP (zero second credential system).
 *  - Immediate synchronous disconnect on logout, password change, account disable,
 *    or phone registration disable/revoke.
 *  - Live authorization re-check on both replay and live fanout.
 */
export class PlatformAppEvents {
  private readonly store: PlatformStore;
  private readonly auth: PlatformAuth;
  private readonly control: PlatformControl;
  private readonly bots: PlatformBots;
  private readonly proofs: PlatformProofs;
  private readonly expectedHost: string;
  private readonly heartbeatMs: number;
  private readonly idleTimeoutMs: number;
  private readonly authTimeoutMs: number;
  private readonly maxLifetimeMs: number;
  private readonly maxRetainedPerAccount: number;
  private readonly retentionMs: number;

  private readonly wss: WebSocketServer;
  private readonly connections = new Set<ActiveConnection>();
  private readonly pendingSockets = new Set<WebSocket>();
  private maintenanceTimer?: NodeJS.Timeout;
  private stopped = false;

  constructor(
    store: PlatformStore,
    auth: PlatformAuth,
    control: PlatformControl,
    bots: PlatformBots,
    options: PlatformAppEventsOptions,
  ) {
    this.store = store;
    this.auth = auth;
    this.control = control;
    this.bots = bots;
    this.proofs = new PlatformProofs(store);
    this.expectedHost = options.expectedHost;
    this.heartbeatMs = options.heartbeatMs ?? APP_EVENT_STREAM_HEARTBEAT_MS;
    this.idleTimeoutMs = options.idleTimeoutMs ?? APP_EVENT_STREAM_TIMEOUT_MS;
    this.authTimeoutMs = options.authTimeoutMs ?? APP_EVENT_STREAM_AUTH_TIMEOUT_MS;
    this.maxLifetimeMs = options.maxLifetimeMs ?? APP_EVENT_STREAM_MAX_LIFETIME_MS;
    this.maxRetainedPerAccount = options.maxRetainedPerAccount ?? APP_EVENT_STREAM_MAX_RETAINED_PER_ACCOUNT;
    this.retentionMs = options.retentionMs ?? APP_EVENT_STREAM_RETENTION_MS;
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: APP_EVENT_STREAM_MAX_BYTES,
      perMessageDeflate: false,
      handleProtocols: protocols => (protocols.has(APP_EVENT_STREAM_PROTOCOL) ? APP_EVENT_STREAM_PROTOCOL : false),
    });
  }

  private get<T>(sql: string, ...args: SQLInputValue[]): T | undefined {
    return this.store.db.prepare(sql).get(...args) as T | undefined;
  }

  private all<T>(sql: string, ...args: SQLInputValue[]): T[] {
    return this.store.db.prepare(sql).all(...args) as T[];
  }

  private run(sql: string, ...args: SQLInputValue[]) {
    return this.store.db.prepare(sql).run(...args);
  }

  private nextSeq(accountId: string): number {
    const row = this.get<{ last_seq: number }>(
      `INSERT INTO platform_app_event_seq(account_id, last_seq) VALUES(?, 1)
       ON CONFLICT(account_id) DO UPDATE SET last_seq = last_seq + 1
       RETURNING last_seq`,
      accountId,
    );
    return row!.last_seq;
  }

  private pruneAccount(accountId: string, now: number): void {
    this.run('DELETE FROM platform_app_events WHERE account_id=? AND retain_until<=?', accountId, now);
    this.run(
      `DELETE FROM platform_app_events WHERE account_id=? AND seq <= (
         SELECT seq FROM platform_app_events WHERE account_id=? ORDER BY seq DESC LIMIT 1 OFFSET ?
       )`,
      accountId,
      accountId,
      this.maxRetainedPerAccount,
    );
  }

  private latestSeq(accountId: string): number {
    return this.get<{ last_seq: number }>('SELECT last_seq FROM platform_app_event_seq WHERE account_id=?', accountId)?.last_seq ?? 0;
  }

  private minSeq(accountId: string): number | null {
    const row = this.get<{ min_seq: number | null }>('SELECT min(seq) AS min_seq FROM platform_app_events WHERE account_id=?', accountId);
    return row?.min_seq ?? null;
  }

  private sendFrame(ws: WebSocket, frame: AppEventServerFrame): boolean {
    if (ws.readyState !== WebSocket.OPEN) return false;
    const text = JSON.stringify(frame);
    if (Buffer.byteLength(text, 'utf8') > APP_EVENT_STREAM_MAX_BYTES) return false;
    ws.send(text, () => undefined);
    return true;
  }

  private isConnectionAuthorized(conn: ActiveConnection, now: number): boolean {
    const user = this.get<{ status: string; account_epoch: number }>(
      'SELECT status, account_epoch FROM platform_users WHERE account_id=?',
      conn.accountId,
    );
    if (!user || user.status !== 'active' || user.account_epoch !== conn.accountEpoch) return false;
    const login = this.get<{ account_id: string; device_key_fingerprint: string; revoked_at: number | null; absolute_expires_at: number }>(
      'SELECT account_id, device_key_fingerprint, revoked_at, absolute_expires_at FROM platform_login_sessions WHERE login_session_id=?',
      conn.loginSessionId,
    );
    if (
      !login ||
      login.account_id !== conn.accountId ||
      login.device_key_fingerprint !== conn.deviceKeyFingerprint ||
      login.revoked_at !== null ||
      login.absolute_expires_at <= now
    ) {
      return false;
    }
    const phone = this.control.overlayPhone(conn.accountId, conn.registrationId);
    if (
      !phone ||
      phone.deviceId !== conn.deviceId ||
      phone.deviceKeyFingerprint !== conn.deviceKeyFingerprint ||
      phone.status !== 'enabled' ||
      phone.approval !== 'approved' ||
      phone.registrationEpoch !== conn.registrationEpoch
    ) {
      return false;
    }
    return true;
  }

  private isSignalAuthorized(accountId: string, domain: AppEventDomain, kind: AppEventKind, eventId: string, target: AppEventTarget, now: number): boolean {
    if (domain === 'dsh') {
      const dsh = target as AppEventDshTarget;
      const elig = this.control.webhookAccountEligibility(dsh.hostId, accountId, now);
      if (!elig) return false;
      const ev = this.get<{ revoked: number; expires_at: number; policy_revision: number | null; acl_revision: number | null }>(
        'SELECT revoked, expires_at, policy_revision, acl_revision FROM platform_push_events WHERE host_id=? AND event_id=?',
        dsh.hostId,
        eventId,
      );
      if (ev) {
        if (ev.revoked === 1 || ev.expires_at <= now || ev.policy_revision !== elig.policyRevision) return false;
        if (ev.acl_revision !== null) {
          const acl = this.get<{ revision: number }>('SELECT revision FROM platform_push_acl WHERE host_id=? AND session_id=?', dsh.hostId, dsh.sessionId);
          if (acl?.revision !== ev.acl_revision) return false;
        }
      }
      return true;
    }

    if (domain === 'bot') {
      const bot = target as AppEventBotTarget;
      const elig = this.bots.botWebhookAccountEligibility(bot.nodeId, bot.botId, accountId, now);
      if (!elig) return false;
      const ev = this.get<{ revoked: number; expires_at: number; policy_revision: number | null }>(
        'SELECT revoked, expires_at, policy_revision FROM platform_bot_push_events WHERE node_id=? AND event_id=?',
        bot.nodeId,
        eventId,
      );
      if (ev && (ev.revoked === 1 || ev.expires_at <= now || ev.policy_revision !== elig.policyRevision)) {
        return false;
      }
      return true;
    }

    const group = target as AppEventBotGroupTarget;
    if (group.shared && kind === 'bot/group-confirm-request') return false;
    const account = this.get<{ status: string; account_epoch: number }>(
      'SELECT status, account_epoch FROM platform_users WHERE account_id=?',
      accountId,
    );
    if (account?.status !== 'active') return false;
    const node = this.get<{ approval: string; status: string; node_epoch: number }>(
      'SELECT approval, status, node_epoch FROM platform_bot_nodes WHERE node_id=?',
      group.nodeId,
    );
    if (!node || node.approval !== 'approved' || node.status !== 'enabled') return false;
    const accountPolicy = this.get<{ node_id: string; status: string; multi: number | null }>(
      `SELECT node_id, status, json_extract(permissions_json,'$.multiUserGroups') AS multi
       FROM platform_bot_account_policies WHERE account_id=?`,
      accountId,
    );
    if (!accountPolicy || accountPolicy.status !== 'enabled' || accountPolicy.node_id !== group.nodeId) return false;
    let policy;
    try {
      policy = this.bots.botPushPolicy(group.nodeId, now);
    } catch {
      return false;
    }
    if (policy.nodeStatus !== 'enabled' || policy.nodeApproval !== 'approved' || policy.nodeEpoch !== node.node_epoch) return false;
    const appliedAccount = policy.accountPolicies.find(a => a.accountId === accountId);
    if (appliedAccount?.status !== 'enabled') return false;

    const ev = this.get<{ revoked: number; expires_at: number; policy_revision: number | null; sender_account_id: string | null }>(
      'SELECT revoked, expires_at, policy_revision, sender_account_id FROM platform_bot_group_push_events WHERE node_id=? AND event_id=?',
      group.nodeId,
      eventId,
    );
    if (ev && (ev.revoked === 1 || ev.expires_at <= now || ev.policy_revision !== policy.policyRevision)) return false;

    if (group.shared) {
      if (accountPolicy.multi !== 1 || appliedAccount.permissions.multiUserGroups !== true) return false;
      if (ev?.sender_account_id && ev.sender_account_id === accountId) return false;
      const gRow = this.get<{ node_id: string; owner_account_id: string; status: string; group_epoch: number }>(
        'SELECT node_id, owner_account_id, status, group_epoch FROM platform_bot_groups WHERE group_id=?',
        group.groupId,
      );
      if (!gRow || gRow.status !== 'active' || gRow.node_id !== group.nodeId) return false;
      const ownerActive = this.get<{ ok: number }>(
        `SELECT 1 AS ok FROM platform_users u
         JOIN platform_bot_account_policies p ON p.account_id=u.account_id
         WHERE u.account_id=? AND u.status='active' AND p.node_id=? AND p.status='enabled'
           AND json_extract(p.permissions_json,'$.multiUserGroups')=1`,
        gRow.owner_account_id,
        group.nodeId,
      );
      if (!ownerActive) return false;
      const member = this.get<{ status: string; member_epoch: number }>(
        'SELECT status, member_epoch FROM platform_bot_group_members WHERE group_id=? AND account_id=?',
        group.groupId,
        accountId,
      );
      if (!member || member.status !== 'active') return false;
      const appliedGroup = policy.sharedGroups?.find(g => g.groupId === group.groupId && g.groupEpoch === gRow.group_epoch);
      const appliedMember = appliedGroup?.members.find(m => m.accountId === accountId);
      if (!appliedGroup || !appliedMember || appliedMember.memberEpoch !== member.member_epoch || appliedMember.accountEpoch !== account.account_epoch) {
        return false;
      }
      return true;
    }

    if (this.get("SELECT 1 FROM platform_bot_groups WHERE group_id=? AND status='active'", group.groupId)) return false;
    return true;
  }

  private buildSignalFrame(row: AppEventRow, replay: boolean): AppEventSignalFrame | null {
    let parsedJson: unknown;
    try {
      parsedJson = storedTarget(row).target;
    } catch {
      return null;
    }
    const target = parseAppEventTarget(row.domain, row.kind, parsedJson);
    if (!target) return null;
    const raw: Record<string, unknown> = {
      t: 'event/signal',
      seq: row.seq,
      eventId: row.event_id,
      domain: row.domain,
      kind: row.kind,
      urgent: row.urgent === 1,
      occurredAt: row.occurred_at,
      expiresAt: row.expires_at,
      target,
      ...(replay ? { replay: true } : {}),
    };
    const frame = parseAppEventServerFrame(raw);
    return frame?.t === 'event/signal' ? frame : null;
  }

  private buildRevokedFrame(row: AppEventRow): AppEventRevokedFrame | null {
    let parsedJson: unknown;
    try {
      parsedJson = storedTarget(row).target;
    } catch {
      return null;
    }
    let targetKey: string | null = null;
    if (parsedJson && typeof parsedJson === 'object' && !Array.isArray(parsedJson) && typeof (parsedJson as Record<string, unknown>).targetKey === 'string') {
      const candidate = (parsedJson as Record<string, unknown>).targetKey as string;
      if (isValidAppEventTargetKey(row.domain, candidate)) targetKey = candidate;
    } else {
      const target = parseAppEventTarget(row.domain, row.kind, parsedJson);
      if (target) targetKey = appEventTargetKey(row.domain, target);
    }
    if (!targetKey) return null;
    const frame = parseAppEventServerFrame({
      t: 'event/revoked',
      seq: row.seq,
      eventId: row.event_id,
      domain: row.domain,
      targetKey,
      revokedAt: row.revoked_at ?? row.occurred_at,
    });
    return frame?.t === 'event/revoked' ? frame : null;
  }

  private scheduleBroadcast(accountId: string, seq: number): void {
    queueMicrotask(() => {
      if (this.stopped || this.connections.size === 0) return;
      let row: AppEventRow | undefined;
      let now: number;
      try {
        now = this.store.trustedNow();
        row = this.get<AppEventRow>('SELECT * FROM platform_app_events WHERE account_id=? AND seq=?', accountId, seq);
      } catch {
        return;
      }
      if (!row) return;
      let stored;
      try { stored = storedTarget(row); } catch { return; }
      const targets = [...this.connections].filter(conn => conn.accountId === accountId && (!stored.privateApproval || conn.privateApproval));
      if (targets.length === 0) return;

      let frame: AppEventServerFrame | null = null;
      if (row.revoked === 1) {
        frame = this.buildRevokedFrame(row);
      } else {
        if (row.expires_at <= now) return;
        const parsedTarget = parseAppEventTarget(row.domain, row.kind, stored.target);
        if (!parsedTarget) return;
        if (!this.isSignalAuthorized(accountId, row.domain, row.kind, row.event_id, parsedTarget, now)) return;
        frame = this.buildSignalFrame(row, false);
      }
      if (!frame) return;

      for (const conn of targets) {
        let valid = false;
        try {
          valid = this.isConnectionAuthorized(conn, now);
        } catch {
          valid = false;
        }
        if (!valid) {
          conn.close(APP_EVENT_STREAM_CLOSE_CODES.REVOKED, 'revoked');
          continue;
        }
        this.sendFrame(conn.ws, frame);
      }
    });
  }

  /**
   * Persist one desensitized event inside the caller's authority transaction and
   * schedule live delivery ONLY after commit (re-read inside microtask).
   */
  recordSignal(input: RecordAppEventSignalInput, now: number): void {
    if (input.expiresAt <= now) return;
    const target = parseAppEventTarget(input.domain, input.kind, input.target);
    if (!target) return;
    const existing = this.get<{ seq: number }>(
      'SELECT seq FROM platform_app_events WHERE account_id=? AND event_id=?',
      input.accountId,
      input.eventId,
    );
    if (existing) return;
    const seq = this.nextSeq(input.accountId);
    const urgent = (input.urgent ?? isAppEventUrgentKind(input.kind)) ? 1 : 0;
    const retainUntil = Math.max(input.expiresAt, now) + this.retentionMs;
    this.run(
      `INSERT INTO platform_app_events(
         account_id, seq, event_id, domain, kind, urgent, target_json, occurred_at, expires_at, revoked, revoked_at, retain_until
       ) VALUES(?,?,?,?,?,?,?,?,?,0,NULL,?)`,
      input.accountId,
      seq,
      input.eventId,
      input.domain,
      input.kind,
      urgent,
      platformCanonicalJson(input.privateApproval ? { privateApproval: true, target } : target),
      input.occurredAt,
      input.expiresAt,
      retainUntil,
    );
    this.pruneAccount(input.accountId, now);
    this.scheduleBroadcast(input.accountId, seq);
  }

  recordRevoked(
    accountId: string,
    domain: AppEventDomain,
    eventId: string,
    targetKey: string,
    revokedAt: number,
    expiresAt: number,
  ): void {
    if (!isValidAppEventTargetKey(domain, targetKey)) return;
    const retainUntil = Math.max(expiresAt, revokedAt) + this.retentionMs;
    const existing = this.get<{ seq: number; revoked: number }>(
      'SELECT seq, revoked FROM platform_app_events WHERE account_id=? AND event_id=?',
      accountId,
      eventId,
    );
    if (existing?.revoked === 1) return;
    const seq = this.nextSeq(accountId);
    if (existing) {
      this.run(
        `UPDATE platform_app_events SET seq=?, revoked=1, revoked_at=?, retain_until=max(retain_until, ?)
         WHERE account_id=? AND event_id=?`,
        seq,
        revokedAt,
        retainUntil,
        accountId,
        eventId,
      );
    } else {
      const placeholderKind: AppEventKind =
        domain === 'dsh' ? 'approval/request' : domain === 'bot' ? 'bot/confirm-request' : 'bot/group-confirm-request';
      const frameCheck = parseAppEventServerFrame({
        t: 'event/revoked',
        seq,
        eventId,
        domain,
        targetKey,
        revokedAt,
      });
      if (!frameCheck) return;
      this.run(
        `INSERT INTO platform_app_events(
           account_id, seq, event_id, domain, kind, urgent, target_json, occurred_at, expires_at, revoked, revoked_at, retain_until
         ) VALUES(?,?,?,?,?,0,?,?,?,1,?,?)`,
        accountId,
        seq,
        eventId,
        domain,
        placeholderKind,
        platformCanonicalJson({ targetKey }),
        revokedAt,
        Math.max(expiresAt, revokedAt + 1),
        revokedAt,
        retainUntil,
      );
    }
    this.pruneAccount(accountId, revokedAt);
    this.scheduleBroadcast(accountId, seq);
  }

  recordRevokedByEventId(
    domain: AppEventDomain,
    eventId: string,
    targetKey: string,
    revokedAt: number,
    expiresAt: number,
    fallbackAccountId?: string | null,
  ): void {
    const accounts = new Set(
      this.all<{ account_id: string }>(
        'SELECT DISTINCT account_id FROM platform_app_events WHERE event_id=? AND domain=?',
        eventId,
        domain,
      ).map(row => row.account_id),
    );
    if (fallbackAccountId) accounts.add(fallbackAccountId);
    for (const accountId of accounts) {
      this.recordRevoked(accountId, domain, eventId, targetKey, revokedAt, expiresAt);
    }
  }

  /** Mark all shared-group signals for removed/left/dissolved members revoked and notify active streams. */
  revokeGroupMembers(groupId: string, accountIds: readonly string[], now: number): void {
    for (const accountId of accountIds) {
      const rows = this.all<{ event_id: string; expires_at: number; target_json: string }>(
        "SELECT event_id, expires_at, target_json FROM platform_app_events WHERE account_id=? AND domain='bot-group' AND revoked=0",
        accountId,
      );
      for (const row of rows) {
        let parsed: Record<string, unknown> | null = null;
        try {
          const val: unknown = JSON.parse(row.target_json);
          parsed = val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : null;
        } catch {
          parsed = null;
        }
        if (parsed && parsed.shared === true && parsed.groupId === groupId && typeof parsed.nodeId === 'string') {
          this.recordRevoked(accountId, 'bot-group', row.event_id, `shared:${parsed.nodeId}:${groupId}`, now, row.expires_at);
        }
      }
    }
  }

  getAppStreamPresence(accountId: string, registrationId?: string): { online: boolean; foreground: boolean; background: boolean } {
    let now: number;
    try {
      now = this.store.trustedNow();
    } catch {
      return { online: false, foreground: false, background: false };
    }
    let foreground = false;
    let background = false;
    for (const conn of [...this.connections]) {
      if (conn.accountId !== accountId) continue;
      if (registrationId !== undefined && conn.registrationId !== registrationId) continue;
      let valid = false;
      try {
        valid = this.isConnectionAuthorized(conn, now);
      } catch {
        valid = false;
      }
      if (!valid) {
        conn.close(APP_EVENT_STREAM_CLOSE_CODES.REVOKED, 'revoked');
        continue;
      }
      if (conn.clientState === 'foreground') foreground = true;
      else background = true;
    }
    return { online: foreground || background, foreground, background };
  }

  hasOnlineAppStream(accountId: string, registrationId?: string): boolean {
    return this.getAppStreamPresence(accountId, registrationId).online;
  }

  disconnectAccount(accountId: string): void {
    for (const conn of [...this.connections]) {
      if (conn.accountId === accountId) {
        conn.close(APP_EVENT_STREAM_CLOSE_CODES.REVOKED, 'account-revoked');
      }
    }
  }

  disconnectLogin(loginSessionId: string): void {
    for (const conn of [...this.connections]) {
      if (conn.loginSessionId === loginSessionId) {
        conn.close(APP_EVENT_STREAM_CLOSE_CODES.REVOKED, 'login-revoked');
      }
    }
  }

  disconnectRegistration(registrationId: string): void {
    for (const conn of [...this.connections]) {
      if (conn.registrationId === registrationId) {
        conn.close(APP_EVENT_STREAM_CLOSE_CODES.REVOKED, 'registration-revoked');
      }
    }
  }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => socket.destroy());
    try {
      requirePlatform(!this.stopped && req.url === APP_EVENT_STREAM_PATH && req.method === 'GET', 'resource/not-found');
      requirePlatform(req.socket.remoteAddress === '127.0.0.1' && header(req, 'host') === this.expectedHost, 'permission/denied');
      requirePlatform(!header(req, 'origin') && !header(req, 'cookie') && !header(req, 'authorization'), 'auth/invalid');
      const requestedProtocol = header(req, 'sec-websocket-protocol');
      requirePlatform(requestedProtocol === undefined || requestedProtocol === APP_EVENT_STREAM_PROTOCOL, 'request/invalid');
      requirePlatform(this.connections.size + this.pendingSockets.size < MAX_CONNECTIONS, 'rate/limited');

      this.wss.handleUpgrade(req, socket, head, ws => {
        if (this.stopped) {
          ws.close(1001, 'shutdown');
          return;
        }
        this.pendingSockets.add(ws);
        let activeConn: ActiveConnection | null = null;
        let authFinished = false;
        let closed = false;
        let pingTimer: NodeJS.Timeout | undefined;
        let idleTimer: NodeJS.Timeout | undefined;
        let lifetimeTimer: NodeJS.Timeout | undefined;

        const authTimer = setTimeout(() => {
          if (authFinished || closed) return;
          this.sendFrame(ws, { t: 'event/error', code: 'auth/timeout' });
          close(APP_EVENT_STREAM_CLOSE_CODES.TIMEOUT, 'auth-timeout');
        }, this.authTimeoutMs);
        authTimer.unref();

        const close = (code = 1000, reason = '') => {
          if (closed) return;
          closed = true;
          clearTimeout(authTimer);
          if (pingTimer) clearInterval(pingTimer);
          if (idleTimer) clearTimeout(idleTimer);
          if (lifetimeTimer) clearTimeout(lifetimeTimer);
          this.pendingSockets.delete(ws);
          if (activeConn) this.connections.delete(activeConn);
          try {
            if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
              ws.close(code, reason.slice(0, 120));
            }
          } catch {
            try { ws.terminate(); } catch { /* ignore */ }
          }
        };

        ws.on('error', () => close(1006, 'error'));
        ws.on('close', () => close(1000, 'closed'));

        ws.on('message', (data, isBinary) => {
          if (closed) return;
          if (isBinary) {
            this.sendFrame(ws, { t: 'event/error', code: 'request/invalid' });
            close(APP_EVENT_STREAM_CLOSE_CODES.PROTOCOL_ERROR, 'binary-unsupported');
            return;
          }
          const raw = Array.isArray(data)
            ? Buffer.concat(data)
            : Buffer.isBuffer(data)
              ? data
              : Buffer.from(data);
          if (raw.byteLength > APP_EVENT_STREAM_MAX_BYTES) {
            this.sendFrame(ws, { t: 'event/error', code: 'request/invalid' });
            close(APP_EVENT_STREAM_CLOSE_CODES.PROTOCOL_ERROR, 'frame-too-large');
            return;
          }
          let parsedJson: unknown;
          try {
            parsedJson = JSON.parse(raw.toString('utf8'));
          } catch {
            this.sendFrame(ws, { t: 'event/error', code: 'request/invalid' });
            close(APP_EVENT_STREAM_CLOSE_CODES.PROTOCOL_ERROR, 'invalid-json');
            return;
          }
          const frame = parseAppEventClientFrame(parsedJson);
          if (!frame) {
            this.sendFrame(ws, { t: 'event/error', code: 'request/invalid' });
            close(authFinished ? APP_EVENT_STREAM_CLOSE_CODES.PROTOCOL_ERROR : APP_EVENT_STREAM_CLOSE_CODES.AUTH_FAILED, 'invalid-frame');
            return;
          }

          if (!authFinished) {
            if (frame.t !== 'event/auth') {
              this.sendFrame(ws, { t: 'event/error', code: 'auth/invalid' });
              close(APP_EVENT_STREAM_CLOSE_CODES.AUTH_FAILED, 'auth-required');
              return;
            }
            try {
              this.store.rate('app-events:auth', 600, 60_000);
              const principal = this.auth.appAccessPrincipal(frame.loginToken);
              requirePlatform(principal, 'auth/invalid');
              const deviceRow = this.get<{ device_id: string; public_key: string; key_fingerprint: string }>(
                'SELECT device_id, public_key, key_fingerprint FROM platform_login_devices WHERE login_session_id=?',
                principal.loginSessionId,
              );
              requirePlatform(
                deviceRow &&
                deviceRow.device_id === frame.deviceId &&
                deviceRow.key_fingerprint === principal.deviceKeyFingerprint,
                'auth/invalid',
              );
              const phone = this.control.overlayPhone(principal.account.accountId, frame.registrationId);
              requirePlatform(
                phone &&
                phone.deviceId === frame.deviceId &&
                phone.deviceKeyFingerprint === deviceRow.key_fingerprint &&
                phone.status === 'enabled' &&
                phone.approval === 'approved',
                'device/not-approved',
              );

              const identityFn = (): ProofIdentity => {
                const livePrincipal = this.auth.appAccessPrincipal(frame.loginToken, deviceRow.key_fingerprint);
                requirePlatform(livePrincipal && livePrincipal.loginSessionId === principal.loginSessionId, 'auth/invalid');
                const livePhone = this.control.overlayPhone(livePrincipal.account.accountId, frame.registrationId);
                requirePlatform(
                  livePhone &&
                  livePhone.deviceId === frame.deviceId &&
                  livePhone.deviceKeyFingerprint === deviceRow.key_fingerprint &&
                  livePhone.status === 'enabled' &&
                  livePhone.approval === 'approved',
                  'device/not-approved',
                );
                return {
                  issuer: frame.deviceId,
                  publicKey: deviceRow.public_key,
                  keyFingerprint: deviceRow.key_fingerprint,
                  loginSessionId: livePrincipal.loginSessionId,
                  subject: null,
                  registrationId: frame.registrationId,
                };
              };

              const replayInfo = this.proofs.consume(
                frame.proof.payload.challenge.challengeId,
                frame.proof,
                {
                  path: APP_EVENT_STREAM_PATH,
                  method: 'GET',
                  purpose: 'app-register',
                  host: false,
                  bodyDigest: HELLO_BODY_DIGEST,
                },
                identityFn,
                now => {
                  const accountRow = this.get<{ status: string; account_epoch: number }>(
                    'SELECT status, account_epoch FROM platform_users WHERE account_id=?',
                    principal.account.accountId,
                  );
                  requirePlatform(accountRow?.status === 'active', 'auth/invalid');
                  const livePhone = this.control.overlayPhone(principal.account.accountId, frame.registrationId);
                  requirePlatform(livePhone?.status === 'enabled' && livePhone.approval === 'approved', 'device/not-approved');
                  this.pruneAccount(principal.account.accountId, now);
                  const latest = this.latestSeq(principal.account.accountId);
                  const min = this.minSeq(principal.account.accountId);
                  const truncated =
                    frame.afterSeq !== undefined &&
                    frame.afterSeq < latest &&
                    (min === null || frame.afterSeq + 1 < min);
                  const rows =
                    frame.afterSeq !== undefined
                      ? this.all<AppEventRow>(
                          `SELECT * FROM platform_app_events
                           WHERE account_id=? AND seq>? AND seq<=?
                           ORDER BY seq ASC`,
                          principal.account.accountId,
                          frame.afterSeq,
                          latest,
                        )
                      : [];
                  return {
                    now,
                    accountEpoch: accountRow.account_epoch,
                    registrationEpoch: livePhone.registrationEpoch,
                    latest,
                    truncated,
                    rows,
                  };
                },
              );

              // Replace any prior socket from the exact same login+registration cleanly.
              for (const existing of [...this.connections]) {
                if (existing.loginSessionId === principal.loginSessionId && existing.registrationId === frame.registrationId) {
                  existing.close(1000, 'replaced');
                }
              }
              let accountConns = 0;
              for (const existing of this.connections) {
                if (existing.accountId === principal.account.accountId) accountConns++;
              }
              if (accountConns >= MAX_CONNECTIONS_PER_ACCOUNT) {
                this.sendFrame(ws, { t: 'event/error', code: 'rate/limited' });
                close(APP_EVENT_STREAM_CLOSE_CODES.LIMIT_EXCEEDED, 'account-limit');
                return;
              }

              authFinished = true;
              clearTimeout(authTimer);
              this.pendingSockets.delete(ws);

              activeConn = {
                ws,
                privateApproval: frame.privateApproval === true,
                accountId: principal.account.accountId,
                loginSessionId: principal.loginSessionId,
                registrationId: frame.registrationId,
                registrationEpoch: replayInfo.registrationEpoch,
                accountEpoch: replayInfo.accountEpoch,
                deviceId: frame.deviceId,
                deviceKeyFingerprint: deviceRow.key_fingerprint,
                clientState: frame.clientState ?? 'foreground',
                close,
              };

              // Send ready, replay filtered rows, and replay-end synchronously before accepting live events.
              this.sendFrame(ws, {
                t: 'event/ready',
                serverTime: replayInfo.now,
                latestSeq: replayInfo.latest,
                truncated: replayInfo.truncated,
                heartbeatMs: this.heartbeatMs,
              });

              if (frame.afterSeq !== undefined) {
                let replayedCount = 0;
                for (const row of replayInfo.rows) {
                  let stored;
                  try { stored = storedTarget(row); } catch { continue; }
                  if (stored.privateApproval && !activeConn.privateApproval) continue;
                  if (row.revoked === 1) {
                    if (row.retain_until > replayInfo.now) {
                      const revokedFrame = this.buildRevokedFrame(row);
                      if (revokedFrame) this.sendFrame(ws, revokedFrame);
                    }
                    continue;
                  }
                  if (row.expires_at <= replayInfo.now) continue;
                  const parsedTarget = parseAppEventTarget(row.domain, row.kind, stored.target);
                  if (!parsedTarget) continue;
                  if (!this.isSignalAuthorized(principal.account.accountId, row.domain, row.kind, row.event_id, parsedTarget, replayInfo.now)) {
                    continue;
                  }
                  const signalFrame = this.buildSignalFrame(row, true);
                  if (signalFrame) {
                    this.sendFrame(ws, signalFrame);
                    replayedCount++;
                  }
                }
                this.sendFrame(ws, {
                  t: 'event/replay-end',
                  latestSeq: replayInfo.latest,
                  replayedCount,
                });
              }

              this.connections.add(activeConn);

              const refreshIdle = () => {
                if (idleTimer) clearTimeout(idleTimer);
                idleTimer = setTimeout(() => close(APP_EVENT_STREAM_CLOSE_CODES.TIMEOUT, 'pong-timeout'), this.idleTimeoutMs);
                idleTimer.unref();
              };
              refreshIdle();

              pingTimer = setInterval(() => {
                if (closed || !activeConn) return;
                let now: number;
                try {
                  now = this.store.trustedNow();
                } catch {
                  close(APP_EVENT_STREAM_CLOSE_CODES.REVOKED, 'time-untrusted');
                  return;
                }
                if (!this.isConnectionAuthorized(activeConn, now)) {
                  close(APP_EVENT_STREAM_CLOSE_CODES.REVOKED, 'revoked');
                  return;
                }
                this.sendFrame(ws, { t: 'event/ping', at: now });
              }, this.heartbeatMs);
              pingTimer.unref();

              lifetimeTimer = setTimeout(() => close(1000, 'lifetime-expired'), this.maxLifetimeMs);
              lifetimeTimer.unref();
            } catch (error) {
              const code = error instanceof PlatformHttpError ? error.code : 'auth/invalid';
              this.sendFrame(ws, { t: 'event/error', code });
              close(
                code === 'rate/limited'
                  ? APP_EVENT_STREAM_CLOSE_CODES.LIMIT_EXCEEDED
                  : APP_EVENT_STREAM_CLOSE_CODES.AUTH_FAILED,
                code,
              );
            }
            return;
          }

          if (!activeConn) return;
          if (frame.t === 'event/auth') {
            this.sendFrame(ws, { t: 'event/error', code: 'request/invalid' });
            close(APP_EVENT_STREAM_CLOSE_CODES.PROTOCOL_ERROR, 'duplicate-auth');
            return;
          }
          if (idleTimer) {
            clearTimeout(idleTimer);
            idleTimer = setTimeout(() => close(APP_EVENT_STREAM_CLOSE_CODES.TIMEOUT, 'pong-timeout'), this.idleTimeoutMs);
            idleTimer.unref();
          }
          if (frame.t === 'event/state') {
            activeConn.clientState = frame.clientState;
          }
        });
      });
    } catch (error) {
      const status = error instanceof PlatformHttpError ? error.status : 503;
      socket.end(`HTTP/1.1 ${status} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    }
  }

  private maintain(): void {
    if (this.stopped) return;
    try {
      this.store.transaction(now => {
        const accounts = this.all<{ account_id: string }>('SELECT DISTINCT account_id FROM platform_app_events');
        for (const { account_id } of accounts) {
          this.pruneAccount(account_id, now);
        }
        for (const conn of [...this.connections]) {
          if (!this.isConnectionAuthorized(conn, now)) {
            conn.close(APP_EVENT_STREAM_CLOSE_CODES.REVOKED, 'revoked');
          }
        }
      });
    } catch {
      // Next maintenance tick retries.
    }
  }

  start(): void {
    if (this.maintenanceTimer) return;
    this.maintenanceTimer = setInterval(() => this.maintain(), MAINTENANCE_INTERVAL_MS);
    this.maintenanceTimer.unref();
  }

  close(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.maintenanceTimer) clearInterval(this.maintenanceTimer);
    for (const conn of [...this.connections]) conn.close(1001, 'shutdown');
    for (const ws of [...this.pendingSockets]) {
      try { ws.terminate(); } catch { /* ignore */ }
    }
    this.pendingSockets.clear();
    this.wss.close();
  }
}
