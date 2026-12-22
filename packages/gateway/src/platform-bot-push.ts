import { randomBytes } from 'node:crypto';
import type { SQLInputValue } from 'node:sqlite';
import {
  BOT_GROUP_PUSH_KINDS,
  BOT_GROUP_PUSH_MAX_ACCOUNTS,
  BOT_PUSH_EVENT_LIFETIME_MS,
  BOT_PUSH_KINDS,
  BOT_TASK_PUSH_KINDS,
  isBotGroupPushDeliveryId,
  isBotPushDeliveryId,
  isBotTaskPushKind,
  type BotGroupPushEventRequest,
  type BotGroupPushEventResponse,
  type BotGroupPushKind,
  type BotGroupPushPreferencesRequest,
  type BotGroupPushPreferencesResponse,
  type BotGroupPushPublishRequest,
  type BotGroupPushStatusResponse,
  type BotTaskPushCapabilitiesRequest,
  type BotTaskPushCapabilitiesResponse,
  PLATFORM_CLOCK_TOLERANCE_MS,
  PUSH_AUTHORIZATION_LIFETIME_MS,
  botCanonicalJson,
  type BotPushEventRequest,
  type BotPushEventResponse,
  type BotPushKind,
  type BotPushPreferencesRequest,
  type BotPushPreferencesResponse,
  type BotPushPublishRequest,
  type BotPushResolveResponse,
  type BotPushStatusResponse,
  type PushDeviceProviderName,
  type PushKind,
  type WebhookChannel,
  type WebhookErrorCode,
} from '@dsh-mobile/protocol';
import { PlatformHttpError, requirePlatform, sha256 } from './platform-common.ts';
import type { PlatformAppEvents } from './platform-app-events.ts';
import type { PlatformBots } from './platform-bots.ts';
import type { PlatformControl } from './platform-control.ts';
import type { PushAppIdentity } from './platform-push.ts';
import type { PushProvider, PushProviderMessage, PushProviderResult } from './platform-push-provider.ts';
import type { PlatformStore } from './platform-store.ts';
import { MAX_WEBHOOK_ATTEMPTS, type PlatformWebhook } from './platform-webhook.ts';
import { buildBotGroupWebhookRequest, buildBotWebhookRequest } from './platform-webhook-format.ts';

const MAX_PREFERENCES = 16_384;
const MAX_EVENTS = 8_192;
const MAX_NODE_EVENTS = 512;
const MAX_DELIVERIES = 8_192;
const MAX_REQUESTS = 32_768;
const REQUEST_RETENTION_MS = 15 * 60_000;
const MAINTENANCE_MS = 15_000;
const PROVIDER_TIMEOUT_MS = 10_000;
const CLAIM_MS = 15_000;
const MAX_FCM_ATTEMPTS = 5;
const MAX_BATCH = 24;

type ChannelRow = {
  registration_id: string;
  login_id: string;
  account_id: string;
  device_id: string;
  key_fingerprint: string;
  registration_epoch: number;
  generation: number;
  provider: PushDeviceProviderName;
  token: string | null;
  bound_at: number;
  invalid_token_digest: string | null;
};

type BotSubRow = {
  subscription_id: string;
  registration_id: string;
  node_id: string;
  bot_id: string;
  kind: BotPushKind;
  enabled_at: number;
};

type BotEventRow = {
  node_id: string;
  event_id: string;
  bot_id: string | null;
  account_id: string | null;
  thread_id: string | null;
  kind: BotPushKind | null;
  confirm_id: string | null;
  target_digest: string | null;
  policy_revision: number | null;
  occurred_at: number | null;
  expires_at: number;
  retain_until: number;
  revoked: number;
};

type BotDeliveryRow = {
  delivery_id: string;
  node_id: string;
  event_id: string;
  bot_id: string;
  account_id: string;
  subscription_id: string;
  registration_id: string;
  login_id: string;
  generation: number;
  epochs: string;
  state: 'queued' | 'sending' | 'accepted' | 'invalidated';
  next_at: number;
  claim_until: number | null;
  attempt_id: string | null;
  attempts: number;
  dispatched_at: number | null;
  accepted_at: number | null;
};

type WebhookRow = {
  webhook_id: string;
  account_id: string;
  name: string;
  channel: WebhookChannel;
  url: string;
  url_mask: string;
  secret: string | null;
  enabled: number;
  host_ids: string;
  kinds: string;
  when_offline_only: number;
  cooldown_seconds: number;
  enabled_at: number;
  circuit_open_until: number | null;
  last_delivered_at: number | null;
  include_bots: number | null;
  bot_kinds: string | null;
  include_groups: number | null;
  group_kinds: string | null;
};

type BotWebhookDeliveryRow = {
  delivery_id: string;
  node_id: string;
  event_id: string;
  bot_id: string;
  webhook_id: string;
  account_id: string;
  account_epoch: number;
  node_epoch: number;
  grant_epoch: number;
  state: 'queued' | 'sending' | 'accepted' | 'failed' | 'invalidated';
  next_at: number;
  claim_until: number | null;
  attempt_id: string | null;
  attempts: number;
  dispatched_at: number | null;
  accepted_at: number | null;
  error_code: WebhookErrorCode | null;
};

type BotGroupSubRow = {
  subscription_id: string;
  registration_id: string;
  node_id: string;
  group_id: string;
  shared: number;
  kind: BotGroupPushKind;
  enabled_at: number;
};

type BotGroupEventRow = {
  node_id: string;
  event_id: string;
  group_id: string | null;
  group_kind: 'personal' | 'shared' | null;
  kind: BotGroupPushKind | null;
  sender_account_id: string | null;
  mentioned_json: string | null;
  confirm_id: string | null;
  target_digest: string | null;
  policy_revision: number | null;
  occurred_at: number | null;
  expires_at: number;
  retain_until: number;
  revoked: number;
};

type BotGroupDeliveryRow = {
  delivery_id: string;
  node_id: string;
  event_id: string;
  group_id: string;
  shared: number;
  account_id: string;
  subscription_id: string;
  registration_id: string;
  login_id: string;
  generation: number;
  epochs: string;
  state: 'queued' | 'sending' | 'accepted' | 'invalidated';
  next_at: number;
  claim_until: number | null;
  attempt_id: string | null;
  attempts: number;
  dispatched_at: number | null;
  accepted_at: number | null;
};

type BotGroupWebhookDeliveryRow = {
  delivery_id: string;
  node_id: string;
  event_id: string;
  group_id: string;
  shared: number;
  webhook_id: string;
  account_id: string;
  account_epoch: number;
  node_epoch: number;
  member_epoch: number | null;
  state: 'queued' | 'sending' | 'accepted' | 'failed' | 'invalidated';
  next_at: number;
  claim_until: number | null;
  attempt_id: string | null;
  attempts: number;
  dispatched_at: number | null;
  accepted_at: number | null;
  error_code: WebhookErrorCode | null;
};

type GroupEligibility = {
  authEpoch: { account: number; node: number; registration: number; member?: number };
  policyRevision: number;
  policyExpiresAt: number;
  loginAbsoluteExpiresAt: number;
};

type Claim = { deliveryId: string; attemptId: string; attempts: number };

const opaqueId = (prefix: 'bps_' | 'bpd_' | 'bpa_' | 'bgs_' | 'bgd_' | 'bga_' | 'bwd_' | 'bwa_' | 'gwd_' | 'gwa_') =>
  prefix + randomBytes(24).toString('base64url');
const digest = (value: unknown) => sha256(botCanonicalJson(value));

function parseJsonStringArray<T extends string>(raw: string): T[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is T => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function botKindToWebhookPushKind(kind: BotPushKind): PushKind {
  return kind === 'bot/confirm-request' ? 'approval/request' : 'session/turn-ended';
}

function webhookMatchesBotEvent(hook: WebhookRow, kind: BotPushKind): boolean {
  if (isBotTaskPushKind(kind)) return false;
  if (hook.include_bots !== null) {
    if (hook.include_bots !== 1) return false;
    const botKinds = hook.bot_kinds !== null ? parseJsonStringArray<string>(hook.bot_kinds) : null;
    return botKinds !== null ? botKinds.includes(kind) : true;
  }
  const hostIds = parseJsonStringArray<string>(hook.host_ids);
  // Legacy rows without explicit include_bots match Bots only when global (hostIds = []).
  if (hostIds.length > 0) return false;
  const kinds = parseJsonStringArray<PushKind>(hook.kinds);
  return kinds.includes(botKindToWebhookPushKind(kind));
}

function webhookMatchesGroupEvent(hook: WebhookRow, kind: BotGroupPushKind, shared: boolean): boolean {
  if (shared && kind === 'bot/group-confirm-request') return false;
  if (hook.include_groups !== 1) return false;
  const groupKinds = hook.group_kinds !== null ? parseJsonStringArray<string>(hook.group_kinds) : null;
  return groupKinds !== null ? groupKinds.includes(kind) : true;
}

function tryAuthorized<T>(read: () => T): T | null {
  try { return read(); } catch (error) {
    if (!(error instanceof PlatformHttpError)) throw error;
    return null;
  }
}

async function untilAborted<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let abort!: () => void;
  const deadline = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try { return await Promise.race([deadline, run()]); }
  finally { signal.removeEventListener('abort', abort); }
}

export class PlatformBotPush {
  private readonly stopping = new AbortController();
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private maintenanceAt = 0;

  private readonly store: PlatformStore;
  private readonly control: PlatformControl;
  private readonly bots: PlatformBots;
  private readonly providers: ReadonlyMap<PushDeviceProviderName, PushProvider>;
  private readonly webhooks: PlatformWebhook;
  private readonly appEvents?: PlatformAppEvents;

  constructor(
    store: PlatformStore,
    control: PlatformControl,
    bots: PlatformBots,
    provider: PushProvider | readonly PushProvider[] | null | undefined,
    webhooks: PlatformWebhook,
    appEvents?: PlatformAppEvents,
  ) {
    this.store = store;
    this.control = control;
    this.bots = bots;
    const list = provider == null ? [] : Array.isArray(provider) ? provider : [provider];
    this.providers = new Map(list.map(item => [item.name, item]));
    this.webhooks = webhooks;
    this.appEvents = appEvents;
  }

  private hasDeviceProvider(): boolean { return this.providers.size > 0; }
  private hasAnyProvider(): boolean { return this.providers.size > 0 || this.webhooks.enabled; }

  private get<T>(sql: string, ...args: SQLInputValue[]): T | undefined {
    return this.store.db.prepare(sql).get(...args) as T | undefined;
  }

  private all<T>(sql: string, ...args: SQLInputValue[]): T[] {
    return this.store.db.prepare(sql).all(...args) as T[];
  }

  private run(sql: string, ...args: SQLInputValue[]) {
    return this.store.db.prepare(sql).run(...args);
  }

  private request<T>(now: number, actor: string, scope: string, input: { requestId: string }, apply: () => T): T {
    const fingerprint = digest(input);
    const row = this.get<{ digest: string; response: string }>(
      'SELECT digest,response FROM platform_push_requests WHERE actor=? AND scope=? AND request_id=?',
      actor, scope, input.requestId,
    );
    if (row) {
      requirePlatform(row.digest === fingerprint, 'operation/conflict');
      return JSON.parse(row.response) as T;
    }
    const count = this.get<{ count: number }>('SELECT count(*) AS count FROM platform_push_requests');
    requirePlatform(count && count.count < MAX_REQUESTS, 'rate/limited');
    const response = apply();
    this.run(
      'INSERT INTO platform_push_requests VALUES(?,?,?,?,?,?)',
      actor, scope, input.requestId, fingerprint, botCanonicalJson(response), now + REQUEST_RETENTION_MS,
    );
    return response;
  }

