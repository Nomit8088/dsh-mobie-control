import { platformBindingIdFromDigest, platformBindingIdInput, toHex, utf8 } from "@dsh-mobile/protocol";
import { sha256 } from "@noble/hashes/sha2.js";
import type { PlatformSessionRecord } from "../contracts/platform-session.ts";
import type { KeyValueStore } from "../contracts/storage.ts";
import { parsePlatformScope, platformScopeKey, platformScopeMatches, type PlatformScope } from "./platform-scope.ts";

/**
 * Encrypted local offline outbox scoped by platform authority, login session,
 * registration epoch, host binding, and sessionId.
 *
 * Security invariants:
 *  - Messages are NEVER auto-sent or silently replayed on reconnect; the user
 *    must explicitly confirm sending each item in the live chat screen.
 *  - Only plain text is persisted (no attachment URIs, upload handles, or wire
 *    requestIds).
 *  - Retired on logout, account switch, registration change, host denial, or
 *    single-session revocation.
 */
export const PLATFORM_OFFLINE_OUTBOX_STORAGE_KEY = "dsh-mobile.platform.offline-outbox.v1";

export const OFFLINE_OUTBOX_LIMITS = {
  maxTextChars: 4000,
  maxPerSession: 20,
  maxTotalItems: 50,
  maxRecordBytes: 64 * 1024,
  maxSessionIdChars: 512,
} as const;

type SessionOwner = Pick<
  PlatformSessionRecord,
  "platformId" | "platformOrigin" | "accountId" | "deviceId" | "deviceKeyFingerprint" | "loginSessionId"
>;
type Registration = { registrationId: string; epoch: number };

export interface OfflineOutboxItem {
  readonly id: string;
  readonly text: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

interface StoredOutboxBucket {
  readonly scope: PlatformScope;
  readonly registrationEpoch: number;
  readonly sessionId: string;
  readonly items: readonly OfflineOutboxItem[];
}

export interface PlatformOutboxSnapshot {
  readonly revision: number;
  readonly totalItems: number;
}

export type OutboxMutationResult<T = void> =
  | { ok: true; value: T }
  | { ok: false; reason: "empty" | "too-long" | "limit-reached" | "unauthorized" | "not-found" };

function ownerKey(session: SessionOwner): string {
  return JSON.stringify([
    session.platformOrigin,
    session.platformId,
    session.accountId,
    session.deviceId,
    session.deviceKeyFingerprint,
    session.loginSessionId,
  ]);
}

function belongsToOwner(scope: PlatformScope, owner: SessionOwner): boolean {
  const { platformId } = owner;
  return (
    platformId !== null &&
    scope.accountId === owner.accountId &&
    scope.bindingId ===
      platformBindingIdFromDigest(
        toHex(
          sha256(
            utf8(
              platformBindingIdInput({
                ...owner,
                platformId,
                hostId: scope.hostId,
                registrationId: scope.registrationId,
              }),
            ),
          ),
        ),
      )
  );
}

function matchesRegistration(bucket: StoredOutboxBucket, registration: Registration | null): boolean {
  return (
    registration !== null &&
    bucket.scope.registrationId === registration.registrationId &&
    bucket.registrationEpoch === registration.epoch
  );
}

function isTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
}

function isSessionId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= OFFLINE_OUTBOX_LIMITS.maxSessionIdChars;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function parseItem(value: unknown): OfflineOutboxItem | null {
  const row = asRecord(value);
  if (
    !row ||
    typeof row.id !== "string" ||
    row.id.length === 0 ||
    row.id.length > 128 ||
    typeof row.text !== "string" ||
    row.text.trim().length === 0 ||
    row.text.length > OFFLINE_OUTBOX_LIMITS.maxTextChars ||
    !isTimestamp(row.createdAt) ||
    !isTimestamp(row.updatedAt)
  ) {
    return null;
  }
  return { id: row.id, text: row.text, createdAt: row.createdAt, updatedAt: row.updatedAt };
}

