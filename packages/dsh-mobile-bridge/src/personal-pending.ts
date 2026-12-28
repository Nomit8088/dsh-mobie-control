import { isDeepStrictEqual } from 'node:util';
import { BridgeError, isPersonalResourceId, personalHash, type PendingItem, type PersonalRpc,
  type QuestionItem, type RawSessionEvent } from '@dsh-mobile/protocol';
import type { PersonalPeer } from '@dsh-mobile/protocol/personal-target';
import type { Bridge } from './bridge.ts';
import { enrichFromToolArguments, matchesQuestions, parseToolResultJson } from './pending.ts';
import { captureWrite, checkLiveWrite, deny, hostSessions } from './personal-session.ts';
import type { MobileSink } from './sessions.ts';

type Deps = ReturnType<Bridge['personalDependencies']>;
type Peer = Pick<PersonalPeer, 'bindingId' | 'grantRev' | 'connectionId' | 'emit'>;
type Kind = PendingItem['kind'];
type Decision = PersonalRpc<'approval/respond' | 'question/respond'>;
export type PendingGrant = { kinds: Kind[]; proof: { environment: string; permission: string } };
export const PENDING_METHODS = ['pending/list', 'approval/respond', 'question/respond'] as const;

export function pendingCaps(deps: Deps): string[] {
  if (!deps.ownerReady || !deps.pending?.personalReady || typeof deps.onPending !== 'function') return [];
  try {
    const agents = deps.ctx.get('agents') as { get?: unknown } | undefined;
    const approval = deps.ctx.get('approval') as { request?: unknown } | undefined;
    if (typeof agents?.get !== 'function' || typeof approval?.request !== 'function' || typeof hostSessions(deps)?.flush !== 'function') return [];
    const caps = ['pending/list', 'approval/respond'];
    if (typeof deps.ctx.userQuestions?.answer === 'function' && typeof deps.controller.projections === 'function') caps.push('question/respond');
    return caps;
  } catch { return []; }
}

type Live = ReturnType<typeof checkLiveWrite> & { seq: number; snapshotEvents(): readonly RawSessionEvent[]; readonlyView(): {
  getState(key: string): { meta: { seq: number; registered: boolean; error: boolean };
    value: { questions: { active: { callId: string; questions: QuestionItem[]; state: string }[]; settled: { callId: string }[] } } };
} };

// The manager owns the token until retention ends. Never persist the card, answer or owner handle in the journal.
type Source = { callId: string; callHash: string; auditId?: string; continued?: boolean };
const submissions = new WeakMap<object, { grantRev: number; start: number; source: Source; req: Decision }>();

