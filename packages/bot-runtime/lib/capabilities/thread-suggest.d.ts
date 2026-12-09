import { type BotThreadSuggestion } from "@dsh-mobile/protocol";
import type { BotToolMap } from "./registry.ts";
/** The thread needs at least this many earlier messages before a topic-switch suggestion. */
export declare const BOT_THREAD_SUGGEST_MIN_PRIOR_MESSAGES = 6;
/** At most one suggestion per thread within this many messages. */
export declare const BOT_THREAD_SUGGEST_MIN_SPACING_MESSAGES = 20;
export declare const THREAD_SUGGEST_GUIDANCE: string;
/**
 * Whether the current thread may receive a suggestion this turn. `priorMessages` counts the thread's
 * indexed messages before this turn; `lastMark` is the count recorded at the previous suggestion.
 */
export declare function isThreadSuggestionEligible(priorMessages: number, lastMark: number | null): boolean;
export interface ThreadSuggestionCollector {
    readonly snapshot: () => BotThreadSuggestion | null;
}
/**
 * `bot_thread_suggest_new` records at most one suggestion per turn. It has no side effects: the runtime
 * attaches the suggestion to the completed reply and the user decides whether to open the new thread.
 */
export declare function createThreadSuggestTool(assertAccess?: () => void): {
    readonly tools: BotToolMap;
    readonly collector: ThreadSuggestionCollector;
};