  private channel(registrationId: string): ChannelRow | undefined {
    return this.get<ChannelRow>('SELECT * FROM platform_push_channels WHERE registration_id=?', registrationId);
  }

  private latestLogin(deviceId: string, keyFingerprint: string): string | undefined {
    const row = this.get<{ login_session_id: string }>(
      `SELECT l.login_session_id FROM platform_login_devices d
       JOIN platform_login_sessions l USING(login_session_id)
       WHERE d.device_id=? AND d.key_fingerprint=? ORDER BY l.rowid DESC LIMIT 1`,
      deviceId, keyFingerprint,
    );
    return row?.login_session_id;
  }

  private assertPhone(identity: PushAppIdentity) {
    const phone = this.control.overlayPhone(identity.accountId, identity.registrationId);
    requirePlatform(
      phone?.deviceId === identity.deviceId &&
      phone.deviceKeyFingerprint === identity.keyFingerprint &&
      phone.status === 'enabled' &&
      phone.approval === 'approved',
      'device/not-approved',
    );
    requirePlatform(this.latestLogin(identity.deviceId, identity.keyFingerprint) === identity.loginId, 'auth/invalid');
    return phone;
  }

  private eligibleChannel(channel: ChannelRow | undefined, nodeId: string, botId: string, policyRevision: number, now: number) {
    if (!channel?.token || !this.providers.has(channel.provider)
      || this.latestLogin(channel.device_id, channel.key_fingerprint) !== channel.login_id) return null;
    const phone = this.control.overlayPhone(channel.account_id, channel.registration_id);
    if (phone?.deviceId !== channel.device_id || phone.deviceKeyFingerprint !== channel.key_fingerprint
      || phone.registrationEpoch !== channel.registration_epoch) return null;
    const elig = tryAuthorized(() => this.bots.botPushSubjectEligibility({
      accountId: channel.account_id,
      loginSessionId: channel.login_id,
      deviceId: channel.device_id,
      deviceKeyFingerprint: channel.key_fingerprint,
      nodeId,
      botId,
      registrationId: channel.registration_id,
    }, now));
    if (!elig || elig.policyRevision !== policyRevision) return null;
    return elig;
  }

  status(identity: PushAppIdentity, nodeId: string, botId: string, now: number, taskPush?: true): BotPushStatusResponse {
    const phone = this.assertPhone(identity);
    this.bots.botPushSubjectEligibility({
      accountId: identity.accountId,
      loginSessionId: identity.loginId,
      deviceId: identity.deviceId,
      deviceKeyFingerprint: identity.keyFingerprint,
      nodeId,
      botId,
      registrationId: identity.registrationId,
    }, now);
    const presence = this.bots.nodePresence(nodeId, now);
    const nodeAvailable = this.hasDeviceProvider() && presence.state === 'online';
    const base = { schemaVersion: 1 as const, nodeAvailable, ...(taskPush ? { taskPush: true as const } : {}) };
    const channel = this.channel(identity.registrationId);
    if (channel?.login_id !== identity.loginId) {
      return { ...base, channelGeneration: null, channelActive: false, channelState: 'missing' };
    }
    if (channel.token && channel.registration_epoch === phone.registrationEpoch) {
      return { ...base, channelGeneration: channel.generation, channelActive: true, channelState: 'active' };
    }
    return {
      ...base,
      channelGeneration: channel.generation,
      channelActive: false,
      channelState: channel.invalid_token_digest ? 'invalid-token' : 'retired',
    };
  }

  writePreferences(identity: PushAppIdentity, input: BotPushPreferencesRequest, now: number): BotPushPreferencesResponse {
    const phone = this.assertPhone(identity);
    const channel = this.channel(identity.registrationId);
    requirePlatform(
      channel?.login_id === identity.loginId &&
      channel.generation === input.channelGeneration &&
      channel.registration_epoch === phone.registrationEpoch,
      'revision/conflict',
    );
    const kinds = BOT_PUSH_KINDS.filter(kind => input.kinds.includes(kind));
    const serialized = botCanonicalJson(kinds);
    if (kinds.length > 0) {
      requirePlatform(this.providers.has(channel.provider) && channel.token, 'authority/unavailable');
      this.bots.botPushSubjectEligibility({
        accountId: identity.accountId,
        loginSessionId: identity.loginId,
        deviceId: identity.deviceId,
        deviceKeyFingerprint: identity.keyFingerprint,
        nodeId: input.nodeId,
        botId: input.botId,
        registrationId: identity.registrationId,
      }, now);
    }
    const current = this.get<{ revision: number; kinds: string }>(
      'SELECT revision,kinds FROM platform_bot_push_preferences WHERE registration_id=? AND node_id=? AND bot_id=?',
      identity.registrationId, input.nodeId, input.botId,
    );
    requirePlatform(!current || input.revision >= current.revision, 'revision/conflict');
    requirePlatform(current?.revision !== input.revision || current.kinds === serialized, 'revision/conflict');
    if (!current && kinds.length === 0) {
      this.bots.botPushSubjectEligibility({
        accountId: identity.accountId,
        loginSessionId: identity.loginId,
        deviceId: identity.deviceId,
        deviceKeyFingerprint: identity.keyFingerprint,
        nodeId: input.nodeId,
        botId: input.botId,
        registrationId: identity.registrationId,
      }, now);
    }

    return this.request<BotPushPreferencesResponse>(now, identity.loginId, 'bot-preferences', input, () => {
      if (!current) {
        const count = this.get<{ count: number }>('SELECT count(*) AS count FROM platform_bot_push_preferences');
        requirePlatform(count && count.count < MAX_PREFERENCES, 'rate/limited');
      }
      const existingRows = this.all<BotSubRow>(
        'SELECT * FROM platform_bot_push_subscriptions WHERE registration_id=? AND node_id=? AND bot_id=?',
        identity.registrationId, input.nodeId, input.botId,
      );
      const existingByKind = new Map(existingRows.map(r => [r.kind, r]));
      this.run(
        `INSERT INTO platform_bot_push_preferences VALUES(?,?,?,?,?)
         ON CONFLICT(registration_id,node_id,bot_id) DO UPDATE SET revision=excluded.revision,kinds=excluded.kinds`,
        identity.registrationId, input.nodeId, input.botId, input.revision, serialized,
      );
      for (const row of existingRows) {
        if (kinds.includes(row.kind)) continue;
        this.run(
          `UPDATE platform_bot_push_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
           WHERE subscription_id=? AND state<>'invalidated'`,
          row.subscription_id,
        );
        this.run('DELETE FROM platform_bot_push_subscriptions WHERE subscription_id=?', row.subscription_id);
      }
      const subscriptions = kinds.map(kind => {
        const prior = existingByKind.get(kind);
        if (prior) return { kind, subscriptionId: prior.subscription_id };
        const subscriptionId = opaqueId('bps_');
        this.run(
          'INSERT INTO platform_bot_push_subscriptions VALUES(?,?,?,?,?,?)',
          subscriptionId, identity.registrationId, input.nodeId, input.botId, kind, now,
        );
        return { kind, subscriptionId };
      });
      return { schemaVersion: 1, revision: input.revision, subscriptions };
    });
  }

  taskCapabilities(nodeId: string, input: BotTaskPushCapabilitiesRequest, now: number): BotTaskPushCapabilitiesResponse {
    const policy = this.bots.botPushPolicy(nodeId, now);
    requirePlatform(input.policyRevision === policy.policyRevision, 'revision/conflict');
    const account = this.bots.botWebhookAccountEligibility(nodeId, input.botId, input.accountId, now);
    requirePlatform(account?.policyRevision === input.policyRevision, 'permission/denied');
    const kinds = BOT_TASK_PUSH_KINDS.filter(kind => this.hasDeviceProvider() &&
      this.all<ChannelRow>(`SELECT c.* FROM platform_bot_push_subscriptions s
        JOIN platform_push_channels c USING(registration_id)
        WHERE s.node_id=? AND s.bot_id=? AND s.kind=? AND c.account_id=? AND c.token IS NOT NULL`,
      nodeId, input.botId, kind, input.accountId).some(channel =>
        this.eligibleChannel(channel, nodeId, input.botId, input.policyRevision, now)));
    return { schemaVersion: 1, action: 'capabilities', kinds };
  }

  writeEvent(nodeId: string, input: BotPushEventRequest, now: number): BotPushEventResponse {
    return this.request<BotPushEventResponse>(now, nodeId, 'bot-event', input, () => {
      requirePlatform(input.expiresAt <= now + BOT_PUSH_EVENT_LIFETIME_MS + PLATFORM_CLOCK_TOLERANCE_MS);
      const previous = this.get<BotEventRow>(
        'SELECT * FROM platform_bot_push_events WHERE node_id=? AND event_id=?',
        nodeId, input.eventId,
      );
      if (input.action === 'revoke') {
        if (!previous) {
          this.checkNewEvent(nodeId);
          this.run(
            `INSERT INTO platform_bot_push_events(node_id,event_id,expires_at,retain_until,revoked) VALUES(?,?,?,?,1)`,
            nodeId, input.eventId, input.expiresAt, now + BOT_PUSH_EVENT_LIFETIME_MS + PLATFORM_CLOCK_TOLERANCE_MS,
          );
        } else {
          this.run('UPDATE platform_bot_push_events SET revoked=1 WHERE node_id=? AND event_id=?', nodeId, input.eventId);
          this.run(
            `UPDATE platform_bot_push_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
             WHERE node_id=? AND event_id=? AND state<>'invalidated'`,
            nodeId, input.eventId,
          );
          this.run(
            `UPDATE platform_bot_webhook_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
             WHERE node_id=? AND event_id=? AND state IN ('queued','sending')`,
            nodeId, input.eventId,
          );
        }
        if (this.appEvents && previous?.bot_id) {
          this.appEvents.recordRevokedByEventId('bot', input.eventId, `bot:${nodeId}:${previous.bot_id}`, now, input.expiresAt, previous.account_id);
        }
        return { schemaVersion: 1, eventId: input.eventId, state: 'revoked' };
      }
      if (previous?.revoked) return { schemaVersion: 1, eventId: input.eventId, state: 'revoked' };
      return this.publish(nodeId, input, previous, now);
    });
  }

  private checkNewEvent(nodeId: string): void {
    const total = this.get<{ count: number }>('SELECT count(*) AS count FROM platform_bot_push_events');
    requirePlatform(total && total.count < MAX_EVENTS, 'rate/limited');
    const perNode = this.get<{ count: number }>('SELECT count(*) AS count FROM platform_bot_push_events WHERE node_id=?', nodeId);
    requirePlatform(perNode && perNode.count < MAX_NODE_EVENTS, 'rate/limited');
  }

