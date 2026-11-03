import type { ChatViewState } from "./chat.ts";

export const CONVERSATION_EXPORT_SCHEMA_VERSION = 1 as const;
export const CONVERSATION_EXPORT_MAX_BYTES = 512 * 1024;
export const CONVERSATION_EXPORT_MAX_MESSAGES = 1000;
/** No history fetch, session metadata, attachments, projections or transient streaming input. */
export type ConversationExportInput = Pick<ChatViewState, "items" | "hasMore">;
export interface ConversationExportSummary {
  readonly bytes: number;
  readonly messageCount: number;
  readonly truncatedMessageCount: number;
  readonly hasMore: boolean;
}
export type ConversationExportPreview =
  | { readonly status: "ready"; readonly markdown: string; readonly summary: ConversationExportSummary }
  | { readonly status: "empty" }
  | { readonly status: "limit_exceeded"; readonly limit: "bytes" | "messages" };
export interface ConversationExportAvailability {
  supported: boolean;
  reason: "ready" | "unavailable" | "timeout" | "error";
}
export interface ConversationExportResult { status: "saved" | "cancelled" | "unavailable" | "error"; }
export interface ConversationExportNativeBridge {
  prepare(): Promise<unknown>;
  /** User-paced system save. No path, URI, upload or persistent resource grant. */
  export(markdown: string): Promise<unknown>;
}
export interface ConversationExportRuntime {
  collect(input: ConversationExportInput): ConversationExportPreview;
  availability(): Promise<ConversationExportAvailability>;
  /** Only this instance's latest ready preview can be saved, once per preview. */
  export(preview: ConversationExportPreview): Promise<ConversationExportResult>;
  dispose(): void;
}
export interface ConversationExportRuntimeOptions {
  native?: ConversationExportNativeBridge;
  prepareTimeoutMs?: number;
}
