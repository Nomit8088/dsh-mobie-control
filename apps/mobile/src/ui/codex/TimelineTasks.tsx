import { useEffect, useMemo, useState } from "react";
import { FlatList, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { TimelineAction, TimelineAnnotation, TimelineTree } from "@dsh-mobile/protocol";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, ClockIcon } from "./icons.tsx";
import { MarkdownBlock } from "./MarkdownBlock.tsx";
import { ActionButton, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";
import { statusLabels, taskControl, visibleTasks, type TaskRow, type taskModel } from "./TimelineModel.ts";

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
  const groups = useMemo(() => model.rows.filter(row => row.group), [model]);
  const [collapsed, setCollapsed] = useState(() => new Set(groups.filter(row => row.status !== "active").map(row => row.task.id)));
  const rows = useMemo(() => visibleTasks(model.rows, collapsed), [model, collapsed]);
  const muted = text(fonts.small, { color: colors.textSecondary });
  const anyClosed = groups.some(row => collapsed.has(row.task.id));
  return <FlatList data={rows} keyExtractor={row => row.task.id} contentContainerStyle={styles.content}
    ListHeaderComponent={<>
      {trees.length > 1 && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.line}>
        {trees.map(t => <Pressable key={t.id} accessibilityRole="button" accessibilityState={{ selected: tree?.id === t.id }}
          style={[styles.choice, { maxWidth: 220, backgroundColor: tree?.id === t.id ? colors.text : colors.bgRow }]}
          onPress={() => select(t.id)}>
          <Text numberOfLines={1} style={text(fonts.small, { color: tree?.id === t.id ? colors.invert : colors.text })}>{t.title}</Text>
        </Pressable>)}
      </ScrollView>}
      {tree && <View style={[styles.summary, { backgroundColor: colors.bgElevated }]}>
        <View style={styles.line}>
          <Text accessibilityRole="header" style={text(fonts.title, { flex: 1, color: colors.text, weight: "600" })}>{tree.title}</Text>
          <Text style={text(fonts.large, { weight: "700", color: colors.mentionInk })}>{percent(model.progress)}</Text>
        </View>
        <View accessibilityRole="progressbar" accessibilityLabel="任务树进度" accessibilityValue={{ text: percent(model.progress) }}
          style={{ height: 6, borderRadius: 3, backgroundColor: colors.border }}>
          <View style={{ height: 6, borderRadius: 3, width: `${model.progress * 100}%`, backgroundColor: colors.mentionInk }} />
        </View>
        <View style={[styles.line, { flexWrap: "wrap", justifyContent: "space-between" }]}>
          {model.counts.map(({ status, count }) => <Text key={status} style={[muted, status === "active" && { color: colors.mentionInk }]}>
            {statusLabels[status]} {count}
          </Text>)}
        </View>
        {!!tree.description && <Text selectable style={muted}>{tree.description}</Text>}
      </View>}
      <View style={[styles.line, { minHeight: 48 }]}>
        <Text style={text(fonts.body, { flex: 1, color: colors.text, weight: "600" })}>任务树</Text>
        {groups.length > 0 && <Pressable accessibilityRole="button" style={styles.choice}
          onPress={() => setCollapsed(new Set(anyClosed ? [] : groups.map(row => row.task.id)))}>
          <Text style={text(fonts.small, { color: colors.mentionInk })}>{anyClosed ? "全部展开" : "全部收起"}</Text>
        </Pressable>}
      </View>
    </>}
    ListEmptyComponent={<Text style={muted}>当前会话暂无任务，生成后将在这里显示。</Text>}
    renderItem={({ item: row }) => {
      const { task, group, depth, status } = row;
      const closed = collapsed.has(task.id);
      const ink = status === "active" ? colors.mentionInk : status === "blocked" ? colors.warn : colors.text;
      return <View style={[styles.line, { gap: 0, marginLeft: Math.min(depth, 4) * 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border }]}>
        {group && <Pressable accessibilityRole="button" accessibilityState={{ expanded: !closed }} style={styles.toggle}
          accessibilityLabel={`${closed ? "展开" : "收起"}${task.title}`} onPress={() => {
            const next = new Set(collapsed);
            if (closed) next.delete(task.id); else next.add(task.id);
            setCollapsed(next);
          }}>
          {closed ? <ChevronRightIcon color={colors.text} /> : <ChevronDownIcon color={colors.text} />}
        </Pressable>}
        <Pressable accessibilityRole="button" onPress={() => open(task.id)}
          style={({ pressed }) => [styles.line, { flex: 1, minHeight: 52, paddingVertical: 8, opacity: pressed ? 0.6 : 1 }]}>
          {!group && (status === "done" ? <CheckIcon color={colors.online} /> : <ClockIcon size={16} color={status === "pending" ? colors.textSecondary : ink} />)}
          <View style={{ flex: 1 }}>
            <Text numberOfLines={2} style={text(fonts.body, { color: ink, weight: group ? "600" : "400" })}>{task.title}</Text>
            <Text style={muted}>{statusLabels[status]}{row.priority ? ` · ${row.priority}` : ""}</Text>
          </View>
          {(group || status === "active") && <Text style={muted}>{percent(row.progress)}</Text>}
          <ChevronRightIcon color={colors.textTertiary} />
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
    <Text selectable style={text(fonts.large, { color: colors.text, weight: "600" })}>{task.title}</Text>
    <Text style={muted}>{statusLabels[status]} · {percent(row.progress)}{row.group ? "" : ` · ${task.done.join(" / ")} 步`}</Text>
    {!!task.description && <MarkdownBlock source={task.description} />}
    {!!task.note && <><Text style={heading}>最新进展</Text><MarkdownBlock source={task.note} /></>}
    {!!task.details && <><Text style={heading}>任务详情</Text><MarkdownBlock source={task.details} /></>}
    <Text style={heading}>优先级 · {row.priority ?? "未设置"}{!task.priority && row.priority ? "（继承）" : ""}</Text>
    {editable && <>
      <View style={[styles.line, { flexWrap: "wrap" }]}>
        {([null, "P0", "P1", "P2", "P3"] as const).map(priority => {
          const selected = priority === task.priority;
          return <Pressable key={priority ?? "auto"} accessibilityRole="button" accessibilityState={{ selected, disabled: busy }}
            disabled={busy || selected} style={[styles.choice, { backgroundColor: selected ? colors.text : colors.bgPill }]}
            onPress={() => edit({ action: "priority", tree: tree.id, task: task.id, priority })}>
            <Text style={text(fonts.small, { color: selected ? colors.invert : colors.text })}>{priority ?? (task.parent === null ? "默认" : "继承")}</Text>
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
  content: { padding: metrics.space.lg },
  line: { flexDirection: "row", alignItems: "center", gap: metrics.space.sm },
  choice: { minWidth: 44, minHeight: 44, justifyContent: "center", alignItems: "center", paddingHorizontal: 10, borderRadius: metrics.radius.chip },
  toggle: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  summary: { padding: metrics.space.lg, gap: metrics.space.md, borderRadius: metrics.radius.card, marginVertical: metrics.space.sm },
});
