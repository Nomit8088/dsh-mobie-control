import { useEffect, useMemo, useRef, useState, type ComponentRef, type Ref } from "react";
import { AccessibilityInfo, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { taskPercent, taskSourceLabel, type HomeTask, type HomeTaskSnapshot, type TaskBucket } from "../../store/home-tasks.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { BotAvatar } from "./BotAvatar.tsx";
import { CardIconTile } from "./FileTypeBadge.tsx";
import { AlertCircleIcon, ChevronRightIcon, ClockIcon, FileIcon, MailIcon, MonitorIcon, OfflineIcon, PauseIcon, PencilIcon,
  PermissionReadOnlyIcon, QuestionCircleIcon, SuccessIcon } from "./icons.tsx";
import { BusyIndicator, PulseView, RotatingChevron } from "./Motion.tsx";
import { HomeDualDashboard, type HomeForgeDashboardProps } from "./HomeDualDashboard.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export interface TaskEntryProps {
  snapshot: HomeTaskSnapshot;
  offline?: boolean;
  listSyncedAt?: number;
  openingKey: string | null;
  onOpenItem: (item: HomeTask, presentation?: "sheet" | "full", group?: boolean) => void;
}

export const bucketNames = { todo: "待我处理", running: "正在执行", waiting: "等待", paused: "暂停", done: "已完成" } as const;
const footerBuckets = [["waiting", ClockIcon], ["paused", PauseIcon], ["done", SuccessIcon]] as const;
const taskColors = {
  light: [["#4665DC", "#EBF0FF"], ["#078470", "#E5F7F1"], ["#7553C6", "#F3EFFF"]],
  dark: [["#A3B4FF", "#253357"], ["#71D8BB", "#143A33"], ["#C5B6FF", "#342A49"]],
} as const;

/** Filter the shared, already deduplicated items. A partial source gives only a lower bound. */
export function taskView(snapshot: HomeTaskSnapshot, filter?: string, offline = false) {
  const sources = snapshot.sources.filter(source => !filter || source.key === filter);
  const readable = new Set(sources.filter(s => !offline && (s.status === "complete" || s.status === "partial")).map(s => s.key));
  const full = !offline && sources.length > 0 && sources.every(s => s.status === "complete");
  const groups: Record<TaskBucket, HomeTask[]> = { todo: [], running: [], waiting: [], paused: [], done: [] };
  let loaded = 0;
  for (const task of snapshot.items) {
    if (!readable.has(task.sourceKey) && !(task.targetHost && filter === `host:${task.targetHost.hostId}`
      && readable.has(filter) && snapshot.sources.some(s => s.key === task.sourceKey && (s.status === "complete" || s.status === "partial")))) continue;
    groups[task.bucket].push(task);
    loaded++;
  }
  const hosts = sources.filter(s => s.key.startsWith("host:") && s.key !== "host:directory");
  const unavailable = hosts.filter(s => s.status === "offline");
  const checked = hosts.filter(s => readable.has(s.key)).length;
  const hostStatus = hosts.some(s => s.status === "partial") ? "已读取" : "已核实";
  const coverage = sources.some(s => s.status !== "complete" && s.status !== "offline") ? ` · 部分可用，已加载 ${loaded} 项` : "";
  const disconnected = unavailable.length === 1 ? `${unavailable[0]!.label} 离线` : `${unavailable.length} 台离线`;
  const warning = offline ? "离线 · 仅读本机记录" : full ? "" : !sources.length ? "暂无可核实的来源"
    : unavailable.length && checked ? `${hostStatus} ${checked}/${hosts.length} 台电脑 · ${disconnected}${coverage}`
    : sources.every(s => s.status === "offline") ? "全部离线，任务待核实"
    : !readable.size ? (sources.some(s => s.status === "loading") ? "正在核实任务…" : "来源不可用，任务待核实")
    : `部分可用 · 已读取 ${readable.size}/${sources.length} 个来源，已加载 ${loaded} 项`;
  // Use the unfiltered directory order so selecting one device never recolours its tasks.
  const order = new Map(snapshot.sources.map((s, i) => [s.key, i]));
  return {
    groups, warning, offline, hasOfflineHost: unavailable.length > 0,
    count: (n: number) => full ? String(n) : n ? `${n}+` : "—",
    tone: (item: HomeTask) => item.origin.kind === "bot" ? 2 as const : (order.get(item.sourceKey) ?? 0) % 2 ? 1 as const : 0 as const,
  };
}

