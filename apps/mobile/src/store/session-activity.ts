/** On-demand session activity. No subscriptions, timers, or model-consuming reads. */
import type { SessionActivityValue, SessionJobOutputValue, SessionRecord } from "@dsh-mobile/protocol";
import type { ChatReducer, ChatViewState } from "../contracts/chat.ts";
import type { AppDependencies } from "./deps.ts";
import type { AppStore } from "./store.ts";
import { describeError, errorCodeOf } from "./logic.ts";

export type ActivityStatus = "idle" | "loading" | "ready" | "offline" | "unsupported" | "error";
export interface SessionActivityState {
  sessionActivity: { status: ActivityStatus; value: SessionActivityValue | null; error?: string };
  subagentDetail: { subagentId: string; status: ActivityStatus; chat: ChatViewState | null; loadingOlder: boolean; truncated?: boolean; error?: string } | null;
  jobDetail: { jobId: string; status: ActivityStatus; value: SessionJobOutputValue | null; cancelling: boolean; cancelStatus?: "requested" | "already-finished"; error?: string } | null;
}
export interface SessionActivityActions {
  refreshSessionActivity(): Promise<void>;
  openSubagentDetail(id: string): Promise<void>;
  refreshSubagentDetail(): Promise<void>;
  loadOlderSubagentHistory(): Promise<void>;
  closeSubagentDetail(): void;
  openJobDetail(id: string): Promise<void>;
  refreshJobOutput(): Promise<void>;
  cancelActivityJob(id: string): Promise<boolean>;
  closeJobDetail(): void;
}
export const INITIAL_ACTIVITY: SessionActivityState = {
  sessionActivity: { status: "idle", value: null }, subagentDetail: null, jobDetail: null,
};
const MAX_OUTPUT_CHARS = 128 * 1024;
const MAX_OUTPUT_CHUNKS = 512;

/** Offset overlap is resolved by absolute byte positions, never concatenated twice. */
export function mergeJobOutput(previous: SessionJobOutputValue | null, next: SessionJobOutputValue): SessionJobOutputValue {
  const combined = [...(previous?.chunks ?? []), ...next.chunks];
  const byOffset = new Map(combined.map((chunk) => [chunk.at, chunk]));
  const chunks = [...byOffset.values()].sort((a, b) => a.at - b.at);
  let total = chunks.reduce((sum, chunk) => sum + chunk.text.length, 0);
  let clipped = false;
  while (chunks.length > 1 && (chunks.length > MAX_OUTPUT_CHUNKS || total > MAX_OUTPUT_CHARS)) {
    total -= chunks.shift()!.text.length;
    clipped = true;
  }
  if (chunks[0] && total > MAX_OUTPUT_CHARS) {
    // Keep byte offsets authoritative: discard the oversized chunk as a unit.
    chunks.shift(); clipped = true;
  }
  if (clipped && chunks[0]) chunks[0] = { ...chunks[0], gapBefore: true };
  return { ...next, chunks, lossy: next.lossy || previous?.lossy === true || clipped };
}

