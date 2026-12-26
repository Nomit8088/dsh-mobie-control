import type { ArchivedFilter } from "@dsh-mobile/protocol";
import { useRef, useState, type ReactNode } from "react";
import { Animated, Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import type { ScreenInsets } from "../hooks/useScreenInsets.ts";
import { ArchiveIcon, ArrowUpIcon, CheckIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, ClockIcon, RefreshIcon, SwapVerticalIcon } from "./icons.tsx";
import { text } from "./Primitives.tsx";
import { ARCHIVED_FILTER_OPTIONS, archivedFilterLabel, type ArchivedFilterOption } from "./session-organization.ts";
import { useCodexColors, useCodexFonts } from "./tokens.ts";
import { usePopover } from "./usePopover.ts";

interface Props {
  insets: ScreenInsets;
  disabled: boolean;
  byUpdate: boolean;
  onSort: (value: boolean) => void;
  filter: ArchivedFilter | null;
  onFilter: (option: ArchivedFilterOption) => void;
  expanded: boolean | null;
  onToggleGroups: () => void;
  onSchedules: (() => void) | null;
  onRefresh: () => void;
}

export function HomeSessionMenu({ insets, disabled, byUpdate, onSort, filter, onFilter, expanded, onToggleGroups, onSchedules, onRefresh }: Props) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { width, height } = useWindowDimensions();
  const trigger = useRef<React.ComponentRef<typeof Pressable>>(null);
  const [anchor, setAnchor] = useState<{ right: number; top: number; bottom: number } | null>(null);
  const [page, setPage] = useState<"root" | "sort" | "filter">("root");
  const { target, opacity, scale } = usePopover(anchor);
  const close = () => setAnchor(null);
  const menuWidth = Math.min(224, width - insets.left - insets.right - 16);
  const left = Math.max(insets.left + 8, Math.min(target?.right ?? 0, width - insets.right - 8) - menuWidth);
  const below = Math.max(insets.top + 8, (target?.bottom ?? 0) + 4);
  const above = Math.min(height - insets.bottom - 8, (target?.top ?? 0) - 4);
  const space = height - insets.bottom - 8 - below;
  const placement = space < 268 && above - insets.top - 8 > space
    ? { bottom: height - above, maxHeight: above - insets.top - 8 }
    : { top: below, maxHeight: space };

  function row(label: string, action: () => void, icon?: ReactNode, detail?: string, selected?: boolean) {
    return <Pressable key={label} accessibilityRole="menuitem" accessibilityLabel={detail ? `${label}，${detail}` : label}
      accessibilityState={selected === undefined ? {} : { selected }} disabled={disabled || !anchor} onPress={action}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}>
      {icon}
      <View style={{ flex: 1 }}>
        <Text style={text(fonts.small, { color: colors.text, weight: "500" })}>{label}</Text>
        {detail && <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{detail}</Text>}
      </View>
      {detail ? <ChevronRightIcon color={colors.textSecondary} /> : selected ? <CheckIcon size={18} color={colors.text} /> : null}
    </Pressable>;
  }
  const divider = <View style={{ marginHorizontal: 12, height: StyleSheet.hairlineWidth, backgroundColor: colors.border }} />;
  const icon = { size: 18, color: colors.textSecondary };
  return <>
    <Pressable ref={trigger} accessibilityRole="button" accessibilityLabel="会话排序、筛选与更多操作" disabled={disabled}
      accessibilityState={{ expanded: !!anchor, disabled }} onPress={() => {
        trigger.current?.measureInWindow((x, y, w, h) => {
          setPage("root");
          setAnchor({ right: x + w, top: y, bottom: y + h });
        });
      }} style={({ pressed }) => [styles.trigger, { opacity: disabled || pressed ? 0.45 : 1 }]}>
      <View style={{ gap: 3 }}>
        {[12, 9, 6].map(length => <View key={length} style={{ width: length, height: 2, borderRadius: 1, backgroundColor: colors.text }} />)}
      </View>
      <ArrowUpIcon size={14} color={colors.text} style={{ marginLeft: -4, transform: [{ rotate: "180deg" }] }} />
    </Pressable>
    {target && <Modal visible transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
      <Pressable accessibilityRole="button" accessibilityLabel="关闭会话菜单" onPress={close} style={StyleSheet.absoluteFill} />
      <Animated.View accessibilityViewIsModal onAccessibilityEscape={close} pointerEvents={anchor ? "auto" : "none"}
        style={[styles.menu, placement, { left, width: menuWidth, opacity, transform: [{ scale }], backgroundColor: colors.bgSheet, borderColor: colors.border }]}>
        <ScrollView key={page} accessibilityRole="menu" style={{ borderRadius: 16 }} contentContainerStyle={{ padding: 4 }}>
          {page === "root" ? <>
            {row("排序方式", () => setPage("sort"), <SwapVerticalIcon {...icon} />, byUpdate ? "最近更新优先" : "默认排序")}
            {filter && row("归档筛选", () => setPage("filter"), <ArchiveIcon {...icon} />, archivedFilterLabel(filter))}
            {divider}
            {expanded !== null && row(expanded ? "全部收起" : "全部展开", () => { close(); onToggleGroups(); },
              <ChevronDownIcon {...icon} style={{ transform: [{ rotate: expanded ? "180deg" : "0deg" }] }} />)}
            {onSchedules && row("定时计划", () => { close(); onSchedules(); }, <ClockIcon {...icon} />)}
            {(expanded !== null || onSchedules) && divider}
            {row("刷新会话", () => { close(); onRefresh(); }, <RefreshIcon {...icon} />)}
          </> : <>
            {row("返回会话菜单", () => setPage("root"), <ChevronLeftIcon {...icon} />)}
            {divider}
            {page === "sort" ? [false, true].map(value => row(value ? "最近更新优先" : "默认排序", () => {
              close();
              if (value !== byUpdate) onSort(value);
            }, null, undefined, value === byUpdate)) : ARCHIVED_FILTER_OPTIONS.map(option => row(option.label, () => {
              close();
              if (option.mode !== filter) onFilter(option);
            }, null, undefined, option.mode === filter))}
          </>}
        </ScrollView>
      </Animated.View>
    </Modal>}
  </>;
}

const styles = StyleSheet.create({
  trigger: { width: 44, height: 44, flexDirection: "row", alignItems: "center", justifyContent: "center" },
  menu: { position: "absolute", borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, elevation: 6,
    shadowColor: "#000", shadowOpacity: 0.16, shadowRadius: 12, shadowOffset: { width: 0, height: 4 } },
  row: { minHeight: 48, paddingHorizontal: 12, paddingVertical: 8, flexDirection: "row", alignItems: "center", gap: 10, borderRadius: 12 },
});
