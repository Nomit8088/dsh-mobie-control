import { randomBytes } from 'node:crypto';
import type { SQLInputValue } from 'node:sqlite';
import {
  BOT_TASK_PUSH_KINDS,
  PLATFORM_CLOCK_TOLERANCE_MS, platformCanonicalJson, PUSH_AUTHORIZATION_LIFETIME_MS, PUSH_CAPABILITY,
  PUSH_EVENT_LIFETIME_MS, PUSH_HOST_PRESENCE_MS, PUSH_KINDS, PUSH_MAX_RECIPIENTS, type PushCapabilities, type PushChannelRequest,
  type PushChannelResponse, type PushDeviceProviderName, type PushEventRequest, type PushEventResponse, type PushKind, type PushPreferencesRequest,
  type PushPreferencesResponse, type PushProviderName, type PushPublishRequest, type PushRecipientsResponse, type PushResolveResponse, type PushStatusResponse,
} from '@dsh-mobile/protocol';
import { PlatformHttpError, requirePlatform, sha256 } from './platform-common.ts';
import type { PlatformControl } from './platform-control.ts';
import type { PushProvider, PushProviderMessage, PushProviderResult } from './platform-push-provider.ts';
import type { PlatformStore } from './platform-store.ts';
import type { PlatformAppEvents } from './platform-app-events.ts';
import { PlatformWebhook } from './platform-webhook.ts';

const MAX_CHANNELS = 4_096;
const MAX_PREFERENCES = 16_384;
const MAX_EVENTS = 8_192;
const MAX_HOST_EVENTS = 512;
const MAX_DELIVERIES = 8_192;
const MAX_REQUESTS = 32_768;
const REQUEST_RETENTION_MS = 15 * 60_000;
const MAINTENANCE_MS = 15_000;
const PROVIDER_TIMEOUT_MS = 10_000;
const CLAIM_MS = 15_000;
const MAX_ATTEMPTS = 5;
const MAX_BATCH = 24;

export type PushAppIdentity = { accountId: string; loginId: string; deviceId: string; keyFingerprint: string; registrationId: string };
type Channel = {
  registration_id: string; login_id: string; account_id: string; device_id: string; key_fingerprint: string;
  registration_epoch: number; generation: number; provider: PushDeviceProviderName; token: string | null; bound_at: number; invalid_token_digest: string | null;
};
type Subscription = { subscription_id: string; registration_id: string; host_id: string; kind: PushKind; enabled_at: number };
type StoredEvent = {
  host_id: string; event_id: string; kind: PushKind | null; session_id: string | null; pending_id: string | null;
  target_digest: string | null; expires_at: number; retain_until: number; revoked: number; revision: number | null;
  policy_revision: number | null; acl_revision: number | null; authorized_until: number | null; authorization_digest: string | null;
};
type Delivery = {
  delivery_id: string; host_id: string; event_id: string; subscription_id: string; registration_id: string; login_id: string;
  generation: number; epochs: string; state: 'queued' | 'sending' | 'accepted' | 'invalidated'; attempts: number;
  attempt_id: string | null; dispatched_at: number | null;
};
type Claim = { deliveryId: string; attemptId: string; attempts: number };

const opaqueId = (prefix: 'ps_' | 'pd_' | 'pa_') => prefix + randomBytes(24).toString('base64url');
const digest = (value: unknown) => sha256(platformCanonicalJson(value));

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

export class PlatformPush {
  private readonly stopping = new AbortController();
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private maintenanceAt = 0;

  private readonly store: PlatformStore;
  private readonly control: PlatformControl;
  private readonly providers: ReadonlyMap<PushDeviceProviderName, PushProvider>;
  readonly webhooks: PlatformWebhook;
  private readonly appEvents?: PlatformAppEvents;

  constructor(store: PlatformStore, control: PlatformControl, provider?: PushProvider | readonly PushProvider[] | null,
    webhooks = new PlatformWebhook(store, control), appEvents?: PlatformAppEvents) {
    this.store = store;
    this.control = control;
    const list = provider == null ? [] : Array.isArray(provider) ? provider : [provider];
    this.providers = new Map(list.map(item => [item.name, item]));
    this.webhooks = webhooks;
    this.appEvents = appEvents;
  }

  private hasDeviceProvider(): boolean {
    return this.providers.size > 0;
  }

  private hasAnyProvider(): boolean {
    return this.providers.size > 0 || this.webhooks.enabled;
  }

  capabilities(v2 = false): PushCapabilities {
    if (!v2) {
      const fcm = this.providers.get('fcm');
      return fcm ? { schemaVersion: 1, capabilities: [PUSH_CAPABILITY], providers: [fcm.name] }
        : { schemaVersion: 1, capabilities: [], providers: [] };
    }
    const names: PushProviderName[] = [...this.providers.keys()];
    if (this.webhooks.enabled) names.push('webhook');
    return names.length > 0
      ? { schemaVersion: 1, capabilities: [PUSH_CAPABILITY], providers: names }
      : { schemaVersion: 1, capabilities: [], providers: [] };
  }

