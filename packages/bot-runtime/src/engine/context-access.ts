import type { BotGroupMessage, BotMemoryItem } from "@dsh-mobile/protocol";
import type { BotGroupStore } from "../group-store.ts";
import type { BotSpaceMemory } from "../space-memory.ts";
import type { ThreadHistorySearchHit } from "../thread-store.ts";
import type { ThreadMessageSnapshot } from "./thread-compactor.ts";
import type { GroupExecutionContext } from "./types.ts";

export interface ContextAccess {
  readonly memory: (item: BotMemoryItem) => boolean;
  readonly history: (hit: ThreadHistorySearchHit) => boolean;
}

function memoryVersion(item: BotMemoryItem) {
  return JSON.stringify([item.scope, item.botId, item.memoryId, item.updatedAt, item.category, item.content, item.key, item.tags]);
}

/** Rebuild from the current authorized topic. The text-only index does not record tool dependencies. */
export function createContextAccess(
  messages: readonly (ThreadMessageSnapshot & { readonly content: unknown; readonly external?: boolean })[],
  threadId: string,
  scopedMemory?: { memory: BotSpaceMemory; accountId: string },
  historyScope?: string,
): ContextAccess {
  const answers = new Map<string, string>();
  const writes = new Set<string>();
  let external = true;
  let usedTool = false;
  let ownerTextOnly: string | undefined;
  for (const message of messages) {
    if (message.role === "user") {
      // A follow-up may quote a prior tool answer even if it never calls a tool itself.
      const meta = (message.content as { metadata?: Record<string, unknown> } | undefined)?.metadata;
      ownerTextOnly = meta?.botToolContext === true && (!historyScope || meta.botHistoryScope !== historyScope) ? message.text : undefined;
      external = usedTool = false;
      continue;
    }
    if (message.role !== "assistant" || !message.content || message.external) external = true;
    if (external) continue;
    const content = message.content as { parts?: unknown; toolInvocations?: unknown };
    const parts = Array.isArray(content) ? content : content.parts;
    const invocations = Array.isArray(parts) ? parts.filter(part => part?.type === "tool-invocation") : [];
    // A completed direct memory write can establish its own provenance. Never trust a write
    // after reading a connector, another tool or an earlier unverified memory.
    if (Array.isArray(parts) && parts.some(part => part?.type?.startsWith?.("tool-") && part.type !== "tool-invocation")) external = true;
    if (content.toolInvocations && !invocations.length) external = true;
    for (const part of invocations) {
      usedTool = true;
      const call = part.toolInvocation;
      if (!call || !["bot_memory_save", "bot_memory_update"].includes(call.toolName) || call.state !== "result" || call.isError) {
        external = true;
        continue;
      }
      const result = call.result;
      if (!external && (result?.saved === true || result?.updated === true) && result.item?.source === "tool") {
        if (ownerTextOnly !== undefined) {
          const { content, key, tags } = result.item;
          if (!Array.isArray(tags) || ![content, ...(key ? [key] : []), ...tags].every(s => typeof s === "string" && ownerTextOnly!.includes(s))) continue;
        }
        writes.add(memoryVersion(result.item));
      }
    }
    if (!external && !usedTool && ownerTextOnly === undefined) answers.set(message.id, message.text.trim());
  }
  return {
    history: hit => hit.role === "user" || (hit.role === "assistant" && hit.threadId === threadId && answers.get(hit.messageId) === hit.content),
    memory: item => {
      if (item.scope === "account" && scopedMemory) return !!scopedMemory.memory.evidence(scopedMemory.accountId, item.memoryId);
      // Explicit edits and the deterministic post-turn extractor both originate from the owner.
      return item.source === "explicit" || item.source === "auto" || (item.source === "tool" && writes.has(memoryVersion(item)));
    },
  };
}

function hasExternalSource(message: BotGroupMessage) {
  const metadata = message.metadata;
  return !!metadata?.dshDispatches?.length || !!metadata?.sources?.some(source => source.kind !== "web");
}

export function projectGroupContext(group: GroupExecutionContext, store: BotGroupStore): GroupExecutionContext {
  const { groupId } = group;
  const blocked = new Set<string>();
  const messages = group.messages.filter(message => {
    if (message.groupId !== groupId) return false;
    if (message.senderKind === "account") return true;
    // GroupOrchestrator deliberately strips metadata before forwarding the hot window.
    const original = store.getMessage(groupId, message.messageId);
    if (hasExternalSource(message) || (original && hasExternalSource(original)) ||
        (group.visibilityMode === "single_account" && message.turnId && !store.isPlainReply(message.messageId)) ||
        (message.chainId && blocked.has(message.chainId)) || (message.replyToMessageId && blocked.has(message.replyToMessageId))) {
      if (message.chainId) blocked.add(message.chainId);
      blocked.add(message.messageId);
      return false;
    }
    return true;
  });
  // A single-account summary may mix private tool results with plain text and has no source IDs.
  const summary = group.visibilityMode === "multi_account" && !blocked.size ? group.summary : undefined;
  return { ...group, messages, summary };
}