type TaskView = ReturnType<typeof taskView>;
type Tone = ReturnType<TaskView["tone"]>;
type Button = ComponentRef<typeof Pressable>;

export function TaskNotice({ view, listSyncedAt, onPress }: { view: TaskView; listSyncedAt?: number; onPress?: () => void }) {
  const fonts = useCodexFonts();
  const colors = useCodexColors();
  if (!view.warning) return null;
  if (!view.offline && !view.hasOfflineHost) {
    return <Text style={text(fonts.tiny, { color: colors.textSecondary, paddingVertical: 7 })}>{view.warning}</Text>;
  }
  const label = view.offline && listSyncedAt ? `离线 · 会话列表上次同步 ${new Date(listSyncedAt).toLocaleString()} · 仅读本机记录` : view.warning;
  return <Pressable accessibilityRole={onPress ? "button" : "text"} accessibilityLabel={label} disabled={!onPress} onPress={onPress}
    style={({ pressed }) => [styles.row, { minHeight: 46, marginVertical: 7, borderRadius: 15, paddingHorizontal: 13, paddingVertical: 8,
      backgroundColor: colors.v2Sand, opacity: pressed ? 0.7 : 1 }]}>
    <OfflineIcon size={16} color={colors.v2Amber} />
    <Text style={text(fonts.small, { color: colors.v2Amber, weight: "600", flex: 1 })}>{label}</Text>
    {!!onPress && <ChevronRightIcon size={14} color={colors.v2Amber} />}
  </Pressable>;
}

function taskLabel(item: HomeTask) {
  const percent = taskPercent(item);
  return [item.source, item.title, item.state, item.step, percent !== undefined && `加权进度 ${percent}%`,
    item.reply ? "返回原话题" : item.bucket === "todo" ? "打开原始请求" : "查看任务详情"].filter(Boolean).join("，");
}

const circumference = Math.PI * 50;
function RunningDots({ active, ink, size }: { active: boolean; ink: string; size: number }) {
  return <PulseView active={active} duration={520} iterations={3} style={{ flexDirection: "row", gap: 3 }}>
    {[1, 0.68, 0.36].map(opacity => <View key={opacity} style={{ height: size, width: size, borderRadius: 3, backgroundColor: ink, opacity }} />)}
  </PulseView>;
}

function TaskMark({ item, tone, active }: { item: HomeTask; tone: Tone; active: boolean }) {
  const { resolvedScheme } = useTheme();
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [ink] = taskColors[resolvedScheme][tone];
  // The light blue/green rings need darker text on their tinted surfaces for 4.5:1 contrast.
  const numberInk = resolvedScheme === "dark" || tone === 2 ? ink : tone === 0 ? colors.replyActionInk : colors.v2Green;
  const percent = taskPercent(item);
  return <View importantForAccessibility="no-hide-descendants" style={styles.mark}>
    {percent === undefined ? <>
      {item.origin.kind === "bot" ? <BotAvatar name={item.source} avatar={item.avatar} size={39} /> : <MonitorIcon size={32} color={ink} />}
      <View style={{ marginTop: 4 }}><RunningDots active={active} ink={ink} size={5} /></View>
    </> : <>
      <Svg width={55} height={55} viewBox="0 0 55 55" style={StyleSheet.absoluteFill}>
        <Circle cx={27.5} cy={27.5} r={25} fill="none" stroke={ink} strokeWidth={4} opacity={0.14} />
        {percent > 0 && <Circle cx={27.5} cy={27.5} r={25} fill="none" stroke={ink} strokeWidth={4} strokeLinecap="round"
          strokeDasharray={[circumference * percent / 100, circumference]} transform="rotate(-90 27.5 27.5)" />}
      </Svg>
      <Text numberOfLines={1} adjustsFontSizeToFit style={text(fonts.body, { color: numberInk, maxWidth: 42, weight: "700", fontVariant: ["tabular-nums"] })}>{`${percent}%`}</Text>
    </>}
  </View>;
}

