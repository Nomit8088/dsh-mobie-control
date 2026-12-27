import type { BotMemoryItem } from "@dsh-mobile/protocol";
import type { BotGroupStore } from "../group-store.ts";
import type { BotSpaceMemory } from "../space-memory.ts";
import type { ThreadHistorySearchHit } from "../thread-store.ts";
import type { ThreadMessageSnapshot } from "./thread-compactor.ts";
import type { GroupExecutionContext } from "./types.ts";
export interface ContextAccess {
    readonly memory: (item: BotMemoryItem) => boolean;
    readonly history: (hit: ThreadHistorySearchHit) => boolean;
}
/** Rebuild from the current authorized topic. The text-only index does not record tool dependencies. */
export declare function createContextAccess(messages: readonly (ThreadMessageSnapshot & {
    readonly content: unknown;
    readonly external?: boolean;
})[], threadId: string, scopedMemory?: {
    memory: BotSpaceMemory;
    accountId: string;
}, historyScope?: string): ContextAccess;
export declare function projectGroupContext(group: GroupExecutionContext, store: BotGroupStore): GroupExecutionContext;