  private get<T>(sql: string, ...args: SQLInputValue[]): T | undefined {
    return this.store.db.prepare(sql).get(...args) as T | undefined;
  }

  private all<T>(sql: string, ...args: SQLInputValue[]): T[] {
    return this.store.db.prepare(sql).all(...args) as T[];
  }

  private run(sql: string, ...args: SQLInputValue[]) { return this.store.db.prepare(sql).run(...args); }

  private room(table: 'channels' | 'preferences' | 'events' | 'deliveries' | 'requests', limit: number, needed = 1): void {
    const row = this.get<{ count: number }>(`SELECT count(*) AS count FROM platform_push_${table}`);
    requirePlatform(row && row.count + needed <= limit, 'rate/limited');
  }

  private request<T>(now: number, actor: string, scope: string, input: { requestId: string }, apply: () => T): T {
    const fingerprint = digest(input);
    const row = this.get<{ digest: string; response: string }>(`SELECT digest,response FROM platform_push_requests
      WHERE actor=? AND scope=? AND request_id=?`, actor, scope, input.requestId);
    if (row) {
      requirePlatform(row.digest === fingerprint, 'operation/conflict');
      return JSON.parse(row.response) as T;
    }
    this.room('requests', MAX_REQUESTS);
    const response = apply();
    this.run('INSERT INTO platform_push_requests VALUES(?,?,?,?,?,?)', actor, scope, input.requestId,
      fingerprint, platformCanonicalJson(response), now + REQUEST_RETENTION_MS);
    return response;
  }

  private channel(registrationId: string): Channel | undefined {
    return this.get<Channel>('SELECT * FROM platform_push_channels WHERE registration_id=?', registrationId);
  }

  private event(hostId: string, eventId: string): StoredEvent | undefined {
    return this.get<StoredEvent>('SELECT * FROM platform_push_events WHERE host_id=? AND event_id=?', hostId, eventId);
  }

  private assertPhone(identity: PushAppIdentity) {
    const phone = this.control.overlayPhone(identity.accountId, identity.registrationId);
    requirePlatform(phone?.deviceId === identity.deviceId && phone.deviceKeyFingerprint === identity.keyFingerprint
      && phone.status === 'enabled' && phone.approval === 'approved', 'device/not-approved');
    requirePlatform(this.latestLogin(identity.deviceId, identity.keyFingerprint) === identity.loginId, 'auth/invalid');
    return phone;
  }

  private latestLogin(deviceId: string, keyFingerprint: string): string | undefined {
    const row = this.get<{ login_session_id: string }>(`SELECT l.login_session_id FROM platform_login_devices d
      JOIN platform_login_sessions l USING(login_session_id) WHERE d.device_id=? AND d.key_fingerprint=?
      ORDER BY l.rowid DESC LIMIT 1`, deviceId, keyFingerprint);
    return row?.login_session_id;
  }

  private clearTaskSubscriptions(registrationId: string): void {
    // Task kinds require fresh opt-in on each generation, including a change of login.
    this.run(`DELETE FROM platform_bot_push_subscriptions WHERE registration_id=? AND kind IN (${BOT_TASK_PUSH_KINDS.map(() => '?').join(',')})`,
      registrationId, ...BOT_TASK_PUSH_KINDS);
  }

  private invalidateChannel(channel: Channel): void {
    this.clearTaskSubscriptions(channel.registration_id);
    this.run(`UPDATE platform_bot_push_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
      WHERE registration_id=? AND login_id=? AND generation=? AND state<>'invalidated'`,
    channel.registration_id, channel.login_id, channel.generation);
    this.run(`UPDATE platform_push_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
      WHERE registration_id=? AND login_id=? AND generation=? AND state<>'invalidated'`,
    channel.registration_id, channel.login_id, channel.generation);
  }

  private retireChannel(channel: Channel, invalidToken = false): void {
    this.invalidateChannel(channel);
    const invalidDigest = invalidToken && channel.token ? sha256(channel.token) : channel.invalid_token_digest;
    this.run(`UPDATE platform_push_channels SET token=NULL,invalid_token_digest=?
      WHERE registration_id=? AND login_id=? AND generation=?`, invalidDigest,
    channel.registration_id, channel.login_id, channel.generation);
  }