function parseStoredBuckets(raw: string, owner: SessionOwner): StoredOutboxBucket[] | null {
  try {
    if (utf8(raw).length > OFFLINE_OUTBOX_LIMITS.maxRecordBytes * 2) return null;
    const parsed = asRecord(JSON.parse(raw));
    if (!parsed || parsed.version !== 1 || parsed.owner !== ownerKey(owner) || !Array.isArray(parsed.buckets)) return null;
    const buckets: StoredOutboxBucket[] = [];
    const seenBuckets = new Set<string>();
    let total = 0;
    for (const rawBucket of parsed.buckets) {
      const row = asRecord(rawBucket);
      if (!row || !isSessionId(row.sessionId) || !isTimestamp(row.registrationEpoch) || !Array.isArray(row.items)) continue;
      const scopeParsed = parsePlatformScope(row.scope);
      if (!scopeParsed.ok || !belongsToOwner(scopeParsed.scope, owner)) continue;
      const bucketKey = `${platformScopeKey(scopeParsed.scope)}::${row.sessionId}`;
      if (seenBuckets.has(bucketKey)) continue;
      seenBuckets.add(bucketKey);
      const items: OfflineOutboxItem[] = [];
      const seenIds = new Set<string>();
      for (const rawItem of row.items) {
        if (items.length >= OFFLINE_OUTBOX_LIMITS.maxPerSession || total >= OFFLINE_OUTBOX_LIMITS.maxTotalItems) break;
        const item = parseItem(rawItem);
        if (!item || seenIds.has(item.id)) continue;
        seenIds.add(item.id);
        items.push(item);
        total++;
      }
      if (items.length > 0) {
        buckets.push({
          scope: scopeParsed.scope,
          registrationEpoch: row.registrationEpoch,
          sessionId: row.sessionId,
          items,
        });
      }
    }
    return buckets;
  } catch {
    return null;
  }
}

function serializeBuckets(buckets: readonly StoredOutboxBucket[], owner: SessionOwner | null): string | null {
  if (!owner || buckets.length === 0) return null;
  return JSON.stringify({ version: 1, owner: ownerKey(owner), buckets });
}

function countTotalItems(buckets: readonly StoredOutboxBucket[]): number {
  let total = 0;
  for (const bucket of buckets) total += bucket.items.length;
  return total;
}

export class PlatformOfflineOutbox {
  private buckets: StoredOutboxBucket[] = [];
  private owner: SessionOwner | null = null;
  private registration: Registration | null | undefined;
  private pending = Promise.resolve();
  private revision = 0;
  private seq = 0;
  private snapshot: PlatformOutboxSnapshot = { revision: 0, totalItems: 0 };
  private readonly listeners = new Set<() => void>();
  private readonly storage: KeyValueStore;
  private readonly now: () => number;

  constructor(storage: KeyValueStore, now: () => number = Date.now) {
    this.storage = storage;
    this.now = now;
  }

  readonly getSnapshot = (): PlatformOutboxSnapshot => this.snapshot;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  async init(session: SessionOwner | null): Promise<void> {
    this.owner = session;
    this.registration = undefined;
    const revision = ++this.revision;
    if (this.buckets.length > 0) this.publish([]);
    try {
      const raw = await this.storage.get(PLATFORM_OFFLINE_OUTBOX_STORAGE_KEY).catch(() => undefined);
      if (this.revision !== revision || raw === null || raw === undefined) return;
      const loaded = session ? parseStoredBuckets(raw, session) : null;
      const registration = this.registration;
      const filtered =
        loaded === null
          ? []
          : registration === undefined
            ? loaded
            : loaded.filter((bucket) => matchesRegistration(bucket, registration));
      const encoded = serializeBuckets(filtered, session);
      if (encoded !== raw) {
        this.commit(filtered);
        await this.pending;
      } else {
        this.publish(filtered);
      }
    } catch {
      /* An unreadable optional outbox must not block startup. */
    }
  }

  setSession(session: SessionOwner | null): void {
    if (session === this.owner || (session && this.owner && ownerKey(this.owner) === ownerKey(session))) return;
    this.owner = session;
    this.registration = undefined;
    this.commit([]);
  }

