import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { BOT_THREAD_MAX_TITLE, type BotThreadSuggestion } from "@dsh-mobile/protocol";
import { deriveThreadTitle } from "../thread-titles.ts";
import type { BotToolMap } from "./registry.ts";

/** The thread needs at least this many earlier messages before a topic-switch suggestion. */
export const BOT_THREAD_SUGGEST_MIN_PRIOR_MESSAGES = 6;
/** At most one suggestion per thread within this many messages. */
export const BOT_THREAD_SUGGEST_MIN_SPACING_MESSAGES = 20;

export const THREAD_SUGGEST_GUIDANCE =
  "Topic threads: this chat keeps separate topic threads. Only when the user's latest request is clearly unrelated " +
  "to this thread's ongoing work, you may call `bot_thread_suggest_new` once with a short title for a new topic " +
  "(about 16 CJK characters or 28 Latin characters). Use it sparingly: never for follow-ups, refinements, small " +
  "tangents, or when unsure. It only shows the user an optional button; still answer the request fully in this same " +
  "reply, and do not ask the user to switch.";

/**
 * Whether the current thread may receive a suggestion this turn. `priorMessages` counts the thread's
 * indexed messages before this turn; `lastMark` is the count recorded at the previous suggestion.
 */
export function isThreadSuggestionEligible(priorMessages: number, lastMark: number | null): boolean {
  if (priorMessages < BOT_THREAD_SUGGEST_MIN_PRIOR_MESSAGES) return false;
  return lastMark === null || lastMark > priorMessages || priorMessages - lastMark >= BOT_THREAD_SUGGEST_MIN_SPACING_MESSAGES;
}

export interface ThreadSuggestionCollector {
  readonly snapshot: () => BotThreadSuggestion | null;
}

/**
 * `bot_thread_suggest_new` records at most one suggestion per turn. It has no side effects: the runtime
 * attaches the suggestion to the completed reply and the user decides whether to open the new thread.
 */
export function createThreadSuggestTool(assertAccess?: () => void): {
  readonly tools: BotToolMap;
  readonly collector: ThreadSuggestionCollector;
} {
  let suggestion: BotThreadSuggestion | null = null;
  const tools: BotToolMap = {
    bot_thread_suggest_new: createTool({
      id: "bot_thread_suggest_new",
      description:
        "Suggest continuing the user's latest, clearly unrelated request in a new topic thread. " +
        "Shows an optional button under your reply; it does not create a thread or change your reply. At most once per turn.",
      inputSchema: z.object({
        title: z.string().min(1).max(BOT_THREAD_MAX_TITLE),
      }),
      requireApproval: false,
      execute: async input => {
        assertAccess?.();
        if (suggestion) return { accepted: false, reason: "already_suggested_this_turn" };
        const title = deriveThreadTitle(input.title);
        if (!title) return { accepted: false, reason: "invalid_title" };
        suggestion = { title };
        return { accepted: true, title, note: "Answer the user's request normally in this reply." };
      },
    }),
  };
  return { tools, collector: { snapshot: () => suggestion } };
}
