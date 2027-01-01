import {
  BOT_CAP_COORD_TOPICS, BOT_CAP_COORD_VIEW, BOT_CAP_DSH_DISPATCH, BOT_CAP_PENDING_DISPATCH,
  BOT_CAP_TASK_BIND_REFUSAL, BOT_CAP_TASK_REFUSAL, BOT_CAP_THREADS, BOT_COORD_MAX_LIMIT,
  BOT_PRIVATE_MAX_LIMIT, BOT_SHARED_GROUP_ANCHOR, BotError, isBotCoordTopicId, isOwnedBotThreadId,
  parseBotCoordResult, parseBotPrivateResult, parseBotSpaceListResponse, parseBotTaskListResponse,
  parseDispatchRecordsTasks, type AppBotDirectoryItem, type BotContextV1, type BotDispatchPending,
  type BotPendingConfirmation, type BotPrivateCard, type BotTaskView, type DispatchWireTask,
} from "@dsh-mobile/protocol";
import { usesLiveConfirmation } from "../chat/private-approval.ts";
import type { PlatformSessionRecord } from "../contracts/platform-session.ts";
import { platformGenerationMatches } from "../contracts/platform-transport.ts";
import {
  connectBotSession, supportsBotDispatchConfig, supportsBotPrivateApproval, supportsBotSpaces,
  supportsBotTasksExecute, supportsBotTasksView, type BotConnectionHandle, type BotConnectSessionOptions,
} from "../transport/bot-connection.ts";
import { botCacheScopeKey, type BotCacheRegistration } from "./bot-cache.ts";
import { botDshApprovalTarget, isBotDshTool } from "./bot-dsh-view.ts";
import type { BotStoreOptions } from "./bot-store.ts";
import { hasTaskBindRefusal, hasTaskRefusal } from "./bot-tasks.ts";
import type { HomeTask, HomeTaskSource } from "./home-tasks.ts";
import { dispatchTaskStatus } from "./private-dispatch.ts";

type BotOrigin = Extract<HomeTask["origin"], { kind: "bot" }>;
type Approval = Pick<BotPendingConfirmation, "turnId" | "toolCallId" | "argsDigest" | "confirmId">;
type Link =
  | { kind: "card" | "live" | "pending"; confirmation: string; hostId?: string; contextId?: string; checking?: boolean }
  | { kind: "dispatch"; dispatchId: string; attemptId: string; binding: string; hostId: string; revision: number }
  | { kind: "managed"; taskId: string; commandId?: string; hostId: string; bindingRevision: number; contextId: string }
  | { kind: "goal"; goalId: string; revision: number }
  | { kind: "turn"; turnId: string };

/** Memory-only coordinates. Neither a HomeTask nor its link is an authorization to answer. */
export interface BotHomeTarget {
  readonly origin: BotOrigin;
  readonly link: Link;
  readonly authEpoch: BotContextV1["authEpoch"];
  readonly bindingId: string;
  readonly expiresAt: number;
}

export function confirmationBinding(card: Approval) {
  return JSON.stringify([card.confirmId, card.turnId, card.toolCallId, card.argsDigest]);
}

export function dispatchBinding(task: DispatchWireTask) {
  const { target, source } = task;
  return JSON.stringify([task.dispatchId, task.attemptId, task.sendRequestId, task.boundSessionId,
    target.hostId, target.workspaceId, target.route, target.mode, source.threadId, source.spaceId, source.contextId,
    source.requestId, source.turnId, source.sourceMessageId, source.sourceRevision]);
}

export function botHomeKey(entry: AppBotDirectoryItem) {
  return `bot:${JSON.stringify([entry.nodeId, entry.bot.botId, entry.grantEpoch])}`;
}

type Phase = Pick<HomeTask, "state" | "bucket" | "todoKind">;
const check = (state: string): Phase => ({ bucket: "todo", todoKind: "check", state });

function managedPhase(task: BotTaskView): Phase | undefined {
  const command = task.latestCommand;
  if (task.needsVerification || command?.needsVerification || command?.phase === "unknown") return check("结果待核实");
  switch (task.state) {
    case "completed": return command?.kind === "message" && command.phase === "completed" && !command.refusal
      ? { bucket: "done", state: "已完成" } : check("结果待核实");
    case "running": return command?.kind === "message" && command.phase === "running"
      ? { bucket: "running", state: "执行中" } : check("进度待核实");
    case "confirming": case "review_required": return check("待确认授权");
    case "verifying": return check("结果待核实");
    case "failed": return check("执行失败");
    case "cancelled": return check("已取消");
    case "authorized": case "binding": case "queued":
    // A task waiting on DSH is not another answerable request.
    case "waiting_approval": case "waiting_answer": return { bucket: "waiting", state: task.summary || "等待中" };
  }
}

