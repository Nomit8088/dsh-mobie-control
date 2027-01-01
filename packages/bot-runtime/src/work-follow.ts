import { createHash } from "node:crypto";
import { BOT_CAP_COORD_VIEW, BOT_CAP_DSH_DISPATCH, BOT_CAP_TASK_PUSH, BOT_PUSH_EVENT_LIFETIME_MS, acceptsBotWork,
  makeBotPushEventId, type BotDispatchReceiptMilestone, type BotTaskPushKind } from "@dsh-mobile/protocol";
import type { BotAuthenticatedSession } from "./admission.ts";
import type { CoordLedger, CoordRow } from "./coord-ledger.ts";
import { instructionOf, permitsDelegation } from "./engine/turn-intent.ts";
import type { BotNotificationPublisher } from "./notifications.ts";
import type { WorkRecord } from "./work-evidence.ts";
import { decideWorkNotice, type WorkNoticeHint, type WorkNoticePreference } from "./work-notice.ts";

/** A dispatch receipt proves a single run. Only a verified goal may use task-result. */
export function dispatchNotificationKind(milestone: BotDispatchReceiptMilestone): BotTaskPushKind {
  return milestone === "succeeded" || milestone === "turn_end" ? "bot/task-milestone" : "bot/task-attention";
}

export function acceptsFollow(s: BotAuthenticatedSession) {
  return !s.groupScope && !s.context.managedSkillSpaceId && s.context.taskPush === true && s.context.coordView === true
    && s.context.nodeId === s.nodeId && s.context.accountId === s.accountId && s.context.botId === s.botId
    && s.context.deviceId === s.deviceId
    && !!s.workOffer && acceptsBotWork(s.workOffer, s.context)
    && s.context.dshDispatch === true
    && [BOT_CAP_DSH_DISPATCH, BOT_CAP_COORD_VIEW, BOT_CAP_TASK_PUSH].every(cap => s.workOffer!.includes(cap) && s.context.negotiatedCaps.includes(cap));
}

/** Only the owner's original dispatch can opt into an existing event stream. */
export function followPreference(text?: string, standalone = false): WorkNoticePreference | undefined {
  if (!text || text.length > 512 || instructionOf(text) !== text || !permitsDelegation(text.replace(/(^|[，,。；;！!])只在(?=结束|完成|做完|弄完)/u,'$1'))
    || /[\n「」“”"『』]|举例|引用|转述|翻译|取消|停止|无需|不需要|不用|不必|不要|别|算了|免了|据说|他说/u.test(text)) return;
  const parts = text.trim().replace(/[。！!]+$/u, '').split(/[，,。；;！!]/u);
  if (standalone && parts.length !== 1) return;
  const clause = parts.at(-1)!.trim().replace(/^(?:并|请)?(?:帮我)?/u, '');
  if (/^(?:只在)?(?:结束|完成|做完|弄完|搞定)(?:了|时|后|之后|以后|的时候)?(?:请|再)?(?:告诉我|通知我|提醒我)$/u.test(clause)) return 'finish';
  if (/^(?:分阶段|按阶段|每阶段)(?:向我)?(?:汇报|反馈|报告|同步)(?:进度|进展|结果|情况)?$/u.test(clause)) return 'milestones';
  if (/^(?:持续|继续)(?:跟进|跟踪|追踪)(?:这件事|此事|进展|进度)?$/u.test(clause)) return 'important';
}

/** Do not treat a clause in the dispatch itself, a mentioned target or a quoted sentence as withdrawal. */
export function followCommand(text?: string) {
  if (text && /^(?:请|麻烦)?(?:停止|取消|不用再?|不必再?|不要再?|别再?)(?:提醒我|通知我|跟进|汇报(?:进度|进展)?)(?:了|吧)?[。！!]*$/u.test(text.trim())) return 'quiet';
  return followPreference(text,true);
}

const sha = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const kinds = { pending: 'bot/task-attention', failure: 'bot/task-attention', milestone: 'bot/task-milestone',
  final: 'bot/task-result' } satisfies Record<string, BotTaskPushKind>;

/** The source reopens the authorized original, including its current requirement and attempt.
 * Neither a wake-up nor the notification journal can supply missing execution evidence. */
export function workReport(row: CoordRow, record: WorkRecord, hint: WorkNoticeHint, now: number) {
  const b = record.binding;
  if (!row.workFollow || row.workFollow === 'quiet' || row.route !== 'ordinary' || row.configAttempt
    || row.delivery !== 'accepted' || row.freshness !== 'current' || row.spaceId || b.spaceId !== null
    || row.nodeId !== b.nodeId || row.accountId !== b.accountId || row.botId !== b.botId || row.threadId !== b.threadId
    || row.goalId !== b.originalId || row.requestId !== b.requestId || row.auth.hostId !== b.hostId
    || row.auth.grantEpoch !== b.grantEpoch || row.auth.sessionId !== b.sessionId || row.runId !== b.runId) return;
  const notice = decideWorkNotice(record, hint, row.workFollow, now);
  if (!notice) return;
  const occurredAt = notice.at, expiresAt = Math.min(occurredAt + BOT_PUSH_EVENT_LIFETIME_MS, notice.expiresAt ?? Infinity);
  if (expiresAt <= now || row.workSince !== undefined && occurredAt < row.workSince) return;
  const kind = kinds[notice.kind];
  // Use the original coordination event key so reading the original card also retires this push.
  const key = b.authority === 'coord' && b.requirement === undefined ? notice.eventId
    : sha(JSON.stringify([b.authority, b.originalId, b.requirement, b.requestId, b.attemptId, b.runId, notice.eventId]));
  const eventId = makeBotPushEventId(row.nodeId, row.botId, kind, row.threadId, key, sha);
  return { eventId, itemId: row.itemId, kind, occurredAt, expiresAt };
}

/** A single account-wide claim covers both phones, replays and competing event transports. */
export async function deliverWorkNotice(db: CoordLedger, publisher: BotNotificationPublisher, hint: WorkNoticeHint,
  current: () => { row: CoordRow; record: WorkRecord; policyRevision: number } | undefined,
  now: () => number, signal: AbortSignal) {
  const read = () => {
    if (signal.aborted) return;
    const value = current();
    if (!value) return;
    const report = workReport(value.row, value.record, { ...hint, nativeApproval: false, historical: false }, now());
    if (report) return { ...report, policyRevision: value.policyRevision, botId: value.row.botId,
      accountId: value.row.accountId, threadId: value.row.threadId };
  };
  // Let a simultaneous personal card take precedence over a milestone.
  if (hint.stageId) await Promise.resolve();
  const report = read();
  const silent = !!(hint.nativeApproval || hint.historical);
  if (!report || !db.claimWorkReport(report, silent) || silent) return;
  const reauthorize = () => {
    const live = read();
    return live?.eventId === report.eventId && live.policyRevision === report.policyRevision && db.workReportCurrent(report.eventId);
  };
  try {
    const result = await publisher.publishTaskOnce({ ...report, reauthorize }, signal);
    db.settleWorkReport(report.eventId, result !== 'recorded' ? 'suppressed' : reauthorize() ? 'work-sent' : 'revoke');
  } catch {
    // A lost acknowledgement is not permission to send again.
    db.settleWorkReport(report.eventId, 'revoke');
  }
}
