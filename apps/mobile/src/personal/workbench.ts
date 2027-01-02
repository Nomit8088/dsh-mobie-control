import {
  CAP_PENDING_INTERACTION_KEY,
  TERMINAL_METHODS,
  isPersonalResourceId,
  isTerminalEventType,
  parsePersonalScope,
  parseTerminalAttachValue,
  parseTerminalCreateValue,
  parseTerminalEnvironmentValue,
  parseTerminalEventFrame,
  parseTerminalHandBackValue,
  parseTerminalListValue,
  parseTerminalShellsValue,
  platformInteger,
  type MethodValueMap,
  type SessionListPageValue,
  type SessionPage,
  type TerminalEventFrame,
} from "@dsh-mobile/protocol";
import type { TerminalTransport } from "../store/terminal.ts";
import { createChatReducer } from "../chat/index.ts";
import type { ChatReducer, ChatViewState } from "../contracts/chat.ts";
import { businessRecord } from "../protocol/platform-client.ts";
import { prepareSessionResume } from "../protocol/session-resume.ts";
import { isAssistantInner, isSessionRecord } from "../store/platform-business/parsers.ts";
import { homeTaskSnapshot, hostTaskSource, type HomeTask } from "../store/home-tasks.ts";
import { hostOverview } from "../store/host-home-tasks.ts";
import type { PersonalClient } from "./access.ts";
import { pendingOperation, PersonalOperations, type OperationRecord } from "./operations.ts";
import { PersonalPending, permitted, readPersonalCards, type PersonalCard, type PersonalDecision } from "./sensitive/pending.ts";
import { PersonalFiles } from "./sensitive/files.ts";
import { createPersonalAlerts, type PersonalAlerts } from "./alerts.ts";
import { PersonalCache } from "./cache.ts";

export interface Session {
  sessionId: string; title: string; canSend: boolean; canApprove: boolean; canAnswer: boolean; canReadFiles: boolean;
  running?: boolean; updatedAt?: number;
}
export type PersonalPendingTarget = Pick<PersonalCard, "kind" | "pendingId" | "interactionKey">;
interface WorkbenchState {
  sessions: Session[]; operations: OperationRecord[]; chat?: ChatViewState; pending: boolean; error?: string;
  pendingRevision: number; settlement?: string; subscriptionKey?: string;
  initialPending?: PersonalPendingTarget;
}
const empty = (): WorkbenchState => ({ sessions: [], operations: [], pending: false, pendingRevision: 0 });
const malformed = () => new Error("protocol/bad-frame");
const token = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(v);

async function listSessions(client: PersonalClient, current?: () => boolean) {
  const sessions = new Map<string, Session>();
  let cursor: string | undefined, total: number | undefined;
  do {
    const page = await client.read("session/list/page", { limit: 50, ...(cursor && { cursor }) }) as
      SessionListPageValue & { actionsBySession: Record<string, unknown> };
    client.check();
    if (current && !current()) throw new Error("permission/denied");
    if (!page || !Array.isArray(page.items) || page.items.length > 50 || !platformInteger(page.total)
      || sessions.size + page.items.length > page.total || (total !== undefined && total !== page.total) || typeof page.hasMore !== "boolean"
      || (page.hasMore ? !token(page.nextCursor) || !page.items.length : page.nextCursor !== undefined)
      || !businessRecord(page.actionsBySession) || Object.keys(page.actionsBySession).length !== page.items.length) throw malformed();
    total = page.total;
    for (const item of page.items) {
      if (!isPersonalResourceId(item?.sessionId) || sessions.has(item.sessionId)
        || !Object.hasOwn(page.actionsBySession, item.sessionId)) throw malformed();
      const rule = { type: "session", id: item.sessionId, actions: page.actionsBySession[item.sessionId] };
      const actions = parsePersonalScope({ rules: [rule] }, "workbench")?.rules[0]?.actions;
      if (!actions) throw malformed();
      sessions.set(item.sessionId, { sessionId: item.sessionId, title: typeof item.title === "string" && item.title.trim() || "未命名会话",
        ...(typeof item.running === "boolean" && { running: item.running }), ...(platformInteger(item.updatedAt) && { updatedAt: item.updatedAt }),
        canSend: client.supports("session/send") && actions.includes("session.send"),
        canApprove: actions.includes("pending.approval") && client.supports("pending/list") && client.supports("approval/respond"),
        canAnswer: actions.includes("pending.question") && client.supports("pending/list") && client.supports("question/respond"),
        canReadFiles: actions.includes("file.read") && client.supports("file/list") && client.supports("file/stat")
          && client.supports("file/read") && client.supports("file/read/abort") });
    }
    cursor = page.nextCursor;
  } while (cursor);
  if (sessions.size !== total) throw malformed();
  return [...sessions.values()];
}