function dispatchPhase(task: DispatchWireTask): Phase {
  if (task.freshness !== "current" || task.delivery === "unknown") return check("状态待核实");
  switch (task.result) {
    case "running": return task.delivery === "accepted" ? { bucket: "running", state: "执行中" } : check("执行待核实");
    case "paused": return { bucket: "paused", state: "已暂停" };
    case "pending": return task.delivery === "denied" ? check("派发被拒绝") : { bucket: "waiting", state: dispatchTaskStatus(task).liveLabel };
    case "needs_user": return { bucket: "waiting", state: "等待原工作台处理" };
    // A matched dispatch only proves one run. Older nodes overstate this in statusText.
    default: return check(dispatchTaskStatus(task).liveLabel);
  }
}

/** Follow bounded, single-query cursors. A failed or changed page invalidates the whole channel. */
async function pages<T>(read: (cursor?: string) => Promise<{ rows: readonly T[]; nextCursor?: string }>, current: () => boolean) {
  const rows: T[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    if (!current()) throw new BotError("turn/cancelled");
    const page = await read(cursor);
    rows.push(...page.rows);
    cursor = page.nextCursor;
    if (!cursor || cursors.size >= 15) break;
    if (cursors.has(cursor)) throw new BotError("protocol/bad-frame");
    cursors.add(cursor);
  } while (cursor);
  return rows;
}

interface ReadScope {
  entry: AppBotDirectoryItem;
  conn: BotConnectionHandle;
  signal: AbortSignal;
  current: () => boolean;
  now: () => number;
  checking: ReadonlySet<string>;
}

