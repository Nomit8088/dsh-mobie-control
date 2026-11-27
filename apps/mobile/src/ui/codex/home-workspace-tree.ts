export interface WorkspaceSessionInput {
  sessionId: string;
  title?: string | undefined;
  workspaceId?: string | undefined;
  archived?: boolean | undefined;
  pinned?: boolean | undefined;
  running?: boolean | undefined;
  updatedAt?: string | number | undefined;
}

export interface WorkspaceDescriptor {
  workspaceId: string;
  title?: string | undefined;
  sessionCount?: number | undefined;
}

export type WorkspaceGroupKind = "pinned" | "workspace" | "unassigned";

export interface WorkspaceGroup<T extends WorkspaceSessionInput = WorkspaceSessionInput> {
  id: string;
  kind: WorkspaceGroupKind;
  workspaceId: string | null;
  title: string;
  sessions: T[];
  sessionCount: number;
  pendingCount: number;
  runningCount: number;
  latestUpdatedAt: string | number | undefined;
}

export type WorkspaceTreeItem<T extends WorkspaceSessionInput = WorkspaceSessionInput> =
  | {
    kind: "group";
    key: string;
    group: WorkspaceGroup<T>;
    expanded: boolean;
  }
  | {
    kind: "session";
    key: string;
    groupId: string;
    session: T;
    isFirst: boolean;
    isLast: boolean;
  };

export interface BuildWorkspaceGroupsOptions<T extends WorkspaceSessionInput> {
  sessions: readonly T[];
  workspaces: readonly WorkspaceDescriptor[];
  pendingSessionIds?: ReadonlySet<string> | undefined;
  pinnedTitle?: string | undefined;
  unassignedTitle?: string | undefined;
  includeEmptyWorkspaces?: boolean | undefined;
}

export interface FlattenWorkspaceTreeOptions {
  collapseWorkspacesByDefault?: boolean | undefined;
}

function summarizeGroup<T extends WorkspaceSessionInput>(
  id: string,
  kind: WorkspaceGroupKind,
  workspaceId: string | null,
  title: string,
  sessions: T[],
  pendingSessionIds: ReadonlySet<string> | undefined,
  fallbackCount?: number,
): WorkspaceGroup<T> {
  let pendingCount = 0;
  let runningCount = 0;
  let latestMs = -1;
  let latestUpdatedAt: string | number | undefined;
  for (const session of sessions) {
    if (pendingSessionIds?.has(session.sessionId)) pendingCount += 1;
    if (session.running) runningCount += 1;
    if (session.updatedAt !== undefined) {
      const parsed = typeof session.updatedAt === "number" ? session.updatedAt : Date.parse(session.updatedAt);
      if (!Number.isNaN(parsed) && parsed > latestMs) {
        latestMs = parsed;
        latestUpdatedAt = session.updatedAt;
      } else if (latestUpdatedAt === undefined) {
        latestUpdatedAt = session.updatedAt;
      }
    }
  }
  return {
    id,
    kind,
    workspaceId,
    title,
    sessions,
    sessionCount: sessions.length > 0 ? sessions.length : (fallbackCount ?? 0),
    pendingCount,
    runningCount,
    latestUpdatedAt,
  };
}