  /** Await queued writes before removing storage as part of durable login retirement. */
  async retireLogin(): Promise<void> {
    this.owner = null;
    this.registration = null;
    ++this.revision;
    const pending = this.pending.then(() => this.storage.delete(PLATFORM_OFFLINE_OUTBOX_STORAGE_KEY));
    this.pending = pending.catch(() => {});
    if (this.buckets.length > 0) this.publish([]);
    await pending;
  }

  confirmRegistration(registration: Registration | null): void {
    this.registration = registration;
    this.filterBuckets((bucket) => matchesRegistration(bucket, registration));
  }

  retireScope(scope: PlatformScope): void {
    this.filterBuckets((bucket) => !platformScopeMatches(bucket.scope, scope));
  }

  forgetHost(hostId: string): void {
    this.filterBuckets((bucket) => bucket.scope.hostId !== hostId);
  }

  reconcileHosts(allowedHostIds: readonly string[]): void {
    const allowed = new Set(allowedHostIds);
    this.filterBuckets((bucket) => allowed.has(bucket.scope.hostId));
  }

  forgetSession(scope: PlatformScope, sessionId: string): void {
    this.filterBuckets((bucket) => !(platformScopeMatches(bucket.scope, scope) && bucket.sessionId === sessionId));
  }

  getItems(scope: PlatformScope, sessionId: string): readonly OfflineOutboxItem[] {
    if (!this.owner || !belongsToOwner(scope, this.owner)) return [];
    const bucket = this.buckets.find((entry) => platformScopeMatches(entry.scope, scope) && entry.sessionId === sessionId);
    if (!bucket) return [];
    if (this.registration !== undefined && !matchesRegistration(bucket, this.registration)) return [];
    return bucket.items;
  }

  enqueue(
    scope: PlatformScope,
    sessionId: string,
    rawText: string,
    registrationEpoch?: number,
  ): OutboxMutationResult<OfflineOutboxItem> {
    if (!this.owner || !belongsToOwner(scope, this.owner) || !isSessionId(sessionId)) {
      return { ok: false, reason: "unauthorized" };
    }
    const effectiveEpoch =
      this.registration !== undefined
        ? this.registration !== null && this.registration.registrationId === scope.registrationId
          ? this.registration.epoch
          : null
        : registrationEpoch !== undefined && isTimestamp(registrationEpoch)
          ? registrationEpoch
          : null;
    if (effectiveEpoch === null) return { ok: false, reason: "unauthorized" };

    const text = rawText.trim();
    if (text.length === 0) return { ok: false, reason: "empty" };
    if (text.length > OFFLINE_OUTBOX_LIMITS.maxTextChars) return { ok: false, reason: "too-long" };

    const existing = this.buckets.find((entry) => platformScopeMatches(entry.scope, scope) && entry.sessionId === sessionId);
    if ((existing?.items.length ?? 0) >= OFFLINE_OUTBOX_LIMITS.maxPerSession) {
      return { ok: false, reason: "limit-reached" };
    }
    if (countTotalItems(this.buckets) >= OFFLINE_OUTBOX_LIMITS.maxTotalItems) {
      return { ok: false, reason: "limit-reached" };
    }

    const at = this.now();
    const item: OfflineOutboxItem = {
      id: `outbox_${at.toString(36)}_${(++this.seq).toString(36)}`,
      text,
      createdAt: at,
      updatedAt: at,
    };
    const nextBuckets = existing
      ? this.buckets.map((entry) => (entry === existing ? { ...entry, items: [...entry.items, item] } : entry))
      : [
          ...this.buckets,
          {
            scope: {
              schemaVersion: scope.schemaVersion,
              accountId: scope.accountId,
              hostId: scope.hostId,
              registrationId: scope.registrationId,
              bindingId: scope.bindingId,
            },
            registrationEpoch: effectiveEpoch,
            sessionId,
            items: [item],
          },
        ];

    const serialized = serializeBuckets(nextBuckets, this.owner);
    if (serialized !== null && utf8(serialized).length > OFFLINE_OUTBOX_LIMITS.maxRecordBytes) {
      return { ok: false, reason: "limit-reached" };
    }
    this.commit(nextBuckets);
    return { ok: true, value: item };
  }