/** Opening an approval proves nothing about its settlement. Point out a different card, never submit it. */
export function useNextApproval(items: readonly HomeTask[], visible: boolean) {
  const opened = useRef<string | undefined>(undefined);
  const [previous, setPrevious] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (visible || !opened.current) return;
    setPrevious(opened.current);
    opened.current = undefined;
  }, [visible]);
  return {
    next: previous && items.find(item => item.todoKind === "approval" && item.key !== previous)?.key,
    remember(item: HomeTask) { opened.current = item.todoKind === "approval" ? item.key : undefined; },
    reset() { opened.current = undefined; setPrevious(undefined); },
  };
}

export function TaskRow({ item, tone, openingKey, onPress, buttonRef, nextApproval, active = true }: {
  item: HomeTask; tone: Tone; openingKey: string | null; onPress: () => void; buttonRef?: Ref<Button>; nextApproval?: boolean;
  active?: boolean;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { resolvedScheme } = useTheme();
  const [ink, surface] = taskColors[resolvedScheme][tone];
  const pending = item.bucket === "todo";
  const running = item.bucket === "running";
  const document = item.todoKind === "approval" && item.origin.kind === "host";
  const Icon = document ? FileIcon : item.todoKind === "approval" ? MailIcon : item.todoKind === "question" ? QuestionCircleIcon : AlertCircleIcon;
  const percent = running ? taskPercent(item) : undefined;
  const opening = openingKey === item.key;
  return <Pressable ref={buttonRef} accessibilityRole="button" accessibilityLabel={`${nextApproval ? "下一项审批，" : ""}${taskLabel(item)}`}
    accessibilityState={{ busy: opening, disabled: opening }} disabled={opening} onPress={onPress}
    style={({ pressed }) => [styles.row, { opacity: pressed ? 0.68 : 1 }]}>
    {pending && (item.origin.kind === "bot" && item.todoKind !== "approval" ? <BotAvatar size={34} name={item.source} avatar={item.avatar} /> : <CardIconTile tone={document ? "amber" : "blue"} size={34}>
      <Icon color={document ? colors.v2Amber : colors.replyActionInk} size={22} />
      {document && <PencilIcon size={14} color={colors.v2Amber} style={{ position: "absolute", bottom: 2, right: 1, backgroundColor: colors.v2Sand, borderRadius: 3 }} />}
    </CardIconTile>)}
    <View style={{ flex: 1, paddingVertical: 11, gap: 5, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.hairline }}>
      {nextApproval && <Text style={text(fonts.tiny, { color: colors.v2Amber, weight: "600" })}>下一项审批</Text>}
      <View style={styles.row}>
        <Text numberOfLines={2} style={text(fonts.body, { color: colors.text, flex: 1, weight: "600" })}>{item.title}</Text>
        {opening ? <BusyIndicator color={colors.textSecondary} /> : running ? <View style={[styles.row, { maxWidth: "45%", gap: 5 }]}>
          {percent === undefined && !item.planKey && !item.reply && <RunningDots active={active} ink={ink} size={4} />}
          <Text style={text(percent === undefined ? fonts.small : fonts.body, { color: ink, weight: "700", flexShrink: 1 })}>{percent !== undefined ? `${percent}%` : item.state}</Text>
        </View>
          : <ChevronRightIcon size={14} color={colors.textTertiary} />}
      </View>
      <Text numberOfLines={2} style={text(fonts.small, { color: colors.textSecondary })}>
        {[taskSourceLabel(item), !running && item.state !== "待审批" && item.state, item.step].filter(Boolean).join(" · ")}
      </Text>
      {percent !== undefined && <View style={{ height: 4, marginTop: 5, borderRadius: 2, backgroundColor: surface }}>
        <View style={{ height: 4, borderRadius: 2, backgroundColor: ink, width: `${percent}%` }} />
      </View>}
    </View>
  </Pressable>;
}

export function TaskTotals({ view, selected, onSelect, buttonRef, home = false }: {
  view: TaskView; selected?: TaskBucket; onSelect: (bucket: TaskBucket) => void;
  home?: boolean;
  buttonRef?: (key: string) => Ref<Button>;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { width, fontScale } = useWindowDimensions();
  const icons = width >= fonts.small * fontScale * 25;
  return <View style={styles.row}>
    {footerBuckets.map(([bucket, Icon]) => {
      if (home && !view.groups[bucket].length) return null;
      const current = bucket === selected;
      const ink = current ? colors.replyActionInk : colors.textSecondary;
      const count = view.count(view.groups[bucket].length);
      const spoken = count === "—" ? "数量待核实" : `${count.endsWith("+") ? `至少 ${view.groups[bucket].length}` : count} 项`;
      return <Pressable key={bucket} ref={buttonRef?.(bucket)} accessibilityRole="button" accessibilityState={{ selected: current }}
        accessibilityLabel={`${bucketNames[bucket]}，${spoken}，${current ? "返回总览" : "查看列表"}`}
        onPress={() => onSelect(bucket)} style={({ pressed }) => [styles.total, { backgroundColor: pressed || current ? colors.v2Tint : "transparent" }]}>
        {icons && <Icon size={15} color={ink} />}
        <Text style={text(fonts.small, { color: ink, flexShrink: 1, weight: current ? "600" : "400", textAlign: "center" })}>{`${bucketNames[bucket]} ${count}`}</Text>
      </Pressable>;
    })}
  </View>;
}

type HomeTaskSummaryProps = TaskEntryProps & {
  onOpenCenter: (bucket?: TaskBucket, initialItemKey?: string) => void;
  compact?: boolean;
  visible?: boolean;
  onShowComputers?: () => void;
  forge?: HomeForgeDashboardProps | undefined;
  onOpenTaskList?: ((bucket: TaskBucket, itemKey?: string) => void) | undefined;
};

export function HomeTaskSummary(props: HomeTaskSummaryProps) {
  if (props.compact) return <BotPendingSummary {...props} />;
  if (props.forge) {
    return (
      <HomeDualDashboard
        snapshot={props.snapshot}
        offline={props.offline}
        visible={props.visible}
        openingKey={props.openingKey}
        onOpenItem={props.onOpenItem}
        onOpenTaskList={props.onOpenTaskList ?? ((bucket, itemKey) => props.onOpenCenter(bucket, itemKey))}
        forge={props.forge}
      />
    );
  }
  return <LegacyHomeTaskSummary {...props} />;
}

function BotPendingSummary({ snapshot, offline, onOpenCenter, visible }: HomeTaskSummaryProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { width } = useWindowDimensions();
  const count = taskView(snapshot, undefined, offline).groups.todo.length;
  const trigger = useRef<Button>(null);
  const opened = useRef(false);
  useEffect(() => {
    if (!opened.current || !visible) return;
    opened.current = false;
    if (trigger.current) AccessibilityInfo.sendAccessibilityEvent(trigger.current, "focus");
  }, [visible]);
  if (!offline && !count) return null;
  return <View style={[styles.row, { marginHorizontal: width <= 360 ? 16 : 20, minHeight: 44,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.hairline }]}>
    {offline ? <Text style={text(fonts.tiny, { color: colors.textSecondary })}>离线 · 仅读本机记录</Text> :
      <Pressable ref={trigger} accessibilityRole="button" accessibilityLabel={`待处理 ${count}`}
        onPress={() => { opened.current = true; onOpenCenter("todo"); }}
        style={({ pressed }) => [styles.link, { opacity: pressed ? 0.65 : 1 }]}>
        <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>{`待处理 ${count}`}</Text>
        <ChevronRightIcon size={14} color={colors.textTertiary} />
      </Pressable>}
  </View>;
}

function LegacyHomeTaskSummary({ snapshot, openingKey, onOpenItem, onOpenCenter, visible = true,
  offline, listSyncedAt, onShowComputers }: HomeTaskSummaryProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { width, fontScale } = useWindowDimensions();
  const { resolvedScheme, motionPaused } = useTheme();
  const [allPending, setAllPending] = useState(false);
  const [allRunning, setAllRunning] = useState(false);
  const view = useMemo(() => taskView(snapshot, undefined, offline), [snapshot, offline]);
  const { todo, running } = view.groups;
  const approvals = todo.filter(i => i.todoKind === "approval");
  const pending = approvals.length ? approvals : todo;
  const approval = useNextApproval(approvals, visible);
  const buttons = useRef(new Map<string, Button>());
  const trigger = useRef<string | undefined>(undefined);
  const buttonRef = (key: string) => (button: Button | null) => {
    if (button) buttons.current.set(key, button);
    else buttons.current.delete(key);
  };
  useEffect(() => {
    if (!visible || !trigger.current) return;
    // Wait for the native modal to finish dismissing before returning TalkBack to the opener.
    const timer = setTimeout(() => {
      const target = buttons.current.get(trigger.current!) ?? buttons.current.get("all");
      if (target) AccessibilityInfo.sendAccessibilityEvent(target, "focus");
      trigger.current = undefined;
    }, motionPaused ? 0 : 210);
    return () => clearTimeout(timer);
  }, [visible, motionPaused]);
  const link = (label: string, bucket?: TaskBucket, accent = false) => {
    const ink = accent ? taskColors[resolvedScheme][0][0] : colors.textSecondary;
    return <Pressable ref={buttonRef(bucket ?? "all")} accessibilityRole="button" accessibilityLabel={label}
      onPress={() => { trigger.current = bucket ?? "all"; onOpenCenter(bucket); }}
      style={({ pressed }) => [styles.link, { opacity: pressed ? 0.65 : 1 }]}>
      <Text style={text(fonts.small, { color: ink, weight: accent ? "700" : "400" })}>{label}</Text>
      <ChevronRightIcon color={ink} />
    </Pressable>;
  };
  const more = (group: string, total: number, limit: number, expanded: boolean, toggle: (expanded: boolean) => void, ink: string) => {
    if (total <= limit) return null;
    const label = expanded ? "收起" : `再看 ${total - limit} 项${group}`;
    return <Pressable accessibilityRole="button" accessibilityLabel={expanded ? `收起${group}` : label}
      accessibilityState={{ expanded }} onPress={() => toggle(!expanded)}
      style={({ pressed }) => [styles.link, { justifyContent: "center", opacity: pressed ? 0.65 : 1 }]}>
      <Text style={text(fonts.small, { color: ink })}>{label}</Text>
      <RotatingChevron expanded={expanded} collapsedDeg={0} expandedDeg={180} color={ink} />
    </Pressable>;
  };
  const heading = (title: string, count: number) => <Text accessibilityRole="header" style={text(fonts.title, { color: colors.text, weight: "700", flex: 1 })}>
    {title}<Text style={text(fonts.body, { color: colors.textSecondary })}>{`  ${view.count(count)}`}</Text>
  </Text>;
  const columns = Math.min(running.length, width < fonts.body * fontScale * 14 ? 2 : 3);
  const rows = Math.ceil((allRunning ? running.length : Math.min(3, running.length)) / (columns || 1));
  const quiet = !pending.length && !running.length && !view.groups.waiting.length && !view.groups.paused.length;
  return <View style={{ marginHorizontal: width <= 360 ? metrics.space.lg : metrics.space.xl, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.hairline }}>
    <TaskNotice view={view} listSyncedAt={listSyncedAt} onPress={onShowComputers} />
    {quiet ? <View style={[styles.row, { justifyContent: todo.length ? "space-between" : "flex-end" }]}>
      {!!todo.length && link(`待处理 ${view.count(todo.length)}`, "todo")}{link("全部任务", undefined, true)}
    </View> : <>
      {pending.length > 0 && <>
        <View style={styles.row}>
          <PermissionReadOnlyIcon size={17} color={colors.v2Amber} />
          {heading(approvals.length ? "待审批" : "待处理", pending.length)}
          {link(todo.length > pending.length ? `全部待办 ${view.count(todo.length)}` : "全部待办", "todo")}
        </View>
        {(allPending ? pending : pending.slice(0, 2)).map(item => <TaskRow key={item.key} item={item} tone={view.tone(item)}
          buttonRef={buttonRef(item.key)} openingKey={openingKey} nextApproval={item.key === approval.next}
          onPress={() => { trigger.current = item.key; approval.remember(item); onOpenItem(item); }} />)}
        {more(approvals.length ? "审批" : "待办", pending.length, 2, allPending, setAllPending, colors.v2Amber)}
      </>}
      <View style={[styles.row, { justifyContent: "flex-end" }]}>
        {running.length > 0 ? heading(bucketNames.running, running.length) :
          <Text accessibilityRole="header" style={text(fonts.title, { color: colors.text, flex: 1, weight: "700" })}>任务</Text>}
        {link("全部任务", undefined, true)}
      </View>
      {Array.from({ length: rows }, (_, index) => <View key={index} style={[styles.cards, width <= 350 && { gap: 5 }]}>
        {Array.from({ length: columns }, (_, column) => {
          const i = index * columns + column;
          const item = running[i];
          if (!item || !allRunning && i >= 3) return <View key={column} style={{ flex: 1 }} />;
          const single = running.length === 1;
          const tone = view.tone(item);
          return <Pressable key={item.key} ref={buttonRef(item.key)} accessibilityRole="button" accessibilityLabel={taskLabel(item)}
            onPress={() => { trigger.current = item.key; onOpenCenter(undefined, item.key); }}
            style={({ pressed }) => [styles.card, single && styles.single, { backgroundColor: taskColors[resolvedScheme][tone][1], opacity: pressed ? 0.72 : 1 }]}>
            <TaskMark item={item} tone={tone} active={visible} />
            <View style={single ? styles.singleLabel : { gap: 4, width: "100%" }}>
              <Text numberOfLines={3} style={text(fonts.small, { color: colors.text, weight: "600", textAlign: single ? "left" : "center", flex: single ? 1 : undefined })}>{item.title}</Text>
              <Text numberOfLines={2} style={text(fonts.tiny, { color: colors.textSecondary, textAlign: single ? "right" : "center", maxWidth: single ? "42%" : "100%" })}>{item.source}</Text>
            </View>
          </Pressable>;
        })}
      </View>)}
      {more("执行中任务", running.length, 3, allRunning, setAllRunning, colors.replyActionInk)}
      <TaskTotals home view={view} buttonRef={buttonRef} onSelect={bucket => { trigger.current = bucket; onOpenCenter(bucket); }} />
    </>}
  </View>;
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  total: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5, minHeight: 44, borderRadius: 12 },
  link: { flexDirection: "row", alignItems: "center", gap: 4, minWidth: 44, minHeight: 44 },
  mark: { width: 55, height: 55, alignItems: "center", justifyContent: "center" },
  cards: { flexDirection: "row", gap: 9, paddingBottom: 7 },
  card: { flex: 1, alignItems: "center", paddingHorizontal: 5, paddingVertical: 13, gap: 8, borderRadius: metrics.radius.card },
  single: { flexDirection: "row", gap: 14, paddingVertical: 10, paddingHorizontal: 14 },
  singleLabel: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8 },
});
