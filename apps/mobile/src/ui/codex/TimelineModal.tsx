import { useMemo, useRef, useState, type ComponentRef } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { SessionTimelineValue, TimelineAction, TimelineAnnotation, TimelineTarget } from "@dsh-mobile/protocol";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { KeyboardViewport } from "../hooks/KeyboardViewport.tsx";
import { screenEdges, useScreenInsets } from "../hooks/useScreenInsets.ts";
import { ArrowUpIcon, RefreshIcon } from "./icons.tsx";
import { MarkdownBlock } from "./MarkdownBlock.tsx";
import { text } from "./Primitives.tsx";
import { currentTree, targetKey, taskModel } from "./TimelineModel.ts";
import { TimelineReportChart, TimelineReportDetail } from "./TimelineReportChart.tsx";
import { TimelineTaskDetail, TimelineTasks } from "./TimelineTasks.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";
import { TopBar, TopBarBackButton, TopBarTitle } from "./TopBar.tsx";

type Target = Exclude<TimelineTarget, { kind: "tree" }>;
interface Props {
  view: SessionTimelineValue;
  onClose: () => void;
  onEdit?: (action: TimelineAction) => Promise<void>;
  onRefresh?: () => Promise<void>;
}

export function TimelineModal(props: Props) {
  return <TimelinePage key={props.view.sessionId} {...props} />;
}