  writeChannel(identity: PushAppIdentity, input: PushChannelRequest, now: number): PushChannelResponse {
    const phone = this.assertPhone(identity);
    const previous = this.channel(identity.registrationId);
    const sameLogin = previous?.login_id === identity.loginId;
    if (previous && sameLogin) {
      requirePlatform(input.channelGeneration >= previous.generation, 'revision/conflict');
      if (input.action === 'bind' && input.channelGeneration === previous.generation) {
        requirePlatform(previous.token === input.token && previous.provider === input.provider
          && previous.registration_epoch === phone.registrationEpoch, 'revision/conflict');
      }
    }
    if (input.action === 'bind') {
      requirePlatform(this.providers.has(input.provider), 'authority/unavailable');
      requirePlatform(previous?.invalid_token_digest !== sha256(input.token), 'revision/conflict');
    }
    const active = input.action === 'bind';
    return this.request<PushChannelResponse>(now, identity.loginId, 'channel', input, () => {
      if (input.action === 'bind') {
        const found = this.get<Channel>('SELECT * FROM platform_push_channels WHERE provider=? AND token=?', input.provider, input.token);
        if (found && found.registration_id !== identity.registrationId) {
          requirePlatform(found.device_id === identity.deviceId && found.key_fingerprint === identity.keyFingerprint
            && found.login_id !== identity.loginId, 'operation/conflict');
          this.retireChannel(found);
        }
      }
      if (!previous) {
        this.room('channels', MAX_CHANNELS);
        this.clearTaskSubscriptions(identity.registrationId);
      }
      if (previous && (!sameLogin || input.channelGeneration > previous.generation || !active)) this.invalidateChannel(previous);
      if (previous && !sameLogin) this.run('DELETE FROM platform_push_preferences WHERE registration_id=?', identity.registrationId);
      const stable = previous && sameLogin && input.channelGeneration === previous.generation && active;
      this.run(`INSERT INTO platform_push_channels(registration_id,login_id,account_id,device_id,key_fingerprint,registration_epoch,
        generation,provider,token,bound_at,invalid_token_digest) VALUES(?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(registration_id) DO UPDATE SET login_id=excluded.login_id,account_id=excluded.account_id,device_id=excluded.device_id,
        key_fingerprint=excluded.key_fingerprint,registration_epoch=excluded.registration_epoch,generation=excluded.generation,
        provider=excluded.provider,token=excluded.token,bound_at=excluded.bound_at,invalid_token_digest=excluded.invalid_token_digest`,
      identity.registrationId, identity.loginId, identity.accountId, identity.deviceId, identity.keyFingerprint, phone.registrationEpoch,
      input.channelGeneration, input.action === 'bind' ? input.provider : (previous?.provider ?? 'fcm'),
      input.action === 'bind' ? input.token : null, stable ? previous.bound_at : now,
      input.action === 'retire' ? previous?.invalid_token_digest ?? null : null);
      return { schemaVersion: 1, channelGeneration: input.channelGeneration, active };
    });
  }

  private hostAvailable(hostId: string, policyRevision: number, now: number): boolean {
    return this.hasDeviceProvider() && !!this.get(`SELECT 1 FROM platform_push_hosts WHERE host_id=? AND policy_revision=? AND observed_until>?`,
      hostId, policyRevision, now);
  }

  status(identity: PushAppIdentity, hostId: string, now: number): PushStatusResponse {
    const phone = this.assertPhone(identity);
    const claims = this.control.pushEligibility({ ...identity, hostId, loginSessionId: identity.loginId }, now);
    const base = { schemaVersion: 1 as const, hostAvailable: this.hostAvailable(hostId, claims.policyRevision, now) };
    const channel = this.channel(identity.registrationId);
    if (channel?.login_id !== identity.loginId) return { ...base, channelGeneration: null, channelActive: false, channelState: 'missing' };
    const channelGeneration = channel.generation;
    if (channel.token && channel.registration_epoch === phone.registrationEpoch) {
      return { ...base, channelGeneration, channelActive: true, channelState: 'active' };
    }
    return { ...base, channelGeneration, channelActive: false, channelState: channel.invalid_token_digest ? 'invalid-token' : 'retired' };
  }

  writePreferences(identity: PushAppIdentity, input: PushPreferencesRequest, now: number): PushPreferencesResponse {
    const phone = this.assertPhone(identity);
    const channel = this.channel(identity.registrationId);
    requirePlatform(channel?.login_id === identity.loginId && channel.generation === input.channelGeneration
      && channel.registration_epoch === phone.registrationEpoch, 'revision/conflict');
    const { hostId } = input;
    const kinds = PUSH_KINDS.filter(kind => input.kinds.includes(kind));
    const serialized = platformCanonicalJson(kinds);
    if (kinds.length > 0) {
      requirePlatform(this.providers.has(channel.provider) && channel.token, 'authority/unavailable');
      const policy = this.control.pushPolicy(hostId, now);
      this.control.pushEligibility({ ...identity, hostId, loginSessionId: identity.loginId }, now);
      requirePlatform(this.hostAvailable(hostId, policy.policyRevision, now), 'authority/unavailable');
    }
    const current = this.get<{ revision: number; kinds: string }>(`SELECT revision,kinds FROM platform_push_preferences
      WHERE registration_id=? AND host_id=?`, identity.registrationId, hostId);
    requirePlatform(!current || input.revision >= current.revision, 'revision/conflict');
    requirePlatform(current?.revision !== input.revision || current.kinds === serialized, 'revision/conflict');
    // An off write can reclaim already configured preferences even after the host grant was lost.
    requirePlatform(current || kinds.length > 0 || this.control.hostShareKey(hostId), 'resource/not-found');
    if (!current && kinds.length === 0) {
      this.control.pushPolicy(hostId, now);
      this.control.pushEligibility({ ...identity, hostId, loginSessionId: identity.loginId }, now);
    }
    return this.request<PushPreferencesResponse>(now, identity.loginId, 'preferences', input, () => {
      if (!current) this.room('preferences', MAX_PREFERENCES);
      const results = this.all<Subscription>('SELECT * FROM platform_push_subscriptions WHERE registration_id=? AND host_id=?',
        identity.registrationId, hostId);
      const existing = new Map(results.map(row => [row.kind, row]));
      this.run(`INSERT INTO platform_push_preferences VALUES(?,?,?,?)
        ON CONFLICT(registration_id,host_id) DO UPDATE SET revision=excluded.revision,kinds=excluded.kinds`,
      identity.registrationId, hostId, input.revision, serialized);
      for (const row of results) {
        if (kinds.includes(row.kind)) continue;
        this.run(`UPDATE platform_push_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
          WHERE subscription_id=? AND state<>'invalidated'`, row.subscription_id);
        this.run('DELETE FROM platform_push_subscriptions WHERE subscription_id=?', row.subscription_id);
      }
      const subscriptions = kinds.map(kind => {
        const prior = existing.get(kind);
        if (prior) return { kind, subscriptionId: prior.subscription_id };
        const subscriptionId = opaqueId('ps_');
        this.run('INSERT INTO platform_push_subscriptions VALUES(?,?,?,?,?)', subscriptionId, identity.registrationId, hostId, kind, now);
        return { kind, subscriptionId };
      });
      return { schemaVersion: 1, revision: input.revision, subscriptions };
    });
  }

