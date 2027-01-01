import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { BotWorkItem, BotWorkPendingEntry } from "@dsh-mobile/protocol";

/** Coordinates stay with the authenticated adapter. A source sequence is not a requirement revision. */
export interface WorkBinding {
  nodeId: string; accountId: string; botId: string; spaceId: string | null; threadId: string;
  authority: string; originalId: string; requirement?: number;
  hostId: string; grantEpoch: number; sessionId?: string; requestId: string;
  dispatchId?: string; attemptId?: string; runId?: string;
}
type FileVersion = { seq: number; index: number; version: string };
type Run = NonNullable<BotWorkItem["run"]>;
export type WorkEvent = { binding: WorkBinding; id: string; at: number; observedAt: number } & (
  | { kind: "run"; state: Run }
  | { kind: 'operation'; finishedAt?: number }
  | { kind: "step"; text: string }
  | { kind: "manifest"; names: string[] }
  | { kind: "receipt"; state: 'queued' | 'sending' | 'unknown' | 'interrupted' | 'removed' | 'running' | 'ended' }
  | { kind: 'approval' | 'question'; entry?: BotWorkPendingEntry; cardId?: string; owner: string; revision: number; expiresAt: number; open: boolean; label: string }
  | { kind: "checklist"; passed: number; total: number; truncated: boolean; required?: boolean }
  | { kind: "result"; success: boolean }
  | { kind: "final"; resultId: string; checks: string[]; deliveries: string[] }
  | { kind: "check"; passed: boolean }
  | { kind: "declared"; file: FileVersion }
  | { kind: "opened"; declarationId: string; file: FileVersion }
  | { kind: "content"; declarationId: string; file: FileVersion; complete: boolean; text: string }
);
export interface WorkRecord {
  binding: WorkBinding;
  title: string;
  assignedAt: number;
  activity: number[];
  observedAt: number;
  sequence: number;
  events: WorkEvent[];
  audience?: "answer" | "device";
  pending?: boolean;
  pendingKind?: 'question' | 'approval';
  freshness: "current" | "stale" | "offline";
  /** Only a recorded association may support “on the other computer”. */
  relation?: string;
  /** False if the adapter cannot establish a canonical original across sources. */
  canonical: boolean;
  /** A verified action settles only that action, never its parent conversation. */
  completionScope?: 'operation';
  observation?: 'status' | 'checklist';
  goalId?: string;
  attemptOrder?: number;
  attemptAt?: number;
  searchText?: string;
  required?: { checks: string[]; deliveries: string[]; checklist?: boolean };
}

export const natural = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0;
const token = (s: unknown) => typeof s === "string" && !!s.trim() && s.length <= 256;
const validFile = (f: FileVersion) => f && natural(f.seq) && natural(f.index) && token(f.version);
const sameSet = (a: string[], b: string[]) => Array.isArray(a) && Array.isArray(b) && a.length === b.length
  && a.every(token) && new Set(a).size === a.length && new Set(b).size === b.length && a.every(x => b.includes(x));

