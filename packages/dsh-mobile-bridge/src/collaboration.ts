import { createHash } from "node:crypto";
import {
  BridgeError, DEFAULT_LIMITS, ERROR_DEFINITIONS, FATAL_CODES, isSessionActivitySendArgs, isSessionTeamUpdateArgs, isSessionTimelineUpdateArgs,
  CAP_SESSION_TIMELINE_OVERVIEW, isSessionTimelineOverviewArgs, isSessionTimelineOverviewValue, type SessionTimelineOverviewItem,
  isSessionTimelineValue, parseDshTimelineLocateReply, platformCanonicalJson, type SessionActivitySendValue, type SessionTimelineUpdateArgs,
  type SessionTimelineValue, type TimelineAnnotation, type TimelineReport, type TimelineTarget, type TimelineTree,
  type DshTimelineBinding, type DshTimelineEvidence, type DshTimelineLocateBinding, type DshTimelineLocateReply, type DshTimelineSummary,
} from "@dsh-mobile/protocol";
import type { ActivityService, CaptureSubagent } from "./activity.ts";
import { configRpcId, configRunId, dispatchOwnerDigest } from "./dispatch-config.ts";
import { dispatchRpcId } from "./dispatch-observation.ts";
import { sha256Hex } from "./platform-http.ts";
import type { SessionControllerLike } from "./sessions.ts";
import type { TaskSessionLike } from "./task-cordis-host.ts";
import { snapshotTaskSession, traceTaskInput } from "./task-host-trace.ts";
import { verifiedTimelineChange, type WorkTimeline } from "./work-observation.ts";
import type { WorkspaceRegistryLike } from "./workspaces.ts";

export const collaborationMethods = ["session/timeline/get", CAP_SESSION_TIMELINE_OVERVIEW, "session/timeline/update", "session/team/get", "session/team/update", "session/activity/send"] as const;
const SAFE_UPSTREAM_CODE = /^[A-Za-z][A-Za-z0-9._-]{0,63}(?:\/[A-Za-z0-9._-]{1,63}){0,2}$/;
function safeUpstreamCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || Array.isArray(error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && SAFE_UPSTREAM_CODE.test(code) ? code : undefined;
}
function teamFailureError(
  operationId: string,
  requestedEnabled: boolean,
  observedEnabled: boolean | undefined,
  error: unknown,
  signal: AbortSignal,
): { error: BridgeError; reason: string; upstreamCode: string | undefined } {
  const upstreamCode = safeUpstreamCode(error);
  const stateApplied = observedEnabled === requestedEnabled;
  const aborted = signal.aborted || (error instanceof Error && error.name === "AbortError");
  const reason = stateApplied
    ? "state-applied-with-error"
    : aborted
      ? "request-aborted"
      : upstreamCode
        ? "host-rejected"
        : "host-error";
  const code = stateApplied || aborted
    ? "operation/unknown"
    : upstreamCode
      ? (Object.hasOwn(ERROR_DEFINITIONS, upstreamCode) && !FATAL_CODES.has(upstreamCode) ? upstreamCode : "control/operation-failed")
      : "operation/unknown";
  const details: Record<string, unknown> = {
    operationId,
    requestedEnabled,
    reason,
    ...(observedEnabled === undefined ? {} : { observedEnabled }),
    ...(upstreamCode === undefined ? {} : { upstreamCode }),
  };
  return { error: new BridgeError(code, undefined, details), reason, upstreamCode };
}
type Agent = { id: string; session: TaskSessionLike & { header: { origin?: string } }; status?: string };
type Report = TimelineReport & { policy?: string };
type View = Pick<SessionTimelineValue, "activeTreeId" | "trees" | "annotations" | "error"> & { reports: Report[] };
interface Timeline {
  available(session: Agent["session"]): boolean;
  stateOf(session: Agent["session"]): ReturnType<WorkTimeline["stateOf"]> & { view: View };
  edit(input: object): Promise<{ action: string; annotation?: TimelineAnnotation; dispatch?: boolean }>;
}
interface Teams {
  isEnabled(agent: Agent): boolean;
  setEnabled(agent: Agent, enabled: boolean, signal: AbortSignal): Promise<void>;
}
interface RequestScope {
  authorize(): void;
  archived(id: string): boolean;
  canRead?(sessionId: string): boolean;
  accountId: string;
  signal: AbortSignal;
  captureBlankTeamRead?: () => Promise<void>;
  captureSubagent?: CaptureSubagent;
  verifyTimelineBinding?: (binding: Record<string, unknown>) => void;
}

