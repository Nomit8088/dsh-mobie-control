import { useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { TimelineAction, TimelineAnnotation, TimelineTree } from "@dsh-mobile/protocol";
import { AlertCircleIcon, ChevronDownIcon, ChevronRightIcon, ClockIcon, PauseIcon, SuccessIcon } from "./icons.tsx";
import { MarkdownBlock } from "./MarkdownBlock.tsx";
import { ActionButton, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";
import { statusLabels, taskControl, visibleTasks, type TaskRow, type taskModel } from "./TimelineModel.ts";
import { reportTime } from "./TimelineReportLayout.ts";
import { stripMarkdownForPreview } from "./turn-scrubber-model.ts";

const percent = (progress: number) => `${Math.floor(progress * 100)}%`;

export function TimelineTasks({ tree, trees, select, model, open }: {
  tree?: TimelineTree;
  trees: TimelineTree[];
  select: (id: string) => void;
  model: ReturnType<typeof taskModel>;
  open: (id: string) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const choices = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const groups = useMemo(() => model.rows.filter(row => row.group), [model]);
  const [collapsed, setCollapsed] = useState(() => new Set(groups.filter(row => row.status === "done").map(row => row.task.id)));
  const rows = useMemo(() => visibleTasks(model.rows, collapsed), [model, collapsed]);
  const muted = text(fonts.small, { color: colors.textSecondary });
  const anyClosed = groups.some(row => collapsed.has(row.task.id));
  // Equal segments only represent equal-weight leaves. Nested or weighted work uses one continuous scale.
  const segments = !groups.length && model.total <= 8 && model.rows.every(row => row.task.timeShare === model.rows[0]?.task.timeShare)
    ? model.total : 1;
  const remaining = model.counts.filter(({ status }) => status !== "done");
  const today = new Date().toDateString();
  return <FlatList data={rows} keyExtractor={row => row.task.id} contentContainerStyle={styles.content}
    ListHeaderComponent={<View style={styles.summary}>
      {trees.length > 1 && <ScrollView ref={choices} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.line}>
        {trees.map((t, index) => <Pressable key={t.id} accessibilityRole="button" accessibilityState={{ selected: tree?.id === t.id }}
          accessibilityLabel={`任务树 ${index + 1}，${t.title}`}
          onLayout={tree?.id === t.id ? e => choices.current?.scrollTo({ x: Math.max(0, e.nativeEvent.layout.x - 16), animated: false }) : undefined}
          style={[styles.choice, { maxWidth: 220, backgroundColor: tree?.id === t.id ? colors.v2Tint : colors.v2Soft }]}
          onPress={() => select(t.id)}>
          <Text numberOfLines={2} style={text(fonts.small, { color: tree?.id === t.id ? colors.replyActionInk : colors.text, weight: "600" })}>
            {`${index + 1} · ${t.title}`}
          </Text>
        </Pressable>)}
      </ScrollView>}
      {model.total > 0 && <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 18, padding: metrics.space.lg, gap: 10 }}>
        <Text style={text(fonts.title, { color: colors.text, weight: "600" })}>{`已完成 ${model.completed} / ${model.total} 项`}</Text>
        <View style={styles.line} accessible accessibilityRole="progressbar"
          accessibilityLabel="加权进度" accessibilityValue={{ text: percent(model.progress) }}>
          <View style={{ flex: 1, flexDirection: "row", minWidth: 48, gap: 4 }}>
            {Array.from({ length: segments }, (_, i) => <View key={i} style={[styles.track, { backgroundColor: colors.border }]}>
              <View style={{ height: 5, borderRadius: 3, backgroundColor: colors.v2Green,
                width: `${Math.min(1, Math.max(0, model.progress * segments - i)) * 100}%` }} />
            </View>)}
          </View>
          <Text style={text(fonts.small, { color: colors.v2Green, weight: "600", fontVariant: ["tabular-nums"] })}>
            {`加权 ${percent(model.progress)}`}
          </Text>
        </View>
      </View>}
      {!!tree?.description.trim() && tree.description.trim() !== tree.title.trim() && <Text selectable style={muted}>{tree.description}</Text>}
      {(groups.length > 0 || remaining.length > 0) && <View style={[styles.line, { flexWrap: "wrap" }]}>
        {remaining.map(({ status, count }) => <Text key={status} style={[muted, status === "active" && { color: colors.replyActionInk },
          (status === "blocked" || status === "paused") && { color: colors.v2Amber }]}>
          {status === "active" && count > 1 ? `${count} 项并行中` : `${statusLabels[status]} ${count}`}
        </Text>)}
        {groups.length > 0 && <Pressable accessibilityRole="button" style={[styles.choice, { marginLeft: "auto", paddingHorizontal: 0 }]}
          onPress={() => setCollapsed(new Set(anyClosed ? [] : groups.map(row => row.task.id)))}>
          <Text style={text(fonts.small, { color: colors.replyActionInk, weight: "600" })}>{anyClosed ? "全部展开" : "全部收起"}</Text>
        </Pressable>}
      </View>}
    </View>}
    ListEmptyComponent={<Text style={[muted, { textAlign: "center", padding: metrics.space.lg }]}>暂无任务，生成后将在这里显示。</Text>}
    renderItem={({ item: row, index }) => {
      const { task, group, depth, status } = row;
      const closed = collapsed.has(task.id);
      const active = status === "active", done = status === "done";
      const ink = done ? colors.v2Green : active ? colors.replyActionInk : status === "blocked" || status === "paused" ? colors.v2Amber : colors.textSecondary;
      const level = Math.min(depth, 3);
      const next = rows[index + 1];
      const time = done && !group && task.updatedAt > 0 ? reportTime(task.updatedAt, new Date(task.updatedAt).toDateString() !== today) : "";
      const progress = group || active ? percent(row.progress) : "";
      const source = task.note || (done ? task.details : task.description || task.details);
      const summary = group || !source ? "" : stripMarkdownForPreview(source.slice(0, 300));
      const preview = summary === task.title ? "" : summary;
      const meta = [depth > 3 && `第 ${depth + 1} 层`, row.priority].filter(Boolean).join(" · ");
      const label = [`第 ${depth + 1} 层`, task.title, group && "由子任务汇总", statusLabels[status], progress,
        time && `更新于 ${time}`, row.priority, preview].filter(Boolean).join("，");
      return <View style={{ flexDirection: "row", paddingLeft: level * 18, paddingRight: metrics.space.md }}>
        {index > 0 && <View pointerEvents="none" style={[styles.branch, { left: 21 + Math.max(0, level - 1) * 18,
          width: level ? 8 : 0, height: level ? 28 : 15, borderColor: colors.border }]} />}
        {next && (!level || next.depth > depth) && <View pointerEvents="none" style={[styles.rail, { left: 21 + level * 18, backgroundColor: colors.border }]} />}
        {level > 0 && next && (level === 1 || next.depth >= depth) && <View pointerEvents="none" style={[styles.rail, {
          left: 21 + (level - 1) * 18, top: 28, backgroundColor: colors.border }]} />}
        {level > 1 && next && <View pointerEvents="none" style={[styles.rail, { left: 21, top: 0, backgroundColor: colors.border }]} />}
        {group ? <Pressable accessibilityRole="button" accessibilityState={{ expanded: !closed }} style={styles.marker}
          accessibilityLabel={`${closed ? "展开" : "收起"}${task.title}`} onPress={() => {
            const next = new Set(collapsed);
            if (closed) next.delete(task.id); else next.add(task.id);
            setCollapsed(next);
          }}>
          <View style={[styles.circle, { backgroundColor: active ? colors.v2Tint : colors.v2Soft }]}>
            {closed ? <ChevronRightIcon color={ink} /> : <ChevronDownIcon color={ink} />}
          </View>
        </Pressable> : <View style={styles.marker}>
          {active ? <View style={[styles.circle, { borderWidth: 2, borderColor: ink }]}>
            <View style={{ width: 11, height: 11, borderRadius: 6, backgroundColor: ink }} />
          </View> : done ? <SuccessIcon size={20} color={ink} />
            : status === "blocked" ? <AlertCircleIcon size={20} color={ink} /> : status === "paused" ? <PauseIcon size={20} color={ink} />
              : <ClockIcon size={19} color={ink} />}
        </View>}
        <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityHint="查看任务详情与讨论" onPress={() => open(task.id)}
          hitSlop={group ? undefined : { left: 44 }}
          style={({ pressed }) => [styles.task, { opacity: pressed ? 0.6 : 1 }]}>
          <View style={[styles.line, { flexWrap: "wrap", rowGap: 4 }]}>
            <Text numberOfLines={2} style={text(active ? fonts.header : fonts.title, { color: done ? colors.textSecondary : colors.text,
              weight: group || active ? "600" : "400", flexGrow: 1, flexBasis: "52%", minWidth: 0 })}>{task.title}</Text>
            <Text style={text(fonts.small, { color: ink, weight: active ? "600" : "400", fontVariant: ["tabular-nums"] })}>
              {[statusLabels[status], progress, time].filter(Boolean).join(" · ")}
            </Text>
            <ChevronRightIcon color={colors.textSecondary} size={12} />
          </View>
          {!!meta && <Text style={muted}>{meta}</Text>}
          {!!preview && <Text numberOfLines={active || status === "blocked" ? 3 : 1}
            style={text(fonts.small, { color: colors.textSecondary, lineHeight: Math.round(fonts.small * 1.65) })}>{preview}</Text>}
        </Pressable>
      </View>;
    }} />;
}