  private eligibleChannel(channel: Channel | undefined, hostId: string, policyRevision: number, now: number) {
    if (!channel?.token || !this.providers.has(channel.provider)
      || this.latestLogin(channel.device_id, channel.key_fingerprint) !== channel.login_id) return null;
    const phone = this.control.overlayPhone(channel.account_id, channel.registration_id);
    if (phone?.deviceId !== channel.device_id || phone.deviceKeyFingerprint !== channel.key_fingerprint
      || phone.registrationEpoch !== channel.registration_epoch) return null;
    const claims = tryAuthorized(() => this.control.pushEligibility({ accountId: channel.account_id, hostId,
      registrationId: channel.registration_id, loginSessionId: channel.login_id }, now));
    if (claims?.deviceId !== channel.device_id || claims.policyRevision !== policyRevision
      || claims.deviceKeyFingerprint !== channel.key_fingerprint) return null;
    return claims;
  }

  recipients(hostId: string, kind: PushKind, now: number, v2 = false): PushRecipientsResponse {
    requirePlatform(v2 ? this.hasAnyProvider() : this.hasDeviceProvider(), 'authority/unavailable');
    const policy = this.control.pushPolicy(hostId, now);
    const recipients = this.hasDeviceProvider()
      ? this.all<Subscription>(`SELECT s.* FROM platform_push_subscriptions s
          JOIN platform_push_channels c ON c.registration_id=s.registration_id
          WHERE s.host_id=? AND s.kind=? AND c.token IS NOT NULL ORDER BY s.registration_id`, hostId, kind)
        .flatMap(row => {
          const claims = this.eligibleChannel(this.channel(row.registration_id), hostId, policy.policyRevision, now);
          return claims ? [{ accountId: claims.accountId, registrationId: claims.registrationId, subscriptionId: row.subscription_id }] : [];
        })
      : [];
    requirePlatform(recipients.length <= PUSH_MAX_RECIPIENTS, 'rate/limited');
    const accountRecipients = v2 && this.webhooks.enabled ? this.webhooks.accountRecipients(hostId, kind, now) : undefined;
    this.run(`INSERT INTO platform_push_hosts VALUES(?,?,?) ON CONFLICT(host_id) DO UPDATE SET
      policy_revision=excluded.policy_revision,observed_until=excluded.observed_until`, hostId, policy.policyRevision,
    Math.min(now + PUSH_HOST_PRESENCE_MS, policy.expiresAt));
    return {
      schemaVersion: 1,
      policyRevision: policy.policyRevision,
      recipients,
      ...(accountRecipients !== undefined ? { accountRecipients } : {}),
    };
  }

  private checkNewEvent(hostId: string): void {
    this.room('events', MAX_EVENTS);
    const row = this.get<{ count: number }>('SELECT count(*) AS count FROM platform_push_events WHERE host_id=?', hostId);
    requirePlatform(row && row.count < MAX_HOST_EVENTS, 'rate/limited');
  }

