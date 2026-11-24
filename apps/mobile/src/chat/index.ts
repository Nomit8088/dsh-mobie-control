/**
 * Chat reducer public entry point (feature S29, docs/shared/protocol.md §6.2.1).
 *
 * The UI/store is injected with `createChatReducer(sessionId)` (Lead
 * integration convention); it may also use the exported selectors below to
 * decide whether the transient assistant bubble should render, plus
 * `buildChatRows(state, pendingCards)` for a fresh projection, or a scoped
 * `ChatRowsCache` to retain history rows through streaming updates, and
 * `chatTurnActive(state)` to tell whether a round is still live.
 * This module is the single public exit for chat consumers: screens must not
 * reach into `./reducer.ts`. All durable folding details live in
 * `./reducer.ts`; defensive payload parsing lives in `./parse.ts`.
 */
export { ChatRowsCache } from "./rows-cache.ts";
export {
  CHAT_RESYNC_REASONS,
  buildChatRows,
  chatTurnActive,
  createChatReducer,
  createEmptyChatState,
  findCompactionCommand,
  isStreamingVisible,
  streamingDisplayReasoning,
  streamingDisplayText,
} from "./reducer.ts";
export type {
  ChatEventMeta,
  ChatResyncReason,
  ChatRowModel,
  ChatRowPendingCard,
} from "./reducer.ts";
export {
  TRUNCATION_MARKER,
  extractChunkDelta,
  extractUserText,
  extractUserAttachments,
  extractAssistantText,
  extractToolCall,
  extractToolResult,
  expandAssistantStreamRecords,
  assistantStreamText,
  isCompactCheckpointMessage,
} from "./parse.ts";
export {
  composeQueueRows,
  parseInboxProjection,
  parseSessionQueue,
  queueEmptyExplanation,
  queueStripSummary,
  queueTargetLabel,
  reconcilePendingQueue,
} from "./queue.ts";
export type {
  QueuedMessageView,
  QueueTarget,
  SessionQueueView,
} from "./queue.ts";
