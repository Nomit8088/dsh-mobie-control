import { isBotChatImageMimeType } from "@dsh-mobile/protocol";
import type { SpeechSession } from "../contracts/speech.ts";
import { replyTurnId, type BotChatMessage, type BotStore } from "../store/bot-store.ts";
import { SPACES_DENIED_TEXT, type BotSpacesSnapshot } from "../store/bot-spaces.ts";
import type { InputSelection } from "./input-trigger.ts";
import type { ReadingPosition } from "./bot-reading.ts";
import type { WorkPosition } from "./work-order.ts";
import type { WorkDisplay } from "./work-progress.ts";
import { decodeQuotes, encodeQuotes, type ChatQuote } from "./quote-cards.ts";
import { failedAttachment, inferAttachmentMimeType, privateAttachmentLimits, restoredAttachment,
  type PrivateAttachment, type PrivateAttachmentIO } from "./private-attachments.ts";

// Only an explicit action on a source message can create coordinates. V1 envelopes never confer provenance.
type OutcomeRevision = ReturnType<typeof import("./dispatch-outcome.ts").outcomeRevision>;
type SourceQuote = ChatQuote & { messageId: string; start?: number; end?: number; outcome?: OutcomeRevision };
type DraftQuote = Partial<SourceQuote> & ChatQuote & { pendingTurnId?: string };
export interface PrivateDraft {
  readonly revision: number;
  readonly textRevision: number;
  readonly text: string;
  readonly selection: InputSelection;
  readonly workAsk?: WorkPosition;
  readonly quotes: readonly DraftQuote[];
  readonly attachments: readonly PrivateAttachment[];
  readonly picking: boolean;
  readonly sending: boolean;
}

interface DraftEntry {
  threadId: string;
  spaceId?: string;
  spaceRevision?: number;
  draft: PrivateDraft;
}

const empty: PrivateDraft = { revision: 0, textRevision: 0, text: "", selection: { start: 0, end: 0 },
  quotes: [], attachments: [], picking: false, sending: false };
const hasContent = (value: PrivateDraft) => Boolean(value.text || value.quotes.length || value.attachments.length || value.picking);
const uploadingFile = (item: PrivateAttachment) => item.upload?.status === "uploading" || (!item.ref && !item.upload);
const caret = (text: string) => ({ start: text.length, end: text.length });
export const MAX_PRIVATE_TEXT = 64_000;

export function privateSendState(value: PrivateDraft, encodedLength: number, canEdit: boolean, turnFree: boolean, speaking: boolean) {
  const tooLong = encodedLength > MAX_PRIVATE_TEXT;
  const uploading = value.picking || value.attachments.some(uploadingFile);
  const failed = value.attachments.some(item => item.upload?.status === "failed");
  const content = Boolean(value.text.trim() || value.quotes.length || value.attachments.length);
  return {
    tooLong, uploading, failed,
    canAttach: canEdit && !value.sending && !uploading && !speaking,
    canSend: canEdit && turnFree && content && !tooLong && !value.sending && !speaking && !uploading && !failed,
  };
}

/** Only retain a short-lived draft while the user returns via the chat list. Never persist it to disk. */
const RETURN_WINDOW = 5 * 60_000;
interface SuspendedChat {
  owner: string;
  expiresAt: number;
  entries: Map<string, DraftEntry>;
  positions: Map<string, ReadingPosition>;
  remove: (discard: boolean) => void;
}
const suspended = new WeakMap<BotStore, Map<string, SuspendedChat>>();

/** One instance per mounted private chat. Keys omit connection serial for reconnects, operations never do. */
export class PrivateDrafts {
  readonly positions = new Map<string, ReadingPosition>();
  private readonly store: BotStore | null;
  private readonly route?: string;
  private readonly io: PrivateAttachmentIO;
  private readonly entries = new Map<string, DraftEntry>();
  private spaceItems?: BotSpacesSnapshot["items"];
  private readonly listeners = new Set<() => void>();
  private owner: string | null = null;
  private scope: string | null = null;
  private serial?: number;
  private generation = 0;
  private expiresAt?: number;
  private expiryTimer?: ReturnType<typeof setTimeout>;
  private operation?: symbol;
  private upload?: { id: string; controller: AbortController };
  private speech?: SpeechSession;
  private mounted = false;
  private revision = 0;