function TimelinePage({ view, onClose, onEdit, onRefresh }: Props) {
  const { reduceMotion } = useTheme();
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const [tab, setTab] = useState<"tasks" | "reports">();
  const reports = tab === "reports";
  const [selection, setSelection] = useState<string>();
  const [path, setPath] = useState<Target[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const locked = useRef(false);
  const detailScroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const target = path.at(-1);
  const key = target ? targetKey(target) : "";
  const draft = drafts[key] ?? "";
  const tree = target?.kind === "task" ? view.trees.find(t => t.id === target.tree)
    : view.trees.find(t => t.id === selection) ?? currentTree(view);
  const model = useMemo(() => taskModel(tree), [tree]);
  const row = target?.kind === "task" ? model.byId.get(target.task) : undefined;
  const report = target?.kind === "report" ? view.reports.find(r => r.id === target.report) : undefined;
  const notes = useMemo(() => view.annotations.filter(note => targetKey(note.target) === key), [view.annotations, key]);
  const editable = !!(row || report) && view.enabled && !view.error && !!onEdit;
  const muted = text(fonts.small, { color: colors.textSecondary });
  const back = () => {
    if (target) setPath(previous => previous.slice(0, -1));
    else onClose();
  };
  const openReport = (id: string) => setPath(previous => {
    const seen = previous.findIndex(t => t.kind === "report" && t.report === id);
    return seen < 0 ? [...previous, { kind: "report", report: id }] : previous.slice(0, seen + 1);
  });
  const run = async (action?: TimelineAction) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setFailure("");
    try {
      if (!action) await onRefresh?.();
      else if (editable && onEdit) {
        const submittedFrom = detailScroll.current;
        await onEdit(action);
        if (action.action === "annotate") {
          setDrafts(previous => previous[key] === draft ? { ...previous, [key]: "" } : previous);
          requestAnimationFrame(() => {
            if (submittedFrom === detailScroll.current) submittedFrom?.scrollToEnd({ animated: !reduceMotion });
          });
        }
      }
    } catch {
      setFailure(action ? "操作结果未确认，请刷新核对后再试。" : "暂时无法刷新时间线，请稍后重试。");
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };
  const warning = failure || view.error || (!view.enabled ? "当前会话已关闭时间线" : view.notification === "unknown"
    ? "已保存，通知智能体的结果未确认。" : view.truncated ? "当前仅展示部分时间线记录。" : "");
  const sendable = !busy && !!draft.trim() && draft.trim().length <= 4000;
  return <Modal visible statusBarTranslucent animationType={reduceMotion ? "none" : "slide"} onRequestClose={back}>
    <View style={{ flex: 1, backgroundColor: colors.bg, ...screenEdges(insets), paddingBottom: insets.bottom }}>
      <KeyboardViewport>
        <TopBar>
          <TopBarBackButton onPress={back} />
          <TopBarTitle title={!target ? "时间线" : target.kind === "task" ? "任务详情" : "报告详情"}
            subtitle={target?.kind === "report" ? undefined : tree?.title} />
          {onRefresh && <Pressable style={styles.icon} accessibilityLabel="刷新时间线" accessibilityRole="button"
            accessibilityState={{ busy }} disabled={busy} onPress={() => void run()}>
            <RefreshIcon color={busy ? colors.textTertiary : colors.text} />
          </Pressable>}
        </TopBar>
        {!!warning && <Text accessibilityLiveRegion="polite" numberOfLines={3} style={text(fonts.small, {
          color: colors.warn, paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.xs,
        })}>{warning}</Text>}
        {/* Keep the chart and task list mounted beneath a detail, preserving zoom and scroll offset. */}
        <View style={{ flex: 1 }}>
          <View style={{ flex: 1 }} pointerEvents={target ? "none" : "auto"} accessibilityElementsHidden={!!target}
            importantForAccessibility={target ? "no-hide-descendants" : "auto"}>
            <View accessibilityRole="tablist" style={[styles.tabs, { borderColor: colors.border }]}>
              {["任务进度", "进展报告"].map((title, index) => {
                const selected = reports === (index === 1);
                return <Pressable key={title} accessibilityRole="tab" accessibilityState={{ selected }}
                  onPress={() => { if (!selected) setTab(index === 1 ? "reports" : "tasks"); }} style={styles.tab}>
                  <Text style={text(fonts.body, { color: selected ? colors.text : colors.textSecondary, weight: selected ? "600" : "400",
                    paddingVertical: 10, borderBottomWidth: 2, borderColor: selected ? colors.text : "transparent" })}>{title}</Text>
                </Pressable>;
              })}
            </View>
            {/* Keep both native scroll views measured after the first visit. */}
            <View style={{ flex: 1 }}>
              <View style={[StyleSheet.absoluteFill, { opacity: reports ? 0 : 1 }]} pointerEvents={reports ? "none" : "auto"}
                accessibilityElementsHidden={reports} importantForAccessibility={reports ? "no-hide-descendants" : "auto"}>
                <TimelineTasks key={tree?.id} tree={tree} trees={view.trees} select={setSelection} model={model}
                  open={task => { if (tree) setPath([{ kind: "task", tree: tree.id, task }]); }} />
              </View>
              {tab && <View style={[StyleSheet.absoluteFill, { opacity: reports ? 1 : 0 }]} pointerEvents={reports ? "auto" : "none"}
                accessibilityElementsHidden={!reports} importantForAccessibility={reports ? "auto" : "no-hide-descendants"}>
                <TimelineReportChart view={view} onOpen={openReport} />
              </View>}
            </View>
          </View>
          {target && <View key={key} style={[StyleSheet.absoluteFill, { backgroundColor: colors.bg }]}>
            <ScrollView ref={detailScroll} keyboardShouldPersistTaps="handled" style={{ flex: 1 }} contentContainerStyle={styles.content}>
              {row && tree ? <TimelineTaskDetail tree={tree} row={row} notes={view.annotations} busy={busy} edit={editable ? run : undefined} />
                : report ? <TimelineReportDetail view={view} report={report} onOpen={openReport} />
                  : <Text style={muted}>当前记录已不可用，请返回后刷新。</Text>}
              {(row || report) && <TimelineDiscussion notes={notes} />}
            </ScrollView>
            {editable ? <View style={[styles.composer, { borderTopColor: colors.border }]}>
              <TextInput multiline value={draft} editable={!busy} accessibilityLabel="讨论留言" placeholderTextColor={colors.textTertiary}
                placeholder={row ? "针对此任务留言…" : "针对这份报告留言…"}
                onChangeText={value => setDrafts(previous => ({ ...previous, [key]: value }))}
                style={[styles.input, text(fonts.body, { color: colors.text, backgroundColor: colors.bgRow })]} />
              <Pressable disabled={!sendable} accessibilityRole="button" accessibilityLabel="发送留言" accessibilityState={{ disabled: !sendable }}
                style={styles.icon} onPress={() => void run({ action: "annotate", target, text: draft.trim() })}>
                <View style={[styles.send, { backgroundColor: sendable ? colors.text : colors.bgPill }]}>
                  <ArrowUpIcon color={sendable ? colors.invert : colors.textSecondary} />
                </View>
              </Pressable>
            </View> : <Text style={[muted, { textAlign: "center", padding: metrics.space.sm }]}>当前仅可查看</Text>}
            {draft.trim().length > 4000 && <Text style={[muted, { color: colors.warn }]}>留言不能超过 4000 个字符</Text>}
          </View>}
        </View>
      </KeyboardViewport>
    </View>
  </Modal>;
}

function TimelineDiscussion({ notes }: { notes: TimelineAnnotation[] }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const muted = text(fonts.small, { color: colors.textSecondary });
  const outcomes = { applied: "已生效", completed: "任务已完成", unavailable: "目标不可用", answered: "已回复，变更未确认", superseded: "已被后续请求替代" };
  const deliveries = { sending: "正在发送", accepted: "已送达，等待确认", unknown: "送达结果未知" };
  return <View style={[styles.discussion, { borderTopColor: colors.border }]}>
    <Text accessibilityRole="header" style={text(fonts.body, { color: colors.text, weight: "600" })}>讨论 · {notes.length}</Text>
    {!notes.length && <Text style={muted}>暂无讨论</Text>}
    {notes.map(({ id, createdAt, text: message, reply, control }) => <View key={id} style={{ gap: metrics.space.sm }}>
      <Text style={[muted, { alignSelf: "flex-end" }]}>我 · {new Date(createdAt).toLocaleString()}</Text>
      <Text selectable style={[styles.bubble, text(fonts.body, { backgroundColor: colors.bubbleSelf, color: colors.bubbleSelfInk })]}>{message}</Text>
      {control && <Text style={muted}>{control.action === "pause" ? "暂停" : "继续"} · {control.outcome ? outcomes[control.outcome.status] : deliveries[control.delivery]}</Text>}
      {reply && <><Text style={muted}>DSH · {new Date(reply.createdAt).toLocaleString()}</Text><MarkdownBlock source={reply.text} /></>}
    </View>)}
  </View>;
}

const styles = StyleSheet.create({
  icon: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  tabs: { flexDirection: "row", borderBottomWidth: StyleSheet.hairlineWidth },
  tab: { flex: 1, alignItems: "center", justifyContent: "center", minHeight: 44 },
  content: { padding: metrics.space.lg, gap: metrics.space.md },
  composer: { flexDirection: "row", gap: metrics.space.sm, alignItems: "flex-end", padding: metrics.space.sm, borderTopWidth: StyleSheet.hairlineWidth },
  input: { flex: 1, minHeight: 44, maxHeight: 120, paddingHorizontal: metrics.space.lg, paddingVertical: 10, borderRadius: 20 },
  send: { height: 36, width: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  discussion: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: metrics.space.md, gap: metrics.space.md },
  bubble: { alignSelf: "flex-end", maxWidth: "88%", padding: metrics.space.md, borderRadius: metrics.radius.card, borderBottomRightRadius: 4 },
});
