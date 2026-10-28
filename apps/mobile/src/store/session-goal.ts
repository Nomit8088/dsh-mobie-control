/** Goal management: durable facts stay separate from process-local activation. */
import { parseSessionGoalUpdateArgs, type GoalRef, type SessionGoalValue } from "@dsh-mobile/protocol";
import type { ChatReducer, ChatViewState, GoalProgressView } from "../contracts/chat.ts";
import { goalHasRef, parseGoalProjection } from "../chat/goal.ts";
import type { AppDependencies } from "./deps.ts";
import type { AppStore } from "./store.ts";
import { describeError, errorCodeOf } from "./logic.ts";
export interface GoalActionInput { action: "edit" | "pause" | "resume" | "clear"; ref: GoalRef; objective?: string; maxGoalRounds?: number }
export interface SessionGoalState {
  goalReadCapability: boolean; goalCapability: boolean; goalState: GoalProgressView | null;
  goalLoading: boolean; goalBusy: boolean; goalAction: GoalActionInput["action"] | null; goalError?: string;
}
export interface SessionGoalActions { refreshGoal(): Promise<void>; mutateGoal(input: GoalActionInput): Promise<boolean> }
export const INITIAL_GOAL: SessionGoalState = { goalReadCapability: false, goalCapability: false, goalState: null, goalLoading: false, goalBusy: false, goalAction: null };
export function createSessionGoalController(deps: AppDependencies, set: (patch: Partial<AppStore>) => void, get: () => AppStore,
  reducer: () => ChatReducer | null, disposed: () => boolean): { actions: SessionGoalActions; reset(): void; reconcile(chat: ChatViewState): void; capabilities(): void } {
  let epoch = 0, observedSeq = -1, fenceSeq = -1;
  let readFlight: object | null = null, mutationFlight: object | null = null;
  let cleared: GoalRef | undefined;
  function scope() {
    const s = get();
    return !disposed() && s.phase.kind === "ready" && s.currentHostId && s.activeSessionId && reducer()
      ? { host: s.currentHostId, boot: s.phase.hostBootId, generation: s.phase.generation, sessionId: s.activeSessionId, target: reducer(), epoch } : null;
  }
  function current(captured: NonNullable<ReturnType<typeof scope>>) {
    const now = scope();
    return now !== null && Object.keys(captured).every(key => captured[key as keyof typeof captured] === now[key as keyof typeof now]);
  }
  function capabilities() {
    const online = get().phase.kind === "ready";
    set({ goalReadCapability: online && !!deps.client.capabilities?.includes("session/goal/get") && typeof deps.client.sessionGoal === "function",
      goalCapability: online && !!deps.client.capabilities?.includes("session/goal/update") && typeof deps.client.updateSessionGoal === "function" });
  }
  function reset() {
    epoch++; readFlight = mutationFlight = null; observedSeq = fenceSeq = -1; cleared = undefined;
    set({ goalState: null, goalLoading: false, goalBusy: false, goalAction: null, goalError: undefined });
  }
  function reconcile(chat: ChatViewState) {
    const seq = chat.goalAsOfSeq ?? -1;
    if (seq < observedSeq || fenceSeq >= 0 && seq <= fenceSeq) return;
    observedSeq = seq;
    const incoming = chat.goal, previous = get().goalState;
    if (incoming === undefined) return;
    if (goalHasRef(incoming)) {
      if (cleared?.id === incoming.id && incoming.revision <= cleared.revision) return;
      if (goalHasRef(previous) && previous.id === incoming.id && previous.revision > incoming.revision) return;
      const same = previous?.id === incoming.id && previous?.revision === incoming.revision;
      set({ goalState: { ...incoming, ...(same && previous.activation ? { activation: previous.activation } : {}),
        roundsStarted: previous?.id === incoming.id ? Math.max(previous.roundsStarted ?? 0, incoming.roundsStarted ?? 0) : incoming.roundsStarted,
        readOnly: false } });
    } else set({ goalState: incoming === null ? null : { ...incoming, readOnly: true } });
  }
  function accept(value: SessionGoalValue, startedSeq: number, mutation: boolean, mutationRef?: GoalRef) {
    const chat = get().chat;
    const latestSeq = chat?.goalAsOfSeq ?? -1;
    const previous = get().goalState;
    if (value.goal === null) {
      if (latestSeq > startedSeq && !mutation) return;
      const removed = value.cleared ?? mutationRef;
      if (mutation && goalHasRef(previous) && removed && (previous.id !== removed.id || previous.revision > removed.revision)) return;
      if (value.cleared) cleared = { ...value.cleared };
      fenceSeq = Math.max(fenceSeq, latestSeq, chat?.lastSeq ?? -1);
      set({ goalState: null });
      return;
    }
    const incoming = parseGoalProjection({ goal: value.goal, roundsStarted: value.goal.roundsStarted });
    if (!goalHasRef(incoming) || !["armed", "disarmed"].includes(value.goal.activation)) throw new Error("电脑返回的目标状态无效");
    if (cleared?.id === incoming.id && incoming.revision <= cleared.revision) return;
    if (latestSeq > startedSeq && !goalHasRef(previous)) return;
    if (goalHasRef(previous)) {
      if (previous.id === incoming.id && previous.revision > incoming.revision) return;
      if (previous.id !== incoming.id && latestSeq > startedSeq) return;
    }
    fenceSeq = Math.max(fenceSeq, latestSeq, chat?.lastSeq ?? -1);
    set({ goalState: { ...incoming, roundsStarted: previous?.id === incoming.id
      ? Math.max(previous.roundsStarted ?? 0, incoming.roundsStarted ?? 0) : incoming.roundsStarted,
      activation: value.goal.activation, readOnly: false } });
  }
  async function read(captured: NonNullable<ReturnType<typeof scope>>, mutation?: object) {
    const startedSeq = get().chat?.goalAsOfSeq ?? -1;
    const token = {}; readFlight = token; set({ goalLoading: true });
    try {
      const value = await deps.client.sessionGoal!(captured.sessionId);
      if (!current(captured) || readFlight !== token || mutation !== undefined && mutationFlight !== mutation) return;
      accept(value, startedSeq, false);
    } catch (error) {
      if (current(captured) && readFlight === token) set({ goalError: `读取目标失败：${describeError(error)}` });
    } finally { if (readFlight === token) { readFlight = null; if (current(captured)) set({ goalLoading: false }); } }
  }
  const actions: SessionGoalActions = {
    async refreshGoal() {
      capabilities(); const captured = scope();
      if (!captured || !get().goalReadCapability || readFlight !== null || mutationFlight !== null) return;
      set({ goalError: undefined }); await read(captured);
    },
    async mutateGoal(input) {
      capabilities(); const captured = scope();
      if (!captured || !get().goalCapability || mutationFlight !== null) return false;
      let args;
      try { args = parseSessionGoalUpdateArgs({ sessionId: captured.sessionId, ref: input.ref, action: input.action === "edit"
        ? { kind: "edit", ...(input.objective === undefined ? {} : { objective: input.objective }), ...(input.maxGoalRounds === undefined ? {} : { maxGoalRounds: input.maxGoalRounds }) }
        : { kind: input.action } }); }
      catch { set({ goalError: "目标参数无效，请检查内容和轮次上限" }); return false; }
      const token = {}; mutationFlight = token; readFlight = null;
      const startedSeq = get().chat?.goalAsOfSeq ?? -1;
      // Copy the draft's explicit CAS reference. Never substitute a newer one.
      args = { ...args, ref: { ...args.ref } };
      set({ goalBusy: true, goalAction: input.action, goalLoading: false, goalError: undefined });
      try {
        const value = await deps.client.updateSessionGoal!(args);
        if (!current(captured) || mutationFlight !== token) return false;
        accept(value, startedSeq, true, args.ref);
        get().showToast(input.action === "clear" ? "已清除目标" : input.action === "pause" ? "已暂停目标" : input.action === "resume" ? "已继续目标" : "已更新目标", "success");
        return true;
      } catch (error) {
        if (!current(captured) || mutationFlight !== token) return false;
        const code = errorCodeOf(error);
        const conflict = code === "goal/stale-revision" || code === "goal/not-found";
        if (conflict && get().goalReadCapability) await read(captured, token);
        if (!current(captured) || mutationFlight !== token) return false;
        set({ goalError: conflict ? "目标已变化，请查看最新状态后重新操作" : `目标操作失败：${describeError(error)}` });
        return false;
      } finally { if (mutationFlight === token) { mutationFlight = null; if (current(captured)) set({ goalBusy: false, goalAction: null }); } }
    },
  };
  return { actions, reset, reconcile, capabilities };
}