/** Evaluate a single execution. Live file reads must come from this inspection, never a prior snapshot. */
export function evaluateWork(row: WorkRecord, live: WorkEvent[], now: number, content: boolean, missed = false, issuedAt = now, timeZone = 'UTC') {
  let b = row.binding;
  // A read-only probe can discover the first run. Every other coordinate must already match.
  const discovered = live.find(e => e.kind === 'run')?.binding;
  const firstSession = b.authority === 'dispatch' && !b.sessionId && token(b.dispatchId) && token(b.attemptId) && token(discovered?.sessionId);
  const next = { ...b, ...(firstSession && { sessionId: discovered?.sessionId }), runId: discovered?.runId };
  if (!b.runId && (firstSession || token(next.runId)) && row.events.every(e => e.kind === 'receipt' || e.kind === 'run' && e.state === 'accepted')
    && row.events.every(e => isDeepStrictEqual(e.binding, b)) && live.every(e => isDeepStrictEqual(e.binding, next))) {
    b = next;
    row = { ...row, binding: b, events: [] };
  }
  const events = new Map<string, WorkEvent>();
  let conflict = false;
  for (const e of [...row.events, ...live]) {
    if (!isDeepStrictEqual(e.binding, b) || !token(e.id) || !natural(e.at) || !natural(e.observedAt)
      || e.at > e.observedAt || e.observedAt > now || e.at < row.assignedAt) { conflict = true; continue; }
    if (events.has(e.id) && !isDeepStrictEqual(events.get(e.id), e)) conflict = true;
    events.set(e.id, e);
  }
  const all = [...events.values()].sort((a, b) => a.at - b.at);
  const runs = all.filter(e => e.kind === "run");
  const terminal = runs.find(e => ["ended", "failed", "cancelled", "interrupted"].includes(e.state));
  const results = all.filter(e => e.kind === "result");
  const finals = all.filter(e => e.kind === "final");
  const final = finals[0];
  const result = results[0];
  const actions = all.filter(e => e.kind === 'operation');
  const action = actions[0];
  if (action && (actions.length !== 1 || row.completionScope !== 'operation' || row.pending !== false
    || runs.length || results.length || finals.length || action.finishedAt !== undefined && action.finishedAt !== action.at
    || !(b.authority === 'private' && action.id === b.originalId && token(b.dispatchId) && natural(b.requirement)
      || b.authority === 'deliverables' && action.id === b.runId && all.some(e => e.kind === 'declared'
        && e.id === b.originalId && e.at === action.at && validFile(e.file))))) conflict = true;
  const state = runs.at(-1)?.state ?? (action ? 'ended' : 'unknown');
  if (terminal && runs.some(e => e.at >= terminal.at && e.state !== terminal.state)
    || finals.length > 1 || results.length > 1 || result?.success && terminal && terminal.state !== "ended") conflict = true;
  const bound = token(b.sessionId) && token(b.runId) && token(b.attemptId);
  const stale = missed || row.freshness !== "current" && !live.some(e => e.kind === "run" && e.observedAt >= row.observedAt);
  const run: Run = conflict || stale || !token(b.runId) && state !== "accepted" ? "unknown" : state;
  const files = all.filter(e => e.kind === "declared").filter(e => validFile(e.file));
  const manifest = all.filter(e => e.kind === 'manifest').at(-1);
  const file = files.length === 1 && bound && !conflict ? files[0] : undefined;
  const reads = live.filter(e => (e.kind === "opened" || e.kind === "content") && file && events.has(e.id) && e.observedAt >= issuedAt
    && e.declarationId === file.id && e.at >= file.at && isDeepStrictEqual(e.file, file.file) && !stale);
  const opened = reads.some(e => e.kind === "opened");
  const bodies = reads.filter(e => e.kind === "content").filter(e => e.complete === true);
  const bodyConflict = new Set(bodies.map(e => e.text)).size > 1;
  const checklists = all.filter(e => e.kind === "checklist");
  const checklist = checklists.at(-1);
  const passed = checklist && checklists.filter(e => e.at === checklist.at).every(e => e.truncated === false
    && natural(e.total) && e.total > 0 && e.total === checklist.total && e.passed === e.total);
  const verified = bound && run === "ended" && result?.success === true && !!terminal && result.at >= terminal.at;
  const required = row.required;
  const settled = action && bound && run === 'ended';
  const complete = !row.completionScope && verified && natural(b.requirement) && row.pending === false && final && required
    && (passed || !required.checklist && (!checklist || checklist.required === false))
    && final.at >= result.at && final.resultId === result.id && sameSet(required.checks, final.checks)
    && sameSet(required.deliveries, final.deliveries) && required.checks.every(id => {
      const check = events.get(id);
      return check?.kind === "check" && check.passed === true && check.at <= final.at;
    }) && required.deliveries.every(id => files.some(e => e.id === id && e.at <= final.at))
    && !all.some(e => e.kind === "check" && !e.passed || e.at > final.at && ["step", "run", "checklist", "declared"].includes(e.kind));
  const evidence = [randomUUID()];
  const facts: NonNullable<BotWorkItem["facts"]> = [];
  const approvals = all.filter((e): e is Extract<WorkEvent, {kind: 'approval' | 'question'}> => e.kind === 'approval' || e.kind === 'question');
  const latest = approvals.filter(e => e.at === approvals.at(-1)?.at);
  // A tie is not an ordering. Never turn observation order into an actionable card.
  const approval = latest.length === 1 ? latest[0] : undefined;
  const actionable = approvals.filter(card => {
    if (conflict || stale || !card.open || card.owner !== b.accountId || !natural(card.revision) || !natural(card.expiresAt)
      || card.expiresAt <= now || !token(card.cardId) || !token(card.label)) return false;
    const entry = card.entry;
    if (!entry) return card === approval && bound && natural(b.requirement) && row.pending === true && card.revision === row.sequence;
    if (approvals.some(other => other !== card && other.cardId === card.cardId)) return false;
    // A prepared dispatch has no execution yet. A host interaction must come from this inspection of the exact running turn.
    if (entry.kind === 'workbench') return b.authority === 'coord' && bound && natural(b.requirement) && run === 'running'
      && live.includes(card) && card.observedAt >= issuedAt && entry.hostId === b.hostId && entry.sessionId === b.sessionId
      && entry.interactionKey === card.cardId;
    return card.kind === 'approval' && row.pending === true && !b.runId && !runs.length && !actions.length && !results.length
      && !finals.length && token(b.attemptId) && entry.threadId === b.threadId && entry.revision === card.revision
      && (entry.kind === 'dispatch' ? b.authority === 'coord' && entry.confirmId === card.cardId
        : b.authority === 'preview' && entry.previewId === card.cardId);
  });
  const pending = actionable[0];
  const fact = (kind: typeof facts[number]["kind"], text: string) => facts.push({ kind, text, evidence });
  const receipt = all.filter(e => e.kind === 'receipt').at(-1);
  if (conflict) fact("recap", "记录不一致，结果待核实。");
  else if (stale) {
    const previous = runs.at(-1);
    const reason = row.freshness === 'offline' ? '来源离线，当前状态未核实。' : '本次未核实到当前状态。';
    if (previous && previous.state !== 'unknown' && bound && previous.observedAt <= 8.64e15) {
      const historical = { running: '正在执行', accepted: '已受理', ended: '本轮已结束', failed: '本轮失败',
        cancelled: '本轮已取消', interrupted: '本轮中断' };
      const stamp = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(previous.observedAt);
      fact('recap', `${reason}上次核实于 ${stamp}，当时${historical[previous.state]}。`);
    } else fact('recap', reason);
    if (!previous && receipt?.state === 'unknown' && token(b.attemptId) && token(b.requestId)) {
      fact('recap', '原请求是否送达仍未核实，本次未重新提交。');
    }
  }
  else {
    if (settled) fact('recap', action.finishedAt === undefined ? '仅此项操作已完成，完成时间未核实。' : '仅此项操作已完成，不代表其他工作完成。');
    else if (verified) fact('recap', '本次执行结果已核实。');
    if (receipt && run === 'unknown') fact('recap', {
      queued: '已排队，尚未核实开始执行。', sending: '正在投递，受理情况未核实。', unknown: '原号回执待核实，未重新提交。',
      interrupted: '原队列项执行中断。', removed: '原队列项已移除。', running: '原队列项执行中。', ended: '原队列项本轮已结束。',
    }[receipt.state]);
    if (manifest?.names.length) fact('recap', `本轮声明文件：${[...manifest.names.join('、')].slice(0, 450).join('')}。`);
    const step = all.filter(e => e.kind === "step").at(-1);
    if ((run === 'running' || run === 'failed') && step && step.at >= runs.at(-1)!.at) fact('recap', step.text);
    if (row.pending && row.pendingKind && !actionable.length) {
      fact('recap', `原记录有${row.pendingKind === 'question' ? '待答' : '待审批'}提示，当前能否处理请回原入口核实。`);
    }
    if (bound && passed) fact("recap", "本次清单已全部通过。");
    for (const card of actionable) fact('pending', `${card.label}${card.kind === 'question' ? '待本人回答' : '待本人确认'}。`);
    if (content && bodyConflict) fact("recap", "同版本正文不一致，内容待核实。");
    else if (content && bodies.length) {
      // The wire forbids control characters. Preserve row and column boundaries without
      // treating a clipped table as an authoritative read of the complete file.
      const body = bodies[0].text.replace(/\r\n?|\n/gu, '\u2028').replace(/\t/gu, '    ');
      if (body.trim() && [...body].length <= 512 && !/[\p{Cc}\p{Cs}]/u.test(body)) fact('content', body);
      else fact('recap', '本版正文无法完整展示，请回原文件核对。');
    }
  }
  const item: BotWorkItem = { ref: randomUUID(), observedAt: Math.max(row.observedAt, ...all.map(e => e.observedAt)),
    evidence, run, goal: complete && !row.completionScope ? "complete" : run === "running" ? "incomplete" : "unverified",
    artifact: opened ? "readable" : file || !conflict && !stale && manifest?.names.length ? "declared" : "unverified", ...(facts.length && { facts }) };
  return { item, conflict: conflict || content && bodyConflict, stale, file, settled: !!(complete || settled),
    firstRunAt: bound && !conflict ? runs.find(e => e.state !== 'accepted' && e.state !== 'unknown')?.at : undefined,
    finishedAt: complete ? final.at : settled ? action.finishedAt : undefined,
    pending, actionable, runId: b.runId, sessionId: b.sessionId };
}
