import {
  BOT_TOOL_TRACE_TTL_MS, parseBotToolTraceResult, type BotToolTraceAvailable, type BotToolTraceResult,
} from "@dsh-mobile/protocol";

interface Entry {
  threadId: string;
  expiresAt: number;
  value?: BotToolTraceAvailable;
}

/** One instance per authenticated socket. Never attached to the replay buffer or ledger. */
export class ToolTraces {
  readonly #turns = new Map<string, Entry>();
  readonly #now: () => number;
  readonly #grant: () => string | undefined;
  #revision?: string;

  constructor(now: () => number, grant: () => string | undefined) {
    this.#now = now;
    this.#grant = grant;
  }

  private retire(id: string) {
    const entry = this.#turns.get(id);
    // A late producer may still hold the entry after it has been removed from the map.
    if (entry) delete entry.value;
    this.#turns.delete(id);
  }

  clear(threadId?: string) {
    for (const [turnId, entry] of this.#turns) {
      if (!threadId || entry.threadId === threadId) this.retire(turnId);
    }
  }

  sweep() {
    if (this.#turns.size) this.check();
  }

  private check() {
    let revision;
    try { revision = this.#grant(); } catch { /* An unavailable local grant invalidates diagnostics only. */ }
    if (!revision || revision !== this.#revision) this.clear();
    this.#revision = revision;
    const now = this.#now();
    for (const [id, entry] of this.#turns) if (now >= entry.expiresAt) this.retire(id);
    return !!revision;
  }

  begin(threadId: string, turnId: string) {
    if (!this.check()) return;
    const entry: Entry = { threadId, expiresAt: this.#now() + BOT_TOOL_TRACE_TTL_MS };
    this.#turns.set(turnId, entry);
    if (this.#turns.size > 20) this.retire(this.#turns.keys().next().value!);
    return (id: string, result: BotToolTraceAvailable) => {
      // Erasure, expiry, revocation and eviction retire the entry even if the engine finishes later.
      if (id !== turnId || !this.check() || this.#turns.get(id) !== entry || entry.value) return;
      const snapshot = parseBotToolTraceResult(result);
      if (snapshot?.state === "available") entry.value = snapshot;
    };
  }

  read(threadId: string, turnId: string): BotToolTraceResult {
    const entry = this.check() && this.#turns.get(turnId);
    return entry && entry.threadId === threadId && entry.value ? entry.value : { schemaVersion: 1, state: "unavailable" };
  }
}
