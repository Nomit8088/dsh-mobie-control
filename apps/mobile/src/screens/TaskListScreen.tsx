/**
 * CET-086 Layer 2 & Layer 3 · Task Full-Bleed Minimal Stream (Linear Style)
 * and direct Task Detail drill-through screen.
 */
import { type ComponentRef, useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from "react-native";
import { taskPercent, type HomeTask, type HomeTaskSnapshot, type TaskBucket } from "../store/home-tasks.ts";
import { formatForgeRelativeTime } from "../store/forge-review.ts";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { forgeTheme } from "../ui/codex/forge-theme.ts";
import {
  BotMicroIcon,
  CheckCircleMicroIcon,
  ClockMicroIcon,
  TaskProgressRing24,
} from "../ui/codex/ForgeIcons.tsx";
import { ChevronLeftIcon, CloseIcon, MonitorIcon, PauseIcon, RefreshIcon, SearchIcon } from "../ui/codex/icons.tsx";
import { text } from "../ui/codex/Primitives.tsx";
import { useCodexFonts } from "../ui/codex/tokens.ts";
import { screenEdges, useScreenInsets } from "../ui/hooks/useScreenInsets.ts";

const TASK_TABS: readonly { key: Exclude<TaskBucket, "todo">; label: string }[] = [
  { key: "running", label: "正在执行" },
  { key: "waiting", label: "等待" },
  { key: "paused", label: "暂停" },
  { key: "done", label: "已完成" },
];

export function TaskListScreen({
  snapshot,
  busy,
  openingKey,
  initialTab = "running",
  initialItemKey,
  onBack,
  onRefresh,
  onOpenItem,
}: {
  snapshot: HomeTaskSnapshot;
  busy: boolean;
  openingKey: string | null;
  initialTab?: TaskBucket;
  initialItemKey?: string;
  onBack: () => void;
  onRefresh: () => void;
  onOpenItem: (item: HomeTask) => void;
}) {
  const { resolvedScheme } = useTheme();
  const t = forgeTheme(resolvedScheme);
  const fonts = useCodexFonts();
  const insets = useScreenInsets();

  const resolvedInitialTab: Exclude<TaskBucket, "todo"> = initialTab === "todo" ? "running" : initialTab;
  const [tab, setTab] = useState<Exclude<TaskBucket, "todo">>(resolvedInitialTab);
  const [detailKey, setDetailKey] = useState<string | undefined>(initialItemKey);
  const [enteredDirect] = useState<boolean>(Boolean(initialItemKey));
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);

  useEffect(() => {
    if (initialTab !== "todo") setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (initialItemKey !== undefined) setDetailKey(initialItemKey);
  }, [initialItemKey]);

  const readable = useMemo(
    () => new Set(snapshot.sources.filter((s) => s.status === "complete" || s.status === "partial").map((s) => s.key)),
    [snapshot.sources],
  );
  const full = snapshot.sources.length > 0 && snapshot.sources.every((s) => s.status === "complete");
  const readableItems = useMemo(
    () => snapshot.items.filter((item) => readable.has(item.sourceKey)),
    [readable, snapshot.items],
  );

  const counts = useMemo(() => {
    const c = { running: 0, waiting: 0, paused: 0, done: 0 };
    for (const item of readableItems) {
      if (item.bucket in c) c[item.bucket as keyof typeof c] += 1;
    }
    return c;
  }, [readableItems]);

  const formatCount = (n: number) => (full ? String(n) : n > 0 ? `${n}+` : "0");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return readableItems.filter((item) => {
      if (item.bucket !== tab) return false;
      if (!q) return true;
      return [item.title, item.source, item.step ?? "", item.state].join(" ").toLowerCase().includes(q);
    });
  }, [query, readableItems, tab]);

  const detailItem = useMemo(
    () => (detailKey ? readableItems.find((i) => i.key === detailKey) : undefined),
    [detailKey, readableItems],
  );

  // ==================== Layer 3 · Direct Task Detail View ====================
  if (detailKey) {
    const percent = detailItem ? taskPercent(detailItem) : undefined;
    const isBot = detailItem?.origin.kind === "bot";
    const accent = isBot ? t.purple : detailItem?.bucket === "done" ? t.greenText : detailItem?.bucket === "paused" ? t.amberText : t.brand;
    const backLabel = enteredDirect ? "工作台" : "任务";
    const handleDetailBack = () => {
      if (enteredDirect) onBack();
      else setDetailKey(undefined);
    };

    return (
      <View style={{ flex: 1, backgroundColor: t.pageBg, ...screenEdges(insets) }}>
        <View style={[styles.topBar, { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.hairline }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`返回${backLabel}`}
            onPress={handleDetailBack}
            style={({ pressed }) => [styles.backBtn, { opacity: pressed ? 0.65 : 1 }]}
          >
            <ChevronLeftIcon size={18} color={t.text} />
            <Text style={text(fonts.body - 1, { color: t.text, weight: "500" })}>{backLabel}</Text>
          </Pressable>
          <Text accessibilityRole="header" style={text(fonts.title - 1, { color: t.text, weight: "700", flex: 1, textAlign: "center", paddingRight: 52 })}>
            任务详情
          </Text>
        </View>

        {!detailItem ? (
          <View style={styles.emptyWrap}>
            <Text style={text(fonts.small, { color: t.textSecondary })}>该任务已结束或当前无法核实</Text>
          </View>
        ) : (
          <View style={{ padding: 18, gap: 14 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
              {detailItem.bucket === "running" ? (
                <TaskProgressRing24 percent={percent} color={accent} active />
              ) : (
                <View style={{ width: 24, height: 24, alignItems: "center", justifyContent: "center" }}>
                  {detailItem.bucket === "waiting"
                    ? <ClockMicroIcon size={18} color={t.textSecondary} />
                    : detailItem.bucket === "paused"
                      ? <PauseIcon size={18} color={t.amberText} />
                      : <CheckCircleMicroIcon size={18} color={t.greenText} />}
                </View>
              )}
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={text(fonts.header - 1, { color: t.text, weight: "700", lineHeight: 23 })}>
                  {detailItem.title}
                </Text>
                <Text style={text(fonts.tiny + 0.5, { color: t.textSecondary, marginTop: 3 })}>
                  {[detailItem.source, detailItem.state].filter(Boolean).join(" · ")}
                </Text>
              </View>
              <Text style={text(fonts.body, { color: accent, weight: "700", fontVariant: ["tabular-nums"] })}>
                {detailItem.bucket === "running"
                  ? (percent !== undefined ? `${percent}%` : "运行中")
                  : detailItem.bucket === "done"
                    ? "完成"
                    : detailItem.bucket === "paused"
                      ? (percent !== undefined ? `${percent}%` : "暂停")
                      : "排队"}
              </Text>
            </View>

            <View style={[styles.detailCard, { backgroundColor: t.cardBg, borderColor: t.cardBorder }]}>
              <Text style={text(fonts.tiny, { color: t.textSecondary, marginBottom: 5 })}>
                {`当前阶段 · ${detailItem.step || detailItem.state}`}
              </Text>
              {detailItem.total !== undefined && detailItem.total > 0 && detailItem.completed !== undefined ? (
                <Text style={text(fonts.small + 0.5, { color: t.text, lineHeight: 21, fontVariant: ["tabular-nums"] })}>
                  {`已完成 ${detailItem.completed} / ${detailItem.total} 项步骤`}
                </Text>
              ) : (
                <Text style={text(fonts.small + 0.5, { color: t.text, lineHeight: 21 })}>
                  {detailItem.step || `${detailItem.source} · ${detailItem.state}`}
                </Text>
              )}
              {detailItem.updatedAt ? (
                <Text style={text(fonts.tiny, { color: t.textTertiary, marginTop: 8, fontVariant: ["tabular-nums"] })}>
                  {`最近更新 · ${formatForgeRelativeTime(detailItem.updatedAt)}`}
                </Text>
              ) : null}
            </View>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="进入所属会话"
              disabled={openingKey === detailItem.key}
              onPress={() => onOpenItem(detailItem)}
              style={({ pressed }) => [
                styles.enterBtn,
                {
                  backgroundColor: t.softSurface,
                  borderColor: t.hairline,
                  opacity: openingKey === detailItem.key ? 0.5 : pressed ? 0.75 : 1,
                },
              ]}
            >
              <Text style={text(fonts.small + 0.5, { color: t.text, weight: "600" })}>
                {detailItem.origin.kind === "bot" && detailItem.origin.taskId ? "打开原任务" : "进入所属会话"}
              </Text>
            </Pressable>
          </View>
        )}
      </View>
    );
  }

  // ==================== Layer 2 · Full-Bleed Minimal Task Stream ====================
  return (
    <View style={{ flex: 1, backgroundColor: t.pageBg, ...screenEdges(insets) }}>
      <View style={styles.topBar}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="返回工作台"
          onPress={onBack}
          style={({ pressed }) => [styles.backBtn, { opacity: pressed ? 0.65 : 1 }]}
        >
          <ChevronLeftIcon size={18} color={t.text} />
          <Text style={text(fonts.body - 1, { color: t.text, weight: "500" })}>工作台</Text>
        </Pressable>
        <Text accessibilityRole="header" style={text(fonts.title - 0.5, { color: t.text, weight: "700", flex: 1, textAlign: "center", paddingRight: 10 })}>
          任务
        </Text>
        <View style={styles.topActions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={searchOpen ? "收起搜索" : "搜索任务"}
            onPress={() => {
              setSearchOpen((prev) => {
                const next = !prev;
                if (next) setTimeout(() => inputRef.current?.focus(), 40);
                return next;
              });
            }}
            style={[styles.iconBtn, searchOpen ? { backgroundColor: t.brandSoft } : null]}
          >
            <SearchIcon size={17} color={searchOpen ? t.brand : t.text} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="刷新任务"
            disabled={busy}
            onPress={onRefresh}
            style={({ pressed }) => [styles.iconBtn, { opacity: pressed || busy ? 0.55 : 1 }]}
          >
            <RefreshIcon size={16} color={t.text} />
          </Pressable>
        </View>
      </View>

      {searchOpen ? (
        <View style={styles.searchWrap}>
          <View style={[styles.searchField, { backgroundColor: t.softSurface, borderColor: t.hairline }]}>
            <SearchIcon size={15} color={t.textTertiary} />
            <TextInput
              ref={inputRef}
              accessibilityLabel="搜索任务标题、电脑、Bot 或阶段"
              value={query}
              onChangeText={setQuery}
              placeholder="搜索任务标题、电脑、Bot 或阶段"
              placeholderTextColor={t.textTertiary}
              style={[text(fonts.small, { color: t.text }), { flex: 1, paddingVertical: 6 }]}
            />
            {query ? (
              <Pressable accessibilityRole="button" accessibilityLabel="清空搜索" onPress={() => setQuery("")} style={{ padding: 4 }}>
                <CloseIcon size={14} color={t.textTertiary} />
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}

      <View style={[styles.tabsRow, { borderBottomColor: t.hairline }]}>
        {TASK_TABS.map(({ key, label }) => {
          const active = tab === key;
          return (
            <Pressable
              key={key}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              onPress={() => setTab(key)}
              style={[styles.tabBtn, { borderBottomColor: active ? t.brand : "transparent" }]}
            >
              <Text numberOfLines={1} style={text(fonts.small + 0.5, { color: active ? t.text : t.textSecondary, weight: active ? "600" : "500" })}>
                {label}
              </Text>
              <Text style={text(fonts.micro + 0.5, { color: active ? t.brand : t.textTertiary, weight: "600", fontVariant: ["tabular-nums"] })}>
                {formatCount(counts[key])}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <FlatList<HomeTask>
        data={filtered}
        keyExtractor={(item) => item.key}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: 32 + insets.bottom }}
        refreshControl={<RefreshControl refreshing={busy} onRefresh={onRefresh} colors={[t.brand]} tintColor={t.brand} />}
        ListEmptyComponent={
          <View style={styles.emptyWrap}>
            <Text style={text(fonts.small, { color: t.textSecondary })}>当前分类下暂无任务</Text>
          </View>
        }
        renderItem={({ item: task }) => {
          const percent = taskPercent(task);
          const isBot = task.origin.kind === "bot";
          const valColor = isBot
            ? t.purple
            : task.bucket === "done"
              ? t.greenText
              : task.bucket === "paused"
                ? t.amberText
                : percent === undefined && task.bucket === "running"
                  ? t.greenText
                  : t.brand;
          const rightVal = task.bucket === "running"
            ? (percent !== undefined ? `${percent}%` : "运行中")
            : task.bucket === "done"
              ? "完成"
              : task.bucket === "paused"
                ? (percent !== undefined ? `${percent}%` : "暂停")
                : "排队";
          const sub = [task.source, task.step || task.state].filter(Boolean).join(" · ");

          return (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${task.title}，${sub}，${rightVal}`}
              onPress={() => setDetailKey(task.key)}
              style={({ pressed }) => [
                styles.taskRow,
                { borderBottomColor: t.hairline },
                pressed ? { backgroundColor: t.pressRow } : null,
              ]}
            >
              {task.bucket === "running" ? (
                <TaskProgressRing24 percent={percent} color={valColor} active />
              ) : (
                <View style={{ width: 24, height: 24, alignItems: "center", justifyContent: "center" }}>
                  {task.bucket === "waiting"
                    ? <ClockMicroIcon size={18} color={t.textSecondary} />
                    : task.bucket === "paused"
                      ? <PauseIcon size={18} color={t.amberText} />
                      : <CheckCircleMicroIcon size={18} color={t.greenText} />}
                </View>
              )}
              <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                <Text numberOfLines={2} style={text(fonts.body - 0.5, { color: t.text, weight: "600", lineHeight: 20 })}>
                  {task.title}
                </Text>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  {isBot ? <BotMicroIcon size={12} color={t.textSecondary} /> : <MonitorIcon size={12} color={t.textSecondary} />}
                  <Text numberOfLines={1} style={text(fonts.tiny, { color: t.textSecondary, flexShrink: 1 })}>
                    {sub}
                  </Text>
                </View>
              </View>
              <View style={{ alignItems: "flex-end", gap: 3 }}>
                <Text style={text(fonts.tiny + 0.5, { color: valColor, weight: "600", fontVariant: ["tabular-nums"] })}>
                  {rightVal}
                </Text>
                {task.updatedAt ? (
                  <Text style={text(fonts.micro, { color: t.textTertiary, fontVariant: ["tabular-nums"] })}>
                    {formatForgeRelativeTime(task.updatedAt)}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          );
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  topBar: {
    height: 50,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
  },
  backBtn: {
    height: 38,
    paddingHorizontal: 6,
    borderRadius: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  topActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  searchWrap: {
    paddingHorizontal: 16,
    paddingBottom: 10,
  },
  searchField: {
    height: 36,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 11,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  tabsRow: {
    flexDirection: "row",
    paddingHorizontal: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  tabBtn: {
    flex: 1,
    height: 40,
    borderBottomWidth: 2,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
  },
  taskRow: {
    paddingHorizontal: 16,
    paddingVertical: 13,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  detailCard: {
    paddingHorizontal: 14,
    paddingVertical: 13,
    borderRadius: 14,
    borderWidth: 1,
  },
  enterBtn: {
    height: 40,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyWrap: {
    paddingHorizontal: 20,
    paddingVertical: 52,
    alignItems: "center",
  },
});