  update(scope: PlatformScope, sessionId: string, itemId: string, rawText: string): OutboxMutationResult<OfflineOutboxItem> {
    if (!this.owner || !belongsToOwner(scope, this.owner)) return { ok: false, reason: "unauthorized" };
    const text = rawText.trim();
    if (text.length === 0) return { ok: false, reason: "empty" };
    if (text.length > OFFLINE_OUTBOX_LIMITS.maxTextChars) return { ok: false, reason: "too-long" };

    const bucket = this.buckets.find((entry) => platformScopeMatches(entry.scope, scope) && entry.sessionId === sessionId);
    if (!bucket) return { ok: false, reason: "not-found" };
    if (this.registration !== undefined && !matchesRegistration(bucket, this.registration)) {
      return { ok: false, reason: "unauthorized" };
    }
    const existing = bucket.items.find((entry) => entry.id === itemId);
    if (!existing) return { ok: false, reason: "not-found" };

    const updated: OfflineOutboxItem = { ...existing, text, updatedAt: this.now() };
    const nextBuckets = this.buckets.map((entry) =>
      entry === bucket ? { ...entry, items: entry.items.map((item) => (item.id === itemId ? updated : item)) } : entry,
    );
    const serialized = serializeBuckets(nextBuckets, this.owner);
    if (serialized !== null && utf8(serialized).length > OFFLINE_OUTBOX_LIMITS.maxRecordBytes) {
      return { ok: false, reason: "limit-reached" };
    }
    this.commit(nextBuckets);
    return { ok: true, value: updated };
  }

  /** Only reorder the current local list. Each draft still requires its own explicit send. */
  move(scope: PlatformScope, sessionId: string, itemId: string, targetId: string): boolean {
    const current = this.getItems(scope, sessionId);
    const from = current.findIndex(item => item.id === itemId);
    const to = current.findIndex(item => item.id === targetId);
    if (from < 0 || to < 0 || from === to) return false;
    const items = [...current];
    items.splice(to, 0, ...items.splice(from, 1));
    this.commit(this.buckets.map(bucket => bucket.items === current ? { ...bucket, items } : bucket));
    return true;
  }

  remove(scope: PlatformScope, sessionId: string, itemId: string): void {
    const bucket = this.buckets.find((entry) => platformScopeMatches(entry.scope, scope) && entry.sessionId === sessionId);
    if (!bucket) return;
    const remaining = bucket.items.filter((item) => item.id !== itemId);
    if (remaining.length === bucket.items.length) return;
    const nextBuckets =
      remaining.length === 0
        ? this.buckets.filter((entry) => entry !== bucket)
        : this.buckets.map((entry) => (entry === bucket ? { ...entry, items: remaining } : entry));
    this.commit(nextBuckets);
  }

  /** Wait for any pending storage writes to flush (useful for tests). */
  flush(): Promise<void> {
    return this.pending;
  }

  private filterBuckets(keep: (bucket: StoredOutboxBucket) => boolean): void {
    const next = this.buckets.filter(keep);
    if (next.length === this.buckets.length) return;
    this.commit(next);
  }

  private publish(buckets: StoredOutboxBucket[]): void {
    this.buckets = buckets;
    this.snapshot = { revision: this.revision, totalItems: countTotalItems(buckets) };
    for (const listener of this.listeners) listener();
  }

  private commit(nextBuckets: StoredOutboxBucket[]): void {
    const serialized = serializeBuckets(nextBuckets, this.owner);
    const revision = ++this.revision;
    this.pending = this.pending
      .then(async () => {
        if (this.revision !== revision) return;
        if (serialized === null) await this.storage.delete(PLATFORM_OFFLINE_OUTBOX_STORAGE_KEY);
        else await this.storage.set(PLATFORM_OFFLINE_OUTBOX_STORAGE_KEY, serialized);
      })
      .catch(async () => {
        // Fail closed: remove disk state that may contain revoked entries.
        await this.storage.delete(PLATFORM_OFFLINE_OUTBOX_STORAGE_KEY).catch(() => {});
      });
    this.publish(nextBuckets);
  }
}
