import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { OfflinePlatformWorkspace } from "../../store/platform-recent.ts";
import { CardIconTile } from "./FileTypeBadge.tsx";
import type { WorkspaceGroupKind } from "./home-workspace-tree.ts";
import { AlertCircleIcon, ArchiveIcon, ChatBubbleIcon, ChevronRightIcon, ClockIcon, DotIcon, PinIcon, SparkIcon } from "./icons.tsx";
import { PulseView, RotatingChevron } from "./Motion.tsx";
import { text } from "./Primitives.tsx";
import { CodexSheet, SheetRow } from "./Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export type SessionRowStateKind = "idle" | "running" | "pending" | "pinned" | "archived";

export function HomeWorkspacePicker({ title, detail, onPress, disabled = false }: {
  title: string;
  detail: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <Pressable accessibilityRole="button" accessibilityLabel={`选择工作区，${title}，${detail}`}
    accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.workspacePicker, {
      backgroundColor: pressed ? colors.bgRow : colors.bgElevated,
      borderColor: colors.border,
    }]}>
    <CardIconTile size={36} tone="neutral">
      <WorkspaceIcon color={colors.textSecondary} />
    </CardIconTile>
    <View style={{ flex: 1, gap: 3 }}>
      <Text numberOfLines={1} style={text(fonts.body, { color: colors.text, weight: "600" })}>{title}</Text>
      <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{detail}</Text>
    </View>
    <ChevronRightIcon size={16} color={colors.textSecondary} />
  </Pressable>;
}

export function HomeWorkspaceSheet({ workspaces, workspaceId, visible, bottomInset, onClose, onSelect, countLabel }: {
  workspaces: readonly OfflinePlatformWorkspace[] | null;
  workspaceId: string | null;
  visible: boolean;
  bottomInset: number;
  onClose: () => void;
  onSelect: (id: string | null) => void;
  countLabel: (workspace: OfflinePlatformWorkspace) => string;
}) {
  return <CodexSheet visible={visible} title="工作区" bottomInset={bottomInset} onClose={onClose}>
    <SheetRow title="全部工作区" selected={workspaceId === null} onPress={() => onSelect(null)} />
    {workspaces?.map(row => <SheetRow key={row.workspaceId} title={row.title || row.workspaceId}
      note={countLabel(row)} selected={row.workspaceId === workspaceId} onPress={() => onSelect(row.workspaceId)} />)}
  </CodexSheet>;
}

export function HomeSessionHeading({ title, trailing }: { title: string; trailing?: ReactNode }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <View style={styles.heading}>
    <Text accessibilityRole="header" style={text(fonts.body, { color: colors.text, weight: "600" })}>{title}</Text>
    {trailing}
  </View>;
}

function SessionLeadingIcon({ stateKind }: { stateKind: SessionRowStateKind }) {
  const colors = useCodexColors();
  switch (stateKind) {
    case "pending":
      return (
        <CardIconTile size={36} tone="neutral">
          <AlertCircleIcon size={16} color={colors.warn} />
        </CardIconTile>
      );
    case "running":
      return (
        <CardIconTile size={36} tone="neutral">
          <PulseView active minOpacity={0.45} duration={900}>
            <SparkIcon size={15} color={colors.online} />
          </PulseView>
        </CardIconTile>
      );
    case "pinned":
      return (
        <CardIconTile size={36} tone="accent">
          <PinIcon size={15} color={colors.text} />
        </CardIconTile>
      );
    case "archived":
      return (
        <CardIconTile size={36} tone="neutral">
          <ArchiveIcon size={15} color={colors.textTertiary} />
        </CardIconTile>
      );
    default:
      return (
        <CardIconTile size={36} tone="neutral">
          <ChatBubbleIcon size={15} color={colors.textSecondary} />
        </CardIconTile>
      );
  }
}