export function buildWorkspaceGroups<T extends WorkspaceSessionInput>({
  sessions,
  workspaces,
  pendingSessionIds,
  pinnedTitle = "已置顶",
  unassignedTitle = "未分配工作区",
  includeEmptyWorkspaces = false,
}: BuildWorkspaceGroupsOptions<T>): WorkspaceGroup<T>[] {
  const pinned: T[] = [];
  const byWorkspace = new Map<string, T[]>();
  const unassigned: T[] = [];

  for (const session of sessions) {
    if (session.pinned) {
      pinned.push(session);
      continue;
    }
    const wsId = session.workspaceId?.trim();
    if (!wsId) {
      unassigned.push(session);
      continue;
    }
    let list = byWorkspace.get(wsId);
    if (!list) {
      list = [];
      byWorkspace.set(wsId, list);
    }
    list.push(session);
  }

  const groups: WorkspaceGroup<T>[] = [];
  if (pinned.length > 0) {
    groups.push(summarizeGroup("__pinned__", "pinned", null, pinnedTitle, pinned, pendingSessionIds));
  }

  const knownIds = new Set<string>();
  for (const workspace of workspaces) {
    knownIds.add(workspace.workspaceId);
    const list = byWorkspace.get(workspace.workspaceId) ?? [];
    if (list.length === 0 && !includeEmptyWorkspaces) continue;
    const title = workspace.title?.trim() || workspace.workspaceId;
    groups.push(
      summarizeGroup(
        `ws:${workspace.workspaceId}`,
        "workspace",
        workspace.workspaceId,
        title,
        list,
        pendingSessionIds,
        workspace.sessionCount,
      ),
    );
  }

  for (const [wsId, list] of byWorkspace.entries()) {
    if (knownIds.has(wsId) || list.length === 0) continue;
    groups.push(summarizeGroup(`ws:${wsId}`, "workspace", wsId, wsId, list, pendingSessionIds));
  }

  if (unassigned.length > 0) {
    groups.push(summarizeGroup("__unassigned__", "unassigned", null, unassignedTitle, unassigned, pendingSessionIds));
  }

  return groups;
}

export function defaultExpandedGroupIds<T extends WorkspaceSessionInput>(
  groups: readonly WorkspaceGroup<T>[],
  options?: FlattenWorkspaceTreeOptions,
): Set<string> {
  const expanded = new Set<string>();
  const collapseAll = options?.collapseWorkspacesByDefault === true;
  let autoExpandedWorkspaceCount = 0;

  for (const group of groups) {
    if (group.sessions.length === 0) continue;
    if (group.kind === "pinned" || group.pendingCount > 0 || group.runningCount > 0) {
      expanded.add(group.id);
      if (group.kind !== "pinned") autoExpandedWorkspaceCount += 1;
      continue;
    }
    if (!collapseAll && (groups.length <= 3 || autoExpandedWorkspaceCount < 2)) {
      expanded.add(group.id);
      autoExpandedWorkspaceCount += 1;
    }
  }

  if (expanded.size === 0) {
    const firstWithSessions = groups.find((group) => group.sessions.length > 0);
    if (firstWithSessions && !collapseAll) {
      expanded.add(firstWithSessions.id);
    }
  }

  return expanded;
}

export function isGroupExpanded<T extends WorkspaceSessionInput>(
  group: WorkspaceGroup<T>,
  overrides: Readonly<Record<string, boolean>> = {},
  defaultExpanded?: ReadonlySet<string>,
): boolean {
  const override = overrides[group.id];
  if (typeof override === "boolean") return override;
  if (defaultExpanded) return defaultExpanded.has(group.id);
  return group.kind === "pinned" || group.pendingCount > 0 || group.runningCount > 0;
}

export function flattenWorkspaceTree<T extends WorkspaceSessionInput>(
  groups: readonly WorkspaceGroup<T>[],
  overrides: Readonly<Record<string, boolean>> = {},
  options?: FlattenWorkspaceTreeOptions,
): WorkspaceTreeItem<T>[] {
  const defaults = defaultExpandedGroupIds(groups, options);
  const items: WorkspaceTreeItem<T>[] = [];

  for (const group of groups) {
    const hasSessions = group.sessions.length > 0;
    const expanded = hasSessions && isGroupExpanded(group, overrides, defaults);
    items.push({
      kind: "group",
      key: `group:${group.id}`,
      group,
      expanded,
    });
    if (!expanded) continue;
    for (let index = 0; index < group.sessions.length; index += 1) {
      const session = group.sessions[index]!;
      items.push({
        kind: "session",
        key: `session:${group.id}:${session.sessionId}`,
        groupId: group.id,
        session,
        isFirst: index === 0,
        isLast: index === group.sessions.length - 1,
      });
    }
  }

  return items;
}

export function areAllGroupsExpanded<T extends WorkspaceSessionInput>(
  groups: readonly WorkspaceGroup<T>[],
  overrides: Readonly<Record<string, boolean>> = {},
  options?: FlattenWorkspaceTreeOptions,
): boolean {
  const expandable = groups.filter((group) => group.sessions.length > 0);
  if (expandable.length === 0) return false;
  const defaults = defaultExpandedGroupIds(groups, options);
  return expandable.every((group) => isGroupExpanded(group, overrides, defaults));
}
