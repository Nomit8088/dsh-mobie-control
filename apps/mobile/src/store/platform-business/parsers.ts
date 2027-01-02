import { sha256 } from "@noble/hashes/sha2.js";
import {
  b64urlDecode,
  b64urlEncode,
  base64Decode,
  base64Encode,
  PLATFORM_BUSINESS_PATH,
  parseIrohEndpointDescriptor,
  platformBindingIdFromDigest,
  platformBindingIdInput,
  toHex,
  utf8,
  type AssistantInnerFrame,
  type ControlCatalog,
  type ControlOption,
  type HostCommandSummary,
  type HostSkillSummary,
  type ModelSelection,
  type PendingItem,
  type PluginInteractionsInvokeValue,
  type PluginInteractionView,
  type QuestionItem,
  type QueueItemAction,
  type ScheduleCatalogEntry,
  type SendContentPart,
  type SessionActivityHistoryValue,
  type SessionActivityValue,
  type SessionControlSettings,
  type SessionGoalValue,
  type SessionJob,
  type SessionJobChunk,
  type SessionJobOutputValue,
  type SessionRecord,
} from "@dsh-mobile/protocol";
import { assertBusinessRoute } from "../../native/business-route.ts";
import { businessRecord } from "../../protocol/platform-client.ts";
import { createPlatformScope } from "../platform-scope.ts";
import {
  badFrame,
  unavailable,
  type PlatformBindingSubject,
  type PlatformBusinessSession,
  type VerifiedPlatformBinding,
} from "./types.ts";

export function sendContent(message: string | readonly SendContentPart[]): SendContentPart[] {
  if (typeof message === "string") {
    const text = message.trim();
    if (text.length === 0 || text.length > 4000) throw unavailable();
    return [{ type: "text", text }];
  }
  if (message.length === 0 || message.length > 8) throw unavailable();
  const content: SendContentPart[] = [];
  for (const part of message) {
    if (part?.type === "text") {
      if (typeof part.text !== "string") throw unavailable();
      const text = part.text.trim();
      if (text.length === 0 || text.length > 4000) throw unavailable();
      content.push({ type: "text", text });
    } else if ((part?.type === "image" || part?.type === "file") && typeof part.attachmentId === "string"
      && part.attachmentId.length > 0 && part.attachmentId.length <= 200) {
      content.push({ type: part.type, attachmentId: part.attachmentId });
    } else throw unavailable();
  }
  return content;
}

export function queueAction(action: QueueItemAction): QueueItemAction {
  if (action?.kind === "remove" || action?.kind === "steer") return { kind: action.kind };
  if (action?.kind !== "edit" || !Array.isArray(action.content) || action.content.length === 0 || action.content.length > 8) throw unavailable();
  const content: { type: "text"; text: string }[] = [];
  for (const part of action.content) {
    if (part?.type !== "text" || typeof part.text !== "string") throw unavailable();
    const text = part.text.trim();
    if (text.length === 0 || text.length > 4000) throw unavailable();
    content.push({ type: "text", text });
  }
  return { kind: "edit", content };
}

export function projectionEnvelope(result: unknown, asOfSeq: number): Record<string, unknown> {
  if (result === null) return { kind: "sequenced", asOfSeq, values: {} };
  if (typeof result !== "object" || result === null || Array.isArray(result)) throw badFrame();
  const record = result as Record<string, unknown>;
  if (record.kind === undefined) return record;
  if ((record.kind === "sequenced" || record.kind === "migration-required")
    && typeof record.values === "object" && record.values !== null && !Array.isArray(record.values)) return record;
  throw badFrame();
}

export function sessionSummary(item: Record<string, unknown>): PlatformBusinessSession {
  if (typeof item.sessionId !== "string" || item.sessionId === "" || item.sessionId.length > 512) throw badFrame();
  return {
    sessionId: item.sessionId,
    ...(typeof item.title === "string" && { title: item.title }),
    ...(typeof item.workspaceId === "string" && { workspaceId: item.workspaceId }),
    ...(item.archived === true ? { archived: true } : {}),
    ...(item.pinned === true ? { pinned: true } : {}),
    ...(typeof item.running === "boolean" ? { running: item.running } : {}),
    ...(typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt) && item.updatedAt > 0 ? { updatedAt: item.updatedAt } : {}),
  };
}

export function parseGoal(value: unknown): SessionGoalValue {
  const row = businessRecord(value);
  const goal = row?.goal;
  if (!row || (goal !== null && !isGoalView(goal))) throw badFrame();
  return { goal: goal as SessionGoalValue["goal"] };
}

export function isGoalView(value: unknown): boolean {
  const row = businessRecord(value);
  return row !== undefined && typeof row.id === "string" && row.id.length > 0 && typeof row.revision === "number"
    && typeof row.objective === "string" && (row.phase === "active" || row.phase === "paused" || row.phase === "blocked" || row.phase === "complete");
}