  private publish(
    nodeId: string,
    input: BotPushPublishRequest,
    previous: BotEventRow | undefined,
    now: number,
  ): BotPushEventResponse {
    requirePlatform(this.hasAnyProvider() || this.appEvents !== undefined, 'authority/unavailable');
    const policy = this.bots.botPushPolicy(nodeId, now);
    requirePlatform(input.occurredAt <= now + PLATFORM_CLOCK_TOLERANCE_MS && input.expiresAt > now, 'auth/expired');
    requirePlatform(input.policyRevision === policy.policyRevision, 'revision/conflict');

    // Enforce live account + bot + grant authorization fence
    const acctElig = this.bots.botWebhookAccountEligibility(nodeId, input.botId, input.accountId, now);
    requirePlatform(acctElig && acctElig.policyRevision === input.policyRevision, 'permission/denied');

    const targetDigest = digest([
      input.botId, input.accountId, input.threadId, input.kind, input.confirmId ?? null, input.occurredAt, input.expiresAt,
    ]);
    requirePlatform(!previous || previous.target_digest === targetDigest, 'operation/conflict');
    if (previous) {
      if (this.appEvents) {
      const target = input.kind === 'bot/confirm-request' && input.confirmId
        ? { nodeId, botId: input.botId, threadId: input.threadId, confirmId: input.confirmId }
        : { nodeId, botId: input.botId, threadId: input.threadId };
      this.appEvents.recordSignal({
        accountId: input.accountId,
        eventId: input.eventId,
        domain: 'bot',
        kind: input.kind,
        target,
        occurredAt: input.occurredAt,
        expiresAt: input.expiresAt,
      }, now);
    }

    return this.eventStats(nodeId, input.eventId);
    }

    this.checkNewEvent(nodeId);
    this.run(
      `INSERT INTO platform_bot_push_events(
         node_id,event_id,bot_id,account_id,thread_id,kind,confirm_id,target_digest,
         policy_revision,occurred_at,expires_at,retain_until,revoked
       ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0)`,
      nodeId, input.eventId, input.botId, input.accountId, input.threadId, input.kind, input.confirmId ?? null,
      targetDigest, input.policyRevision, input.occurredAt, input.expiresAt,
      input.expiresAt + BOT_PUSH_EVENT_LIFETIME_MS,
    );

    // 1. Enqueue FCM deliveries for eligible subscribed phones of this account
    if (this.hasDeviceProvider()) {
      const subs = this.all<BotSubRow & { account_id: string }>(
        `SELECT s.*, c.account_id FROM platform_bot_push_subscriptions s
         JOIN platform_push_channels c ON c.registration_id=s.registration_id
         WHERE s.node_id=? AND s.bot_id=? AND s.kind=? AND c.account_id=? AND c.token IS NOT NULL
         ORDER BY s.registration_id`,
        nodeId, input.botId, input.kind, input.accountId,
      );
      const additions: { sub: BotSubRow; channel: ChannelRow; epochs: string }[] = [];
      for (const sub of subs) {
        if (sub.enabled_at > input.occurredAt + PLATFORM_CLOCK_TOLERANCE_MS) continue;
        const channel = this.channel(sub.registration_id);
        if (!channel || channel.bound_at > input.occurredAt + PLATFORM_CLOCK_TOLERANCE_MS) continue;
        const elig = this.eligibleChannel(channel, nodeId, input.botId, input.policyRevision, now);
        if (!elig) continue;
        additions.push({ sub, channel, epochs: botCanonicalJson(elig.authEpoch) });
      }
      if (additions.length > 0) {
        const count = this.get<{ count: number }>('SELECT count(*) AS count FROM platform_bot_push_deliveries');
        requirePlatform(count && count.count + additions.length <= MAX_DELIVERIES, 'rate/limited');
      }
      for (const { sub, channel, epochs } of additions) {
        this.run(
          `INSERT OR IGNORE INTO platform_bot_push_deliveries(
             delivery_id,node_id,event_id,bot_id,account_id,subscription_id,registration_id,login_id,generation,epochs,state,next_at
           ) VALUES(?,?,?,?,?,?,?,?,?,?,'queued',?)`,
          opaqueId('bpd_'), nodeId, input.eventId, input.botId, input.accountId, sub.subscription_id,
          channel.registration_id, channel.login_id, channel.generation, epochs, now,
        );
      }
    }

    // 2. Enqueue account-level Webhook deliveries
    if (this.webhooks.enabled && !isBotTaskPushKind(input.kind)) {
      const hooks = this.all<WebhookRow>(
        'SELECT * FROM platform_push_webhooks WHERE account_id=? AND enabled=1',
        input.accountId,
      );
      const hookAdditions: WebhookRow[] = [];
      for (const hook of hooks) {
        if (hook.enabled_at > input.occurredAt + PLATFORM_CLOCK_TOLERANCE_MS) continue;
        if (!webhookMatchesBotEvent(hook, input.kind)) continue;
        if (hook.when_offline_only === 1 && (input.online === true || this.appEvents?.hasOnlineAppStream(input.accountId) === true)) continue;
        if (hook.circuit_open_until !== null && hook.circuit_open_until > now) continue;
        if (hook.cooldown_seconds > 0 && hook.last_delivered_at !== null
          && now - hook.last_delivered_at < hook.cooldown_seconds * 1000) continue;
        hookAdditions.push(hook);
      }
      if (hookAdditions.length > 0) {
        const count = this.get<{ count: number }>('SELECT count(*) AS count FROM platform_bot_webhook_deliveries');
        requirePlatform(count && count.count + hookAdditions.length <= MAX_DELIVERIES, 'rate/limited');
      }
      for (const hook of hookAdditions) {
        this.run(
          `INSERT OR IGNORE INTO platform_bot_webhook_deliveries(
             delivery_id,node_id,event_id,bot_id,webhook_id,account_id,account_epoch,node_epoch,grant_epoch,state,next_at
           ) VALUES(?,?,?,?,?,?,?,?,?,'queued',?)`,
          opaqueId('bwd_'), nodeId, input.eventId, input.botId, hook.webhook_id, input.accountId,
          acctElig.accountEpoch, acctElig.nodeEpoch, acctElig.grantEpoch, now,
        );
      }
    }

    if (this.appEvents) {
      const target = input.kind === 'bot/confirm-request' && input.confirmId
        ? { nodeId, botId: input.botId, threadId: input.threadId, confirmId: input.confirmId }
        : { nodeId, botId: input.botId, threadId: input.threadId };
      this.appEvents.recordSignal({
        accountId: input.accountId,
        eventId: input.eventId,
        domain: 'bot',
        kind: input.kind,
        target,
        occurredAt: input.occurredAt,
        expiresAt: input.expiresAt,
      }, now);
    }

    return this.eventStats(nodeId, input.eventId);
  }

  private eventStats(nodeId: string, eventId: string): BotPushEventResponse {
    const fcm = this.get<{ queued: number; accepted: number; invalidated: number }>(
      `SELECT count(CASE WHEN state IN ('queued','sending') THEN 1 END) AS queued,
              count(accepted_at) AS accepted,
              count(CASE WHEN state='invalidated' THEN 1 END) AS invalidated
       FROM platform_bot_push_deliveries WHERE node_id=? AND event_id=?`,
      nodeId, eventId,
    )!;
    const hook = this.get<{ queued: number; accepted: number; invalidated: number }>(
      `SELECT count(CASE WHEN state IN ('queued','sending') THEN 1 END) AS queued,
              count(accepted_at) AS accepted,
              count(CASE WHEN state IN ('invalidated','failed') THEN 1 END) AS invalidated
       FROM platform_bot_webhook_deliveries WHERE node_id=? AND event_id=?`,
      nodeId, eventId,
    )!;
    return {
      schemaVersion: 1,
      eventId,
      state: 'recorded',
      queued: fcm.queued + hook.queued,
      accepted: fcm.accepted + hook.accepted,
      invalidated: fcm.invalidated + hook.invalidated,
    };
  }

  private authorizeFcmDelivery(row: BotDeliveryRow, now: number) {
    if (row.state === 'invalidated') return null;
    const event = this.get<BotEventRow>(
      'SELECT * FROM platform_bot_push_events WHERE node_id=? AND event_id=?',
      row.node_id, row.event_id,
    );
    if (!event?.kind || !event.bot_id || !event.account_id || !event.thread_id
      || event.revoked || event.expires_at <= now || event.policy_revision === null) return null;
    const policy = tryAuthorized(() => this.bots.botPushPolicy(row.node_id, now));
    if (!policy || policy.policyRevision !== event.policy_revision) return null;
    const sub = this.get<BotSubRow>('SELECT * FROM platform_bot_push_subscriptions WHERE subscription_id=?', row.subscription_id);
    if (!sub || sub.registration_id !== row.registration_id || sub.node_id !== row.node_id
      || sub.bot_id !== event.bot_id || sub.kind !== event.kind) return null;
    const channel = this.channel(row.registration_id);
    if (!channel?.token || channel.login_id !== row.login_id || channel.generation !== row.generation) return null;
    const elig = this.eligibleChannel(channel, row.node_id, event.bot_id, event.policy_revision, now);
    if (!elig || botCanonicalJson(elig.authEpoch) !== row.epochs) return null;
    return {
      event,
      channel,
      token: channel.token,
      expiresAt: Math.min(event.expires_at, elig.policyExpiresAt, elig.loginAbsoluteExpiresAt, now + PUSH_AUTHORIZATION_LIFETIME_MS),
    };
  }

  resolve(identity: PushAppIdentity, deliveryId: string, now: number): BotPushResolveResponse {
    this.assertPhone(identity);
    if (isBotGroupPushDeliveryId(deliveryId)) {
      return this.resolveGroup(identity, deliveryId, now);
    }
    requirePlatform(isBotPushDeliveryId(deliveryId), 'resource/not-found');
    const row = this.get<BotDeliveryRow>('SELECT * FROM platform_bot_push_deliveries WHERE delivery_id=?', deliveryId);
    requirePlatform(
      row && row.registration_id === identity.registrationId && row.login_id === identity.loginId && row.dispatched_at !== null,
      'resource/not-found',
    );
    const live = this.authorizeFcmDelivery(row, now);
    requirePlatform(
      live && live.channel.device_id === identity.deviceId && live.channel.key_fingerprint === identity.keyFingerprint
      && live.channel.account_id === identity.accountId && live.event.bot_id && live.event.thread_id && live.event.kind,
      'resource/not-found',
    );
    if (live.event.kind === 'bot/confirm-request') {
      requirePlatform(live.event.confirm_id, 'resource/not-found');
      return {
        schemaVersion: 1,
        targetKind: 'bot',
        nodeId: row.node_id,
        botId: live.event.bot_id,
        threadId: live.event.thread_id,
        kind: live.event.kind,
        confirmId: live.event.confirm_id,
        eventId: row.event_id,
        expiresAt: live.expiresAt,
      };
    }
    return {
      schemaVersion: 1,
      targetKind: 'bot',
      nodeId: row.node_id,
      botId: live.event.bot_id,
      threadId: live.event.thread_id,
      kind: live.event.kind,
      eventId: row.event_id,
      expiresAt: live.expiresAt,
    };
  }