// The first policy entry is milliseconds. Later entries multiply the preceding interval.
function periods(reports: Report[]): number[] | undefined {
  const policy = reports.at(-1)?.policy;
  if (!policy || policy.length > 512) return;
  try {
    const factors: unknown = JSON.parse(policy);
    if (!Array.isArray(factors) || !factors.length || factors.length > 5) return;
    const result: number[] = [];
    for (const factor of factors) {
      if (typeof factor !== "number" || !(factor > 0 && factor <= 86400000)) return;
      const period = Math.round((result.at(-1) ?? 1) * factor);
      if (!Number.isSafeInteger(period) || period < 1) return;
      result.push(period);
    }
    return result;
  } catch { return; }
}

function projectTree({ id, title, description, createdAt, tasks }: TimelineTree): TimelineTree {
  return { id, title, description, createdAt, tasks: tasks.map(t => ({
    id: t.id, parent: t.parent, title: t.title, description: t.description, status: t.status,
    done: t.done, timeShare: t.timeShare, note: t.note, details: t.details, priority: t.priority,
    createdAt: t.createdAt, updatedAt: t.updatedAt,
  })) };
}
function projectNote({ id, text, target, createdAt, reply, control }: TimelineAnnotation): TimelineAnnotation {
  return { id, text, target, createdAt, reply: reply && { text: reply.text, createdAt: reply.createdAt },
    ...(control && { control: { action: control.action, delivery: control.delivery,
      outcome: control.outcome && { status: control.outcome.status, at: control.outcome.at } } }) };
}
function projectReport({ id, start, end, level, source, children, summary }: Report): TimelineReport {
  const { progress, uncertainties, userActions } = summary;
  return { id, start, end, level, source, children, summary: { progress, uncertainties, userActions } };
}

/** Keep whole trees so fitting a response never silently changes weighted progress. */
function snapshot(sessionId: string, view: View, budget: number, notification?: SessionTimelineValue["notification"]): SessionTimelineValue {
  const periodsMs = periods(view.reports);
  const result: SessionTimelineValue = { sessionId, enabled: true, activeTreeId: view.activeTreeId,
    error: view.error, trees: [], annotations: [], reports: [], ...(periodsMs && { periodsMs }), ...(notification && { notification }) };
  let space = budget - Buffer.byteLength(JSON.stringify(result)) - 32;
  if (space < 0) throw new BridgeError("transport/frame-too-large");
  function take<T>(item: T, list: T[]) {
    const bytes = Buffer.byteLength(JSON.stringify(item)) + 1;
    if (bytes > space) { result.truncated = true; return false; }
    list.push(item);
    space -= bytes;
    return true;
  }
  const active = view.trees.find(t => t.id === view.activeTreeId);
  if (active && !take(projectTree(active), result.trees)) throw new BridgeError("transport/frame-too-large");
  for (let i = view.annotations.length - 1; i >= 0; i--) {
    if (!take(projectNote(view.annotations[i]!), result.annotations)) break;
  }
  result.annotations.reverse();
  for (let i = view.reports.length - 1; i >= 0; i--) {
    if (result.reports.length >= 1024) { result.truncated = true; break; }
    if (!take(projectReport(view.reports[i]!), result.reports)) break;
  }
  result.reports.reverse();
  for (const tree of view.trees) if (tree !== active && !take(projectTree(tree), result.trees)) break;
  if (!isSessionTimelineValue(result)) throw new BridgeError("internal/upstream-error");
  return result;
}

