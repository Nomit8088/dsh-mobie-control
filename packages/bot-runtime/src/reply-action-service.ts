import { randomBytes } from "node:crypto";
import { BOT_REPLY_ACTION_MAX_ITEMS, BotError, type BotActionInvokeArgs, type BotActionListArgs, type BotActionResult,
  type BotPrivateLookupArgs, type BotActionListResult, type BotPrivateLookupResult } from "@dsh-mobile/protocol";
import { nodeSha256Hex, type BotAuthenticatedSession } from "./admission.ts";
import type { AppConnectorAccess } from "./app-connector-access.ts";
import type { CoordService } from "./coord-service.ts";
import type { DispatchConfigService } from "./dispatch-config-service.ts";
import { dispatchConfigEnabled } from "./dispatch-config-service.ts";
import type { BotAccessRequirement, PrivateContext } from "./engine/types.ts";
import type { ReplyCandidate, ReplyMaterial } from "./reply-action-ledger.ts";
import { replyIssueAvailable, type ReplyRead } from "./reply-action-read.ts";
import type { BotWssServerOptions } from "./transport.ts";

export type StartActionRead = (requestId: string, turnId: string, action: ReplyRead) => Promise<void>;
type Args = BotActionListArgs | BotActionInvokeArgs | Extract<BotPrivateLookupArgs, { namespace: "action" }>;
type Context = PrivateContext & {
  actor: AppConnectorAccess;
  assertAccess: (require?: BotAccessRequirement) => number;
  connectionId: string;
  subject: string;
  approval: boolean;
  coord?: CoordService;
  dispatchConfig?: DispatchConfigService;
  visible: (turnId: string, confirmId?: string) => boolean;
  startRead: StartActionRead;
  consumed: () => void;
  withdrawn: (revisions: ReadonlyMap<string, number>) => void;
  now: () => number;
};
type Offer = ReplyCandidate & { ref: string };
const priority = ["locateApproval", "refreshTask", "query", "brief", "plan", "save", "dispatch", "locateTask"] as const;

/** Only the server's supported handlers can issue an action. A task has one destination even when stale. */
export function rankOffers(offers: Offer[]) {
  const selected: Offer[] = [];
  const targets = new Set<string>();
  for (const kind of priority) for (const offer of offers) {
    if (offer.kind !== kind) continue;
    const key = `${kind === "refreshTask" ? "locateTask" : kind}:${offer.ref}`;
    if (targets.has(key)) continue;
    targets.add(key);
    selected.push(offer);
    if (selected.length === BOT_REPLY_ACTION_MAX_ITEMS) return selected;
  }
  return selected;
}

function taskOffer(options: BotWssServerOptions, session: BotAuthenticatedSession, ctx: Context, material: ReplyMaterial): Offer | undefined {
  if (!ctx.coord || !session.context.coordTopics || !session.context.coordView || !ctx.scope.permissions.dshDispatch) return;
  const { threadId, turnId } = material.source;
  try {
    ctx.assertAccess("dshDispatch");
    const view = ctx.coord.view(session, threadId);
    const page = options.ledger.coord.list(view, { threadId, filter: "active", limit: 20 }, ctx.now());
    if (!("goals" in page)) return;
    for (const goal of page.goals) {
      const topic = options.ledger.coord.topics.get(view, goal.goalId);
      if (topic.originThreadId !== threadId || topic.archived) continue;
      const rows = options.ledger.coord.items(view, topic.goalId);
      if (!rows.some(row => row.sourceMessageId === `user:${turnId}`)) continue;
      const { items, lastSeq } = options.ledger.coord.get(view, topic.goalId, ctx.now());
      const active = items.filter(item => !["succeeded", "cancelled", "failed", "interrupted"].includes(item.execution)
        && !["denied", "failed"].includes(item.delivery));
      if (!active.length) continue;
      const stale = active.some(item => item.freshness !== "current" || item.delivery === "unknown" || item.execution === "unknown");
      return { kind: stale ? "refreshTask" : "locateTask", ref: topic.goalId, revision: `${topic.revision}:${lastSeq}` };
    }
  } catch { /* A task that is no longer visible cannot be a navigation target. */ }
}