  writeEvent(hostId: string, input: PushEventRequest, now: number): PushEventResponse {
    return this.request<PushEventResponse>(now, hostId, 'event', input, () => {
      requirePlatform(input.expiresAt <= now + PUSH_EVENT_LIFETIME_MS + PLATFORM_CLOCK_TOLERANCE_MS);
      const previous = this.event(hostId, input.eventId);
      if (input.action === 'revoke') {
        if (!previous) {
          this.checkNewEvent(hostId);
          this.run(`INSERT INTO platform_push_events(host_id,event_id,expires_at,retain_until,revoked) VALUES(?,?,?,?,1)`,
            hostId, input.eventId, input.expiresAt, now + PUSH_EVENT_LIFETIME_MS + PLATFORM_CLOCK_TOLERANCE_MS);
        } else {
          this.run('UPDATE platform_push_events SET revoked=1 WHERE host_id=? AND event_id=?', hostId, input.eventId);
          this.run(`UPDATE platform_push_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
            WHERE host_id=? AND event_id=? AND state<>'invalidated'`, hostId, input.eventId);
          this.webhooks.revokeEvent(hostId, input.eventId);
        }
        this.appEvents?.recordRevokedByEventId('dsh', input.eventId, `host:${hostId}`, now, input.expiresAt);
        return { schemaVersion: 1, eventId: input.eventId, state: 'revoked' };
      }
      if (previous?.revoked) return { schemaVersion: 1, eventId: input.eventId, state: 'revoked' };
      return this.publish(hostId, input, previous, now);
    });
  }

  private observeAcl(hostId: string, sessionId: string, revision: number, now: number): void {
    const previous = this.get<{ revision: number }>('SELECT revision FROM platform_push_acl WHERE host_id=? AND session_id=?', hostId, sessionId);
    requirePlatform(!previous || revision >= previous.revision, 'revision/conflict');
    this.run(`INSERT INTO platform_push_acl VALUES(?,?,?,?)
      ON CONFLICT(host_id,session_id) DO UPDATE SET revision=excluded.revision,retain_until=excluded.retain_until`,
    hostId, sessionId, revision, now + PUSH_EVENT_LIFETIME_MS + PLATFORM_CLOCK_TOLERANCE_MS);
    if (previous && previous.revision < revision) {
      this.run(`UPDATE platform_push_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
        WHERE host_id=? AND state<>'invalidated' AND event_id IN (SELECT event_id FROM platform_push_events
          WHERE host_id=? AND session_id=? AND acl_revision<?)`, hostId, hostId, sessionId, revision);
      this.webhooks.invalidateByAcl(hostId, sessionId, revision);
    }
  }

  private publish(hostId: string, input: PushPublishRequest, previous: StoredEvent | undefined, now: number): PushEventResponse {
    requirePlatform(this.hasAnyProvider() || this.appEvents !== undefined, 'authority/unavailable');
    const policy = this.control.pushPolicy(hostId, now);
    const authorization = input.authorization;
    requirePlatform(input.occurredAt <= now + PLATFORM_CLOCK_TOLERANCE_MS && input.expiresAt > now
      && authorization.checkedAt <= now + PLATFORM_CLOCK_TOLERANCE_MS && authorization.expiresAt > now, 'auth/expired');
    requirePlatform(authorization.policyRevision === policy.policyRevision
      && (policy.mode === 'exclusive') === (authorization.aclRevision === null), 'revision/conflict');
    const targetDigest = digest([input.kind, input.sessionId, input.pendingId ?? null, input.occurredAt, input.expiresAt]);
    const subscriptionIds = [...authorization.subscriptionIds].sort();
    const accountAuthorizations = authorization.accountAuthorizations
      ? [...authorization.accountAuthorizations].sort((a, b) => a.accountId.localeCompare(b.accountId))
      : undefined;
    const authDigest = digest({
      ...authorization,
      subscriptionIds,
      ...(accountAuthorizations !== undefined ? { accountAuthorizations } : {}),
    });
    requirePlatform(!previous || previous.target_digest === targetDigest, 'operation/conflict');
    requirePlatform(!previous?.revision || authorization.revision >= previous.revision, 'revision/conflict');
    if (previous?.revision === authorization.revision) {
      requirePlatform(previous.authorization_digest === authDigest, 'revision/conflict');
      return this.eventStats(hostId, input.eventId, authorization.revision);
    }
    if (!previous) this.checkNewEvent(hostId);
    if (authorization.aclRevision !== null) this.observeAcl(hostId, input.sessionId, authorization.aclRevision, now);
    this.run(`INSERT INTO platform_push_events VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(host_id,event_id) DO UPDATE SET revision=excluded.revision,policy_revision=excluded.policy_revision,
      acl_revision=excluded.acl_revision,authorized_until=excluded.authorized_until,authorization_digest=excluded.authorization_digest`,
    hostId, input.eventId, input.kind, input.sessionId, input.pendingId ?? null, targetDigest, input.expiresAt,
    input.expiresAt + PUSH_EVENT_LIFETIME_MS, 0, authorization.revision, authorization.policyRevision,
    authorization.aclRevision, authorization.expiresAt, authDigest);
    const allowed = new Set<string>();
    const streamAccounts = new Set<string>();
    const additions: { subscription: Subscription; channel: Channel; epochs: string }[] = [];
    const deliveries = this.all<Delivery>('SELECT * FROM platform_push_deliveries WHERE host_id=? AND event_id=?', hostId, input.eventId);
    const existing = new Map(deliveries.map(row => [`${row.registration_id}:${row.login_id}`, row]));
    for (const subscriptionId of subscriptionIds) {
      const subscription = this.get<Subscription>(`SELECT * FROM platform_push_subscriptions WHERE subscription_id=? AND host_id=? AND kind=?`,
        subscriptionId, hostId, input.kind);
      if (!subscription || subscription.enabled_at > input.occurredAt + PLATFORM_CLOCK_TOLERANCE_MS) continue;
      const channel = this.channel(subscription.registration_id);
      if (!channel || channel.bound_at > input.occurredAt + PLATFORM_CLOCK_TOLERANCE_MS) continue;
      const claims = this.eligibleChannel(channel, hostId, policy.policyRevision, now);
      if (!claims) continue;
      streamAccounts.add(claims.accountId);
      const epochs = platformCanonicalJson(claims.authEpoch);
      const prior = existing.get(`${channel.registration_id}:${channel.login_id}`);
      if (!prior) additions.push({ subscription, channel, epochs });
      else if (prior.subscription_id === subscriptionId && prior.generation === channel.generation && prior.epochs === epochs) allowed.add(prior.delivery_id);
    }
    for (const row of deliveries) {
      if (allowed.has(row.delivery_id) || row.state === 'invalidated') continue;
      this.invalidateDelivery(row.delivery_id);
    }
    if (additions.length) this.room('deliveries', MAX_DELIVERIES, additions.length);
    for (const { subscription, channel, epochs } of additions) {
      this.run(`INSERT INTO platform_push_deliveries(delivery_id,host_id,event_id,subscription_id,registration_id,login_id,generation,epochs,state,next_at)
        VALUES(?,?,?,?,?,?,?,?,'queued',?)`, opaqueId('pd_'), hostId, input.eventId, subscription.subscription_id,
      channel.registration_id, channel.login_id, channel.generation, epochs, now);
    }
    this.webhooks.enqueueForEvent(hostId, input, now);
    if (this.appEvents) {
      for (const item of accountAuthorizations ?? []) {
        const elig = this.control.webhookAccountEligibility(hostId, item.accountId, now);
        if (elig && elig.policyRevision === authorization.policyRevision) streamAccounts.add(item.accountId);
      }
      if (policy.mode === 'exclusive' && policy.exclusiveOwnerAccountId) {
        const ownerElig = this.control.webhookAccountEligibility(hostId, policy.exclusiveOwnerAccountId, now);
        if (ownerElig && ownerElig.policyRevision === authorization.policyRevision) {
          streamAccounts.add(policy.exclusiveOwnerAccountId);
        }
      }
      const target = input.kind === 'session/turn-ended'
        ? { hostId, sessionId: input.sessionId }
        : { hostId, sessionId: input.sessionId, pendingId: input.pendingId };
      for (const accountId of streamAccounts) {
        this.appEvents.recordSignal({
          accountId,
          eventId: input.eventId,
          domain: 'dsh',
          kind: input.kind,
          target,
          occurredAt: input.occurredAt,
          expiresAt: input.expiresAt,
        }, now);
      }
    }
    return this.eventStats(hostId, input.eventId, authorization.revision);
  }

