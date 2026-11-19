/** Adapter for the optional local ctx.goals service, using exact live Agents and CAS refs. */
import { BridgeError, parseSessionGoalUpdateArgs, type GoalRef, type GoalView, type SessionGoalUpdateArgs, type SessionGoalValue } from "@dsh-mobile/protocol";

interface GoalHostService {
  get?(agent: unknown): unknown;
  edit?(agent: unknown, ref: GoalRef, request: { objective?: string; maxGoalRounds?: number }): unknown;
  pause?(agent: unknown, ref: GoalRef): unknown;
  resume?(agent: unknown, ref: GoalRef): unknown;
  clear?(agent: unknown, ref: GoalRef): unknown;
}
interface GoalContext { get(name: string): unknown }
interface GoalController { resolveAgent(sessionId: string): Promise<unknown> }
type Row = Record<string, unknown>;
const row = (value: unknown): Row | undefined => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : undefined;
const positive = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const nonempty = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

function refOf(value: unknown): GoalRef {
  const ref = row(value);
  if (!ref || !nonempty(ref.id) || !positive(ref.revision)) throw new BridgeError("goal/operation-failed");
  return { id: ref.id, revision: ref.revision };
}
/** No guessed activation, projection flattening, or unavailable-as-absence conversion. */
function viewOf(value: unknown): GoalView {
  const view = row(value), ref = refOf(value);
  if (!view || !nonempty(view.objective) || !["active", "paused", "blocked", "complete"].includes(String(view.phase)) ||
      !positive(view.maxGoalRounds) || !count(view.roundsStarted) || !count(view.createdAt) || !count(view.updatedAt) ||
      !["armed", "disarmed"].includes(String(view.activation))) throw new BridgeError("goal/operation-failed");
  const reason = row(view.blockedReason);
  if (view.phase === "blocked" && (!reason || !nonempty(reason.code) || !nonempty(reason.message))) throw new BridgeError("goal/operation-failed");
  return { ...ref, objective: view.objective, phase: view.phase as GoalView["phase"], maxGoalRounds: view.maxGoalRounds,
    roundsStarted: view.roundsStarted, createdAt: view.createdAt, updatedAt: view.updatedAt,
    activation: view.activation as GoalView["activation"],
    ...(view.phase === "blocked" ? { blockedReason: { code: reason!.code as string, message: reason!.message as string } } : {}) };
}

export function mapGoalError(error: unknown): BridgeError {
  if (error instanceof BridgeError) return error;
  const code = row(error)?.code;
  const mapped: Record<string, string> = {
    GOAL_AGENT_NOT_LIVE: "goal/unavailable", GOAL_NOT_FOUND: "goal/not-found", GOAL_STALE_REVISION: "goal/stale-revision",
    GOAL_INVALID_TRANSITION: "goal/invalid-transition", GOAL_INVALID_OBJECTIVE: "goal/invalid-params",
    GOAL_INVALID_MAX_ROUNDS: "goal/invalid-params", GOAL_INVALID_EDIT: "goal/invalid-params",
  };
  return new BridgeError(typeof code === "string" && Object.hasOwn(mapped, code) ? mapped[code]! : "goal/operation-failed");
}

export class GoalService {
  private readonly ctx: GoalContext;
  private readonly controller: GoalController;
  constructor(ctx: GoalContext, controller: GoalController) { this.ctx = ctx; this.controller = controller; }
  private host(): GoalHostService | undefined {
    try { return this.ctx.get("goals") as GoalHostService | undefined; } catch { return undefined; }
  }
  get readAvailable(): boolean { return typeof this.host()?.get === "function" && typeof this.controller?.resolveAgent === "function"; }
  get updateAvailable(): boolean {
    const service = this.host();
    return this.readAvailable && [service?.edit, service?.pause, service?.resume, service?.clear].every(method => typeof method === "function");
  }
  private async agent(sessionId: string): Promise<unknown> {
    const resolved = row(await this.controller.resolveAgent(sessionId));
    if (row(resolved?.error)?.code === "session/not-found") throw new BridgeError("session/not-found");
    const agent = row(resolved?.agent);
    if (!agent || agent.session === undefined) throw new BridgeError("goal/unavailable");
    return agent;
  }
  async get(request: { sessionId: string }): Promise<SessionGoalValue> {
    if (!this.readAvailable) throw new BridgeError("goal/unavailable");
    try {
      const value = await this.host()!.get!(await this.agent(request.sessionId));
      return { goal: value === undefined ? null : viewOf(value) };
    } catch (error) { throw mapGoalError(error); }
  }
  async update(input: SessionGoalUpdateArgs, authorize?: () => void): Promise<SessionGoalValue> {
    const { sessionId, ref, action } = parseSessionGoalUpdateArgs(input);
    if (!this.updateAvailable) throw new BridgeError("goal/unavailable");
    try {
      const agent = await this.agent(sessionId), service = this.host()!;
      authorize?.();
      if (action.kind === "clear") return { goal: null, cleared: refOf(await service.clear!(agent, ref)) };
      if (action.kind === "edit") {
        const { kind: _kind, ...patch } = action;
        return { goal: viewOf(await service.edit!(agent, ref, patch)) };
      }
      return { goal: viewOf(await service[action.kind]!(agent, ref)) };
    } catch (error) { throw mapGoalError(error); }
  }
}