export function HomeWorkspaceGroupHeader({
  title,
  count,
  kind,
  expanded,
  expandable = true,
  pendingCount = 0,
  runningCount = 0,
  disabled = false,
  onToggle,
  onFocus,
}: {
  title: string;
  count: number;
  kind: WorkspaceGroupKind;
  expanded: boolean;
  expandable?: boolean;
  pendingCount?: number;
  runningCount?: number;
  disabled?: boolean;
  onToggle: () => void;
  onFocus?: (() => void) | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const statusParts = [
    pendingCount > 0 ? `${pendingCount} 个待处理` : null,
    runningCount > 0 ? `${runningCount} 个运行中` : null,
  ].filter(Boolean);
  const accessLabel = [
    title,
    `${count} 个会话`,
    ...statusParts,
    expandable ? (expanded ? "已展开" : "已收起") : null,
  ].filter(Boolean).join("，");
  return (
    <View style={styles.groupHeaderRow}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessLabel}
        accessibilityState={{ expanded: expandable ? expanded : undefined, disabled }}
        disabled={disabled || (!expandable && !onFocus)}
        onPress={expandable ? onToggle : onFocus}
        style={({ pressed }) => [
          styles.groupHeaderToggle,
          { backgroundColor: pressed ? colors.bgRow : "transparent", opacity: disabled ? 0.5 : 1 },
        ]}
      >
        <View style={styles.groupChevronSlot}>
          {expandable ? (
            <RotatingChevron expanded={expanded} size={11} color={colors.textSecondary} />
          ) : (
            <DotIcon size={4} color={colors.textTertiary} />
          )}
        </View>
        <View style={styles.groupIconSlot}>
          {kind === "pinned" ? (
            <PinIcon size={14} color={colors.textSecondary} />
          ) : kind === "workspace" ? (
            <WorkspaceIcon color={colors.textSecondary} />
          ) : (
            <ChatBubbleIcon size={14} color={colors.textSecondary} />
          )}
        </View>
        <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "600", flexShrink: 1 })}>
          {title}
        </Text>
        <Text style={text(fonts.tiny, { color: colors.textTertiary, weight: "600" })}>
          {count}
        </Text>
        {pendingCount > 0 && (
          <View style={[styles.groupLivePill, { backgroundColor: colors.bgPill }]}>
            <DotIcon size={6} color={colors.warn} />
            <Text style={text(fonts.micro, { color: colors.warn, weight: "600" })}>{pendingCount}</Text>
          </View>
        )}
        {runningCount > 0 && (
          <View style={[styles.groupLivePill, { backgroundColor: colors.bgPill }]}>
            <PulseView active minOpacity={0.4} duration={900}>
              <DotIcon size={6} color={colors.online} />
            </PulseView>
            <Text style={text(fonts.micro, { color: colors.online, weight: "600" })}>{runningCount}</Text>
          </View>
        )}
      </Pressable>
      {onFocus && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`仅看工作区 ${title}`}
          accessibilityState={{ disabled }}
          disabled={disabled}
          onPress={onFocus}
          style={({ pressed }) => [
            styles.groupFocusBtn,
            { backgroundColor: pressed ? colors.bgRow : "transparent", opacity: disabled ? 0.45 : 1 },
          ]}
        >
          <ChevronRightIcon size={14} color={colors.textSecondary} />
        </Pressable>
      )}
    </View>
  );
}

