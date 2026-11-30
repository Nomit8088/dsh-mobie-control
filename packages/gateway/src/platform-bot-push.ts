import { randomBytes } from 'node:crypto';
import type { SQLInputValue } from 'node:sqlite';
import {
  BOT_PUSH_EVENT_LIFETIME_MS,
  BOT_PUSH_KINDS,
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
import type { PlatformBots } from './platform-bots.ts';
import type { PlatformControl } from './platform-control.ts';
import type { PushAppIdentity } from './platform-push.ts';
import type { PushProvider, PushProviderMessage, PushProviderResult } from './platform-push-provider.ts';
import type { PlatformStore } from './platform-store.ts';
import type { PlatformWebhook } from './platform-webhook.ts';
import { buildBotWebhookRequest, evaluateWebhookResponse } from './platform-webhook-format.ts';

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
const MAX_WEBHOOK_ATTEMPTS = 4;
const MAX_BATCH = 24;
const CIRCUIT_BREAKER_THRESHOLD = 5;
const CIRCUIT_BACKOFF_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000] as const;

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
  consecutive_failures: number;
  circuit_open_until: number | null;
  last_delivered_at: number | null;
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

type Claim = { deliveryId: string; attemptId: string; attempts: number };

const opaqueId = (prefix: 'bps_' | 'bpd_' | 'bpa_' | 'bwd_' | 'bwa_') =>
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
  const hostIds = parseJsonStringArray<string>(hook.host_ids);
  // Webhooks pinned to specific DSH hosts do not match Bot events; global webhooks (hostIds = []) match Bots.
  if (hostIds.length > 0) return false;
  const kinds = parseJsonStringArray<PushKind>(hook.kinds);
  return kinds.includes(botKindToWebhookPushKind(kind));
}