  private groupEligibility(
    input: {
      accountId: string;
      loginId: string;
      deviceId: string;
      keyFingerprint: string;
      registrationId: string;
      nodeId: string;
      groupId: string;
      shared: boolean;
    },
    now: number,
  ): GroupEligibility | null {
    const account = this.get<{ status: string; account_epoch: number }>(
      'SELECT status,account_epoch FROM platform_users WHERE account_id=?',
      input.accountId,
    );
    if (account?.status !== 'active') return null;
    const node = this.get<{ approval: string; status: string; node_epoch: number }>(
      'SELECT approval,status,node_epoch FROM platform_bot_nodes WHERE node_id=?',
      input.nodeId,
    );
    if (!node || node.approval !== 'approved' || node.status !== 'enabled') return null;
    const phone = this.control.overlayPhone(input.accountId, input.registrationId);
    if (!phone || phone.deviceId !== input.deviceId || phone.deviceKeyFingerprint !== input.keyFingerprint
      || phone.status !== 'enabled' || phone.approval !== 'approved') return null;
    const login = this.get<{ account_id: string; device_key_fingerprint: string; absolute_expires_at: number; revoked_at: number | null }>(
      'SELECT account_id,device_key_fingerprint,absolute_expires_at,revoked_at FROM platform_login_sessions WHERE login_session_id=?',
      input.loginId,
    );
    if (!login || login.account_id !== input.accountId || login.device_key_fingerprint !== input.keyFingerprint
      || login.revoked_at !== null || login.absolute_expires_at <= now) return null;
    const accountPolicy = this.get<{ node_id: string; status: string; multi: number | null }>(
      `SELECT node_id,status,json_extract(permissions_json,'$.multiUserGroups') AS multi
       FROM platform_bot_account_policies WHERE account_id=?`,
      input.accountId,
    );
    if (!accountPolicy || accountPolicy.status !== 'enabled' || accountPolicy.node_id !== input.nodeId) return null;

    const policy = tryAuthorized(() => this.bots.botPushPolicy(input.nodeId, now));
    if (!policy || policy.nodeStatus !== 'enabled' || policy.nodeApproval !== 'approved'
      || policy.nodeEpoch !== node.node_epoch) return null;
    if (policy.revokedLoginSessions.some(r => r.loginSessionId === input.loginId)) return null;
    const appliedAccount = policy.accountPolicies.find(a => a.accountId === input.accountId);
    if (appliedAccount?.status !== 'enabled') return null;

    if (input.shared) {
      if (accountPolicy.multi !== 1 || appliedAccount.permissions.multiUserGroups !== true) return null;
      const group = this.get<{ node_id: string; owner_account_id: string; status: string; group_epoch: number }>(
        'SELECT node_id,owner_account_id,status,group_epoch FROM platform_bot_groups WHERE group_id=?',
        input.groupId,
      );
      if (!group || group.status !== 'active' || group.node_id !== input.nodeId) return null;
      const ownerActive = this.get<{ ok: number }>(
        `SELECT 1 AS ok FROM platform_users u
         JOIN platform_bot_account_policies p ON p.account_id=u.account_id
         WHERE u.account_id=? AND u.status='active' AND p.node_id=? AND p.status='enabled'
           AND json_extract(p.permissions_json,'$.multiUserGroups')=1`,
        group.owner_account_id, input.nodeId,
      );
      if (!ownerActive) return null;
      const member = this.get<{ status: string; member_epoch: number }>(
        'SELECT status,member_epoch FROM platform_bot_group_members WHERE group_id=? AND account_id=?',
        input.groupId, input.accountId,
      );
      if (!member || member.status !== 'active') return null;
      const appliedGroup = policy.sharedGroups?.find(g => g.groupId === input.groupId && g.groupEpoch === group.group_epoch);
      const appliedMember = appliedGroup?.members.find(m => m.accountId === input.accountId);
      if (!appliedGroup || !appliedMember
        || appliedMember.memberEpoch !== member.member_epoch
        || appliedMember.accountEpoch !== account.account_epoch) return null;
      return {
        authEpoch: {
          account: account.account_epoch,
          node: node.node_epoch,
          registration: phone.registrationEpoch,
          member: member.member_epoch,
        },
        policyRevision: policy.policyRevision,
        policyExpiresAt: policy.expiresAt,
        loginAbsoluteExpiresAt: login.absolute_expires_at,
      };
    }

    // Personal group must not collide with any active shared group ID.
    if (this.get("SELECT 1 FROM platform_bot_groups WHERE group_id=? AND status='active'", input.groupId)) return null;
    return {
      authEpoch: {
        account: account.account_epoch,
        node: node.node_epoch,
        registration: phone.registrationEpoch,
      },
      policyRevision: policy.policyRevision,
      policyExpiresAt: policy.expiresAt,
      loginAbsoluteExpiresAt: login.absolute_expires_at,
    };
  }

  private groupWebhookAccountEligibility(
    nodeId: string,
    groupId: string,
    shared: boolean,
    accountId: string,
    now: number,
  ): {
    accountEpoch: number;
    nodeEpoch: number;
    memberEpoch: number | null;
    policyRevision: number;
    policyExpiresAt: number;
  } | null {
    const account = this.get<{ status: string; account_epoch: number }>(
      'SELECT status,account_epoch FROM platform_users WHERE account_id=?',
      accountId,
    );
    if (account?.status !== 'active') return null;
    const node = this.get<{ approval: string; status: string; node_epoch: number }>(
      'SELECT approval,status,node_epoch FROM platform_bot_nodes WHERE node_id=?',
      nodeId,
    );
    if (!node || node.approval !== 'approved' || node.status !== 'enabled') return null;
    const accountPolicy = this.get<{ node_id: string; status: string; multi: number | null }>(
      `SELECT node_id,status,json_extract(permissions_json,'$.multiUserGroups') AS multi
       FROM platform_bot_account_policies WHERE account_id=?`,
      accountId,
    );
    if (!accountPolicy || accountPolicy.status !== 'enabled' || accountPolicy.node_id !== nodeId) return null;
    const policy = tryAuthorized(() => this.bots.botPushPolicy(nodeId, now));
    if (!policy || policy.nodeStatus !== 'enabled' || policy.nodeApproval !== 'approved'
      || policy.nodeEpoch !== node.node_epoch) return null;
    const appliedAccount = policy.accountPolicies.find(a => a.accountId === accountId);
    if (appliedAccount?.status !== 'enabled') return null;

    if (shared) {
      if (accountPolicy.multi !== 1 || appliedAccount.permissions.multiUserGroups !== true) return null;
      const group = this.get<{ node_id: string; owner_account_id: string; status: string; group_epoch: number }>(
        'SELECT node_id,owner_account_id,status,group_epoch FROM platform_bot_groups WHERE group_id=?',
        groupId,
      );
      if (!group || group.status !== 'active' || group.node_id !== nodeId) return null;
      const ownerActive = this.get<{ ok: number }>(
        `SELECT 1 AS ok FROM platform_users u
         JOIN platform_bot_account_policies p ON p.account_id=u.account_id
         WHERE u.account_id=? AND u.status='active' AND p.node_id=? AND p.status='enabled'
           AND json_extract(p.permissions_json,'$.multiUserGroups')=1`,
        group.owner_account_id, nodeId,
      );
      if (!ownerActive) return null;
      const member = this.get<{ status: string; member_epoch: number }>(
        'SELECT status,member_epoch FROM platform_bot_group_members WHERE group_id=? AND account_id=?',
        groupId, accountId,
      );
      if (!member || member.status !== 'active') return null;
      const appliedGroup = policy.sharedGroups?.find(g => g.groupId === groupId && g.groupEpoch === group.group_epoch);
      const appliedMember = appliedGroup?.members.find(m => m.accountId === accountId);
      if (!appliedGroup || !appliedMember
        || appliedMember.memberEpoch !== member.member_epoch
        || appliedMember.accountEpoch !== account.account_epoch) return null;
      return {
        accountEpoch: account.account_epoch,
        nodeEpoch: node.node_epoch,
        memberEpoch: member.member_epoch,
        policyRevision: policy.policyRevision,
        policyExpiresAt: policy.expiresAt,
      };
    }

    if (this.get("SELECT 1 FROM platform_bot_groups WHERE group_id=? AND status='active'", groupId)) return null;
    return {
      accountEpoch: account.account_epoch,
      nodeEpoch: node.node_epoch,
      memberEpoch: null,
      policyRevision: policy.policyRevision,
      policyExpiresAt: policy.expiresAt,
    };
  }

  private eligibleGroupChannel(
    channel: ChannelRow | undefined,
    nodeId: string,
    groupId: string,
    shared: boolean,
    policyRevision: number,
    now: number,
  ): GroupEligibility | null {
    if (!channel?.token || !this.providers.has(channel.provider)
      || this.latestLogin(channel.device_id, channel.key_fingerprint) !== channel.login_id) return null;
    const phone = this.control.overlayPhone(channel.account_id, channel.registration_id);
    if (phone?.deviceId !== channel.device_id || phone.deviceKeyFingerprint !== channel.key_fingerprint
      || phone.registrationEpoch !== channel.registration_epoch) return null;
    const elig = this.groupEligibility({
      accountId: channel.account_id,
      loginId: channel.login_id,
      deviceId: channel.device_id,
      keyFingerprint: channel.key_fingerprint,
      registrationId: channel.registration_id,
      nodeId,
      groupId,
      shared,
    }, now);
    if (!elig || elig.policyRevision !== policyRevision) return null;
    return elig;
  }

  groupStatus(
    identity: PushAppIdentity,
    nodeId: string,
    groupId: string,
    shared: boolean,
    now: number,
  ): BotGroupPushStatusResponse {
    const phone = this.assertPhone(identity);
    const elig = this.groupEligibility({
      accountId: identity.accountId,
      loginId: identity.loginId,
      deviceId: identity.deviceId,
      keyFingerprint: identity.keyFingerprint,
      registrationId: identity.registrationId,
      nodeId,
      groupId,
      shared,
    }, now);
    requirePlatform(elig, 'permission/denied');
    const presence = this.bots.nodePresence(nodeId, now);
    const nodeAvailable = this.hasDeviceProvider() && presence.state === 'online';
    const base = { schemaVersion: 1 as const, nodeAvailable };
    const channel = this.channel(identity.registrationId);
    if (channel?.login_id !== identity.loginId) {
      return { ...base, channelGeneration: null, channelActive: false, channelState: 'missing' };
    }
    if (channel.token && channel.registration_epoch === phone.registrationEpoch) {
      return { ...base, channelGeneration: channel.generation, channelActive: true, channelState: 'active' };
    }
    return {
      ...base,
      channelGeneration: channel.generation,
      channelActive: false,
      channelState: channel.invalid_token_digest ? 'invalid-token' : 'retired',
    };
  }