export function HomeSessionRow({ title, context, timeLabel, dotColor, stateKind, muted, disabled = false, manageDisabled = disabled, treeLine, onPress, onManage, grip, children }: {
  title: string;
  context?: string;
  timeLabel?: string | undefined;
  dotColor?: string | undefined;
  stateKind?: SessionRowStateKind;
  muted?: boolean;
  disabled?: boolean;
  manageDisabled?: boolean;
  treeLine?: { isFirst: boolean; isLast: boolean } | undefined;
  onPress: () => void;
  onManage?: (() => void) | undefined;
  grip?: ReactNode;
  children?: ReactNode;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const resolvedKind: SessionRowStateKind = stateKind ?? (muted ? "archived" : "idle");
  const borderColor = resolvedKind === "pending" || resolvedKind === "running"
    ? colors.borderStrong
    : colors.border;
  const showDot = dotColor !== undefined && resolvedKind !== "pending" && resolvedKind !== "running";
  return <View style={[styles.rowOuter, treeLine ? styles.rowOuterTree : null]}>
    {treeLine && (
      <>
        <View
          pointerEvents="none"
          style={[
            styles.treeRailVertical,
            {
              backgroundColor: colors.border,
              bottom: treeLine.isLast ? "50%" : 0,
            },
          ]}
        />
        <View
          pointerEvents="none"
          style={[
            styles.treeRailElbow,
            { backgroundColor: colors.border },
          ]}
        />
      </>
    )}
    <View style={[styles.card, { backgroundColor: colors.bgElevated, borderColor }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={[title, context, timeLabel].filter(Boolean).join("，")}
        accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} onLongPress={onManage}
        style={({ pressed }) => [styles.rowTarget, {
          paddingLeft: 12,
          paddingRight: grip || onManage ? 4 : 12,
          backgroundColor: pressed ? colors.bgRow : "transparent",
        }]}>
        <SessionLeadingIcon stateKind={resolvedKind} />
        <View style={styles.rowContent}>
          <View style={styles.rowTitle}>
            {showDot && <DotIcon size={6} color={dotColor} />}
            <Text numberOfLines={1} ellipsizeMode="tail" style={text(fonts.body, {
              flex: 1,
              color: muted ? colors.textSecondary : colors.text,
              weight: "600",
              lineHeight: Math.round(fonts.body * 1.35),
            })}>{title}</Text>
          </View>
          {(children || timeLabel) && <View style={styles.rowMeta}>
            <View style={styles.rowMetaLeft}>{children}</View>
            {timeLabel && <View style={styles.timeRow}>
              <ClockIcon size={11} color={colors.textTertiary} />
              <Text style={text(fonts.micro, { color: colors.textTertiary })}>{timeLabel}</Text>
            </View>}
          </View>}
        </View>
      </Pressable>
      {grip}
      {onManage && <Pressable accessibilityRole="button" accessibilityLabel={`管理会话 ${title}`} accessibilityState={{ disabled: manageDisabled }}
        disabled={manageDisabled} onPress={onManage} style={({ pressed }) => [styles.rowMenu, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}>
        <DotIcon size={3} color={colors.textSecondary} /><DotIcon size={3} color={colors.textSecondary} /><DotIcon size={3} color={colors.textSecondary} />
      </Pressable>}
    </View>
  </View>;
}

export function HomePinnedBadge() {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <View style={[styles.pinned, { backgroundColor: colors.bgPill }]}>
    <PinIcon size={12} color={colors.textSecondary} />
    <Text style={text(fonts.micro, { color: colors.textSecondary, weight: "600" })}>置顶</Text>
  </View>;
}

export function WorkspaceIcon({ color }: { color: string }) {
  return <View style={styles.workspaceIcon}>
    <View style={[styles.workspaceIconTab, { borderColor: color }]} />
    <View style={[styles.workspaceIconBody, { borderColor: color }]} />
  </View>;
}

const styles = StyleSheet.create({
  workspacePicker: { flexDirection: "row", alignItems: "center", gap: metrics.space.md, marginHorizontal: metrics.space.lg,
    marginTop: metrics.space.sm, marginBottom: metrics.space.xs, minHeight: 60, paddingHorizontal: metrics.space.md,
    paddingVertical: metrics.space.sm + 2, borderRadius: metrics.radius.card, borderWidth: 1 },
  workspaceIcon: { width: 18, height: 16 },
  workspaceIconTab: { position: "absolute", left: 1, top: 1, width: 8, height: 5, borderWidth: 1.5,
    borderBottomWidth: 0, borderTopLeftRadius: 2, borderTopRightRadius: 2 },
  workspaceIconBody: { position: "absolute", left: 1, right: 1, top: 5, bottom: 0, borderWidth: 1.5, borderRadius: 2 },
  heading: { minHeight: 44, marginTop: metrics.space.md, marginBottom: metrics.space.xs, paddingHorizontal: metrics.space.lg,
    flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: metrics.space.xs },
  groupHeaderRow: { flexDirection: "row", alignItems: "center", marginTop: metrics.space.xs + 2, paddingLeft: metrics.space.lg, paddingRight: metrics.space.md },
  groupHeaderToggle: { flex: 1, minWidth: 0, minHeight: 44, flexDirection: "row", alignItems: "center", gap: metrics.space.sm,
    paddingHorizontal: metrics.space.xs, borderRadius: 10 },
  groupChevronSlot: { width: 14, alignItems: "center", justifyContent: "center" },
  groupIconSlot: { width: 18, alignItems: "center", justifyContent: "center" },
  groupLivePill: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 8 },
  groupFocusBtn: { width: 44, height: 44, alignItems: "center", justifyContent: "center", borderRadius: 12 },
  rowOuter: { paddingHorizontal: metrics.space.lg, paddingVertical: 5 },
  rowOuterTree: { position: "relative", paddingLeft: metrics.space.lg + 20, paddingRight: metrics.space.lg, paddingVertical: 4 },
  treeRailVertical: { position: "absolute", left: metrics.space.lg + 11, top: 0, width: 1.5 },
  treeRailElbow: { position: "absolute", left: metrics.space.lg + 11, top: "50%", marginTop: -0.75, width: 9, height: 1.5 },
  card: { width: "100%", flexDirection: "row", alignItems: "center", borderRadius: metrics.radius.card, borderWidth: 1, overflow: "hidden" },
  rowTarget: { flex: 1, minWidth: 0, minHeight: 60, flexDirection: "row", alignItems: "center", gap: metrics.space.md,
    paddingVertical: 11, borderRadius: metrics.radius.card - 1, overflow: "hidden" },
  rowContent: { flex: 1, minWidth: 0, gap: 6 },
  rowTitle: { flexDirection: "row", alignItems: "center", gap: metrics.space.sm, minWidth: 0 },
  rowMeta: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: metrics.space.sm },
  rowMetaLeft: { flex: 1, minWidth: 0, flexDirection: "row", flexWrap: "nowrap", alignItems: "center", gap: 6, overflow: "hidden" },
  timeRow: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 },
  pinned: { flexDirection: "row", alignItems: "center", gap: 3, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 8 },
  rowMenu: { width: 40, minHeight: 44, marginRight: 4, borderRadius: 20, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 3 },
});