/** All transient data belongs to exactly one authenticated socket. */
export class PersonalWorkbench {
  readonly client: PersonalClient;
  readonly operations: PersonalOperations;
  readonly cache: PersonalCache;
  readonly alerts: PersonalAlerts;
  private state = empty();
  private listeners = new Set<() => void>();
  private follow?: { subId: string; reducer: ChatReducer };
  private pending?: PersonalPending;
  private deliverables?: PersonalFiles;
  private opening?: { sessionId: string; events: Record<string, unknown>[] };
  private retired = false;
  private selection = 0;
  private writing?: { operationId?: string; onReserved?: (id: string) => void };
  private resyncing = false;
  private homeRead = 0;
  private home?: { items: readonly HomeTask[]; state: WorkbenchState; expiresAt: number };
  private freshList = false;
  private readonly terminalEventListeners = new Set<(frame: TerminalEventFrame) => void>();
  private readonly terminalDisconnectListeners = new Set<(reason: string) => void>();

  constructor(client: PersonalClient) {
    this.client = client;
    this.operations = new PersonalOperations(client, record => {
      if (this.writing) {
        this.writing.operationId = record.operationId;
        this.writing.onReserved?.(record.operationId);
      }
      this.record(record);
    });
    this.cache = new PersonalCache(client);
    this.alerts = createPersonalAlerts(client);
  }

  getSnapshot = () => this.state;
  pendingCount = () => this.state.operations.filter(pendingOperation).length + Number(!!this.writing && !this.writing.operationId)
    + (this.deliverables?.savingCount() ?? 0);
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(patch: Partial<WorkbenchState>) {
    if (this.retired) return;
    this.state = { ...this.state, ...patch };
    this.listeners.forEach(listener => listener());
  }

  private record(row: OperationRecord) {
    const operations = [...this.state.operations];
    const index = operations.findIndex(r => r.operationId === row.operationId);
    if (index >= 0 && !pendingOperation(operations[index]!)) return;
    operations[index < 0 ? operations.length : index] = row;
    this.publish({ operations });
  }

  dispose() {
    this.retired = true;
    for (const listener of this.terminalDisconnectListeners) {
      try { listener("disconnected"); } catch { /* ignore */ }
    }
    this.terminalDisconnectListeners.clear();
    this.terminalEventListeners.clear();
    this.clearHomeTasks();
    this.selection++;
    this.cache.clear();
    this.alerts.dispose();
    this.pending?.invalidate();
    this.deliverables?.cancel();
    this.pending = this.deliverables = undefined;
    this.follow = this.opening = undefined;
    this.state = empty();
    this.listeners.forEach(listener => listener());
    this.listeners.clear();
  }