  writeGroupPreferences(
    identity: PushAppIdentity,
    input: BotGroupPushPreferencesRequest,
    now: number,
  ): BotGroupPushPreferencesResponse {
    const phone = this.assertPhone(identity);
    const channel = this.channel(identity.registrationId);
    requirePlatform(
      channel?.login_id === identity.loginId &&
      channel.generation === input.channelGeneration &&
      channel.registration_epoch === phone.registrationEpoch,
      'revision/conflict',
    );
    const sharedFlag = input.shared ? 1 : 0;
    requirePlatform(!(input.shared && input.kinds.includes('bot/group-confirm-request')), 'permission/denied');
    const kinds = BOT_GROUP_PUSH_KINDS.filter(kind => input.kinds.includes(kind));
    const serialized = botCanonicalJson(kinds);
    if (kinds.length > 0) {
      requirePlatform(this.providers.has(channel.provider) && channel.token, 'authority/unavailable');
      requirePlatform(
        this.groupEligibility({
          accountId: identity.accountId,
          loginId: identity.loginId,
          deviceId: identity.deviceId,
          keyFingerprint: identity.keyFingerprint,
          registrationId: identity.registrationId,
          nodeId: input.nodeId,
          groupId: input.groupId,
          shared: input.shared,
        }, now),
        'permission/denied',
      );
    }
    const current = this.get<{ revision: number; kinds: string }>(
      `SELECT revision,kinds FROM platform_bot_group_push_preferences
       WHERE registration_id=? AND node_id=? AND group_id=? AND shared=?`,
      identity.registrationId, input.nodeId, input.groupId, sharedFlag,
    );
    requirePlatform(!current || input.revision >= current.revision, 'revision/conflict');
    requirePlatform(current?.revision !== input.revision || current.kinds === serialized, 'revision/conflict');
    if (!current && kinds.length === 0) {
      requirePlatform(
        this.groupEligibility({
          accountId: identity.accountId,
          loginId: identity.loginId,
          deviceId: identity.deviceId,
          keyFingerprint: identity.keyFingerprint,
          registrationId: identity.registrationId,
          nodeId: input.nodeId,
          groupId: input.groupId,
          shared: input.shared,
        }, now),
        'permission/denied',
      );
    }

    return this.request<BotGroupPushPreferencesResponse>(now, identity.loginId, 'bot-group-preferences', input, () => {
      if (!current) {
        const count = this.get<{ count: number }>('SELECT count(*) AS count FROM platform_bot_group_push_preferences');
        requirePlatform(count && count.count < MAX_PREFERENCES, 'rate/limited');
      }
      const existingRows = this.all<BotGroupSubRow>(
        `SELECT * FROM platform_bot_group_push_subscriptions
         WHERE registration_id=? AND node_id=? AND group_id=? AND shared=?`,
        identity.registrationId, input.nodeId, input.groupId, sharedFlag,
      );
      const existingByKind = new Map(existingRows.map(r => [r.kind, r]));
      this.run(
        `INSERT INTO platform_bot_group_push_preferences VALUES(?,?,?,?,?,?)
         ON CONFLICT(registration_id,node_id,group_id,shared) DO UPDATE SET revision=excluded.revision,kinds=excluded.kinds`,
        identity.registrationId, input.nodeId, input.groupId, sharedFlag, input.revision, serialized,
      );
      for (const row of existingRows) {
        if (kinds.includes(row.kind)) continue;
        this.run(
          `UPDATE platform_bot_group_push_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
           WHERE subscription_id=? AND state<>'invalidated'`,
          row.subscription_id,
        );
        this.run('DELETE FROM platform_bot_group_push_subscriptions WHERE subscription_id=?', row.subscription_id);
      }
      const subscriptions = kinds.map(kind => {
        const prior = existingByKind.get(kind);
        if (prior) return { kind, subscriptionId: prior.subscription_id };
        const subscriptionId = opaqueId('bgs_');
        this.run(
          'INSERT INTO platform_bot_group_push_subscriptions VALUES(?,?,?,?,?,?,?)',
          subscriptionId, identity.registrationId, input.nodeId, input.groupId, sharedFlag, kind, now,
        );
        return { kind, subscriptionId };
      });
      return { schemaVersion: 1, revision: input.revision, subscriptions };
    });
  }

  private checkNewGroupEvent(nodeId: string): void {
    const total = this.get<{ count: number }>('SELECT count(*) AS count FROM platform_bot_group_push_events');
    requirePlatform(total && total.count < MAX_EVENTS, 'rate/limited');
    const perNode = this.get<{ count: number }>('SELECT count(*) AS count FROM platform_bot_group_push_events WHERE node_id=?', nodeId);
    requirePlatform(perNode && perNode.count < MAX_NODE_EVENTS, 'rate/limited');
  }

  writeGroupEvent(nodeId: string, input: BotGroupPushEventRequest, now: number): BotGroupPushEventResponse {
    return this.request<BotGroupPushEventResponse>(now, nodeId, 'bot-group-event', input, () => {
      requirePlatform(input.expiresAt <= now + BOT_PUSH_EVENT_LIFETIME_MS + PLATFORM_CLOCK_TOLERANCE_MS);
      const previous = this.get<BotGroupEventRow>(
        'SELECT * FROM platform_bot_group_push_events WHERE node_id=? AND event_id=?',
        nodeId, input.eventId,
      );
      if (input.action === 'revoke') {
        if (!previous) {
          this.checkNewGroupEvent(nodeId);
          this.run(
            `INSERT INTO platform_bot_group_push_events(node_id,event_id,expires_at,retain_until,revoked) VALUES(?,?,?,?,1)`,
            nodeId, input.eventId, input.expiresAt, now + BOT_PUSH_EVENT_LIFETIME_MS + PLATFORM_CLOCK_TOLERANCE_MS,
          );
        } else {
          this.run('UPDATE platform_bot_group_push_events SET revoked=1 WHERE node_id=? AND event_id=?', nodeId, input.eventId);
          this.run(
            `UPDATE platform_bot_group_push_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
             WHERE node_id=? AND event_id=? AND state<>'invalidated'`,
            nodeId, input.eventId,
          );
          this.run(
            `UPDATE platform_bot_group_webhook_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
             WHERE node_id=? AND event_id=? AND state IN ('queued','sending')`,
            nodeId, input.eventId,
          );
        }
        if (this.appEvents && previous?.group_id && previous.group_kind) {
          const prefix = previous.group_kind === 'shared' ? 'shared' : 'group';
          this.appEvents.recordRevokedByEventId('bot-group', input.eventId, `${prefix}:${nodeId}:${previous.group_id}`, now, input.expiresAt);
        }
        return { schemaVersion: 1, eventId: input.eventId, state: 'revoked' };
      }
      if (previous?.revoked) return { schemaVersion: 1, eventId: input.eventId, state: 'revoked' };
      return this.publishGroup(nodeId, input, previous, now);
    });
  }

  private publishGroup(
    nodeId: string,
    input: BotGroupPushPublishRequest,
    previous: BotGroupEventRow | undefined,
    now: number,
  ): BotGroupPushEventResponse {
    requirePlatform(this.hasAnyProvider() || this.appEvents !== undefined, 'authority/unavailable');
    const policy = this.bots.botPushPolicy(nodeId, now);
    requirePlatform(input.occurredAt <= now + PLATFORM_CLOCK_TOLERANCE_MS && input.expiresAt > now, 'auth/expired');
    requirePlatform(input.policyRevision === policy.policyRevision, 'revision/conflict');
    const isShared = input.groupKind === 'shared';
    const sharedFlag = isShared ? 1 : 0;
    requirePlatform(!(isShared && input.kind === 'bot/group-confirm-request'), 'permission/denied');

    const mentioned = input.mentionedAccountIds ? [...new Set(input.mentionedAccountIds)].slice(0, BOT_GROUP_PUSH_MAX_ACCOUNTS) : [];
    const targetDigest = digest([
      input.groupId, input.groupKind, input.kind, input.senderAccountId ?? null, mentioned,
      input.confirmId ?? null, input.occurredAt, input.expiresAt,
    ]);
    requirePlatform(!previous || previous.target_digest === targetDigest, 'operation/conflict');
    if (previous) return this.groupEventStats(nodeId, input.eventId);

    let recipientAccounts: string[] = [];
    if (isShared) {
      const group = this.get<{ node_id: string; owner_account_id: string; status: string }>(
        'SELECT node_id,owner_account_id,status FROM platform_bot_groups WHERE group_id=?',
        input.groupId,
      );
      requirePlatform(group && group.status === 'active' && group.node_id === nodeId, 'permission/denied');
      const activeMembers = this.all<{ account_id: string }>(
        `SELECT m.account_id FROM platform_bot_group_members m
         JOIN platform_users u ON u.account_id=m.account_id
         JOIN platform_bot_account_policies p ON p.account_id=m.account_id AND p.node_id=?
         WHERE m.group_id=? AND m.status='active' AND u.status='active' AND p.status='enabled'
           AND json_extract(p.permissions_json,'$.multiUserGroups')=1
         ORDER BY m.account_id`,
        nodeId, input.groupId,
      ).map(r => r.account_id);
      const mentionedSet = new Set(mentioned);
      recipientAccounts = activeMembers.filter(accountId => {
        if (input.senderAccountId && accountId === input.senderAccountId) return false;
        if (input.kind === 'bot/group-mention') return mentionedSet.has(accountId);
        // Mentioned users receive bot/group-mention instead of a duplicate bot/group-message.
        return !mentionedSet.has(accountId);
      }).slice(0, BOT_GROUP_PUSH_MAX_ACCOUNTS);
    } else {
      // Personal group events must specify the single owner account and must not collide with shared groups.
      requirePlatform(!this.get("SELECT 1 FROM platform_bot_groups WHERE group_id=? AND status='active'", input.groupId), 'permission/denied');
      requirePlatform(input.senderAccountId, 'permission/denied');
      const ownerEligible = this.get<{ ok: number }>(
        `SELECT 1 AS ok FROM platform_users u
         JOIN platform_bot_account_policies p ON p.account_id=u.account_id
         WHERE u.account_id=? AND u.status='active' AND p.node_id=? AND p.status='enabled'`,
        input.senderAccountId, nodeId,
      );
      requirePlatform(ownerEligible, 'permission/denied');
      recipientAccounts = [input.senderAccountId];
    }

    this.checkNewGroupEvent(nodeId);
    this.run(
      `INSERT INTO platform_bot_group_push_events(
         node_id,event_id,group_id,group_kind,kind,sender_account_id,mentioned_json,confirm_id,
         target_digest,policy_revision,occurred_at,expires_at,retain_until,revoked
       ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,0)`,
      nodeId, input.eventId, input.groupId, input.groupKind, input.kind,
      input.senderAccountId ?? null, mentioned.length > 0 ? botCanonicalJson(mentioned) : null,
      input.confirmId ?? null, targetDigest, input.policyRevision, input.occurredAt, input.expiresAt,
      input.expiresAt + BOT_PUSH_EVENT_LIFETIME_MS,
    );

    if (recipientAccounts.length > 0 && this.hasDeviceProvider()) {
      const additions: { sub: BotGroupSubRow; channel: ChannelRow; accountId: string; epochs: string }[] = [];
      for (const accountId of recipientAccounts) {
        const subs = this.all<BotGroupSubRow>(
          `SELECT s.* FROM platform_bot_group_push_subscriptions s
           JOIN platform_push_channels c ON c.registration_id=s.registration_id
           WHERE s.node_id=? AND s.group_id=? AND s.shared=? AND s.kind=? AND c.account_id=? AND c.token IS NOT NULL
           ORDER BY s.registration_id`,
          nodeId, input.groupId, sharedFlag, input.kind, accountId,
        );
        for (const sub of subs) {
          if (sub.enabled_at > input.occurredAt + PLATFORM_CLOCK_TOLERANCE_MS) continue;
          const channel = this.channel(sub.registration_id);
          if (!channel || channel.bound_at > input.occurredAt + PLATFORM_CLOCK_TOLERANCE_MS) continue;
          const elig = this.eligibleGroupChannel(channel, nodeId, input.groupId, isShared, input.policyRevision, now);
          if (!elig) continue;
          additions.push({ sub, channel, accountId, epochs: botCanonicalJson(elig.authEpoch) });
        }
      }
      if (additions.length > 0) {
        const count = this.get<{ count: number }>('SELECT count(*) AS count FROM platform_bot_group_push_deliveries');
        requirePlatform(count && count.count + additions.length <= MAX_DELIVERIES, 'rate/limited');
      }
      for (const { sub, channel, accountId, epochs } of additions) {
        this.run(
          `INSERT OR IGNORE INTO platform_bot_group_push_deliveries(
             delivery_id,node_id,event_id,group_id,shared,account_id,subscription_id,registration_id,login_id,generation,epochs,state,next_at
           ) VALUES(?,?,?,?,?,?,?,?,?,?,?,'queued',?)`,
          opaqueId('bgd_'), nodeId, input.eventId, input.groupId, sharedFlag, accountId,
          sub.subscription_id, channel.registration_id, channel.login_id, channel.generation, epochs, now,
        );
      }
    }

    if (this.webhooks.enabled && recipientAccounts.length > 0) {
      const onlineSet = new Set(input.onlineAccountIds ?? []);
      const hookAdditions: {
        hook: WebhookRow;
        accountId: string;
        accountEpoch: number;
        nodeEpoch: number;
        memberEpoch: number | null;
      }[] = [];
      for (const accountId of recipientAccounts) {
        const elig = this.groupWebhookAccountEligibility(nodeId, input.groupId, isShared, accountId, now);
        if (!elig || elig.policyRevision !== input.policyRevision) continue;
        const hooks = this.all<WebhookRow>(
          'SELECT * FROM platform_push_webhooks WHERE account_id=? AND enabled=1 AND include_groups=1',
          accountId,
        );
        for (const hook of hooks) {
          if (hook.enabled_at > input.occurredAt + PLATFORM_CLOCK_TOLERANCE_MS) continue;
          if (!webhookMatchesGroupEvent(hook, input.kind, isShared)) continue;
          if (hook.when_offline_only === 1 && (onlineSet.has(accountId) || this.appEvents?.hasOnlineAppStream(accountId) === true)) continue;
          if (hook.circuit_open_until !== null && hook.circuit_open_until > now) continue;
          if (hook.cooldown_seconds > 0 && hook.last_delivered_at !== null
            && now - hook.last_delivered_at < hook.cooldown_seconds * 1000) continue;
          hookAdditions.push({
            hook,
            accountId,
            accountEpoch: elig.accountEpoch,
            nodeEpoch: elig.nodeEpoch,
            memberEpoch: elig.memberEpoch,
          });
        }
      }
      if (hookAdditions.length > 0) {
        const count = this.get<{ count: number }>('SELECT count(*) AS count FROM platform_bot_group_webhook_deliveries');
        requirePlatform(count && count.count + hookAdditions.length <= MAX_DELIVERIES, 'rate/limited');
      }
      for (const item of hookAdditions) {
        this.run(
          `INSERT OR IGNORE INTO platform_bot_group_webhook_deliveries(
             delivery_id,node_id,event_id,group_id,shared,webhook_id,account_id,
             account_epoch,node_epoch,member_epoch,state,next_at
           ) VALUES(?,?,?,?,?,?,?,?,?,?,'queued',?)`,
          opaqueId('gwd_'), nodeId, input.eventId, input.groupId, sharedFlag, item.hook.webhook_id,
          item.accountId, item.accountEpoch, item.nodeEpoch, item.memberEpoch, now,
        );
      }
    }

    if (this.appEvents && recipientAccounts.length > 0) {
      const target = input.kind === 'bot/group-confirm-request' && input.confirmId
        ? { nodeId, groupId: input.groupId, shared: false as const, confirmId: input.confirmId }
        : {
            nodeId,
            groupId: input.groupId,
            shared: isShared,
            ...(input.kind === 'bot/group-mention' ? { mentioned: true } : {}),
          };
      for (const accountId of recipientAccounts) {
        this.appEvents.recordSignal({
          accountId,
          eventId: input.eventId,
          domain: 'bot-group',
          kind: input.kind,
          target,
          occurredAt: input.occurredAt,
          expiresAt: input.expiresAt,
        }, now);
      }
    }

    return this.groupEventStats(nodeId, input.eventId);
  }

