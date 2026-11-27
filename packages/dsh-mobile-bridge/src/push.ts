import { createHash, randomUUID } from "node:crypto";
import {
  PLATFORM_BRIDGE_PUSH_EVENTS_PATH, PLATFORM_BRIDGE_PUSH_RECIPIENTS_PATH, PLATFORM_PUSH_CAPABILITIES_PATH,
  PLATFORM_PUSH_CAPABILITIES_VERSION, PLATFORM_PUSH_CAPABILITIES_VERSION_HEADER,
  PUSH_AUTHORIZATION_LIFETIME_MS, PUSH_CAPABILITY, PUSH_EVENT_LIFETIME_MS,
  parsePushCapabilities, parsePushEventResponse, parsePushRecipientsResponse, pushEventIdentityBytes,
  type PushAccountAuthorization, type PushAccountRecipient, type PushEventRequest, type PushRecipient, type PushTarget,
} from "@dsh-mobile/protocol";
import { signPlatformRequest, type Ed25519Signer, type PlatformHttpTransport } from "./platform-http.ts";

const REFRESH_MS = 20_000;
const DISCOVERY_MS = 30_000;
const REVOKE_GRACE_MS = 30_000;
const RETRY_DELAYS = [500, 1_000, 2_000, 5_000, 10_000];
const MAX_EVENTS = 64;
const MAX_IN_FLIGHT = 4;

export function hostPushEventId(hostId: string, kind: PushTarget["kind"], sessionId: string, source: string | number): string | undefined {
  try { return "pe_" + createHash("sha256").update(pushEventIdentityBytes(hostId, kind, sessionId, source)).digest("hex"); }
  catch { return undefined; }
}

export type LivePushEvent = PushTarget & { eventId: string; occurredAt: number; expiresAt: number };
export interface LocalPushAuthorization {
  checkedAt: number;
  policyExpiresAt: number;
  policyRevision: number;
  aclRevision: number | null;
  subscriptionIds: string[];
  accountAuthorizations?: PushAccountAuthorization[];
}

interface Options {
  hostId: string;
  signer: Ed25519Signer;
  transport: PlatformHttpTransport;
  authorize(event: LivePushEvent, recipients: readonly PushRecipient[], accountRecipients?: readonly PushAccountRecipient[]): LocalPushAuthorization | null;
  currentPolicyRevision(): number | null;
  pendingCurrent?(pendingId: string): boolean;
  now?(): number;
}

interface Entry {
  event: LivePushEvent;
  initialOnline: ReadonlySet<string>;
  initialOnlineAccounts: ReadonlySet<string>;
  nextAt: number;
  failures: number;
  revision: number;
  submitted: boolean;
  candidates?: ReadonlySet<string>;
  accountCandidates?: ReadonlySet<string>;
  paused: boolean;
  revocationId?: string;
  busy: boolean;
}

class PushHttpError extends Error {
  readonly retryable: boolean;
  constructor(status: number) {
    super(`push HTTP ${status}`);
    this.retryable = status === 408 || status === 409 || status === 429 || status >= 500;
  }
}

/** In-memory, live-only queue. Event ID is the durable Gateway deduplication key. */
export class BridgePushReporter {
  private readonly entries = new Map<string, Entry>();
  private readonly now: () => number;
  private timer: NodeJS.Timeout | undefined;
  private busy = 0;
  private discovered = false;
  private discovering = false;
  private discoveryAt = 0;
  private stopped = false;
  private readonly options: Options;