  constructor(store: BotStore | null | undefined, io: PrivateAttachmentIO, route?: string) {
    this.store = store ?? null;
    this.route = route;
    this.io = io;
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  readonly current = () => this.scope ? this.entries.get(this.scope)?.draft ?? empty : empty;
  readonly hasContent = () => hasContent(this.current());
  readonly page = () => this.generation;

  mount() {
    this.mounted = true;
    const unwatch = this.store?.subscribe(this.sync);
    const unwatchSpace = this.store?.spaces.subscribe(this.sync);
    this.sync();
    return () => {
      this.mounted = false;
      unwatch?.();
      unwatchSpace?.();
      this.cancel();
      if (!this.suspend()) this.clear();
      this.scheduleExpiry(undefined);
      this.scope = null;
    };
  }

  private suspend() {
    const { store, owner, route, expiresAt, positions, io } = this;
    const initial = store?.getSnapshot();
    const active = initial?.active;
    if (!owner || !route || !store || !initial || !active?.context || !expiresAt || expiresAt <= Date.now()
      || store.privateDraftOwner() !== owner || active.connectionState !== "connected" || active.offlineReadOnly) return false;
    const { nodeId, botId } = active;
    const grant = active.context.authEpoch.botGrant;
    const login = initial.personal.scope;
    const entries = new Map(this.entries);
    for (const [key, entry] of entries) {
      if (entry.draft.sending || entry.draft.workAsk || !hasContent(entry.draft) || entry.draft.quotes.some(q => q.outcome)) {
        entries.delete(key);
        this.release(key, entry);
      }
    }
    this.entries.clear();
    const chats = suspended.get(store) ?? new Map<string, SuspendedChat>();
    suspended.set(store, chats);
    chats.get(route)?.remove(true);
    if (chats.size >= 12) chats.values().next().value?.remove(true);
    const remove = (discard: boolean) => {
      if (chats.get(route)?.remove !== remove) return;
      chats.delete(route);
      unsubscribe();
      clearTimeout(expiry);
      if (discard) {
        positions.clear();
        for (const { draft } of entries.values()) for (const a of draft.attachments) io.release(a.draft);
      }
    };
    const unsubscribe = store.subscribe(() => {
      const next = store.getSnapshot();
      const same = next.active?.nodeId === nodeId && next.active.botId === botId;
      if (next.personal.scope !== login || (same && next.active?.connectionState === "revoked") ||
          (next.directoryStatus === "ready" && !next.bots.some(b => b.nodeId === nodeId && b.bot.botId === botId && b.grantEpoch === grant))) remove(true);
    });
    const until = Math.min(expiresAt, Date.now() + RETURN_WINDOW);
    const expiry = setTimeout(() => remove(true), until - Date.now());
    if (typeof expiry === "object") (expiry as { unref?: () => void }).unref?.();
    chats.set(route, { owner, expiresAt: until, entries, positions, remove });
    return true;
  }

  // A silent connection may have no intervening events before policy expiry.
  private scheduleExpiry(expiresAt?: number) {
    if (this.expiresAt === expiresAt) return;
    clearTimeout(this.expiryTimer);
    this.expiresAt = expiresAt;
    if (expiresAt === undefined) return;
    this.expiryTimer = setTimeout(() => {
      this.expiresAt = undefined;
      this.sync();
    }, Math.min(2_147_483_647, Math.max(1, expiresAt - Date.now())));
  }

  private readonly sync = () => {
    const store = this.store;
    if (!this.mounted || !store) return;
    const active = store.getSnapshot().active;
    const owner = store.privateDraftOwner();
    const spaces = store.spaces.getSnapshot();
    const denied = spaces.error === SPACES_DENIED_TEXT;
    const expiresAt = active?.context && Math.min(active.context.leaseExpiresAt, active.context.policyExpiresAt);
    const expired = typeof expiresAt === "number" && expiresAt <= Date.now();
    this.scheduleExpiry(!expired && expiresAt && Number.isFinite(expiresAt) ? expiresAt : undefined);
    const locked = !active || active.connectionState === "revoked" || denied || expired;
    const wipe = (locked && (this.entries.size > 0 || this.positions.size > 0)) || (owner !== null && this.owner !== owner);
    const scope = locked || !owner || active.modelCatalog.length === 0 ? null : store.privateDraftScope();
    let retired = false;
    if (!wipe && spaces.loaded && this.spaceItems !== spaces.items) {
      this.spaceItems = spaces.items;
      const revisions = new Map(spaces.items.map(item => [item.spaceId, item.revision]));
      for (const [key, entry] of this.entries) {
        if (!entry.spaceId || (revisions.has(entry.spaceId) && revisions.get(entry.spaceId) === entry.spaceRevision)) continue;
        if (key === this.scope) retired = true;
        this.release(key, entry);
      }
    }
    const changed = wipe || retired || scope !== this.scope || active?.connectionSerial !== this.serial;
    if (changed) {
      this.cancel();
      if (wipe) this.clear();
      if (owner !== null || wipe) this.owner = owner;
      this.scope = scope;
      this.serial = active?.connectionSerial;
    }
    const saved = this.route ? suspended.get(store)?.get(this.route) : undefined;
    if (saved && (denied || expired || active?.connectionState === "revoked" || saved.expiresAt <= Date.now() || (owner && saved.owner !== owner))) {
      saved.remove(true);
    } else if (saved && scope && owner && active?.connectionState === "connected" && !active.offlineReadOnly) {
      saved.remove(false);
      for (const [key, entry] of saved.entries) {
        if (entry.spaceId && spaces.loaded && !spaces.items.some(space => space.spaceId === entry.spaceId && space.revision === entry.spaceRevision)) {
          saved.positions.delete(key);
          for (const item of entry.draft.attachments) this.io.release(item.draft);
          continue;
        }
        this.entries.set(key, entry);
        this.revision = Math.max(this.revision, entry.draft.revision);
      }
      for (const [key, position] of saved.positions) this.positions.set(key, position);
    }
    const resolved = scope && active && !active.streaming && this.resolveQuotes(scope, active.messages);
    if (changed || resolved) this.publish();
  };

  // Binding a provisional source is metadata only. Keep the selected text, range and edit revision.
  private resolveQuotes(scope: string, messages: readonly BotChatMessage[]) {
    const entry = this.entries.get(scope);
    if (!entry || entry.draft.sending || !entry.draft.quotes.some(q => q.pendingTurnId)) return false;
    const sources = new Map<string, string>();
    for (const message of messages) {
      const turn = replyTurnId(message);
      if (turn && message.role === "assistant" && message.messageId !== `turn:${turn}`) sources.set(turn, message.messageId);
    }
    let resolved = false;
    const quotes = entry.draft.quotes.map(quote => {
      const messageId = quote.pendingTurnId && sources.get(quote.pendingTurnId);
      if (!messageId) return quote;
      resolved = true;
      const { pendingTurnId, ...snapshot } = quote;
      return { ...snapshot, messageId };
    });
    if (resolved) entry.draft = { ...entry.draft, quotes };
    return resolved;
  }

  private publish() {
    this.speech?.sync();
    for (const listener of this.listeners) listener();
  }

  private clear() {
    for (const [scope, entry] of this.entries) this.release(scope, entry);
    this.positions.clear();
    this.spaceItems = undefined;
  }

  private release(scope: string, entry: DraftEntry) {
    this.entries.delete(scope);
    this.positions.delete(scope);
    for (const item of entry.draft.attachments) this.io.release(item.draft);
  }

  dropThread(threadId: string) {
    const active = this.store?.getSnapshot().active;
    if ((active?.activeThreadId ?? active?.context?.threadId) === threadId) {
      this.cancel();
      if (this.scope) this.positions.delete(this.scope);
    }
    for (const [scope, entry] of this.entries) if (entry.threadId === threadId) this.release(scope, entry);
    this.publish();
  }

  cancel() {
    this.generation++;
    this.speech?.cancel();
    if (this.operation) {
      this.upload?.controller.abort();
      this.upload = undefined;
      this.operation = undefined;
      const entry = this.scope && this.entries.get(this.scope);
      if (entry) entry.draft = { ...entry.draft, picking: false,
        attachments: entry.draft.attachments.map(item => item.ref || item.upload?.status === "failed" ? item : failedAttachment(item)) };
    }
  }

  live(scope: string | null, generation = this.generation): scope is string {
    const active = this.store?.getSnapshot().active;
    return this.mounted && generation === this.generation && scope !== null && scope === this.scope &&
      active?.connectionState === "connected" && !active.offlineReadOnly && active.connectionSerial === this.serial &&
      active.modelCatalog.length > 0 && this.store?.privateDraftScope() === scope;
  }

  private patch(scope: string, changes: Partial<PrivateDraft>, edit = true) {
    const active = this.store?.getSnapshot().active;
    const threadId = active?.activeThreadId ?? active?.context?.threadId;
    if (!threadId || !this.live(scope)) return;
    const before = this.current();
    const revision = edit ? ++this.revision : before.revision;
    const draft = { ...before, ...changes, revision, textRevision: changes.text === undefined ? before.textRevision : revision };
    const entry = this.entries.get(scope);
    if (entry) entry.draft = draft;
    else {
      const spaces = this.store!.spaces;
      const { threadRoutes, items } = spaces.getSnapshot();
      const spaceId = spaces.sendTarget(threadId) ?? threadRoutes[threadId]?.spaceId;
      this.entries.set(scope, { threadId, draft, spaceId, spaceRevision: items.find(item => item.spaceId === spaceId)?.revision });
    }
    this.publish();
  }

  edit(scope: string | null, text: string) {
    if (this.live(scope) && text !== this.current().text) this.patch(scope, { text, selection: caret(text), ...(!text.trim() && { workAsk: undefined }) });
  }

  select(scope: string | null, selection: InputSelection) {
    const { selection: before, text } = this.current();
    if (this.live(scope) && selection.start >= 0 && selection.end >= selection.start && selection.end <= text.length &&
        (selection.start !== before.start || selection.end !== before.end)) this.patch(scope, { selection }, false);
  }

  fillEmpty(scope: string | null, text: string) {
    if (!text || !this.live(scope) || this.hasContent() || this.current().sending) return false;
    this.edit(scope, text);
    return true;
  }

  fillWorkAsk(scope: string | null, state: WorkDisplay, ordinal: number) {
    if (!this.live(scope) || this.hasContent() || this.current().sending || this.operation ||
      (this.speech && this.speech.getSnapshot().phase !== "idle")) return false;
    const workAsk = this.store?.work.askPosition(state, ordinal);
    if (!workAsk) return false;
    const text = `第 ${ordinal} 项现在怎么样了？`;
    this.patch(scope, { text, selection: caret(text), workAsk });
    return true;
  }

  restore(scope: string | null) {
    if (!this.store || !this.live(scope) || this.hasContent() || this.current().sending) return false;
    const unsent = this.store.takeUnsentDraft();
    if (unsent?.text === undefined || !this.live(scope)) return false;
    const { text, quotes } = decodeQuotes(unsent.text);
    this.patch(scope, { text, selection: caret(text), quotes, attachments: (unsent.attachments ?? []).map(restoredAttachment) });
    return true;
  }

  quote(scope: string | null, quote: SourceQuote) {
    if (quote.kind === 'assistant' && quote.messageId?.startsWith('read:')) return 'invalid';
    const start = quote.start ?? 0, end = quote.end ?? start + quote.text.length;
    if (!this.live(scope) || !quote.messageId || !quote.text.trim() || !Number.isSafeInteger(start) || start < 0 ||
        !Number.isSafeInteger(end) || end - start !== quote.text.length) return "invalid";
    const quotes = this.current().quotes;
    if (quotes.some(q => q.messageId === quote.messageId && q.kind === quote.kind && q.start === start && q.end === end)) return "duplicate";
    const active = this.store?.getSnapshot().active;
    const stream = active?.streaming;
    const pendingTurnId = quote.kind === "assistant" && stream && stream.threadId === (active.activeThreadId ?? active.context?.threadId)
      && quote.messageId === `turn:${stream.turnId}` && !active.messages.some(m => m.messageId === quote.messageId)
      ? stream.turnId : undefined;
    const next = [...quotes, { ...quote, start, end, ...(pendingTurnId && { pendingTurnId }) }];
    if (quote.text.length > MAX_PRIVATE_TEXT || encodeQuotes(this.current().text, next).length > MAX_PRIVATE_TEXT) return "invalid";
    this.patch(scope, { quotes: next });
    return "added";
  }

  removeQuote(scope: string | null, quote: DraftQuote) {
    if (this.live(scope)) this.patch(scope, { quotes: this.current().quotes.filter(q => q !== quote) });
  }

  bindSpeech(session: SpeechSession) {
    this.speech = session;
    return () => { if (this.speech === session) this.speech = undefined; session.dispose(); };
  }

  speechTarget(scope: string | null, generation: number) {
    if (!this.live(scope, generation) || this.current().sending || this.operation) return null;
    const { revision, text } = this.current();
    return { scope, revision, text };
  }

  removeAttachment(scope: string | null, localId: string) {
    if (!this.live(scope)) return;
    const { attachments } = this.current();
    const item = attachments.find(a => a.draft.localId === localId);
    if (!item) return;
    const remaining = attachments.filter(a => a !== item);
    if (this.upload?.id === localId) this.upload.controller.abort();
    if (this.upload?.controller.signal.aborted && !remaining.some(uploadingFile)) {
      this.operation = undefined;
      this.upload = undefined;
    }
    this.io.release(item.draft);
    this.patch(scope, { attachments: remaining });
  }

  /** Picker results belong to the captured edit. Upload progress belongs to the specific file, even while typing. */
  async attach(scope: string | null, source: "library" | "files" | { retry: string }) {
    const store = this.store;
    if (!store || !this.live(scope) || this.operation || this.current().sending ||
        (this.speech && this.speech.getSnapshot().phase !== "idle")) return;
    const active = store.getSnapshot().active;
    const limits = privateAttachmentLimits(active);
    if (!limits || !active?.attachmentMimeTypes) return;
    const before = this.current();
    const page = this.generation;
    const operation = Symbol();
    this.operation = operation;
    const live = () => this.operation === operation && this.live(scope, page);
    try {
      let batch: readonly PrivateAttachment[];
      let warning: string | undefined;
      if (typeof source === "string") {
        const maxCount = limits.maxCount - before.attachments.length;
        if (maxCount <= 0) return "单次最多添加 4 个附件";
        this.patch(scope, { picking: true }, false);
        const picked = await this.io.pick(source, { limits, maxCount });
        if (!live() || this.current().revision !== before.revision || picked.attachments.length > maxCount) {
          for (const draft of picked.attachments) this.io.release(draft);
          return live() ? "草稿已变化，请重新选择附件" : undefined;
        }
        if (picked.error) warning = "部分文件未添加，请检查授权、格式和大小";
        if (!picked.attachments.length) return warning;
        batch = picked.attachments.map(draft => ({ draft }));
        this.patch(scope, { picking: false, attachments: [...before.attachments, ...batch] });
      } else {
        batch = before.attachments.filter(item => item.draft.localId === source.retry && item.upload?.status === "failed");
        if (!batch[0]?.draft.uri) return "附件已失效，请移除后重新选择文件";
      }
      for (const item of batch) {
        if (!live()) break;
        const { draft } = item;
        if (!this.current().attachments.some(a => a.draft === draft)) continue;
        const { localId } = draft;
        const update = (next: PrivateAttachment) => {
          if (live()) this.patch(scope, { attachments: this.current().attachments.map(a => a.draft === draft ? next : a) }, false);
        };
        const progress = (fraction: number) => update({ draft, upload: { localId, status: "uploading", progress: fraction } });
        progress(0);
        const mimeType = inferAttachmentMimeType(draft.name, draft.mediaType);
        if (!mimeType || !active.attachmentMimeTypes.some(mime => mime === mimeType) || draft.byteLength > limits.maxBytes || draft.byteLength <= 0) {
          update(failedAttachment(item));
          warning = "此 Bot 无法读取该格式或大小的附件";
          continue;
        }
        const controller = new AbortController();
        this.upload = { id: localId, controller };
        try {
          const bytes = await this.io.read(draft);
          if (controller.signal.aborted) continue;
          if (!live()) break;
          const ref = await store.uploadAttachment({ fileName: draft.name, mimeType, bytes,
            width: draft.width, height: draft.height, signal: controller.signal,
            onProgress: (sent, total) => { if (total > 0) progress(sent / total); } });
          update({ draft: { ...draft, attachmentId: ref.attachmentId }, ref, upload: { localId, status: "uploaded", progress: 1 } });
        } catch {
          update(failedAttachment(item));
        } finally {
          if (this.upload?.controller === controller) this.upload = undefined;
        }
      }
      return live() ? warning : undefined;
    } catch {
      return live() ? "选择附件失败，请重试" : undefined;
    } finally {
      if (this.operation === operation) {
        this.operation = undefined;
        if (this.current().picking) this.patch(scope, { picking: false }, false);
      }
    }
  }

  async send(scope: string | null, modelOverride?: string) {
    const store = this.store;
    if (!store || !this.live(scope) || this.operation) return;
    const active = store.getSnapshot().active;
    const before = this.current();
    const text = encodeQuotes(before.text, before.quotes);
    const speaking = this.speech && this.speech.getSnapshot().phase !== "idle";
    if (!active || !privateSendState(before, text.length, true, !active.streaming && !active.inFlightRequest, Boolean(speaking)).canSend) return;
    const attachments = before.attachments.flatMap(item => item.ref ? [item.ref] : []);
    if (attachments.length !== before.attachments.length || attachments.length && (!privateAttachmentLimits(active) ||
        attachments.some(ref => !active.attachmentMimeTypes?.some(mime => mime === ref.mimeType)))) return "当前附件不可用，请移除后重试";
    const model = modelOverride ?? active.selectedModel ?? active.context?.chatFeatures?.defaultModel;
    if (attachments.some(ref => isBotChatImageMimeType(ref.mimeType)) && !active.imageModels.some(id => id === model)) return "请选择支持图片的模型";
    if (before.workAsk && (attachments.length || before.quotes.length)) return "追问只能使用文字，请先移除附件或引用。";
    if (!before.workAsk && !attachments.length && !before.quotes.length && store.tryCoordQuery(text)) {
      if (store.supportsCoordTopics() && this.live(scope) && this.current() === before) this.edit(scope, "");
      return;
    }
    const generation = this.generation;
    this.patch(scope, { sending: true }, false);
    const entry = this.entries.get(scope);
    if (!entry?.draft.sending || !this.live(scope, generation)) return;
    const revision = before.quotes.find(q => q.outcome)?.outcome;
    const draftCurrent = () => this.live(scope, generation) && this.entries.get(scope) === entry
      && entry.draft.textRevision === before.textRevision && entry.draft.quotes === before.quotes;
    const outcomeCurrent = () => draftCurrent() && !!revision?.current();
    const result = revision && (!await revision.verify() || !outcomeCurrent())
      ? { ok: false as const, code: "file/conflict", message: "请回原任务重新核对文件版本和权限" }
      : await store.sendMessage(text, { attachments, ...(modelOverride ? { modelOverride } : {}),
      ...((store.work?.enabled || before.workAsk) && { draftCurrent }), ...(before.workAsk && { workAsk: before.workAsk }), ...(revision && { outcomeCurrent }),
      expectedScope: scope, expectedConnectionSerial: this.serial }).catch(() => ({ ok: false as const,
        code: "turn/result-unknown", message: "消息状态待核实，请先检查原请求" }));
    if (result.ok && result.turnId) revision?.link(result.turnId);
    // A deleted draft must stay deleted. Preserve edits, including edits back to the same string.
    const target = this.entries.get(scope);
    if (!target || target !== entry || !target.draft.sending) return;
    const current = target.draft;
    const expired = !result.ok && (result.code === "attachment/expired" || result.code === "attachment/not-found");
    target.draft = { ...current, sending: false,
      ...(result.ok && before.textRevision === current.textRevision && { text: "", selection: caret(""), textRevision: ++this.revision, workAsk: undefined }),
      ...(result.ok && { quotes: current.quotes.filter(q => !before.quotes.includes(q)) }),
      ...(result.ok || expired ? { attachments: current.attachments.flatMap(item => {
        if (!before.attachments.includes(item)) return [item];
        if (expired) return [failedAttachment(item)];
        this.io.release(item.draft);
        return [];
      }) } : {}),
      revision: ++this.revision,
    };
    if (scope === this.scope) this.publish();
    if (!result.ok && this.live(scope, generation)) return result.message;
  }
}
