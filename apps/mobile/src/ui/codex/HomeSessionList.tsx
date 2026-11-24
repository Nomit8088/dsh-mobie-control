import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { OfflinePlatformWorkspace } from "../../store/platform-recent.ts";
import { ChevronRightIcon, DotIcon, PinIcon } from "./icons.tsx";
import { text } from "./Primitives.tsx";
import { CodexSheet, SheetRow } from "./Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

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
    style={({ pressed }) => [styles.workspacePicker, { backgroundColor: pressed ? colors.bgRow : colors.bgElevated }]}>
    <WorkspaceIcon color={colors.textSecondary} />
    <View style={{ flex: 1, gap: 2 }}>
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

export function HomeSessionRow({ title, context, timeLabel, dotColor, muted, disabled = false, manageDisabled = disabled, onPress, onManage, grip, children }: {
  title: string;
  context?: string;
  timeLabel?: string | undefined;
  dotColor?: string | undefined;
  muted?: boolean;
  disabled?: boolean;
  manageDisabled?: boolean;
  onPress: () => void;
  onManage?: (() => void) | undefined;
  grip?: ReactNode;
  children?: ReactNode;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <View style={[styles.row, { borderBottomColor: colors.hairline }]}>
    {grip}
    <Pressable accessibilityRole="button" accessibilityLabel={[title, context, timeLabel].filter(Boolean).join("，")}
      accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} onLongPress={onManage}
      style={({ pressed }) => [styles.rowTarget, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}>
      <View style={styles.rowTitle}>
        {dotColor && <DotIcon size={6} color={dotColor} />}
        <Text numberOfLines={2} style={text(fonts.body, { flex: 1, color: muted ? colors.textSecondary : colors.text, weight: "500" })}>{title}</Text>
      </View>
      {(children || timeLabel) && <View style={styles.rowMeta}>
        {children}
        {timeLabel && <Text style={text(fonts.tiny, { color: colors.textTertiary })}>{timeLabel}</Text>}
      </View>}
    </Pressable>
    {onManage && <Pressable accessibilityRole="button" accessibilityLabel={`管理会话 ${title}`} accessibilityState={{ disabled: manageDisabled }}
      disabled={manageDisabled} onPress={onManage} style={({ pressed }) => [styles.rowMenu, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}>
      <DotIcon size={3} color={colors.textSecondary} /><DotIcon size={3} color={colors.textSecondary} /><DotIcon size={3} color={colors.textSecondary} />
    </Pressable>}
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
    marginTop: metrics.space.sm, minHeight: 52, paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.sm,
    borderRadius: metrics.radius.card },
  workspaceIcon: { width: 18, height: 16 },
  workspaceIconTab: { position: "absolute", left: 1, top: 1, width: 8, height: 5, borderWidth: 1.5,
    borderBottomWidth: 0, borderTopLeftRadius: 2, borderTopRightRadius: 2 },
  workspaceIconBody: { position: "absolute", left: 1, right: 1, top: 5, bottom: 0, borderWidth: 1.5, borderRadius: 2 },
  heading: { minHeight: 44, marginTop: metrics.space.sm, paddingHorizontal: metrics.space.lg, flexDirection: "row",
    flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: metrics.space.xs },
  row: { flexDirection: "row", alignItems: "center", marginHorizontal: metrics.space.lg, borderBottomWidth: StyleSheet.hairlineWidth },
  rowTarget: { flex: 1, minHeight: 52, justifyContent: "center", borderRadius: metrics.radius.card,
    paddingHorizontal: metrics.space.xs, paddingVertical: metrics.space.sm, gap: 2 },
  rowTitle: { flexDirection: "row", alignItems: "center", gap: metrics.space.sm },
  rowMeta: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: metrics.space.sm, rowGap: metrics.space.xs },
  pinned: { flexDirection: "row", alignItems: "center", gap: 3, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 9 },
  rowMenu: { width: 44, height: 44, borderRadius: 22, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 3 },
});
