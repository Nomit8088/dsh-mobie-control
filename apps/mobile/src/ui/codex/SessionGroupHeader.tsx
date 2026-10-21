/**
 * Workspace group header for the home session list
 * (docs/handoff/2026-10-21-session-organization.md §4.2).
 *
 * The top bar keeps a single chip rail (全部 / 我的电脑 / 添加电脑); the workspace
 * switch moved onto each group's title row:
 *
 *   [▾/▸] [title · count] [path, truncated] [switch control]
 *
 * The control for the *current* workspace is a 「当前」 badge that opens the
 * picker — which is what keeps an empty workspace selectable — while every other
 * group offers a 「设为当前」 button that switches in one tap.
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

/** One workspace section header: disclosure, title, path, switch control. */
export function SessionGroupHeader({
  group,
  collapsed,
  current,
  pathLabel,
  onToggle,
  onOpenPicker,
  onSelect,
}: {
  group: SessionGroup;
  collapsed: boolean;
  /** This group is the workspace the list and new sessions already follow. */
  current: boolean;
  /** Pre-shortened path (the screen owns `shortDir`). */
  pathLabel?: string;
  onToggle: () => void;
  /** Opens the picker; only offered for the current group. */
  onOpenPicker: () => void;
  /** Switches to this group's workspace directly. */
  onSelect: () => void;
}) {
  const colors = useCodexColors();
  const count = group.sessions.length;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        flexWrap: "wrap",
        gap: metrics.space.sm,
        paddingHorizontal: metrics.space.lg,
        paddingTop: metrics.space.md,
        paddingBottom: metrics.space.xs,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${group.title}，${String(count)} 个会话，${collapsed ? "已折叠" : "已展开"}`}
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
          style={[text(metrics.font.tiny, { color: colors.textFaint, mono: true }), { flex: 1, minWidth: 60 }]}
        >
          {pathLabel}
        </Text>
      )}
      {current ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`当前工作区 ${group.title}，点击切换工作区`}
          accessibilityState={{ selected: true }}
          onPress={onOpenPicker}
          hitSlop={4}
          style={({ pressed }) => ({
            minHeight: 44,
            paddingHorizontal: metrics.space.sm,
            justifyContent: "center",
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <View style={{ backgroundColor: colors.bgPill, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 }}>
            <Text style={text(metrics.font.tiny, { color: colors.textSecondary, weight: "600" })}>当前</Text>
          </View>
        </Pressable>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`设为当前工作区 ${group.title}`}
          onPress={onSelect}
          hitSlop={4}
          style={({ pressed }) => ({
            minHeight: 44,
            paddingHorizontal: metrics.space.sm,
            justifyContent: "center",
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <Text style={text(metrics.font.tiny, { color: colors.textSecondary, weight: "600" })}>设为当前</Text>
        </Pressable>
      )}
    </View>
  );
}
