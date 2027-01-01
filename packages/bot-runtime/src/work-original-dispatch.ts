import { isDeepStrictEqual } from 'node:util';
import { BOT_CAP_DISPATCH_CONFIG, BOT_CAP_DSH_DISPATCH, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_WORK_ENTRY,
  BotError, acceptsBotWork, parseBotDispatchConfigResult,
  parseDshConfigInspectReply, sameDispatchModelChoice, type DispatchPreview } from '@dsh-mobile/protocol';
import { nodeSha256Hex, type BotAuthenticatedSession } from './admission.ts';
import { dispatchOwnerKey, dispatchTopicKey, newDispatchOpaqueId, type StoredIntent, type StoredOrigin, type StoredPreview } from './dispatch-config-ledger.ts';
import type { DispatchConfigServiceDeps } from './dispatch-config-service.ts';
import { workRequest, type Offer, type Request, type Snapshot, type WorkHandoff } from './engine/work-handoff.ts';
import { digestApproval } from './pending-action.ts';
import { dispatchWorkLabel, type DispatchWorkEntry, type dispatchWorkSource } from './work-dispatch.ts';

type Session = BotAuthenticatedSession;
type Recheck = (session: Session, signal: AbortSignal) => Promise<void>;
export type OriginalWorkOptions = {
  signal: AbortSignal; check: () => void; proposals?: Snapshot['proposals']; dispatchId?: string; previewId?: string;
  files?: Pick<Snapshot, 'report' | 'displayedFiles' | 'files'> & {
    dispatchId: string; digest: string; target: { id: string; revision: number }; instruction: string; recheck: Recheck;
  };
};
type Guard = {
  dispatchId: string; version: string; argsDigest: string; textDigest: string; expiresAt: number;
  proposalTurn?: string; continuation: boolean; fileCheck?: Recheck; cardDigest: string; messageRevision?: number; hostPolicyRevision: number;
};
const sha = (text: string) => nodeSha256Hex(Buffer.from(text));
const changed = () => new BotError('dsh/target-changed');
const scope = ({ nodeId, accountId, botId, scope: { threadId } }: Session) => ({ nodeId, accountId, botId, threadId });
const targetOf = ({ target, boundSessionId }: StoredIntent) => ({ hostId: target.hostId, workspaceId: target.workspaceId,
  mode: 'continue' as const, route: 'ordinary' as const, sessionId: boundSessionId! });
const version = ({ intent, entry, origin, runningPeers }: DispatchWorkEntry) => digestApproval([intent.dispatchId, intent.attemptId,
  intent.sendRequestId, intent.boundSessionId, intent.runId, intent.revision, intent.inspectRevision, intent.source,
  intent.result, intent.actual, intent.files, intent.boundConfigRevision ?? null, entry.previewDigest, origin, runningPeers ?? null]);
const cardDigest = (entry: StoredPreview, origin: StoredOrigin) => digestApproval([
  entry.preview, entry.owner, entry.topic, entry.authEpoch, entry.grantEpoch, entry.policyRevision, entry.switchRevision,
  { ...origin, state: 'active', revision: origin.state === 'claimed' ? origin.revision - 1 : origin.revision },
]);

/** Server-only evidence for the original confirmation sheet. A restart loses the guards, never the durable claim. */
export class OriginalDispatch {
  readonly #guards = new Map<string, Guard>();
  constructor(private readonly deps: DispatchConfigServiceDeps, private readonly now: () => number,
    private readonly source: (session: Session) => ReturnType<typeof dispatchWorkSource>,
    private readonly readable: (session: Session, entry: StoredPreview, origin: StoredOrigin) => boolean,
    private readonly binding: (entry: StoredPreview, session: Session) => string) {}