export function TimelineTaskDetail({ tree, row, notes, edit, busy }: {
  tree: TimelineTree;
  row: TaskRow;
  notes: TimelineAnnotation[];
  edit?: (action: TimelineAction) => void;
  busy: boolean;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { task, status } = row;
  const [now, setNow] = useState(Date.now);
  const { intent, verb, waiting, waitingUntil, label } = taskControl(row, tree, notes, Math.max(now, Date.now()));
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(120_000, Math.max(1, waitingUntil - Date.now())));
    return () => clearTimeout(timer);
  }, [waiting, waitingUntil, now]);
  const muted = text(fonts.small, { color: colors.textSecondary });
  const heading = text(fonts.body, { color: colors.text, weight: "600" });
  const editable = !!edit && status !== "done";
  return <>
    <Text selectable accessibilityRole="header" style={text(fonts.large, { color: colors.text, weight: "600" })}>{task.title}</Text>
    <Text style={muted}>{statusLabels[status]} · {percent(row.progress)}{row.group ? " · 由子任务汇总" : ` · ${task.done.join(" / ")} 步`}</Text>
    {task.updatedAt > 0 && <Text style={muted}>更新于 {reportTime(task.updatedAt, true)}</Text>}
    {!!task.note && <><Text style={heading}>{status === "done" ? "任务结果" : "最新进展"}</Text><MarkdownBlock source={task.note} /></>}
    {!!task.details && task.details !== task.note && <><Text style={heading}>{status === "done" && !task.note ? "任务结果" : "详细记录"}</Text><MarkdownBlock source={task.details} /></>}
    {!!task.description && task.description !== task.note && task.description !== task.details && <><Text style={heading}>任务说明</Text><MarkdownBlock source={task.description} /></>}
    <Text style={heading}>优先级 · {row.priority ?? "未设置"}{!task.priority && row.priority ? "（继承）" : ""}</Text>
    {editable && <>
      <View style={[styles.line, { flexWrap: "wrap" }]}>
        {([null, "P0", "P1", "P2", "P3"] as const).map(priority => {
          const selected = priority === task.priority;
          return <Pressable key={priority ?? "auto"} accessibilityRole="button" accessibilityState={{ selected, disabled: busy || selected }}
            disabled={busy || selected} style={[styles.choice, { backgroundColor: selected ? colors.v2Tint : colors.v2Soft }]}
            onPress={() => edit({ action: "priority", tree: tree.id, task: task.id, priority })}>
            <Text style={text(fonts.small, { color: selected ? colors.replyActionInk : colors.text, weight: selected ? "600" : "400" })}>{priority ?? (task.parent === null ? "默认" : "继承")}</Text>
          </Pressable>;
        })}
      </View>
      <ActionButton label={label} disabled={busy || waiting} onPress={() => edit({ action: "control", intent,
        target: { kind: "task", tree: tree.id, task: task.id }, text: `请${verb}任务「${task.title}」。` })} />
      <Text style={muted}>智能体将在安全节点处理请求，实际状态以任务进展为准。</Text>
    </>}
  </>;
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: metrics.space.sm, paddingBottom: metrics.space.xl },
  summary: { marginHorizontal: metrics.space.md, paddingTop: metrics.space.xl, paddingBottom: metrics.space.sm, gap: metrics.space.sm },
  line: { flexDirection: "row", alignItems: "center", gap: metrics.space.sm },
  track: { flex: 1, height: 5, borderRadius: 3 },
  choice: { minWidth: 44, minHeight: 44, justifyContent: "center", alignItems: "center", paddingHorizontal: 10, borderRadius: metrics.radius.chip },
  marker: { width: 44, height: 44, marginTop: 6, justifyContent: "center", alignItems: "center" },
  circle: { width: 20, height: 20, borderRadius: 10, justifyContent: "center", alignItems: "center" },
  branch: { position: "absolute", top: 0, borderLeftWidth: 1.5, borderBottomWidth: 1.5, borderBottomLeftRadius: 5 },
  rail: { position: "absolute", top: 41, bottom: 0, width: 1.5 },
  task: { flex: 1, minWidth: 0, minHeight: 60, paddingVertical: metrics.space.lg, paddingLeft: 2, gap: 5 },
});
