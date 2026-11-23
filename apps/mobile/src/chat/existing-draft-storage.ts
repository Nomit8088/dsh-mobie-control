import type { KeyValueStore } from "../contracts/storage.ts";
import { encodeDraft, parseDraft, type PersistedDraft } from "./draft.ts";

interface PendingSave {
  write: () => Promise<void>;
  timer: ReturnType<typeof setTimeout> | undefined;
  start: () => void;
  result: Promise<void>;
}

const queues = new WeakMap<KeyValueStore, ExistingDraftStorage>();

export function existingDraftStorage(store: KeyValueStore): ExistingDraftStorage {
  const existing = queues.get(store);
  if (existing) return existing;
  const storage = new ExistingDraftStorage(store);
  queues.set(store, storage);
  return storage;
}

/** Serializes the lifecycle of one durable draft across connection generations. */
class ExistingDraftStorage {
  private readonly writes = new Map<string, Promise<void>>();
  private readonly pending = new Map<string, PendingSave>();
  private readonly hidden = new Set<string>();
  private readonly store: KeyValueStore;

  constructor(store: KeyValueStore) {
    this.store = store;
  }

  private enqueue<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const result = (this.writes.get(key) ?? Promise.resolve()).then(operation);
    const tail = result.then(() => undefined, () => undefined);
    this.writes.set(key, tail);
    void tail.then(() => {
      if (this.writes.get(key) === tail) this.writes.delete(key);
    });
    return result;
  }

  /** A read, send or revocation takes its place after every earlier edit. */
  run<T>(key: string, operation: () => Promise<T>): Promise<T> {
    this.pending.get(key)?.start();
    return this.enqueue(key, operation);
  }

  save(key: string, draft: PersistedDraft, loginSessionId: string, authorized: () => boolean, delay: number): Promise<void> {
    const write = async () => {
      if (!authorized()) return;
      if (draft.text.length === 0 && draft.attachments.length === 0 && draft.skill === undefined) await this.store.delete(key);
      else await this.store.set(key, encodeDraft(draft, loginSessionId));
      this.hidden.delete(key);
    };
    let pending = this.pending.get(key);
    if (pending === undefined) {
      let settle!: (value: Promise<void>) => void;
      const result = new Promise<void>((resolve) => { settle = resolve; });
      const save: PendingSave = { write, timer: undefined, result, start: () => {
        clearTimeout(save.timer);
        this.pending.delete(key);
        settle(this.enqueue(key, save.write));
      } };
      pending = save;
      this.pending.set(key, save);
    } else {
      pending.write = write;
      clearTimeout(pending.timer);
    }
    if (delay > 0) pending.timer = setTimeout(pending.start, delay);
    else pending.start();
    return pending.result;
  }

  async read(key: string, loginSessionId: string, authorized: () => boolean): Promise<PersistedDraft | null> {
    return this.run(key, async () => {
      if (!authorized()) return null;
      if (this.hidden.has(key)) {
        await this.clear(key).catch(() => {});
        return null;
      }
      const raw = await this.store.get(key);
      if (!authorized() || this.hidden.has(key)) return null;
      const draft = parseDraft(raw);
      if (draft === null || raw === null) return null;
      const storedLogin: unknown = JSON.parse(raw).loginSessionId;
      if (storedLogin !== undefined) return storedLogin === loginSessionId ? draft : null;
      // Legacy values have the exact scope and session in their existing key.
      // Adopt them only after the current connection has verified access.
      await this.store.set(key, encodeDraft(draft, loginSessionId));
      return authorized() && !this.hidden.has(key) ? draft : null;
    });
  }

  /** Call inside the operation queue so a new edit cannot be deleted by an older send. */
  async clear(key: string): Promise<void> {
    this.hidden.add(key);
    await this.store.delete(key);
    this.hidden.delete(key);
  }

  async retire(key: string): Promise<void> {
    this.hidden.add(key);
    await this.run(key, () => this.clear(key));
  }
}