export function parseActivity(value: unknown, sessionId: string): SessionActivityValue {
  const row = businessRecord(value);
  const support = businessRecord(row?.support);
  if (!row || row.sessionId !== sessionId || !Array.isArray(row.subagents) || !Array.isArray(row.jobs) || row.truncated !== true && row.truncated !== false
    || !support || ![support.subagents, support.jobs, support.jobOutput, support.jobKill].every((v) => typeof v === "boolean")) throw badFrame();
  const ids = new Set<string>();
  for (const item of row.subagents) {
    const agent = businessRecord(item);
    if (!agent || typeof agent.id !== "string" || !agent.id.trim() || agent.id === sessionId || ids.has(agent.id)
      || typeof agent.parentSessionId !== "string" || typeof agent.depth !== "number" || !Number.isSafeInteger(agent.depth) || agent.depth < 1
      || typeof agent.mode !== "string" || !["one-shot", "continuable", "external", "unknown"].includes(agent.mode)
      || typeof agent.activity !== "string" || !["running", "inactive", "unknown"].includes(agent.activity)
      || typeof agent.historyAvailable !== "boolean" || typeof agent.hasChildren !== "boolean"
      || (agent.label !== undefined && typeof agent.label !== "string")
      || (agent.diagnostic !== undefined && (typeof agent.diagnostic !== "string" || !["unsupported", "corrupt", "unavailable"].includes(agent.diagnostic)))) throw badFrame();
    ids.add(agent.id);
  }
  for (const item of row.jobs) {
    const id = businessRecord(item)?.id;
    if (typeof id !== "string") throw badFrame();
    parseJobRecord(item, sessionId, id);
  }
  return row as unknown as SessionActivityValue;
}

export function parseNamedRows<Key extends "commands" | "skills">(value: unknown, key: Key): Key extends "commands" ? HostCommandSummary[] : HostSkillSummary[] {
  const row = businessRecord(value);
  const items = row?.[key];
  if (!Array.isArray(items) || !items.every((item) => {
    const named = businessRecord(item);
    return named !== undefined && typeof named.name === "string" && typeof named.description === "string";
  })) throw badFrame();
  return items as Key extends "commands" ? HostCommandSummary[] : HostSkillSummary[];
}

export function isModelSelection(value: unknown): value is ModelSelection {
  const row = businessRecord(value);
  return typeof row?.provider === "string" && row.provider.length > 0 && typeof row.model === "string" && row.model.length > 0
    && (row.reasoningEffort === undefined || typeof row.reasoningEffort === "string");
}

export function isControlOption(value: unknown): value is ControlOption {
  const row = businessRecord(value);
  return row !== undefined && typeof row.id === "string" && row.id.length > 0 && typeof row.label === "string"
    && (row.description === undefined || typeof row.description === "string");
}

export function isValidPresetId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256 && value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
}

export function isValidPermissionId(value: unknown): value is string {
  return typeof value === "string" && value !== "custom" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value);
}

export function parseControlCatalog(value: unknown): ControlCatalog {
  const row = businessRecord(value);
  if (!row || !Array.isArray(row.models) || !row.models.every((item) => {
    const option = businessRecord(item);
    return option !== undefined && isModelSelection(option) && typeof option.id === "string" && typeof option.label === "string"
      && (option.reasoningEfforts === undefined || Array.isArray(option.reasoningEfforts) && option.reasoningEfforts.every((effort) => typeof effort === "string"));
  }) || typeof row.canSelectModel !== "boolean") throw badFrame();
  if (row.presets !== undefined && (!Array.isArray(row.presets) || !row.presets.every(isControlOption))) throw badFrame();
  if (row.permissions !== undefined && (!Array.isArray(row.permissions) || !row.permissions.every(isControlOption))) throw badFrame();
  if (row.canSelectPreset !== undefined && typeof row.canSelectPreset !== "boolean") throw badFrame();
  if (row.canSelectPermission !== undefined && typeof row.canSelectPermission !== "boolean") throw badFrame();
  if (row.canManageWorkspaces !== undefined && typeof row.canManageWorkspaces !== "boolean") throw badFrame();
  return {
    ...row,
    models: row.models as ControlCatalog["models"],
    presets: (row.presets ?? []) as ControlCatalog["presets"],
    permissions: (row.permissions ?? []) as ControlCatalog["permissions"],
    canSelectModel: row.canSelectModel,
    canSelectPreset: row.canSelectPreset ?? false,
    canSelectPermission: row.canSelectPermission ?? false,
    canManageWorkspaces: row.canManageWorkspaces ?? false,
  };
}