  constructor(options: Options) {
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  get available(): boolean { return !this.stopped && this.discovered; }

  start(): void { this.tick(); }

  enqueue(event: LivePushEvent, initialOnline: ReadonlySet<string>, initialOnlineAccounts: ReadonlySet<string> = new Set()): void {
    const now = this.now();
    if (!this.available || this.entries.size >= MAX_EVENTS || this.entries.has(event.eventId)
      || event.occurredAt < 1 || event.occurredAt > now + PUSH_AUTHORIZATION_LIFETIME_MS || event.expiresAt <= now
      || event.expiresAt - event.occurredAt > PUSH_EVENT_LIFETIME_MS) return;
    this.entries.set(event.eventId, { event, initialOnline, initialOnlineAccounts, nextAt: now, failures: 0, revision: 0, submitted: false, paused: false, busy: false });
    this.tick();
  }

  revoke(eventId: string): void {
    const entry = this.entries.get(eventId);
    if (!entry || entry.revocationId) return;
    this.markRevoked(entry, this.now());
    this.tick();
  }

  private markRevoked(entry: Entry, now: number): void {
    entry.revocationId = randomUUID();
    entry.nextAt = now;
    entry.failures = 0;
  }

  recheck(sessionId?: string): void {
    for (const entry of this.entries.values()) {
      if (!entry.paused && entry.failures === 0 && (sessionId === undefined || entry.event.sessionId === sessionId)) entry.nextAt = this.now();
    }
    this.tick();
  }

  dispose(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.entries.clear();
  }

  private tick(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    const now = this.now();
    if (!this.discovering && this.discoveryAt <= now) {
      this.discovering = true;
      void this.discover().finally(() => { this.discovering = false; this.discoveryAt = this.now() + DISCOVERY_MS; this.tick(); });
    }
    let nextAt = this.discovering ? Infinity : this.discoveryAt;
    for (const [eventId, entry] of this.entries) {
      if (entry.busy) continue;
      if (entry.event.pendingId !== undefined && entry.submitted && !entry.revocationId && entry.event.expiresAt <= now) {
        this.markRevoked(entry, now);
      }
      const deadline = entry.event.expiresAt + (entry.revocationId ? REVOKE_GRACE_MS : 0);
      if (deadline <= now) { this.entries.delete(eventId); continue; }
      const canSend = this.available || entry.revocationId !== undefined;
      if (canSend && entry.nextAt <= now && this.busy < MAX_IN_FLIGHT) {
        entry.busy = true;
        entry.nextAt = Infinity;
        this.busy += 1;
        void this.process(entry).finally(() => { entry.busy = false; this.busy -= 1; this.tick(); });
      } else if (canSend && entry.nextAt > now) {
        nextAt = Math.min(nextAt, entry.nextAt);
      }
      nextAt = Math.min(nextAt, deadline);
    }
    this.timer = Number.isFinite(nextAt) ? setTimeout(() => this.tick(), Math.max(1, nextAt - now)) : undefined;
    this.timer?.unref?.();
  }

  private async discover(): Promise<void> {
    try {
      const v2Headers = { [PLATFORM_PUSH_CAPABILITIES_VERSION_HEADER]: PLATFORM_PUSH_CAPABILITIES_VERSION };
      const response = await this.options.transport.send({ method: "GET", path: PLATFORM_PUSH_CAPABILITIES_PATH, headers: v2Headers });
      if (response.status !== 200 || parsePushCapabilities(response.json())?.capabilities[0] !== PUSH_CAPABILITY) {
        this.discovered = false;
        return;
      }
      const revision = this.options.currentPolicyRevision();
      if (revision === null) { this.discovered = false; return; }
      const raw = await this.post(PLATFORM_BRIDGE_PUSH_RECIPIENTS_PATH, { schemaVersion: 1, kind: "session/turn-ended" },
        () => !this.stopped && this.options.currentPolicyRevision() === revision, undefined, v2Headers);
      this.discovered = parsePushRecipientsResponse(raw)?.policyRevision === revision;
    } catch { this.discovered = false; }
  }

  private live(entry: Entry): boolean {
    return this.available && !entry.revocationId && entry.event.expiresAt > this.now()
      && (entry.event.pendingId === undefined || this.options.pendingCurrent?.(entry.event.pendingId) === true);
  }

  private async post(path: string, payload: unknown, current: () => boolean, onSend?: () => void, extraHeaders?: Record<string, string>): Promise<unknown> {
    const { transport, hostId, signer } = this.options;
    if (!current()) return undefined;
    const request = await signPlatformRequest(transport, signer, { method: "POST", path, payload,
      identity: { hostId, publicKey: null, deviceId: null, registrationId: null } });
    if (!current()) return undefined;
    onSend?.();
    const headers = extraHeaders ? { ...request.headers, ...extraHeaders } : request.headers;
    const result = await transport.send({ method: "POST", path, body: request.body, headers });
    if (result.status < 200 || result.status >= 300) throw new PushHttpError(result.status);
    return result.json();
  }

  private mergeAccountOnline(entry: Entry, auths: readonly PushAccountAuthorization[] | undefined): PushAccountAuthorization[] | undefined {
    if (auths === undefined) return undefined;
    return auths.map(item => ({
      accountId: item.accountId,
      online: item.online || entry.initialOnlineAccounts.has(item.accountId),
    }));
  }

  private async process(entry: Entry): Promise<void> {
    const { event } = entry;
    const revocationId = entry.revocationId;
    try {
      if (revocationId) {
        await this.sendRevocation(entry, revocationId);
        this.entries.delete(event.eventId);
        return;
      }
      const initial = this.options.authorize(event, [], []);
      // A revoke is safe even when current business authority cannot vouch for a prior report.
      if (!this.live(entry) || !initial) {
        if (!entry.submitted) this.entries.delete(event.eventId);
        else this.revoke(event.eventId);
        return;
      }
      const v2Headers = { [PLATFORM_PUSH_CAPABILITIES_VERSION_HEADER]: PLATFORM_PUSH_CAPABILITIES_VERSION };
      const raw = await this.post(PLATFORM_BRIDGE_PUSH_RECIPIENTS_PATH, { schemaVersion: 1, kind: event.kind }, () => this.live(entry), undefined, v2Headers);
      if (!this.live(entry)) {
        if (!entry.submitted) this.entries.delete(event.eventId);
        else this.revoke(event.eventId);
        return;
      }
      const roster = parsePushRecipientsResponse(raw);
      if (!roster) throw new Error("invalid push recipient roster");
      const recipients = roster.recipients.filter(recipient => !entry.initialOnline.has(recipient.registrationId)
        && (entry.candidates?.has(recipient.subscriptionId) ?? true));
      const accountRecipients = roster.accountRecipients
        ? roster.accountRecipients.filter(item => entry.accountCandidates?.has(item.accountId) ?? true)
        : undefined;
      const authorization = this.options.authorize(event, recipients, accountRecipients);
      if (!authorization || authorization.policyRevision !== roster.policyRevision) throw new PushHttpError(409);
      const { checkedAt, policyRevision, aclRevision, subscriptionIds } = authorization;
      const accountAuthorizations = this.mergeAccountOnline(entry, authorization.accountAuthorizations);
      if (!entry.submitted && subscriptionIds.length === 0 && (accountAuthorizations?.length ?? 0) === 0) {
        this.entries.delete(event.eventId);
        return;
      }
      const expiresAt = Math.min(event.expiresAt, authorization.policyExpiresAt, checkedAt + PUSH_AUTHORIZATION_LIFETIME_MS);
      if (expiresAt <= checkedAt) throw new PushHttpError(409);
      const revision = ++entry.revision;
      const payload: PushEventRequest = { schemaVersion: 1, action: "publish", requestId: randomUUID(), ...event,
        authorization: {
          revision, policyRevision, aclRevision, checkedAt, expiresAt, subscriptionIds,
          ...(accountAuthorizations !== undefined ? { accountAuthorizations } : {}),
        } };
      let submitted = false;
      const rawResponse = await this.post(PLATFORM_BRIDGE_PUSH_EVENTS_PATH, payload, () => {
        if (!this.live(entry)) return false;
        const current = this.options.authorize(event, recipients, accountRecipients);
        const currentAccounts = current ? this.mergeAccountOnline(entry, current.accountAuthorizations) : undefined;
        const sameAccounts = accountAuthorizations === undefined
          ? currentAccounts === undefined
          : currentAccounts !== undefined
            && currentAccounts.length === accountAuthorizations.length
            && currentAccounts.every((item, index) => item.accountId === accountAuthorizations[index]!.accountId
              && item.online === accountAuthorizations[index]!.online);
        submitted = !!current && current.checkedAt < expiresAt && current.policyRevision === policyRevision
          && current.aclRevision === aclRevision && current.subscriptionIds.length === subscriptionIds.length
          && current.subscriptionIds.every((id, index) => id === subscriptionIds[index])
          && sameAccounts;
        return submitted;
      }, () => {
        entry.submitted = true;
        entry.candidates ??= new Set(subscriptionIds);
        if (accountAuthorizations !== undefined) entry.accountCandidates ??= new Set(accountAuthorizations.map(a => a.accountId));
      });
      if (entry.revocationId) return;
      if (!submitted || !this.live(entry)) throw new PushHttpError(409);
      const response = parsePushEventResponse(rawResponse);
      if (response?.eventId !== event.eventId || response.state !== "recorded" || response.authorizationRevision !== revision) throw new Error("invalid push publication response");
      entry.failures = 0;
      entry.nextAt = Math.min(entry.nextAt, this.now() + REFRESH_MS);
    } catch (error) {
      if (entry.revocationId && !revocationId) return;
      const delay = RETRY_DELAYS[entry.failures++];
      if (delay === undefined || error instanceof PushHttpError && !error.retryable) {
        if (!entry.submitted || revocationId) this.entries.delete(event.eventId);
        else { entry.paused = true; entry.nextAt = Infinity; }
      } else entry.nextAt = this.now() + delay;
    }
  }

  private async sendRevocation(entry: Entry, requestId: string): Promise<void> {
    if (!entry.submitted) return;
    const { eventId, expiresAt } = entry.event;
    const payload: PushEventRequest = { schemaVersion: 1, action: "revoke", requestId, eventId, expiresAt };
    const response = parsePushEventResponse(await this.post(PLATFORM_BRIDGE_PUSH_EVENTS_PATH, payload, () => !this.stopped && expiresAt + REVOKE_GRACE_MS > this.now()));
    if (response?.eventId !== eventId || response.state !== "revoked") throw new Error("invalid push revocation response");
  }
}