  private eventStats(hostId: string, eventId: string, authorizationRevision: number): PushEventResponse {
    const counts = this.get<{ queued: number; accepted: number; invalidated: number }>(`SELECT
      count(CASE WHEN state IN ('queued','sending') THEN 1 END) AS queued,
      count(accepted_at) AS accepted, count(CASE WHEN state='invalidated' THEN 1 END) AS invalidated
      FROM platform_push_deliveries WHERE host_id=? AND event_id=?`, hostId, eventId)!;
    const hookCounts = this.webhooks.eventStats(hostId, eventId);
    return {
      schemaVersion: 1,
      eventId,
      state: 'recorded',
      authorizationRevision,
      queued: counts.queued + hookCounts.queued,
      accepted: counts.accepted + hookCounts.accepted,
      invalidated: counts.invalidated + hookCounts.invalidated,
    };
  }

  private delivery(id: string): Delivery | undefined {
    return this.get<Delivery>('SELECT * FROM platform_push_deliveries WHERE delivery_id=?', id);
  }

  private authorizeDelivery(row: Delivery, now: number) {
    if (row.state === 'invalidated') return null;
    const event = this.event(row.host_id, row.event_id);
    if (!event?.kind || !event.session_id || event.revoked || event.expires_at <= now || event.authorized_until === null
      || event.authorized_until <= now || event.policy_revision === null) return null;
    const policy = tryAuthorized(() => this.control.pushPolicy(row.host_id, now));
    if (policy?.policyRevision !== event.policy_revision || (policy.mode === 'exclusive') !== (event.acl_revision === null)) return null;
    if (event.acl_revision !== null) {
      const acl = this.get<{ revision: number }>('SELECT revision FROM platform_push_acl WHERE host_id=? AND session_id=?', row.host_id, event.session_id);
      if (acl?.revision !== event.acl_revision) return null;
    }
    const subscription = this.get<Subscription>('SELECT * FROM platform_push_subscriptions WHERE subscription_id=?', row.subscription_id);
    if (subscription?.registration_id !== row.registration_id || subscription.host_id !== row.host_id || subscription.kind !== event.kind) return null;
    const channel = this.channel(row.registration_id);
    if (!channel?.token || channel.login_id !== row.login_id || channel.generation !== row.generation) return null;
    const claims = this.eligibleChannel(channel, row.host_id, event.policy_revision, now);
    if (!claims || platformCanonicalJson(claims.authEpoch) !== row.epochs) return null;
    return { event, channel, token: channel.token, expiresAt: Math.min(event.expires_at, event.authorized_until,
      policy.expiresAt, claims.loginAbsoluteExpiresAt, now + PUSH_AUTHORIZATION_LIFETIME_MS) };
  }