  async load(preferred?: string) {
    this.back();
    const generation = this.selection;
    this.publish(empty());
    const sessions = await listSessions(this.client);
    if (this.retired || generation !== this.selection) return;
    // A disabled or locked optional cache cannot authorize a read, nor should it prevent an authenticated online view.
    await this.cache.sync(sessions.map(s => s.sessionId)).catch(() => this.cache.clear());
    if (this.retired || generation !== this.selection) return;
    const operations = await this.operations.recover();
    this.client.check();
    if (this.retired || generation !== this.selection) return;
    this.freshList = true;
    this.publish({ sessions, operations });
    const id = preferred ? sessions.find(s => s.sessionId === preferred)?.sessionId : sessions.length === 1 ? sessions[0]?.sessionId : undefined;
    if (id) await this.open(id);
  }

  async recover() {
    if (this.writing || this.retired) throw new Error("operation/conflict");
    const before = this.state.operations;
    const operations = await this.operations.recover();
    this.client.check();
    if (this.state.operations === before) return this.publish({ operations });
    // Another action may have reserved a different operation while the lookup was in flight.
    const pending = new Set(before.filter(pendingOperation).map(r => r.operationId));
    for (const row of operations) if (pending.has(row.operationId)) this.record(row);
  }

  private release(subId: string) {
    if (this.client.supports("session/unsubscribe")) void this.client.read("session/unsubscribe", { subId }).catch(() => {});
  }

  clearHomeTasks() {
    ++this.homeRead;
    this.home = undefined;
  }

  /** Direct connections use only this socket's list and journal, never a managed account lease. */
  async readHomeTasks() {
    this.clearHomeTasks();
    const ticket = this.homeRead, before = this.state;
    const current = () => !this.retired && ticket === this.homeRead && before === this.state && !this.follow && !this.opening;
    if (!current()) throw new Error("permission/denied");
    this.client.check();
    const reuse = this.freshList;
    this.freshList = false;
    const directory = reuse ? before.sessions : await listSessions(this.client, current);
    if (!current()) throw new Error("permission/denied");
    const original = new Map(before.sessions.map(s => [s.sessionId, s]));
    const sessions = directory.flatMap(row => {
      const known = original.get(row.sessionId);
      return known ? [{ ...row, canApprove: known.canApprove && row.canApprove, canAnswer: known.canAnswer && row.canAnswer }] : [];
    });
    const cards = sessions.some(s => s.canApprove || s.canAnswer)
      ? await readPersonalCards(this.client, sessions, current).catch(() => undefined) : undefined;
    this.client.check();
    if (!current()) throw new Error("permission/denied");
    const { bindingId, grantRev, name, targetId } = this.client.binding;
    const hostId = JSON.stringify(["personal", targetId, bindingId, grantRev, this.client.connectionId]);
    const now = Date.now();
    // The personal parser has verified every interaction key. This flag only controls the local projection.
    const overview = hostOverview({ hostId, bindingId, sessions, checkedAt: now,
      decisions: cards?.items.filter(card => !this.alreadyHandled(card)), caps: [CAP_PENDING_INTERACTION_KEY] });
    const source = hostTaskSource({ hostId, revision: hostId, label: name, offline: false }, overview, now);
    const snapshot = homeTaskSnapshot([source], now);
    this.home = { items: snapshot.items, state: before, expiresAt: now + 90_000 };
    return snapshot;
  }

  async openHomeTask(item: HomeTask) {
    if (this.retired || this.home?.state !== this.state || !this.home.items.includes(item) || item.origin.kind !== "host"
      || Math.min(item.expiresAt ?? Infinity, this.home.expiresAt) <= Date.now()) {
      throw new Error("permission/denied");
    }
    this.client.check();
    const { sessionId, pending } = item.origin;
    if (pending && !pending.interactionKey) throw new Error("permission/denied");
    return this.open(sessionId, pending && { kind: pending.kind, pendingId: pending.pendingId, interactionKey: pending.interactionKey! });
  }

  back() {
    this.clearHomeTasks();
    this.freshList = false;
    if (this.follow) this.alerts.clear();
    this.pending?.invalidate();
    this.deliverables?.cancel();
    this.pending = this.deliverables = undefined;
    this.selection++;
    const previous = this.follow;
    this.follow = this.opening = undefined;
    this.publish({ chat: undefined, subscriptionKey: undefined, initialPending: undefined, pending: false, error: undefined, settlement: undefined,
      pendingRevision: this.state.pendingRevision + 1 });
    if (previous) this.release(previous.subId);
  }