  private groupEventStats(nodeId: string, eventId: string): BotGroupPushEventResponse {
    const fcm = this.get<{ queued: number; accepted: number; invalidated: number }>(
      `SELECT count(CASE WHEN state IN ('queued','sending') THEN 1 END) AS queued,
              count(accepted_at) AS accepted,
              count(CASE WHEN state='invalidated' THEN 1 END) AS invalidated
       FROM platform_bot_group_push_deliveries WHERE node_id=? AND event_id=?`,
      nodeId, eventId,
    )!;
    const hook = this.get<{ queued: number; accepted: number; invalidated: number }>(
      `SELECT count(CASE WHEN state IN ('queued','sending') THEN 1 END) AS queued,
              count(accepted_at) AS accepted,
              count(CASE WHEN state IN ('invalidated','failed') THEN 1 END) AS invalidated
       FROM platform_bot_group_webhook_deliveries WHERE node_id=? AND event_id=?`,
      nodeId, eventId,
    )!;
    return {
      schemaVersion: 1,
      eventId,
      state: 'recorded',
      queued: fcm.queued + hook.queued,
      accepted: fcm.accepted + hook.accepted,
      invalidated: fcm.invalidated + hook.invalidated,
    };
  }

  private authorizeGroupFcmDelivery(row: BotGroupDeliveryRow, now: number) {
    if (row.state === 'invalidated') return null;
    const event = this.get<BotGroupEventRow>(
      'SELECT * FROM platform_bot_group_push_events WHERE node_id=? AND event_id=?',
      row.node_id, row.event_id,
    );
    if (!event?.kind || !event.group_id || !event.group_kind
      || event.revoked || event.expires_at <= now || event.policy_revision === null) return null;
    const isShared = row.shared === 1;
    if ((event.group_kind === 'shared') !== isShared) return null;
    if (isShared && event.kind === 'bot/group-confirm-request') return null;
    if (isShared && event.sender_account_id && event.sender_account_id === row.account_id) return null;
    const sub = this.get<BotGroupSubRow>(
      'SELECT * FROM platform_bot_group_push_subscriptions WHERE subscription_id=?',
      row.subscription_id,
    );
    if (!sub || sub.registration_id !== row.registration_id || sub.node_id !== row.node_id
      || sub.group_id !== event.group_id || sub.shared !== row.shared || sub.kind !== event.kind) return null;
    const channel = this.channel(row.registration_id);
    if (!channel?.token || channel.login_id !== row.login_id || channel.generation !== row.generation
      || channel.account_id !== row.account_id) return null;
    const elig = this.eligibleGroupChannel(channel, row.node_id, event.group_id, isShared, event.policy_revision, now);
    if (!elig || botCanonicalJson(elig.authEpoch) !== row.epochs) return null;
    return {
      event,
      channel,
      token: channel.token,
      expiresAt: Math.min(event.expires_at, elig.policyExpiresAt, elig.loginAbsoluteExpiresAt, now + PUSH_AUTHORIZATION_LIFETIME_MS),
    };
  }

  private resolveGroup(identity: PushAppIdentity, deliveryId: string, now: number): BotPushResolveResponse {
    const row = this.get<BotGroupDeliveryRow>('SELECT * FROM platform_bot_group_push_deliveries WHERE delivery_id=?', deliveryId);
    requirePlatform(
      row && row.registration_id === identity.registrationId && row.login_id === identity.loginId
      && row.account_id === identity.accountId && row.dispatched_at !== null,
      'resource/not-found',
    );
    const live = this.authorizeGroupFcmDelivery(row, now);
    requirePlatform(
      live && live.channel.device_id === identity.deviceId && live.channel.key_fingerprint === identity.keyFingerprint
      && live.channel.account_id === identity.accountId && live.event.group_id && live.event.kind,
      'resource/not-found',
    );
    if (live.event.kind === 'bot/group-confirm-request') {
      requirePlatform(live.event.confirm_id, 'resource/not-found');
      return {
        schemaVersion: 1,
        targetKind: 'group',
        nodeId: row.node_id,
        groupId: live.event.group_id,
        shared: row.shared === 1,
        kind: live.event.kind,
        confirmId: live.event.confirm_id,
        eventId: row.event_id,
        expiresAt: live.expiresAt,
      };
    }
    return {
      schemaVersion: 1,
      targetKind: 'group',
      nodeId: row.node_id,
      groupId: live.event.group_id,
      shared: row.shared === 1,
      kind: live.event.kind,
      eventId: row.event_id,
      expiresAt: live.expiresAt,
    };
  }

  private invalidateGroupFcmDelivery(deliveryId: string): void {
    this.run(`UPDATE platform_bot_group_push_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL WHERE delivery_id=?`, deliveryId);
  }

  private invalidateFcmDelivery(deliveryId: string): void {
    this.run(`UPDATE platform_bot_push_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL WHERE delivery_id=?`, deliveryId);
  }

  private invalidateWebhookDelivery(deliveryId: string): void {
    this.run(`UPDATE platform_bot_webhook_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL WHERE delivery_id=?`, deliveryId);
  }

  private invalidateGroupWebhookDelivery(deliveryId: string): void {
    this.run(`UPDATE platform_bot_group_webhook_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL WHERE delivery_id=?`, deliveryId);
  }

  private reap(now: number): void {
    this.run('DELETE FROM platform_bot_push_events WHERE retain_until<=?', now);
    this.run(
      `UPDATE platform_bot_push_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
       WHERE state IN ('queued','sending') AND EXISTS (
         SELECT 1 FROM platform_bot_push_events e
         WHERE e.node_id=platform_bot_push_deliveries.node_id AND e.event_id=platform_bot_push_deliveries.event_id
           AND (e.expires_at<=? OR e.revoked=1)
       )`,
      now,
    );
    this.run(
      `UPDATE platform_bot_webhook_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
       WHERE state IN ('queued','sending') AND EXISTS (
         SELECT 1 FROM platform_bot_push_events e
         WHERE e.node_id=platform_bot_webhook_deliveries.node_id AND e.event_id=platform_bot_webhook_deliveries.event_id
           AND (e.expires_at<=? OR e.revoked=1)
       )`,
      now,
    );
    this.run(
      `UPDATE platform_bot_webhook_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
       WHERE state IN ('queued','sending') AND EXISTS (
         SELECT 1 FROM platform_users u
         WHERE u.account_id=platform_bot_webhook_deliveries.account_id
           AND (u.status<>'active' OR u.account_epoch<>platform_bot_webhook_deliveries.account_epoch)
       )`,
    );
    this.run(
      `UPDATE platform_bot_webhook_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
       WHERE state IN ('queued','sending') AND EXISTS (
         SELECT 1 FROM platform_push_webhooks w
         WHERE w.webhook_id=platform_bot_webhook_deliveries.webhook_id AND (w.enabled=0 OR w.include_bots=0)
       )`,
    );
    this.run('DELETE FROM platform_bot_group_push_events WHERE retain_until<=?', now);
    this.run(
      `UPDATE platform_bot_group_push_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
       WHERE state IN ('queued','sending') AND EXISTS (
         SELECT 1 FROM platform_bot_group_push_events e
         WHERE e.node_id=platform_bot_group_push_deliveries.node_id AND e.event_id=platform_bot_group_push_deliveries.event_id
           AND (e.expires_at<=? OR e.revoked=1)
       )`,
      now,
    );
    this.run(
      `UPDATE platform_bot_group_push_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
       WHERE shared=1 AND state IN ('queued','sending') AND (
         NOT EXISTS (SELECT 1 FROM platform_bot_groups g WHERE g.group_id=platform_bot_group_push_deliveries.group_id AND g.status='active')
         OR NOT EXISTS (SELECT 1 FROM platform_bot_group_members m WHERE m.group_id=platform_bot_group_push_deliveries.group_id AND m.account_id=platform_bot_group_push_deliveries.account_id AND m.status='active')
       )`,
    );
    this.run(
      `UPDATE platform_bot_group_webhook_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
       WHERE state IN ('queued','sending') AND EXISTS (
         SELECT 1 FROM platform_bot_group_push_events e
         WHERE e.node_id=platform_bot_group_webhook_deliveries.node_id AND e.event_id=platform_bot_group_webhook_deliveries.event_id
           AND (e.expires_at<=? OR e.revoked=1)
       )`,
      now,
    );
    this.run(
      `UPDATE platform_bot_group_webhook_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
       WHERE state IN ('queued','sending') AND EXISTS (
         SELECT 1 FROM platform_users u
         WHERE u.account_id=platform_bot_group_webhook_deliveries.account_id
           AND (u.status<>'active' OR u.account_epoch<>platform_bot_group_webhook_deliveries.account_epoch)
       )`,
    );
    this.run(
      `UPDATE platform_bot_group_webhook_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
       WHERE state IN ('queued','sending') AND EXISTS (
         SELECT 1 FROM platform_push_webhooks w
         WHERE w.webhook_id=platform_bot_group_webhook_deliveries.webhook_id AND (w.enabled=0 OR coalesce(w.include_groups,0)<>1)
       )`,
    );
    this.run(
      `UPDATE platform_bot_group_webhook_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
       WHERE shared=1 AND state IN ('queued','sending') AND (
         NOT EXISTS (SELECT 1 FROM platform_bot_groups g WHERE g.group_id=platform_bot_group_webhook_deliveries.group_id AND g.status='active')
         OR NOT EXISTS (
           SELECT 1 FROM platform_bot_group_members m
           WHERE m.group_id=platform_bot_group_webhook_deliveries.group_id
             AND m.account_id=platform_bot_group_webhook_deliveries.account_id
             AND m.status='active'
             AND m.member_epoch=platform_bot_group_webhook_deliveries.member_epoch
         )
       )`,
    );
    this.run(
      `UPDATE platform_bot_group_push_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
       WHERE state IN ('queued','sending') AND NOT EXISTS (
         SELECT 1 FROM platform_push_channels c
         WHERE c.registration_id=platform_bot_group_push_deliveries.registration_id
           AND c.login_id=platform_bot_group_push_deliveries.login_id
           AND c.generation=platform_bot_group_push_deliveries.generation
           AND c.token IS NOT NULL
       )`,
    );
  }

