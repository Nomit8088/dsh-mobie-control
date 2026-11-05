import { randomUUID } from "node:crypto";
import { BridgeError } from "@dsh-mobile/protocol";

/** Structural SDK shapes verified against DSH 0.2.1-rc.2 runtime-types/tool declarations. */
export interface HostMessage {
  id: string;
  role: "user";
  source: { kind: string; form?: string; summary?: string };
  content: readonly { type: "text"; text: string }[];
}
export interface HostAgent {
  readonly id: string;
  readonly session: { readonly id: string; requestHeader?(): { config?: { provider?: string; model?: string } } | undefined };
  readonly options?: { provider?: string; model?: string };
  readonly ctx: { get(name: string): unknown };
  steer(message: HostMessage): void;
  inject(message: HostMessage): void;
}
export interface TrustedOwner {
  ownerId: string;
  originInputId: string;
  ownerEpoch: number;
  hostBootId: string;
  sessionId: string;
  agentId: string;
}
export interface OwnedDeviceTask {
  taskId: string;
  generation: number;
  deviceId: string;
  connectionId: string;
  state: string;
  deadlineAt: number;
  pending: boolean;
}
export interface OwnerState {
  readonly agent: HostAgent;
  readonly owner: TrustedOwner;
  valid: boolean;
  task?: OwnedDeviceTask;
}
const SOURCE = "dsh-mobile-control";
export const isHumanInput = (message: { id?: unknown; source?: { kind?: unknown } }): boolean =>
  typeof message.id === "string" && message.id.length > 0 && message.source?.kind === "user";

/** Agent object identity, not session-id equality, owns each logical user goal. */
export class DeviceTaskOwners {
  private readonly owners = new Map<HostAgent, OwnerState>();
  private readonly epochs = new WeakMap<HostAgent, number>();
  private readonly deliveries = new Map<string, OwnerState>();
  private readonly latestHuman = new WeakMap<HostAgent, string>();
  private readonly hostBootId: string;
  private readonly terminate: (state: OwnerState, reason: string) => void;
  private readonly now: () => number;
  constructor(hostBootId: string, terminate: (state: OwnerState, reason: string) => void, now = Date.now) {
    this.hostBootId = hostBootId; this.terminate = terminate; this.now = now;
  }

  /** Called synchronously when a new ordinary input enters the trusted SDK inbox. */
  onInput(agent: HostAgent, message: { id?: unknown; source?: { kind?: unknown } }): void {
    if (isHumanInput(message)) {
      this.latestHuman.set(agent, message.id as string);
      this.end(agent, "new_user_goal");
    }
  }

  /** Only admitted pre-step messages can establish the origin; tool arguments cannot. */
  admit(agent: HostAgent, messages: readonly HostMessage[]): OwnerState | undefined {
    if (!this.supports(agent)) return undefined;
    const humans = messages.filter(isHumanInput);
    const latest = humans.at(-1);
    if (latest !== undefined) {
      if (this.latestHuman.has(agent) && this.latestHuman.get(agent) !== latest.id) return undefined;
      this.latestHuman.set(agent, latest.id);
      const existing = this.owners.get(agent);
      if (existing?.valid && existing.owner.originInputId === latest.id) return existing;
      this.end(agent, "new_user_goal");
      const epoch = (this.epochs.get(agent) ?? 0) + 1;
      this.epochs.set(agent, epoch);
      const state: OwnerState = {
        agent,
        owner: { ownerId: "owner:" + randomUUID(), originInputId: latest.id, ownerEpoch: epoch, hostBootId: this.hostBootId, sessionId: agent.session.id, agentId: agent.id },
        valid: true,
      };
      this.owners.set(agent, state);
      return state;
    }
    const state = this.owners.get(agent);
    return state?.valid ? state : undefined;
  }

  filterMessages(agent: HostAgent, messages: readonly HostMessage[]): HostMessage[] {
    return messages.filter((message) => {
      if (message.source.kind !== SOURCE) return true;
      const owner = this.deliveries.get(message.id);
      this.deliveries.delete(message.id);
      return owner !== undefined && owner.agent === agent && this.isCurrent(owner);
    });
  }

  supports(agent: HostAgent | undefined): agent is HostAgent {
    return agent !== undefined && typeof agent.id === "string" && agent.id.length > 0 &&
      typeof agent.session?.id === "string" && agent.session.id.length > 0 && typeof agent.ctx?.get === "function" &&
      typeof agent.steer === "function" && typeof agent.inject === "function";
  }

  require(agent: HostAgent | undefined): OwnerState {
    if (!this.supports(agent)) throw new BridgeError("device/owner-unavailable", "DSH trusted agent context is unavailable; only device discovery is permitted");
    const state = this.owners.get(agent);
    if (!state?.valid) throw new BridgeError("device/owner-unavailable", "No admitted user goal owns this device task");
    if (state.task !== undefined && state.task.deadlineAt <= this.now()) {
      this.end(agent, "expired");
      throw new BridgeError("device/permission-expired");
    }
    return state;
  }

  current(agent: HostAgent): OwnerState | undefined { return this.owners.get(agent); }
  all(): readonly OwnerState[] { return [...this.owners.values()]; }

  turnStopping(agent: HostAgent): void {
    const state = this.owners.get(agent);
    if (!state?.valid) return;
    // A model turn is an execution fragment, not the logical task lifetime.
    if (state.task?.pending && state.task.deadlineAt > this.now()) return;
    this.end(agent, "completed");
  }

  /** Check state after every await, including the continuation RPC, before waking. */
  isCurrent(state: OwnerState): boolean {
    return state.valid && this.owners.get(state.agent) === state && (state.task === undefined || state.task.deadlineAt > this.now());
  }

  clearDeliveries(state: OwnerState): void {
    for (const [id, owner] of this.deliveries) if (owner === state) this.deliveries.delete(id);
  }

  wake(state: OwnerState, summary: string): boolean {
    if (!this.isCurrent(state)) return false;
    const message: HostMessage = { id: "mobile-context:" + randomUUID(), role: "user", source: { kind: SOURCE, form: "notice", summary: "手机任务授权或操作状态已更新" }, content: [{ type: "text", text: summary }] };
    this.deliveries.set(message.id, state);
    state.agent.steer(message);
    return true;
  }

  end(agent: HostAgent, reason: string): void {
    const state = this.owners.get(agent);
    if (!state) return;
    state.valid = false; // invalidate synchronously, before asynchronous close/late decisions
    this.owners.delete(agent);
    for (const [id, owner] of this.deliveries) if (owner === state) this.deliveries.delete(id);
    this.terminate(state, reason);
  }
  disconnect(connectionId: string): void {
    for (const state of [...this.owners.values()]) if (state.task?.connectionId === connectionId) this.end(state.agent, "connection_lost");
  }
  expire(): void {
    for (const state of [...this.owners.values()]) if (state.task && state.task.deadlineAt <= this.now()) this.end(state.agent, "expired");
  }
  dispose(): void { for (const state of [...this.owners.values()]) this.end(state.agent, "host_disposed"); }
}
