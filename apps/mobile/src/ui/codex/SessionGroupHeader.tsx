/**
 * Workspace group header for the home session list
 * (docs/archive/handoff/2026-10-21-session-organization.md §4.2).
 *
 *   [▾/▸] [title · count] [path, truncated]
 *
 * The workspace switch used to live here as a 「当前」 / 「设为当前」 control — two
 * different-looking affordances repeated once per group, which read as clutter.
 * It now lives in one place above the list (`WorkspaceRail`), so this header is
 * pure disclosure: it folds the group and states where the sessions live.
 */
import { Pressable, Text, View } from "react-native";

import type { WorkspaceSummary } from "@dsh-mobile/protocol";

import { UNGROUPED_KEY, type SessionGroup } from "../../store/workspaces.ts";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

/** One row of the group picker, derived from `workspace/list` plus Ungrouped. */
export interface GroupWorkspaceOption {
  key: string;
  title: string;
  path?: string;
  sessionCount: number;
  current: boolean;
}

/**
 * Build the picker rows.
 *
 * Ungrouped is appended whenever the host reports any ungrouped session, so a
 * workspace-less session can never become unreachable from the switcher.
 */
export function groupWorkspaceOptions(
  workspaces: { items: WorkspaceSummary[] } | null,
  currentKey: string | undefined,
  hasUngrouped: boolean,
): GroupWorkspaceOption[] {
  const options: GroupWorkspaceOption[] = (workspaces?.items ?? []).map((workspace) => ({
    key: workspace.workspaceId,
    title: workspace.title,
    path: workspace.path,
    sessionCount: workspace.sessionCount,
    current: workspace.workspaceId === currentKey,
  }));
  if (hasUngrouped || currentKey === UNGROUPED_KEY) {
    options.push({ key: UNGROUPED_KEY, title: "未分组", sessionCount: 0, current: currentKey === UNGROUPED_KEY });
  }
  return options;
}

/** One workspace section header: disclosure, title, path. */
export function SessionGroupHeader({
  group,
  collapsed,
  pathLabel,
  onToggle,
}: {
  group: SessionGroup;
  collapsed: boolean;
  /** Pre-shortened path (the screen owns `shortDir`). */
  pathLabel?: string;
  onToggle: () => void;
}) {
  const colors = useCodexColors();
  const count = group.sessions.length;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: metrics.space.sm,
        paddingHorizontal: metrics.space.lg,
        paddingTop: metrics.space.md,
        paddingBottom: metrics.space.xs,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${group.title}，${String(count)} 个会话，${collapsed ? "已折叠" : "已展开"}`}
        accessibilityState={{ expanded: !collapsed }}
        onPress={onToggle}
        hitSlop={6}
        style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, minHeight: 44, flexShrink: 1 }}
      >
        <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>{collapsed ? "▸" : "▾"}</Text>
        <Text
          numberOfLines={1}
          style={text(metrics.font.tiny, { color: colors.textTertiary, weight: "600", letterSpacing: 0.6, flexShrink: 1 })}
        >
          {group.title} · {String(count)}
        </Text>
      </Pressable>
      {pathLabel === undefined ? <View style={{ flex: 1 }} /> : (
        <Text
          numberOfLines={1}
          style={[text(metrics.font.tiny, { color: colors.textFaint, mono: true }), { flex: 1, minWidth: 60, textAlign: "right" }]}
        >
          {pathLabel}
        </Text>
      )}
    </View>
  );
}
