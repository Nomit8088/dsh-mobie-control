import { BOT_CAP_PENDING_DISPATCH, botValueCanonicalJson, isDshWorkPendingList, type DshWorkObserveRecord } from '@dsh-mobile/protocol';
import type { BotAuthenticatedSession } from './admission.ts';
import type { CoordRow } from './coord-ledger.ts';
import { redactDshText, type BotDshDispatch } from './dsh-dispatch.ts';
import { ordinaryPlan } from './engine/turn-intent.ts';
import type { BotEngine } from './engine/types.ts';
import type { BotLedger } from './ledger.ts';
import { digestApproval, dispatchAuthorization, type PendingAction } from './pending-action.ts';
import type { WorkBinding, WorkEvent } from './work-evidence.ts';

type Origin = ReturnType<NonNullable<BotEngine['readDispatchOriginMessage']>>;

/** Check the stored coordinates without scanning a host catalog, claiming a card or loading another chat. */
export function pendingDispatch(ledger: BotLedger, dsh: BotDshDispatch, s: BotAuthenticatedSession, row: CoordRow,
  now: number, across: boolean, original?: Origin) {
  if (!s.context.pendingDispatch || !s.context.negotiatedCaps.includes(BOT_CAP_PENDING_DISPATCH)
    || !across && (!original || row.threadId !== s.scope.threadId)
    || ledger.dispatchConfig.unsettled(s, { threadId: row.threadId }, row.auth)) return;
  const authorization = dispatchAuthorization(s, dsh);
  if (!authorization) return;
  return ledger.coord.workPending(row, now, action => {
    const { args, binding, target, request, preview, catalog } = action;
    const { hostId, grantEpoch, switchRevision, workspaceId, sessionId } = row.auth;
    const turn = ledger.getTurnById(action.turnId);
    return turn?.status === 'completed' && turn.requestId === action.requestId && turn.threadId === row.threadId
      && turn.accountId === s.accountId && turn.botId === s.botId && action.nodeId === s.nodeId && action.accountId === s.accountId
      && action.botId === s.botId && action.threadId === row.threadId && action.sourceMessageId === `user:${action.turnId}`
      && action.authorization === authorization && (across || original?.text === action.text
        && original.revision === Math.max(turn.updatedAt, action.sourceMessageRevision ?? 0))
      && action.expiresAt <= catalog.expiresAt && catalog.hosts.includes(hostId) && !!catalog.revision
      && !!target.targetDigest && target.targetDigest === binding.targetDigest && target.host.hostId === hostId
      && target.host.grantEpoch === grantEpoch && target.switchRevision === switchRevision && !!workspaceId
      && target.workspaceId === workspaceId && target.sessionId === (sessionId ?? null)
      && binding.hostId === hostId && binding.grantEpoch === grantEpoch && binding.switchRevision === switchRevision
      && binding.workspaceId === workspaceId && binding.sessionId === target.sessionId && request.hostId === hostId
      && request.action === args.action && request.instruction === args.instruction && action.argsDigest === digestApproval(args, binding)
      && ('targetRef' in args ? !!args.targetRef && args.targetRef === binding.targetRef && !('title' in request) && !('cwd' in request)
        : botValueCanonicalJson(args) === botValueCanonicalJson(request))
      && (request.action === 'send_to_session' ? request.sessionId === sessionId
        : request.action === 'create_and_send' && !sessionId && request.workspaceId === workspaceId)
      && preview.action === request.action && preview.hostId === hostId && preview.sessionId === sessionId
      && preview.workspaceName === target.workspaceName && (!sessionId || preview.sessionName === target.sessionName)
      && preview.title === action.title && preview.summary === action.summary && preview.instruction === redactDshText(request.instruction, 360);
  });
}

export function hostPending(binding: WorkBinding, fact: DshWorkObserveRecord, observedAt: number): WorkEvent[] {
  const { sessionId, hostId, accountId } = binding;
  if (fact.kind !== 'running' || !sessionId || !binding.requirement || !binding.attemptId
    || binding.requestId !== fact.requestId || binding.runId !== fact.runId || !isDshWorkPendingList(fact.pending)) return [];
  return fact.pending.flatMap(({ kind, interactionKey, revision, createdAt, expiresAt }): WorkEvent[] => {
    if (revision <= fact.revision || createdAt < fact.at || createdAt > observedAt || expiresAt <= observedAt) return [];
    return [{ binding, kind, id: interactionKey, at: createdAt, observedAt, cardId: interactionKey, owner: accountId,
      revision, expiresAt, open: true, label: kind === 'approval' ? '工作台审批' : '工作台提问',
      entry: { kind: 'workbench', hostId, sessionId, interactionKey } }];
  });
}

/** An explicitly named second item is only a plan. The first card never grants it a send. */
export function independentPlan(action: PendingAction, original?: Origin) {
  if (original?.sourceKind !== 'user' || original.isQuoteEnvelope || original.hasAttachments || original.text !== action.text) return;
  const plan = ordinaryPlan(original.text);
  if (plan?.[0] === action.request.instruction) return plan;
}