export async function actionRpc(options: BotWssServerOptions, session: BotAuthenticatedSession, args: Args, ctx: Context):
Promise<BotActionListResult | BotActionResult | BotPrivateLookupResult> {
  const { ledger, engine, appConnections, admission } = options;
  const db = ledger.replyActions;
  const { actor, connectionId, now } = ctx;
  const scope = { ...ctx.scope, receiptOwner: nodeSha256Hex(Buffer.from(JSON.stringify([admission.platformId,
    session.loginSessionId, session.registrationId, session.deviceId, session.authEpoch.account, session.authEpoch.node,
    session.authEpoch.registration]))) };
  const { botId, accountId, threadId } = scope;
  const current = () => {
    const live = admission.checkRuntimeAccess(session);
    if (!live.allowed || ctx.signal.aborted || scope.botGrantEpoch !== session.authEpoch.botGrant) throw new BotError("permission/denied");
    return live.policy;
  };
  const bound = () => ledger.spaces.threadScope(botId, accountId, threadId);
  const admitted = (result: BotActionResult) => {
    if (result.kind !== "read") return true;
    const turn = ledger.getTurnByRequestId(botId, accountId, result.requestId);
    return turn?.turnId === result.turnId && turn.threadId === threadId;
  };
  const checkResult = (result: BotActionResult) => {
    const source = db.resultSource(scope, result.requestId);
    if (!source || source.threadId !== threadId || source.spaceId !== args.spaceId || source.contextId !== args.contextId
      || ledger.coord.erasing(botId, accountId, threadId)) throw new BotError("private/stale");
    if (result.kind === "approval" || (result.kind === "navigate" && result.target === "approval")) {
      const id = result.kind === "approval" ? result.confirmId : result.ref;
      const card = ledger.privateRecords.card(scope, id);
      if (!ctx.approval || !card || !ctx.visible(card.turnId, id)) throw new BotError("permission/denied");
    } else if (result.kind === "navigate" && result.target === "task") {
      ctx.assertAccess("dshDispatch");
      if (!ctx.coord || !session.context.coordTopics) throw new BotError("permission/denied");
      ledger.coord.items(ctx.coord.view(session, threadId), result.ref);
    } else if (result.kind === "dispatch") {
      ctx.assertAccess("dshDispatch");
      if (!ctx.dispatchConfig || !dispatchConfigEnabled(session)) throw new BotError("permission/denied");
    } else if (result.kind === "read") {
      ctx.assertAccess("connectors");
      if (!session.context.gitlabConnection || bound()) throw new BotError("permission/denied");
      if (!admitted(result)) throw new BotError("private/result-unknown");
    } else throw new BotError("private/stale");
    return result;
  };
  current();
  if ("namespace" in args) {
    const value = db.lookup(scope, args);
    if (value && !admitted(value)) return { schemaVersion: 1, state: "pending" };
    return value ? { schemaVersion: 1, state: "recorded", ref: { kind: "action", value: checkResult(value) } }
      : { schemaVersion: 1, state: "unknown" };
  }
  const list = "displayGeneration" in args;
  if (list && !db.retire(connectionId, args.displayGeneration)) throw new BotError("private/stale");
  if (!list) {
    const replay = db.replay(scope, args);
    if (replay) return checkResult(replay);
  }
  const latest = () => {
    if (ledger.coord.erasing(botId, accountId, threadId) || ledger.getActiveTurn(botId, accountId)) return;
    const m = db.latest(scope, args);
    if (!m || (args.sourceMessageId && args.sourceMessageId !== m.source.sourceMessageId)) return;
    if (m.source.sourceKind === "assistant") {
      const text = engine.readReplyText?.(scope, m.source.sourceMessageId);
      if (!text || (m.issue && m.issue.messageDigest !== nodeSha256Hex(Buffer.from(text.trim())))) return;
    } else if (!ctx.visible(m.source.turnId)) return;
    return m;
  };
  const material = latest();
  const available = (m: ReplyMaterial) => !!(m.issue && !args.spaceId && !args.contextId && !bound()
    && appConnections && replyIssueAvailable(m.issue, appConnections, actor));
  let preview: Awaited<ReturnType<NonNullable<typeof engine.prepareSave>>> | undefined;
  if (material?.issue && (material.kind === "brief" || material.kind === "plan") && ctx.approval && options.privateGitlab
    && engine.prepareSave && available(material) && (list || db.peek(scope, args, connectionId, now()) === "save")) {
    const finishCheck = list ? db.checkingSave(connectionId, material.source.turnId) : undefined;
    try { preview = await engine.prepareSave(ctx, material.source, material.issue); }
    catch { /* No independently verifiable target, no save. */ }
    ctx.assertAccess();
    const listOrder = finishCheck?.(preview?.targetRevision);
    if (!list) {
      const replay = db.replay(scope, args);
      if (replay) return checkResult(replay);
      // Another check may already have withdrawn this click while the connector was reading.
      db.peek(scope, args, connectionId, now());
    }
    const refreshed = latest();
    if (!refreshed || refreshed.source.sourceMessageId !== material.source.sourceMessageId
      || refreshed.source.sourceRevision !== material.source.sourceRevision) throw new BotError("private/stale");
    const withdrawn = db.reconcileSave(material, preview?.targetRevision, listOrder);
    if (withdrawn.size) ctx.withdrawn(withdrawn);
  }
  const offers: Offer[] = [];
  if (material) {
    if (ctx.approval) {
      const { cards } = ledger.privateRecords.records(scope, { schemaVersion: 1, threadId, filter: "pending", limit: 1,
        spaceId: args.spaceId, contextId: args.contextId }, ctx.visible, connectionId, now());
      const card = cards[0];
      if (card && card.source.spaceId === args.spaceId && card.source.contextId === args.contextId && card.expiresAt > now()) {
        offers.push({ kind: "locateApproval", ref: card.confirmId, revision: String(card.revision), expiresAt: card.expiresAt });
      }
    }
    const task = taskOffer(options, session, ctx, material);
    if (task) offers.push(task);
    if (material.issue && available(material)) {
      const ref = material.source.sourceMessageId;
      const revision = JSON.stringify(material.issue);
      if (material.kind === "query") offers.push({ kind: "query", ref, revision });
      if (material.kind === "result") offers.push({ kind: "brief", ref, revision }, { kind: "plan", ref, revision });
      if (preview) offers.push({ kind: "save", ref, revision: JSON.stringify([revision, preview.targetRevision]) });
    }
    if (ctx.dispatchConfig && dispatchConfigEnabled(session) && !args.spaceId && !args.contextId && !bound()) {
      const userMsgId = `user:${material.source.turnId}`;
      if (ctx.dispatchConfig.canDispatchMessage(session, { threadId }, material.source.turnId, userMsgId)) {
        offers.push({ kind: "dispatch", ref: userMsgId, revision: `${material.source.turnId}:${material.source.sourceRevision}` });
      }
    }
  }
  const policy = current();
  const until = Math.min(policy.expiresAt, session.leaseExpiresAt, session.loginAbsoluteExpiresAt);
  const selected = rankOffers(offers).map(({ kind, ref, revision, expiresAt }) => ({ kind, ref,
    expiresAt: Math.min(until, expiresAt ?? Infinity),
    revision: (kind === "save" ? `${preview!.targetRevision}:` : "") + nodeSha256Hex(Buffer.from(JSON.stringify([admission.platformId, ctx.subject, policy.policyRevision,
      scope.personalDefinitionRevision, scope.accountPolicyRevision, ref, revision]))),
  }));
  if (list) return db.list(scope, args, connectionId, material, selected, now());
  if (!material) throw new BotError("private/stale");
  const { requestId } = args;
  const operationId = `op_${randomBytes(16).toString("base64url")}`;
  let read: ReplyRead | undefined;
  const result = db.consume(scope, args, connectionId, material, selected, now(), kind => {
    const target = selected.find(item => item.kind === kind);
    if (!target) throw new BotError("private/stale");
    const common = { schemaVersion: 1 as const, requestId, operationId };
    if (kind === "locateApproval" || kind === "locateTask" || kind === "refreshTask") {
      return { ...common, kind: "navigate", target: kind === "locateApproval" ? "approval" : "task", ref: target.ref };
    }
    if (kind === "save" && preview) return { ...common, kind: "approval", confirmId: preview.register().confirmId };
    if (kind === "dispatch" && ctx.dispatchConfig && dispatchConfigEnabled(session)) {
      const userMsgId = `user:${material.source.turnId}`;
      const orig = ctx.dispatchConfig.createDispatchOriginFromMessage(session, { threadId }, operationId, material.source.turnId, userMsgId);
      return {
        ...common,
        kind: "dispatch",
        originRef: orig.originRef,
        originRevision: orig.originRevision,
        ...(orig.previewId ? { previewId: orig.previewId } : {}),
      };
    }
    if ((kind === "query" || kind === "brief" || kind === "plan") && material.issue) {
      if (ledger.getTurnByRequestId(botId, accountId, requestId)) throw new BotError("private/conflict");
      read = { kind, issue: material.issue, operationId, originRef: material.originRef };
      return { ...common, kind: "read", turnId: `turn_${randomBytes(10).toString("base64url")}` };
    }
    throw new BotError("private/stale");
  });
  ctx.consumed();
  if (read && result.kind === "read") {
    try { await ctx.startRead(requestId, result.turnId, read); }
    catch (error) {
      if (error instanceof BotError && (error.code === "turn/quota-exceeded" || error.code === "turn/busy"
        || error.code === "turn/request-id-conflict")) db.refuseRead(scope, result, error.code);
      throw error;
    }
  }
  return checkResult(result);
}
