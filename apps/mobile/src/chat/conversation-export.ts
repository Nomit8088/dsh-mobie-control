import {
  CONVERSATION_EXPORT_MAX_BYTES,
  CONVERSATION_EXPORT_MAX_MESSAGES,
  type ConversationExportInput,
  type ConversationExportPreview,
} from "../contracts/conversation-export.ts";

/** Current transcript only. No history fetch, attachments, or streaming draft. */
export function renderConversationMarkdown(input: ConversationExportInput): ConversationExportPreview {
  const messages = input.items
    .filter((item) => item.kind === "user" || item.kind === "assistant")
    .slice()
    .sort((left, right) => left.seq - right.seq);
  if (messages.length === 0) return { status: "empty" };
  if (messages.length > CONVERSATION_EXPORT_MAX_MESSAGES) return { status: "limit_exceeded", limit: "messages" };
  const lines = ["# 会话导出", ""];
  for (const item of messages) {
    lines.push(item.kind === "user" ? "## 你" : "## 助手", "", item.text, "");
  }
  const markdown = lines.join("\n");
  const bytes = new TextEncoder().encode(markdown).length;
  if (bytes > CONVERSATION_EXPORT_MAX_BYTES) return { status: "limit_exceeded", limit: "bytes" };
  const truncatedMessageCount = messages.filter((item) => item.truncated === true).length;
  return {
    status: "ready",
    markdown,
    summary: { bytes, messageCount: messages.length, truncatedMessageCount, hasMore: input.hasMore },
  };
}