function circuitBackoffMs(consecutiveFailures: number): number {
  const idx = Math.min(Math.max(0, consecutiveFailures - CIRCUIT_BREAKER_THRESHOLD), CIRCUIT_BACKOFF_MS.length - 1);
  return CIRCUIT_BACKOFF_MS[idx]!;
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

  constructor(
    store: PlatformStore,
    control: PlatformControl,
    bots: PlatformBots,
    provider: PushProvider | readonly PushProvider[] | null | undefined,
    webhooks: PlatformWebhook,
  ) {
    this.store = store;
    this.control = control;
    this.bots = bots;
    const list = provider == null ? [] : Array.isArray(provider) ? provider : [provider];
    this.providers = new Map(list.map(item => [item.name, item]));
    this.webhooks = webhooks;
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

  status(identity: PushAppIdentity, nodeId: string, botId: string, now: number): BotPushStatusResponse {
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
    requirePlatform(this.hasAnyProvider(), 'authority/unavailable');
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
    if (this.webhooks.enabled) {
      const hooks = this.all<WebhookRow>(
        'SELECT * FROM platform_push_webhooks WHERE account_id=? AND enabled=1',
        input.accountId,
      );
      const hookAdditions: WebhookRow[] = [];
      for (const hook of hooks) {
        if (hook.enabled_at > input.occurredAt + PLATFORM_CLOCK_TOLERANCE_MS) continue;
        if (!webhookMatchesBotEvent(hook, input.kind)) continue;
        if (hook.when_offline_only === 1 && input.online === true) continue;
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

  private invalidateFcmDelivery(deliveryId: string): void {
    this.run(`UPDATE platform_bot_push_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL WHERE delivery_id=?`, deliveryId);
  }

  private invalidateWebhookDelivery(deliveryId: string): void {
    this.run(`UPDATE platform_bot_webhook_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL WHERE delivery_id=?`, deliveryId);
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
         WHERE w.webhook_id=platform_bot_webhook_deliveries.webhook_id AND w.enabled=0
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
      if (!live || live.expiresAt <= now || !live.event.kind) {
        this.invalidateWebhookDelivery(row.delivery_id);
        return null;
      }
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

  private finishWebhook(claim: Claim, evaluation: ReturnType<typeof evaluateWebhookResponse>): void {
    this.store.transaction(now => {
      const row = this.get<BotWebhookDeliveryRow>('SELECT * FROM platform_bot_webhook_deliveries WHERE delivery_id=?', claim.deliveryId);
      if (row?.state !== 'sending' || row.attempt_id !== claim.attemptId) return;
      if (evaluation.outcome === 'accepted') {
        this.run(
          `UPDATE platform_bot_webhook_deliveries SET state='accepted',accepted_at=?,error_code=NULL,claim_until=NULL,attempt_id=NULL WHERE delivery_id=?`,
          now, row.delivery_id,
        );
        this.run(
          `UPDATE platform_push_webhooks SET consecutive_failures=0,circuit_open_until=NULL,last_error_code=NULL,last_delivered_at=? WHERE webhook_id=?`,
          now, row.webhook_id,
        );
        return;
      }
      if (evaluation.outcome === 'retry' && claim.attempts < MAX_WEBHOOK_ATTEMPTS) {
        const providerDelay = Number.isSafeInteger(evaluation.retryAfterMs) ? Math.max(0, evaluation.retryAfterMs!) : 0;
        const wait = Math.max(providerDelay, 2_000 * 2 ** (claim.attempts - 1));
        const expiresAt = this.get<{ expires_at: number }>(
          'SELECT expires_at FROM platform_bot_push_events WHERE node_id=? AND event_id=?', row.node_id, row.event_id,
        )?.expires_at ?? 0;
        if (wait < expiresAt - now) {
          this.run(
            `UPDATE platform_bot_webhook_deliveries SET state='queued',error_code=?,claim_until=NULL,attempt_id=NULL,next_at=? WHERE delivery_id=?`,
            evaluation.errorCode, now + wait, row.delivery_id,
          );
          return;
        }
      }
      this.run(
        `UPDATE platform_bot_webhook_deliveries SET state='failed',error_code=?,claim_until=NULL,attempt_id=NULL WHERE delivery_id=?`,
        evaluation.errorCode, row.delivery_id,
      );
      const hook = this.get<{ consecutive_failures: number }>(
        'SELECT consecutive_failures FROM platform_push_webhooks WHERE webhook_id=?', row.webhook_id,
      );
      if (hook) {
        const failures = hook.consecutive_failures + 1;
        const circuitUntil = failures >= CIRCUIT_BREAKER_THRESHOLD ? now + circuitBackoffMs(failures) : null;
        this.run(
          `UPDATE platform_push_webhooks SET consecutive_failures=?,circuit_open_until=?,last_failed_at=?,last_error_code=? WHERE webhook_id=?`,
          failures, circuitUntil, now, circuitUntil ? 'circuit_open' : evaluation.errorCode, row.webhook_id,
        );
      }
    });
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

  private async drainOneWebhook(): Promise<boolean> {
    if (!this.webhooks.enabled || this.stopping.signal.aborted) return false;
    const claim = this.claimWebhook();
    if (!claim) return false;
    const prepared = this.prepareWebhookDispatch(claim);
    if (!prepared) return true;
    const signal = AbortSignal.any([this.stopping.signal, AbortSignal.timeout(PROVIDER_TIMEOUT_MS)]);
    let evaluation: ReturnType<typeof evaluateWebhookResponse>;
    try {
      const httpResult = await this.webhooks.transport.send(prepared.request, signal);
      evaluation = evaluateWebhookResponse(prepared.channel, httpResult);
    } catch {
      evaluation = { outcome: 'retry', errorCode: 'network_error', httpStatus: null };
    }
    if (!this.stopping.signal.aborted) this.finishWebhook(claim, evaluation);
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
    }
    if (this.webhooks.enabled) {
      for (let i = 0; i < MAX_BATCH && !this.stopping.signal.aborted; i++) {
        if (!await this.drainOneWebhook()) break;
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