  resolve(identity: PushAppIdentity, deliveryId: string, now: number): PushResolveResponse {
    this.assertPhone(identity);
    const row = this.delivery(deliveryId);
    requirePlatform(row && row.registration_id === identity.registrationId && row.login_id === identity.loginId
      && row.dispatched_at !== null, 'resource/not-found');
    const live = this.authorizeDelivery(row, now);
    requirePlatform(live?.channel.device_id === identity.deviceId && live.channel.key_fingerprint === identity.keyFingerprint
      && live.channel.account_id === identity.accountId && live.event.session_id && live.event.kind, 'resource/not-found');
    const base = { schemaVersion: 1 as const, eventId: row.event_id, hostId: row.host_id, sessionId: live.event.session_id,
      expiresAt: live.expiresAt };
    if (live.event.kind === 'session/turn-ended') return { ...base, kind: live.event.kind };
    requirePlatform(live.event.pending_id, 'resource/not-found');
    return { ...base, kind: live.event.kind, pendingId: live.event.pending_id };
  }

  private invalidateDelivery(deliveryId: string): void {
    this.run(`UPDATE platform_push_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL WHERE delivery_id=?`, deliveryId);
  }

  private reap(now: number): void {
    const dead = this.all<Channel>(`SELECT c.* FROM platform_push_channels c JOIN platform_login_sessions l ON l.login_session_id=c.login_id
      JOIN platform_users u ON u.account_id=c.account_id JOIN platform_control_phones p ON p.registration_id=c.registration_id
      WHERE c.token IS NOT NULL AND (l.revoked_at IS NOT NULL OR l.absolute_expires_at<=? OR u.status<>'active' OR p.status<>'enabled'
      OR json_extract(p.entity,'$.approval')<>'approved' OR json_extract(p.entity,'$.registrationEpoch')<>c.registration_epoch)`, now);
    for (const channel of dead) this.retireChannel(channel);
    const superseded = this.all<Channel>(`SELECT c.* FROM platform_push_channels c JOIN platform_login_sessions l ON l.login_session_id=c.login_id
      WHERE c.token IS NOT NULL AND EXISTS (
        SELECT 1 FROM platform_login_devices d JOIN platform_login_sessions newer USING(login_session_id)
        WHERE d.device_id=c.device_id AND d.key_fingerprint=c.key_fingerprint AND newer.rowid>l.rowid)`);
    for (const channel of superseded) this.retireChannel(channel);
    this.run(`DELETE FROM platform_push_channels WHERE login_id IN
      (SELECT login_session_id FROM platform_login_sessions WHERE revoked_at IS NOT NULL OR absolute_expires_at<=?)`, now);
    this.run('DELETE FROM platform_push_hosts WHERE observed_until<=?', now);
    this.run('DELETE FROM platform_push_requests WHERE retain_until<=?', now);
    this.run('DELETE FROM platform_push_events WHERE retain_until<=?', now);
    this.run('DELETE FROM platform_push_acl WHERE retain_until<=?', now);
    this.run(`UPDATE platform_push_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
      WHERE state IN ('queued','sending') AND EXISTS (SELECT 1 FROM platform_push_events e WHERE e.host_id=platform_push_deliveries.host_id
        AND e.event_id=platform_push_deliveries.event_id AND e.expires_at<=?)`, now);
    this.webhooks.reap(now);
  }

  private claim(): (Claim & { provider: PushDeviceProviderName }) | null {
    const now = this.store.trustedNow();
    const due = `SELECT d.* FROM platform_push_deliveries d JOIN platform_push_events e USING(host_id,event_id)
      WHERE ((d.state='queued' AND d.next_at<=?) OR (d.state='sending' AND d.claim_until<=?))
      AND e.authorized_until>? AND e.expires_at>? AND e.revoked=0 ORDER BY d.next_at,d.delivery_id LIMIT 1`;
    if (!this.get(due, now, now, now, now)) return null;
    return this.store.transaction(time => {
      const row = this.get<Delivery>(due, time, time, time, time);
      if (!row) return null;
      const live = row.attempts < MAX_ATTEMPTS ? this.authorizeDelivery(row, time) : null;
      if (!live) {
        this.invalidateDelivery(row.delivery_id);
        return null;
      }
      const attemptId = opaqueId('pa_');
      this.run(`UPDATE platform_push_deliveries SET state='sending',claim_until=?,attempt_id=?,attempts=attempts+1
        WHERE delivery_id=?`, time + CLAIM_MS, attemptId, row.delivery_id);
      return { deliveryId: row.delivery_id, attemptId, attempts: row.attempts + 1, provider: live.channel.provider };
    });
  }

