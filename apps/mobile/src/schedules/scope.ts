/** Live connection ownership for schedule reads, edits and confirmations. */
import type { AppClient } from "../contracts/client.ts";
import type { AppStore } from "../store/store.ts";

export interface ScheduleScope { key: string; client: AppClient }

export function readScheduleScope(state: AppStore): ScheduleScope | null {
  const host = state.hosts.find(row => row.binding.hostId === state.currentHostId);
  const route = state.routes[state.routes.length - 1];
  if (state.phase.kind !== "ready" || !state.currentHostId || !host || host.revoked || route?.name !== "schedules") return null;
  return { client: state.deps.client, key: JSON.stringify([
    state.currentHostId, host.binding.bindingId, state.phase.generation,
    state.phase.hostBootId, state.activeSessionId,
  ]) };
}

export function sameScheduleScope(left: ScheduleScope | null, right: ScheduleScope | null): boolean {
  return left === right || left !== null && right !== null && left.key === right.key && left.client === right.client;
}
