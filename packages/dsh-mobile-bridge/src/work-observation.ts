import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { isDshTimelineStage, isSessionTimelineValue, parseTextCreation, textCreationProof, type DshObserveRecord, type DshWorkObserveRecord, type TimelineTree } from '@dsh-mobile/protocol';
import type { CordisEventTrace, CordisSessionEventLike, TaskSessionLike } from './task-cordis-host.ts';
import { sha256Hex } from './platform-http.ts';

function receipt(events: readonly CordisSessionEventLike[], call: CordisSessionEventLike, result: CordisSessionEventLike,
  turn: number, name: string, args: object, text: string) {
  const { callId, step } = call.data;
  const message = result.data.message as { role?: unknown; toolCallId?: unknown; source?: { kind?: unknown; callId?: unknown };
    isError?: unknown; content?: unknown } | undefined;
  if (call.type !== 'tool/call' || result.type !== 'tool/result' || call.data.name !== name || typeof callId !== 'string' || !callId
    || call.data.turn !== turn || result.data.turn !== turn || !Number.isSafeInteger(step) || result.data.step !== step
    || result.data.error !== undefined || message?.role !== 'tool' || message.isError !== false || message.toolCallId !== callId
    || message.source?.kind !== 'tool' || message.source.callId !== callId || result.surfaceOp !== 'append'
    || !isDeepStrictEqual(result.sourceEventSeqs, [call.seq]) || !isDeepStrictEqual(message.content, [{ type: 'text', text }])
    || events.some(e => e !== call && e.type === 'tool/call' && e.data.callId === callId
      || e !== result && e.type === 'tool/result' && (e.data.message as { toolCallId?: unknown })?.toolCallId === callId)) return false;
  try { return typeof call.data.arguments === 'string' && isDeepStrictEqual(JSON.parse(call.data.arguments), args); }
  catch { return false; }
}

/** RC1 persists the canonical create path and complete read window in tool/result.meta. Neither leaves the host. */
export function checkedTextCreation(events: readonly CordisSessionEventLike[], trace: CordisEventTrace,
  record: DshObserveRecord, root: string, digest: string): DshWorkObserveRecord['settlement'] {
  if (trace.status !== 'completed' || trace.sourceSeq !== events.length - 1 || trace.insertSeq === undefined
    || record.revision !== events.length || record.kind !== 'turn_end' || !trace.turnId || !trace.messageId) return;
  const turn = Number(trace.turnId);
  const window = events.slice(trace.insertSeq, trace.sourceSeq);
  const messages = window.filter(e => e.type === 'user/message');
  if (messages.length !== 1 || messages[0]!.data.id !== trace.messageId || window.some(e =>
    /^(?:goal\/|job\/|team\/|todo\/|approval\/|tool-workflow\/|tool\/ptc|plugin:timeline\/|deliverables\/|session\/migration|workspace-root\/|working-directory\/|environment\/|exec-host\/)/u.test(e.type)
    || e.type === 'agent/inbox/spliced' && e.seq !== trace.insertSeq && e.data.removedCount !== 1
    || e.type === 'assistant/message' && e.data.interrupted !== undefined)) return;
  const instruction = (messages[0]!.data.content as { text?: unknown }[])?.[0]?.text;
  if (typeof instruction !== 'string' || sha256Hex(instruction) !== digest) return;
  const goal = parseTextCreation(instruction);
  if (!goal) return;
  const tools = window.filter(e => e.type === 'tool/call' || e.type === 'tool/result');
  if (tools.length !== 4 || tools[0]!.seq <= messages[0]!.seq) return;
  const [write, created, read, checked] = tools;
  const path = join(root, goal.name);
  const envelope = (body: string) => `<path>${path}</path>\n<type>file</type>\n<content>\n${body}\n</content>`;
  const meta = checked!.data.meta as { path?: unknown; offset?: unknown; lines?: unknown; totalLines?: unknown } | undefined;
  if (!receipt(events, write!, created!, turn, 'write', { file_path: goal.name, content: goal.line }, envelope('Created file'))
    || !isDeepStrictEqual(created!.data.meta, { path, operation: 'create', diffs: [] })
    || !receipt(events, read!, checked!, turn, 'read', { file_path: goal.name }, envelope(`1: ${goal.line}\n\n(End of file - total 1 lines)`))
    || meta?.path !== path || meta.offset !== 1 || meta.totalLines !== 1 || !isDeepStrictEqual(meta.lines, [{ number: 1, text: goal.line }])) return;
  return textCreationProof(record, digest, created!.seq, checked!.seq, sha256Hex);
}

export interface WorkTimeline {
  available(session: TaskSessionLike): boolean;
  stateOf(session: TaskSessionLike): {
    calls: { id: string; tree: string; receipt?: { version: number; tree: string; total: number; before: number; after: number;
      tasks?: { id: string; status: string; title: string }[] } | null }[];
    view: { trees: TimelineTree[]; activeTreeId: string | null; error: string | null };
  };
}

