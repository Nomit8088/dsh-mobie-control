import type { PlatformHostOverview, PlatformHostOverviewRunningItem } from "./platform-business.ts";
import { computerPresence, computerPresentation, instanceAvailability, type PlatformComputersSnapshot } from "./platform-computers.ts";

export type TaskBucket = "todo" | "running" | "waiting" | "paused" | "done";

export interface HomeTask {
  readonly key: string;
  readonly sourceKey: string;
  readonly source: string;
  readonly bucket: TaskBucket;
  readonly title: string;
  readonly state: string;
  readonly updatedAt: number;
  readonly todoKind?: "approval" | "question" | "check";
  readonly expiresAt?: number;
  readonly step?: string;
  readonly progressBps?: number;
  readonly completed?: number;
  readonly total?: number;
  readonly avatar?: string;
  readonly reply?: boolean;
  readonly planKey?: string;
  readonly topicTitle?: string;
  readonly targetHost?: { hostId: string; label?: string; workspace?: string };
  /** Only for an accepted current execution. Navigation still requires its original authorized row. */
  readonly execution?: { sessionId: string; workspaceId?: string; treeId?: string };
  readonly origin: { kind: "host"; hostId: string; sessionId: string; expectedBindingId?: string; policyRevision?: number; treeId?: string;
    pending?: { kind: "approval" | "question"; pendingId: string; interactionKey?: string } }
    | { kind: "bot"; botId: string; nodeId: string; threadId: string; spaceId?: string; confirmId?: string; taskId?: string; attemptId?: string; itemId?: string };
}

export interface HomeTaskSource {
  readonly key: string;
  readonly label: string;
  readonly status: "complete" | "partial" | "loading" | "offline" | "unavailable";
  readonly checkedAt?: number;
  readonly items: readonly HomeTask[];
}

export interface HomeTaskSnapshot {
  readonly sources: readonly HomeTaskSource[];
  readonly items: readonly HomeTask[];
}

export type Overview = PlatformHostOverview | "loading" | "unavailable";

export function homeHosts(directory: PlatformComputersSnapshot, accountId: string) {
  return (directory.rows ?? []).filter(row => !directory.denied.has(row.hostId) && instanceAvailability(row, accountId).connect)
    .map(row => ({ hostId: row.hostId, label: computerPresentation(directory, row.hostId).title,
      offline: computerPresence(directory, row.hostId) === "offline",
      revision: JSON.stringify([row.hostId, row.hostKeyFingerprint, row.hostEpoch, row.mode, row.desiredRevision, row.appliedRevision]) }));
}

type HomeHost = ReturnType<typeof homeHosts>[number];

export function hostTaskSource(host: HomeHost, overview: Overview | undefined, now: number): HomeTaskSource {
  const { hostId, label } = host;
  const sourceKey = `host:${hostId}`;
  if (!overview || typeof overview === "string") {
    return { key: sourceKey, label, items: [], status: host.offline ? "offline" : overview ?? "unavailable" };
  }
  const items: HomeTask[] = [];
  const origin = { kind: "host" as const, hostId, expectedBindingId: overview.bindingId, policyRevision: overview.policyRevision };
  const key = (...parts: unknown[]) => JSON.stringify([sourceKey, overview.bindingId, overview.policyRevision, ...parts]);
  for (const row of overview.pendingItems ?? []) {
    if (row.hostId !== hostId || (row.expiresAt !== undefined && row.expiresAt <= now)) continue;
    const check = row.status === "check";
    const state = check ? "结果待核实" : row.kind === "question" ? "待回答" : row.risk === "high" ? "高风险审批" : "待审批";
    items.push({ key: key(row.sessionId, row.kind, row.pendingId), sourceKey, source: label, title: row.summary,
      bucket: "todo", todoKind: check ? "check" : row.kind, state, step: row.sessionTitle, updatedAt: row.createdAt,
      expiresAt: row.expiresAt, origin: { ...origin, sessionId: row.sessionId,
        pending: { kind: row.kind, pendingId: row.pendingId, interactionKey: row.interactionKey } } });
  }
  for (const [bucket, rows] of [["running", overview.runningSessions], ["waiting", overview.waitingSessions], ["paused", overview.pausedSessions]] as const) {
    for (const row of rows ?? []) {
      if (row.hostId !== hostId) continue;
      const state = bucket === "running" ? "执行中" : bucket === "paused" ? "已暂停" : row.status === "blocked" ? "受阻" : "等待中";
      items.push({ key: key(row.sessionId, "timeline", row.treeId), sourceKey, source: label, title: row.sessionTitle || `会话${state}`,
        bucket, state, updatedAt: row.updatedAt ?? 0, ...taskProgress(row),
        execution: { sessionId: row.sessionId, workspaceId: row.workspaceId, treeId: row.treeId },
        origin: { ...origin, sessionId: row.sessionId, treeId: row.treeId } });
    }
  }
  // A turn-end notification identifies one turn. Even a successful turn says nothing about a Goal.
  for (const event of overview.recentTurns ?? []) {
    const success = event.outcome === "succeeded";
    const state = { succeeded: "本轮成功", unknown: "本轮结果待核实", cancelled: "本轮已取消", failed: "本轮失败",
      error: "本轮出错", interrupted: "本轮已中断" }[event.outcome];
    items.push({ key: key(event.sessionId, "turn", event.seq), sourceKey, source: label, title: event.sessionTitle || `第 ${event.turn} 轮`,
      bucket: success ? "done" : "todo", todoKind: success ? undefined : "check", state, updatedAt: event.at,
      origin: { ...origin, sessionId: event.sessionId } });
  }
  const partial = overview.partial || overview.pending === undefined || overview.running === undefined
    || overview.pending > (overview.pendingItems?.length ?? 0) || overview.running > (overview.runningSessions?.length ?? 0);
  return { key: sourceKey, label, status: partial ? "partial" : "complete", checkedAt: overview.checkedAt, items };
}