function measureTimeline(sessionId: string, view: View, treeId: string) {
  const tree = view.trees.find(item => item.id === treeId);
  if (!tree) throw new BridgeError("timeline/not-found");
  if (!isSessionTimelineValue({ sessionId, enabled: true, activeTreeId: view.activeTreeId, error: view.error,
    trees: [tree], annotations: [], reports: [] })) throw new BridgeError("internal/upstream-error");
  const tasks = tree.tasks.filter(task => task.status !== "retired");
  const children = new Map<string | null, TimelineTree["tasks"]>();
  for (const task of tasks) {
    const siblings = children.get(task.parent);
    if (siblings) siblings.push(task);
    else children.set(task.parent, [task]);
  }
  const leaves = tasks.filter(task => !children.has(task.id));
  // RC1 measureAll gives a group's share to its children and caps unfinished groups below 100%.
  function measure(siblings: TimelineTree["tasks"]): { progress: number; done: boolean } {
    const largest = siblings.reduce((max, task) => Math.max(max, task.timeShare), 0);
    let total = 0, weighted = 0, done = true;
    for (const task of siblings) {
      const group = children.get(task.id);
      const child = group ? measure(group) : { done: task.status === "done", progress: task.status === "done" ? 1 : Math.min(0.9999, task.done[0] / task.done[1]) };
      const weight = task.timeShare / largest;
      weighted += weight * child.progress;
      total += weight;
      done &&= child.done;
    }
    return { done, progress: done ? 1 : Math.min(0.9999, weighted / total) };
  }
  const roots = children.get(null);
  const weightedProgress = roots ? Math.round(measure(roots).progress * 10000) : undefined;
  const status: DshTimelineSummary["status"] = leaves.some(task => task.status === "active") ? "active"
    : leaves.some(task => task.status === "blocked") ? "blocked"
      : leaves.some(task => task.status === "paused") ? "paused"
        : leaves.length > 0 && leaves.every(task => task.status === "done") ? "done" : "pending";
  return { tree, leaves, weightedProgress, status };
}

function dispatchChange(agent: Agent, binding: DshTimelineLocateBinding, state: ReturnType<WorkTimeline["stateOf"]>) {
  const { accountId, nodeId, botId, hostId, grantEpoch, requestId, sessionId } = binding;
  if (!requestId) return;
  const events = snapshotTaskSession(agent.session, sessionId);
  if (!events) return;
  // Both ordinary send paths persist the original request as a scoped RPC in the host inbox.
  const owner = dispatchOwnerDigest(accountId, nodeId, botId, hostId, "ordinary", grantEpoch);
  const configured = configRpcId(owner, "ordinary", requestId);
  const ordinary = dispatchRpcId(binding, requestId);
  const messages = events.filter(e => {
    if (e.type !== "user/message") return false;
    const rpc = (e.data.source as { rpcId?: unknown })?.rpcId;
    return rpc === configured || rpc === ordinary;
  });
  if (messages.length !== 1) return;
  const { source, content } = messages[0].data;
  const rpcId = (source as { rpcId: string }).rpcId;
  if (!Array.isArray(content) || typeof content[0]?.text !== "string") return;
  const trace = traceTaskInput(events, rpcId, sha256Hex(content[0].text), agent.session.inheritedEventCount);
  if (!trace.messageId || trace.insertSeq === undefined || (trace.status === "running" && agent.status !== "running")) return;
  const change = verifiedTimelineChange(agent.session, events, trace, state);
  if (!change || agent.session.seq !== events.length) return;
  const { treeId, observedAt, revision, completed, stage } = change;
  const evidence: DshTimelineEvidence = { requestId, runId: configRunId(rpcId, trace.messageId, trace.insertSeq),
    revision, completed, ...(stage && { stage }) };
  return { treeId, observedAt, evidence };
}

function timelineSummary(sessionId: string, view: View, taskId: string, attemptId: string, treeId: string,
  change?: ReturnType<typeof dispatchChange>): DshTimelineSummary {
  const { tree, leaves, weightedProgress, status } = measureTimeline(sessionId, view, treeId);
  const completedUnits = leaves.reduce((sum, task) => sum + Math.min(task.done[0], task.done[1]), 0);
  const totalUnits = leaves.reduce((sum, task) => sum + task.done[1], 0);
  const results = leaves.map(task => task.note || task.details).filter(Boolean).slice(-32);
  // RC1 allows fractional weights. The canonical data encoder only accepts safe integers as numbers.
  const projected = projectTree(tree);
  const snapshot = { sessionId, activeTreeId: view.activeTreeId, tree: { ...projected,
    tasks: projected.tasks.map(task => ({ ...task, timeShare: String(task.timeShare), done: task.done.map(String) })) } };
  return { schemaVersion: 1, taskId, attemptId, sessionId, treeId, title: tree.title, status,
    completedUnits, totalUnits, ...(weightedProgress === undefined ? {} : { weightedProgress }),
    activeItems: leaves.filter(task => task.status === "active").map(task => task.id),
    pendingItems: leaves.filter(task => task.status === "pending").map(task => task.id),
    pausedItems: leaves.filter(task => task.status === "paused").map(task => task.id),
    blockedItems: leaves.filter(task => task.status === "blocked").map(task => task.id),
    recentResults: results, observedAt: change?.observedAt ?? Date.now(), ...(change && { evidence: change.evidence }),
    snapshotDigest: createHash("sha256").update(platformCanonicalJson(snapshot)).digest("hex"), freshness: "fresh", truncated: false };
}

