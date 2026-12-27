/**
 * Defensive parsers for raw DSH durable events and assistant-stream payloads.
 *
 * The bridge forwards raw events without DTO-izing them (docs/shared/protocol.md
 * §6.2/§6.2.1), so the reducer must read shapes that are only partly covered by
 * the wire contract. Field shapes below were verified against the shipped DSH
 * 0.2.1-rc.2 packages (docs/shared/implementation-facts.md §B5/§C1/§C2):
 *
 * - `user/message` data is a full `UserMessage` (`{role, id, content, source}`);
 *   `content` is an array of blocks (`{type:'text',text}`, `{type:'reasoning'}`
 *   live-only, `image`, `file`, `tool-call`, ...). Compaction summaries arrive
 *   as a replacement `user/message` whose `source.kind === 'compact-checkpoint'`
 *   (dsh-compaction-basic `commitCompactionBody`).
 * - `assistant/message` data is `{turn, step, message, stream, usage?,
 *   interrupted?}` with `message.content` blocks; `interrupted:true` marks a
 *   delivered prefix cut by a cancel (docs/shared/protocol.md §6.4).
 * - `tool/call` data is `{turn, step, callId, name, arguments}` (raw JSON text);
 *   `tool/result` data is `{turn, step, message:{role:'tool', toolCallId,
 *   isError?, content}, error?:{name,code,reason?}, meta?}`. Pair by callId.
 * - `surfaceOp` is `'append'` or `{op:'replace', startSeq, endSeq}`; a
 *   replacement node's `sourceEventSeqs` contains every shadowed surface node
 *   (dsh-session types `SurfaceOp`, compaction `commitCompactionBody`).
 * - assistant stream `chunk` payloads are raw LLM `StreamChunk`s:
 *   `{type:'text-delta',index,text}`, `{type:'reasoning-delta',...}`,
 *   `{type:'tool-call-delta',...}`, `{type:'block-start'|'block-end'|'usage'|
 *   'finish',...}` (dsh-llm types). `snapshot.assistantStream.activeAttempt.stream`
 *   is a compact `AssistantStreamRecord[]` whose text/reasoning/tool-call runs
 *   are expanded here (`expandAssistantStreamRecords`).
 *
 * Every parser returns an empty/generic value for malformed input instead of
 * throwing: a bad event must never crash the chat screen (protocol §6.2.1).
 */
import type { RawSessionEvent } from "@dsh-mobile/protocol";
import type { ChatAttachmentView, ChatDeliverableView } from "../contracts/chat.ts";
import { parsePluginView } from "./plugin-view.ts";

/**
 * Suffix the P1 bridge appends to capped string leaves
 * (`packages/dsh-mobile-bridge/src/sessions.ts` `truncateEventLeaves`).
 * Kept in sync manually; used only as a defensive display hint.
 */
export const TRUNCATION_MARKER = "…[truncated]";

/** Event types this reducer intentionally consumes but never renders. */
const SILENT_EVENT_TYPES: ReadonlySet<string> = new Set([
  "system/message",
  "developer/message",
  "request/header",
  "request/context",
  "compaction/start",
  "compaction/summary",
  "compaction/end",
  "compaction/prune",
  "assistant/attempt",
  "turn/start",
  "turn/end",
  "step/start",
  "step/end",

  "llm/retry",
  "llm/retry-started",
  "agent/inbox/spliced",
  "agent-preset/selected",
  "approval/asked",
  "approval/decided",
  "approval/policy",
  "feedback/message-delete",
  "feedback/message-put",
  "feedback/record",
  "goal/change",
  "hook/invoked",
  "hook/result",
  "image/offload",
  "job/registered",
  "job/settled",
  "model/selection",
  "permission/preset",
  "plan/mode",
  "sandbox/mode",
  "schedule/change",
  "session-log-deepseek/delivery-accepted",
  "session/end-seed",
  "session/title",
  "session/title-llm-request",
  "subagent/catalog",
  "subagent/descriptor",
  "subagent/model-selection-policy",
  "team/member",
  "team/message/delivered",
  "team/message/queued",
  "team/mode",
  "team/task",
  "todo/write",
  "tool-workflow/agent-end",
  "tool-workflow/agent-start",
  "tool-workflow/run-end",
  "tool-workflow/run-start",
  "tool/ptc-dispatch",
  "tool/ptc-dispatch-start",
  "web/deepseek-search-llm-request",
  "working-directory/change",
  "workspace/changes",
]);

