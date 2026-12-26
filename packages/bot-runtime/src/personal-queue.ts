import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  BOT_CAP_PERSONAL, BOT_DEFAULT_LIMITS, BotError, parsePersonalHostReply, parsePersonalRequest, parsePersonalView,
  type DispatchHumanSource, type DispatchModelChoice, type DispatchPersonalInspectItem, type DispatchPersonalInspectResult,
  type PersonalHostReply, type PersonalHostRequest, type PersonalObservation, type PersonalRequest,
  type PersonalTarget, type PersonalView,
} from '@dsh-mobile/protocol';

export interface PersonalDispatchBinding {
  dispatchId: string;
  attemptId: string;
  sendRequestId: string;
  humanSource: DispatchHumanSource;
  requestedChoice: DispatchModelChoice;
  catalogRevision: string;
  configRevision: string;
  boundConfigRevision?: string;
  bindingDigest: string;
  executeBy: number;
  originRevision: number;
  sourceRevision: number;
  legacyUnbound?: true;
  pausedReason?: string;
}

export interface PersonalConfigConsumerHooks {
  active(actor: BotSessionActor): boolean;
  inspectHost?(actor: BotSessionActor, binding: PersonalDispatchBinding): string | undefined;
  verifyAndSend(params: {
    actor: BotSessionActor;
    hostId: string;
    sessionId: string;
    itemId: string;
    text: string;
    cursor: string;
    binding: PersonalDispatchBinding;
    now: number;
  }): Promise<{ outcome: 'accepted' | 'paused' | 'unknown'; reasonCode?: string }>;
  onPhase?(binding: PersonalDispatchBinding, phase: 'sending' | 'accepted' | 'unknown' | 'paused', reasonCode?: string, actor?: BotSessionActor): void;
  onRemoved?(binding: PersonalDispatchBinding, actor?: BotSessionActor): void;
  onEnded?(actor: BotSessionActor, binding: PersonalDispatchBinding, outcome: 'completed' | 'ended'): Promise<'settled' | 'retry' | void>;
  isSessionOccupied?(hostId: string, sessionId: string, nextDispatchId?: string): boolean;
}