  close() { this.#guards.clear(); }
  forget(id: string) { this.#guards.delete(id); }

  private check(session: Session) {
    this.source(session).check();
    const { context: ctx, workOffer } = session;
    if (!ctx.privateRecords || !ctx.privateApproval || !this.deps.dsh.supportsDispatchConfig || this.deps.canStartWork?.() === false
      || !workOffer || !acceptsBotWork(workOffer, ctx) || ctx.deviceId !== session.deviceId || ctx.registrationId !== session.registrationId
      || ![BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_DSH_DISPATCH, BOT_CAP_DISPATCH_CONFIG, BOT_CAP_WORK_ENTRY]
        .every(cap => workOffer.includes(cap) && ctx.negotiatedCaps.includes(cap))) {
      throw new BotError('permission/denied');
    }
  }

  private select(session: Session, dispatchId?: string, label?: string, files = false, continuation?: { claimId?: string }) {
    this.check(session);
    const record = this.source(session).original(dispatchId, label, continuation);
    if (!record) return;
    const { origin, entry } = record, human = origin.humanSource;
    if (entry.policyRevision !== session.context.policyRevision) return;
    if (files && !(origin.kind === 'message' && human?.origin === 'user_message'
      || origin.kind === 'direct' && human?.origin === 'direct_entry' && origin.needsSecondCheck && entry.preview.needsSecondCheck)) return;
    if (human?.origin === 'user_message') {
      const message = this.deps.readUserMessage?.(scope(session), human.turnId, human.userMessageId);
      if (!message || message.hasAttachments || message.isQuoteEnvelope || message.sourceKind !== 'user'
        || message.revision !== human.revision || message.text !== origin.instruction) return;
    }
    return record;
  }

  originalDispatch(session: Session, dispatchId?: string) {
    return this.select(session, dispatchId, undefined, true)?.intent;
  }

  previews(session: Session, id?: string) {
    this.check(session);
    const rows = this.deps.ledger.dispatchConfig, { threadId } = session.scope;
    return rows.pendingWorkPreviews(session, threadId, this.now(), id).filter(entry => {
      const p = entry.preview, origin = rows.getOrigin(session, p.originRef);
      if (!origin || origin.state !== 'active' || origin.previewId !== p.previewId || origin.expiresAt <= this.now()
        || entry.state !== 'pending' || entry.policyRevision !== session.context.policyRevision || !this.readable(session, entry, origin)
        || dispatchTopicKey(origin.topic) !== dispatchTopicKey({ threadId }) || dispatchTopicKey(entry.topic) !== dispatchTopicKey(origin.topic)
        || !isDeepStrictEqual(origin.source, p.source) || p.instruction !== origin.instruction || sha(p.instruction) !== p.instructionDigest
        || p.instructionDigest !== origin.instructionDigest || sha(JSON.stringify(p)) !== entry.previewDigest
        || this.binding(entry, session) !== p.bindingDigest) return false;
      if (entry.originalWork || origin.kind === 'work') {
        try { this.checkCard(session, entry); } catch { return false; }
      }
      return true;
    });
  }

  private pending(session: Session, id?: string) {
    const candidates = this.previews(session, id);
    if (candidates.length === 1) return candidates[0];
  }

  private notify(session: Session, p: DispatchPreview) {
    const origin = this.deps.ledger.dispatchConfig.getOrigin(session, p.originRef);
    if (!origin || !this.deps.onDispatchPreview || origin.state !== 'active' || origin.previewId !== p.previewId) throw changed();
    this.deps.onDispatchPreview({ ownerKey: dispatchOwnerKey(session), threadId: session.scope.threadId,
      originRef: origin.originRef, originRevision: origin.revision, previewId: p.previewId });
  }

  handoff(session: Session, options: OriginalWorkOptions): WorkHandoff {
    const { signal, check, files, proposals, previewId, dispatchId } = options;
    const owner = scope(session);
    const find = (request: Request) => {
      const proposal = request.action === 'proposal' && proposals?.length === 1 ? proposals[0] : undefined;
      if (dispatchId && files && files.dispatchId !== dispatchId) return;
      return this.select(session, dispatchId ?? files?.dispatchId ?? proposal?.targetId, request.label, !!files,
        request.action === 'continue' ? {} : undefined);
    };
    return {
      inspect: request => {
        signal.throwIfAborted();
        check();
        if (request.action === 'preview') {
          const pending = this.pending(session, previewId);
          if (!pending) return;
          return { ...owner, allowed: ['preview'], grant: pending.preview.bindingDigest,
            preview: { id: pending.preview.previewId, revision: pending.preview.revision, pending: true } };
        }
        const original = find(request);
        if (!original) return;
        const { intent, entry, origin } = original;
        const grant = digestApproval([entry.authEpoch, entry.grantEpoch, entry.switchRevision, entry.policyRevision, version(original), files?.digest ?? null]);
        const target = { id: files?.target.id ?? intent.dispatchId, revision: files?.target.revision ?? intent.revision,
          sessionId: intent.boundSessionId!, label: dispatchWorkLabel(origin.instruction), terminal: true,
          config: digestApproval([intent.requested, intent.catalogRevision, intent.boundConfigRevision ?? intent.configRevision]),
          run: { requestId: intent.sendRequestId, attemptId: intent.attemptId, runId: intent.runId! } };
        if (files) return { ...owner, grant, target, allowed: ['test', 'repair', 'deduplicate', 'copy'],
          report: files.report, displayedFiles: files.displayedFiles, files: files.files };
        return { ...owner, grant, target, allowed: ['redo', 'continue'], proposals };
      },
      open: (kind, item) => {
        signal.throwIfAborted();
        check();
        const pending = this.pending(session, previewId)?.preview;
        if (kind !== 'preview' || !pending || pending.previewId !== item.id || pending.revision !== item.revision) throw changed();
        this.notify(session, pending);
      },
      present: async (turnId, offer, recheck) => {
        const request = workRequest(offer.text);
        const original = request && find(request);
        if (!original || !request || (offer.proposal ? request.action !== 'proposal' : request.action !== offer.action)
          || offer.sessionId !== original.intent.boundSessionId || offer.targetId !== (files?.target.id ?? original.intent.dispatchId)
          || offer.revision !== (files?.target.revision ?? original.intent.revision)) throw changed();
        await this.prepare(session, original, turnId, offer, options, recheck);
      },
    };
  }

  private available(session: Session, intent: StoredIntent, except?: string) {
    const { ledger } = this.deps, target = targetOf(intent);
    if (ledger.dispatchConfig.superseded(intent, except)
      || ledger.dispatchConfig.unsettledForTopic(session, intent.topic, target).some(row => row.dispatchId !== except)
      || ledger.dispatchConfig.isSessionOccupiedByOther(target.hostId, target.sessionId, except)
      || ledger.coord.unsettled(scope(session), target) || ledger.personal.hasQueuedOrActive(session, target.hostId, target.sessionId)) {
      throw new BotError('turn/busy');
    }
  }

  private async verifyHost(session: Session, { intent, entry, runningPeers }: DispatchWorkEntry, signal: AbortSignal, check: () => void, fileCheck?: Recheck) {
    const { dispatchId, attemptId, sendRequestId, boundSessionId: sessionId } = intent;
    const { dsh } = this.deps;
    check();
    // A stale busy flag cannot exclude a second completed candidate. Inspect without settling it.
    for (const peer of runningPeers ?? []) {
      const live = parseDshConfigInspectReply(await dsh.configInspect(session, peer.target.hostId, 'ordinary',
        { schemaVersion: 1, dispatchId: peer.dispatchId, attemptId: peer.attemptId, sendRequestId: peer.sendRequestId,
          sessionId: peer.boundSessionId }, signal));
      check();
      if (!live || live.delivery !== 'accepted' || live.sessionId !== peer.boundSessionId || live.runId !== peer.runId
        || live.executionEnded !== false || !live.sessionBusy || live.pendingInteraction || live.verification !== 'matched'
        || live.nextCursor || live.actualTruncated || !isDeepStrictEqual(live.actual, peer.actual)
        || live.revision !== peer.inspectRevision || live.observedAt < peer.verifiedAt! || live.observedAt > this.now()
        || this.now() - live.observedAt > 60_000 || !sameDispatchModelChoice(live.applied, peer.requested)
        || live.boundConfigRevision !== (peer.boundConfigRevision ?? peer.configRevision)) throw changed();
    }
    const reply = parseDshConfigInspectReply(await dsh.configInspect(session, intent.target.hostId, 'ordinary',
      { schemaVersion: 1, dispatchId, attemptId, sendRequestId, sessionId }, signal));
    check();
    if (!reply || reply.delivery !== 'accepted' || !reply.executionEnded || reply.sessionBusy || reply.pendingInteraction
      || reply.turnOutcome !== (intent.result === 'succeeded' ? 'completed' : intent.result)
      || reply.verification !== 'matched' || reply.runId !== intent.runId || reply.sessionId !== sessionId
      || reply.revision !== intent.inspectRevision || reply.observedAt < intent.verifiedAt! || reply.observedAt > this.now()
      || this.now() - reply.observedAt > 60_000 || reply.nextCursor || reply.actualTruncated || !isDeepStrictEqual(reply.actual, intent.actual)
      || reply.applied && !sameDispatchModelChoice(intent.requested, reply.applied)
      || reply.boundConfigRevision && reply.boundConfigRevision !== (intent.boundConfigRevision ?? intent.configRevision)
      || !isDeepStrictEqual(reply.files, intent.filesReported ? intent.files.map(({ name, seq, index }) => ({ name, seq, index })) : undefined)) throw changed();
    const { catalog, grantEpoch, switchRevision, policyRevision } = await dsh.configCatalog(session,
      { schemaVersion: 1, target: targetOf(intent) }, signal, entry.grantEpoch, entry.switchRevision);
    check();
    if (grantEpoch !== entry.grantEpoch || switchRevision !== entry.switchRevision || !Number.isSafeInteger(policyRevision) || policyRevision < 1
      || catalog.origin !== 'session' || catalog.busy || catalog.partial || catalog.expiresAt <= this.now()
      || catalog.catalogRevision !== intent.catalogRevision || catalog.configRevision !== (intent.boundConfigRevision ?? intent.configRevision)
      || !sameDispatchModelChoice(catalog.selected, intent.requested)) throw changed();
    if (fileCheck) {
      await fileCheck(session, signal);
      check();
    }
    // The paired lease tracks the host policy. The card separately tracks the node's policy.
    return { catalog, hostPolicyRevision: policyRevision };
  }

  private async prepare(session: Session, original: DispatchWorkEntry, turnId: string, offer: Offer, options: OriginalWorkOptions, recheck: () => void) {
    const { ledger } = this.deps, { intent, entry } = original;
    const { files, signal } = options;
    const turn = ledger.getTurnById(turnId);
    const { threadId } = session.scope;
    const instruction = files?.instruction ?? [offer.action === 'redo' ? '按原配置重新执行以下委托，保留旧版结果。' : '继续修改以下委托，保留其他要求。',
      original.origin.instruction, ...offer.limits.map(limit => `本次限制：${limit}`)].join('\n');
    if (!instruction.trim() || instruction.length > 16_000 || !turn?.argsDigest || turn.accountId !== session.accountId || turn.botId !== session.botId
      || turn.threadId !== threadId || !this.deps.onDispatchPreview || !this.deps.readUserMessage || files && (!files.digest || !files.recheck || !files.instruction)
      || !!files !== !['continue','redo'].includes(offer.action)) throw changed();
    const check = () => {
      signal.throwIfAborted();
      options.check();
      recheck();
      const active = ledger.getActiveTurn(session.botId, session.accountId);
      if (active?.turnId !== turnId || active.argsDigest !== turn.argsDigest || active.threadId !== threadId
        || offer.proposal && ledger.previousCompletedTurn(turnId) !== offer.proposal.turnId) throw changed();
      this.available(session, intent);
    };
    const { catalog, hostPolicyRevision } = await this.verifyHost(session, original, signal, check, files?.recheck);
    check();
    const now = this.now(), expiresAt = Math.min(now + 600_000, session.leaseExpiresAt, session.context.policyExpiresAt,
      session.loginAbsoluteExpiresAt, offer.proposal?.expiresAt ?? Infinity);
    const originRef = newDispatchOpaqueId('orig'), previewId = newDispatchOpaqueId('pv');
    const owner = dispatchOwnerKey(session), topic = { threadId };
    const origin: StoredOrigin = { originRef, owner, topic, kind: 'work', state: 'active', revision: 1, expiresAt,
      workSource: { dispatchId: intent.dispatchId, attemptId: intent.attemptId, bindingDigest: intent.bindingDigest },
      instruction, instructionDigest: sha(instruction), needsSecondCheck: false,
      source: { threadId, turnId, requestId: `req_${originRef}`, sourceKind: 'user', sourceMessageId: `user:${turnId}`, sourceRevision: 1 } };
    const { provider, model } = intent.requested;
    const current: StoredPreview = { owner, topic, state: 'pending', createdAt: now, updatedAt: now, originalWork: true,
      authEpoch: entry.authEpoch, grantEpoch: entry.grantEpoch, policyRevision: entry.policyRevision, switchRevision: entry.switchRevision,
      preview: { previewId, originRef, confirmId: newDispatchOpaqueId('cfm'), source: origin.source, target: targetOf(intent),
        hostName: entry.preview.hostName, workspaceName: entry.preview.workspaceName,
        ...(entry.preview.sessionName && { sessionName: entry.preview.sessionName }), instruction, instructionDigest: origin.instructionDigest,
        catalog, pick: { provider, model }, choice: intent.requested, scope: 'session', revision: 1, bindingDigest: '', expiresAt, ready: true } };
    current.preview = { ...current.preview, bindingDigest: this.binding(current, session) };
    if (expiresAt <= now || catalog.expiresAt <= now || !parseBotDispatchConfigResult('bot/dispatch/preview', { schemaVersion: 1, preview: current.preview })) throw changed();
    const op = `work_${sha(turnId)}`;
    const linked = ledger.coord.atomic(() => {
      ledger.dispatchConfig.saveOrigin(session, op, sha(originRef), origin, now);
      ledger.dispatchConfig.savePreview(session, op, sha(previewId), current, now);
      const linked = ledger.dispatchConfig.getOrigin(session, originRef);
      if (!linked || linked.previewId !== previewId || !this.readable(session, current, linked)) throw changed();
      return linked;
    });
    for (const [id, guard] of this.#guards) if (guard.expiresAt <= now) this.forget(id);
    this.#guards.set(previewId, { dispatchId: intent.dispatchId, version: version(original), argsDigest: turn.argsDigest, hostPolicyRevision,
      continuation: !!original.runningPeers,
      textDigest: sha(offer.text), expiresAt, proposalTurn: offer.proposal?.turnId, fileCheck: files?.recheck, cardDigest: cardDigest(current, linked) });
    this.notify(session, current.preview);
  }

  checkCard(session: Session, card: StoredPreview, claimed?: StoredIntent) {
    const { ledger } = this.deps, { previewId, originRef, source } = card.preview;
    const guard = this.#guards.get(previewId);
    if (!guard) throw changed();
    const original = this.select(session, guard.dispatchId, undefined, !!guard.fileCheck,
      guard.continuation ? { claimId: claimed?.dispatchId } : undefined);
    const entry = ledger.dispatchConfig.getPreview(session, previewId), origin = ledger.dispatchConfig.getOrigin(session, originRef);
    const turn = ledger.getTurnById(source.turnId);
    const message = this.deps.readUserMessage?.(scope(session), source.turnId, source.sourceMessageId);
    if (!original || guard.version !== version(original) || guard.expiresAt <= this.now() || !entry?.originalWork || origin?.kind !== 'work'
      || entry.state !== (claimed ? 'claimed' : 'pending') || origin.state !== (claimed ? 'claimed' : 'active')
      || cardDigest(entry, origin) !== guard.cardDigest || !this.readable(session, entry, origin)
      || turn?.status !== 'completed' || turn.argsDigest !== guard.argsDigest || turn.botId !== session.botId
      || turn.accountId !== session.accountId || turn.threadId !== session.scope.threadId
      || !message || message.sourceKind !== 'user' || message.hasAttachments || message.isQuoteEnvelope || sha(message.text) !== guard.textDigest
      || !Number.isSafeInteger(message.revision) || message.revision < 1 || guard.messageRevision !== undefined && guard.messageRevision !== message.revision
      || guard.proposalTurn && ledger.previousCompletedTurn(source.turnId) !== guard.proposalTurn) throw changed();
    if (claimed) {
      const active = ledger.dispatchConfig.getIntentByIds(session, claimed.dispatchId, claimed.attemptId);
      if (!active || active.delivery !== 'configuring' || active.result !== 'pending'
        || !isDeepStrictEqual(active, { ...claimed, delivery: 'configuring', revision: claimed.revision + 1, updatedAt: active.updatedAt })) throw changed();
    }
    guard.messageRevision ??= message.revision;
    this.available(session, original.intent, claimed?.dispatchId);
    return original;
  }

  async revalidate(session: Session, card: StoredPreview, signal: AbortSignal, claimed?: StoredIntent) {
    const check = () => {
      signal.throwIfAborted();
      return this.checkCard(session, card, claimed);
    };
    const guard = this.#guards.get(card.preview.previewId);
    if (!guard) throw changed();
    const { catalog, hostPolicyRevision } = await this.verifyHost(session, check(), signal, check, guard.fileCheck);
    check();
    if (guard.hostPolicyRevision !== hostPolicyRevision || catalog.configRevision !== card.preview.catalog.configRevision || catalog.expiresAt <= this.now()) throw changed();
  }
}