export function parseSessionControl(value: unknown, sessionId: string): SessionControlSettings {
  const row = businessRecord(value);
  if (!row || row.sessionId !== sessionId || typeof row.blank !== "boolean" || typeof row.running !== "boolean"
    || (row.model !== undefined && !isModelSelection(row.model))
    || (row.preset !== undefined && (typeof row.preset !== "string" || row.preset.length === 0))
    || (row.permission !== undefined && (typeof row.permission !== "string" || row.permission.length === 0))) throw badFrame();
  return row as unknown as SessionControlSettings;
}

export function parseJobRecord(value: unknown, sessionId: string, jobId: string): SessionJob {
  const job = businessRecord(value);
  const output = businessRecord(job?.output);
  if (!job || job.id !== jobId || job.owner !== sessionId || typeof job.kind !== "string" || typeof job.label !== "string"
    || !["running", "stopping", "completed", "killed", "failed"].includes(String(job.status))
    || !Number.isSafeInteger(job.startedAt) || (job.startedAt as number) < 0
    || (job.finishedAt !== undefined && (!Number.isSafeInteger(job.finishedAt) || (job.finishedAt as number) < 0))
    || (job.progress !== undefined && typeof job.progress !== "string")
    || (job.detail !== undefined && typeof job.detail !== "string")
    || !output || !Number.isSafeInteger(output.total) || (output.total as number) < 0
    || !Number.isSafeInteger(output.earliest) || (output.earliest as number) < 0) throw badFrame();
  return job as unknown as SessionJob;
}

export function parseJobOutput(value: unknown, sessionId: string, jobId: string): SessionJobOutputValue {
  const row = businessRecord(value);
  if (!row || row.sessionId !== sessionId || !Array.isArray(row.chunks)
    || !Number.isSafeInteger(row.next) || (row.next as number) < 0
    || typeof row.lossy !== "boolean" || typeof row.truncated !== "boolean") throw badFrame();
  const job = parseJobRecord(row.job, sessionId, jobId);
  const chunks: SessionJobChunk[] = row.chunks.map((entry) => {
    const chunk = businessRecord(entry);
    if (!chunk || !Number.isSafeInteger(chunk.at) || (chunk.at as number) < 0 || typeof chunk.text !== "string"
      || (chunk.channel !== undefined && chunk.channel !== "stdout" && chunk.channel !== "stderr" && chunk.channel !== "log")
      || (chunk.gapBefore !== undefined && chunk.gapBefore !== true)) throw badFrame();
    return chunk as unknown as SessionJobChunk;
  });
  return { sessionId, job, chunks, next: row.next as number, lossy: row.lossy, truncated: row.truncated };
}

export function parseActivityHistory(value: unknown, sessionId: string, childSessionId: string): SessionActivityHistoryValue {
  const row = businessRecord(value);
  if (!row || row.sessionId !== sessionId || row.childSessionId !== childSessionId
    || !Number.isSafeInteger(row.cursor) || (row.cursor as number) < 0
    || typeof row.hasMore !== "boolean" || typeof row.truncated !== "boolean"
    || !Array.isArray(row.records) || !row.records.every(isSessionRecord)) throw badFrame();
  return {
    sessionId,
    childSessionId,
    cursor: row.cursor as number,
    records: row.records,
    hasMore: row.hasMore,
    truncated: row.truncated,
  };
}

export function scheduleCas(entry: ScheduleCatalogEntry) {
  const { sessionId, status, lastDelivery: _last, ...expected } = entry;
  return { sessionId, id: entry.id, expected, expectedStatus: status };
}

export function parseSchedules(value: unknown): ScheduleCatalogEntry[] {
  const rows = businessRecord(value)?.schedules;
  if (!Array.isArray(rows)) throw badFrame();
  return rows.map((row) => {
    const record = businessRecord(row);
    if (record === undefined || typeof record.id !== "string" || typeof record.sessionId !== "string"
      || typeof record.title !== "string" || (record.status !== "active" && record.status !== "paused" && record.status !== "inactive")) throw badFrame();
    return row as ScheduleCatalogEntry;
  });
}

export function parsePluginViews(value: unknown): PluginInteractionView[] {
  const views = businessRecord(value)?.views;
  if (!Array.isArray(views)) throw badFrame();
  return views.map((row) => {
    const view = businessRecord(row);
    if (view === undefined || typeof view.viewId !== "string" || typeof view.token !== "string" || typeof view.title !== "string" || !Array.isArray(view.actions)) throw badFrame();
    return row as PluginInteractionView;
  });
}

export function parsePluginInvoke(value: unknown): PluginInteractionsInvokeValue {
  const row = businessRecord(value);
  if ((row?.status !== "completed" && row?.status !== "unknown") || !Array.isArray(row.effects)) throw badFrame();
  return { status: row.status, effects: row.effects as PluginInteractionsInvokeValue["effects"] };
}