export type RecordLike = Record<string, unknown>;

export function asRecord(value: unknown): RecordLike | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as RecordLike)
    : undefined;
}

export function asArray(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? (value as unknown[]) : undefined;
}

/** Safe non-negative integer, otherwise undefined. */
export function asNonNegativeInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** Safe finite timestamp, otherwise undefined. */
export function asTime(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** Whether a durable event type is known log-only/consumed metadata. */
export function isSilentEventType(type: string): boolean {
  // Experimental plugin records are out-of-repo metadata; never chat rows.
  if (type.startsWith("plugin:")) return true;
  return SILENT_EVENT_TYPES.has(type);
}

export type SurfaceOpInfo =
  | { kind: "append" }
  | { kind: "replace"; startSeq: number; endSeq: number }
  | { kind: "unknown" };

/** Parse `surfaceOp` defensively (docs/shared/protocol.md §6.2.1, §C1). */
export function parseSurfaceOp(value: unknown): SurfaceOpInfo {
  if (value === "append") return { kind: "append" };
  const record = asRecord(value);
  if (record === undefined || record.op !== "replace") return { kind: "unknown" };
  const startSeq = asNonNegativeInt(record.startSeq);
  const endSeq = asNonNegativeInt(record.endSeq);
  if (startSeq === undefined || endSeq === undefined) return { kind: "unknown" };
  return { kind: "replace", startSeq, endSeq };
}

/** Numeric `sourceEventSeqs`, ignoring malformed members. */
export function readSourceEventSeqs(event: RawSessionEvent): number[] {
  const raw = asArray(event.sourceEventSeqs);
  if (raw === undefined) return [];
  const seqs: number[] = [];
  for (const value of raw) {
    const seq = asNonNegativeInt(value);
    if (seq !== undefined) seqs.push(seq);
  }
  return seqs;
}

/**
 * Frame-level truncation flags: the client passes `EventFrame.truncated` through
 * the second `applyEvent` argument, and this also tolerates the same markers on
 * the event object for clients that only forward `RawSessionEvent`
 * (docs/shared/protocol.md §6.2: `truncated` lives on the event *frame*).
 */
export function hasTruncationFlag(event: RawSessionEvent, truncated?: boolean): boolean {
  if (truncated === true) return true;
  if (event.truncated === true) return true;
  if (event.__truncated === true) return true;
  return asNonNegativeInt(event.originalBytes) !== undefined;
}

/** True when a visible string carries the bridge's long-leaf truncation hint. */
export function hasTruncationMarker(text: string | undefined): boolean {
  return typeof text === "string" && text.includes(TRUNCATION_MARKER);
}

/** Trailing path segment; the host may be Windows, so both separators count. */
export function presentedBasename(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut === -1 ? path : path.slice(cut + 1);
}

/** Lowercased extension without the dot; "" for none/leading-dot names. UI hint only. */
export function presentedExt(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

/**
 * Extract deliverable file views from one `deliverables/presented` payload
 * (protocol §5.11). Validation mirrors the official Web client
 * (`isPresentedData`/`isPresentedFile` in dsh-client-ui-deliverables): a
 * malformed payload yields an empty array instead of a throw — a bad event must
 * never crash the chat screen (protocol §6.2.1).
 */
export function extractPresentedFiles(data: unknown, seq: number): ChatDeliverableView[] {
  const record = asRecord(data);
  if (record === undefined) return [];
  const turn = record.turn;
  if (typeof turn !== "number" || !Number.isSafeInteger(turn) || turn < 1) return [];
  const callId = asString(record.callId);
  if (callId === undefined || callId.length === 0) return [];
  const files = asArray(record.files);
  if (files === undefined) return [];
  const views: ChatDeliverableView[] = [];
  files.forEach((file, index) => {
    const entry = asRecord(file);
    if (entry === undefined) return;
    const path = asString(entry.path);
    if (path === undefined || path.trim().length === 0) return;
    const description = asString(entry.description);
    if (entry.description !== undefined && description === undefined) return;
    const name = presentedBasename(path);
    views.push({
      seq,
      index,
      path,
      name,
      ext: presentedExt(name),
      ...(description === undefined ? {} : { description }),
    });
  });
  return views;
}

/**
 * Join the visible text of typed content blocks.
 * Reasoning/tool-call/attachment blocks are ignored: the P2 display contract
 * only carries `text` on durable chat rows (contracts/chat.ts).
 */
export function textOfContent(content: unknown): string {
  if (typeof content === "string") return content;
  const blocks = asArray(content);
  if (blocks === undefined) return "";
  const parts: string[] = [];
  for (const block of blocks) {
    if (typeof block === "string") {
      parts.push(block);
      continue;
    }
    const record = asRecord(block);
    if (record === undefined) continue;
    if (record.type === "text") {
      const text = asString(record.text);
      if (text !== undefined) parts.push(text);
    }
  }
  return parts.join("");
}

function messageLikeData(data: unknown): RecordLike | undefined {
  const record = asRecord(data);
  if (record === undefined) return undefined;
  return asRecord(record.message) ?? record;
}

/** Text of a `user/message` data payload (defensive about wrapper shape). */
export function extractUserText(data: unknown): string {
  const message = messageLikeData(data);
  if (message === undefined) return "";
  return textOfContent(message.content);
}

/**
 * Attachment metadata of a durable `user/message` (protocol §5.10).
 *
 * DSH stores admitted image/file parts as `{type:'image'|'file', attachment}`
 * references. The phone retains the opaque durable identity for optional image
 * reads; event-supplied URLs, paths and inline bytes never become image sources.
 */
export function extractUserAttachments(data: unknown): ChatAttachmentView[] {
  const message = messageLikeData(data);
  const blocks = message === undefined ? undefined : asArray(message.content);
  if (blocks === undefined) return [];
  const attachments: ChatAttachmentView[] = [];
  for (const block of blocks) {
    const record = asRecord(block);
    if (record === undefined) continue;
    const kind = record.type === "image" ? "image" : record.type === "file" ? "file" : undefined;
    if (kind === undefined) continue;
    const attachment = asRecord(record.attachment);
    if (attachment === undefined) continue;
    const name = asString(attachment.name) ?? (kind === "image" ? "图片" : "文件");
    const durableId = asString(attachment.attachmentId);
    const attachmentId = durableId !== undefined && /^sha256:[a-f0-9]{64}$/.test(durableId) ? durableId : undefined;
    const mediaType = asString(attachment.mediaType);
    const bytes = asNonNegativeInt(attachment.bytes);
    const width = asNonNegativeInt(attachment.width);
    const height = asNonNegativeInt(attachment.height);
    attachments.push({
      kind,
      name,
      ...(attachmentId === undefined ? {} : { attachmentId }),
      ...(mediaType === undefined ? {} : { mediaType }),
      ...(bytes === undefined ? {} : { bytes }),
      ...(width === undefined ? {} : { width }),
      ...(height === undefined ? {} : { height }),
    });
  }
  return attachments;
}

/** Text of an `assistant/message` data payload, falling back to its stream. */
export function extractAssistantText(data: unknown): string {
  const record = asRecord(data);
  const message = messageLikeData(data);
  const contentText = message === undefined ? "" : textOfContent(message.content);
  if (contentText !== "") return contentText;
  const stream = record === undefined ? undefined : record.stream;
  return assistantStreamText(stream);
}

/** True for the compaction replacement `user/message` (dsh-compaction). */
export function isCompactCheckpointMessage(data: unknown): boolean {
  const message = messageLikeData(data);
  const source = message === undefined ? undefined : asRecord(message.source);
  return source !== undefined && source.kind === "compact-checkpoint";
}

/**
 * Durable `user/message` source kinds that are a human utterance (the queued
 * prompt, a steer, or the `continued`-question reply) and therefore belong in
 * the chat transcript. Every other kind (`agent-instructions`,
 * `runtime-context`, `skill-catalog`, `time-context`, `session-reference`,
 * `cron`, …) is model-visible context, not a chat message: docs/shared/protocol.md
 * §6.2.1 rule 6 requires the reducer to never present model context as chat.
 */
const HUMAN_USER_SOURCE_KINDS: ReadonlySet<string> = new Set(["user", "user-question-reply"]);

/** Whether a `user/message` row is human-authored (should be rendered). */
export function isHumanUserMessage(data: unknown): boolean {
  const message = messageLikeData(data);
  const source = message === undefined ? undefined : asRecord(message.source);
  const kind = source === undefined ? undefined : asString(source.kind);
  return kind !== undefined && HUMAN_USER_SOURCE_KINDS.has(kind);
}

export interface ToolCallInfo {
  callId: string;
  toolName: string;
  argsText?: string;
}

/** Parse a `tool/call` data payload (docs/shared/implementation-facts.md §C1). */
export function extractToolCall(data: unknown): ToolCallInfo {
  const record = asRecord(data) ?? {};
  const message = asRecord(record.message);
  const source = message === undefined ? asRecord(record.source) : asRecord(message.source);
  const callId =
    asString(record.callId) ??
    asString(source?.callId) ??
    asString(message?.toolCallId) ??
    "";
  const toolName = asString(record.name) ?? asString(record.toolName) ?? "";
  const rawArguments = record.arguments;
  let argsText: string | undefined;
  if (typeof rawArguments === "string") {
    argsText = rawArguments;
  } else if (rawArguments !== undefined) {
    argsText = safeJson(rawArguments);
  } else if (record.input !== undefined) {
    argsText = safeJson(record.input);
  }
  return { callId, toolName, ...(argsText === undefined ? {} : { argsText }) };
}

export interface ToolResultInfo {
  callId: string;
  resultText: string;
  isError: boolean;
  view?: import("./plugin-view.ts").PluginView;
}

/** Parse a `tool/result` data payload and pair it with its callId. */
export function extractToolResult(data: unknown): ToolResultInfo {
  const record = asRecord(data) ?? {};
  const message = asRecord(record.message) ?? record;
  const source = asRecord(message.source);
  const callId =
    asString(message.toolCallId) ??
    asString(source?.callId) ??
    asString(record.callId) ??
    "";
  const error = asRecord(record.error);
  const isError = message.isError === true || record.isError === true || error !== undefined;
  let resultText = textOfContent(message.content);
  if (resultText === "") {
    const reason = error === undefined ? undefined : asString(error.reason);
    const code = error === undefined ? undefined : asString(error.code);
    const name = error === undefined ? undefined : asString(error.name);
    resultText = reason ?? code ?? name ?? "";
  }
  const view = parsePluginView(data);
  return { callId, resultText, isError, ...(view === undefined ? {} : { view }) };
}

/** Safe JSON.stringify that never throws (cycles / BigInt). */
export function safeJson(value: unknown): string {
  try {
    const json = JSON.stringify(value);
    return typeof json === "string" ? json : "";
  } catch {
    return "";
  }
}

export interface ChunkDelta {
  text?: string;
  reasoning?: string;
  /** Text carried by a completed block; only used when no delta preceded it. */
  blockEndText?: string;
  /** Block index of `blockEndText`, for delta de-duplication. */
  blockEndIndex?: number;
}

/**
 * Parse one live assistant `chunk` (raw LLM `StreamChunk`).
 * Unknown shapes return an empty delta so a newer harness cannot crash the app.
 */
export function extractChunkDelta(chunk: unknown): ChunkDelta {
  if (typeof chunk === "string") return { text: chunk };
  const record = asRecord(chunk);
  if (record === undefined) return {};
  const type = record.type;
  if (type === "text-delta") {
    const text = asString(record.text) ?? asString(record.delta) ?? "";
    return text === "" ? {} : { text };
  }
  if (type === "reasoning-delta") {
    const text = asString(record.text) ?? asString(record.delta) ?? "";
    return text === "" ? {} : { reasoning: text };
  }
  if (type === "block-end") {
    const block = asRecord(record.block);
    if (block !== undefined && block.type === "text") {
      const text = asString(block.text) ?? "";
      const index = asNonNegativeInt(record.index);
      return text === "" ? {} : { blockEndText: text, ...(index === undefined ? {} : { blockEndIndex: index }) };
    }
    return {};
  }
  if (type === "text") {
    const text = asString(record.text) ?? "";
    return text === "" ? {} : { text };
  }
  return {};
}

/** Accumulated text/reasoning of one attempt plus delta dedupe bookkeeping. */
export interface TextBuffers {
  text: string;
  reasoning: string;
  textDeltaIndexes: Set<number>;
  reasoningDeltaIndexes: Set<number>;
}

export function createTextBuffers(): TextBuffers {
  return { text: "", reasoning: "", textDeltaIndexes: new Set(), reasoningDeltaIndexes: new Set() };
}

/** Append one chunk to buffers, de-duplicating `block-end` text after deltas. */
export function applyChunkToBuffers(buffers: TextBuffers, chunk: unknown): ChunkDelta {
  const delta = extractChunkDelta(chunk);
  if (delta.text !== undefined) {
    buffers.text += delta.text;
  }
  if (delta.reasoning !== undefined) {
    buffers.reasoning += delta.reasoning;
  }
  if (delta.blockEndText !== undefined) {
    const index = delta.blockEndIndex ?? -1;
    const seen = index >= 0 ? buffers.textDeltaIndexes.has(index) : false;
    if (!seen) buffers.text += delta.blockEndText;
  }
  const record = asRecord(chunk);
  if (record !== undefined) {
    const type = record.type;
    const index = asNonNegativeInt(record.index);
    if (index !== undefined) {
      if (type === "text-delta") buffers.textDeltaIndexes.add(index);
      if (type === "reasoning-delta") buffers.reasoningDeltaIndexes.add(index);
    }
  }
  return delta;
}

/**
 * Expand compact `AssistantStreamRecord[]` (snapshot baseline) to raw chunks.
 * Mirrors `expandAssistantStream` from `@deepseek-ai/dsh-llm` for the members
 * the display contract needs (text/reasoning/tool-call runs + raw chunks).
 */
export function expandAssistantStreamRecords(stream: unknown): unknown[] {
  const records = asArray(stream);
  if (records === undefined) return [];
  const chunks: unknown[] = [];
  for (const raw of records) {
    const record = asRecord(raw);
    if (record === undefined) continue;
    const type = record.type;
    const index = asNonNegativeInt(record.index) ?? 0;
    if (type === "text-chunks" || type === "reasoning-chunks") {
      const texts = asArray(record.texts) ?? [];
      const deltaType = type === "text-chunks" ? "text-delta" : "reasoning-delta";
      for (const text of texts) {
        if (typeof text === "string" && text !== "") chunks.push({ type: deltaType, index, text });
      }
      continue;
    }
    if (type === "tool-call-chunks") {
      const args = asArray(record.args) ?? [];
      for (const arg of args) {
        chunks.push({
          type: "tool-call-delta",
          index,
          id: record.id,
          ...(asString(record.name) === undefined ? {} : { name: record.name }),
          argumentsDelta: typeof arg === "string" ? arg : "",
        });
      }
      continue;
    }
    if (record.chunk !== undefined) chunks.push(record.chunk);
    else if (type !== undefined) chunks.push(record);
  }
  return chunks;
}

/** Rebuild the text/reasoning buffers for the first `limit` baseline chunks. */
export function baselineTextBuffers(stream: unknown, limit: number): TextBuffers {
  const buffers = createTextBuffers();
  const chunks = expandAssistantStreamRecords(stream);
  const count = Math.max(0, Math.min(limit, chunks.length));
  for (let index = 0; index < count; index += 1) applyChunkToBuffers(buffers, chunks[index]);
  return buffers;
}

/** Join the text deltas of a compact durable assistant stream (fallback path). */
export function assistantStreamText(stream: unknown): string {
  const buffers = createTextBuffers();
  for (const chunk of expandAssistantStreamRecords(stream)) applyChunkToBuffers(buffers, chunk);
  return buffers.text;
}

export interface CompactionSummaryInfo {
  text: string;
  shadowedSeqs: number[];
  recordCount?: number;
  tokenCount?: number;
  /** Seq of the `compaction/summary` event, used to fold a paired command row. */
  seq?: number;
}

const COMMAND_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export interface CommandRunInfo {
  commandId: string;
  name: string;
}

export interface CommandDoneInfo {
  commandId: string;
  kind: "success" | "error";
  text?: string;
  sourceSeq?: number;
}

function commandIdOf(value: unknown): string | undefined {
  const id = asString(value);
  if (id === undefined || id.length === 0 || id.length > 128) return undefined;
  for (let index = 0; index < id.length; index += 1) {
    const code = id.charCodeAt(index);
    if (code < 32 || code === 127) return undefined;
  }
  return id;
}

/** One-line outcome text safe to show on a command status row. */
function commandOutcomeText(value: unknown): string | undefined {
  const raw = asString(value);
  if (raw === undefined) return undefined;
  let text = "";
  let pendingSpace = false;
  let truncated = false;
  for (let index = 0; index < raw.length; index += 1) {
    const code = raw.charCodeAt(index);
    if (code <= 32 || code === 127) {
      if (text.length > 0) pendingSpace = true;
      continue;
    }
    if (text.length >= 159) {
      truncated = true;
      break;
    }
    if (pendingSpace) {
      text += " ";
      pendingSpace = false;
    }
    text += raw.charAt(index);
  }
  if (text.length === 0) return undefined;
  return truncated ? text + "…" : text;
}

/** Parse `command/run`. Undefined when the payload cannot identify a command. */
export function extractCommandRun(data: unknown): CommandRunInfo | undefined {
  const record = asRecord(data);
  if (record === undefined) return undefined;
  const commandId = commandIdOf(record.commandId);
  const name = asString(record.name);
  if (commandId === undefined || name === undefined || !COMMAND_NAME.test(name)) return undefined;
  return { commandId, name };
}

/** Parse `command/done`. `sourceSeq` links a success to its domain event. */
export function extractCommandDone(data: unknown): CommandDoneInfo | undefined {
  const record = asRecord(data);
  if (record === undefined) return undefined;
  const commandId = commandIdOf(record.commandId);
  const kind = record.kind === "success" || record.kind === "error" ? record.kind : undefined;
  if (commandId === undefined || kind === undefined) return undefined;
  const text = commandOutcomeText(record.text);
  const sourceSeq = asNonNegativeInt(record.sourceEventSeq);
  return {
    commandId,
    kind,
    ...(text === undefined ? {} : { text }),
    ...(sourceSeq === undefined ? {} : { sourceSeq }),
  };
}

/** Parse a `compaction/summary` payload for the replacement marker row. */
export function extractCompactionSummary(data: unknown): CompactionSummaryInfo {
  const record = asRecord(data) ?? {};
  const text = textOfContent(record.summary);
  const rawSeqs = asArray(record.shadowedSeqs) ?? [];
  const shadowedSeqs: number[] = [];
  for (const value of rawSeqs) {
    const seq = asNonNegativeInt(value);
    if (seq !== undefined) shadowedSeqs.push(seq);
  }
  const tokenCount = asNonNegativeInt(record.shadowedTokenCount);
  const recordCount = asArray(record.shadowedSeqs)?.every((value) => asNonNegativeInt(value) !== undefined)
    ? new Set(shadowedSeqs).size : undefined;
  return { text, shadowedSeqs, ...(recordCount === undefined ? {} : { recordCount }), ...(tokenCount === undefined ? {} : { tokenCount }) };
}

export interface TurnCoordinates {
  turn?: number;
  step?: number;
}

/** Read `data.turn`/`data.step` when present (settlement association, §6.4). */
export function extractTurnCoordinates(data: unknown): TurnCoordinates {
  const record = asRecord(data);
  if (record === undefined) return {};
  const turn = asNonNegativeInt(record.turn);
  const step = asNonNegativeInt(record.step);
  return {
    ...(turn === undefined ? {} : { turn }),
    ...(step === undefined ? {} : { step }),
  };
}

export interface TurnEndNotice {
  text: string;
  severity: "info" | "warn";
}

/**
 * Human-readable notice for a non-successful `turn/end`.
 * Returns undefined for `completed`/`forked` (no row).
 */
export function extractTurnEndNotice(data: unknown): TurnEndNotice | undefined {
  const record = asRecord(data);
  const reason = record === undefined ? undefined : asRecord(record.reason);
  if (reason === undefined) return undefined;
  const kind = asString(reason.kind);
  switch (kind) {
    case "completed":
    case "forked":
      return undefined;
    case "aborted": {
      const cause = asRecord(reason.reason);
      const causeKind = cause === undefined ? undefined : asString(cause.kind);
      return { text: causeKind === "user" ? "Turn stopped by user" : "Turn aborted", severity: "info" };
    }
    case "blocked":
      return { text: "Turn ended: blocked", severity: "warn" };
    case "max-tokens":
      return { text: "Turn reached the output-token limit", severity: "warn" };
    case "interrupted":
      return { text: "Turn was interrupted", severity: "info" };
    case "error": {
      const failure = asRecord(reason.error);
      const message = failure === undefined ? undefined : asString(failure.message);
      const code = failure === undefined ? undefined : asString(failure.code);
      const detail = message ?? code ?? "unknown error";
      return { text: "Turn failed: " + detail, severity: "warn" };
    }
    default:
      return kind === undefined ? undefined : { text: "Turn ended: " + kind, severity: "info" };
  }
}
