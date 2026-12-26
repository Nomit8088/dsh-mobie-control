import type { SessionPage, SessionRecord } from "@dsh-mobile/protocol";
import { createEmptyChatState } from "../../chat/reducer.ts";
import type { ChatViewState } from "../../contracts/chat.ts";

// One authenticated connection only. Count serialized characters as well as sessions so
// a single long transcript cannot keep an unbounded number of older pages alive.
const MAX_WINDOWS = 3;
const MAX_PAGE_CHARS = 512 * 1024;
const MAX_PREVIEW_CHARS = 256 * 1024;
interface SessionWindow {
  records: readonly SessionRecord[];
  older: SessionPage[];
  chars: number;
  preview?: ChatViewState;
}

export class SessionWindows {
  private readonly windows = new Map<string, SessionWindow>();

  get(sessionId: string) { return this.windows.get(sessionId); }
  remove(sessionId: string) { this.windows.delete(sessionId); }
  clear() { this.windows.clear(); }
  retain(ids: ReadonlySet<string>) {
    for (const id of this.windows.keys()) if (!ids.has(id)) this.remove(id);
  }

  /** Reuse older pages only after the peer verified the exact opening prefix. */
  open(sessionId: string, page: SessionPage, resumed: boolean): readonly SessionPage[] {
    const previous = this.windows.get(sessionId);
    this.remove(sessionId);
    const entry: SessionWindow = { records: page.records, older: [], chars: JSON.stringify(page.records).length };
    if (entry.chars > MAX_PAGE_CHARS) return [];
    this.windows.set(sessionId, entry);
    if (this.windows.size > MAX_WINDOWS) this.remove(this.windows.keys().next().value!);
    if (resumed && page.hasMore && previous?.records.length && previous.records[0]?.event.seq === page.records[0]?.event.seq) {
      for (const older of previous.older) if (!this.append(sessionId, older)) break;
    }
    return entry.older;
  }

  append(sessionId: string, page: SessionPage): boolean {
    const entry = this.windows.get(sessionId);
    if (!entry || !page.records.length) return false;
    const before = (entry.older.at(-1)?.records ?? entry.records)[0]?.event.seq;
    if (before === undefined || page.records.at(-1)?.event.seq !== before - 1) return false;
    const chars = JSON.stringify(page.records).length;
    if (entry.chars + chars > MAX_PAGE_CHARS) return false;
    entry.chars += chars;
    entry.older.push(page);
    return true;
  }

  /** Presentation only. Do not resurrect a queue, stream, tool, attachment or action. */
  remember(chat: ChatViewState): void {
    const entry = this.windows.get(chat.sessionId);
    if (!entry) return;
    const preview = createEmptyChatState(chat.sessionId);
    let remaining = MAX_PREVIEW_CHARS;
    for (let i = chat.items.length - 1; i >= 0 && preview.items.length < 300; i--) {
      const item = chat.items[i]!;
      if (item.kind !== "user" && item.kind !== "assistant") continue;
      if ((remaining -= item.text.length) < 0) break;
      const { kind, id, seq, time, text, truncated } = item;
      preview.items.push({ kind, id, seq, time, text, truncated });
    }
    if (preview.items.length) {
      preview.items.reverse();
      entry.preview = preview;
    }
  }
}