export function isAssistantInner(value: unknown): value is AssistantInnerFrame {
  const frame = businessRecord(value);
  return frame?.type === "start" || frame?.type === "chunk" || frame?.type === "end";
}

export function isSessionRecord(value: unknown): value is SessionRecord {
  const record = businessRecord(value);
  const event = businessRecord(record?.event);
  return record?.type === "event" && typeof event?.type === "string" && Number.isSafeInteger(event.seq)
    && (event.seq as number) >= 0 && Number.isSafeInteger(event.time);
}

export function isQuestion(value: unknown): value is QuestionItem {
  const row = businessRecord(value);
  return !!row && typeof row.id === "string" && row.id.length > 0 && typeof row.question === "string"
    && [row.detail, row.header].every((text) => text === undefined || typeof text === "string")
    && [row.multiSelect, row.allowCustom].every((flag) => flag === undefined || typeof flag === "boolean")
    && (row.options === undefined || (Array.isArray(row.options) && row.options.every((optionValue) => {
      const option = businessRecord(optionValue);
      return !!option && typeof option.label === "string" && (option.description === undefined || typeof option.description === "string");
    })));
}

export function parsePending(value: unknown): PendingItem | null {
  const row = businessRecord(value);
  if (!row || typeof row.sessionId !== "string" || !row.sessionId || typeof row.pendingId !== "string" || !row.pendingId
    || typeof row.agentId !== "string" || typeof row.answerable !== "boolean" || !Number.isSafeInteger(row.createdAt)
    || (row.expiresAt !== undefined && !Number.isSafeInteger(row.expiresAt))
    || (row.interactionKey !== undefined && (typeof row.interactionKey !== "string" || row.interactionKey.trim().length === 0))) return null;
  if (row.kind === "approval" && typeof row.toolName === "string" && [row.callId, row.commandText, row.diffText, row.reason, row.displayReason].every((text) => text === undefined || typeof text === "string")) {
    return row as unknown as PendingItem;
  }
  if (row.kind === "question" && typeof row.callId === "string" && (row.phase === "open" || row.phase === "continued")
    && (row.answerPath === "waterfall" || row.answerPath === "answer") && Array.isArray(row.questions) && row.questions.length > 0
    && row.questions.every(isQuestion)) return row as unknown as PendingItem;
  return null;
}

export function validateBinding(value: VerifiedPlatformBinding, subject: PlatformBindingSubject, now: number): VerifiedPlatformBinding {
  const keys = ["platformId", "platformOrigin", "accountId", "hostId", "registrationId", "deviceId", "deviceKeyFingerprint"] satisfies (keyof PlatformBindingSubject)[];
  if (!keys.every((key) => value[key] === subject[key]) || !Number.isSafeInteger(value.expiresAt) || value.expiresAt <= now) {
    throw unavailable();
  }
  createPlatformScope(value);
  const parsedIroh = value.iroh !== undefined ? parseIrohEndpointDescriptor(value.iroh) : null;
  if (value.iroh !== undefined && !parsedIroh) throw unavailable();
  const key = b64urlDecode(value.hostPublicKey);
  if (key.length !== 32 || b64urlEncode(key) !== value.hostPublicKey
    || toHex(sha256(key)) !== value.hostKeyFingerprint) throw unavailable();
  if (value.bindingId !== platformBindingIdFromDigest(toHex(sha256(utf8(platformBindingIdInput(subject)))))) {
    throw unavailable();
  }
  // iroh-only binding: QUIC TLS 1.3 natively authenticates host's Ed25519 EndpointId (no WSS/SPKI required).
  if (parsedIroh && value.socketUrl === "" && value.tlsSpkiSha256B64 === "") {
    return {
      ...subject, bindingId: value.bindingId, socketUrl: "", tlsSpkiSha256B64: "",
      hostPublicKey: value.hostPublicKey, hostKeyFingerprint: value.hostKeyFingerprint,
      expiresAt: value.expiresAt, iroh: parsedIroh,
    };
  }
  const url = assertBusinessRoute(value.socketUrl, "socket");
  if (url.pathname !== PLATFORM_BUSINESS_PATH) throw unavailable();
  const pin = base64Decode(value.tlsSpkiSha256B64);
  if (pin.length !== 32 || base64Encode(pin) !== value.tlsSpkiSha256B64) throw unavailable();
  return {
    ...subject, bindingId: value.bindingId, socketUrl: url.href, tlsSpkiSha256B64: b64urlEncode(pin),
    hostPublicKey: value.hostPublicKey, hostKeyFingerprint: value.hostKeyFingerprint, expiresAt: value.expiresAt,
    ...(parsedIroh && { iroh: parsedIroh }),
  };
}