  private claimFcm(): (Claim & { provider: PushDeviceProviderName }) | null {
    const now = this.store.trustedNow();
    const due = `SELECT d.* FROM platform_bot_push_deliveries d JOIN platform_bot_push_events e USING(node_id,event_id)
      WHERE ((d.state='queued' AND d.next_at<=?) OR (d.state='sending' AND d.claim_until<=?))
      AND e.expires_at>? AND e.revoked=0 ORDER BY d.next_at,d.delivery_id LIMIT 1`;
    if (!this.get(due, now, now, now)) return null;
    return this.store.transaction(time => {
      const row = this.get<BotDeliveryRow>(due, time, time, time);
      if (!row) return null;
      const live = row.attempts < MAX_FCM_ATTEMPTS ? this.authorizeFcmDelivery(row, time) : null;
      if (!live) {
        this.invalidateFcmDelivery(row.delivery_id);
        return null;
      }
      const attemptId = opaqueId('bpa_');
      this.run(
        `UPDATE platform_bot_push_deliveries SET state='sending',claim_until=?,attempt_id=?,attempts=attempts+1 WHERE delivery_id=?`,
        time + CLAIM_MS, attemptId, row.delivery_id,
      );
      return { deliveryId: row.delivery_id, attemptId, attempts: row.attempts + 1, provider: live.channel.provider };
    });
  }

  private dispatchFcmMessage(claim: Claim): PushProviderMessage | null {
    return this.store.transaction(now => {
      const row = this.get<BotDeliveryRow>('SELECT * FROM platform_bot_push_deliveries WHERE delivery_id=?', claim.deliveryId);
      if (row?.state !== 'sending' || row.attempt_id !== claim.attemptId) return null;
      const live = this.authorizeFcmDelivery(row, now);
      if (!live || live.expiresAt <= now) {
        this.invalidateFcmDelivery(row.delivery_id);
        return null;
      }
      this.run('UPDATE platform_bot_push_deliveries SET dispatched_at=coalesce(dispatched_at,?) WHERE delivery_id=?', now, row.delivery_id);
      return {
        token: live.token,
        ttlMs: live.expiresAt - now,
        data: {
          v: '1',
          deliveryId: row.delivery_id,
          subscriptionId: row.subscription_id,
          eventId: row.event_id,
          channelGeneration: String(row.generation),
          expiresAt: String(live.expiresAt),
        },
      };
    });
  }

  private finishFcm(claim: Claim, result: PushProviderResult): void {
    this.store.transaction(now => {
      const row = this.get<BotDeliveryRow>('SELECT * FROM platform_bot_push_deliveries WHERE delivery_id=?', claim.deliveryId);
      if (row?.state !== 'sending' || row.attempt_id !== claim.attemptId) return;
      if (result.status === 'accepted') {
        this.run(
          `UPDATE platform_bot_push_deliveries SET state='accepted',accepted_at=?,claim_until=NULL,attempt_id=NULL WHERE delivery_id=?`,
          now, row.delivery_id,
        );
        return;
      }
      if (result.status === 'invalid-token') {
        const channel = this.channel(row.registration_id);
        if (channel?.login_id === row.login_id && channel.generation === row.generation && channel.token) {
          this.run(
            `UPDATE platform_push_channels SET token=NULL,invalid_token_digest=? WHERE registration_id=? AND login_id=? AND generation=?`,
            sha256(channel.token), channel.registration_id, channel.login_id, channel.generation,
          );
        }
      }
      if (result.status === 'retry' && claim.attempts < MAX_FCM_ATTEMPTS) {
        const providerDelay = Number.isSafeInteger(result.retryAfterMs) ? Math.max(0, result.retryAfterMs!) : 0;
        const wait = Math.max(providerDelay, 1_000 * 2 ** (claim.attempts - 1));
        const expiresAt = this.get<{ expires_at: number }>(
          'SELECT expires_at FROM platform_bot_push_events WHERE node_id=? AND event_id=?', row.node_id, row.event_id,
        )?.expires_at ?? 0;
        if (wait < expiresAt - now) {
          this.run(
            `UPDATE platform_bot_push_deliveries SET state='queued',claim_until=NULL,attempt_id=NULL,next_at=? WHERE delivery_id=?`,
            now + wait, row.delivery_id,
          );
          return;
        }
      }
      this.invalidateFcmDelivery(row.delivery_id);
    });
  }

  private authorizeWebhookDelivery(row: BotWebhookDeliveryRow, now: number) {
    if (!this.webhooks.enabled || row.state === 'invalidated' || row.state === 'accepted' || row.state === 'failed') return null;
    const event = this.get<BotEventRow>(
      'SELECT * FROM platform_bot_push_events WHERE node_id=? AND event_id=?', row.node_id, row.event_id,
    );
    if (!event?.kind || !event.bot_id || event.revoked || event.expires_at <= now || event.policy_revision === null) return null;
    const hook = this.get<WebhookRow>('SELECT * FROM platform_push_webhooks WHERE webhook_id=?', row.webhook_id);
    if (!hook || hook.enabled !== 1 || hook.account_id !== row.account_id) return null;
    if (!webhookMatchesBotEvent(hook, event.kind)) return null;
    if (hook.circuit_open_until !== null && hook.circuit_open_until > now) return null;
    const elig = this.bots.botWebhookAccountEligibility(row.node_id, row.bot_id, row.account_id, now);
    if (
      !elig ||
      elig.policyRevision !== event.policy_revision ||
      elig.accountEpoch !== row.account_epoch ||
      elig.nodeEpoch !== row.node_epoch ||
      elig.grantEpoch !== row.grant_epoch
    ) {
      return null;
    }
    return {
      event,
      hook,
      expiresAt: Math.min(event.expires_at, elig.policyExpiresAt, now + PUSH_AUTHORIZATION_LIFETIME_MS),
    };
  }

  private claimWebhook(): Claim | null {
    if (!this.webhooks.enabled) return null;
    const now = this.store.trustedNow();
    const due = `SELECT d.* FROM platform_bot_webhook_deliveries d JOIN platform_bot_push_events e USING(node_id,event_id)
      WHERE ((d.state='queued' AND d.next_at<=?) OR (d.state='sending' AND d.claim_until<=?))
      AND e.expires_at>? AND e.revoked=0 ORDER BY d.next_at,d.delivery_id LIMIT 1`;
    if (!this.get(due, now, now, now)) return null;
    return this.store.transaction(time => {
      const row = this.get<BotWebhookDeliveryRow>(due, time, time, time);
      if (!row) return null;
      if (row.attempts >= MAX_WEBHOOK_ATTEMPTS || !this.authorizeWebhookDelivery(row, time)) {
        this.invalidateWebhookDelivery(row.delivery_id);
        return null;
      }
      const attemptId = opaqueId('bwa_');
      this.run(
        `UPDATE platform_bot_webhook_deliveries SET state='sending',claim_until=?,attempt_id=?,attempts=attempts+1 WHERE delivery_id=?`,
        time + CLAIM_MS, attemptId, row.delivery_id,
      );
      return { deliveryId: row.delivery_id, attemptId, attempts: row.attempts + 1 };
    });
  }

  private prepareWebhookDispatch(claim: Claim) {
    return this.store.transaction(now => {
      const row = this.get<BotWebhookDeliveryRow>('SELECT * FROM platform_bot_webhook_deliveries WHERE delivery_id=?', claim.deliveryId);
      if (row?.state !== 'sending' || row.attempt_id !== claim.attemptId) return null;
      const live = this.authorizeWebhookDelivery(row, now);
      if (!live || live.expiresAt <= now || !live.event.kind || isBotTaskPushKind(live.event.kind)) {
        this.invalidateWebhookDelivery(row.delivery_id);
        return null;
      }
      if (!this.webhooks.reserveDelivery('bot', claim, live.hook.webhook_id, now)) return null;
      this.run('UPDATE platform_bot_webhook_deliveries SET dispatched_at=coalesce(dispatched_at,?) WHERE delivery_id=?', now, row.delivery_id);
      const botDisplayName = this.bots.botDisplayName(row.node_id, row.bot_id);
      const request = buildBotWebhookRequest(live.hook.channel, live.hook.url, live.hook.secret, {
        kind: live.event.kind,
        nodeId: row.node_id,
        botId: row.bot_id,
        botDisplayName,
        occurredAt: live.event.occurred_at ?? now,
        expiresAt: live.expiresAt,
        deliveryId: row.delivery_id,
      }, now);
      return { channel: live.hook.channel, request };
    });
  }

  private claimGroupFcm(): (Claim & { provider: PushDeviceProviderName }) | null {
    const now = this.store.trustedNow();
    const due = `SELECT d.* FROM platform_bot_group_push_deliveries d JOIN platform_bot_group_push_events e USING(node_id,event_id)
      WHERE ((d.state='queued' AND d.next_at<=?) OR (d.state='sending' AND d.claim_until<=?))
      AND e.expires_at>? AND e.revoked=0 ORDER BY d.next_at,d.delivery_id LIMIT 1`;
    if (!this.get(due, now, now, now)) return null;
    return this.store.transaction(time => {
      const row = this.get<BotGroupDeliveryRow>(due, time, time, time);
      if (!row) return null;
      const live = row.attempts < MAX_FCM_ATTEMPTS ? this.authorizeGroupFcmDelivery(row, time) : null;
      if (!live) {
        this.invalidateGroupFcmDelivery(row.delivery_id);
        return null;
      }
      const attemptId = opaqueId('bga_');
      this.run(
        `UPDATE platform_bot_group_push_deliveries SET state='sending',claim_until=?,attempt_id=?,attempts=attempts+1 WHERE delivery_id=?`,
        time + CLAIM_MS, attemptId, row.delivery_id,
      );
      return { deliveryId: row.delivery_id, attemptId, attempts: row.attempts + 1, provider: live.channel.provider };
    });
  }