  async open(sessionId: string, initialPending?: PersonalPendingTarget) {
    const session = this.state.sessions.find(s => s.sessionId === sessionId);
    if (!session) throw new Error("permission/denied");
    this.back();
    const opening = { sessionId, events: [] as Record<string, unknown>[] };
    this.opening = opening;
    const resume = prepareSessionResume(this.client.caps ?? [], sessionId);
    let subId: string | undefined;
    try {
      const value = await this.client.read("session/subscribe", { sessionId, assistantStream: true, maxMessages: 40,
        ...resume.args }) as MethodValueMap["session/subscribe"];
      this.client.check();
      if (!token(value?.subId)) throw malformed();
      subId = value.subId;
      if (this.opening !== opening || this.retired) return;
      const snapshot = resume.restore(value);
      if (!snapshot || businessRecord(snapshot.header)?.id !== sessionId || !Number.isSafeInteger(snapshot.cursor)
        || snapshot.cursor < -1 || typeof snapshot.hasMore !== "boolean" || !Array.isArray(snapshot.records)
        || (snapshot.cursor === -1 && (snapshot.records.length || snapshot.hasMore))
        || !snapshot.records.every((r, i, all) => isSessionRecord(r) && r.event.seq === snapshot.cursor + 1 - all.length + i)) throw malformed();
      const reducer = createChatReducer(sessionId);
      reducer.applySnapshot(snapshot, sessionId);
      if (reducer.getState().resyncRequired) throw malformed();
      this.follow = { subId, reducer };
      if (session.canApprove || session.canAnswer) this.pending = new PersonalPending(this.client, session);
      if (session.canReadFiles) this.deliverables = new PersonalFiles(this.client, sessionId, () => this.follow?.reducer === reducer && !this.retired);
      this.opening = undefined;
      subId = undefined;
      // React may coalesce the intermediate empty view with a new subscription to the same session.
      this.publish({ chat: reducer.getState(), subscriptionKey: `${this.client.connectionId}:${this.selection}`, initialPending,
        pending: snapshot.projections?.pendingOnHost === true });
      for (const frame of opening.events) this.receive(frame);
    } finally {
      if (this.opening === opening) this.opening = undefined;
      if (subId && subId !== this.follow?.subId) this.release(subId);
    }
  }