function promptText(target: TimelineTarget, note: TimelineAnnotation): string {
  const action = note.control?.action;
  const title = action ? (action === "pause" ? "请在安全节点暂停目标任务" : "请继续目标任务") : "请回复此条时间线讨论";
  return `${title}。请使用时间线工具保存回复。\n目标 ${JSON.stringify(target)}\n讨论 ID ${note.id}\n\n${note.text}`;
}

export class CollaborationService {
  private readonly controller: SessionControllerLike;
  private readonly get: (name: string) => unknown;
  private readonly activity: ActivityService;
  private readonly budget: number;
  private readonly log?: (level: "info" | "warn" | "error", message: string) => void;
  private readonly writes = new Map<string, { hash: string; value: Promise<unknown>; expires: number }>();
  constructor(
    controller: SessionControllerLike,
    get: (name: string) => unknown,
    activity: ActivityService,
    maxBytes = DEFAULT_LIMITS.maxFrameBytes,
    log?: (level: "info" | "warn" | "error", message: string) => void,
  ) {
    this.controller = controller;
    this.get = get;
    this.activity = activity;
    this.budget = Math.floor(maxBytes * 0.75);
    this.log = log;
  }

  supports(method: string): boolean {
    if (typeof this.controller?.list !== "function") return false;
    if (method === "session/activity/send") return this.activity.canSendSubagent;
    if (typeof this.controller.resolveAgent !== "function") return false;
    if (method === "session/team/get" || method === "session/team/update") {
      const teams = this.get("agentTeams") as Teams | undefined;
      return typeof teams?.isEnabled === "function" && (method.endsWith("/get") || typeof teams.setEnabled === "function");
    }
    if (method === CAP_SESSION_TIMELINE_OVERVIEW) {
      const sessions = this.get("sessions") as { get?: unknown } | undefined;
      return typeof sessions?.get === "function" && this.supports("session/timeline/get");
    }
    const timeline = this.get("timeline") as Timeline | undefined;
    return typeof timeline?.stateOf === "function" && typeof timeline.available === "function" && (method === "session/timeline/get" ||
      (method === "session/timeline/update" && typeof timeline.edit === "function" && typeof this.controller.prompt === "function"));
  }

  private async timelineView(sessionId: string, scope: RequestScope, input?: DshTimelineLocateBinding, treeId?: string) {
    const binding = input as Record<string, unknown> | undefined;
    const authorize = () => {
      scope.authorize();
      if (scope.archived(sessionId)) throw new BridgeError("session/not-found");
      if (!this.supports("session/timeline/get")) throw new BridgeError("capability/unavailable");
      if (binding !== undefined) {
        const registry = this.get("workspaceRegistry") as WorkspaceRegistryLike | undefined;
        if (!binding || binding.sessionId !== sessionId || (treeId !== undefined && binding.treeId !== treeId)
          || typeof binding.botId !== "string" || typeof binding.spaceId !== "string" || typeof binding.threadId !== "string"
          || typeof binding.workspaceId !== "string" || !Number.isSafeInteger(binding.bindingRevision)
          || registry?.resolveBySession?.(sessionId)?.id !== binding.workspaceId) throw new BridgeError("permission/denied");
        scope.verifyTimelineBinding?.(binding);
      }
    };
    authorize();
    const visible = await this.controller.list({}, AbortSignal.any([scope.signal, AbortSignal.timeout(5_000)]));
    authorize();
    if (!visible.items.some(item => item.sessionId === sessionId && item.origin !== "subagent" && item.blank !== true)) throw new BridgeError("session/not-found");
    const resolved = await this.controller.resolveAgent(sessionId);
    authorize();
    const agent = "agent" in resolved ? resolved.agent as Agent : undefined;
    if (agent?.session?.id !== sessionId) throw new BridgeError("session/not-found");
    const timeline = this.get("timeline") as Timeline | undefined;
    if (!timeline?.available?.(agent.session)) throw new BridgeError("capability/unavailable");
    const state = timeline.stateOf(agent.session);
    const change = input?.requestId && dispatchChange(agent, input, state);
    authorize();
    if (input?.requestId !== undefined && (!change || (treeId !== undefined && change.treeId !== treeId))) throw new BridgeError("timeline/not-found");
    return { view: state.view, change: change || undefined };
  }