  private dispatchGroupFcmMessage(claim: Claim): PushProviderMessage | null {
    return this.store.transaction(now => {
      const row = this.get<BotGroupDeliveryRow>('SELECT * FROM platform_bot_group_push_deliveries WHERE delivery_id=?', claim.deliveryId);
      if (row?.state !== 'sending' || row.attempt_id !== claim.attemptId) return null;
      const live = this.authorizeGroupFcmDelivery(row, now);
      if (!live || live.expiresAt <= now) {
        this.invalidateGroupFcmDelivery(row.delivery_id);
        return null;
      }
      this.run('UPDATE platform_bot_group_push_deliveries SET dispatched_at=coalesce(dispatched_at,?) WHERE delivery_id=?', now, row.delivery_id);
      return {
        token: live.token,
        ttlMs: live.expiresAt - now,
        data: {
          v: '1',
          deliveryId: row.delivery_id,
          subscriptionId: row.subscription_id,
          eventId: row.event_id,
          channelGeneration: String(row.generation),
          expiresAt: String(live.expiresAt),
        },
      };
    });
  }

  private finishGroupFcm(claim: Claim, result: PushProviderResult): void {
    this.store.transaction(now => {
      const row = this.get<BotGroupDeliveryRow>('SELECT * FROM platform_bot_group_push_deliveries WHERE delivery_id=?', claim.deliveryId);
      if (row?.state !== 'sending' || row.attempt_id !== claim.attemptId) return;
      if (result.status === 'accepted') {
        this.run(
          `UPDATE platform_bot_group_push_deliveries SET state='accepted',accepted_at=?,claim_until=NULL,attempt_id=NULL WHERE delivery_id=?`,
          now, row.delivery_id,
        );
        return;
      }
      if (result.status === 'invalid-token') {
        const channel = this.channel(row.registration_id);
        if (channel?.login_id === row.login_id && channel.generation === row.generation && channel.token) {
          this.run(
            `UPDATE platform_push_channels SET token=NULL,invalid_token_digest=? WHERE registration_id=? AND login_id=? AND generation=?`,
            sha256(channel.token), channel.registration_id, channel.login_id, channel.generation,
          );
        }
      }
      if (result.status === 'retry' && claim.attempts < MAX_FCM_ATTEMPTS) {
        const providerDelay = Number.isSafeInteger(result.retryAfterMs) ? Math.max(0, result.retryAfterMs!) : 0;
        const wait = Math.max(providerDelay, 1_000 * 2 ** (claim.attempts - 1));
        const expiresAt = this.get<{ expires_at: number }>(
          'SELECT expires_at FROM platform_bot_group_push_events WHERE node_id=? AND event_id=?', row.node_id, row.event_id,
        )?.expires_at ?? 0;
        if (wait < expiresAt - now) {
          this.run(
            `UPDATE platform_bot_group_push_deliveries SET state='queued',claim_until=NULL,attempt_id=NULL,next_at=? WHERE delivery_id=?`,
            now + wait, row.delivery_id,
          );
          return;
        }
      }
      this.invalidateGroupFcmDelivery(row.delivery_id);
    });
  }

  private async deliverGroupFcm(provider: PushProvider, claim: Claim): Promise<void> {
    const signal = AbortSignal.any([this.stopping.signal, AbortSignal.timeout(PROVIDER_TIMEOUT_MS)]);
    let result: PushProviderResult | null;
    try {
      const sender = await untilAborted(signal, () => provider.prepare(signal));
      const message = this.dispatchGroupFcmMessage(claim);
      result = message && await untilAborted(signal, () => sender.send(message, signal));
    } catch {
      result = { status: 'retry' };
    }
    if (result && !this.stopping.signal.aborted) this.finishGroupFcm(claim, result);
  }

  private async deliverFcm(provider: PushProvider, claim: Claim): Promise<void> {
    const signal = AbortSignal.any([this.stopping.signal, AbortSignal.timeout(PROVIDER_TIMEOUT_MS)]);
    let result: PushProviderResult | null;
    try {
      const sender = await untilAborted(signal, () => provider.prepare(signal));
      const message = this.dispatchFcmMessage(claim);
      result = message && await untilAborted(signal, () => sender.send(message, signal));
    } catch {
      result = { status: 'retry' };
    }
    if (result && !this.stopping.signal.aborted) this.finishFcm(claim, result);
  }

  private authorizeGroupWebhookDelivery(row: BotGroupWebhookDeliveryRow, now: number) {
    if (!this.webhooks.enabled || row.state === 'invalidated' || row.state === 'accepted' || row.state === 'failed') return null;
    const event = this.get<BotGroupEventRow>(
      'SELECT * FROM platform_bot_group_push_events WHERE node_id=? AND event_id=?',
      row.node_id, row.event_id,
    );
    if (!event?.kind || !event.group_id || !event.group_kind
      || event.revoked || event.expires_at <= now || event.policy_revision === null) return null;
    const isShared = row.shared === 1;
    if ((event.group_kind === 'shared') !== isShared) return null;
    if (isShared && event.kind === 'bot/group-confirm-request') return null;
    if (isShared && event.sender_account_id && event.sender_account_id === row.account_id) return null;
    const hook = this.get<WebhookRow>('SELECT * FROM platform_push_webhooks WHERE webhook_id=?', row.webhook_id);
    if (!hook || hook.enabled !== 1 || hook.account_id !== row.account_id) return null;
    if (!webhookMatchesGroupEvent(hook, event.kind, isShared)) return null;
    if (hook.circuit_open_until !== null && hook.circuit_open_until > now) return null;
    const elig = this.groupWebhookAccountEligibility(row.node_id, event.group_id, isShared, row.account_id, now);
    if (
      !elig ||
      elig.policyRevision !== event.policy_revision ||
      elig.accountEpoch !== row.account_epoch ||
      elig.nodeEpoch !== row.node_epoch ||
      elig.memberEpoch !== row.member_epoch
    ) {
      return null;
    }
    return {
      event,
      hook,
      isShared,
      expiresAt: Math.min(event.expires_at, elig.policyExpiresAt, now + PUSH_AUTHORIZATION_LIFETIME_MS),
    };
  }

  private claimGroupWebhook(): Claim | null {
    if (!this.webhooks.enabled) return null;
    const now = this.store.trustedNow();
    const due = `SELECT d.* FROM platform_bot_group_webhook_deliveries d JOIN platform_bot_group_push_events e USING(node_id,event_id)
      WHERE ((d.state='queued' AND d.next_at<=?) OR (d.state='sending' AND d.claim_until<=?))
      AND e.expires_at>? AND e.revoked=0 ORDER BY d.next_at,d.delivery_id LIMIT 1`;
    if (!this.get(due, now, now, now)) return null;
    return this.store.transaction(time => {
      const row = this.get<BotGroupWebhookDeliveryRow>(due, time, time, time);
      if (!row) return null;
      if (row.attempts >= MAX_WEBHOOK_ATTEMPTS || !this.authorizeGroupWebhookDelivery(row, time)) {
        this.invalidateGroupWebhookDelivery(row.delivery_id);
        return null;
      }
      const attemptId = opaqueId('gwa_');
      this.run(
        `UPDATE platform_bot_group_webhook_deliveries SET state='sending',claim_until=?,attempt_id=?,attempts=attempts+1 WHERE delivery_id=?`,
        time + CLAIM_MS, attemptId, row.delivery_id,
      );
      return { deliveryId: row.delivery_id, attemptId, attempts: row.attempts + 1 };
    });
  }

  private prepareGroupWebhookDispatch(claim: Claim) {
    return this.store.transaction(now => {
      const row = this.get<BotGroupWebhookDeliveryRow>('SELECT * FROM platform_bot_group_webhook_deliveries WHERE delivery_id=?', claim.deliveryId);
      if (row?.state !== 'sending' || row.attempt_id !== claim.attemptId) return null;
      const live = this.authorizeGroupWebhookDelivery(row, now);
      if (!live || live.expiresAt <= now || !live.event.kind) {
        this.invalidateGroupWebhookDelivery(row.delivery_id);
        return null;
      }
      if (!this.webhooks.reserveDelivery('botGroup', claim, live.hook.webhook_id, now)) return null;
      this.run('UPDATE platform_bot_group_webhook_deliveries SET dispatched_at=coalesce(dispatched_at,?) WHERE delivery_id=?', now, row.delivery_id);
      const groupDisplayName = live.isShared
        ? (this.get<{ title: string }>('SELECT title FROM platform_bot_groups WHERE group_id=?', row.group_id)?.title ?? '协作群')
        : '个人群聊';
      const request = buildBotGroupWebhookRequest(live.hook.channel, live.hook.url, live.hook.secret, {
        kind: live.event.kind,
        nodeId: row.node_id,
        groupId: row.group_id,
        shared: live.isShared,
        groupDisplayName,
        occurredAt: live.event.occurred_at ?? now,
        expiresAt: live.expiresAt,
        deliveryId: row.delivery_id,
      }, now);
      return { channel: live.hook.channel, request };
    });
  }

  private async drainOneGroupWebhook(): Promise<boolean> {
    if (!this.webhooks.enabled || this.stopping.signal.aborted) return false;
    const claim = this.claimGroupWebhook();
    if (!claim) return false;
    const prepared = this.prepareGroupWebhookDispatch(claim);
    if (prepared) await this.webhooks.deliverClaim('botGroup', claim, prepared, this.stopping.signal);
    return true;
  }

  private async drainOneWebhook(): Promise<boolean> {
    if (!this.webhooks.enabled || this.stopping.signal.aborted) return false;
    const claim = this.claimWebhook();
    if (!claim) return false;
    const prepared = this.prepareWebhookDispatch(claim);
    if (prepared) await this.webhooks.deliverClaim('bot', claim, prepared, this.stopping.signal);
    return true;
  }

  async drain(): Promise<void> {
    if (performance.now() >= this.maintenanceAt) {
      this.store.transaction(now => this.reap(now));
      this.maintenanceAt = performance.now() + MAINTENANCE_MS;
    }
    if (this.hasDeviceProvider()) {
      for (let i = 0; i < MAX_BATCH && !this.stopping.signal.aborted; i++) {
        const claim = this.claimFcm();
        if (!claim) break;
        const provider = this.providers.get(claim.provider);
        if (!provider) {
          this.store.transaction(() => this.invalidateFcmDelivery(claim.deliveryId));
          continue;
        }
        await this.deliverFcm(provider, claim);
      }
      for (let i = 0; i < MAX_BATCH && !this.stopping.signal.aborted; i++) {
        const claim = this.claimGroupFcm();
        if (!claim) break;
        const provider = this.providers.get(claim.provider);
        if (!provider) {
          this.store.transaction(() => this.invalidateGroupFcmDelivery(claim.deliveryId));
          continue;
        }
        await this.deliverGroupFcm(provider, claim);
      }
    }
    if (this.webhooks.enabled) {
      for (let i = 0; i < MAX_BATCH && !this.stopping.signal.aborted; i++) {
        if (!await this.drainOneWebhook()) break;
      }
      for (let i = 0; i < MAX_BATCH && !this.stopping.signal.aborted; i++) {
        if (!await this.drainOneGroupWebhook()) break;
      }
    }
  }

  start(): void {
    const tick = () => {
      if (this.running || this.stopping.signal.aborted) return;
      this.running = this.drain().catch(() => {
        // Claim expires cleanly if storage or trusted time is unavailable.
      }).finally(() => { this.running = undefined; });
    };
    this.timer = setInterval(tick, this.hasAnyProvider() ? 250 : MAINTENANCE_MS);
    this.timer.unref();
    tick();
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.stopping.abort();
    await this.running;
  }
}