  private dispatchMessage(claim: Claim): PushProviderMessage | null {
    return this.store.transaction(now => {
      const row = this.delivery(claim.deliveryId);
      if (row?.state !== 'sending' || row.attempt_id !== claim.attemptId) return null;
      const event = this.event(row.host_id, row.event_id);
      // Host evidence can expire while the provider authenticates. Park until a newer authorization arrives.
      if (event?.authorized_until !== null && event?.authorized_until !== undefined && event.authorized_until <= now && event.expires_at > now) {
        this.run(`UPDATE platform_push_deliveries SET state='queued',claim_until=NULL,attempt_id=NULL,next_at=? WHERE delivery_id=?`,
          now, row.delivery_id);
        return null;
      }
      const live = this.authorizeDelivery(row, now);
      if (!live || live.expiresAt <= now) {
        this.invalidateDelivery(row.delivery_id);
        return null;
      }
      this.run(`UPDATE platform_push_deliveries SET dispatched_at=coalesce(dispatched_at,?) WHERE delivery_id=?`, now, row.delivery_id);
      return { token: live.token, ttlMs: live.expiresAt - now, data: { v: '1', deliveryId: row.delivery_id,
        subscriptionId: row.subscription_id, eventId: row.event_id, channelGeneration: String(row.generation), expiresAt: String(live.expiresAt) } };
    });
  }

  private finish(claim: Claim, result: PushProviderResult): void {
    this.store.transaction(now => {
      const row = this.delivery(claim.deliveryId);
      if (row?.state !== 'sending' || row.attempt_id !== claim.attemptId) return;
      if (result.status === 'accepted') {
        this.run(`UPDATE platform_push_deliveries SET state='accepted',accepted_at=?,claim_until=NULL,attempt_id=NULL WHERE delivery_id=?`,
          now, row.delivery_id);
        return;
      }
      if (result.status === 'invalid-token') {
        const channel = this.channel(row.registration_id);
        if (channel?.login_id === row.login_id && channel.generation === row.generation) this.retireChannel(channel, true);
      }
      if (result.status === 'retry' && claim.attempts < MAX_ATTEMPTS) {
        const providerDelay = Number.isSafeInteger(result.retryAfterMs) ? Math.max(0, result.retryAfterMs!) : 0;
        const delay = Math.max(providerDelay, 1_000 * 2 ** (claim.attempts - 1));
        const expiresAt = this.event(row.host_id, row.event_id)?.expires_at ?? 0;
        if (delay < expiresAt - now) {
          this.run(`UPDATE platform_push_deliveries SET state='queued',claim_until=NULL,attempt_id=NULL,next_at=? WHERE delivery_id=?`,
            now + delay, row.delivery_id);
          return;
        }
      }
      this.invalidateDelivery(row.delivery_id);
    });
  }

  private async deliver(provider: PushProvider, claim: Claim): Promise<void> {
    const signal = AbortSignal.any([this.stopping.signal, AbortSignal.timeout(PROVIDER_TIMEOUT_MS)]);
    let result: PushProviderResult | null;
    try {
      const sender = await untilAborted(signal, () => provider.prepare(signal));
      const message = this.dispatchMessage(claim);
      result = message && await untilAborted(signal, () => sender.send(message, signal));
    } catch { result = { status: 'retry' }; }
    // Shutdown leaves the committed claim intact because an aborted provider request may have been accepted.
    if (result && !this.stopping.signal.aborted) this.finish(claim, result);
  }

  /** One bounded pass. A crash after entering the provider reuses the same opaque delivery ID. */
  private async drain(): Promise<void> {
    if (performance.now() >= this.maintenanceAt) {
      this.store.transaction(now => this.reap(now));
      this.maintenanceAt = performance.now() + MAINTENANCE_MS;
    }
    if (this.hasDeviceProvider()) {
      for (let index = 0; index < MAX_BATCH && !this.stopping.signal.aborted; index++) {
        const claim = this.claim();
        if (!claim) break;
        const provider = this.providers.get(claim.provider);
        if (!provider) {
          this.store.transaction(() => this.invalidateDelivery(claim.deliveryId));
          continue;
        }
        await this.deliver(provider, claim);
      }
    }
    if (this.webhooks.enabled) {
      for (let index = 0; index < MAX_BATCH && !this.stopping.signal.aborted; index++) {
        if (!await this.webhooks.drainOne(this.stopping.signal)) break;
      }
    }
  }

  start(): void {
    const tick = () => {
      if (this.running || this.stopping.signal.aborted) return;
      this.running = this.drain().catch(() => {
        // The durable claim expires if storage or trusted time is unavailable.
      }).finally(() => { this.running = undefined; });
    };
    this.timer = setInterval(tick, this.hasAnyProvider() ? 1_000 : MAINTENANCE_MS);
    this.timer.unref();
    tick();
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.stopping.abort();
    await this.running;
  }
}