  async readTimelineSummary(args: { sessionId: string; taskId: string; attemptId: string; treeId: string; binding?: DshTimelineBinding }, scope: RequestScope): Promise<DshTimelineSummary> {
    const { sessionId, taskId, attemptId, treeId } = args;
    const { view, change } = await this.timelineView(sessionId, scope, args.binding, treeId);
    const result = timelineSummary(sessionId, view, taskId, attemptId, treeId, change);
    scope.authorize();
    return result;
  }

  async locateTimeline(args: { sessionId: string; binding: DshTimelineLocateBinding }, scope: RequestScope): Promise<DshTimelineLocateReply> {
    const { sessionId, binding } = args;
    const { view, change } = await this.timelineView(sessionId, scope, binding);
    if (change) return { schemaVersion: 1, sessionId, activeTreeId: change.treeId, treeIds: [change.treeId], evidence: change.evidence };
    const seen = new Set<string>();
    const treeIds: string[] = [];
    for (const tree of Array.isArray(view.trees) ? view.trees : []) {
      if (typeof tree?.id === "string" && /^[\w.:@+-]{1,256}$/u.test(tree.id) && !seen.has(tree.id)) {
        seen.add(tree.id);
        treeIds.push(tree.id);
        if (treeIds.length >= 128) break;
      }
    }
    const activeTreeId = typeof view.activeTreeId === "string" && seen.has(view.activeTreeId) ? view.activeTreeId : null;
    const reply = parseDshTimelineLocateReply({ schemaVersion: 1, sessionId, activeTreeId, treeIds });
    if (!reply) throw new BridgeError("internal/upstream-error");
    scope.authorize();
    return reply;
  }

  // Keep only small admission receipts. A replay reads current team/timeline state, never an old snapshot.
  private async once<T extends SessionActivitySendValue | SessionTimelineValue["notification"] | void>(
    accountId: string, method: string, args: { operationId: string }, dispatch: () => Promise<T>,
  ): Promise<T> {
    const key = JSON.stringify([accountId, args.operationId]);
    const hash = createHash("sha256").update(platformCanonicalJson([method, args])).digest("hex");
    for (const [k, s] of this.writes) if (s.expires < Date.now()) this.writes.delete(k);
    const prior = this.writes.get(key);
    if (prior) {
      if (prior.hash !== hash) throw new BridgeError("session/request-id-conflict");
      return await prior.value as T;
    }
    if (this.writes.size >= 2000) throw new BridgeError("transport/rate-limited");
    const entry = { hash, value: dispatch(), expires: Infinity };
    this.writes.set(key, entry);
    try { return await entry.value; }
    finally { entry.expires = Date.now() + 60_000; }
  }

  /** Never resolveAgent here. A home read must not resume a cold session. */
  private async overview(args: Record<string, unknown>, scope: RequestScope) {
    if (!isSessionTimelineOverviewArgs(args)) throw new BridgeError("protocol/args-invalid");
    scope.authorize();
    if (!this.supports(CAP_SESSION_TIMELINE_OVERVIEW)) throw new BridgeError("protocol/unsupported-capability");
    const visible = await this.controller.list({}, AbortSignal.any([scope.signal, AbortSignal.timeout(5_000)]));
    scope.authorize();
    const sessions = this.get("sessions") as { get(id: string): Agent["session"] | undefined };
    const timeline = this.get("timeline") as Timeline;
    const items: SessionTimelineOverviewItem[] = [];
    let remaining = this.budget - 64;
    for (const sessionId of args.sessionIds) {
      const row = visible.items.find(item => item.sessionId === sessionId);
      if (!row || row.blank === true || row.origin === "subagent" || scope.archived(sessionId) || scope.canRead?.(sessionId) !== true) continue;
      const session = sessions.get(sessionId);
      if (session?.id !== sessionId || session.header?.origin === "subagent" || !timeline.available(session)) continue;
      const { view } = timeline.stateOf(session);
      const treeId = view.activeTreeId;
      if (!treeId || view.error !== null) continue;
      const { leaves, weightedProgress, status } = measureTimeline(sessionId, view, treeId);
      if (status === "done" || weightedProgress === undefined || (status === "active" && row.running !== true)) continue;
      const step = leaves.find(task => task.status === status)?.title;
      if (!step) continue;
      const item = { sessionId, treeId, status, step, progressBps: weightedProgress,
        completed: leaves.filter(task => task.status === "done").length, total: leaves.length };
      remaining -= Buffer.byteLength(JSON.stringify(item)) + 1;
      if (remaining < 0) break;
      items.push(item);
    }
    scope.authorize();
    if (!isSessionTimelineOverviewValue({ items }, args.sessionIds)) throw new BridgeError("internal/upstream-error");
    return { items };
  }

