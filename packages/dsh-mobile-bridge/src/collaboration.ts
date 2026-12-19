import { createHash } from "node:crypto";
import {
  BridgeError, DEFAULT_LIMITS, isSessionActivitySendArgs, isSessionTeamUpdateArgs, isSessionTimelineUpdateArgs,
  isSessionTimelineValue, platformCanonicalJson, type SessionActivitySendValue, type SessionTimelineUpdateArgs,
  type SessionTimelineValue, type TimelineAnnotation, type TimelineReport, type TimelineTarget, type TimelineTree,
} from "@dsh-mobile/protocol";
import type { ActivityService } from "./activity.ts";
import type { SessionControllerLike } from "./sessions.ts";

export const collaborationMethods = ["session/timeline/get", "session/timeline/update", "session/team/get", "session/team/update", "session/activity/send"] as const;
type Agent = { session: { id: string }; status?: string };
type Report = TimelineReport & { policy?: string };
type View = Pick<SessionTimelineValue, "activeTreeId" | "trees" | "annotations" | "error"> & { reports: Report[] };
interface Timeline {
  available(session: Agent["session"]): boolean;
  stateOf(session: Agent["session"]): { view: View };
  edit(input: object): Promise<{ action: string; annotation?: TimelineAnnotation; dispatch?: boolean }>;
}
interface Teams {
  isEnabled(agent: Agent): boolean;
  setEnabled(agent: Agent, enabled: boolean, signal: AbortSignal): Promise<void>;
}
interface RequestScope {
  authorize(): void;
  archived(id: string): boolean;
  accountId: string;
  signal: AbortSignal;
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
  private readonly writes = new Map<string, { hash: string; value: Promise<unknown>; expires: number }>();
  constructor(controller: SessionControllerLike, get: (name: string) => unknown, activity: ActivityService, maxBytes = DEFAULT_LIMITS.maxFrameBytes) {
    this.controller = controller;
    this.get = get;
    this.activity = activity;
    this.budget = Math.floor(maxBytes * 0.75);
  }

  supports(method: string): boolean {
    if (typeof this.controller?.list !== "function") return false;
    if (method === "session/activity/send") return this.activity.canSendSubagent;
    if (typeof this.controller.resolveAgent !== "function") return false;
    if (method === "session/team/get" || method === "session/team/update") {
      const teams = this.get("agentTeams") as Teams | undefined;
      return typeof teams?.isEnabled === "function" && (method.endsWith("/get") || typeof teams.setEnabled === "function");
    }
    const timeline = this.get("timeline") as Timeline | undefined;
    return typeof timeline?.stateOf === "function" && typeof timeline.available === "function" && (method === "session/timeline/get" ||
      (method === "session/timeline/update" && typeof timeline.edit === "function" && typeof this.controller.prompt === "function"));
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

  async request(method: string, args: Record<string, unknown>, scope: RequestScope) {
    const { sessionId } = args;
    if (typeof sessionId !== "string" || !sessionId.trim() || sessionId.length > 256 ||
      (method.endsWith("/get") && Object.keys(args).length !== 1) ||
      (method === "session/team/update" && !isSessionTeamUpdateArgs(args)) ||
      (method === "session/timeline/update" && !isSessionTimelineUpdateArgs(args)) ||
      (method === "session/activity/send" && !isSessionActivitySendArgs(args))) throw new BridgeError("protocol/args-invalid");
    const authorize = () => {
      scope.authorize();
      if (scope.archived(sessionId)) throw new BridgeError("session/not-found");
    };
    authorize();
    try {
      const visible = await this.controller.list({}, AbortSignal.any([scope.signal, AbortSignal.timeout(5_000)]));
      authorize();
      if (!visible.items.some(item => item.sessionId === sessionId && item.origin !== "subagent")) throw new BridgeError("session/not-found");
      if (method === "session/activity/send" && isSessionActivitySendArgs(args)) {
        const check = () => {
          authorize();
          if (scope.archived(args.childSessionId)) throw new BridgeError("activity/not-owned");
        };
        check();
        return await this.once(scope.accountId, method, args, () =>
          this.activity.sendSubagent(args, check, id => !scope.archived(id), scope.signal));
      }
      const resolved = await this.controller.resolveAgent(sessionId);
      authorize();
      const agent = "agent" in resolved ? resolved.agent as Agent : undefined;
      if (agent?.session?.id !== sessionId) throw new BridgeError("session/not-found");
      if (method === "session/team/get" || method === "session/team/update") {
        const team = this.get("agentTeams") as Teams;
        if (method === "session/team/update" && isSessionTeamUpdateArgs(args)) {
          await this.once(scope.accountId, method, args, async () => {
            try { await team.setEnabled(agent, args.enabled, scope.signal); }
            catch { throw new BridgeError("operation/unknown", undefined, { operationId: args.operationId }); }
          });
          authorize();
        }
        const enabled = team.isEnabled(agent);
        if (typeof enabled !== "boolean") throw new BridgeError("control/operation-failed");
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
      throw new BridgeError("internal/upstream-error");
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
