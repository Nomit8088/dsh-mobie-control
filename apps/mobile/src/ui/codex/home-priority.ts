import type { PendingItem } from "@dsh-mobile/protocol";
import type { WorkspaceSessionInput } from "./home-workspace-tree.ts";

/** Preserve host order for ties. Deadlines are compared to each other, never to the phone clock. */
export function homePending(items: readonly PendingItem[], showAll: boolean) {
  const approvals = items.filter(item => item.kind === "approval").length;
  const questions = items.length - approvals;
  const sorted = [...items].sort((a, b) => Number(b.answerable) - Number(a.answerable)
    || (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity));
  const collapsible = sorted.length > 3;
  return {
    collapsible,
    summary: [approvals && `${approvals} 项审批`, questions && `${questions} 个问题`].filter(Boolean).join(" · "),
    visible: collapsible && !showAll ? sorted.slice(0, 1) : sorted,
  };
}

function updatedTime(row: WorkspaceSessionInput): number {
  const timestamp = typeof row.updatedAt === "string" ? Date.parse(row.updatedAt) : row.updatedAt;
  return timestamp !== undefined && Number.isFinite(timestamp) ? timestamp : -Infinity;
}

/** A local viewing order only. Pins always follow the host, as do missing or tied timestamps. */
export function homeSessionOrder<T extends WorkspaceSessionInput>(rows: readonly T[] | null, byUpdate: boolean) {
  if (!byUpdate || !rows) return rows;
  return [...rows].sort((a, b) => {
    if (a.pinned || b.pinned) return Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
    return updatedTime(b) - updatedTime(a);
  });
}
