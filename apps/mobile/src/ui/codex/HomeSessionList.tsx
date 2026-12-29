import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import type { OfflinePlatformWorkspace, RecentPlatformHost } from "../../store/platform-recent.ts";
import { CardIconTile } from "./FileTypeBadge.tsx";
import type { WorkspaceGroupKind } from "./home-workspace-tree.ts";
import { AlertCircleIcon, ArchiveIcon, ChatBubbleIcon, ChecklistIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, DotIcon, DraftIcon, FolderIcon, ListIcon, PinIcon, QuestionCircleIcon, SuccessIcon, TimelineIcon } from "./icons.tsx";
import { RotatingChevron } from "./Motion.tsx";
import { text } from "./Primitives.tsx";
import { CodexSheet, SheetRow } from "./Sheet.tsx";
import { SearchField } from "./SearchField.tsx";
import { workspaceChoices } from "./workspace-picker.ts";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export type SessionRowStateKind = "idle" | "running" | "pending" | "question" | "pinned" | "archived" | "draft" | "success" | "failed";

export function HomeWorkspacePicker({ title, detail, onPress, disabled = false }: {
  title: string;
  detail: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { width, fontScale } = useWindowDimensions();
  const [rowWidth, setRowWidth] = useState(width);
  const inlineCount = Math.min(width, rowWidth) >= Math.max(360, fonts.body * fontScale * 20);
  return <Pressable accessibilityRole="button" accessibilityLabel={`选择工作区，${title}，${detail}`}
    onLayout={event => setRowWidth(event.nativeEvent.layout.width)}
    accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.workspacePicker, {
      paddingHorizontal: width <= 360 ? metrics.space.lg : metrics.space.xl,
      backgroundColor: pressed ? colors.v2Soft : colors.bg,
      borderBottomColor: colors.border,
      opacity: disabled ? 0.5 : 1,
    }]}>
    <FolderIcon size={19} color={colors.textSecondary} />
    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
      <Text numberOfLines={1} ellipsizeMode="middle" style={text(fonts.body, { color: colors.text, weight: "600" })}>{title}</Text>
      {!inlineCount && <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{detail}</Text>}
    </View>
    {inlineCount && <Text numberOfLines={1} style={text(fonts.small, { color: colors.textSecondary, maxWidth: "42%" })}>{detail}</Text>}
    <ChevronDownIcon size={15} color={colors.textSecondary} />
  </Pressable>;
}

