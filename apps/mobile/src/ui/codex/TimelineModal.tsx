import { useMemo, useRef, useState, type ComponentRef } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { SessionTimelineValue, TimelineAction, TimelineAnnotation, TimelineTarget } from "@dsh-mobile/protocol";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { KeyboardViewport } from "../hooks/KeyboardViewport.tsx";
import { screenEdges, useScreenInsets } from "../hooks/useScreenInsets.ts";
import { ArrowUpIcon, ChevronRightIcon, ListIcon, QuestionCircleIcon, RefreshIcon, ShieldIcon, TimelineIcon } from "./icons.tsx";
import { BusyIndicator } from "./Motion.tsx";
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
  pending?: { approvalCount: number; questionCount: number; locate: () => void };
}

export function TimelineModal(props: Props) {
  return <TimelinePage key={props.view.sessionId} {...props} />;
}

function TimelinePage({ view, onClose, onEdit, onRefresh, pending }: Props) {
  const { reduceMotion } = useTheme();
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const [tab, setTab] = useState<"tasks" | "reports">();
  const reports = tab === "reports";
  const [selection, setSelection] = useState<string>();
  const [path, setPath] = useState<Target[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [request, setRequest] = useState<TimelineAction | "refresh">();
  const busy = !!request;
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
  const disabled = busy || (!!failure && !!onRefresh);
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
    if (locked.current || (action && (!editable || disabled))) return;
    locked.current = true;
    setRequest(action ?? "refresh");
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
      setRequest(undefined);
    }
  };
  const warning = failure || view.error || (!view.enabled ? "当前会话已关闭时间线" : view.notification === "unknown"
    ? "已保存，通知智能体的结果未确认。" : view.truncated ? "当前仅展示部分时间线记录。" : "");
  const sending = request && request !== "refresh" && request.action !== "priority" && targetKey(request.target) === key;
  const sendable = !disabled && !!draft.trim() && draft.trim().length <= 4000;
  const pendingLabel = pending && [pending.approvalCount && `待审批 ${pending.approvalCount} 项`,
    pending.questionCount && `待回答 ${pending.questionCount} 项`].filter(Boolean).join(" · ");
  return <Modal visible statusBarTranslucent animationType={reduceMotion ? "none" : "slide"} onRequestClose={back}>
    <View style={{ flex: 1, backgroundColor: colors.bg, ...screenEdges(insets), paddingBottom: insets.bottom }}>
      <KeyboardViewport>
        <TopBar>
          <TopBarBackButton onPress={back} />
          <TopBarTitle title={!target ? "时间线" : target.kind === "task" ? "任务详情" : "报告详情"}
            subtitle={target?.kind === "task" || (!reports && view.trees.length === 1) ? tree?.title : undefined} />
          {onRefresh && <Pressable style={styles.icon} accessibilityLabel="刷新时间线" accessibilityRole="button"
            accessibilityState={{ disabled: busy, busy: request === "refresh" }} disabled={busy} onPress={() => void run()}>
            {request === "refresh" ? <BusyIndicator size="small" color={colors.textSecondary} />
              : <RefreshIcon color={busy ? colors.textTertiary : colors.text} />}
          </Pressable>}
        </TopBar>
        {!!warning && <ScrollView style={{ flexGrow: 0, maxHeight: "25%", backgroundColor: colors.v2Sand }}>
          <Text accessibilityLiveRegion="polite" style={text(fonts.small, {
            color: colors.v2Amber, paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.sm,
          })}>{warning}</Text>
        </ScrollView>}
        {/* Keep the chart and task list mounted beneath a detail, preserving zoom and scroll offset. */}
        <View style={{ flex: 1 }}>
          <View style={{ flex: 1 }} pointerEvents={target ? "none" : "auto"} accessibilityElementsHidden={!!target}
            importantForAccessibility={target ? "no-hide-descendants" : "auto"}>
            <View accessibilityRole="tablist" style={[styles.tabs, { backgroundColor: colors.v2Soft }]}>
              {["任务进度", "进展报告"].map((title, index) => {
                const selected = reports === (index === 1);
                const Icon = index === 0 ? ListIcon : TimelineIcon;
                const ink = selected ? colors.text : colors.textSecondary;
                return <Pressable key={title} accessibilityRole="tab" accessibilityLabel={title} accessibilityState={{ selected }}
                  onPress={() => { if (!selected) setTab(index === 1 ? "reports" : "tasks"); }}
                  style={[styles.tab, selected && { backgroundColor: colors.bg }]}>
                  <Icon size={17} color={ink} />
                  <Text style={text(fonts.small, { color: ink, flexShrink: 1,
                    weight: selected ? "600" : "400", paddingVertical: 8 })}>{title}</Text>
                </Pressable>;
              })}
            </View>
            {pending && !!pendingLabel && <Pressable accessibilityRole="button" onPress={pending.locate}
              accessibilityLabel={`当前会话，${pendingLabel}，回到会话处理`}
              style={({ pressed }) => [styles.pending, { backgroundColor: colors.v2Sand, opacity: pressed ? 0.72 : 1 }]}>
              {pending.approvalCount ? <ShieldIcon size={18} color={colors.v2Amber} /> : <QuestionCircleIcon size={18} color={colors.v2Amber} />}
              <Text style={text(fonts.small, { color: colors.v2Amber, flex: 1, weight: "600" })}>本会话 · {pendingLabel}</Text>
              <Text style={text(fonts.small, { color: colors.v2Amber, weight: "600" })}>
                {pending.approvalCount && pending.questionCount ? "去处理" : pending.approvalCount ? "去审批" : "去回答"}
              </Text>
              <ChevronRightIcon size={12} color={colors.v2Amber} />
            </Pressable>}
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
              {row && tree ? <TimelineTaskDetail tree={tree} row={row} notes={view.annotations} busy={disabled} edit={editable ? run : undefined} />
                : report ? <TimelineReportDetail view={view} report={report} onOpen={openReport} />
                  : <Text style={muted}>当前记录已不可用，请返回后刷新。</Text>}
              {(row || report) && <TimelineDiscussion notes={notes} />}
            </ScrollView>
            {sending && <Text accessibilityLiveRegion="polite" style={[muted, { textAlign: "center" }]}>
              {request.action === "annotate" ? "正在发送留言…" : request.intent === "pause" ? "正在发送暂停请求…" : "正在发送继续请求…"}
            </Text>}
            {editable ? <View style={[styles.composer, { borderTopColor: colors.border }]}>
              <TextInput multiline value={draft} editable={!disabled} accessibilityLabel="讨论留言" placeholderTextColor={colors.textTertiary}
                placeholder={row ? "针对此任务留言…" : "针对这份报告留言…"}
                onChangeText={value => setDrafts(previous => ({ ...previous, [key]: value }))}
                style={[styles.input, text(fonts.body, { color: colors.text, backgroundColor: colors.v2Soft })]} />
              <Pressable disabled={!sendable} accessibilityRole="button" accessibilityLabel="发送留言" accessibilityState={{ disabled: !sendable }}
                style={styles.icon} onPress={() => void run({ action: "annotate", target, text: draft.trim() })}>
                <View style={[styles.send, { backgroundColor: sendable ? colors.v2Tint : colors.v2Soft }]}>
                  <ArrowUpIcon color={sendable ? colors.replyActionInk : colors.textSecondary} />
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
      {control && <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: control.outcome ? colors.text : colors.v2Amber })}>
        {control.action === "pause" ? "暂停" : "继续"} · {control.outcome ? outcomes[control.outcome.status] : deliveries[control.delivery]}
      </Text>}
      {reply && <><Text style={muted}>DSH · {new Date(reply.createdAt).toLocaleString()}</Text><MarkdownBlock source={reply.text} /></>}
    </View>)}
  </View>;
}

