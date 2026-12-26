import {
  BotError, parseBotModelOptions, type BotAutoReviewSettings,
  type BotPrivateTrustResult, type BotReviewTrust,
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
    models: readonly string[] | null;
    trust?: BotReviewTrust;
    trustError?: boolean;
  };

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
  if (!supportsBotModelOptions(conn.context)) return active.modelCatalog;
  try {
    // Only consume the allowlist. A delayed settings read must not switch the chat model.
    return parseBotModelOptions(await conn.rpc("bot/model/options", {}))?.modelCatalog ?? null;
  } catch { return null; }
}

export async function readReviewTrust(conn: BotConnectionHandle, threadId: string, turnId: string) {
  try {
    const result = await conn.rpc("bot/private/trust", { schemaVersion: 1, threadId, turnId, action: "get" }) as BotPrivateTrustResult;
    return { trust: result.trust, trustError: false };
  } catch { return { trust: undefined, trustError: true }; }
}

export async function readAutoReview(conn: BotConnectionHandle, active: BotActiveState, threadId: string,
  turnId: string | undefined): Promise<AutoReviewState> {
  const [settings, models, result] = await Promise.all([
    conn.getComputerSettings(), reviewModels(conn, active),
    turnId && conn.context.autoReview === "enforce" ? readReviewTrust(conn, threadId, turnId) : undefined,
  ]);
  if (!settings.enabled) throw new BotError("capability/unavailable");
  return { phase: "ready", threadId, turnId, revision: settings.revision, preference: settings.autoReview ?? { mode: "manual" },
    models, ...(settings.autoReview?.mode !== "smart" && result) };
}

export async function writeAutoReview(conn: BotConnectionHandle, state: Extract<AutoReviewState, { phase: "ready" }>,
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
  if (change.reviewModelId && !state.models?.includes(change.reviewModelId)) throw new BotError("protocol/args-invalid");
  const saved = await conn.setComputerSettings({ autoReview: change, expectedRevision: state.revision });
  if (!saved.enabled || saved.revision <= state.revision || saved.autoReview?.mode !== change.mode
    || saved.autoReview.reviewModelId !== change.reviewModelId) throw new BotError("private/stale");
  // Changing the policy invalidates even a still-visible trust offer.
  return { ...state, revision: saved.revision, preference: saved.autoReview, trust: undefined };
}
