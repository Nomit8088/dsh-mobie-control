import {
  CONVERSATION_EXPORT_MAX_BYTES, CONVERSATION_EXPORT_MAX_MESSAGES, CONVERSATION_EXPORT_SCHEMA_VERSION,
  type ConversationExportAvailability, type ConversationExportInput, type ConversationExportPreview,
  type ConversationExportRuntime, type ConversationExportRuntimeOptions,
} from "../contracts/conversation-export.ts";
import { own, utf8Bytes } from "../diagnostics/sanitize.ts";
import { messageText } from "./message-quote.ts";

const HEADER = "# 会话文字消息\n\n仅包含当前已加载的持久用户与助手正文，不代表完整会话。\n不包含流式内容、思考、工具、审批、附件及宿主元信息；正文可能含敏感信息，请核对后选择保存位置。\n";

/** Deterministic projection. Never fetches history or reads identifiers, raw events or projections. */
export function conversationExportPreview(input: ConversationExportInput): ConversationExportPreview {
  const parts = [HEADER, input.hasMore ? "\n还有未加载的更早历史，本文件未包含这些消息。\n" : ""];
  let bytes = utf8Bytes(parts.join("")), messageCount = 0, truncatedMessageCount = 0;
  for (const item of input.items) {
    const message = messageText(item);
    if (!message) continue;
    if (++messageCount > CONVERSATION_EXPORT_MAX_MESSAGES) return Object.freeze({ status: "limit_exceeded", limit: "messages" });
    // Bound work before constructing a second copy of a very large message.
    if (message.text.length > CONVERSATION_EXPORT_MAX_BYTES) return Object.freeze({ status: "limit_exceeded", limit: "bytes" });
    const text = message.text.replace(/\r\n?/g, "\n");
    const block = `\n## ${message.kind === "user" ? "用户" : "助手"}\n\n${message.truncated ? "（此条已加载正文已截断，以下不是完整消息。）\n\n" : ""}${text}\n`;
    bytes += utf8Bytes(block);
    if (bytes > CONVERSATION_EXPORT_MAX_BYTES) return Object.freeze({ status: "limit_exceeded", limit: "bytes" });
    if (message.truncated) truncatedMessageCount++;
    parts.push(block);
  }
  if (!messageCount) return Object.freeze({ status: "empty" });
  return Object.freeze({ status: "ready", markdown: parts.join(""), summary: Object.freeze({
    bytes, messageCount, truncatedMessageCount, hasMore: input.hasMore === true,
  }) });
}

/** User-reviewed snapshot with a single-use save capability; this runtime has no store or network dependency. */
export function createConversationExportRuntime(options: ConversationExportRuntimeOptions = {}): ConversationExportRuntime {
  let disposed = false, exporting = false;
  let approved: ConversationExportPreview | undefined;
  let preparing: Promise<unknown> | undefined;
  const timeoutMs = Math.max(1, Math.min(5000, options.prepareTimeoutMs ?? 1200));
  async function availability(): Promise<ConversationExportAvailability> {
    if (disposed || !options.native) return { supported: false, reason: "unavailable" };
    if (!preparing) {
      const operation = Promise.resolve().then(() => options.native!.prepare());
      preparing = operation;
      void operation.then(() => { if (preparing === operation) preparing = undefined; }, () => { if (preparing === operation) preparing = undefined; });
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        preparing.then(value => ({ kind: "value" as const, value }), () => ({ kind: "error" as const })),
        new Promise<{ kind: "timeout" }>(resolve => { timer = setTimeout(() => resolve({ kind: "timeout" }), timeoutMs); }),
      ]);
      if (disposed) return { supported: false, reason: "unavailable" };
      if (result.kind !== "value") return { supported: false, reason: result.kind };
      const supported = own(result.value, "supported") === true && own(result.value, "schemaVersion") === CONVERSATION_EXPORT_SCHEMA_VERSION &&
        typeof own(result.value, "maxBytes") === "number" && (own(result.value, "maxBytes") as number) >= CONVERSATION_EXPORT_MAX_BYTES;
      return { supported, reason: supported ? "ready" : "unavailable" };
    } finally { if (timer !== undefined) clearTimeout(timer); }
  }
  return {
    collect(input) {
      const preview = conversationExportPreview(input);
      approved = !disposed && preview.status === "ready" ? preview : undefined;
      return preview;
    },
    availability,
    async export(preview) {
      if (disposed || !options.native) return { status: "unavailable" };
      if (preview !== approved || preview.status !== "ready" || exporting) return { status: "error" };
      exporting = true;
      try {
        if (!(await availability()).supported || disposed) return { status: "unavailable" };
        // A newer preview replaces the previous approval even while prepare is in flight.
        if (approved !== preview) return { status: "error" };
        approved = undefined;
        const result = await options.native.export(preview.markdown);
        if (disposed) return { status: "cancelled" };
        const status = own(result, "status");
        return { status: status === "saved" || status === "cancelled" || status === "unavailable" ? status : "error" };
      } catch { return { status: "error" }; }
      finally { exporting = false; }
    },
    dispose() { disposed = true; approved = undefined; },
  };
}