const QUOTE_ENVELOPE_RE = /^(?:\[引用|\[(?:reply|quoted)\b|<cetus-quote\b|转发自[:：\s]|【引用)/iu;

/**
 * Verifies verbatim human plain text for personal queue binding without stripping or rewriting
 * any leading/trailing spaces or newlines.
 */
export function verifyPersonalHumanSource(text: unknown): { ok: true; textDigest: string } | { ok: false; reason: string } {
  if (typeof text !== 'string' || text.length === 0 || text.length > 16_000 || !text.trim()) {
    return { ok: false, reason: 'empty_or_too_long' };
  }
  if (/[\0\p{Cs}]/u.test(text)) return { ok: false, reason: 'control_or_surrogate' };
  if (QUOTE_ENVELOPE_RE.test(text.trimStart())) return { ok: false, reason: 'quote_envelope' };
  return { ok: true, textDigest: createHash('sha256').update(text, 'utf8').digest('hex') };
}
import type { BotSessionActor } from './admission.ts';

interface PersonalDispatch {
  personalEpoch(session: BotSessionActor, hostId: string): string;
  personal(session: BotSessionActor, hostId: string, request: PersonalHostRequest, signal: AbortSignal, expected: string): Promise<PersonalHostReply>;
}
export interface PersonalQueueObservation {
  nodeId:string; botId:string; accountId:string; threadId:string; sourceTurnId:string; sourceMessageId:string;
  authEpoch:BotSessionActor['authEpoch']; botGrantEpoch:number; hostId:string; sessionId:string; itemId:string;
  requestId:string; epoch:string; revision:number;
  phase:'waiting'|'sending'|'accepted'|'unknown'|'running'|'turn_end'|'interrupted'|'removed';
}
interface Queue {
  origins?: PersonalQueueObservation[];
  actor: BotSessionActor;
  epoch: string;
  view: PersonalView;
  cursor?: string;
  interruption?: string;
  location?: string;
  ack?: string;
  resumed?: string;
}
const hash = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const owner = (s: BotSessionActor) => [s.nodeId, s.botId, s.accountId];
const keyFor = (s: BotSessionActor, t: PersonalTarget) => hash(...owner(s), t.hostId, t.sessionId);
const identity = (s: BotSessionActor) => JSON.stringify([s.loginSessionId, s.registrationId, s.deviceId,
  s.deviceKeyFingerprint, s.authEpoch, s.loginAbsoluteExpiresAt, s.scope.personalDefinitionRevision]);
// Project the authenticated fields explicitly. A session can carry callbacks and unrelated UI payloads.
function queueActor(s: BotSessionActor): BotSessionActor {
  const {nodeId, botId, accountId, registrationId, deviceId, loginSessionId, deviceKeyFingerprint, leaseId,
    bindingId, authEpoch, leaseExpiresAt, loginAbsoluteExpiresAt, scope, context} = s;
  return {nodeId, botId, accountId, registrationId, deviceId, loginSessionId, deviceKeyFingerprint, leaseId,
    bindingId, authEpoch, leaseExpiresAt, loginAbsoluteExpiresAt, scope,
    context: {...context, activeTurn: null, pendingConfirmations: []}};
}
const changed = () => new BotError('dsh/target-changed');
const unknown = () => new BotError('dsh/result-unknown');
const pause = (v: PersonalView, reason: string) => { v.paused = true; v.reason = reason; };
const pending = (v: PersonalView) => v.items[0]?.state === 'waiting' ? undefined : v.items[0];

// Only the consumer creates an identity for a single sealed request. It cannot survive serialization.
const authorized = new WeakMap<BotSessionActor, {hostId: string; request?: PersonalHostRequest; epoch?: string}>();
// Config callbacks receive a fresh, host-scoped identity, never an authorization for legacy send/observe.
async function withConfigActor<T>(actor: BotSessionActor, hostId: string, run: (sealed: BotSessionActor) => Promise<T>) {
  const sealed = queueActor(actor);
  authorized.set(sealed, {hostId});
  try { return await run(sealed); }
  finally { authorized.delete(sealed); }
}
export function isPersonalQueueActor(actor: BotSessionActor, hostId?: string, request?: PersonalHostRequest, epoch?: string) {
  const entry = authorized.get(actor);
  return !!entry && (hostId === undefined || hostId === entry.hostId)
    && (request === undefined || (request === entry.request && entry.epoch === epoch));
}

/** A queue is local to the authenticated owner and a single bot-v1 host session. */
export class PersonalQueue {
  /** Synchronous ledger projection in the queue transaction. Never send notifications here. */
  onObservation?: (event: PersonalQueueObservation) => void;
  /** Optional CET-055 consumer hooks for dispatch-config-bound personal queue items. */
  configConsumer?: PersonalConfigConsumerHooks;
  private readonly db: DatabaseSync;
  private readonly now: () => number;
  private dispatch?: PersonalDispatch;
  private readonly shutdown = new AbortController();
  private readonly jobs = new Map<string, Promise<void>>();
  private readonly inspectJobs = new Map<string, Promise<void>>();
  get hasActiveJob(): boolean { return this.jobs.size > 0 || this.inspectJobs.size > 0; }
  private timer?: NodeJS.Timeout;
  private canRun?: () => boolean;

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
    db.exec(`CREATE TABLE IF NOT EXISTS personal_queues (
      id TEXT PRIMARY KEY, bot TEXT NOT NULL, account TEXT NOT NULL, data TEXT NOT NULL, wake INTEGER
    ) STRICT;
    CREATE INDEX IF NOT EXISTS personal_wake ON personal_queues(wake);
    CREATE TABLE IF NOT EXISTS personal_receipts (
      owner TEXT NOT NULL, kind TEXT NOT NULL, intent TEXT NOT NULL, digest TEXT NOT NULL,
      queue TEXT NOT NULL REFERENCES personal_queues(id) ON DELETE CASCADE,
      PRIMARY KEY(owner, kind, intent)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS personal_dispatch_bindings (
      queue TEXT NOT NULL REFERENCES personal_queues(id) ON DELETE CASCADE,
      item_id TEXT NOT NULL,
      data TEXT NOT NULL,
      PRIMARY KEY(queue, item_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS personal_inspect_outbox (
      dispatch_id TEXT PRIMARY KEY,
      actor TEXT NOT NULL,
      binding TEXT NOT NULL,
      outcome TEXT NOT NULL,
      wake INTEGER NOT NULL,
      queue_id TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS personal_inspect_wake ON personal_inspect_outbox(wake);`);
    const outboxCols = this.db.prepare('PRAGMA table_info(personal_inspect_outbox)').all() as Array<{ name: string }>;
    if (!outboxCols.some(c => c.name === 'queue_id')) {
      this.db.exec('ALTER TABLE personal_inspect_outbox ADD COLUMN queue_id TEXT');
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS personal_inspect_queue ON personal_inspect_outbox(queue_id)');
  }

  private getBinding(queueId: string, itemId: string): PersonalDispatchBinding | undefined {
    const row = this.db.prepare('SELECT data FROM personal_dispatch_bindings WHERE queue=? AND item_id=?').get(queueId, itemId) as { data: string } | undefined;
    return row ? JSON.parse(row.data) as PersonalDispatchBinding : undefined;
  }

  private putBinding(queueId: string, itemId: string, binding: PersonalDispatchBinding): void {
    this.db.prepare(`INSERT INTO personal_dispatch_bindings VALUES(?,?,?)
      ON CONFLICT(queue, item_id) DO UPDATE SET data=excluded.data`).run(queueId, itemId, JSON.stringify(binding));
  }

  private deleteBinding(queueId: string, itemId: string): void {
    this.db.prepare('DELETE FROM personal_dispatch_bindings WHERE queue=? AND item_id=?').run(queueId, itemId);
  }

  /**
   * Pure read-only inspection for CET-055. Never calls poll(), observe(view/ack), creates rows,
   * consumes desktop commands, or sends to DSH.
   */
  inspect(actor: BotSessionActor, hostId: string, sessionId: string): DispatchPersonalInspectResult {
    const id = keyFor(actor, { hostId, sessionId });
    const q = this.read(id);
    if (!q) {
      return { schemaVersion: 1, hostId, sessionId, queueRevision: 1, paused: false, reason: '', items: [] };
    }
    const items: DispatchPersonalInspectItem[] = q.view.items.map(item => {
      const binding = this.getBinding(id, item.id);
      const textDigest = createHash('sha256').update(item.text, 'utf8').digest('hex');
      const state: DispatchPersonalInspectItem['state'] =
        item.state === 'waiting' && (binding?.legacyUnbound || (!binding && this.configConsumer?.active(actor))) ? 'paused'
        : item.state === 'waiting' && binding?.pausedReason ? 'paused'
        : item.state;
      return {
        itemId: item.id,
        ...(binding ? { dispatchId: binding.dispatchId, attemptId: binding.attemptId } : {}),
        state,
        textDigest,
        text: item.text,
        revision: q.view.revision,
        ...(binding ? { executeBy: binding.executeBy, boundChoice: binding.requestedChoice } : {}),
        ...(binding?.legacyUnbound || (!binding && this.configConsumer?.active(actor)) ? { legacyUnbound: true as const } : {}),
        ...(binding?.pausedReason ? { reasonCode: binding.pausedReason }
          : !binding && this.configConsumer?.active(actor) ? { reasonCode: 'config_required' } : {}),
      };
    });
    return {
      schemaVersion: 1,
      hostId,
      sessionId,
      queueRevision: q.view.revision,
      paused: q.view.paused,
      reason: q.view.reason,
      items,
    };
  }

  hasQueuedOrActive(actor: BotSessionActor, hostId: string, sessionId: string): boolean {
    const q = this.read(keyFor(actor, { hostId, sessionId }));
    return Boolean(q && q.view.items.length > 0);
  }

  /** Pause any legacy unbound waiting items under mandatory/enabled dispatch-config without auto-granting permit. */
  pauseLegacyUnbound(actor: BotSessionActor, hostId: string, sessionId: string): number {
    const id = keyFor(actor, { hostId, sessionId });
    return this.transaction(() => {
      const q = this.read(id);
      if (!q) return 0;
      let changed = 0;
      for (const item of q.view.items) {
        if (item.state !== 'waiting') continue;
        const binding = this.getBinding(id, item.id);
        if (!binding) {
          pause(q.view, 'config_required');
          changed++;
        } else if (binding.legacyUnbound && !binding.pausedReason) {
          binding.pausedReason = 'config_required';
          this.putBinding(id, item.id, binding);
          pause(q.view, 'config_required');
          changed++;
        }
      }
      if (changed > 0) {
        q.view.revision++;
        this.save(id, q, null);
      }
      return changed;
    });
  }

  /** Atomically enqueue a confirmed CET-055 bound personal queue item (no duplicate enqueue on same id). */
  enqueueBound(
    actor: BotSessionActor,
    hostId: string,
    sessionId: string,
    itemId: string,
    text: string,
    binding: PersonalDispatchBinding,
    now = this.now(),
  ): { itemId: string; queueRevision: number; replayed: boolean } {
    const verified = verifyPersonalHumanSource(text);
    if (!verified.ok || verified.textDigest !== binding.humanSource.textDigest) throw new BotError('protocol/args-invalid');
    const id = keyFor(actor, { hostId, sessionId });
    const epoch = this.epoch(actor, hostId);
    return this.transaction(() => {
      let current = this.read(id);
      if (!current) {
        current = { actor: queueActor(actor), epoch, view: { hostId, sessionId, revision: 1, paused: false, reason: '', items: [] } };
        this.save(id, current, now + 500);
      }
      if (current.epoch !== epoch) throw changed();
      if (!this.receipt(current, 'app', itemId, hash(hostId, sessionId, text))) {
        return { itemId, queueRevision: current.view.revision, replayed: true };
      }
      current.actor = queueActor(actor);
      current.view.items = [...current.view.items, { id: itemId, text, state: 'waiting' }];
      current.view.revision++;
      this.save(id, current, now + 500);
      this.putBinding(id, itemId, binding);
      return { itemId, queueRevision: current.view.revision, replayed: false };
    });
  }

  /** Rebind an existing paused/waiting personal item after recheck without duplicating queue items or creating a session. */
  rebindItem(
    actor: BotSessionActor,
    hostId: string,
    sessionId: string,
    itemId: string,
    expectedQueueRevision: number | undefined,
    binding: PersonalDispatchBinding,
    now = this.now(),
  ): { itemId: string; queueRevision: number } {
    const id = keyFor(actor, { hostId, sessionId });
    const epoch = this.epoch(actor, hostId);
    return this.transaction(() => {
      const current = this.read(id);
      if (!current || current.epoch !== epoch) throw changed();
      if (expectedQueueRevision !== undefined && current.view.revision !== expectedQueueRevision) throw changed();
      const item = current.view.items.find(i => i.id === itemId);
      if (!item || item.state !== 'waiting') throw changed();
      const verified = verifyPersonalHumanSource(item.text);
      if (!verified.ok || verified.textDigest !== binding.humanSource.textDigest) throw new BotError('dsh/target-changed');
      if (binding.executeBy <= now) throw new BotError('confirm/expired');
      current.actor = queueActor(actor);
      this.putBinding(id, itemId, { ...binding, legacyUnbound: undefined, pausedReason: undefined });
      if (current.view.paused && current.view.state !== 'unknown' && current.view.state !== 'conflict' && !pending(current.view)) {
        current.view.paused = false;
        current.view.reason = '';
      }
      current.view.revision++;
      this.save(id, current, now + 500);
      return { itemId, queueRevision: current.view.revision };
    });
  }

  /** Direct edit CAS on an existing waiting personal item at the same session after fresh confirmation. */
  replaceBoundItem(
    actor: BotSessionActor,
    hostId: string,
    sessionId: string,
    itemId: string,
    expectedQueueRevision: number,
    text: string,
    binding: PersonalDispatchBinding,
    now = this.now(),
  ): { itemId: string; queueRevision: number } {
    const verified = verifyPersonalHumanSource(text);
    if (!verified.ok || verified.textDigest !== binding.humanSource.textDigest) throw new BotError('protocol/args-invalid');
    const id = keyFor(actor, { hostId, sessionId });
    const epoch = this.epoch(actor, hostId);
    return this.transaction(() => {
      const current = this.read(id);
      if (!current || current.epoch !== epoch || current.view.revision !== expectedQueueRevision) throw changed();
      const item = current.view.items.find(i => i.id === itemId);
      if (!item || item.state !== 'waiting') throw changed();
      current.actor = queueActor(actor);
      item.text = text;
      this.putBinding(id, itemId, binding);
      current.view.revision++;
      this.save(id, current, now + 500);
      return { itemId, queueRevision: current.view.revision };
    });
  }

  /** Atomic removal competing with claim; refuses if already sending/accepted/unknown. Preserves created session. */
  removeWaitingItem(
    actor: BotSessionActor,
    hostId: string,
    sessionId: string,
    itemId: string,
    expectedQueueRevision: number,
  ): { removed: true; queueRevision: number; binding?: PersonalDispatchBinding } {
    const id = keyFor(actor, { hostId, sessionId });
    const out = this.transaction(() => {
      const current = this.read(id);
      if (!current || current.view.revision !== expectedQueueRevision) throw changed();
      const item = current.view.items.find(i => i.id === itemId);
      if (!item || item.state !== 'waiting') throw changed();
      const binding = this.getBinding(id, itemId);
      this.observe(current, itemId, 'removed');
      current.view.items = current.view.items.filter(i => i !== item);
      this.deleteBinding(id, itemId);
      current.view.revision++;
      this.save(id, current, current.view.items.length ? this.now() + 1000 : null);
      return { removed: true as const, queueRevision: current.view.revision, ...(binding ? { binding } : {}) };
    });
    if (out.binding) this.configConsumer?.onRemoved?.(out.binding);
    return out;
  }

  attach(dispatch: PersonalDispatch) { this.dispatch = dispatch; }

  purge(bot: string | null, account: string) {
    this.db.prepare('DELETE FROM personal_queues WHERE account=? AND (? IS NULL OR bot=?)').run(account, bot, bot);
  }

  private epoch(actor: BotSessionActor, hostId: string) {
    if (this.shutdown.signal.aborted || !this.dispatch || actor.groupScope || !actor.context.personal
      || !actor.context.negotiatedCaps.includes(BOT_CAP_PERSONAL) || !actor.context.dshDispatch
      || !actor.scope.permissions.dshDispatch) throw new BotError('permission/denied');
    const epoch = this.dispatch.personalEpoch(actor, hostId);
    if (!epoch) throw new BotError('permission/denied');
    return epoch;
  }

  private read(id: string): Queue | undefined {
    const row = this.db.prepare('SELECT data FROM personal_queues WHERE id=?').get(id);
    if (!row) return;
    const q: Queue = JSON.parse(String(row.data));
    if (!parsePersonalView(q.view) || id !== keyFor(q.actor, q.view)
      || q.view.items.slice(1).some(i => i.state !== 'waiting')) throw unknown();
    return q;
  }

  // No await between reading a revision, claiming an intent and sealing its new state.
  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private save(id: string, q: Queue, wake: number | null = this.now()) {
    // Reserve space for state transitions, the RPC envelope and the observation cursor.
    if (!parsePersonalView(q.view) || Buffer.byteLength(JSON.stringify(q.view.items)) > BOT_DEFAULT_LIMITS.maxFrameBytes - 8192) {
      throw new BotError('protocol/args-invalid');
    }
    this.db.prepare(`INSERT INTO personal_queues VALUES(?,?,?,?,?) ON CONFLICT(id)
      DO UPDATE SET data=excluded.data, wake=excluded.wake`).run(id, q.actor.botId, q.actor.accountId, JSON.stringify(q), wake);
  }

  private receipt(q: Queue, kind: 'web' | 'app', intent: string, digest: string) {
    const params = [hash(...owner(q.actor)), kind, intent];
    const row = this.db.prepare('SELECT digest FROM personal_receipts WHERE owner=? AND kind=? AND intent=?').get(...params);
    if (row) {
      if (row.digest !== digest) throw new BotError('turn/request-id-conflict');
      return false;
    }
    this.db.prepare('INSERT INTO personal_receipts VALUES(?,?,?,?,?)').run(...params, digest, keyFor(q.actor, q.view));
    return true;
  }

  private observe(q:Queue, itemId:string, phase:PersonalQueueObservation['phase']) {
    const origin = q.origins?.find(o => o.itemId === itemId);
    if (!origin || origin.phase === phase) return;
    origin.phase = phase;
    origin.revision++;
    this.onObservation?.(structuredClone(origin));
    if (phase === 'removed' || phase === 'turn_end' || phase === 'interrupted') {
      q.origins = q.origins!.filter(o => o !== origin);
    }
  }

  private apply(q: Queue, request: PersonalRequest, actor?: BotSessionActor, sourceTurnId?: string, afterCommit?: Array<() => void>) {
    const v = q.view;
    if (request.action === 'list') return;
    if (request.action === 'enqueue') {
      if (!this.receipt(q, 'app', request.id, hash(v.hostId, v.sessionId, request.text))) return;
      v.items = [...v.items, {id: request.id, text: request.text, state: 'waiting'}];
      if (this.onObservation && sourceTurnId && actor?.scope.threadId && actor.authEpoch && actor.scope.botGrantEpoch
        && request.id === hash('personal', actor.accountId, actor.botId, sourceTurnId)) {
        const origin: PersonalQueueObservation = {nodeId:actor.nodeId, botId:actor.botId, accountId:actor.accountId,
          threadId:actor.scope.threadId, sourceTurnId, sourceMessageId:`user:${sourceTurnId}`,
          authEpoch:actor.authEpoch, botGrantEpoch:actor.scope.botGrantEpoch, hostId:v.hostId, sessionId:v.sessionId,
          itemId:request.id, requestId:hash(keyFor(actor,v),request.id), epoch:q.epoch, revision:1, phase:'waiting'};
        (q.origins ??= []).push(origin);
        this.onObservation(structuredClone(origin));
      }
    } else {
      if (request.revision !== v.revision) throw changed();
      switch (request.action) {
        case 'edit': case 'remove': {
          const item = v.items.find(i => i.id === request.id);
          if (item?.state !== 'waiting') throw changed();
          const qId = keyFor(q.actor, v);
          const binding = this.getBinding(qId, item.id);
          // An edit breaks the link to the original human message and revokes any bound permit.
          if (request.action === 'remove' || request.text !== item.text) this.observe(q, item.id, 'removed');
          if (request.action === 'edit') {
            if (binding) {
              this.putBinding(qId, item.id, { ...binding, legacyUnbound: true, pausedReason: 'config_required' });
              pause(v, 'config_required');
            }
            item.text = request.text;
          } else {
            this.deleteBinding(qId, item.id);
            if (binding) afterCommit?.push(() => this.configConsumer?.onRemoved?.(binding, queueActor(q.actor)));
            v.items = v.items.filter(i => i !== item);
          }
          break;
        }
        case 'clear': {
          const qId = keyFor(q.actor, v);
          for (const item of v.items) {
            if (item.state === 'waiting') {
              const binding = this.getBinding(qId, item.id);
              this.observe(q, item.id, 'removed');
              this.deleteBinding(qId, item.id);
              if (binding) afterCommit?.push(() => this.configConsumer?.onRemoved?.(binding));
            }
          }
          v.items = v.items.filter(i => i.state !== 'waiting');
          break;
        }
        case 'pause': pause(v, 'paused'); break;
        case 'resume': {
          if (!v.paused || pending(v)?.state === 'unknown' || v.state === 'unknown' || v.state === 'conflict') throw unknown();
          const headBinding = v.items[0] ? this.getBinding(keyFor(q.actor, v), v.items[0].id) : undefined;
          if (headBinding && (headBinding.legacyUnbound || headBinding.pausedReason)) throw changed();
          if (headBinding && headBinding.executeBy <= this.now()) throw new BotError('confirm/expired');
          v.paused = false;
          v.reason = '';
          q.resumed = q.cursor;
          break;
        }
        case 'stop':
          if (v.state !== 'running' || !q.cursor) throw changed();
          pause(v, 'paused');
          break;
      }
    }
    v.revision++;
  }

  async request(actor: BotSessionActor, args: PersonalRequest, signal?: AbortSignal, sourceTurnId?: string): Promise<PersonalView> {
    const request = parsePersonalRequest(args);
    if (!request) throw new BotError('protocol/args-invalid');
    signal?.throwIfAborted();
    const { hostId, sessionId } = request;
    const id = keyFor(actor, request);
    const epoch = this.epoch(actor, hostId);
    const afterCommit: Array<() => void> = [];
    const q = this.transaction(() => {
      let current = this.read(id);
      if (!current) {
        if (request.action !== 'enqueue' && request.action !== 'list') throw changed();
        current = {actor: queueActor(actor), epoch, view: {hostId, sessionId, revision: 1, paused: false, reason: '', items: []}};
        this.save(id, current); // Insert the parent row before creating an intent receipt.
      }
      if (current.epoch !== epoch) throw changed();
      if (identity(current.actor) !== identity(actor)) {
        // A new login may inspect the original request. Never silently resume its pending work.
        if (request.action !== 'list') throw changed();
        if (current.view.items.length) pause(current.view, 'authorization');
        current.view.revision++;
        current.actor = queueActor(actor);
      }
      this.apply(current, request, actor, sourceTurnId, afterCommit);
      this.save(id, current);
      return current;
    });
    for (const fn of afterCommit) fn();
    if (request.action === 'stop') {
      q.actor = actor;
      const head = pending(q.view);
      const headBinding = head ? this.getBinding(id, head.id) : undefined;
      const requestId = head ? (headBinding?.sendRequestId ?? hash(id, head.id)) : undefined;
      const live = await this.call(q, {action: 'observe', botId: actor.botId, sessionId,
        ...(requestId ? {requestId} : {})}, signal);
      if (!('observation' in live)) throw unknown();
      const {state, cursor, nativePending, requestId: observed, completedId, endedId, location, interruption} = live.observation;
      if (state !== 'running' || cursor !== q.cursor || nativePending || observed !== requestId
        || completedId || endedId || location !== q.location || interruption !== q.interruption
        || this.read(id)?.view.revision !== q.view.revision) throw changed();
      const result = await this.call(q, {action: 'stop', botId: actor.botId, sessionId, cursor: q.cursor!}, signal);
      if (!('accepted' in result)) throw unknown();
    }
    if (request.action === 'list') await this.poll(id);
    if (epoch !== this.epoch(actor, hostId)) throw changed();
    const latest = this.read(id);
    if (!latest || latest.epoch !== epoch) throw changed();
    return latest.view;
  }

  private async background(q: Queue, request: Extract<PersonalHostRequest, {action:'send'|'observe'}>) {
    const actor = q.actor;
    authorized.set(actor, {hostId: q.view.hostId, request, epoch: q.epoch});
    try { return await this.call(q, request); }
    finally { authorized.delete(actor); }
  }

  private async call(q: Queue, request: PersonalHostRequest, signal?: AbortSignal) {
    const signals = [this.shutdown.signal, AbortSignal.timeout(15000)];
    if (signal) signals.push(signal);
    const combined = AbortSignal.any(signals);
    combined.throwIfAborted();
    if (q.epoch !== this.epoch(q.actor, q.view.hostId)) throw changed();
    const reply = parsePersonalHostReply(await this.dispatch!.personal(q.actor, q.view.hostId, request, combined, q.epoch));
    combined.throwIfAborted();
    if (!reply || q.epoch !== this.epoch(q.actor, q.view.hostId)) throw unknown();
    return reply;
  }

  private reconcile(
    q: Queue,
    observation: PersonalObservation,
    requestId?: string,
    endedOut?: Array<{ actor: BotSessionActor; binding: PersonalDispatchBinding; outcome: 'completed' | 'ended' }>,
  ) {
    const {state, cursor, nativePending, completedId, endedId} = observation;
    const v = q.view;
    const head = pending(v);
    const previous = v.state;
    v.state = state;
    if (q.location && observation.location !== q.location) throw changed();
    if (q.interruption && observation.interruption !== q.interruption) pause(v, 'interrupted');
    if (observation.location) q.location = observation.location;
    if (observation.interruption) q.interruption = observation.interruption;
    q.cursor = cursor;
    if (q.resumed !== cursor) delete q.resumed;
    if (head) {
      if (!requestId || observation.requestId !== requestId || (completedId && endedId)
        || (completedId && completedId !== requestId) || (endedId && endedId !== requestId)) throw unknown();
      if (completedId === requestId || endedId === requestId) {
        const headBinding = this.getBinding(keyFor(q.actor, v), head.id);
        if (headBinding) {
          const outcome: 'completed' | 'ended' = completedId ? 'completed' : 'ended';
          const safeActor = queueActor(q.actor);
          const qId = keyFor(q.actor, v);
          this.db.prepare('INSERT OR IGNORE INTO personal_inspect_outbox (dispatch_id,actor,binding,outcome,wake,queue_id) VALUES(?,?,?,?,?,?)')
            .run(headBinding.dispatchId, JSON.stringify(safeActor), JSON.stringify(headBinding), outcome, this.now(), qId);
          endedOut?.push({ actor: safeActor, binding: headBinding, outcome });
        }
        this.observe(q, head.id, completedId ? 'turn_end' : 'interrupted');
        v.items = v.items.slice(1);
        if (endedId) pause(v, 'stopped');
      } else if (state !== 'running' && state !== 'waiting') {
        head.state = 'unknown';
        this.observe(q, head.id, 'unknown');
        pause(v, 'unknown');
      } else if (state === 'running') this.observe(q, head.id, 'running');
    }
    if (state === 'unknown' || state === 'conflict') pause(v, state);
    if ((state === 'stopped' || state === 'failed') && !q.resumed) pause(v, state);
    if (state === 'idle' && previous && previous !== 'idle' && previous !== 'unknown') pause(v, 'unknown');
    return !v.paused && !nativePending && !head && v.items.length > 0
      && (state === 'idle' || state === 'completed' || ((state === 'stopped' || state === 'failed') && !!q.resumed));
  }

  private async consume(id: string) {
    const before = this.read(id);
    if (!before) return;
    const {actor: {botId}, view} = before;
    const {sessionId} = view;
    const original = pending(view);
    const originalBinding = original ? this.getBinding(id, original.id) : undefined;
    const requestId = original ? (originalBinding?.sendRequestId ?? hash(id, original.id)) : undefined;
    let sending: string | undefined;
    try {
      const reply = await this.background(before, {botId, action: 'observe', sessionId, view,
        ...(requestId ? {requestId} : {}), ...(before.ack ? {ack: before.ack} : {})});
      if (!('observation' in reply)) throw unknown();
      const afterCommit: Array<() => void> = [];
      const endedBindings: Array<{ actor: BotSessionActor; binding: PersonalDispatchBinding; outcome: 'completed' | 'ended' }> = [];
      const claimed = this.transaction(() => {
        const q = this.read(id);
        if (!q || q.view.revision !== view.revision || q.epoch !== before.epoch) return;
        const v = q.view;
        delete q.ack;
        if (reply.command) {
          const {id: command, request} = reply.command;
          if (request.hostId !== v.hostId || request.sessionId !== sessionId
            || !['edit','remove','pause','resume','clear'].includes(request.action)) throw changed();
          if (this.receipt(q, 'web', command, hash(id, JSON.stringify(request)))) {
            if (request.revision === v.revision) this.apply(q, request, undefined, undefined, afterCommit);
          }
          q.ack = command;
        }
        const ready = this.reconcile(q, reply.observation, requestId, endedBindings);
        const waitForInspect = endedBindings.length > 0 && typeof this.configConsumer?.onEnded === 'function';
        let blockedByPrior = false;
        if (ready && !reply.command && !waitForInspect) {
          const nextItem = v.items[0]!;
          const binding = this.getBinding(id, nextItem.id);
          const cfgActive = this.configConsumer?.active(q.actor) === true;
          const actorCopy = queueActor(q.actor);
          const pendingInspect = Boolean(this.db.prepare('SELECT 1 FROM personal_inspect_outbox WHERE queue_id=? OR queue_id IS NULL LIMIT 1').get(id));
          const sessionOccupied = Boolean(this.configConsumer?.isSessionOccupied?.(v.hostId, sessionId, binding?.dispatchId));
          if (pendingInspect || sessionOccupied) {
            blockedByPrior = true;
          } else if (binding && !cfgActive) {
            pause(v, 'config_required');
          } else if (cfgActive && (!binding || binding.legacyUnbound || binding.pausedReason)) {
            pause(v, binding?.pausedReason ?? 'config_required');
          } else if (binding && binding.executeBy <= this.now()) {
            this.putBinding(id, nextItem.id, { ...binding, pausedReason: 'config_expired' });
            pause(v, 'config_expired');
            afterCommit.push(() => this.configConsumer?.onPhase?.(binding, 'paused', 'config_expired', actorCopy));
          } else if (binding && verifyPersonalHumanSource(nextItem.text).ok !== true) {
            this.putBinding(id, nextItem.id, { ...binding, pausedReason: 'source_invalid' });
            pause(v, 'source_invalid');
            afterCommit.push(() => this.configConsumer?.onPhase?.(binding, 'paused', 'source_invalid', actorCopy));
          } else {
            nextItem.state = 'sending';
            sending = nextItem.id;
            this.observe(q, sending, 'sending');
            if (binding) afterCommit.push(() => this.configConsumer?.onPhase?.(binding, 'sending', undefined, actorCopy));
            delete q.resumed;
          }
        }
        if (v.revision === view.revision && (JSON.stringify(v) !== JSON.stringify(view) || q.cursor !== before.cursor)) v.revision++;
        this.save(id, q, waitForInspect ? this.now() + 1 : (blockedByPrior || v.items.length || q.ack || v.revision !== view.revision ? this.now() + 1000 : null));
        return sending ? q : undefined;
      });
      for (const fn of afterCommit) fn();
      if (endedBindings.length > 0 && typeof this.configConsumer?.onEnded === 'function') {
        await this.flushInspectOutbox(endedBindings.map(e => e.binding.dispatchId));
      }
      if (!claimed) return;
      const item = claimed.view.items[0]!;
      const binding = this.getBinding(id, item.id);
      if (binding && this.configConsumer) {
        const consumer = this.configConsumer;
        const outcome = await withConfigActor(claimed.actor, claimed.view.hostId, actor => consumer.verifyAndSend({
          actor,
          hostId: claimed.view.hostId,
          sessionId,
          itemId: item.id,
          text: item.text,
          cursor: reply.observation.cursor,
          binding,
          now: this.now(),
        }));
        const phaseAfter: Array<() => void> = [];
        this.transaction(() => {
          const current = this.read(id);
          const head = current && pending(current.view);
          if (!current || !head || head.id !== sending || head.state !== 'sending') return;
          const actorCopy = queueActor(current.actor);
          if (outcome.outcome === 'accepted') {
            head.state = 'accepted';
            this.observe(current, head.id, 'accepted');
            phaseAfter.push(() => this.configConsumer?.onPhase?.(binding, 'accepted', undefined, actorCopy));
          } else if (outcome.outcome === 'paused') {
            head.state = 'waiting';
            this.putBinding(id, item.id, { ...binding, pausedReason: outcome.reasonCode ?? 'config_mismatch' });
            pause(current.view, outcome.reasonCode ?? 'config_mismatch');
            phaseAfter.push(() => this.configConsumer?.onPhase?.(binding, 'paused', outcome.reasonCode ?? 'config_mismatch', actorCopy));
          } else {
            head.state = 'unknown';
            this.observe(current, head.id, 'unknown');
            pause(current.view, outcome.reasonCode ?? 'unknown');
            phaseAfter.push(() => this.configConsumer?.onPhase?.(binding, 'unknown', outcome.reasonCode ?? 'unknown', actorCopy));
          }
          current.view.revision++;
          this.save(id, current, outcome.outcome === 'accepted' ? this.now() + 1000 : null);
        });
        for (const fn of phaseAfter) fn();
        return;
      }
      const result = await this.background(claimed, {botId, action: 'send', sessionId, requestId: hash(id, item.id),
        text: item.text, cursor: reply.observation.cursor});
      if (!('accepted' in result)) throw unknown();
      this.transaction(() => {
        const current = this.read(id);
        const head = current && pending(current.view);
        if (!current || !head || head.id !== sending || head.state !== 'sending') return;
        head.state = 'accepted';
        this.observe(current, head.id, 'accepted');
        current.view.revision++;
        this.save(id, current);
      });
    } catch {
      if (this.shutdown.signal.aborted) return;
      this.transaction(() => {
        const current = this.read(id);
        if (!current || current.epoch !== before.epoch) return;
        const head = pending(current.view);
        // A concurrent edit or enqueue does not resolve an observation failure.
        if (head?.id !== (sending ?? original?.id)) return;
        if (!sending && current.view.revision !== view.revision && (current.view.paused
          || current.cursor !== before.cursor || identity(current.actor) !== identity(before.actor))) return;
        if (head) head.state = 'unknown';
        if (head) this.observe(current, head.id, 'unknown');
        current.view.state = 'unknown';
        pause(current.view, 'unknown');
        current.view.revision++;
        this.save(id, current, this.now() + 10000);
      });
    }
  }

  private poll(id: string) {
    const existing = this.jobs.get(id);
    if (existing) return existing;
    const job = this.consume(id).finally(() => this.jobs.delete(id));
    this.jobs.set(id, job);
    return job;
  }

  private async flushInspectOutbox(onlyDispatchIds?: string[]) {
    const hook = this.configConsumer?.onEnded;
    if (this.shutdown.signal.aborted || !hook) return;
    const rows = onlyDispatchIds
      ? onlyDispatchIds
        .map(did => this.db.prepare('SELECT dispatch_id,actor,binding,outcome,wake,queue_id FROM personal_inspect_outbox WHERE dispatch_id=?').get(did) as { dispatch_id: string; actor: string; binding: string; outcome: string; wake: number; queue_id: string | null } | undefined)
        .filter((r): r is { dispatch_id: string; actor: string; binding: string; outcome: string; wake: number; queue_id: string | null } => !!r)
      : this.db.prepare('SELECT dispatch_id,actor,binding,outcome,wake,queue_id FROM personal_inspect_outbox WHERE wake<=? ORDER BY wake LIMIT 8').all(this.now()) as Array<{ dispatch_id: string; actor: string; binding: string; outcome: string; wake: number; queue_id: string | null }>;
    await Promise.allSettled(rows.map(row => {
      const existing = this.inspectJobs.get(row.dispatch_id);
      if (existing) return existing;
      const task = (async () => {
        try {
          const actor = JSON.parse(row.actor) as BotSessionActor;
          const binding = JSON.parse(row.binding) as PersonalDispatchBinding;
          const outcome: 'completed' | 'ended' = row.outcome === 'completed' ? 'completed' : 'ended';
          const hostId = this.configConsumer?.inspectHost?.(actor, binding);
          const status = hostId
            ? await withConfigActor(actor, hostId, sealed => hook(sealed, binding, outcome))
            : await hook(actor, binding, outcome);
          if (status === 'retry') {
            this.db.prepare('UPDATE personal_inspect_outbox SET wake=? WHERE dispatch_id=?').run(this.now() + 5000, row.dispatch_id);
          } else {
            this.db.prepare('DELETE FROM personal_inspect_outbox WHERE dispatch_id=?').run(row.dispatch_id);
            if (row.queue_id) {
              this.db.prepare('UPDATE personal_queues SET wake=? WHERE id=? AND wake IS NOT NULL AND wake>?')
                .run(this.now(), row.queue_id, this.now());
            }
          }
        } catch {
          this.db.prepare('UPDATE personal_inspect_outbox SET wake=? WHERE dispatch_id=?').run(this.now() + 5000, row.dispatch_id);
        }
      })().finally(() => this.inspectJobs.delete(row.dispatch_id));
      this.inspectJobs.set(row.dispatch_id, task);
      return task;
    }));
  }

  async tick() {
    if (this.shutdown.signal.aborted || !this.dispatch || this.canRun?.() === false) return;
    await this.flushInspectOutbox();
    if (this.shutdown.signal.aborted || this.canRun?.() === false) return;
    const rows = this.db.prepare('SELECT id,wake FROM personal_queues WHERE wake<=? ORDER BY wake LIMIT 8').all(this.now());
    await Promise.allSettled(rows.map(row => this.poll(String(row.id)).catch(() => {
      // Back off unreadable rows without replacing their data or a newer wake time.
      this.db.prepare('UPDATE personal_queues SET wake=? WHERE id=? AND wake=?').run(this.now() + 10000, row.id!, row.wake!);
    })));
  }

  start(canRun?: () => boolean) {
    if (this.timer) return;
    this.canRun = canRun;
    this.timer = setInterval(() => { void this.tick().catch(() => {}); }, 1000).unref();
  }

  async close() {
    clearInterval(this.timer);
    this.shutdown.abort();
    await Promise.allSettled([...this.jobs.values(), ...this.inspectJobs.values()]);
  }
}