/** Only node-authorized read projections. `bot/dsh/connection` would probe computers even for Bot-only users. */
export async function readBotHomeSource({ entry, conn, signal, current, now, checking }: ReadScope) {
  const ctx = conn.context;
  const { nodeId, botId, accountId, negotiatedCaps: caps, activeTurn } = ctx;
  const sourceKey = botHomeKey(entry), source = entry.bot.displayName;
  const owns = (id: string) => !id.startsWith("group:") && !isBotCoordTopicId(id)
    && ((id === ctx.threadId && !/^(main|t):/.test(id)) || isOwnedBotThreadId(id, botId, accountId));
  if (nodeId !== entry.nodeId || botId !== entry.bot.botId || botId === BOT_SHARED_GROUP_ANCHOR
    || ctx.authEpoch.botGrant !== entry.grantEpoch || !owns(ctx.threadId)) throw new BotError("permission/denied");
  const targets = new Map<string, BotHomeTarget>();
  const confirmations = new Map<string, string>();
  const items = new Map<string, HomeTask>();
  const expires = Math.min(ctx.leaseExpiresAt, ctx.policyExpiresAt);
  const add = (origin: Omit<BotOrigin, "kind" | "nodeId" | "botId">, link: Link,
    data: Omit<HomeTask, "origin" | "key" | "sourceKey" | "source">) => {
    const expiresAt = Math.min(expires, data.expiresAt ?? expires);
    if (expiresAt <= now() || !owns(origin.threadId)) return;
    const key = JSON.stringify([sourceKey, ctx.bindingId, origin.threadId, origin.spaceId, origin.confirmId ? "approval" : link.kind,
      origin.confirmId ?? origin.taskId ?? origin.itemId, origin.attemptId]);
    const target = { kind: "bot" as const, nodeId, botId, ...origin };
    if (origin.confirmId && "confirmation" in link) {
      const request = JSON.stringify([origin.threadId, origin.confirmId]);
      const previousKey = confirmations.get(request);
      const prior = previousKey ? targets.get(previousKey) : undefined;
      if (prior && previousKey && "confirmation" in prior.link) {
        if (prior.link.confirmation !== link.confirmation || (prior.link.hostId && link.hostId && prior.link.hostId !== link.hostId)
          || (prior.link.contextId && link.contextId && prior.link.contextId !== link.contextId) || (prior.origin.spaceId && origin.spaceId
          && prior.origin.spaceId !== origin.spaceId)) throw new BotError("protocol/bad-frame");
        if ((prior.origin.spaceId && !origin.spaceId) || (prior.link.kind === "card" && link.kind !== "card")) return;
        targets.delete(previousKey);
        items.delete(previousKey);
      }
      confirmations.set(request, key);
      if (checking.has(origin.confirmId)) {
        // Only the original private record can resolve a missing decide receipt.
        link = { ...link, kind: "card", checking: true };
        data = { ...data, ...check("决定待核实") };
      }
    }
    targets.set(key, { origin: target, link, expiresAt, authEpoch: ctx.authEpoch, bindingId: ctx.bindingId });
    items.set(key, { ...data, key, sourceKey, source, origin: target, expiresAt, avatar: entry.bot.avatar ?? undefined });
  };
  const denied = () => { throw new BotError("permission/denied"); };
  const bad = () => { throw new BotError("protocol/bad-frame"); };
  // A space-bound topic can allow approvals but explicitly deny its managed task list.
  const unavailable = (error: unknown) => {
    if (current() && error instanceof BotError && (error.code === "permission/denied" || error.code === "capability/unavailable")) return;
    throw error;
  };
  const dsh = ctx.dshDispatch && caps.includes(BOT_CAP_DSH_DISPATCH);
  const threads = new Set([ctx.threadId]);
  if (ctx.threadsSummary && caps.includes(BOT_CAP_THREADS)) {
    for (const id of [ctx.threadsSummary.activeThreadId, activeTurn?.threadId]) if (id && owns(id)) threads.add(id);
  }
  if (activeTurn && threads.has(activeTurn.threadId)) {
    const { threadId, turnId } = activeTurn;
    if (activeTurn.status === "running") add({ threadId, itemId: turnId }, { kind: "turn", turnId },
      { title: "对话回复", state: "执行中", bucket: "running", updatedAt: activeTurn.startedAt });
    for (const row of ctx.pendingConfirmations) {
      if (row.turnId !== turnId || !usesLiveConfirmation(ctx, row)) continue;
      const hostId = botDshApprovalTarget(row)?.hostId;
      if (isBotDshTool(row.toolName) && (!dsh || !hostId)) continue;
      add({ threadId, confirmId: row.confirmId }, { kind: "live", confirmation: confirmationBinding(row), hostId },
        { title: row.title, step: row.summary, state: "待审批", todoKind: "approval", bucket: "todo",
          expiresAt: row.expiresAt, updatedAt: row.createdAt });
    }
  }

  for (const threadId of threads) {
    if (!current()) denied();
    if (supportsBotPrivateApproval(ctx)) {
      let revision: number | undefined;
      const dispatch = new Map<string, DispatchWireTask>();
      const cards = await pages<BotPrivateCard>(async cursor => {
        const raw = await conn.rpc("bot/private/records", { schemaVersion: 1, threadId, filter: "pending",
          limit: BOT_PRIVATE_MAX_LIMIT, ...(cursor && { cursor }) }, { signal });
        if (!raw || typeof raw !== "object" || !("tasks" in raw)) return bad();
        const tasks = parseDispatchRecordsTasks(raw.tasks);
        const page = parseBotPrivateResult("bot/private/records", { ...raw, tasks: [] });
        if (!tasks || !page || page.operations.length || (tasks.length && !supportsBotDispatchConfig(ctx))
          || (revision !== undefined && page.snapshotRevision !== revision)) return bad();
        revision = page.snapshotRevision;
        for (const task of tasks) {
          if (task.source.threadId !== threadId) bad();
          if (task.source.spaceId || task.source.contextId || !task.boundSessionId || !task.canOpenWorkbench) continue;
          const previous = dispatch.get(task.attemptId);
          if (previous && dispatchBinding(previous) !== dispatchBinding(task)) bad();
          if (!previous || previous.revision < task.revision) dispatch.set(task.attemptId, task);
        }
        if (page.cards.some(c => c.source.threadId !== threadId || c.decision !== "pending")) bad();
        return { rows: page.cards.filter(c => c.expiresAt > page.serverTime), nextCursor: page.nextCursor };
      }, current).catch(unavailable);
      if (!cards) dispatch.clear();
      let spaces: ReadonlySet<string> | undefined;
      if (cards?.some(card => card.source.spaceId) && supportsBotSpaces(ctx) && current()) {
        const list = parseBotSpaceListResponse(await conn.rpc("bot/space/list", { threadId }, { signal }).catch(unavailable));
        if (list) spaces = new Set(list.items.map(space => space.spaceId));
      }
      for (const card of cards ?? []) {
        const { spaceId } = card.source;
        if (card.mode === "dispatch" || (spaceId && !spaces?.has(spaceId))) continue;
        if (card.mode === "live" && (activeTurn?.threadId !== threadId || activeTurn.turnId !== card.turnId
          || !ctx.pendingConfirmations.some(row => confirmationBinding(row) === confirmationBinding(card)))) continue;
        add({ threadId, spaceId, confirmId: card.confirmId }, { kind: "card", confirmation: confirmationBinding(card), contextId: card.source.contextId },
          { title: card.title, step: [card.target, card.impact].filter(Boolean).join(" · "), bucket: "todo",
            state: "待审批", todoKind: "approval",
            updatedAt: card.updatedAt, expiresAt: card.expiresAt });
      }
      for (const task of dispatch.values()) {
        const phase = dispatchPhase(task);
        const progress = phase.bucket === "running" && task.taskId && task.runId && task.verification === "matched"
          && task.progress?.treeId && task.progress.sourceRevision > 0 && task.progress.observedAt <= task.updatedAt
          ? task.progress : undefined;
        add({ threadId, taskId: task.dispatchId, attemptId: task.attemptId },
          { kind: "dispatch", dispatchId: task.dispatchId, attemptId: task.attemptId, binding: dispatchBinding(task),
            hostId: task.target.hostId, revision: task.revision },
          { ...phase, title: task.title, updatedAt: task.updatedAt, step: progress?.stage,
            ...(progress?.leaves && { completed: progress.leaves.done, total: progress.leaves.total,
              progressBps: progress.weightedProgress === undefined ? undefined : Math.min(9999, progress.weightedProgress) }) });
      }
    }
    if (dsh && ctx.pendingDispatch && caps.includes(BOT_CAP_PENDING_DISPATCH)) {
      const pending = await pages<BotDispatchPending>(async cursor => {
        const result = parseBotCoordResult("bot/dispatch/pending", await conn.rpc("bot/dispatch/pending",
          { threadId, limit: BOT_COORD_MAX_LIMIT, ...(cursor && { cursor }) }, { signal }));
        if (!result) return bad();
        return { rows: result.items, nextCursor: result.nextCursor };
      }, current).catch(unavailable);
      for (const row of pending ?? []) add({ threadId, confirmId: row.confirmId },
        { kind: "pending", confirmation: confirmationBinding(row), hostId: row.preview.hostId },
        { bucket: "todo", state: "待审批派发", todoKind: "approval", title: row.preview.title,
          step: `${row.preview.hostName} · ${row.preview.workspaceName}`, updatedAt: 0, expiresAt: row.expiresAt });
    }
    if (supportsBotTasksView(ctx)) {
      const managed = await pages<BotTaskView>(async cursor => {
        const raw = await conn.rpc("bot/task/list", { threadId, limit: 30, ...(cursor && { cursor }) }, { signal });
        const result = parseBotTaskListResponse(raw);
        if (!result || (!caps.includes(BOT_CAP_TASK_REFUSAL) && hasTaskRefusal(raw))
          || ((!caps.includes(BOT_CAP_TASK_BIND_REFUSAL) || !supportsBotTasksExecute(ctx)) && hasTaskBindRefusal(raw))) return bad();
        if (result.items.some(task => task.originThreadId !== threadId || task.spaceId !== ctx.managedSkillSpaceId)) bad();
        return { rows: result.items, nextCursor: result.nextCursor };
      }, current).catch(unavailable);
      for (const task of managed ?? []) {
        const phase = managedPhase(task);
        if (!phase) continue;
        const commandId = task.latestCommand?.commandId;
        add({ threadId, taskId: task.taskId, attemptId: commandId, spaceId: task.spaceId },
          { kind: "managed", taskId: task.taskId, commandId, hostId: task.target.hostId,
            bindingRevision: task.bindingRevision, contextId: task.contextId },
          { ...phase, title: task.title, updatedAt: task.updatedAt, step: task.summary ?? task.target.hostName });
      }
    }
  }
  // The coordination ledger also contains managed and ordinary dispatches without a common attempt id.
  // Only use it for topics not covered by those projections, never add their overlapping totals.
  if (dsh && ctx.coordTopics && ctx.coordView && ctx.threadsSummary && caps.includes(BOT_CAP_THREADS)
    && caps.includes(BOT_CAP_COORD_TOPICS) && caps.includes(BOT_CAP_COORD_VIEW)) {
    const goals = await pages(async cursor => {
      const result = parseBotCoordResult("bot/coord/list", await conn.rpc("bot/coord/list", {
        threadId: ctx.threadId, filter: "completed", across: true, limit: BOT_COORD_MAX_LIMIT, ...(cursor && { cursor }),
      }, { signal }));
      if (!result) return bad();
      return { rows: result.goals, nextCursor: result.nextCursor };
    }, current).catch(unavailable);
    for (const goal of goals ?? []) {
      if (!goal.completedAt || !owns(goal.originThreadId) || (threads.has(goal.originThreadId)
        && (supportsBotDispatchConfig(ctx) || supportsBotTasksView(ctx)))) continue;
      add({ threadId: goal.originThreadId, itemId: goal.goalId }, { kind: "goal", goalId: goal.goalId, revision: goal.revision },
        { title: goal.title, bucket: "done", state: "已完成", updatedAt: goal.completedAt });
    }
  }
  if (!current() || expires <= now()) denied();
  // Current nodes provide neither a single cross-topic snapshot nor a cursor for all dispatch attempts.
  const result: HomeTaskSource = { key: sourceKey, label: source, status: "partial", checkedAt: now(), items: [...items.values()] };
  return { result, targets };
}

