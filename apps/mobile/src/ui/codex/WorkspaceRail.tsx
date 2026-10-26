/**
 * Workspace strip + picker sheet for the home screen.
 *
 * The workspace switch is a **single strip** directly under the device chip rail,
 * drawn exactly like `SessionActivityStrip` (same inset card, same 44dp height,
 * same mark + label + summary + chevron shape), and tapping it opens a bottom
 * sheet to choose the workspace — the same interaction model as 会话活动.
 *
 * Why not a row of selectable cards (the previous attempt): the cards competed
 * with the session list for attention, pushed the first session row down, and
 * still needed a separate "管理" entry for paths. One strip states the current
 * workspace and one sheet holds the full list, which is how every other
 * secondary surface on this screen already works.
 *
 * Semantics carried over unchanged:
 * - Selecting a workspace sets **one** current workspace, which is both the
 *   session-list filter and the target of every new conversation.
 * - Empty workspaces stay listed: picking one is how the first session gets
 *   created there.
 * - Nothing here moves a session between workspaces — ownership is fixed at
 *   creation time upstream.
 */
import { Pressable, Text, View } from "react-native";

import type { WorkspaceActivity, WorkspaceFilterOption } from "../../store/workspaces.ts";
import { ChevronRightIcon } from "./icons.tsx";
import { Badge, text } from "./Primitives.tsx";
import { metrics, SECTION_CARD_GAP, SECTION_CARD_INSET, useCodexColors } from "./tokens.ts";
import { workspaceActivityBadges } from "./view-model.ts";

/**
 * One-line workspace summary under the top bar.
 *
 * `label` is the current workspace's title; `detail` is the per-workspace
 * session counts, mirroring「子代理 4 · 后台任务 3」 on the activity strip.
 *
 * The activity badges are the point of this row: they report what is happening
 * in the OTHER workspaces too, which the session list cannot do because it only
 * ever holds the current workspace's page (see `store/workspaces.ts`).
 */
export function WorkspaceStrip({
  options,
  currentKey,
  activity,
  loading = false,
  error,
  online,
  onPress,
}: {
  options: readonly WorkspaceFilterOption[];
  /** The workspace the list and new sessions follow; `undefined` = host default. */
  currentKey: string | undefined;
  /** Whole-computer activity, shown so other workspaces stay visible. */
  activity: WorkspaceActivity;
  loading?: boolean;
  /** Host-side failure to read `workspace/list`. */
  error?: string;
  online: boolean;
  onPress: () => void;
}) {
  const colors = useCodexColors();
  const current = options.find((option) => option.key === currentKey);
  const total = options.reduce((sum, option) => sum + option.sessionCount, 0);
  const label = !online
    ? "连接后选择"
    : error !== undefined
      ? "读取失败 · 重试"
      : loading && options.length === 0
        ? "正在同步…"
        : current?.title ?? (options.length === 0 ? "电脑默认工作区" : "选择工作区");
  const detail = !online || error !== undefined || options.length === 0
    ? `${String(options.length)} 个工作区`
    : `${String(options.length)} 个工作区 · ${String(total)} 个会话`;
  const showActivity = online && error === undefined;
  const activityLabels = workspaceActivityBadges(activity);
  const accessibilityActivity = !showActivity || activityLabels.length === 0
    ? ""
    : `，${activityLabels.join("，")}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`工作区，当前 ${label}，${detail}${accessibilityActivity}，点击切换`}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 9,
        marginHorizontal: SECTION_CARD_INSET,
        marginTop: SECTION_CARD_GAP,
        paddingHorizontal: metrics.space.md,
        minHeight: 44,
        borderRadius: metrics.radius.card - 4,
        borderWidth: 1,
        borderColor: pressed ? colors.borderStrong : colors.border,
        backgroundColor: pressed ? colors.bgRow : colors.bgSection,
      })}
    >
      <WorkspaceMark />
      <Text style={text(metrics.font.small, { color: colors.textSecondary, weight: "500" })}>工作区</Text>
      <Text
        numberOfLines={1}
        style={text(metrics.font.tiny, {
          color: error !== undefined ? colors.warn : colors.text,
          flex: 1,
          weight: "500",
        })}
      >
        {label}
      </Text>
      {showActivity ? <WorkspaceActivityBadges activity={activity} /> : null}
      <Text numberOfLines={1} style={text(metrics.font.micro, { color: colors.textTertiary })}>
        {detail}
      </Text>
      <ChevronRightIcon size={12} color={colors.textTertiary} />
    </Pressable>
  );
}

/**
 * Folder-ish mark drawn with views (the app ships no icon font). Three boards
 * stacked back-to-front read as a workspace without needing an outline trick.
 */
function WorkspaceMark() {
  const colors = useCodexColors();
  return (
    <View style={{ width: 15, height: 15, alignItems: "center", justifyContent: "center" }}>
      <View
        style={{
          width: 14,
          height: 10,
          borderRadius: 3,
          borderWidth: 1.6,
          borderColor: colors.textTertiary,
        }}
      />
      <View
        style={{
          position: "absolute",
          top: 2,
          left: 1,
          width: 6,
          height: 1.8,
          borderRadius: 1,
          backgroundColor: colors.textTertiary,
        }}
      />
    </View>
  );
}

/**
 * The 「2 运行中」/「1 待审批」 chips for one workspace, or `null` when it is idle.
 *
 * Shared by the home strip, the home picker and the composer's workspace picker
 * so the three surfaces cannot drift apart. Zero counts draw nothing at all: a
 * row whose job is to answer "where is the work?" must not spend its width
 * saying "nothing here" three times.
 */
export function WorkspaceActivityBadges({
  activity,
}: {
  activity: WorkspaceActivity | undefined;
}) {
  if (activity === undefined) return null;
  const running = activity.running ?? 0;
  if (running === 0 && activity.pending === 0) return null;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      {running > 0 ? <Badge label={`${String(running)} 运行中`} tone="running" /> : null}
      {activity.pending > 0 ? <Badge label={`${String(activity.pending)} 待审批`} tone="warn" /> : null}
    </View>
  );
}