const styles = StyleSheet.create({
  icon: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  tabs: { flexDirection: "row", marginHorizontal: metrics.space.lg, marginTop: metrics.space.md, padding: 4, borderRadius: 15 },
  tab: { flex: 1, flexDirection: "row", gap: 7, alignItems: "center", justifyContent: "center", minHeight: 44, borderRadius: 12 },
  pending: { flexDirection: "row", alignItems: "center", marginHorizontal: metrics.space.lg, marginTop: metrics.space.sm,
    minHeight: 44, borderRadius: 12, gap: 7, paddingHorizontal: metrics.space.md, paddingVertical: 7 },
  content: { padding: metrics.space.lg, gap: metrics.space.md },
  composer: { flexDirection: "row", gap: metrics.space.sm, alignItems: "flex-end", padding: metrics.space.sm, borderTopWidth: StyleSheet.hairlineWidth },
  input: { flex: 1, minHeight: 44, maxHeight: 120, paddingHorizontal: metrics.space.lg, paddingVertical: 10, borderRadius: 20 },
  send: { height: 36, width: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  discussion: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: metrics.space.md, gap: metrics.space.md },
  bubble: { alignSelf: "flex-end", maxWidth: "88%", padding: metrics.space.md, borderRadius: metrics.radius.card, borderBottomRightRadius: 4 },
});
