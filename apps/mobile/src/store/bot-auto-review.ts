import {
  BotError, parseBotModelOptions, type BotAutoReviewSettings, type BotLocalReviewState,
  type BotPrivateTrustResult, type BotReviewRoute, type BotReviewTrust,
} from "@dsh-mobile/protocol";
import { supportsBotModelOptions, type BotConnectionHandle } from "../transport/bot-connection.ts";
import type { BotActiveState } from "./bot-store.ts";

export type AutoReviewChange = BotAutoReviewSettings | "grant" | "revoke";
export function sameReviewScope(a: BotReviewTrust | undefined, b: BotReviewTrust | undefined): boolean {
  return a === b || (!!a && !!b && a.scopeId === b.scopeId && a.hostId === b.hostId && a.kind === b.kind
    && a.origin === b.origin && a.project === b.project && a.projectHash === b.projectHash && a.tabId === b.tabId
    && a.targetHash === b.targetHash && a.target === b.target && a.expiresAt === b.expiresAt);
}

export type AutoReviewState =
  | { phase: "loading" | "saving" }
  | { phase: "error"; message: string }
  | {
    phase: "ready";
    threadId: string;
    turnId?: string;
    revision: number;
    preference: BotAutoReviewSettings;
    localReviewState?: BotLocalReviewState;
    currentModel: string | null;
    models: readonly string[] | null;
    notice?: string;
    trust?: BotReviewTrust;
    trustError?: boolean;
  };

export type ReadyReview = Extract<AutoReviewState, { phase: "ready" }>;

/** Project a draft only. An existing smart preference without a route always retains its legacy meaning. */
export function reviewChoice(state: ReadyReview, route?: BotReviewRoute, model?: string): BotAutoReviewSettings {
  const { preference, localReviewState } = state;
  if (!route) {
    model = preference.reviewModelId;
    route = preference.route ?? (model ? "selected" : preference.mode === "manual" && localReviewState === "ready" ? "node" : "current");
  }
  return { mode: "smart", ...(localReviewState && { route }), ...(model && { reviewModelId: model }) };
}

export const localReviewNotes = {
  ready: "本地审核已就绪，切换对话模型不影响审核。",
  disabled: "节点已关闭本地审核。",
  unauthorized: "当前账号没有本地审核权限。",
  unavailable: "本地审核服务暂不可用。",
  unknown: "暂时无法核实本地审核状态。",
};

export function reviewIssue(state: ReadyReview, choice: BotAutoReviewSettings) {
  if (choice.route === "node" && state.localReviewState !== "ready") return localReviewNotes[state.localReviewState ?? "unknown"];
  if (choice.reviewModelId && !state.models?.includes(choice.reviewModelId)) return "无法核实指定模型的授权或可用性。";
  if (choice.route === "selected" && choice.reviewModelId === state.currentModel) return "指定模型与当前 Bot 模型相同，请选择「复用当前 Bot 模型」或另选模型。";
}

export function reviewRejection(error: unknown, change: AutoReviewChange) {
  if (!(error instanceof BotError) || typeof change === "string") return;
  switch (error.code) {
    case "personal/settings-conflict": return "其他设备已更改设置，本次未保存。";
    case "permission/denied": return "审核权限已变化，本次未保存。";
    case "capability/unavailable": return "审核方式暂不可用，本次未保存。";
    case "turn/model-not-allowed": return "指定模型已不可用，本次未保存。";
    case "protocol/args-invalid": if (change.route === "selected") return "指定模型无效。若与当前模型相同，请选择「复用当前 Bot 模型」。";
  }
}

/** Never borrow a turn from a background topic or a previous display owner. */
export function reviewTurn(active: BotActiveState): string | undefined {
  const { streaming, computer, computerStateMode } = active;
  if (!streaming || streaming.threadId !== (active.activeThreadId ?? active.context?.threadId)
    || active.cancellingTurnId || !computer?.daemonOnline || computer.botEnabled === false
    || (computer.activeOwnerBotId && computer.activeOwnerBotId !== active.botId)
    || computerStateMode === "human_takeover" || computerStateMode === "yielding" || computerStateMode === "estop") return;
  return streaming.turnId;
}

async function reviewModels(conn: BotConnectionHandle, active: BotActiveState) {
  if (!supportsBotModelOptions(conn.context)) return active;
  try {
    // Compare the latest selection without applying a delayed response to the chat.
    return parseBotModelOptions(await conn.rpc("bot/model/options", {}));
  } catch { return null; }
}

export async function readReviewTrust(conn: BotConnectionHandle, threadId: string, turnId: string) {
  try {
    const result = await conn.rpc("bot/private/trust", { schemaVersion: 1, threadId, turnId, action: "get" }) as BotPrivateTrustResult;
    return { trust: result.trust, trustError: false };
  } catch { return { trust: undefined, trustError: true }; }
}

export async function readAutoReview(conn: BotConnectionHandle, active: BotActiveState, threadId: string,
  turnId: string | undefined): Promise<ReadyReview> {
  const [settings, options, result] = await Promise.all([
    conn.getComputerSettings(), reviewModels(conn, active),
    turnId && conn.context.autoReview === "enforce" ? readReviewTrust(conn, threadId, turnId) : undefined,
  ]);
  if (!settings.enabled) throw new BotError("capability/unavailable");
  return { phase: "ready", threadId, turnId, revision: settings.revision, preference: settings.autoReview ?? { mode: "manual" },
    localReviewState: settings.localReviewState, models: options?.modelCatalog ?? null,
    currentModel: options?.selectedModel ?? conn.context.chatFeatures?.defaultModel ?? options?.modelCatalog[0] ?? null,
    ...(settings.autoReview?.mode !== "smart" && result) };
}

export async function writeAutoReview(conn: BotConnectionHandle, state: ReadyReview,
  change: AutoReviewChange): Promise<AutoReviewState> {
  const { threadId, turnId, trust } = state;
  if (typeof change === "string") {
    if (!turnId || !trust || state.preference.mode !== "manual" || trust.active !== (change === "revoke")
      || (change === "grant" && conn.context.autoReview !== "enforce")) throw new BotError("private/stale");
    const result = await conn.rpc("bot/private/trust", { schemaVersion: 1, threadId, turnId,
      action: change, scopeId: trust.scopeId }) as BotPrivateTrustResult;
    if (change === "grant" && !sameReviewScope(trust, result.trust)) throw new BotError("private/stale");
    return { ...state, trust: result.trust };
  }
  if (reviewIssue(state, change)) throw new BotError("protocol/args-invalid");
  const saved = await conn.setComputerSettings({ autoReview: change, expectedRevision: state.revision });
  if (!saved.enabled || saved.revision <= state.revision || saved.autoReview?.mode !== change.mode
    || saved.autoReview.route !== change.route || saved.autoReview.reviewModelId !== change.reviewModelId) throw new BotError("private/stale");
  // Changing the policy invalidates even a still-visible trust offer.
  return { ...state, revision: saved.revision, preference: saved.autoReview, localReviewState: saved.localReviewState,
    trust: undefined, notice: undefined };
}
