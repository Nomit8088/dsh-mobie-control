import type { PlatformWorkspace } from "../../store/platform-business/types.ts";
import type { RecentPlatformHost } from "../../store/platform-recent.ts";

export type WorkspaceFilter = "全部" | "最近" | "进行中";
export interface WorkspaceChoice extends PlatformWorkspace {
  hostId: string;
  computer: string;
  duplicate: boolean;
}

function choices(hostId: string, computer: string, rows: readonly PlatformWorkspace[]): WorkspaceChoice[] {
  const titles = new Set<string>(), duplicates = new Set<string>();
  for (const { title } of rows) {
    if (titles.has(title)) duplicates.add(title);
    titles.add(title);
  }
  return rows.map(row => ({ ...row, hostId, computer, duplicate: duplicates.has(row.title) }));
}

/** Other computers come only from the parent's currently authorized subset of the encrypted cache. */
export function workspaceChoices(hostId: string, computer: string, rows: readonly PlatformWorkspace[],
  recentHosts: readonly RecentPlatformHost[], filter: WorkspaceFilter, query: string): WorkspaceChoice[] {
  const local = choices(hostId, computer, rows);
  const term = query.trim().toLocaleLowerCase();
  const matches = (item: WorkspaceChoice) => !term || item.title.toLocaleLowerCase().includes(term) || item.computer.toLocaleLowerCase().includes(term);
  if (filter !== "最近") return local.filter(item => matches(item) && (filter === "全部" || (item.runningCount !== undefined && item.runningCount > 0)));

  const recent = recentHosts.flatMap(host => {
    const registry = host.hostId === hostId ? local : choices(host.hostId, host.displayName, host.workspaces ?? []);
    const used = new Map<string, number>();
    for (const item of host.recentWorkspaces ?? []) used.set(item.workspaceId, Math.max(used.get(item.workspaceId) ?? 0, item.selectedAt));
    for (const item of host.sessions) {
      if (item.workspaceId) used.set(item.workspaceId, Math.max(used.get(item.workspaceId) ?? 0, item.openedAt));
    }
    return registry.flatMap(row => {
      const at = used.get(row.workspaceId);
      return at === undefined || !matches(row) ? [] : [{ row, at }];
    });
  });
  return recent.sort((a, b) => b.at - a.at).map(item => item.row);
}