  receive(value: unknown) {
    const frame = businessRecord(value);
    if (this.retired || !frame) return;
    if (isTerminalEventType(frame.t)) {
      try {
        const parsed = parseTerminalEventFrame(frame);
        for (const listener of this.terminalEventListeners) {
          try { listener(parsed); } catch { /* ignore */ }
        }
      } catch {
        // Ignore malformed terminal event frame.
      }
      return;
    }
    const { opening, follow } = this;
    if (opening && (opening.sessionId === frame.sessionId || frame.t === "sub_end")) {
      if (opening.events.length >= 64) throw malformed();
      opening.events.push(frame);
      return;
    }
    if (!follow || frame.subId !== follow.subId) return;
    const { reducer } = follow;
    const sessionId = reducer.getState().sessionId;
    if (frame.t !== "sub_end" && frame.sessionId !== sessionId) return;
    if (frame.t === "pending_on_host" && typeof frame.pending === "boolean") {
      this.pending?.invalidate();
      return this.publish({ pending: frame.pending, pendingRevision: this.state.pendingRevision + 1 });
    }
    if (frame.t === "interaction/closed" || frame.t === "approval/request" || frame.t === "question/request") {
      const session = this.state.sessions.find(s => s.sessionId === sessionId);
      const closed = frame.t === "interaction/closed";
      const kind = closed ? frame.kind : frame.t === "approval/request" ? "approval" : "question";
      if (!this.pending || !session || !permitted(session, kind) || !isPersonalResourceId(frame.interactionKey)
        || !isPersonalResourceId(frame.pendingId)) return;
      if (!closed && (frame.agentId !== sessionId || !isPersonalResourceId(frame.callId))) return;
      this.alerts.receive(frame);
      this.pending.invalidate(closed ? frame.interactionKey : undefined);
      const outcome = businessRecord(frame.outcome)?.value;
      const settlement = closed && frame.reason === "settled" && frame.outcomeSource === "durable"
        && kind === "approval" && (outcome === "allowed-once" || outcome === "rejected")
        ? `电脑记录的审批结果为${outcome === "allowed-once" ? "允许一次" : "拒绝"}${frame.external === true ? "（其他端处理）" : ""}`
        : closed ? "待办已关闭，请以电脑上的实际结果为准。" : undefined;
      return this.publish({ pending: !closed, pendingRevision: this.state.pendingRevision + 1, settlement });
    }
    if (frame.t === "assistant" && isAssistantInner(frame.frame)) reducer.applyAssistant(frame.frame);
    else if (frame.t === "event") {
      const record = { type: "event", event: frame.event };
      if (!isSessionRecord(record) || frame.seq !== record.event.seq) throw malformed();
      reducer.applyEvent(record.event, { truncated: frame.truncated === true });
    } else if (frame.t === "sub_end") {
      this.alerts.clear();
      this.follow = undefined; // The host has already retired this handle.
      reducer.markResyncRequired("subscription-ended");
    }
    else throw malformed();
    const chat = reducer.getState();
    if (!chat.resyncRequired && frame.t === "event" && frame.seq === chat.lastSeq) this.alerts.receive(frame);
    if (!chat.resyncRequired) return this.publish({ chat });
    if (this.resyncing) throw malformed();
    this.resyncing = true;
    void this.open(sessionId).catch(() => this.publish({ error: "会话同步中断，请重新打开。" }))
      .finally(() => { this.resyncing = false; });
  }

  async older() {
    const reducer = this.follow?.reducer;
    if (!reducer) return;
    const { sessionId, cursor, hasMore } = reducer.getState();
    const beforeSeq = reducer.getHistoryBeforeSeq();
    if (!hasMore || beforeSeq === null || beforeSeq <= 0) return;
    const page = await this.client.read("session/history", { sessionId, throughSeq: cursor, beforeSeq, maxMessages: 40 }) as SessionPage;
    this.client.check();
    if (this.follow?.reducer !== reducer || reducer.getHistoryBeforeSeq() !== beforeSeq) return;
    if (!Array.isArray(page?.records) || !page.records.length || typeof page.hasMore !== "boolean"
      || !page.records.every((r, i, all) => isSessionRecord(r) && r.event.seq === beforeSeq - all.length + i)) throw malformed();
    reducer.prependHistory(page);
    this.publish({ chat: reducer.getState() });
  }

  async send(text: string, subscriptionKey = this.state.subscriptionKey, onReserved?: (id: string) => void) {
    const selected = this.state.sessions.find(s => s.sessionId === this.state.chat?.sessionId);
    if (!selected?.canSend || !subscriptionKey || subscriptionKey !== this.state.subscriptionKey) throw new Error("permission/denied");
    if (this.writing || this.state.operations.some(r => r.method === "session/send" && r.resourceId === selected.sessionId
      && pendingOperation(r))) throw new Error("operation/conflict");
    this.writing = { onReserved };
    const generation = this.selection;
    try {
      const record = await this.operations.send(selected.sessionId, text, () => this.selection === generation && !this.retired);
      this.record(record);
      return record;
    } finally { this.writing = undefined; }
  }

  private alreadyHandled(card: PersonalCard) {
    return this.state.operations.some(r => r.resourceId === card.sessionId && r.pendingId === card.pendingId && r.method === `${card.kind}/respond`
      && (pendingOperation(r) || r.interactionKey === card.interactionKey && r.status !== "not_dispatched"));
  }