  async request(method: string, args: Record<string, unknown>, scope: RequestScope) {
    if (method === CAP_SESSION_TIMELINE_OVERVIEW) return this.overview(args, scope);
    const { sessionId } = args;
    if (typeof sessionId !== "string" || !sessionId.trim() || sessionId.length > 256 ||
      (method.endsWith("/get") && Object.keys(args).length !== 1) ||
      (method === "session/team/update" && !isSessionTeamUpdateArgs(args)) ||
      (method === "session/timeline/update" && !isSessionTimelineUpdateArgs(args)) ||
      (method === "session/activity/send" && !isSessionActivitySendArgs(args))) throw new BridgeError("protocol/args-invalid");
    const authorize = () => {
      scope.authorize();
      if (scope.archived(sessionId)) throw new BridgeError("session/not-found");
      if (!this.supports(method)) throw new BridgeError("protocol/unsupported-capability");
    };
    authorize();
    try {
      const visible = await this.controller.list({}, AbortSignal.any([scope.signal, AbortSignal.timeout(5_000)]));
      authorize();
      const row = visible.items.find(item => item.sessionId === sessionId);
      const isTeam = method === "session/team/get" || method === "session/team/update";
      if (!row || row.origin === "subagent") throw new BridgeError("session/not-found");
      // RC1 keeps a newly created root blank through team/mode, until its first turn/start.
      const blank = row.blank === true;
      if (blank && (!isTeam || row.origin !== undefined)) throw new BridgeError("session/not-found");
      if (blank && method === "session/team/get") {
        if (!scope.captureBlankTeamRead) throw new BridgeError("permission/denied");
        await scope.captureBlankTeamRead();
        authorize();
      }
      if (method === "session/activity/send" && isSessionActivitySendArgs(args)) {
        const check = () => {
          authorize();
          if (scope.archived(args.childSessionId)) throw new BridgeError("activity/not-owned");
        };
        check();
        return await this.once(scope.accountId, method, args, () =>
          this.activity.sendSubagent(args, check, id => !scope.archived(id), scope.signal, scope.captureSubagent));
      }
      const resolved = await this.controller.resolveAgent(sessionId);
      authorize();
      const agent = "agent" in resolved ? resolved.agent as Agent : undefined;
      if (agent?.session?.id !== sessionId) throw new BridgeError("session/not-found");
      if (isTeam) {
        // resolveAgent may resume a cold session. Only its exact live root can own this setting.
        const checkRoot = () => {
          if (!blank) return;
          const agents = this.get("agents") as { get(id: string): unknown } | undefined;
          const sessions = this.get("sessions") as { get(id: string): unknown } | undefined;
          const subagents = this.get("subagents") as { rootOf(agent: Agent): Agent } | undefined;
          if (agent.id !== sessionId || agents?.get(sessionId) !== agent || sessions?.get(sessionId) !== agent.session ||
            agent.session.header.origin !== undefined || subagents?.rootOf(agent) !== agent) throw new BridgeError("session/not-found");
        };
        checkRoot();
        const team = this.get("agentTeams") as Teams;
        if (method === "session/team/update" && isSessionTeamUpdateArgs(args)) {
          await this.once(scope.accountId, method, args, async () => {
            try { await team.setEnabled(agent, args.enabled, scope.signal); }
            catch (error) {
              authorize();
              checkRoot();
              let observedEnabled: boolean | undefined;
              try {
                const current = team.isEnabled(agent);
                if (typeof current === "boolean") observedEnabled = current;
              } catch { /* Readback failure is recorded by omitting observedEnabled. */ }
              const mapped = teamFailureError(args.operationId, args.enabled, observedEnabled, error, scope.signal);
              this.log?.(
                "warn",
                `session/team/update failed session=${sessionId.slice(-8)} requested=${args.enabled} observed=${observedEnabled ?? "unknown"} code=${mapped.error.code} reason=${mapped.reason}${mapped.upstreamCode ? ` upstreamCode=${mapped.upstreamCode}` : ""}`,
              );
              throw mapped.error;
            }
          });
          authorize();
          checkRoot();
        }
        const enabled = team.isEnabled(agent);
        if (typeof enabled !== "boolean") {
          this.log?.("warn", `${method} returned non-boolean readback session=${sessionId.slice(-8)}`);
          throw new BridgeError("control/operation-failed", undefined, {
            reason: "invalid-readback",
            ...(method === "session/team/update" && isSessionTeamUpdateArgs(args) ? { requestedEnabled: args.enabled } : {}),
          });
        }
        if (method === "session/team/update" && isSessionTeamUpdateArgs(args) && enabled !== args.enabled) {
          this.log?.("warn", `session/team/update readback mismatch session=${sessionId.slice(-8)} requested=${args.enabled} observed=${enabled}`);
        }
        return { sessionId, enabled };
      }
      const timeline = this.get("timeline") as Timeline | undefined;
      if (!timeline?.available?.(agent.session)) {
        if (method === "session/timeline/get") return { sessionId, enabled: false, activeTreeId: null,
          trees: [], reports: [], annotations: [], error: null } satisfies SessionTimelineValue;
        throw new BridgeError("protocol/unsupported-capability");
      }
      if (method === "session/timeline/get") return snapshot(sessionId, timeline.stateOf(agent.session).view, this.budget);
      if (method !== "session/timeline/update" || !isSessionTimelineUpdateArgs(args)) throw new BridgeError("protocol/unknown-method");
      try {
        const notification = await this.once(scope.accountId, method, args, () => this.edit(timeline, agent, args, authorize, scope.signal));
        authorize();
        return snapshot(sessionId, timeline.stateOf(agent.session).view, this.budget, notification);
      } catch (error) {
        if (error instanceof BridgeError && error.code === "session/request-id-conflict") throw error;
        throw new BridgeError("operation/unknown", undefined, { operationId: args.operationId });
      }
    } catch (error) {
      if (error instanceof BridgeError) throw error;
      const upstreamCode = safeUpstreamCode(error);
      this.log?.(
        "warn",
        `${method} upstream error session=${sessionId.slice(-8)}${upstreamCode ? ` upstreamCode=${upstreamCode}` : ""}`,
      );
      throw new BridgeError("internal/upstream-error", undefined, upstreamCode === undefined ? undefined : { upstreamCode });
    }
  }

