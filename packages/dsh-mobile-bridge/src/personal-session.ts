import { BridgeError, type AssistantInnerFrame, type RawSessionEvent, type SessionRecord, type SessionSnapshot } from '@dsh-mobile/protocol';
import type { Bridge } from './bridge.ts';
import { validEventPage } from './sessions.ts';

type Deps = ReturnType<Bridge['personalDependencies']>;
type View = { getState(key: string): { value: unknown; meta: { registered: boolean; error: boolean; seq: number } } | undefined };
type Observation = Disposable & { header: { id: string }; source: string; cursor: number; data: View };
type Session = { id: string; header: { id: string; origin?: string } };
type Sessions = { get(id: string): Session | undefined; flush(session: Session): Promise<boolean> };
interface Sandbox { resolve(args: { session?: Session }): { mode: string; additionalWritableRoots?: string[] } }
interface Approval { config: { policy: string }; overrideOf(session: Session): string | undefined; request: unknown }
interface Presets { defaultPreset: string; resolve(name: string): { sandbox: string; approval: string } }

export function deny(): never { throw new BridgeError('permission/denied'); }

export function hostSessions({ ctx }: Deps) { return ctx.get('sessions') as Sessions; }

export function checkLiveWrite(deps: Deps, id: string, expected: { environment: string; permission: string }) {
  const session = hostSessions(deps).get(id);
  if (!session || deps.workspaces.localSessionEnvironment(id, session)?.identity !== expected.environment
    || permission(deps, session) !== expected.permission) deny();
  return session;
}

function permission(deps: Deps, session?: Session, cold?: Observation): string {
  const sandbox = deps.ctx.get('sandboxPolicy') as Sandbox;
  const approval = deps.ctx.get('approval') as Approval;
  const presets = deps.ctx.get('permissionPresets') as Presets | undefined;
  if (typeof approval?.request !== 'function') deny();
  const policy = sandbox.resolve(session ? { session } : {});
  if (policy.additionalWritableRoots?.length) deny();
  let mode: unknown = policy.mode;
  let ask: unknown = approval.config.policy;
  if (session) {
    ask = approval.overrideOf(session) ?? ask;
  } else if (cold) {
    const state = (key: string) => {
      const entry = cold.data.getState(key);
      if (!entry?.meta.registered || entry.meta.error !== false || entry.meta.seq !== cold.cursor) deny();
      return entry.value;
    };
    mode = state('sandboxMode') ?? mode;
    ask = (state('approvalState') as { policy: string | null }).policy ?? ask;
  } else if (presets) {
    const spec = presets.resolve(presets.defaultPreset);
    mode = spec.sandbox;
    ask = spec.approval;
  }
  if ((mode !== 'read-only' && mode !== 'workspace-write' && mode !== 'danger-full-access') || (ask !== 'ask' && ask !== 'never')) deny();
  return `${mode} / ${ask}`;
}

export function workspaceProof(deps: Deps, id: string) {
  const environment = deps.workspaces.localWorkspaceEnvironment(id);
  if (!environment || typeof hostSessions(deps)?.flush !== 'function' || typeof deps.controller.create !== 'function') deny();
  return { environment: environment.identity, permission: permission(deps) };
}

/** A cold policy must come from the recorded overrides, without activating the Agent. */
export async function captureWrite(deps: Deps, id: string) {
  try {
    if (typeof deps.controller.prompt !== 'function') deny();
    const environment = await deps.workspaces.captureSessionEnvironment(id);
    const session = hostSessions(deps).get(id);
    let expected: string;
    if (session) expected = permission(deps, session);
    else {
      const query = deps.ctx.get('sessionQuery') as { observeSession(id: string, options: unknown): Promise<Observation> };
      using observation = await query.observeSession(id, { signal: AbortSignal.timeout(5000), projectionMode: 'none' });
      if (observation.source !== 'prepared' || observation.header.id !== id
        || deps.workspaces.localSessionEnvironment(id, observation)?.identity !== environment.identity) deny();
      expected = permission(deps, undefined, observation);
    }
    const check = () => {
      if (!deps.workspaces.environmentCurrent(id, environment)) deny();
      const live = hostSessions(deps).get(id);
      if (live && permission(deps, live) !== expected) deny();
    };
    check();
    return { proof: { environment: environment.identity, permission: expected }, check };
  } catch { deny(); }
}

const row = (v: unknown): Record<string, unknown> => v && typeof v === 'object' ? v as Record<string, unknown> : {};
const textContent = (parts: unknown) => Array.isArray(parts) ? parts.flatMap(part =>
  part?.type === 'text' && typeof part.text === 'string' ? [{ type: 'text', text: part.text }] : []) : [];

