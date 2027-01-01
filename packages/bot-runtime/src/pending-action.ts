import { BotError, botValueCanonicalJson, type BotDispatchPending, type BotDshDispatchReceipt, type BotTurnUsage } from "@dsh-mobile/protocol";
import { nodeSha256Hex, type BotSessionActor } from "./admission.ts";
import type { BotDshDispatch, DshPreparedTarget, DshWriteRequest } from "./dsh-dispatch.ts";
import { ExecutionTargets, type DispatchCatalog } from "./execution-target.ts";

/** Private, authenticated storage only. Only preview and the approval coordinates may leave the node. */
export interface PendingAction extends Omit<BotDispatchPending, "revision"> {
  nodeId: string;
  botId: string;
  accountId: string;
  threadId: string;
  requestId: string;
  sourceMessageId: string;
  sourceMessageRevision?: number;
  text: string;
  createdAt: number;
  title: string;
  summary: string;
  args: Record<string, unknown>;
  binding: Record<string, unknown>;
  target: DshPreparedTarget;
  request: Exclude<DshWriteRequest, { action: "stop" }>;
  catalog: DispatchCatalog;
  authorization: string;
  settlement: { usage?: BotTurnUsage; estimatedTokens: number };
}

export const digestApproval = (args: unknown, binding?: Record<string, unknown>) =>
  nodeSha256Hex(Buffer.from(botValueCanonicalJson(binding ? { args, binding } : args)));

/** The admission actor carries the default topic. Bind the host proof to the verified source topic. */
export const dispatchActor = (session: BotSessionActor, threadId: string): BotSessionActor =>
  session.scope.threadId === threadId ? session : { ...session, scope: { ...session.scope, threadId } };

// A second authenticated device may decide. Its own registration and lease are checked by the live admission fence.
export function dispatchAuthorization(session: BotSessionActor, service: BotDshDispatch) {
  const { authEpoch, scope } = session;
  const grant = service.turnGrant(session);
  if (session.groupScope || !authEpoch || !grant || !scope.permissions.dshDispatch || !session.context.dshDispatch) return;
  return digestApproval([authEpoch.account, authEpoch.node, authEpoch.botGrant, scope.botGrantEpoch,
    scope.personalDefinitionRevision ?? null, scope.accountPolicyRevision ?? null, grant]);
}

/** Called only by the winner of a durable claim. No model, new message, retry, or alternative route. */
export async function executePendingAction(action: PendingAction, session: BotSessionActor, service: BotDshDispatch,
  requestId: string, assertCurrent: () => void, onCreated: (receipt: BotDshDispatchReceipt) => void): Promise<BotDshDispatchReceipt> {
  const { target, request, args, binding, catalog } = action;
  const check = () => {
    assertCurrent();
    if (Date.now() >= action.expiresAt || action.expiresAt > catalog.expiresAt) throw new BotError("confirm/expired");
    if (action.nodeId !== session.nodeId || action.accountId !== session.accountId || action.botId !== session.botId
      || !action.authorization || action.authorization !== dispatchAuthorization(session, service)) throw new BotError("permission/denied");
  };
  check();
  if (!/^bot_[0-9a-f]{32}$/.test(requestId) || action.sourceMessageId !== `user:${action.turnId}`
    || !["create_and_send", "send_to_session"].includes(request.action) || !target.targetDigest
    || action.argsDigest !== digestApproval(args, binding) || args.action !== request.action || args.instruction !== request.instruction
    || ("targetRef" in args ? args.targetRef !== binding.targetRef || "title" in request || "cwd" in request
      : botValueCanonicalJson(args) !== botValueCanonicalJson(request))
    || binding.targetDigest !== target.targetDigest || binding.grantEpoch !== target.host.grantEpoch
    || binding.switchRevision !== target.switchRevision || binding.hostId !== target.host.hostId || request.hostId !== binding.hostId
    || binding.workspaceId !== target.workspaceId || binding.sessionId !== target.sessionId
    || (request.action === "send_to_session" ? request.sessionId !== target.sessionId
      : target.sessionId !== null || (!request.cwd && request.workspaceId !== target.workspaceId))) throw new BotError("confirm/mismatch");

  const hosts = new Set(catalog.hosts);
  const signal = AbortSignal.timeout(Math.max(1, action.expiresAt - Date.now()));
  const actor = dispatchActor(session, action.threadId);
  const targets = new ExecutionTargets({ service, actor, signal, hosts, text: action.text, personal: false,
    threadId: action.threadId, turnId: action.turnId, recent: catalog.recent, checkTurn: check });
  const item = await targets.recheckDispatch(catalog, !!binding.selectionRef);
  if (item.hostId !== target.host.hostId || item.workspaceId !== target.workspaceId || (item.sessionId ?? null) !== target.sessionId
    || item.workspaceName !== target.workspaceName || (item.sessionName ?? null) !== target.sessionName) throw new BotError("dsh/target-changed");
  check();
  let consumed = false;
  const receipt = await service.execute(actor, request, target, signal, () => {
    check();
    targets.assertCurrent();
    if (consumed) throw new BotError("confirm/already-consumed");
    consumed = true;
  }, hosts, created => { onCreated(created); check(); }, requestId).catch(error => {
    if (consumed) throw new BotError("dsh/result-unknown");
    throw error;
  });
  if (!consumed || !("hostId" in receipt)) throw new BotError("dsh/result-unknown");
  return receipt;
}
