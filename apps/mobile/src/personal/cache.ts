import { isPersonalId, isPersonalKey, isPersonalResourceId, personalHash, platformExact, platformInteger, utf8 } from "@dsh-mobile/protocol";
import type { ChatViewState } from "../contracts/chat.ts";
import { loadBinding, type PersonalBinding, type PersonalClient } from "./access.ts";
import { isRemovalPending } from "./removal.ts";
import type { PersonalNative } from "./socket.ts";

interface Message { kind: "user" | "assistant"; text: string; time: number; seq: number }
interface Entry {
  sessionId: string; title: string; scope: string; revision: number; verifiedAt: number;
  draft: string; messages: Message[];
}
interface Envelope {
  schema: 1; scope: string; ownerRef: string; blocked: boolean; validUntil: number | null; entries: Entry[];
}
export type OfflineSession = Entry & { validUntil: number | null };
const unavailable = () => new Error("storage/unavailable");
const maxBytes = 1024 * 1024;
const safeText = (v: unknown) => typeof v === "string" && v.length <= 64000 && !/\p{Cs}/u.test(v);
const positive = (v: unknown) => platformInteger(v) && Number(v) > 0;
const scopeFor = (b: PersonalBinding, owner: string) => personalHash([b.kind, b.targetId, owner, b.deviceKey,
  b.bindingId, b.grantRev, b.scopeHash, b.signKey, b.pin]);

// A deleted and recreated entry can have the same scope and revision. Only objects
// issued to an offline reader in this authorization period may edit that entry.
type Period = { blocked: boolean; editors: WeakMap<OfflineSession, { scope: string; revision: number }> };
const periods = new Map<string, Period>();
const readers = new Map<string, Set<() => void>>();
export function onOfflineInvalidated(key: string, close: () => void) {
  const listeners = readers.get(key) ?? new Set();
  listeners.add(close);
  readers.set(key, listeners);
  return () => {
    listeners.delete(close);
    if (!listeners.size) readers.delete(key);
  };
}
function beginPeriod(key: string, blocked: boolean): Period {
  const period: Period = { blocked, editors: new WeakMap() };
  periods.set(key, period);
  if (blocked) readers.get(key)?.forEach(close => close());
  return period;
}
function editable(period: Period, row: Entry, validUntil: number | null) {
  const selected = { ...row, validUntil };
  period.editors.set(selected, { scope: row.scope, revision: row.revision });
  return selected;
}

// Serialize changes across screens, including a final offline draft racing a fresh handshake.
let tail: Promise<unknown> = Promise.resolve();
function serial<T>(job: () => Promise<T>) {
  const result = tail.then(job);
  tail = result.catch(() => {});
  return result;
}

async function load(native: PersonalNative, key: string): Promise<Envelope | null> {
  const raw = await native.personalStorageGet(key, "offline");
  if (raw === null) return null;
  const data: Envelope = JSON.parse(raw);
  if (JSON.stringify(data) !== raw || utf8(raw).length > maxBytes || !platformExact(data, {
    schema: v => v === 1, scope: isPersonalKey, ownerRef: isPersonalId, blocked: v => typeof v === "boolean",
    validUntil: v => v === null || positive(v), entries: Array.isArray,
  }) || new Set(data.entries.map(row => row.sessionId)).size !== data.entries.length) throw unavailable();
  for (const row of data.entries) {
    if (!platformExact(row, { sessionId: isPersonalResourceId, scope: isPersonalKey, verifiedAt: positive, revision: positive,
      title: safeText, draft: safeText, messages: Array.isArray }) || row.scope !== personalHash([data.scope, row.sessionId])
      || row.messages.some(message => !platformExact(message, { kind: k => k === "assistant" || k === "user",
        text: safeText, seq: platformInteger, time: platformInteger }))) throw unavailable();
  }
  return data;
}

async function persist(native: PersonalNative, key: string, data: Envelope) {
  // Only the oldest visible transcript can be evicted. Never evict a draft or touch the operation ledger.
  let raw = JSON.stringify(data);
  while (utf8(raw).length > maxBytes) {
    const oldest = data.entries.filter(e => e.messages.length).sort((a, b) => a.verifiedAt - b.verifiedAt)[0];
    if (!oldest) throw unavailable();
    oldest.messages.splice(0, Math.ceil(oldest.messages.length / 4));
    raw = JSON.stringify(data);
  }
  if (data.entries.length) await native.personalStorageSet(key, "offline", raw);
  else await native.personalStorageDelete(key, "offline");
  if (await native.personalStorageGet(key, "offline") !== (data.entries.length ? raw : null)) throw unavailable();
}

/** An unsigned rejection can hide an old cache, but cannot erase it. */
export function blockPersonalCache(native: PersonalNative, key: string) {
  // Fence in-flight reads immediately, even if writing the quarantine marker fails.
  beginPeriod(key, true);
  return serial(async () => {
    const data = await load(native, key);
    if (data && !data.blocked) await persist(native, key, { ...data, blocked: true });
  });
}

async function verifiedOffline(native: PersonalNative, key: string, period: Period) {
  if (period.blocked || periods.get(key) !== period) return null;
  const data = await load(native, key);
  if (!data || data.blocked || await isRemovalPending(native, key)) return null;
  // Recheck identity after the potentially slow transcript read.
  const binding = await loadBinding(native, key);
  const device = await native.getPersonalIdentity(key);
  if (binding.kind !== "workbench" || !binding.grantRev || device.revoked === true
    || device.keyRef !== key || device.publicKeyB64url !== binding.deviceKey) throw unavailable();
  if (period.blocked || periods.get(key) !== period || data.scope !== scopeFor(binding, data.ownerRef)) return null;
  const now = Date.now();
  if (data.validUntil !== null && data.validUntil <= now || data.entries.some(row => row.verifiedAt > now)) return null;
  return data;
}

