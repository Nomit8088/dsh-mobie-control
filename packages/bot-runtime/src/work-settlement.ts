import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { isDshWorkSettlement, parseTextCreation, textCreationProof, type DshWorkObserveRecord } from '@dsh-mobile/protocol';
import type { CoordRow } from './coord-ledger.ts';
import type { BotEngine } from './engine/types.ts';
import type { PendingAction } from './pending-action.ts';
import type { WorkBinding, WorkEvent, WorkRecord } from './work-evidence.ts';

type Origin = ReturnType<NonNullable<BotEngine['readDispatchOriginMessage']>>;
export interface OrdinaryRequirement { revision: number; instructionDigest: string; bindingDigest: string }
const digest = (text: string) => createHash('sha256').update(text).digest('hex');

function bindingDigest(row: CoordRow, text: string, revision: number, instructionDigest: string) {
  const { hostId, workspaceId, sessionId, grantEpoch, switchRevision, accountEpoch, nodeEpoch, botGrantEpoch } = row.auth;
  return digest(JSON.stringify([row.accountId, row.nodeId, row.botId, row.spaceId, row.threadId, row.sourceMessageId,
    row.goalId, row.itemId, row.requestId, hostId, workspaceId, sessionId, grantEpoch, switchRevision, accountEpoch,
    nodeEpoch, botGrantEpoch, text, revision, instructionDigest]));
}

/** Capture the original contract at approval. Persist only on successful delivery, never during a lookup. */
export function ordinaryRequirement(action: PendingAction, row: CoordRow, origin?: Origin): OrdinaryRequirement | undefined {
  if (!origin || origin.sourceKind !== 'user' || origin.hasAttachments || origin.isQuoteEnvelope || origin.text !== action.text
    || !Number.isSafeInteger(origin.revision) || origin.revision < 1 || row.route !== 'ordinary' || row.configAttempt
    || action.sourceMessageId !== row.sourceMessageId || action.sourceMessageId !== `user:${action.turnId}`
    || action.botId !== row.botId || action.accountId !== row.accountId || action.nodeId !== row.nodeId || action.threadId !== row.threadId
    || action.request.action !== 'send_to_session' || !row.auth.workspaceId || !row.auth.sessionId
    || action.request.sessionId !== row.auth.sessionId || action.request.hostId !== row.auth.hostId
    || action.preview.sessionId !== row.auth.sessionId || action.preview.hostId !== row.auth.hostId
    || action.preview.instruction !== action.request.instruction || action.target.workspaceId !== row.auth.workspaceId) return;
  const goal = parseTextCreation(origin.text);
  if (!goal?.workspace || goal.workspace !== action.target.workspaceName || goal.workspace !== action.preview.workspaceName
    || action.request.instruction !== goal.instruction && action.request.instruction !== origin.text) return;
  const instructionDigest = digest(action.request.instruction);
  return { revision: origin.revision, instructionDigest, bindingDigest: bindingDigest(row, origin.text, origin.revision, instructionDigest) };
}

/** A detached ordinary card has one unique item and send number. Reject plans and other attempts. */
export function ordinaryChecks(row: CoordRow, b: WorkBinding, text: string | undefined, plan: boolean): Pick<WorkRecord, 'required'> {
  const saved = row.settlement;
  if (!saved || !text || plan || row.configAttempt || row.route !== 'ordinary' || row.recovered || row.delivery !== 'accepted'
    || b.dispatchId !== undefined || row.sourceRef !== undefined
    || row.pending !== 'none' || !row.ended || row.execution !== 'unknown' || row.observation?.kind !== 'turn_end'
    || !row.auth.workspaceId || !row.auth.sessionId || !row.runId || b.authority !== 'coord' || b.originalId !== row.goalId
    || b.accountId !== row.accountId || b.nodeId !== row.nodeId || b.botId !== row.botId || b.threadId !== row.threadId
    || (b.spaceId ?? '') !== row.spaceId || b.hostId !== row.auth.hostId || b.grantEpoch !== row.auth.grantEpoch
    || b.sessionId !== row.auth.sessionId || b.attemptId !== row.itemId || b.requestId !== row.requestId || b.runId !== row.runId
    || b.requirement !== saved.revision || saved.bindingDigest !== bindingDigest(row, text, saved.revision, saved.instructionDigest)) return {};
  return { required: { checks: [`create.${saved.bindingDigest}`, `readback.${saved.bindingDigest}`], deliveries: [] } };
}

/** Translate only a fresh re-read of the already bound native fulfillment, never the turn end alone. */
export function ordinarySettlement(record: WorkRecord, row: CoordRow, fact: DshWorkObserveRecord, observedAt: number): WorkEvent[] {
  const { settlement, sourceId, requestId, runId, revision, at } = fact;
  const { binding, required } = record;
  if (!row.settlement || !required || record.pending !== false || record.sequence !== row.revision || !record.canonical
    || record.observation !== 'checklist' || record.events.length !== 1 || record.events[0]?.kind !== 'run' || record.events[0].state !== 'ended'
    || !isDeepStrictEqual(required, ordinaryChecks(row, binding, record.searchText, !!record.goalId).required)
    || fact.kind !== 'turn_end' || fact.pending || fact.checklist || !isDshWorkSettlement(settlement) || settlement.readSeq >= revision - 1
    || row.runId !== runId || row.requestId !== requestId || row.observation?.sourceId !== sourceId || row.observation.revision !== revision
    || row.sourceRevision !== revision + 10 || at !== record.activity.at(-1) || at > observedAt
    || !isDeepStrictEqual(settlement, textCreationProof(fact, row.settlement.instructionDigest, settlement.writeSeq, settlement.readSeq, digest))) return [];
  const stamp = { binding, at, observedAt };
  const resultId = `${sourceId}.${settlement.writeSeq}.created`;
  return [
    { ...stamp, kind: 'result', id: resultId, success: true },
    ...required.checks.map(id => ({ ...stamp, kind: 'check' as const, id, passed: true })),
    { ...stamp, kind: 'final', id: `${sourceId}.${settlement.readSeq}.checked`, resultId, ...required },
  ];
}