/** Keep the durable sequence dense while withholding internal context, tool input, files and host coordinates. */
export function projectEvent({ type, seq, time, data, surfaceOp }: RawSessionEvent): RawSessionEvent {
  if (!Number.isSafeInteger(seq) || seq < 0 || !Number.isSafeInteger(time)) deny();
  const value = row(data);
  const source = row(value.source);
  const base = { seq, time, ...(surfaceOp === 'append' ? { surfaceOp } : {}) };
  if (type === 'user/message' && source.kind === 'user') {
    return { ...base, type, data: { role: 'user', source: { kind: 'user' }, content: textContent(value.content) } };
  }
  const step = { ...(Number.isSafeInteger(value.turn) ? { turn: value.turn } : {}),
    ...(Number.isSafeInteger(value.step) ? { step: value.step } : {}) };
  if (type === 'assistant/message' || type === 'assistant/attempt') {
    return { ...base, type, data: { ...step, message: { role: 'assistant', content: textContent(row(value.message).content) },
      ...(value.interrupted === true ? { interrupted: true } : {}) } };
  }
  if (type === 'step/start' || type === 'step/end' || type === 'turn/start' || type === 'turn/end') {
    const status = row(value.reason).kind ?? value.status;
    const known = typeof status === 'string' && ['completed', 'cancelled', 'blocked', 'failed', 'interrupted'].includes(status);
    return { type, seq, time, data: { ...step, ...(known ? { reason: { kind: status } } : {}) } };
  }
  return { type: 'plugin:private', seq, time, data: {} };
}

export function projectRecord(record: SessionRecord): SessionRecord {
  return { type: 'event', event: projectEvent(record.event), ...(record.truncated ? { truncated: true } : {}) };
}

function projectChunk(input: unknown): unknown {
  const { type, index, text, block } = row(input);
  if (!Number.isSafeInteger(index)) return {};
  if (type === 'text-delta' && typeof text === 'string') return { type, index, text };
  if (type === 'block-end' && row(block).type === 'text' && typeof row(block).text === 'string') {
    return { type, index, block: { type: 'text', text: row(block).text } };
  }
  // Hidden chunks keep their outer transport index. Dropping them would simulate a stream gap.
  return {};
}

export function projectAssistant(frame: AssistantInnerFrame): AssistantInnerFrame {
  const { type, attemptId, revision } = frame;
  if (typeof attemptId !== 'string' || !Number.isSafeInteger(revision)) deny();
  if (type === 'start') {
    const { startedAfterSeq, turn, step } = frame;
    if (![startedAfterSeq, turn, step].every(Number.isSafeInteger)) deny();
    return { type, attemptId, revision, startedAfterSeq, turn, step };
  }
  const { index } = frame;
  if (!Number.isSafeInteger(index)) deny();
  if (type === 'chunk' && Number.isFinite(frame.time)) return { type, attemptId, revision, index, time: frame.time, chunk: projectChunk(frame.chunk) };
  if (type !== 'end') deny();
  const { outcome } = frame;
  if (outcome.kind === 'abandoned') return { type, attemptId, revision, index, outcome: { kind: 'abandoned' } };
  if (outcome.kind !== 'committed' || !Number.isSafeInteger(outcome.seq)
    || (outcome.eventType !== 'assistant/message' && outcome.eventType !== 'assistant/attempt')) deny();
  return { type, attemptId, revision, index, outcome: { kind: 'committed', eventType: outcome.eventType, seq: outcome.seq } };
}

export function projectSnapshot(id: string, opening: SessionSnapshot, pendingOnHost?: boolean): SessionSnapshot {
  const { header, cursor, records, hasMore, assistantStream } = opening;
  if (row(header).id !== id || row(header).origin === 'subagent' || !validEventPage(opening)) deny();
  const view: SessionSnapshot = { header: { id }, cursor, records: records.map(projectRecord), hasMore,
    projections: pendingOnHost === undefined ? {} : { pendingOnHost } };
  if (!assistantStream) return view;
  const { revision, activeAttempt } = assistantStream;
  if (!Number.isSafeInteger(revision)) deny();
  view.assistantStream = { revision };
  if (activeAttempt) {
    const { attemptId, turn, step, startedAfterSeq, nextIndex, stream } = activeAttempt;
    if (typeof attemptId !== 'string' || ![turn, step, startedAfterSeq, nextIndex].every(Number.isSafeInteger)) deny();
    view.assistantStream.activeAttempt = { attemptId, turn, step, startedAfterSeq, nextIndex, stream: stream.map(item => {
      const { type, index, texts, chunk } = row(item);
      if (type === 'text-chunks' && Number.isSafeInteger(index) && Array.isArray(texts) && texts.every(text => typeof text === 'string')) {
        return { type, index, texts };
      }
      return { chunk: projectChunk(chunk ?? item) };
    }) };
  }
  return view;
}