export function taskProgress(item: Pick<PlatformHostOverviewRunningItem, "progressBps" | "step" | "total" | "completed">) {
  const { progressBps, step, total, completed } = item;
  return { step, total, completed, progressBps: progressBps !== undefined && Number.isInteger(progressBps)
    && progressBps >= 0 && progressBps <= 10_000 ? Math.min(progressBps, 9999) : undefined };
}

export function taskPercent({ progressBps, bucket }: Pick<HomeTask, "progressBps" | "bucket">) {
  if (progressBps === undefined || !Number.isInteger(progressBps) || progressBps < 0 || progressBps > 10000) return;
  return Math.min(bucket === "done" ? 100 : 99, Math.floor(progressBps / 100));
}

/** The visible directory can refresh without a Timeline. Keep only measurements for the same session revision. */
export function mergeActiveOverview(current: PlatformHostOverview, fetched: Overview | undefined,
  visible: readonly { sessionId: string; updatedAt?: number; archived?: boolean }[] = []) {
  if (!fetched || typeof fetched === "string" || fetched.bindingId !== current.bindingId
    || fetched.policyRevision !== current.policyRevision) return current;
  if (fetched.checkedAt >= current.checkedAt) return fetched;
  const progress = new Map([...fetched.runningSessions ?? [], ...fetched.waitingSessions ?? [], ...fetched.pausedSessions ?? []]
    .map(run => [run.sessionId, run]));
  const sessions = [...current.runningSessions ?? [], ...current.waitingSessions ?? [], ...current.pausedSessions ?? []].map(run => {
    const match = progress.get(run.sessionId);
    progress.delete(run.sessionId);
    return match && match.updatedAt === run.updatedAt && !run.treeId ? match : run;
  });
  for (const row of visible) {
    const match = progress.get(row.sessionId);
    if (match?.status && match.status !== "active" && !row.archived && match.updatedAt === row.updatedAt) sessions.push(match);
  }
  return { ...current, runningSessions: sessions.filter(run => !run.status || run.status === "active"),
    pausedSessions: sessions.filter(run => run.status === "paused"),
    waitingSessions: sessions.filter(run => run.status === "pending" || run.status === "blocked") };
}

const priority = { approval: 0, question: 1, check: 2 };

export function taskSourceLabel(item: HomeTask) {
  return item.targetHost?.label ? `${item.source} → ${item.targetHost.label}` : item.source;
}

/** Keep the leading rows stable, replacing only a surplus row when a source would be absent. */
export function runningPreview(running: readonly HomeTask[]) {
  const selected = new Set<HomeTask>();
  const kinds = new Set<string>();
  for (const item of running) {
    const kind = item.reply ? "reply" : item.origin.kind;
    if (kinds.has(kind)) continue;
    kinds.add(kind);
    selected.add(item);
    if (selected.size === 3) break;
  }
  for (const item of running) {
    if (selected.size === 3) break;
    selected.add(item);
  }
  return running.filter(item => selected.has(item));
}

/** A host summary represents the one current execution in a session. Never collapse approvals,
 * earlier turn receipts, unrelated Bot replies or attempts from different Bot scopes. */
function removeMirroredRuns(items: Map<string, HomeTask>) {
  const hosts = new Map<string, HomeTask>();
  for (const row of items.values()) {
    if (row.execution && row.origin.kind === "host") hosts.set(JSON.stringify([row.origin.hostId, row.execution.sessionId]), row);
  }
  for (const { execution, targetHost, origin } of items.values()) {
    if (!execution || !targetHost || origin.kind !== "bot") continue;
    const host = hosts.get(JSON.stringify([targetHost.hostId, execution.sessionId]));
    if (!host?.execution) continue;
    if (host.execution.treeId && execution.treeId && host.execution.treeId !== execution.treeId) continue;
    if (host.execution.workspaceId && execution.workspaceId && host.execution.workspaceId !== execution.workspaceId) continue;
    // Keep the original Bot object: BotStore binds its authorized destination by object identity.
    items.delete(host.key);
  }
}