type Scope = { hostId: string; sessionId: string; generation: number; epoch: number };
export function createSessionActivityController(
  deps: AppDependencies,
  set: (patch: Partial<AppStore>) => void,
  get: () => AppStore,
  isDisposed: () => boolean,
): { actions: SessionActivityActions; reset(status?: ActivityStatus): void } {
  let epoch = 0;
  let listFlight: object | null = null;
  let childFlight: object | null = null;
  let outputFlight: object | null = null;
  let killFlight: object | null = null;
  let childReducer: ChatReducer | null = null;
  let childRecords: SessionRecord[] = [];
  let childBefore: number | undefined;
  function scope(): Scope | null {
    const state = get();
    return !isDisposed() && state.phase.kind === "ready" && state.currentHostId !== null && state.activeSessionId !== null
      ? { hostId: state.currentHostId, sessionId: state.activeSessionId, generation: state.phase.generation, epoch } : null;
  }
  function current(captured: Scope): boolean {
    const active = scope();
    return active !== null && Object.keys(captured).every((key) => captured[key as keyof Scope] === active[key as keyof Scope]);
  }
  function availability(cap: string, method: unknown): ActivityStatus | null {
    if (scope() === null) return "offline";
    return typeof method === "function" && deps.client.capabilities?.includes(cap) ? null : "unsupported";
  }
  function failure(error: unknown): ActivityStatus {
    const code = errorCodeOf(error);
    return code?.includes("unsupported") || code === "protocol/unknown-method" ? "unsupported" : "error";
  }
  function verifySession(value: { sessionId: string }, captured: Scope): void {
    if (value.sessionId !== captured.sessionId) throw new Error("会话活动响应与当前会话不匹配");
  }
  function reset(status: ActivityStatus = "idle"): void {
    epoch++; listFlight = childFlight = outputFlight = killFlight = null;
    childReducer = null; childRecords = []; childBefore = undefined;
    set({ sessionActivity: { status, value: null }, subagentDetail: null, jobDetail: null });
  }
  const actions: SessionActivityActions = {
    async refreshSessionActivity() {
      if (listFlight !== null) return;
      const unavailable = availability("session/activity", deps.client.sessionActivity);
      if (unavailable) { set({ sessionActivity: { status: unavailable, value: null } }); return; }
      const captured = scope()!; const token = {}; listFlight = token;
      set({ sessionActivity: { ...get().sessionActivity, status: "loading", error: undefined } });
      try {
        const value = await deps.client.sessionActivity!(captured.sessionId);
        if (!current(captured) || listFlight !== token) return;
        verifySession(value, captured);
        set({ sessionActivity: { status: "ready", value } });
      } catch (error) {
        if (current(captured) && listFlight === token) set({ sessionActivity: { ...get().sessionActivity, status: failure(error), error: describeError(error) } });
      } finally { if (listFlight === token) listFlight = null; }
    },
    async openSubagentDetail(id) {
      actions.closeSubagentDetail();
      set({ subagentDetail: { subagentId: id, status: "idle", chat: null, loadingOlder: false } });
      await actions.refreshSubagentDetail();
    },
    async refreshSubagentDetail() {
      const detail = get().subagentDetail;
      if (detail === null || childFlight !== null) return;
      const unavailable = availability("session/activity/history", deps.client.subagentHistory);
      if (unavailable) { set({ subagentDetail: { ...detail, status: unavailable, loadingOlder: false } }); return; }
      const captured = scope()!; const token = {}; childFlight = token;
      set({ subagentDetail: { ...detail, status: "loading", error: undefined } });
      try {
        const value = await deps.client.subagentHistory!({ sessionId: captured.sessionId, childSessionId: detail.subagentId, maxMessages: 50 });
        if (!current(captured) || childFlight !== token) return;
        verifySession(value, captured);
        if (value.childSessionId !== detail.subagentId) throw new Error("子代理历史响应不匹配");
        // The opening window is authoritative within its own range. Keep only
        // already-loaded older records, then replay the union chronologically:
        // a newer compaction/replace can remove old nodes without resurrecting them.
        const floor = value.records.length > 0 ? Math.min(...value.records.map((record) => record.event.seq)) : undefined;
        const priorEnd = childRecords.at(-1)?.event.seq;
        const disjoint = floor !== undefined && priorEnd !== undefined && floor > priorEnd + 1;
        // If more than an entire window appeared since the last read, do not
        // present two disjoint windows as a complete transcript. Start at the
        // new window so normal beforeSeq pagination can recover the gap.
        const retained = floor === undefined || disjoint ? [] : childRecords.filter((record) => record.event.seq < floor);
        childRecords = [...retained, ...value.records].sort((a, b) => a.event.seq - b.event.seq);
        const hasMore = retained.length > 0 ? detail.chat?.hasMore ?? value.hasMore : value.hasMore;
        childReducer = deps.createChatReducer(detail.subagentId);
        childReducer.applySnapshot({ cursor: value.cursor, records: childRecords, hasMore, projections: {} }, detail.subagentId);
        childBefore = childRecords[0]?.event.seq;
        set({ subagentDetail: { subagentId: detail.subagentId, status: "ready", chat: childReducer.getState(), loadingOlder: false, truncated: detail.truncated || value.truncated || disjoint } });
      } catch (error) {
        if (current(captured) && childFlight === token) set({ subagentDetail: { ...detail, status: failure(error), error: describeError(error), loadingOlder: false } });
      } finally { if (childFlight === token) childFlight = null; }
    },
    async loadOlderSubagentHistory() {
      const detail = get().subagentDetail;
      if (detail === null || detail.chat === null || !detail.chat.hasMore || childReducer === null || childFlight !== null) return;
      const unavailable = availability("session/activity/history", deps.client.subagentHistory);
      if (unavailable) { set({ subagentDetail: { ...detail, status: unavailable } }); return; }
      const captured = scope()!; const token = {}; childFlight = token;
      const target = childReducer;
      const beforeSeq = childBefore ?? detail.chat.cursor + 1;
      set({ subagentDetail: { ...detail, loadingOlder: true, error: undefined } });
      try {
        const value = await deps.client.subagentHistory!({ sessionId: captured.sessionId, childSessionId: detail.subagentId, throughSeq: detail.chat.cursor, beforeSeq, maxMessages: 50 });
        if (!current(captured) || childFlight !== token) return;
        verifySession(value, captured);
        if (value.childSessionId !== detail.subagentId || value.cursor !== detail.chat.cursor) throw new Error("子代理历史分页水位不匹配");
        // Empty/non-advancing pages cannot be retried indefinitely.
        const advancing = value.records.some((record) => record.event.seq < beforeSeq);
        const records = new Map([...value.records, ...childRecords].map((record) => [record.event.seq, record]));
        childRecords = [...records.values()].sort((a, b) => a.event.seq - b.event.seq);
        // Replay newer replacement events after the newly loaded older page.
        // A simple prepend would otherwise resurrect messages shadowed by compaction.
        target.applySnapshot({ records: childRecords, cursor: detail.chat.cursor, hasMore: value.hasMore && advancing, projections: {} }, detail.subagentId);
        childBefore = childRecords[0]?.event.seq;
        set({ subagentDetail: { ...detail, status: "ready", chat: target.getState(), loadingOlder: false, truncated: detail.truncated || value.truncated } });
      } catch (error) {
        if (current(captured) && childFlight === token) set({ subagentDetail: { ...detail, status: failure(error), error: describeError(error), loadingOlder: false } });
      } finally { if (childFlight === token) childFlight = null; }
    },
    closeSubagentDetail() { childFlight = null; childReducer = null; childRecords = []; childBefore = undefined; set({ subagentDetail: null }); },
    async openJobDetail(id) {
      actions.closeJobDetail();
      set({ jobDetail: { jobId: id, status: "idle", value: null, cancelling: false } });
      await actions.refreshJobOutput();
    },
    async refreshJobOutput() {
      const detail = get().jobDetail;
      if (detail === null || outputFlight !== null) return;
      const unavailable = availability("session/job/output", deps.client.jobOutput);
      if (unavailable) { set({ jobDetail: { ...detail, status: unavailable } }); return; }
      const captured = scope()!; const token = {}; outputFlight = token;
      set({ jobDetail: { ...detail, status: "loading", error: undefined } });
      try {
        const value = await deps.client.jobOutput!({ sessionId: captured.sessionId, jobId: detail.jobId, ...(detail.value ? { from: detail.value.next } : {}), maxBytes: 32 * 1024 });
        if (!current(captured) || outputFlight !== token) return;
        verifySession(value, captured);
        if (value.job.id !== detail.jobId || value.job.owner !== captured.sessionId) throw new Error("后台任务输出响应不匹配");
        set({ jobDetail: { ...get().jobDetail!, status: "ready", value: mergeJobOutput(detail.value, value) } });
      } catch (error) {
        if (current(captured) && outputFlight === token) set({ jobDetail: { ...get().jobDetail!, status: failure(error), error: describeError(error) } });
      } finally { if (outputFlight === token) outputFlight = null; }
    },
    async cancelActivityJob(id) {
      const detail = get().jobDetail;
      if (detail?.jobId !== id || killFlight !== null) return false;
      const unavailable = availability("session/job/kill", deps.client.killJob);
      if (unavailable) { set({ jobDetail: { ...detail, status: unavailable } }); return false; }
      const captured = scope()!; const token = {}; killFlight = token;
      set({ jobDetail: { ...detail, cancelling: true, error: undefined, cancelStatus: undefined } });
      try {
        const value = await deps.client.killJob!({ sessionId: captured.sessionId, jobId: id });
        if (!current(captured) || killFlight !== token) return false;
        verifySession(value, captured);
        if (value.jobId !== id) throw new Error("取消任务响应不匹配");
        // Keep the observed status until a later read proves completion.
        set({ jobDetail: { ...get().jobDetail!, cancelling: false, cancelStatus: value.status } });
        return true;
      } catch (error) {
        if (current(captured) && killFlight === token) set({ jobDetail: { ...get().jobDetail!, cancelling: false, error: describeError(error) } });
        return false;
      } finally { if (killFlight === token) killFlight = null; }
    },
    closeJobDetail() { outputFlight = killFlight = null; set({ jobDetail: null }); },
  };
  return { actions, reset };
}