  async cards() {
    const pending = this.pending;
    if (!pending) throw new Error("permission/denied");
    const cards = await pending.list();
    this.client.check();
    if (pending !== this.pending) throw new Error("permission/denied");
    return cards.filter(c => !this.alreadyHandled(c));
  }

  dismissCards() { this.pending?.invalidate(); }

  async respond(card: PersonalCard, decision: PersonalDecision) {
    const pending = this.pending;
    if (!pending || this.writing) throw new Error("permission/denied");
    this.writing = {};
    try {
      const record = await pending.submit(this.operations, card, decision);
      this.record(record);
      return record;
    } finally { this.writing = undefined; }
  }

  files() {
    this.client.check();
    if (!this.deliverables) throw new Error("permission/denied");
    return this.deliverables;
  }

  supportsTerminal(): boolean {
    return !this.retired && TERMINAL_METHODS.every((method) => this.client.supports(method));
  }

  createTerminalTransport(): TerminalTransport {
    const scopeKey = `personal:${this.client.binding.bindingId}:${this.client.binding.grantRev}:${this.client.connectionId}`;
    const check = () => {
      if (this.retired) throw new Error("authority/unavailable");
      this.client.check();
    };
    return {
      scopeKey,
      available: this.supportsTerminal(),
      list: async (sessionId) => {
        check();
        const res = await this.client.read("terminal/list", { sessionId });
        check();
        return parseTerminalListValue(res);
      },
      environment: async (sessionId) => {
        check();
        const res = await this.client.read("terminal/environment", { sessionId });
        check();
        return parseTerminalEnvironmentValue(res);
      },
      shells: async (sessionId) => {
        check();
        const res = await this.client.read("terminal/shells", { sessionId });
        check();
        return parseTerminalShellsValue(res);
      },
      create: async (args) => {
        check();
        const res = await this.client.read("terminal/create", args);
        check();
        return parseTerminalCreateValue(res);
      },
      rename: async (args) => {
        check();
        await this.client.read("terminal/rename", args);
        check();
      },
      close: async (args) => {
        check();
        await this.client.read("terminal/close", args);
        check();
      },
      handBack: async (args) => {
        check();
        const res = await this.client.read("terminal/hand-back", args);
        check();
        return parseTerminalHandBackValue(res);
      },
      attach: async (args) => {
        check();
        const res = await this.client.read("terminal/attach", args);
        check();
        return parseTerminalAttachValue(res);
      },
      detach: async (args) => {
        if (this.retired) return;
        await this.client.read("terminal/detach", args);
      },
      input: async (args) => {
        check();
        const res = await this.client.read("terminal/input", args);
        return { accepted: (res as { accepted?: boolean } | null)?.accepted === true };
      },
      resize: async (args) => {
        check();
        const res = await this.client.read("terminal/resize", args);
        return { accepted: (res as { accepted?: boolean } | null)?.accepted === true };
      },
      subscribeEvents: (listener) => {
        this.terminalEventListeners.add(listener);
        return () => {
          this.terminalEventListeners.delete(listener);
        };
      },
      subscribeDisconnect: (listener) => {
        this.terminalDisconnectListeners.add(listener);
        return () => {
          this.terminalDisconnectListeners.delete(listener);
        };
      },
    };
  }

  async create(workspaceId: string) {
    if (this.retired || this.writing || this.state.operations.some(r => r.method === "session/create" && pendingOperation(r))) {
      throw new Error("operation/conflict");
    }
    this.writing = {};
    const generation = this.selection;
    try {
      const record = await this.operations.create(workspaceId, () => this.selection === generation && !this.retired);
      this.record(record);
      if (!this.retired && generation === this.selection && record.resultId) await this.load(record.resultId);
      return record;
    } finally { this.writing = undefined; }
  }
}