/** Independent lease for one explicitly selected directory entry. Never borrow the chat connection. */
export async function connectBotRead(options: BotStoreOptions, session: PlatformSessionRecord, registration: BotCacheRegistration,
  entry: AppBotDirectoryItem, signal: AbortSignal, isCurrent: () => boolean,
  handlers: Pick<BotConnectSessionOptions, 'onClosed' | 'onRevoked' | 'onPush' | 'onWorkView'>) {
  const { account } = options;
  const generation = account.currentGeneration();
  const { nodeId, bot: { botId }, grantEpoch } = entry;
  const { registrationId, epoch } = registration;
  const current = () => !signal.aborted && isCurrent() && platformGenerationMatches(generation, account.currentGeneration());
  if (!session.platformId || !current()) throw new BotError("turn/cancelled");
  const result = await account.connectBot({ nodeId, botId, registrationId, signal });
  if (!result.ok || !current()) throw new BotError("authority/unavailable");
  const { binding, lease } = result.value;
  if (binding.botId !== botId || binding.nodeId !== nodeId || binding.accountId !== session.accountId
    || binding.platformId !== session.platformId || binding.platformOrigin !== session.platformOrigin
    || binding.deviceId !== session.deviceId || binding.deviceKeyFingerprint !== session.deviceKeyFingerprint
    || binding.registrationId !== registrationId || binding.grantEpoch !== grantEpoch || binding.groupScope
    || lease.payload.loginSessionId !== session.loginSessionId || lease.payload.authEpoch.registration !== epoch
    || lease.payload.authEpoch.botGrant !== grantEpoch) throw new BotError("permission/denied");
  return connectBotSession({ ...result.value, publicTransport: options.publicTransport, pinnedTransport: options.pinnedTransport,
    crypto: options.crypto, verify: options.verify, sha256Hex: options.sha256Hex, generation, signal,
    time: () => account.sampleTrustedTime(), isCurrent: current, ...handlers });
}

