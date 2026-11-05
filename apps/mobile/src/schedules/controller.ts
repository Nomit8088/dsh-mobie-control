/** Per-screen schedule operations. Reads and confirmations never survive scope retirement. */
import { scheduleRecordOf, type ScheduleCatalogEntry, type ScheduleHistoryValue, type ScheduleStatus,
  type ScheduleTransitionArgs, type ScheduleUpdateArgs } from "@dsh-mobile/protocol";
import type { AppStoreApi } from "../store/store.ts";
import { describeError, errorCodeOf } from "../store/logic.ts";
import { createScheduleDraft, draftIsStale, sameScheduleRecord, scheduleDraftArgs, scheduleDraftProblem,
  scheduleIdentity, type ScheduleAction, type ScheduleDraft } from "./model.ts";
import { readScheduleScope, sameScheduleScope, type ScheduleScope } from "./scope.ts";

type Capability = "read" | "history" | "update" | ScheduleAction;
export interface ScheduleConfirmation { action: ScheduleAction; entry: ScheduleCatalogEntry; epoch: number }
export interface SchedulesSnapshot {
  epoch: number; online: boolean; capabilities: Record<Capability, boolean>;
  schedules: ScheduleCatalogEntry[] | null; selected: ScheduleCatalogEntry | null;
  history: ScheduleHistoryValue | null; loading: boolean; detailLoading: boolean; detailUnavailable: boolean; historyLoading: boolean;
  busy: boolean; error?: string; historyError?: string; notice?: string;
  draft: ScheduleDraft | null; confirmation: ScheduleConfirmation | null;
}
function capabilities(scope: ScheduleScope | null): Record<Capability, boolean> {
  const client = scope?.client;
  const has = (name: Capability, method: unknown) => !!client?.capabilities?.includes(`schedule/${name}`) && typeof method === "function";
  return { read: has("read", client?.scheduleCatalog) && typeof client?.scheduleGet === "function",
    history: has("history", client?.scheduleHistory), update: has("update", client?.scheduleUpdate),
    delete: has("delete", client?.scheduleDelete), pause: has("pause", client?.schedulePause),
    resume: has("resume", client?.scheduleResume), run: has("run", client?.scheduleRun) };
}
function initial(epoch: number, scope: ScheduleScope | null): SchedulesSnapshot {
  return { epoch, online: scope !== null, capabilities: capabilities(scope), schedules: null, selected: null,
    history: null, loading: false, detailLoading: false, detailUnavailable: false, historyLoading: false, busy: false, draft: null, confirmation: null };
}
function allowed(action: ScheduleAction, status: ScheduleStatus): boolean {
  return action === "pause" ? status === "active" : action === "resume" ? status === "paused" : action === "run" ? status !== "inactive" : true;
}
export function createSchedulesController(store: AppStoreApi) {
  let scope = readScheduleScope(store.getState());
  let state = initial(0, scope), disposed = false;
  let catalogFlight: object | null = null, detailFlight: object | null = null, historyFlight: object | null = null, mutation: object | null = null;
  const listeners = new Set<() => void>();
  function set(patch: Partial<SchedulesSnapshot>) { if (disposed) return; state = { ...state, ...patch }; for (const listener of listeners) listener(); }
  function sync() {
    const next = readScheduleScope(store.getState());
    if (sameScheduleScope(scope, next) && JSON.stringify(state.capabilities) === JSON.stringify(capabilities(next))) return;
    scope = next; catalogFlight = detailFlight = historyFlight = mutation = null;
    state = initial(state.epoch + 1, next);
    for (const listener of listeners) listener();
  }
  const unsubscribe = store.subscribe(sync);
  function capture(cap: Capability) {
    sync(); return !disposed && scope && state.capabilities[cap] ? { scope, epoch: state.epoch } : null;
  }
  function current(captured: { scope: ScheduleScope; epoch: number }) {
    sync(); return !disposed && captured.epoch === state.epoch && sameScheduleScope(scope, captured.scope);
  }
  function selectedCurrent(entry: ScheduleCatalogEntry) { return state.selected !== null && scheduleIdentity(entry) === scheduleIdentity(state.selected); }
  async function refresh() {
    const captured = capture("read");
    if (!captured || state.busy || catalogFlight) return;
    const token = {}; catalogFlight = token; set({ loading: true, error: undefined });
    try {
      if (!current(captured) || catalogFlight !== token) return;
      const value = await captured.scope.client.scheduleCatalog!();
      if (current(captured) && catalogFlight === token) set({ schedules: value.schedules });
    } catch (error) {
      if (current(captured) && catalogFlight === token) set({ error: `读取计划失败：${describeError(error)}` });
    } finally { if (current(captured) && catalogFlight === token) { catalogFlight = null; set({ loading: false }); } }
  }
  async function readDetail(entry: ScheduleCatalogEntry, duringMutation?: object) {
    const captured = capture("read");
    if (!captured || !selectedCurrent(entry) || state.busy && mutation !== duringMutation) return;
    const token = {}; detailFlight = token; set({ detailLoading: true });
    try {
      if (!current(captured) || detailFlight !== token || !selectedCurrent(entry)) return;
      const value = await captured.scope.client.scheduleGet!({ sessionId: entry.sessionId, id: entry.id });
      if (current(captured) && detailFlight === token && selectedCurrent(entry)) {
        set({ selected: value.schedule, detailUnavailable: false, error: undefined,
          schedules: state.schedules?.map(row => scheduleIdentity(row) === scheduleIdentity(entry) ? value.schedule : row) ?? null });
      }
    } catch (error) {
      if (current(captured) && detailFlight === token && selectedCurrent(entry)) set({ detailUnavailable: true,
        error: `无法确认最新计划状态：${describeError(error)}。请刷新详情后再操作，编辑草稿已保留。` });
    } finally { if (current(captured) && detailFlight === token) { detailFlight = null; set({ detailLoading: false }); } }
  }
  async function readHistory(earlier = false) {
    const captured = capture("history"), entry = state.selected;
    if (!captured || !entry || state.busy || historyFlight) return;
    const before = earlier ? state.history?.nextBefore : undefined;
    if (earlier && !before) return;
    const token = {}; historyFlight = token; set({ historyLoading: true, historyError: undefined });
    try {
      if (!current(captured) || historyFlight !== token || !selectedCurrent(entry)) return;
      const value = await captured.scope.client.scheduleHistory!({ sessionId: entry.sessionId, id: entry.id, limit: 30, ...(before ? { before } : {}) });
      if (current(captured) && historyFlight === token && selectedCurrent(entry)) {
        const records = before ? [...(state.history?.records ?? []), ...value.records].filter((row, index, all) =>
          all.findIndex(other => other.messageId === row.messageId && other.scheduledAt === row.scheduledAt) === index) : value.records;
        set({ history: { ...value, records } });
      }
    } catch (error) {
      if (current(captured) && historyFlight === token && selectedCurrent(entry)) set({ historyError: `读取投递记录失败：${describeError(error)}` });
    } finally { if (current(captured) && historyFlight === token) { historyFlight = null; set({ historyLoading: false }); } }
  }
  async function select(entry: ScheduleCatalogEntry) {
    if (!capture("read") || state.busy) return;
    detailFlight = historyFlight = null;
    set({ selected: entry, history: null, detailLoading: false, detailUnavailable: false, historyLoading: false, draft: null, confirmation: null, error: undefined, historyError: undefined, notice: undefined });
    await Promise.all([readDetail(entry), readHistory()]);
  }
  function closeDetail() {
    sync(); if (state.busy) return;
    detailFlight = historyFlight = null;
    set({ selected: null, history: null, detailLoading: false, historyLoading: false, draft: null, confirmation: null, error: undefined, historyError: undefined, notice: undefined });
  }
  function requestAction(action: ScheduleAction, entry: ScheduleCatalogEntry) {
    const captured = capture(action);
    if (!captured || state.busy || state.detailLoading || state.detailUnavailable || !selectedCurrent(entry) || !state.selected ||
      !allowed(action, entry.status) || state.selected.status !== entry.status || !sameScheduleRecord(state.selected, entry)) return;
    set({ confirmation: { action, epoch: captured.epoch, entry: { ...scheduleRecordOf(entry), sessionId: entry.sessionId, status: entry.status } }, draft: null, error: undefined });
  }
  async function perform(cap: Capability, entry: ScheduleCatalogEntry, action: (captured: ScheduleScope) => Promise<void>) {
    const captured = capture(cap);
    if (!captured || state.busy || !selectedCurrent(entry)) return;
    const token = {}; mutation = token; catalogFlight = detailFlight = historyFlight = null;
    set({ busy: true, loading: false, detailLoading: false, historyLoading: false, error: undefined });
    try { if (current(captured) && mutation === token) await action(captured.scope); }
    catch (error) {
      if (!current(captured) || mutation !== token) return;
      const conflict = /conflict|ended|not-found/.test(errorCodeOf(error) ?? "");
      if (conflict) await readDetail(entry, token);
      if (!current(captured) || mutation !== token) return;
      set({ confirmation: null, error: conflict ? "计划已在其他端变化，请查看最新状态后重新确认。编辑草稿已保留。" :
        `操作结果未确认：${describeError(error)}。不会自动重试，请先刷新计划及投递记录。` });
    } finally { if (current(captured) && mutation === token) { mutation = null; set({ busy: false }); } }
  }
  async function confirm(input: ScheduleConfirmation) {
    sync(); const entry = state.selected;
    if (state.confirmation !== input || input.epoch !== state.epoch || !entry || state.busy ||
      state.detailUnavailable || !selectedCurrent(input.entry) || entry.status !== input.entry.status || !sameScheduleRecord(entry, input.entry) || !allowed(input.action, entry.status)) return;
    const args: ScheduleTransitionArgs = { sessionId: input.entry.sessionId, id: input.entry.id,
      expected: scheduleRecordOf(input.entry), expectedStatus: input.entry.status };
    await perform(input.action, entry, async captured => {
      const epoch = state.epoch;
      function valid() { sync(); return !disposed && state.epoch === epoch && scope === captured && mutation !== null; }
      if (input.action === "delete") {
        await captured.client.scheduleDelete!(args);
        if (valid()) set({ schedules: state.schedules?.filter(row => scheduleIdentity(row) !== scheduleIdentity(entry)) ?? null,
          selected: null, history: null, confirmation: null, notice: "已删除计划及其投递记录。已排队的消息不会撤回。" });
      } else if (input.action === "run") {
        const bytes = await store.getState().deps.crypto.randomBytes(16);
        if (!valid()) return;
        const requestId = `mobile-${Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("")}`;
        const value = await captured.client.scheduleRun!({ ...args, requestId });
        if (valid()) set({ confirmation: null, notice: value.outcome === "accepted" ? "已受理并写入会话收件箱；这不代表模型已执行完成。请刷新投递记录核对。" :
          "投递结果未知。不会自动重投；再次运行可能重复投递，请先检查会话与投递记录。" });
      } else {
        const value = await (input.action === "pause" ? captured.client.schedulePause!(args) : captured.client.scheduleResume!(args));
        if (valid()) {
          const updated: ScheduleCatalogEntry = { ...value.record, sessionId: entry.sessionId, status: value.status, ...(entry.lastDelivery ? { lastDelivery: entry.lastDelivery } : {}) };
          set({ selected: updated, schedules: state.schedules?.map(row => scheduleIdentity(row) === scheduleIdentity(entry) ? updated : row) ?? null,
            confirmation: null, notice: input.action === "pause" ? "已暂停后续定时投递，已排队的消息不会撤回。" : "已恢复，错过的周期按电脑端规则处理。" });
        }
      }
    });
  }
  function beginEdit(entry: ScheduleCatalogEntry) {
    if (!capture("update") || state.busy || state.detailLoading || state.detailUnavailable || !selectedCurrent(entry) || entry.status === "inactive") return;
    set({ draft: createScheduleDraft(entry), confirmation: null, error: undefined });
  }
  function changeDraft(original: ScheduleDraft, patch: Partial<Pick<ScheduleDraft, "title" | "prompt" | "changeTiming" | "kind" | "at" | "everySeconds" | "time" | "timeZone" | "weekdays" | "expression">>) {
    sync(); if (state.busy || state.draft !== original) return;
    set({ draft: { ...original, ...patch } });
  }
  async function saveDraft(draft: ScheduleDraft) {
    sync(); const entry = state.selected;
    if (state.draft !== draft || !entry || state.busy || state.detailUnavailable || draftIsStale(draft, entry) || scheduleDraftProblem(draft)) return;
    let args: ScheduleUpdateArgs;
    try { args = scheduleDraftArgs(draft); } catch { return; }
    await perform("update", entry, async captured => {
      const epoch = state.epoch;
      const value = await captured.client.scheduleUpdate!(args);
      sync(); if (disposed || state.epoch !== epoch || scope !== captured) return;
      set({ selected: value.schedule, schedules: state.schedules?.map(row => scheduleIdentity(row) === scheduleIdentity(entry) ? value.schedule : row) ?? null,
        draft: null, notice: "计划已保存", confirmation: null });
    });
  }
  return { getSnapshot: () => state, subscribe(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); },
    refresh, select, readHistory, refreshDetail: async () => { const entry = state.selected; if (entry && !state.busy) await readDetail(entry); },
    closeDetail, requestAction, confirm, beginEdit, changeDraft, saveDraft,
    cancelEdit() { sync(); if (!state.busy) set({ draft: null, error: undefined }); },
    cancelConfirmation() { sync(); if (!state.busy) set({ confirmation: null }); },
    dispose() { disposed = true; unsubscribe(); listeners.clear(); catalogFlight = detailFlight = historyFlight = mutation = null; },
  };
}