export function homeTaskSnapshot(sources: readonly HomeTaskSource[], now: number, order?: ReadonlyMap<string, number>): HomeTaskSnapshot {
  const unique = new Map<string, HomeTask>();
  for (const source of sources) {
    if (source.status !== "complete" && source.status !== "partial") continue;
    for (const item of source.items) {
      if (item.sourceKey !== source.key || (item.expiresAt !== undefined && item.expiresAt <= now)) continue;
      const previous = unique.get(item.key);
      if (!previous || (previous.sourceKey === source.key && previous.updatedAt < item.updatedAt)) unique.set(item.key, item);
    }
  }
  removeMirroredRuns(unique);
  const rank = (item: HomeTask) => item.bucket === "todo" ? priority[item.todoKind ?? "check"] : 3;
  // A progress update must not displace the card a person is reading or about to tap.
  const position = (item: HomeTask) => order?.get(item.key) ?? Number.MAX_SAFE_INTEGER;
  const items = Array.from(unique.values()).sort((a, b) => rank(a) - rank(b) || position(a) - position(b)
    || b.updatedAt - a.updatedAt || a.key.localeCompare(b.key));
  return { sources, items };
}

function withoutRetired(value: Overview, retired?: ReadonlySet<string>): Overview {
  if (!retired?.size || typeof value === "string") return value;
  const keep = (row: { sessionId: string }) => !retired.has(row.sessionId);
  const runningSessions = value.runningSessions?.filter(keep);
  const pendingItems = value.pendingItems?.filter(keep);
  return { ...value, runningSessions, pendingItems,
    running: value.running === undefined ? undefined : runningSessions?.length,
    pending: value.pending === undefined ? undefined : pendingItems?.length,
    waitingSessions: value.waitingSessions?.filter(keep), pausedSessions: value.pausedSessions?.filter(keep),
    recentTurns: value.recentTurns?.filter(keep) };
}

/** Shared by the two home panes and the sheet. A replaced request can never publish into its successor. */
export class HomeHostReads {
  private readonly pending = new Map<string, { revision: string; controller: AbortController; started: boolean; retired?: Set<string> }>();
  private readonly results = new Map<string, { revision: string; value: Overview }>();
  private running = 0;
  private readonly read: (id: string, signal: AbortSignal) => Promise<PlatformHostOverview>;
  private readonly publish: (rows: ReadonlyMap<string, Overview>, busy: boolean) => void;

  constructor(read: HomeHostReads["read"], publish: HomeHostReads["publish"]) {
    this.read = read;
    this.publish = publish;
  }

  sync(rows: readonly Pick<HomeHost, "hostId" | "revision">[], refresh = false) {
    const current = new Map(rows.map(row => [row.hostId, row.revision]));
    for (const [id, entry] of this.results) {
      if (current.get(id) === entry.revision) continue;
      this.pending.get(id)?.controller.abort();
      this.pending.delete(id);
      this.results.delete(id);
    }
    for (const { hostId, revision } of rows) {
      if (this.pending.has(hostId) || (!refresh && this.results.has(hostId))) continue;
      this.pending.set(hostId, { revision, controller: new AbortController(), started: false });
      if (!this.results.has(hostId)) this.results.set(hostId, { revision, value: "loading" });
    }
    this.emit();
    this.pump();
  }

  retireSession(hostId: string, sessionId: string) {
    // Cover the interval between resolving a request and publishing its result, even in the same clock tick.
    const request = this.pending.get(hostId);
    if (request) (request.retired ??= new Set()).add(sessionId);
    const result = this.results.get(hostId);
    if (!result || typeof result.value === "string") return;
    result.value = withoutRetired(result.value, new Set([sessionId]));
    this.emit();
  }

  stop() {
    for (const request of this.pending.values()) request.controller.abort();
    this.pending.clear();
    this.results.clear();
  }

  private emit() {
    this.publish(new Map(Array.from(this.results, ([id, { value }]) => [id, value])), this.pending.size > 0);
  }

  private pump() {
    for (const [id, request] of this.pending) {
      if (this.running >= 2) return;
      const { controller, revision } = request;
      if (request.started) continue;
      request.started = true;
      this.running++;
      void this.read(id, controller.signal).catch(() => "unavailable" as const).then(value => {
        this.running--;
        if (this.pending.get(id) === request && !controller.signal.aborted) {
          this.pending.delete(id);
          this.results.set(id, { revision, value: withoutRetired(value, request.retired) });
          this.emit();
        }
        this.pump();
      });
    }
  }

}
