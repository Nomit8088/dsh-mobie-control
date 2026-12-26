import {
  b64urlEncode, isPlatformBusinessOperationId, isPlatformSessionId, utf8, type ModelSelection,
} from "@dsh-mobile/protocol";
import { sha256 } from "@noble/hashes/sha2.js";
import { DEFAULT_ATTACHMENT_LIMITS, isAttachmentLocalId, isSupportedImageMediaType } from "../attachments/limits.ts";
import type { DraftAttachment } from "../attachments/types.ts";
import type { KeyValueStore } from "../contracts/storage.ts";
import { platformScopeKey, type PlatformScope } from "../store/platform-scope.ts";
import { isDraftSkillName } from "./draft.ts";

export interface NewSessionDraftTarget {
  readonly scope: PlatformScope;
  readonly loginSessionId: string;
  readonly workspaceId: string | null;
  readonly hostLabel: string;
  readonly workspaceLabel?: string;
}

export interface NewSessionDraftPending {
  readonly kind: "create" | "send" | "command";
  readonly operationId: string;
}

export interface NewSessionDraft {
  readonly text: string;
  readonly attachments: readonly DraftAttachment[];
  readonly model?: ModelSelection;
  readonly preset?: string;
  readonly permission?: string;
  readonly teamEnabled?: boolean;
  readonly skill?: string;
  /** A confirmed creation receipt allows the caller to continue on that session. */
  readonly sessionId?: string;
  readonly pending?: NewSessionDraftPending;
}

/** Login, host binding, and workspace define the draft. Labels and connection generations may change. */
export function newSessionDraftKey(target: NewSessionDraftTarget): string {
  const identity = JSON.stringify([platformScopeKey(target.scope), target.loginSessionId, target.workspaceId]);
  return "dsh-mobile.platform.new-session-draft.v1." + b64urlEncode(sha256(utf8(identity)));
}

function record(value: unknown, fromStorage: boolean, fields: readonly string[]): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  if (fromStorage && Object.keys(value).some((key) => !fields.includes(key))) return null;
  return value as Record<string, unknown>;
}

