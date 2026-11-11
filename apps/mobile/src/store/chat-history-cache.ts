import type { EventFrame, SessionPage, SessionRecord, SessionSnapshot } from "@dsh-mobile/protocol";

const MAX_ENTRIES = 8;
const MAX_RECORDS = 1_024;
const MAX_ENTRY_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_BYTES = 8 * 1024 * 1024;
type Entry = { snapshot: SessionSnapshot; bytes: number };
const size = (value: unknown): number => (JSON.stringify(value)?.length ?? 0) * 2;
const seq = (record: SessionRecord): number => record.event.seq;

/** Bounded, process-local durable history. Streams and subscription ids are never cached. */
export class ChatHistoryCache {
  private readonly entries = new Map<string, Entry>();

  read(key: string): SessionSnapshot | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.snapshot;
  }

  /** Only retain the old prefix when the new authoritative window touches it. */
  acceptSnapshot(key: string, fresh: SessionSnapshot): SessionSnapshot {
    const old = this.read(key);
    const floor = fresh.records[0] ? seq(fresh.records[0]) : fresh.cursor + 1;
    const prefix = old && fresh.hasMore && fresh.records.length > 0 && fresh.cursor >= old.cursor && floor <= old.cursor + 1
      ? old.records.filter((record) => seq(record) < floor) : [];
    const merged = { ...fresh, records: [...prefix, ...fresh.records], hasMore: prefix.length > 0 ? old!.hasMore : fresh.hasMore };
    this.put(key, merged);
    return merged;
  }

  append(key: string, frame: EventFrame): void {
    const old = this.read(key);
    if (!old || frame.seq <= old.cursor) return;
    if (frame.seq !== old.cursor + 1) { this.entries.delete(key); return; }
    const record: SessionRecord = { type: "event", event: frame.event as SessionRecord["event"],
      ...(frame.truncated ? { truncated: true } : {}), ...(frame.originalBytes === undefined ? {} : { originalBytes: frame.originalBytes }) };
    this.put(key, { ...old, cursor: frame.seq, records: [...old.records, record] });
  }

  prepend(key: string, page: SessionPage, beforeSeq: number): void {
    const old = this.read(key);
    if (!old) return;
    const floor = old.records[0] ? seq(old.records[0]) : old.cursor + 1;
    if (beforeSeq < floor) return;
    // Eviction may have shortened the cached window relative to the visible reducer.
    if (page.records.length > 0 && !page.records.some((record) => seq(record) >= floor - 1)) return;
    this.put(key, { ...old, records: [...page.records.filter((record) => seq(record) < floor), ...old.records], hasMore: page.hasMore });
  }

  clear(): void { this.entries.clear(); }

  private put(key: string, source: SessionSnapshot): void {
    // A restored stream would incorrectly look live before the fresh subscription baseline.
    const { assistantStream: _stream, ...durable } = source;
    const records = [...durable.records].sort((left, right) => seq(left) - seq(right));
    const costs = records.map(size);
    const overhead = size({ ...durable, records: [] });
    let bytes = overhead + costs.reduce((total, value) => total + value, 0);
    let cut = 0;
    while (cut < records.length && (records.length - cut > MAX_RECORDS || bytes > MAX_ENTRY_BYTES)) bytes -= costs[cut++]!;
    this.entries.delete(key);
    if (bytes > MAX_ENTRY_BYTES) return;
    this.entries.set(key, { bytes, snapshot: { ...durable, records: records.slice(cut), hasMore: cut > 0 || durable.hasMore } });
    let total = [...this.entries.values()].reduce((sum, entry) => sum + entry.bytes, 0);
    while (this.entries.size > MAX_ENTRIES || total > MAX_TOTAL_BYTES) {
      const oldest = this.entries.keys().next().value!;
      total -= this.entries.get(oldest)!.bytes;
      this.entries.delete(oldest);
    }
  }
}