  private async edit(service: Timeline, agent: Agent, args: SessionTimelineUpdateArgs, authorize: () => void, signal: AbortSignal): Promise<SessionTimelineValue["notification"]> {
    const { sessionId, operationId: id, action } = args;
    if (action === "priority") {
      const result = await service.edit({ sessionId, action, tree: args.tree, task: args.task, priority: args.priority });
      if (result.action !== action) throw new BridgeError("operation/unknown");
      return;
    }
    const { target, text } = args;
    const existing = service.stateOf(agent.session).view.annotations.find(note => note.id === id);
    if (existing) {
      if (existing.text !== text.trim() || platformCanonicalJson(existing.target) !== platformCanonicalJson(target) ||
        existing.control?.action !== (action === "control" ? args.intent : undefined)) throw new BridgeError("session/request-id-conflict");
      return existing.reply || existing.control?.delivery === "accepted" ? "accepted" : "unknown";
    }
    const response = await service.edit({ sessionId, action, id, target, text, ...(action === "control" && { intent: args.intent }) });
    authorize();
    const note = response.annotation;
    if (response.action !== action || !note) throw new BridgeError("operation/unknown");
    if (action === "control" && !response.dispatch) return;
    if (note.id !== id) throw new BridgeError("operation/unknown");
    if (note.reply) return "accepted";
    let delivery: "accepted" | "unknown" = "unknown";
    try {
      const result = await this.controller.prompt({ sessionId, requestId: id, mode: agent.status === "running" ? "steer" : "queue",
        content: [{ type: "text", text: promptText(target, note) }] }, AbortSignal.any([signal, AbortSignal.timeout(60_000)]));
      if (result.accepted === true) delivery = "accepted";
    } catch { /* The annotation has been saved. Admission is independent. */ }
    authorize();
    if (action === "control") await service.edit({ sessionId, action: "delivery", id, delivery });
    return delivery;
  }
}
