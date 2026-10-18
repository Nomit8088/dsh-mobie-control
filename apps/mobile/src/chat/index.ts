/**
 * Chat reducer public entry point (feature S29, docs/protocol.md §6.2.1).
 *
 * The UI/store is injected with `createChatReducer(sessionId)` (Lead
 * integration convention); it may also use the exported selectors below to
 * decide whether the transient assistant bubble should render. All durable
 * folding details live in `./reducer.ts`; defensive payload parsing lives in
 * `./parse.ts`.
 */
export {
  CHAT_RESYNC_REASONS,
  createChatReducer,
  createEmptyChatState,
  isStreamingVisible,
  streamingDisplayReasoning,
  streamingDisplayText,
} from "./reducer.ts";
export type { ChatEventMeta, ChatResyncReason } from "./reducer.ts";
export {
  TRUNCATION_MARKER,
  extractChunkDelta,
  extractUserText,
  extractAssistantText,
  extractToolCall,
  extractToolResult,
  expandAssistantStreamRecords,
  assistantStreamText,
  isCompactCheckpointMessage,
} from "./parse.ts";