export async function queryBotHome(options: BotStoreOptions, session: PlatformSessionRecord, registration: BotCacheRegistration,
  entry: AppBotDirectoryItem, signal: AbortSignal, isCurrent: () => boolean) {
  const { account } = options;
  const generation = account.currentGeneration();
  const { nodeId, bot: { botId }, grantEpoch } = entry;
  const { registrationId, epoch } = registration;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const timer = setTimeout(cancel, 15_000);
  signal.addEventListener("abort", cancel, { once: true });
  let conn: BotConnectionHandle | undefined;
  const current = () => !controller.signal.aborted && !signal.aborted && isCurrent()
    && platformGenerationMatches(generation, account.currentGeneration());
  try {
    if (!session.platformId || !current()) throw new BotError("turn/cancelled");
    conn = await connectBotRead(options, session, registration, entry, controller.signal, current, {
      onRevoked: cancel, onClosed: cancel,
      onPush(frame) {
        if (frame.t === "bot/confirm/closed" || frame.t === "bot/turn/terminal" || frame.t === "bot/coord/changed"
          || (frame.t === "bot/private/changed" && frame.kind !== "preview")) cancel();
      },
    });
    const authorized = () => current() && conn?.isOpen() === true;
    if (!authorized()) throw new BotError("turn/cancelled");
    const scope = botCacheScopeKey({ ...session, platformId: session.platformId, nodeId, botId, registrationId,
      registrationEpoch: epoch, botGrantEpoch: grantEpoch });
    const requests = await options.cache.requests.list(scope);
    const checking = new Set(requests.flatMap(row => row.namespace === "decide" ? [row.confirmId] : []));
    return await readBotHomeSource({ entry, conn, current: authorized, signal: controller.signal,
      now: () => account.sampleTrustedTime().now, checking });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    conn?.close(1000, "home-summary-read");
    cancel();
  }
}