function isSingleLine(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.length <= maxLength && value.trim().length > 0
    && !/[\u0000-\u001f\u007f]/.test(value);
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function normalizeAttachment(value: unknown, fromStorage: boolean): DraftAttachment | null {
  const item = record(value, fromStorage, ["localId", "kind", "name", "mediaType", "byteLength", "uri", "width", "height"]);
  if (!item) return null;
  const { localId, kind, name, mediaType, byteLength, uri, width, height } = item;
  if (typeof localId !== "string" || !isAttachmentLocalId(localId)) return null;
  if (!isSingleLine(name, 512) || !isPositiveInteger(byteLength) || byteLength > DEFAULT_ATTACHMENT_LIMITS.maxBytes) return null;
  // The picker/reader checks that the absolute local URI still belongs to App cache.
  if (!isSingleLine(uri, 4096) || !/^file:\/\/\/[^/]/.test(uri) || /[?#]/.test(uri)) return null;
  if (width !== undefined && !isPositiveInteger(width) || height !== undefined && !isPositiveInteger(height)) return null;
  const base = { localId, name, byteLength, uri, ...(width === undefined ? {} : { width }), ...(height === undefined ? {} : { height }) };
  if (kind === "image" && typeof mediaType === "string" && mediaType === mediaType.toLowerCase() && isSupportedImageMediaType(mediaType)) {
    return { ...base, kind, mediaType };
  }
  return kind === "file" && mediaType === undefined ? { ...base, kind } : null;
}

function normalizeModel(value: unknown, fromStorage: boolean): ModelSelection | null {
  const model = record(value, fromStorage, ["provider", "model", "reasoningEffort"]);
  if (!model || !isSingleLine(model.provider, 256) || !isSingleLine(model.model, 512)) return null;
  const { provider, model: id, reasoningEffort } = model;
  if (reasoningEffort !== undefined && !isSingleLine(reasoningEffort, 128)) return null;
  return { provider, model: id, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) };
}

function normalizePending(value: unknown, fromStorage: boolean): NewSessionDraftPending | null {
  const pending = record(value, fromStorage, ["kind", "operationId"]);
  if (!pending) return null;
  const { kind, operationId } = pending;
  return (kind === "create" || kind === "send" || kind === "command") && isPlatformBusinessOperationId(operationId)
    ? { kind, operationId } : null;
}

function isValidPreset(value: unknown): value is string {
  return isSingleLine(value, 256) && value.trim() === value;
}

function isValidPermission(value: unknown): value is string {
  return typeof value === "string" && value !== "custom" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value);
}

function normalizeDraft(value: unknown, fromStorage: boolean): NewSessionDraft | null {
  const draft = record(value, fromStorage, ["text", "attachments", "model", "preset", "permission", "teamEnabled", "skill", "sessionId", "pending"]);
  if (!draft || typeof draft.text !== "string" || draft.text.length > 4000 || !Array.isArray(draft.attachments)
    || draft.attachments.length > DEFAULT_ATTACHMENT_LIMITS.maxCount) return null;
  const { text, skill, sessionId, preset, permission, teamEnabled } = draft;
  if (skill !== undefined && !isDraftSkillName(skill) || sessionId !== undefined && !isPlatformSessionId(sessionId)) return null;
  if (preset !== undefined && !isValidPreset(preset) || permission !== undefined && !isValidPermission(permission)) return null;
  if (teamEnabled !== undefined && typeof teamEnabled !== "boolean") return null;
  const model = draft.model === undefined ? undefined : normalizeModel(draft.model, fromStorage);
  const pending = draft.pending === undefined ? undefined : normalizePending(draft.pending, fromStorage);
  if (model === null || pending === null) return null;

  const attachments: DraftAttachment[] = [];
  const ids = new Set<string>();
  for (const value of draft.attachments) {
    const item = normalizeAttachment(value, fromStorage);
    if (!item || ids.has(item.localId)) return null;
    ids.add(item.localId);
    attachments.push(item);
  }
  return {
    text, attachments,
    ...(model === undefined ? {} : { model }),
    ...(preset === undefined ? {} : { preset }),
    ...(permission === undefined ? {} : { permission }),
    ...(teamEnabled === undefined ? {} : { teamEnabled }),
    ...(skill === undefined ? {} : { skill }),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(pending === undefined ? {} : { pending }),
  };
}

/** Validate and encode only draft fields. An uploaded attachment ID never crosses the persistence boundary. */
export function encodeNewSessionDraft(draft: NewSessionDraft): string {
  const normalized = normalizeDraft(draft, false);
  if (normalized === null) throw new TypeError("Invalid new session draft");
  return JSON.stringify(normalized);
}

export function decodeNewSessionDraft(raw: string | null): NewSessionDraft | null {
  if (raw === null) return null;
  try {
    return normalizeDraft(JSON.parse(raw), true);
  } catch {
    return null;
  }
}

/** Local draft storage. The caller checks current login and target authorization. */
export class NewSessionDrafts {
  private readonly storage: KeyValueStore | undefined;
  private readonly memory = new Map<string, string | null>();
  private readonly edits = new Map<string, {
    timer: ReturnType<typeof setTimeout>;
    promise: Promise<void>;
    resolve: (result: Promise<void>) => void;
  }>();
  private pending = Promise.resolve();

  constructor(storage?: KeyValueStore) {
    this.storage = storage;
  }

  async load(target: NewSessionDraftTarget): Promise<NewSessionDraft | null> {
    const key = newSessionDraftKey(target);
    const cached = this.memory.get(key);
    if (cached !== undefined) return decodeNewSessionDraft(cached);
    if (!this.storage) return null;

    let raw: string | null;
    try {
      raw = await this.storage.get(key);
    } catch (error) {
      // An edit or clear made while the storage read was pending takes precedence.
      const current = this.memory.get(key);
      if (current === undefined) throw error;
      return decodeNewSessionDraft(current);
    }
    const current = this.memory.get(key);
    return decodeNewSessionDraft(current === undefined ? raw : current);
  }

  async save(target: NewSessionDraftTarget, draft: NewSessionDraft, debounceMs = 0): Promise<void> {
    return this.update(newSessionDraftKey(target), encodeNewSessionDraft(draft), debounceMs);
  }

  async clear(target: NewSessionDraftTarget): Promise<void> {
    return this.update(newSessionDraftKey(target), null, 0);
  }

  private update(key: string, raw: string | null, debounceMs: number): Promise<void> {
    // The latest text is available immediately even if the process is offline.
    this.memory.set(key, raw);
    const previous = this.edits.get(key);
    if (previous) clearTimeout(previous.timer);
    if (debounceMs <= 0 || !this.storage) {
      this.edits.delete(key);
      const result = this.persist(key, raw);
      previous?.resolve(result);
      return result;
    }
    let resolve!: (result: Promise<void>) => void;
    const promise = previous?.promise ?? new Promise<void>(accept => { resolve = accept; });
    if (previous) resolve = previous.resolve;
    const timer = setTimeout(() => {
      this.edits.delete(key);
      resolve(this.persist(key, raw));
    }, debounceMs);
    this.edits.set(key, { timer, promise, resolve });
    return promise;
  }

  private persist(key: string, raw: string | null): Promise<void> {
    const storage = this.storage;
    if (!storage) return Promise.resolve();

    // The storage backend can update a shared key index, so all writes are serialized.
    const writing = this.pending.then(() => raw === null ? storage.delete(key) : storage.set(key, raw));
    this.pending = writing.catch(() => undefined);
    return writing;
  }
}