const data = (v: unknown) => (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;

function callHash(event: RawSessionEvent) {
  const { callId, name, arguments: args } = data(event.data);
  if (typeof args !== 'string' || typeof name !== 'string') return;
  return personalHash([event.seq, callId, name, args]);
}

/** Both the original call and the unique new result must still exist on each side of the flush. */
function recorded(session: Live, start: number, source: Source, req: Decision) {
  const events = session.snapshotEvents();
  if (events.length !== session.seq || events.length <= start) return false;
  const calls = events.filter(e => e.type === 'tool/call' && data(e.data).callId === source.callId);
  if (calls.length !== 1 || events[calls[0].seq] !== calls[0] || calls[0].seq >= start || callHash(calls[0]) !== source.callHash) return false;
  const tail = events.slice(start);
  if (req.method === 'approval/respond') {
    const asks = events.filter(e => e.type === 'approval/asked' && (data(e.data).id === source.auditId || data(e.data).callId === source.callId));
    if (!source.auditId || asks.length !== 1 || events[asks[0].seq] !== asks[0] || asks[0].seq <= calls[0].seq || asks[0].seq >= start
      || data(asks[0].data).id !== source.auditId || data(asks[0].data).callId !== source.callId
      || data(asks[0].data).toolName !== data(calls[0].data).name) return false;
    const matches = events.filter(e => e.type === 'approval/decided' && data(e.data).id === source.auditId);
    return matches.length === 1 && matches[0].seq >= start && events[matches[0].seq] === matches[0] && data(matches[0].data).outcome === req.args.value;
  }
  const { continued, callId } = source;
  const matches = tail.filter(e => {
    const { source, message } = data(e.data);
    return continued ? e.type === 'user/message' && data(source).kind === 'user-question-reply' && data(source).callId === callId
      : e.type === 'tool/result' && data(message).toolCallId === callId;
  });
  if (matches.length !== 1 || matches[0].seq < start || events[matches[0].seq] !== matches[0]) return false;
  const result = data(matches[0].data), message = continued ? result : data(result.message);
  const parsed = parseToolResultJson(message.content);
  return result.error === undefined && message.isError !== true && parsed?.pending !== true
    && (parsed?.callId === undefined || parsed.callId === callId) && isDeepStrictEqual(parsed?.answers, req.args.answers);
}

/** A waterfall id identifies the reply route. Only this Agent's own open tool call identifies the decision. */
function material(session: Live, item: PendingItem, timed: boolean) {
  const events = session.snapshotEvents();
  if (!isPersonalResourceId(item.callId) || item.agentId !== item.sessionId || !isPersonalResourceId(item.interactionKey)
    || events.length !== session.seq || events.at(-1)?.seq !== session.seq - 1) deny();
  const calls = events.filter(e => e.type === 'tool/call' && data(e.data).callId === item.callId);
  if (calls.length !== 1) deny();
  const call = calls[0], args = data(call.data).arguments;
  if (typeof args !== 'string' || events[call.seq] !== call) deny();
  const source = { callId: item.callId, callHash: callHash(call) ?? deny() };
  const tail = events.slice(call.seq + 1);
  if (item.kind !== 'question' || item.phase !== 'continued') {
    if (tail.some(e => e.type === 'turn/end' || (e.type === 'tool/result' && data(data(e.data).message).toolCallId === item.callId))) deny();
  }
  if (item.kind === 'approval') {
    if (args.length > 8000 || data(call.data).name !== item.toolName) deny();
    const asks = tail.filter(e => e.type === 'approval/asked' && data(e.data).callId === item.callId);
    if (asks.length !== 1) deny();
    const ask = data(asks[0].data);
    if (!isPersonalResourceId(ask.id) || ask.toolName !== item.toolName || events[asks[0].seq] !== asks[0]
      || events.some(e => (e.type === 'approval/decided' || e.type === 'approval/asked' && e !== asks[0]) && data(e.data).id === ask.id)) deny();
    const { commandText: _oldCommand, diffText: _oldDiff, ...base } = item;
    return { entry: { ...base, ...enrichFromToolArguments(args) }, source: { ...source, auditId: ask.id } };
  }
  if (data(call.data).name !== 'ask_user_question') deny();
  const raw = JSON.parse(args).questions as (QuestionItem & { multi_select?: boolean })[];
  const questions = raw.map(({ id, question, options, header, multi_select }) => ({ id, question,
    ...(header === undefined ? {} : { header }), ...(multi_select === undefined ? {} : { multiSelect: multi_select }),
    ...(options === undefined ? {} : { options: options.map(({ label, description }) => ({ label, ...(description === undefined ? {} : { description }) })) }) }));
  if (!questions.length || questions.length > 64 || !isDeepStrictEqual(questions, item.questions)
    || questions.some(q => !isPersonalResourceId(q.id)) || new Set(questions.map(q => q.id)).size !== questions.length) deny();
  if (timed) {
    const { meta, value } = session.readonlyView().getState('userQuestions');
    const matching = value.questions.active.filter(row => row.callId === item.callId);
    if (!meta.registered || meta.error !== false || meta.seq !== session.seq - 1 || matching.length !== 1
      || value.questions.settled.some(row => row.callId === item.callId) || matching[0].state !== item.phase
      || !isDeepStrictEqual(matching[0].questions, questions)) deny();
  }
  return { entry: { ...item, questions }, source: { ...source, continued: item.phase === 'continued' } };
}

export function personalPending(deps: Deps, peer: Peer, caps: Set<string>, grant: (id: string) => PendingGrant | undefined,
  subscriptions: (id: string) => string[]) {
  const manager = deps.pending;
  if (!manager || !caps.has('pending/list')) return;
  const { connectionId, bindingId, grantRev } = peer;
  const visible = new Map<string, { sessionId: string; kind: Kind; native: string; key: string }>();
  let signature: string | undefined, revision = 0;
  function ready() {
    if (!deps.ownerReady || deps.pending !== manager || !manager?.personalReady) throw new BridgeError('capability/unavailable');
    return manager;
  }
  function live(id: string, kind: Kind) {
    ready();
    const scope = grant(id);
    if (!scope?.kinds.includes(kind) || !caps.has(`${kind}/respond`) || !pendingCaps(deps).includes(`${kind}/respond`)) deny();
    return checkLiveWrite(deps, id, scope.proof) as Live;
  }

  function card(pendingId: string, id: string, kind: Kind) {
    const session = live(id, kind);
    const target = ready().personalTarget(pendingId);
    if (!target || target.session !== session || target.item.sessionId !== id || target.item.kind !== kind) deny();
    const { entry, source } = material(session, target.item, target.timed);
    const key = personalHash([bindingId, grantRev, connectionId, source, entry]);
    return { source, token: target.token, native: entry.interactionKey!, item: { ...entry, interactionKey: key } };
  }
  function deliver(pendingId: string, id: string, kind: Kind) {
    const { native, item } = card(pendingId, id, kind);
    visible.set(pendingId, { sessionId: id, kind, native, key: item.interactionKey });
    return item;
  }
  function list() {
    const items = ready().list(undefined, id => {
      try { return !!grant(id); } catch { return false; }
    }).items.flatMap(({ pendingId, sessionId, kind }) => {
      try { return [deliver(pendingId, sessionId, kind)]; } catch { return []; }
    });
    const next = personalHash(items);
    if (next !== signature) { signature = next; revision++; }
    return { revision, items };
  }

  function check(req: Decision) {
    const { pendingId, interactionKey, sessionId } = req.args;
    const kind = req.method === 'approval/respond' ? 'approval' : 'question';
    const seen = visible.get(pendingId);
    if (seen?.key !== interactionKey || seen.kind !== kind || seen.sessionId !== sessionId) deny();
    const { native, item, source, token } = card(pendingId, sessionId, kind);
    if (native !== seen.native || item.interactionKey !== interactionKey) deny();
    if (req.method === 'question/respond' && (item.kind !== 'question' || !matchesQuestions(item.questions, req.args.answers)
      || item.questions.some(q => {
        const answer = req.args.answers.find(a => a.id === q.id)!;
        return (!q.options && answer.selected.length > 0) || (!q.multiSelect && !!answer.custom && answer.selected.length > 0);
      }))) throw new BridgeError('protocol/args-invalid');
    return { kind, source, token } as const;
  }

  async function respond(req: Decision) {
    const { pendingId, sessionId } = req.args;
    const { kind, source, token } = check(req);
    const { check: current } = await captureWrite(deps, sessionId);
    const payload = req.method === 'approval/respond' ? { value: req.args.value } : { answers: req.args.answers };
    const session = live(sessionId, kind);
    const verify = (id: string) => { if (id !== sessionId || live(id, kind) !== session) deny(); current(); };
    const start = session.seq, pending = ready();
    const sameCard = () => { if (check(req).token !== token) deny(); };
    sameCard();
    const result = await pending.respond(bindingId, bindingId, pendingId, kind, payload, verify, req.operationId, undefined, sameCard);
    verify(sessionId);
    if (!pending.personalAcknowledged(pendingId, bindingId, req.operationId)) throw new BridgeError('operation/unknown');
    submissions.set(token, { grantRev, start, source, req: structuredClone(req) });
    if (result.settleState === 'settled') {
      // An owner HTTP acknowledgement alone cannot prove that this phone's decision won the race.
      const flushed = recorded(session, start, source, req) && await hostSessions(deps).flush(session).catch(() => false);
      verify(sessionId);
      if (pending.personalSettlement(bindingId, req.operationId)?.token !== token
        || !pending.settledAnswerEvidence(bindingId, bindingId, pendingId, kind, req.operationId, original => isDeepStrictEqual(original, payload))) {
        throw new BridgeError('operation/unknown');
      }
      if (flushed !== true || !recorded(session, start, source, req)) return { submitted: true, settleState: 'submitted' };
    }
    return { submitted: true, settleState: result.settleState };
  }

  async function reconcile(operationId: string, sessionId: string, method: Decision['method'], confirm: (digest: string) => void) {
    const pending = ready();
    const claim = pending.personalSettlement(bindingId, operationId);
    const proof = claim && submissions.get(claim.token);
    if (!claim || !proof || proof.grantRev !== grantRev || proof.req.method !== method || proof.req.operationId !== operationId
      || proof.req.args.sessionId !== sessionId) return;
    const { req, start, source } = proof;
    const kind = method === 'approval/respond' ? 'approval' : 'question';
    const session = live(sessionId, kind);
    const payload = req.method === 'approval/respond' ? { value: req.args.value } : { answers: req.args.answers };
    const exact = () => claim.session === session && pending.personalSettlement(bindingId, operationId)?.token === claim.token
      && pending.settledAnswerEvidence(bindingId, bindingId, req.args.pendingId, kind, operationId,
        original => isDeepStrictEqual(original, payload)) && recorded(session, start, source, req);
    if (!exact() || await hostSessions(deps).flush(session).catch(() => false) !== true) return;
    if (live(sessionId, kind) !== session || !exact()) return;
    confirm(personalHash({ v: 1, method, resourceId: sessionId, args: req.args }));
  }

  const sink: MobileSink = { id: connectionId, send(frame) {
    if (frame.t !== 'approval/request' && frame.t !== 'question/request' && frame.t !== 'interaction/closed') return false;
    const { sessionId, pendingId, t } = frame;
    if (!sessionId) return false;
    const subs = subscriptions(sessionId);
    if (frame.t === 'interaction/closed') {
      const seen = visible.get(pendingId);
      visible.delete(pendingId);
      if (!seen || seen.native !== frame.interactionKey || seen.kind !== frame.kind || seen.sessionId !== sessionId) return false;
      for (const subId of subs) {
        live(sessionId, frame.kind);
        const value = frame.outcome?.value;
        const approval = frame.kind === 'approval' && frame.outcomeSource === 'durable' && (value === 'allowed-once' || value === 'rejected');
        peer.emit({ t, subId, pendingId, interactionKey: seen.key, sessionId, kind: frame.kind, reason: frame.reason, at: frame.at,
          ...(frame.external || (frame.byDeviceId && frame.byDeviceId !== bindingId) ? { external: true } : {}),
          ...(approval ? { outcome: { value }, outcomeSource: 'durable' } : {}) });
      }
    } else {
      for (const subId of subs) {
        const { kind: _kind, ...item } = deliver(pendingId, sessionId, t === 'approval/request' ? 'approval' : 'question');
        peer.emit({ t, subId, ...item });
      }
    }
    return true;
  } };
  const release = deps.onPending((frame, id) => {
    try {
      if (frame.t !== 'approval/request' && frame.t !== 'question/request' && frame.t !== 'interaction/closed') return;
      if (id !== frame.sessionId || !subscriptions(id).length) return;
      const kind = frame.t === 'interaction/closed' ? frame.kind : frame.t === 'approval/request' ? 'approval' : 'question';
      live(id, kind);
      manager.sendScoped(sink, frame, id, current => current === id);
    } catch { /* A stale personal audience never interrupts the host's own decision. */ }
  });
  return { list, check, respond, reconcile, close() { release(); visible.clear(); manager.closeConnection(connectionId); } };
}
