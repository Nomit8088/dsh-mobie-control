import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { DispatchWireTask } from "@dsh-mobile/protocol";
import type { ActiveBotSessionSnapshot } from "../store/bot-store.ts";

/** Only a hashed binding and a local timestamp survive process death. */
export function overnightScope(active: ActiveBotSessionSnapshot | null): string | undefined {
  const context = active?.context;
  if (!active || !context?.privateRecords || active.revokedReason || active.offlineReadOnly || context.botId !== active.botId
    || context.nodeId !== active.nodeId || active.connectionState !== "connected") return;
  const thread = active.activeThreadId ?? context.threadId;
  const { account, node, registration, botGrant } = context.authEpoch;
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify([context.accountId, context.nodeId, context.botId, thread,
    context.bindingId, context.deviceId, context.registrationId, account, node, registration, botGrant]))));
}

export function overnightLeave(raw: string | null, scope: string, now: number): number | undefined {
  if (!raw || raw.length > 96) return;
  const [owner, at, extra] = raw.split(":");
  const since = Number(at);
  if (owner !== scope || extra !== undefined || !Number.isSafeInteger(since) || since <= 0 || since >= now) return;
  if (new Date(since).toDateString() !== new Date(now).toDateString()) return since;
}

/** Restrict the recap to one original turn and currently visible attempts re-read on this foreground entry. */
export function overnightTasks(active: ActiveBotSessionSnapshot | null, tasks: readonly DispatchWireTask[], since: number) {
  const page = active?.privateRecovery;
  if (!active || !page || page.syncedAt < since || !overnightScope(active)) return [];
  const visible = tasks.filter(t => t.source.threadId === (active.activeThreadId ?? active.context?.threadId)
    && page.attempts.includes(t.attemptId) && active.dshAccess?.context === active.context
    && active.dshAccess?.hosts.has(t.target.hostId));
  const first = visible.find(t => t.result === "needs_user") ?? visible.find(t => t.updatedAt >= since + (active.privateServerOffset ?? 0)
    || t.delivery === "unknown" || t.delivery === "queued" || t.result === "running" || t.result === "pending");
  if (!first) return [];
  return visible.filter(t => first.source.turnId === t.source.turnId && first.source.spaceId === t.source.spaceId
    && first.source.contextId === t.source.contextId);
}