/** traceTaskInput has already proven a unique RPC → inbox → claim → user message. */
export function verifiedTimelineChange(session: TaskSessionLike, events: readonly CordisSessionEventLike[], trace: CordisEventTrace,
  state: ReturnType<WorkTimeline['stateOf']>) {
  if ((trace.status !== 'completed' && trace.status !== 'running') || trace.sourceSeq === undefined || !trace.turnId || !trace.messageId) return;
  const turn = Number(trace.turnId);
  const end = trace.status === 'completed' ? trace.sourceSeq : events.length;
  const start = events.findIndex(e => e.type === 'turn/start' && e.data.turn === turn);
  if (start < 0 || start >= end) return;
  const window = events.slice(start + 1, end);
  const messages = window.filter(e => e.type === 'user/message');
  if (messages.length !== 1 || messages[0].data.id !== trace.messageId) return;
  // A different turn may leave the previous active tree selected, even after reopening the work.
  if (events.slice(end + 1).some(e => e.type === 'turn/start' || e.type === 'session/migration'
    || e.type.startsWith('plugin:timeline/') && !['plugin:timeline/report', 'plugin:timeline/request'].includes(e.type))) return;
  const changes = window.filter(e => e.type === 'plugin:timeline/tree');
  const latest = changes.at(-1);
  if (!latest || latest.ignorable !== true || latest.data.version !== 1 || latest.data.sessionId !== session.id
    || !Number.isSafeInteger(latest.time) || latest.time <= 0) return;
  const { callId, tree } = latest.data;
  const recorded = { sessionId: session.id, enabled: true, activeTreeId: null, trees: [tree], annotations: [], reports: [], error: null };
  if (typeof callId !== 'string' || !callId || !isSessionTimelineValue(recorded)) return;
  const saved = recorded.trees[0];
  if (changes.some(e => (e.data.tree as TimelineTree | undefined)?.id !== saved.id)
    || window.some(e => ['plugin:timeline/import', 'plugin:timeline/import-ready', 'plugin:timeline/remove', 'session/migration'].includes(e.type))) return;
  const calls = events.filter(e => e.type === 'tool/call' && e.data.callId === callId);
  const results = events.filter(e => e.type === 'tool/result' && (e.data.message as { toolCallId?: unknown })?.toolCallId === callId);
  const [call] = calls, [result] = results;
  if (calls.length !== 1 || results.length !== 1 || events.filter(e => e.type === latest.type && e.data.callId === callId).length !== 1
    || call.data.name !== 'timeline_tasks' || call.data.turn !== turn || result.data.turn !== turn
    || !Number.isSafeInteger(call.data.step) || call.data.step !== result.data.step || result.data.error !== undefined
    || !(messages[0].seq < call.seq && call.seq < latest.seq && latest.seq < result.seq && result.seq < end)) return;
  const message = result.data.message as { role?: unknown; source?: { kind?: unknown; callId?: unknown }; isError?: unknown };
  if (message.role !== 'tool' || message.source?.kind !== 'tool' || message.source.callId !== callId
    || (message.isError !== undefined && message.isError !== false)
    || result.sourceEventSeqs && (result.sourceEventSeqs.length !== 1 || result.sourceEventSeqs[0] !== call.seq)) return;

  // Check the host's current projection too. An ignored, replaced or stale plugin record is insufficient.
  const { view, calls: projected } = state;
  // RC1 also persists a tree on a no-op. Only a semantic change has a receipt.
  const matching = projected?.filter(c => c.id === callId);
  const receipt = matching?.[0]?.receipt;
  if (matching?.length !== 1 || matching[0].tree !== saved.id || receipt?.version !== 1 || receipt.tree !== saved.id
    || !(Number.isSafeInteger(receipt.total) && receipt.total > 0 && Number.isFinite(receipt.before) && receipt.before >= 0 && receipt.before <= 1
      && Number.isFinite(receipt.after) && receipt.after >= 0 && receipt.after <= 1)
    || !isDeepStrictEqual(receipt, latest.data.receipt)) return;
  if (view.error !== null || view.activeTreeId !== saved.id || view.trees.filter(t => t.id === saved.id).length !== 1) return;
  const current = view.trees.find(t => t.id === saved.id)!;
  if (current.createdAt !== saved.createdAt || current.title !== saved.title || current.tasks.length !== saved.tasks.length || current.tasks.some((task, i) => {
    const prior = saved.tasks[i];
    return task.id !== prior.id || task.parent !== prior.parent || task.status !== prior.status || task.updatedAt !== prior.updatedAt
      || task.title !== prior.title || task.timeShare !== prior.timeShare || task.note !== prior.note || task.details !== prior.details
      || task.done[0] !== prior.done[0] || task.done[1] !== prior.done[1];
  })) return;
  const active = saved.tasks.filter(t => t.status !== 'retired');
  const parents = new Set(active.map(t => t.parent));
  const leaves = active.filter(t => !parents.has(t.id));
  if (!leaves.length) return;
  const completed = trace.status === 'completed' && receipt.before < 1 && receipt.after === 1 && leaves.every(t => t.status === 'done');
  const stage = leaves.find(t => t.status === 'active' && receipt.tasks?.some(changed =>
    changed.status === 'active' && changed.id === t.id && changed.title === t.title))?.title;
  return { treeId: saved.id, observedAt: latest.time, revision: latest.seq + 1, completed, total: leaves.length,
    ...(isDshTimelineStage(stage) && { stage }) };
}

export function completedChecklist(session: TaskSessionLike, events: readonly CordisSessionEventLike[], trace: CordisEventTrace,
  timeline: WorkTimeline): DshWorkObserveRecord['checklist'] {
  if (trace.status !== 'completed' || !timeline.available(session)) return;
  const change = verifiedTimelineChange(session, events, trace, timeline.stateOf(session));
  if (change?.completed) return { passed: change.total, total: change.total, truncated: false };
}