export function HomeWorkspaceSheet({ host, workspaceId, bottomInset, onClose, onSelect, countLabel }: {
  host: RecentPlatformHost;
  workspaceId: string | null;
  bottomInset: number;
  onClose: () => void;
  onSelect: (id: string | null) => void;
  countLabel: (workspace: OfflinePlatformWorkspace) => string;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [filter, setFilter] = useState<"全部" | "最近">("全部");
  const [query, setQuery] = useState("");
  const workspaces = host.workspaces ?? [];
  const total = `${workspaces.length} 个工作区`;
  const rows = workspaceChoices(host.hostId, host.displayName, workspaces, [host], filter, query);
  const all = filter === "全部" && !query.trim();
  return <CodexSheet visible fullScreen avoidKeyboard title="工作区" bottomInset={bottomInset} onClose={onClose} onBack={onClose}>
    <View style={{ padding: metrics.space.xl, gap: 8 }}>
      <SearchField label="搜索工作区" value={query} onChangeText={setQuery} />
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        <Text style={text(fonts.body, { flex: 1, color: colors.text, weight: "600" })}>{host.displayName}</Text>
        {(["全部", "最近"] as const).map(label => <Pressable key={label} accessibilityRole="tab" accessibilityLabel={label}
          accessibilityState={{ selected: filter === label }} onPress={() => setFilter(label)}
          style={{ minHeight: 44, minWidth: 48, justifyContent: "center", alignItems: "center" }}>
          <Text style={text(fonts.small, { color: filter === label ? colors.replyActionInk : colors.textSecondary })}>{label}</Text>
        </Pressable>)}
      </View>
      <Text style={text(fonts.small, { color: colors.v2Amber })}>仅显示这台电脑已缓存的工作区，恢复连接后可核对最新状态。</Text>
      {!rows.length && !all && <Text style={text(fonts.body, { color: colors.textSecondary })}>没有符合条件的工作区。</Text>}
    </View>
    {all && <SheetRow title="全部工作区" note={total} icon={<ListIcon />} accessibilityLabel={`全部工作区，${total}`}
      selected={workspaceId === null} trailing={workspaceId === null && <CheckIcon color={colors.replyActionInk} />} onPress={() => onSelect(null)} />}
    {rows.map(row => {
      const title = (row.title.trim() || row.workspaceId) + (row.duplicate ? ` · ${row.workspaceId}` : "");
      const note = countLabel(row);
      return <SheetRow key={row.workspaceId} title={title} note={note} icon={<FolderIcon />} accessibilityLabel={`${title}，${note}`}
        trailing={workspaceId === row.workspaceId && <CheckIcon color={colors.replyActionInk} />}
        selected={row.workspaceId === workspaceId} onPress={() => onSelect(row.workspaceId)} />;
    })}
  </CodexSheet>;
}

export function HomeSessionHeading({ title, count, trailing }: { title: string; count?: number | undefined; trailing?: ReactNode }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <View style={styles.heading}>
    <View accessible accessibilityRole="header" accessibilityLabel={count === undefined ? title : `${title}，${count} 个`} style={styles.headingTitle}>
      <Text style={text(fonts.header, { color: colors.text, weight: "700" })}>{title}</Text>
      {count !== undefined && <Text style={text(fonts.small, { color: colors.textTertiary })}>{count}</Text>}
    </View>
    {trailing}
  </View>;
}

function SessionLeadingIcon({ stateKind, size }: { stateKind: SessionRowStateKind; size: number }) {
  const colors = useCodexColors();
  const [Icon, backgroundColor, color] = ({
    pending: [ChecklistIcon, colors.v2Sand, colors.v2Amber],
    question: [QuestionCircleIcon, colors.v2Tint, colors.replyActionInk],
    running: [TimelineIcon, colors.v2Mint, colors.v2Green],
    draft: [DraftIcon, colors.v2Soft, colors.textSecondary],
    success: [SuccessIcon, colors.v2Mint, colors.v2Green],
    failed: [AlertCircleIcon, colors.v2Soft, colors.danger],
    pinned: [PinIcon, colors.v2Tint, colors.replyActionInk],
    archived: [ArchiveIcon, colors.v2Soft, colors.textTertiary],
    idle: [ChatBubbleIcon, colors.v2Soft, colors.textSecondary],
  } as const)[stateKind];
  return <CardIconTile size={size} style={{ backgroundColor, borderWidth: 0, borderRadius: size < 37 ? 10 : 13 }}>
    <Icon size={size < 37 ? 16 : 18} color={color} />
  </CardIconTile>;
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
    <View style={[styles.groupHeaderRow, { backgroundColor: colors.v2Soft }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessLabel}
        accessibilityState={{ expanded: expandable ? expanded : undefined, disabled }}
        disabled={disabled || (!expandable && !onFocus)}
        onPress={expandable ? onToggle : onFocus}
        style={({ pressed }) => [
          styles.groupHeaderToggle,
          { backgroundColor: pressed ? colors.bgPill : "transparent", opacity: disabled ? 0.5 : 1 },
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
            <FolderIcon size={17} color={colors.textSecondary} />
          ) : (
            <ChatBubbleIcon size={14} color={colors.textSecondary} />
          )}
        </View>
        <Text numberOfLines={1} ellipsizeMode="middle" style={text(fonts.body, { color: colors.textSecondary, weight: "600", flexShrink: 1 })}>
          {title}
        </Text>
        <Text style={text(fonts.small, { color: colors.textTertiary })}>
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
            <DotIcon size={6} color={colors.online} />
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

export function HomeSessionRow({ title, context, timeLabel, stateKind, muted, disabled = false, manageDisabled = false, treeLine, onPress, onManage, grip, reserveGrip, children }: {
  title: string;
  context?: string;
  timeLabel?: string | undefined;
  stateKind?: SessionRowStateKind;
  muted?: boolean;
  disabled?: boolean;
  manageDisabled?: boolean;
  treeLine?: { isFirst: boolean; isLast: boolean } | undefined;
  onPress: () => void;
  onManage?: (() => void) | undefined;
  grip?: ReactNode;
  reserveGrip?: boolean;
  children?: ReactNode;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const narrow = useWindowDimensions().width <= 355;
  const resolvedKind: SessionRowStateKind = stateKind ?? (muted ? "archived" : "idle");
  const iconSize = treeLine ? 30 : narrow ? 31 : 37;
  const gap = narrow ? 9 : metrics.space.md;
  const manage = manageDisabled ? undefined : onManage;
  const inactive = disabled && !manage;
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
    <View style={styles.card}>
      <Pressable accessibilityRole="button" accessibilityLabel={[title, context, timeLabel].filter(Boolean).join("，")}
        accessibilityHint={manage ? (disabled ? "无法打开历史，长按管理会话" : "点按打开会话，长按管理会话") : undefined}
        accessibilityActions={manage ? [{ name: "longpress", label: "管理会话" }] : undefined}
        onAccessibilityAction={event => { if (event.nativeEvent.actionName === "longpress") manage?.(); }}
        accessibilityState={{ disabled: inactive }} disabled={inactive}
        onPress={disabled ? undefined : onPress} onLongPress={manage} delayLongPress={475}
        style={({ pressed }) => [styles.rowTarget, {
          gap, minHeight: narrow ? 66 : 71,
          paddingRight: grip ? 3 : reserveGrip ? 47 : metrics.space.lg,
          backgroundColor: pressed ? colors.v2Soft : "transparent",
        }]}>
        <SessionLeadingIcon stateKind={resolvedKind} size={iconSize} />
        <View style={styles.rowContent}>
          <View style={styles.rowTitle}>
            <Text numberOfLines={1} ellipsizeMode="tail" style={text(narrow ? fonts.body : fonts.title, {
              flexGrow: 1, flexBasis: "50%",
              color: muted ? colors.textSecondary : colors.text,
              weight: "600",
            })}>{title}</Text>
            {timeLabel && <Text numberOfLines={1} style={text(narrow ? fonts.micro : fonts.tiny, { color: colors.textTertiary, fontVariant: ["tabular-nums"] })}>{timeLabel}</Text>}
          </View>
          {hasMeta(children) && <View style={styles.rowMeta}>{children}</View>}
        </View>
        {!disabled && !reserveGrip && !grip && <ChevronRightIcon size={14} color={colors.textTertiary} />}
      </Pressable>
      {grip}
      {!treeLine?.isLast && <View pointerEvents="none" style={[styles.separator, {
        left: metrics.space.lg + iconSize + gap, backgroundColor: colors.border,
      }]} />}
    </View>
  </View>;
}

/** Badge slots pass `false`/`undefined` for absent labels; only real nodes earn a second line. */
function hasMeta(children: ReactNode): boolean {
  if (Array.isArray(children)) return children.some(hasMeta);
  return children !== null && children !== undefined && children !== false && children !== "";
}

export function HomePinnedBadge() {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <Text style={text(fonts.small, { color: colors.replyActionInk })}>置顶</Text>;
}

const styles = StyleSheet.create({
  workspacePicker: { alignSelf: "stretch", flexDirection: "row", alignItems: "center", gap: 10, minHeight: 50,
    paddingVertical: metrics.space.sm, borderBottomWidth: StyleSheet.hairlineWidth },
  heading: { minHeight: 59, marginTop: 5, paddingHorizontal: metrics.space.xl,
    flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: metrics.space.xs },
  headingTitle: { flexDirection: "row", alignItems: "baseline", gap: 6 },
  groupHeaderRow: { flexDirection: "row", alignItems: "center", paddingLeft: metrics.space.lg, paddingRight: 6 },
  groupHeaderToggle: { flex: 1, minWidth: 0, minHeight: 47, flexDirection: "row", alignItems: "center", gap: metrics.space.sm,
    paddingHorizontal: metrics.space.xs, borderRadius: 10 },
  groupChevronSlot: { width: 14, alignItems: "center", justifyContent: "center" },
  groupIconSlot: { width: 18, alignItems: "center", justifyContent: "center" },
  groupLivePill: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 8 },
  groupFocusBtn: { width: 44, height: 44, alignItems: "center", justifyContent: "center", borderRadius: 12 },
  rowOuter: { paddingHorizontal: metrics.space.xs },
  rowOuterTree: { paddingLeft: metrics.space.xl },
  treeRailVertical: { position: "absolute", left: metrics.space.xl + 6, top: 0, width: 1.5 },
  treeRailElbow: { position: "absolute", left: metrics.space.xl + 6, top: "50%", marginTop: -0.75, width: 7, height: 1.5 },
  card: { width: "100%", flexDirection: "row", alignItems: "center", borderRadius: metrics.radius.card, overflow: "hidden" },
  rowTarget: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", paddingLeft: metrics.space.lg,
    paddingVertical: 10, borderRadius: metrics.radius.card, overflow: "hidden" },
  rowContent: { flex: 1, minWidth: 0, gap: 3 },
  rowTitle: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: metrics.space.sm, minWidth: 0 },
  rowMeta: { minWidth: 0, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  separator: { position: "absolute", right: metrics.space.lg, bottom: 0, height: StyleSheet.hairlineWidth },
});