export function readOffline(native: PersonalNative, key: string): Promise<OfflineSession[]> {
  const period = periods.get(key) ?? beginPeriod(key, false);
  return serial(async () => {
    const data = await verifiedOffline(native, key, period);
    return data && periods.get(key) === period ? data.entries.map(entry => editable(period, entry, data.validUntil)) : [];
  });
}

export function saveOfflineDraft(native: PersonalNative, key: string, selected: OfflineSession, draft: string, current = () => true) {
  return serial(async () => {
    const period = periods.get(key);
    const editor = period?.editors.get(selected);
    if (!period || !editor || !current()) throw unavailable();
    const data = await verifiedOffline(native, key, period);
    const row = data?.entries.find(e => e.scope === selected.scope && e.sessionId === selected.sessionId);
    if (!data || !row || editor.scope !== row.scope || editor.revision !== row.revision || row.revision !== selected.revision
      || !safeText(draft) || !current() || periods.get(key) !== period) throw unavailable();
    row.draft = draft;
    row.revision++;
    await persist(native, key, data);
    if (!current() || periods.get(key) !== period || data.validUntil !== null && Date.now() >= data.validUntil) throw unavailable();
    return editable(period, row, data.validUntil);
  });
}

export class PersonalCache {
  private readonly client: PersonalClient;
  private period?: Period;
  private allowed = new Set<string>();
  private generation = 0;
  constructor(client: PersonalClient) { this.client = client; }

  clear() { this.allowed.clear(); this.generation++; }

  /** Only a freshly authenticated, complete authorization directory can re-enable quarantined text. */
  sync(sessionIds: string[]) {
    this.clear();
    const generation = this.generation;
    const { native, binding, context } = this.client;
    const period = beginPeriod(binding.keyRef, true);
    return serial(async () => {
      this.client.check();
      const data = await load(native, binding.keyRef);
      this.client.check();
      if (generation !== this.generation || context.kind !== "workbench" || periods.get(binding.keyRef) !== period) throw unavailable();
      const allowed = new Set(sessionIds);
      if (data) {
        const same = data.scope === scopeFor(binding, context.ownerRef) && data.validUntil === (context.validUntil ?? null);
        const entries = same ? data.entries.filter(e => allowed.has(e.sessionId)) : [];
        if (data.blocked || entries.length !== data.entries.length) await persist(native, binding.keyRef, { ...data, blocked: false, entries });
      }
      this.client.check();
      if (generation !== this.generation || periods.get(binding.keyRef) !== period) throw unavailable();
      this.allowed = allowed;
      this.period = period;
      period.blocked = false;
    });
  }

  private check(sessionId: string, generation: number) {
    this.client.check();
    if (generation !== this.generation || !this.allowed.has(sessionId) || !this.period || this.period.blocked
      || periods.get(this.client.binding.keyRef) !== this.period) throw unavailable();
    return this.period;
  }

  remember(chat: ChatViewState, title: string, enable = false, current = () => true) {
    const { native, binding, context } = this.client;
    const { keyRef } = binding;
    const { sessionId } = chat;
    const generation = this.generation;
    return serial(async () => {
      this.check(sessionId, generation);
      const stored = await load(native, keyRef);
      const previous = stored?.entries.find(e => e.sessionId === sessionId);
      if (!enable && !previous) return null;
      const scope = scopeFor(binding, context.ownerRef);
      const data: Envelope = stored ?? { schema: 1, scope, ownerRef: context.ownerRef, validUntil: context.validUntil ?? null, blocked: false, entries: [] };
      if (data.blocked || data.scope !== scope || !safeText(title) || await isRemovalPending(native, keyRef)) throw unavailable();
      this.check(sessionId, generation);
      const messages: Message[] = [];
      let budget = 256 * 1024;
      for (let i = chat.items.length - 1; i >= 0 && messages.length < 200; i--) {
        const item = chat.items[i]!;
        if ((item.kind !== "user" && item.kind !== "assistant") || !safeText(item.text) || !item.text
          || !platformInteger(item.seq) || !platformInteger(item.time)) continue;
        const message = { kind: item.kind, seq: item.seq, time: item.time, text: item.text };
        budget -= utf8(JSON.stringify(message)).length;
        if (budget < 0) break;
        messages.push(message);
      }
      const entry: Entry = { sessionId, title, messages: messages.reverse(), scope: personalHash([scope, sessionId]),
        revision: (previous?.revision ?? 0) + 1, verifiedAt: Date.now(), draft: previous?.draft ?? "" };
      data.entries = [...data.entries.filter(e => e !== previous), entry];
      if (!current()) throw unavailable();
      await persist(native, keyRef, data);
      this.check(sessionId, generation);
      return { ...entry, validUntil: data.validUntil };
    });
  }

  forget(sessionId: string) {
    const { native, binding, context } = this.client;
    const generation = this.generation;
    return serial(async () => {
      const data = await load(native, binding.keyRef);
      const period = this.check(sessionId, generation);
      if (!data || data.scope !== scopeFor(binding, context.ownerRef)) return;
      period.editors = new WeakMap();
      readers.get(binding.keyRef)?.forEach(close => close());
      await persist(native, binding.keyRef, { ...data, entries: data.entries.filter(row => row.sessionId !== sessionId) });
    });
  }
}
