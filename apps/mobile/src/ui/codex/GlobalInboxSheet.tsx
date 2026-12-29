import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ComponentRef } from "react";
import { AccessibilityInfo, FlatList, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type FlatListProps } from "react-native";
import { taskPercent, type HomeTask, type HomeTaskSource, type TaskBucket } from "../../store/home-tasks.ts";
import { useScreenInsets } from "../hooks/useScreenInsets.ts";
import { BotAvatar } from "./BotAvatar.tsx";
import { bucketNames, TaskNotice, TaskRow, TaskTotals, taskView, useNextApproval, type TaskEntryProps } from "./HomeTaskSummary.tsx";
import { CheckIcon, ChevronDownIcon, ClockIcon, ListIcon, MonitorIcon, PauseIcon, PermissionReadOnlyIcon, RefreshIcon, SuccessIcon } from "./icons.tsx";
import { ActionButton, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

type InboxProps = TaskEntryProps & {
  visible: boolean;
  bottomInset: number;
  busy: boolean;
  botOnly: boolean;
  initialBucket?: TaskBucket;
  initialItemKey?: string;
  leftInset?: number;
  onRefresh: () => void;
  onClose: () => void;
  onDetailChange?: (item: HomeTask | undefined) => void;
};

type Page = { filter?: string; bucket?: TaskBucket; detail?: string; menu?: boolean; missing?: "source" | "task" };
type Row =
  | { kind: "heading"; key: string; bucket: TaskBucket; count: string }
  | { kind: "task" | "detail"; key: string; item: HomeTask };
const statusText = { loading: "正在核实", unavailable: "暂不可用", complete: "已核实", partial: "部分可用", offline: "离线" };
const groupNames = { ...bucketNames, waiting: "等待执行", paused: "已暂停" };
const groupIcons = { todo: PermissionReadOnlyIcon, running: ClockIcon, waiting: ClockIcon, paused: PauseIcon, done: SuccessIcon };
const timeLabel = (time?: number) => time && Number.isFinite(time) ? new Date(time).toLocaleString() : "";

function SourceMenu({ sources, filter, allLabel, onCancel, onSelect }: {
  sources: readonly HomeTaskSource[]; filter?: string; allLabel: string; onCancel: () => void; onSelect: (key?: string) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const chosen = useRef<ComponentRef<typeof Pressable>>(null);
  useEffect(() => { if (chosen.current) AccessibilityInfo.sendAccessibilityEvent(chosen.current, "focus"); }, []);
  const option = (source?: HomeTaskSource) => {
    const selected = filter === source?.key;
    const name = source?.label ?? allLabel;
    const note = source && [statusText[source.status], timeLabel(source.checkedAt)].filter(Boolean).join(" · ");
    const ink = selected ? colors.replyActionInk : colors.text;
    return <Pressable key={source?.key ?? "all"} ref={selected ? chosen : undefined} accessibilityRole="button"
      accessibilityLabel={[name, note].filter(Boolean).join("，")} accessibilityState={{ selected }} onPress={() => onSelect(source?.key)}
      style={({ pressed }) => [styles.option, { backgroundColor: selected || pressed ? colors.v2Tint : "transparent" }]}>
      <View style={{ width: 24, alignItems: "center" }}>
        {!source ? <ListIcon size={18} color={colors.textSecondary} /> : source.key.startsWith("bot:")
          ? <BotAvatar name={name} avatar={source.items[0]?.avatar} size={24} /> : <MonitorIcon size={18} color={colors.textSecondary} />}
      </View>
      <View style={{ flex: 1 }}>
        <Text numberOfLines={2} style={text(fonts.body, { color: ink, weight: selected ? "600" : "400" })}>{name}</Text>
        {source && (source.status !== "complete" || !!source.checkedAt) && <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{note}</Text>}
      </View>
      {selected && <CheckIcon size={17} color={ink} />}
    </Pressable>;
  };
  return <View style={StyleSheet.absoluteFill} accessibilityViewIsModal onAccessibilityEscape={onCancel}>
    <Pressable accessibilityLabel="取消筛选" accessibilityRole="button" onPress={onCancel} style={StyleSheet.absoluteFill} />
    <View style={[styles.menu, { backgroundColor: colors.bgSheet, borderColor: colors.hairline, shadowColor: colors.text }]}>
      <ScrollView style={{ flexGrow: 0 }} keyboardShouldPersistTaps="handled" accessibilityLabel="筛选任务来源">
        {option()}{sources.map(option)}
      </ScrollView>
    </View>
  </View>;
}

type Position = { offset: number; anchors: { key: string; inset: number }[]; focus?: string };
type CellProps = ComponentProps<NonNullable<FlatListProps<Row>["CellRendererComponent"]>>;

/** Only keep keys and offsets while a nested page or the original card is open. Rows can wrap or disappear. */
function useReadingPosition(route: string, rows: Row[], visible: boolean, loading: boolean) {
  const positions = useRef(new Map<string, Position>());
  const list = useRef<FlatList<Row>>(null);
  const presented = useRef(false);
  const reading = useMemo(() => {
    const cells = new Map<string, { y: number; height: number }>();
    const buttons = new Map<string, ComponentRef<typeof Pressable>>();
    const state = { offset: 0, viewport: 0, pending: positions.current.get(route), visible, rows, loading, aligned: false, restored: -1 };
    function restore() {
      const saved = state.pending;
      if (!saved || !state.visible || !state.viewport || !state.rows.length) return;
      const anchor = saved.anchors.find(a => state.rows.some(row => row.key === a.key));
      if (!anchor && state.loading) return;
      const cell = anchor && cells.get(anchor.key);
      if (!cell && !state.aligned) {
        state.aligned = true;
        if (anchor) list.current?.scrollToIndex({ index: state.rows.findIndex(row => row.key === anchor.key), viewOffset: anchor.inset, animated: false });
        else list.current?.scrollToOffset({ offset: saved.offset, animated: false });
      }
      if (anchor && !cell) return;
      if (anchor && cell && state.restored !== cell.y) {
        state.restored = cell.y;
        list.current?.scrollToOffset({ offset: Math.max(0, cell.y - anchor.inset), animated: false });
      }
      if (!presented.current) return;
      state.pending = undefined;
      const target = (saved.focus && buttons.get(saved.focus)) || saved.anchors.map(a => buttons.get(a.key)).find(Boolean);
      if (target) AccessibilityInfo.sendAccessibilityEvent(target, "focus");
    }
    function Cell({ item, children, style, onLayout, onFocusCapture }: CellProps) {
      useLayoutEffect(() => () => { cells.delete(item.key); }, [item.key]);
      return <View style={style} onFocusCapture={onFocusCapture} onLayout={event => {
        cells.set(item.key, event.nativeEvent.layout);
        onLayout?.(event);
        restore();
      }}>{children}</View>;
    }
    return { state, buttons, cells, Cell, restore, capture(focus?: string) {
      const anchors = Array.from(cells.entries()).filter(([, c]) => c.y + c.height > state.offset && c.y < state.offset + state.viewport)
        .map(([key, c]) => ({ key, inset: c.y - state.offset })).sort((a, b) => a.inset - b.inset);
      positions.current.set(route, { offset: state.offset, anchors, focus });
    } };
  }, [route]);
  useLayoutEffect(() => {
    if (!visible) {
      presented.current = false;
      reading.cells.clear();
    }
    if (visible && !reading.state.visible) {
      reading.state.pending = positions.current.get(route);
      reading.state.aligned = false;
      reading.state.restored = -1;
    }
    Object.assign(reading.state, { visible, rows, loading });
    reading.restore();
  }, [reading, visible, rows, loading, route]);
  const props: Partial<FlatListProps<Row>> = {
    CellRendererComponent: reading.Cell,
    maintainVisibleContentPosition: { minIndexForVisible: 0 },
    onScroll: event => { reading.state.offset = Math.max(0, event.nativeEvent.contentOffset.y); },
    scrollEventThrottle: 16,
    onScrollBeginDrag: () => { reading.state.pending = undefined; },
    onScrollToIndexFailed: ({ index, averageItemLength }) => {
      const saved = reading.state.pending;
      if (saved) list.current?.scrollToOffset({ offset: averageItemLength ? index * averageItemLength : saved.offset, animated: false });
    },
    onLayout: event => { reading.state.viewport = event.nativeEvent.layout.height; reading.restore(); },
    onContentSizeChange: reading.restore,
  };
  return { ...reading, list, props,
    onShown() { presented.current = true; reading.restore(); },
    clear(removedKey?: string) {
      reading.state.pending = undefined;
      if (!removedKey) return positions.current.clear();
      positions.current.delete(route);
      for (const saved of positions.current.values()) {
        if (saved.focus === removedKey) saved.focus = undefined;
        saved.anchors = saved.anchors.filter(a => a.key !== removedKey);
      }
    },
  };
}

export function GlobalInboxSheet({ visible, bottomInset, leftInset, busy, snapshot, openingKey, onOpenItem, botOnly, offline, listSyncedAt,
  onRefresh, onClose, initialBucket, initialItemKey, onDetailChange }: InboxProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { width, height, fontScale } = useWindowDimensions();
  const insets = useScreenInsets();
  const [expanded, setExpanded] = useState(false);
  const [page, setPage] = useState<Page>({});
  const fresh = useRef(true);
  // A temporary hide for a chat is not a dismissal. Never store a task or its approval details here.
  useLayoutEffect(() => {
    if (!visible || !fresh.current) return;
    fresh.current = false;
    setExpanded(false);
    setPage({ bucket: initialBucket, detail: initialItemKey });
  }, [visible, initialBucket, initialItemKey]);
  const { filter, bucket, detail, menu, missing }: Page = visible && fresh.current ? { bucket: initialBucket, detail: initialItemKey } : page;
  const selected = snapshot.sources.find(s => s.key === filter);
  const allLabel = botOnly ? "全部 Bot" : "全部设备";
  const filterTitle = filter ? selected?.label ?? "原来源" : allLabel;
  const view = useMemo(() => taskView(snapshot, filter, offline), [snapshot, filter, offline]);
  const approval = useNextApproval(view.groups.todo, visible);
  const loading = busy || snapshot.sources.some(s => (!filter || s.key === filter) && s.status === "loading");
  const current = useMemo(() => detail ? Object.values(view.groups).flat().find(item => item.key === detail) : undefined, [detail, view]);
  const inDetail = !!detail || missing === "task";
  useEffect(() => {
    if (!visible || !current || !onDetailChange) return;
    onDetailChange(current);
    return () => onDetailChange(undefined);
  }, [visible, current?.key, onDetailChange]);
  const rows = useMemo(() => {
    const result: Row[] = [];
    if (detail || missing) {
      if (current) result.push({ kind: "detail", key: current.key, item: current });
    } else {
      for (const group of bucket ? [bucket] : ["todo", "running"] as const) {
        const tasks = view.groups[group];
        if (!tasks.length) continue;
        result.push({ kind: "heading", key: `heading:${group}`, bucket: group, count: view.count(tasks.length) });
        for (const item of tasks) result.push({ kind: "task", key: item.key, item });
      }
    }
    return result;
  }, [detail, missing, current, bucket, view]);
  const route = JSON.stringify([filter, bucket, detail, missing]);
  const reading = useReadingPosition(route, rows, visible, loading);
  useLayoutEffect(() => {
    if (!visible || loading || missing) return;
    // During navigation the directory is rebuilt. Only retire a coordinate after a fresh read.
    if (filter && !selected && snapshot.sources.some(s => s.status === "complete" || s.status === "partial")) {
      reading.clear();
      setPage({ missing: "source" });
    } else if (detail && !current && !view.warning) {
      reading.clear(detail);
      setPage({ filter, bucket, missing: "task" });
    }
  }, [visible, loading, missing, filter, selected, snapshot.sources, detail, current, view.warning, bucket]);
  const move = (next: Page, focus?: string) => { reading.capture(focus); setPage(next); };
  const trigger = useRef<ComponentRef<typeof Pressable>>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (visible && wasOpen.current && !menu && trigger.current) AccessibilityInfo.sendAccessibilityEvent(trigger.current, "focus");
    wasOpen.current = !!menu;
  }, [visible, menu]);
  const toggleMenu = () => setPage(previous => ({ ...previous, menu: !previous.menu }));
  const close = () => {
    if (menu) { toggleMenu(); return; }
    fresh.current = true;
    reading.clear();
    approval.reset();
    onClose();
  };
  const back = inDetail ? () => move({ filter, bucket }) : bucket ? () => move({ filter }) : undefined;
  const open = (item: HomeTask) => { reading.capture(item.key); approval.remember(item); onOpenItem(item); };
  const ratio = width > height ? 0.91 : fonts.body * fontScale > 17 ? 0.87 : width <= 360 ? 0.85 : 0.805;
  const bottom = Math.max(insets.bottom, bottomInset);
  const available = Math.max(0, height - bottom - insets.top);
  const missingSource = missing === "source" || filter && !selected && !loading;
  const title = inDetail ? "任务详情" : "任务中心";
  const filterInk = menu || filter ? colors.replyActionInk : colors.textSecondary;
  const sheetAction = !inDetail && <Pressable ref={trigger} accessibilityRole="button" accessibilityLabel={`筛选来源，${filterTitle}`}
    accessibilityState={{ expanded: !!menu }} onPress={toggleMenu} style={({ pressed }) => [styles.filter, { opacity: pressed ? 0.65 : 1 }]}>
    <Text numberOfLines={1} style={text(fonts.small, { color: filterInk, flexShrink: 1 })}>{filterTitle}</Text>
    <ChevronDownIcon size={14} color={filterInk} style={{ transform: [{ rotate: menu ? "180deg" : "0deg" }] }} />
  </Pressable>;
  return <CodexSheet visible={visible} title={title} placement="bottom" scroll={false} onBack={back} onClose={close}
    onShown={reading.onShown} headerAction={sheetAction} bottomInset={bottomInset}
    snap={{ expanded, onExpand: setExpanded, height: available * ratio + bottom, expandedHeight: available * 0.97 + bottom,
      leftInset, menuOpen: !!menu, narrow: width <= 360 }}>
    <View style={{ flex: 1 }} pointerEvents={menu ? "none" : "auto"} importantForAccessibility={menu ? "no-hide-descendants" : "auto"} accessibilityElementsHidden={!!menu}>
    <FlatList<Row> key={route} ref={reading.list} {...reading.props}
      data={rows} keyExtractor={row => row.key} style={{ flex: 1, borderTopColor: colors.hairline, borderTopWidth: StyleSheet.hairlineWidth }}
      contentContainerStyle={{ paddingHorizontal: width <= 360 ? 16 : 20, paddingBottom: 8 }}
      onRefresh={offline ? undefined : onRefresh} refreshing={busy}
      ListHeaderComponent={missingSource ? <Text style={text(fonts.small, { color: colors.v2Amber, paddingVertical: 8 })}>原来源已不可用，请重新选择</Text>
        : <TaskNotice view={view} listSyncedAt={listSyncedAt} onPress={inDetail ? undefined : toggleMenu} />}
      ListEmptyComponent={<View style={{ alignItems: "center", paddingVertical: 22, gap: 10 }}>
        <Text style={text(fonts.body, { color: colors.textSecondary, textAlign: "center" })}>
          {offline ? "暂时无法核实任务，恢复连接后可以查看最新进展。" : loading ? "正在核实…" : inDetail ? "原任务暂时无法核实"
            : view.warning ? "暂未读取到相关任务" : bucket ? `暂无${groupNames[bucket]}任务` : "暂无待办或执行中的任务"}
        </Text>
        {!inDetail && !offline && !loading && (filter || missingSource) && <ActionButton label="查看全部来源" onPress={() => move({ bucket })} />}
      </View>}
      renderItem={({ item: row }) => {
        if (row.kind === "heading") {
          const pending = row.bucket === "todo";
          const Icon = groupIcons[row.bucket];
          return <View style={styles.heading}>
            <Icon size={17} color={pending ? colors.v2Amber : colors.replyActionInk} />
            <Text accessibilityRole="header" style={text(fonts.body, { color: colors.text, weight: "700" })}>
              {`${groupNames[row.bucket]}  ${row.count}`}
            </Text>
          </View>;
        }
        const item = row.item;
        if (row.kind === "detail") {
          const percent = taskPercent(item);
          const label = item.origin.kind === "bot" && item.origin.taskId ? "打开原任务" : "打开原会话";
          return <View style={{ paddingVertical: metrics.space.lg, gap: metrics.space.md }}>
            <Text selectable style={text(fonts.header, { color: colors.text, weight: "700" })}>{item.title}</Text>
            <Text style={text(fonts.small, { color: colors.textSecondary })}>{`${item.source} · ${item.state}`}</Text>
            {percent !== undefined && <Text style={text(fonts.title, { color: colors.replyActionInk, weight: "600" })}>{`加权进度 ${percent}%`}</Text>}
            {item.total !== undefined && item.total > 0 && item.completed !== undefined && <Text style={text(fonts.body, { color: colors.text })}>{`已完成 ${item.completed} / ${item.total} 项`}</Text>}
            {!!item.step && <Text selectable style={text(fonts.body, { color: colors.text })}>{item.step}</Text>}
            {!!item.updatedAt && <Text style={text(fonts.small, { color: colors.textSecondary })}>{`最近更新 ${timeLabel(item.updatedAt)}`}</Text>}
            <ActionButton label={label} disabled={openingKey === item.key} onPress={() => open(item)} />
          </View>;
        }
        return <TaskRow item={item} tone={view.tone(item)} active={visible && !menu} openingKey={openingKey} nextApproval={item.key === approval.next}
          buttonRef={node => { if (node) reading.buttons.set(item.key, node); else reading.buttons.delete(item.key); }}
          onPress={() => item.bucket === "todo" ? open(item) : move({ filter, bucket, detail: item.key }, item.key)} />;
      }}
      ListFooterComponent={!offline && (view.warning || busy) ? <Pressable accessibilityRole="button" accessibilityLabel="刷新任务" onPress={onRefresh} disabled={busy}
        style={({ pressed }) => [styles.heading, { justifyContent: "center", opacity: pressed || busy ? 0.65 : 1 }]}>
        <RefreshIcon size={15} color={colors.textTertiary} />
        <Text style={text(fonts.small, { color: colors.textTertiary })}>{busy ? "正在刷新…" : "刷新任务"}</Text>
      </Pressable> : undefined} />
    {!inDetail && !missing && <View style={{ borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.hairline, padding: 5 }}>
      <TaskTotals view={view} selected={bucket} onSelect={next => move({ filter, bucket: next === bucket ? undefined : next })} />
    </View>}
    </View>
    {menu && <SourceMenu sources={snapshot.sources} allLabel={allLabel} filter={filter} onCancel={toggleMenu}
      onSelect={key => move({ filter: key, bucket })} />}
  </CodexSheet>;
}

const styles = StyleSheet.create({
  menu: { position: "absolute", top: 0, right: 13, width: 222, maxWidth: "77%", maxHeight: "98%", padding: 5, borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth, elevation: 9, shadowOffset: { width: 0, height: 6 }, shadowRadius: 16, shadowOpacity: 0.15 },
  option: { flexDirection: "row", alignItems: "center", gap: 9, minHeight: 46, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 12 },
  filter: { flexDirection: "row", alignItems: "center", minWidth: 44, minHeight: 44, gap: 5, maxWidth: "45%" },
  heading: { flexDirection: "row", alignItems: "center", gap: 7, minHeight: 44, paddingTop: 7 },
});
