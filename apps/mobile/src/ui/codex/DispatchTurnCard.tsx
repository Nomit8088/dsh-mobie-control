import { useRef, useState, type ComponentRef } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";
import type { DispatchWireTask } from "@dsh-mobile/protocol";
import { dispatchChoice, dispatchRows, dispatchSummary, type DispatchRow } from "../../chat/dispatch-plan.ts";
import type { DispatchVisibility } from "../../chat/bot-task-anchors.ts";
import type { BotStore } from "../../store/bot-store.ts";
import { dispatchFiles, type DispatchControllerState } from "../../store/private-dispatch.ts";
import type { BotAvatarAccessory } from "../../theme/bot-appearance.ts";
import { BotAvatar } from "./BotAvatar.tsx";
import { TaskFollowSettings } from "./BotTaskPushSettings.tsx";
import { DispatchOutcome } from "./DispatchOutcome.tsx";
import { AlertCircleIcon, ChevronDownIcon, ChevronRightIcon, ClockIcon, FitIcon, MonitorIcon, SuccessIcon } from "./icons.tsx";
import { Hint, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { useCodexColors, useCodexFonts, type CodexColors } from "./tokens.ts";

interface Props {
  store: BotStore;
  snapshot: DispatchControllerState;
  scope: DispatchVisibility;
  tasks: readonly DispatchWireTask[];
  name: string;
  avatar?: string | null;
  accessory?: BotAvatarAccessory | null;
  threadTitle?: string;
  bottomInset: number;
  onChat?(): void;
}
export interface DispatchDetailProps extends Props {
  turnId: string;
  initialId: string;
  fullScreen?: boolean;
  onClose(): void;
}

const inline = { flexDirection: "row", alignItems: "center", gap: 8 } as const;
const tone = (row: DispatchRow, c: CodexColors) => row.state === "done" ? c.v2Green : row.state === "failed" ? c.danger
  : ["check", "paused", "approval", "expired"].includes(row.state) ? c.v2Amber
    : row.state === "waiting" || row.state === "cancelled" ? c.textSecondary : c.replyActionInk;
const stage = (row: DispatchRow) => [row.task?.hostName ?? row.preview?.hostName, row.stage].filter(Boolean).join(" · ");
const info = (row: DispatchRow) => {
  const source = row.task ?? row.preview;
  if (!source) return { target: "", config: "" };
  const session = source.target.mode === "create" ? "新建会话" : source.sessionName ?? source.target.sessionId;
  const config = dispatchChoice(row.task?.requested ?? row.preview?.choice);
  return { target: `${source.hostName} · ${source.workspaceName}`, config: `${config} · ${session}` };
};
function Progress({ percent }: { percent: number }) {
  const colors = useCodexColors();
  return <View accessible accessibilityRole="progressbar" accessibilityLabel="加权进度" accessibilityValue={{ min: 0, max: 100, now: percent }}
    style={{ height: 4, borderRadius: 3, marginTop: 6, overflow: "hidden", backgroundColor: colors.v2Tint }}>
    <View style={{ width: `${percent}%`, height: 4, borderRadius: 3, backgroundColor: colors.replyActionInk }} />
  </View>;
}
function Button({ label, onPress, disabled, variant, small }: {
  label: string; onPress(): void; disabled?: boolean; variant?: "primary" | "danger"; small?: boolean;
}) {
  const c = useCodexColors(), f = useCodexFonts();
  return <Pressable accessibilityRole="button" disabled={disabled} accessibilityState={{ disabled: !!disabled }} onPress={onPress}
    style={({ pressed }) => ({ borderRadius: 22, flexGrow: small ? 0 : 1, flexShrink: 1, paddingHorizontal: 13, minHeight: small ? 34 : 42,
      justifyContent: "center", alignItems: "center", backgroundColor: variant === "primary" ? c.v2Action : variant === "danger" ? c.dangerSoft : c.bgPill,
      opacity: disabled ? .42 : pressed ? .63 : 1 })}>
    <Text style={text(f.small, { weight: "600", color: variant === "primary" ? c.v2ActionInk : variant === "danger" ? c.danger : c.text })}>{label}</Text>
  </Pressable>;
}
function JobLine({ row, numbered, onOpen }: { row: DispatchRow; numbered?: boolean; onOpen(): void }) {
  const c = useCodexColors(), f = useCodexFonts();
  const ink = tone(row, c), value = row.percent === undefined ? row.label : `${row.percent}%`;
  const Icon = row.state === "done" ? SuccessIcon : row.state === "failed" ? AlertCircleIcon : ClockIcon;
  return <Pressable accessibilityRole="button" accessibilityLabel={`${row.title}，${row.label}，${stage(row)}${row.percent === undefined ? "" : `，加权进度 ${value}`}`}
    onPress={onOpen} style={[inline, { minHeight: 52, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: c.hairline }]}>
    {numbered ? <Text style={text(f.tiny, { color: c.textSecondary })}>{String(row.index).padStart(2, "0")}</Text>
      : row.percent === undefined ? <Icon size={18} color={ink} /> : <Svg width={24} height={24} viewBox="0 0 24 24" accessible={false}>
        <Circle cx={12} cy={12} r={10} stroke={c.border} strokeWidth={2.3} fill="none" />
        {row.percent > 0 && <Circle cx={12} cy={12} r={10} stroke={ink} strokeWidth={2.3} fill="none" strokeLinecap="round"
          strokeDasharray={[row.percent * Math.PI / 5, 20 * Math.PI]} transform="rotate(-90 12 12)" />}
      </Svg>}
    <View style={{ flex: 1, gap: 3 }}>
      <View style={inline}>
        <Text style={text(f.body - 1, { color: c.text, weight: "600", flex: 1, lineHeight: Math.round((f.body - 1) * 1.42) })}>{row.title}</Text>
        <Text style={text(f.small, { color: ink, weight: "600", maxWidth: "42%" })}>{value}</Text>
      </View>
      <Text numberOfLines={1} style={text(f.tiny, { color: c.textSecondary, lineHeight: Math.round(f.tiny * 1.5) })}>{stage(row)}</Text>
      {numbered && row.percent !== undefined && <Progress percent={row.percent} />}
    </View>
    <ChevronRightIcon size={14} color={c.textTertiary} />
  </Pressable>;
}

function checkButton(row: DispatchRow | undefined, store: BotStore, snapshot: DispatchControllerState, small = false) {
  if (row?.state !== "check") return null;
  const { dispatchId, attemptId } = row.task ?? row.item ?? {};
  return dispatchId && attemptId ? <Button small={small} label="核实原请求" disabled={snapshot.inspectingTaskIds?.includes(attemptId)}
    onPress={() => void store.privateDispatch.inspectTask(dispatchId, attemptId)} /> : null;
}

function approvedTask(row: DispatchRow) {
  const task = row.task;
  return task?.delivery === "accepted" && task.freshness === "current" && task.result === "succeeded" && (!task.planMember || task.goalVerified)
    && task.verification === "matched" && task.runId && task.evidenceRef;
}

export function DispatchTurnCard(props: Props & { messageId: string; turnId?: string }) {
  const { snapshot, store, turnId, tasks, scope, threadTitle } = props;
  const [folded, setFolded] = useState(false);
  const [detail, setDetail] = useState<string>();
  const c = useCodexColors(), f = useCodexFonts();
  if (!turnId || (!tasks.length && snapshot.sheet.preview?.source?.turnId !== turnId && !snapshot.plans[turnId])) return null;
  const rows = dispatchRows(turnId, tasks, snapshot, scope), first = rows[0];
  if (!first) return null;
  const plan = snapshot.plans[turnId], controller = store.privateDispatch;
  const { tally, badge, shown, issue, check, draft } = dispatchSummary(rows, plan);
  const multi = rows.length > 1;
  const checking = snapshot.checkingPlans[turnId] ?? (snapshot.sheet.preview?.source?.turnId === turnId ? snapshot.sheet.unverifiedOperationId : undefined);
  const busy = !!snapshot.controlling || snapshot.sheet.confirming;
  const title = multi ? threadTitle || first.task?.workspaceName || first.preview?.workspaceName || first.title : first.title;
  const pending = () => plan ? controller.reviewPlan(plan) : void controller.reopen();
  const toDetail = () => setDetail(multi ? "" : first.id);
  const completed = rows.every(approvedTask) && rows.some(row => row.task && dispatchFiles(row.task).length);
  const ordered = rows.flatMap(r => r.task ?? []);
  const attention = issue?.task;
  return <>
    {completed ? <DispatchOutcome tasks={ordered} plan={plan} controller={controller} onTask={toDetail} onChat={props.onChat} />
      : <View style={{ backgroundColor: c.bg, borderColor: c.border, borderWidth: 1, borderRadius: 16, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 6 }}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: !folded }} onPress={() => setFolded(v => !v)}
          hitSlop={5} style={[inline, { minHeight: 30, gap: 7 }]}>
          {multi ? <Svg width={18} height={18} viewBox="0 0 24 24"><Path stroke={c.text} strokeWidth={1.8} strokeLinejoin="round" strokeLinecap="round"
            fill="none" d="M2 8l10-5 10 5-10 5ZM2 12l10 5 10-5M2 16l10 5 10-5" /></Svg> : <MonitorIcon size={18} color={c.text} />}
          <Text numberOfLines={1} style={text(f.body, { color: c.text, weight: "600", flex: 1 })}>{title}</Text>
          <Text accessibilityLiveRegion="polite" style={text(f.small, { color: c.replyActionInk, weight: "600", maxWidth: "44%" })}>{checking ? "待核实" : badge}</Text>
          <ChevronDownIcon size={15} color={c.text} style={{ transform: [{ rotate: folded ? "0deg" : "180deg" }] }} />
        </Pressable>
        <Text style={text(f.tiny, { color: c.textSecondary, marginVertical: 3, lineHeight: f.tiny * 1.5 })}>{multi ? tally : info(first).target}</Text>
        {!folded && (multi ? <>
          {shown.map(row => <JobLine key={row.id} row={row} onOpen={() => setDetail(row.id)} />)}
          {shown.length < rows.length && <Text style={text(f.tiny, { color: c.textSecondary, marginVertical: 3 })}>另有 {rows.length - shown.length} 项工作</Text>}
        </> : <View style={{ paddingVertical: 7 }}>
          <Text style={text(f.small, { color: c.text })}>{info(first).config}</Text>
          <View style={[inline, { marginTop: 7 }]}>
            <Text style={text(f.small, { color: c.text, weight: "600", flex: 1 })}>{first.stage}</Text>
            {first.percent !== undefined && <Text style={text(f.small, { color: c.replyActionInk, weight: "600" })}>{first.percent}%</Text>}
          </View>
          {first.percent !== undefined && <Progress percent={first.percent} />}
        </View>)}
        <View style={[inline, { minHeight: 42, justifyContent: "space-between", flexWrap: "wrap" }]}>
          <Pressable style={[inline, { minHeight: 42 }]} accessibilityRole="button" onPress={toDetail}>
            <Text style={text(f.small, { color: c.replyActionInk, weight: "600" })}>{multi ? "查看完整计划" : "查看进展"}</Text>
            <ChevronRightIcon size={13} color={c.replyActionInk} />
          </Pressable>
          {checking ? <Button small label="核实原请求" disabled={busy} onPress={() => void controller.reconcilePending(checking)} />
            : attention?.canOpenWorkbench && attention.workbenchRef ? <Button small variant="primary" label="去处理" onPress={() => void controller.resolveWorkbench(attention.attemptId, attention.workbenchRef!)} />
            : check ? checkButton(check, store, snapshot, true)
            : draft.length ? <Button small variant="primary" label="核对派发" disabled={busy || snapshot.sheet.open} onPress={pending} /> : null}
        </View>
      </View>}
    {detail !== undefined && <DispatchDetail {...props} initialId={detail} turnId={turnId} onClose={() => setDetail(undefined)} />}
  </>;
}

type DetailPage = { id: string; tab: "steps" | "log" | "files"; info?: "执行配置" | "原始委托"; full?: boolean; offset?: number };
export function DispatchDetail(props: DispatchDetailProps) {
  const { snapshot, turnId, initialId, scope, tasks, name, bottomInset, store, threadTitle, onClose, onChat } = props;
  const c = useCodexColors(), f = useCodexFonts();
  const [stack, setStack] = useState<DetailPage[]>([{ id: initialId, tab: "steps", full: props.fullScreen }]);
  const page = stack[stack.length - 1]!;
  const scrollY = useRef(0), scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const push = (next: DetailPage) => {
    setStack([...stack.slice(0, -1), { ...page, offset: scrollY.current }, next]);
    scrollY.current = 0;
  };
  const back = () => {
    if (stack.length === 1) return onClose();
    scrollY.current = stack.at(-2)?.offset ?? 0;
    setStack(stack.slice(0, -1));
  };
  const plan = snapshot.plans[turnId];
  const rows = dispatchRows(turnId, tasks, snapshot, scope);
  const row = page.id ? rows.find(r => r.id === page.id || r.task?.attemptId === page.id) : rows.length === 1 ? rows[0] : undefined;
  const controller = store.privateDispatch;
  const expand = <Pressable accessibilityRole="button" accessibilityLabel="全屏查看" onPress={() => push({ ...page, full: true, offset: scrollY.current })} hitSlop={10}>
    <FitIcon size={18} color={c.text} />
  </Pressable>;
  const content = () => {
    if (!rows.length || (page.id && !row)) return <Hint>权限已变化，请在原入口重新核实。</Hint>;
    const task = row?.task;
    const list = row ? [row] : rows;
    const settings = page.info;
    if (settings) return list.map(r => <View key={r.id} style={{ gap: 8, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: c.hairline }}>
      <Text style={text(f.body, { color: c.text, weight: "600" })}>{String(r.index).padStart(2, "0")}　{r.title}</Text>
      <Text selectable style={text(f.body, { color: c.text })}>{settings === "原始委托" ? r.preview?.instruction ?? "原指令待核实" : `${info(r).target}\n${info(r).config}`}</Text>
      {settings === "执行配置" && r.task && <Hint>{r.task.applied ? `已写入 ${dispatchChoice(r.task.applied)} · ` : ""}{r.task.verification === "mismatch"
        ? "实际调用与所选配置不一致" : r.task.verification === "matched" ? "实际调用与所选配置一致" : "实际调用待核实"}</Hint>}
    </View>);
    const parent = threadTitle || rows[0]?.task?.workspaceName || rows[0]?.preview?.workspaceName || "工作计划";
    const tally = dispatchSummary(rows, plan).tally;
    const assigned = list.filter(r => r.item?.state === "waiting").map(r => r.id);
    const pending = list.some(r => r.state === "draft");
    const checking = snapshot.checkingPlans[turnId] ?? (snapshot.sheet.preview?.source?.turnId === turnId ? snapshot.sheet.unverifiedOperationId : undefined);
    const busy = !!snapshot.controlling || snapshot.sheet.confirming;
    const hosts = new Set(rows.map(r => r.task?.target.hostId ?? r.preview?.target.hostId).filter(Boolean));
    const open = (id: string) => push({ id, tab: "steps", full: page.full });
    const link = (title: string, note: string, onPress: () => void) => <Pressable accessibilityRole="button" onPress={onPress}
      style={[inline, { minHeight: 46, gap: 5, borderBottomColor: c.hairline, borderBottomWidth: 1 }]}>
      <Text style={text(f.body - 1, { color: c.text, flex: 1 })}>{title}</Text>
      {!!note && <Text numberOfLines={2} style={text(f.small, { color: c.textSecondary, maxWidth: "54%" })}>{note}</Text>}
      <ChevronRightIcon size={14} color={c.text} />
    </Pressable>;
    const ordered = list.flatMap(r => r.task ?? []);
    const deps = rows.filter(r => row?.item?.dependsOn.includes(r.id));
    const leaves = task?.freshness === "current" ? task.progress?.leaves : undefined;
    const journal = ordered.map(t => <View key={t.attemptId} style={{ paddingVertical: 12, gap: 6 }}>
      <Hint>{t.hostName} · {new Date(t.verifiedAt ?? t.updatedAt).toLocaleString()}</Hint>
      {[...(t.actual ?? []), ...(snapshot.extraCalls[t.attemptId] ?? [])].map(call => <Text key={`${call.step}:${call.attempt}:${call.headerSeq}:${call.eventSeq}`}
        style={text(f.small, { color: c.text })}>第 {call.step} 步 · 第 {call.attempt} 次调用 · {dispatchChoice(call.choice)}</Text>)}
      {snapshot.callsError[t.attemptId] && <Hint>{snapshot.callsError[t.attemptId]}</Hint>}
      {t.actualTruncated && !snapshot.callsDone[t.attemptId] && <Button label="加载更多记录" disabled={snapshot.callsBusy[t.attemptId]}
        onPress={() => void controller.loadMoreCalls(t.dispatchId, t.attemptId)} />}
    </View>);
    const workbench = task?.canOpenWorkbench && task.workbenchRef ? () => {
      (onChat ?? onClose)();
      void controller.resolveWorkbench(task.attemptId, task.workbenchRef!);
    } : undefined;
    return <>
      <View style={[inline, { marginTop: 14, gap: 11 }]}>
        <BotAvatar name={name} size={36} avatar={props.avatar} accessory={props.accessory} />
        <View style={{ flex: 1, gap: 3 }}>
          <Text style={text(f.title + 1, { color: c.text, weight: "600" })}>{row?.title ?? parent}</Text>
          <Text style={text(f.small, { color: c.textSecondary })}>{name}{row ? ` → ${info(row).target}` : ` · ${hosts.size} 台电脑 · ${rows.length} 项工作`}</Text>
        </View>
        {row && <Text style={text(f.small, { color: tone(row, c), weight: "600", maxWidth: "35%" })}>{row.percent === undefined ? row.label : `${row.percent}%`}</Text>}
      </View>
      {row?.percent !== undefined && <Progress percent={row.percent} />}
      <Text style={text(f.small, { color: c.textSecondary, paddingVertical: 9 })}>{row?.stage ?? tally}</Text>
      {plan?.paused && <Hint>后续派发已暂停，已在执行的任务继续。</Hint>}
      {row?.state === "approval" && workbench && link(row.title, "去处理", workbench)}
      <View style={{ flexDirection: "row", borderBottomColor: c.hairline, borderBottomWidth: 1 }}>
        {(["steps", "log", "files"] as const).map((tab, i) => <Pressable key={tab} accessibilityRole="tab" accessibilityState={{ selected: page.tab === tab }}
          onPress={() => setStack([...stack.slice(0, -1), { ...page, tab }])} style={{ flex: 1, minHeight: 40, alignItems: "center", justifyContent: "center",
            borderBottomWidth: 2, borderBottomColor: page.tab === tab ? c.v2Action : "transparent" }}>
          <Text style={text(f.small, { color: page.tab === tab ? c.text : c.textSecondary, weight: page.tab === tab ? "600" : "400" })}>{["执行计划", "工作记录", "成果"][i]}</Text>
        </Pressable>)}
      </View>
      <View style={{ paddingVertical: 8 }}>
        {page.tab === "files" ? ordered.some(t => dispatchFiles(t).length) ? <DispatchOutcome controller={controller} tasks={ordered} plan={plan}
          onTask={() => open(row?.id ?? "")} onChat={onChat ?? onClose} />
          : <Hint>{row?.state === "failed" ? "任务执行失败，已保留原记录。" : "尚未核实完整成果。"}</Hint>
          : page.tab === "log" ? journal.length ? journal : <Hint>暂无工作记录</Hint>
            : row ? <>
              {deps.length > 0 && <Hint>前置工作 · {deps.map(d => d.title).join("、")}</Hint>}
              {leaves && <Hint>已完成 {leaves.done} / {leaves.total} 步</Hint>}
              <Text style={text(f.small, { color: c.text, paddingVertical: 8 })}>{task?.progress?.stage && task.freshness === "current" ? task.progress.stage : row.stage}</Text>
              {rows.length > 1 && link("所属计划", `${parent} · 第 ${row.index} 项`, () => open(""))}
            </> : rows.map(r => <JobLine key={r.id} row={r} numbered onOpen={() => open(r.id)} />)}
      </View>
      <View style={[inline, { flexWrap: "wrap", paddingVertical: 12, gap: 6 }]}>
        {checking ? <Button variant="primary" label="核实原请求" onPress={() => void controller.reconcilePending(checking)} /> : <>
          {pending && <Button label="核对派发" variant="primary" disabled={busy} onPress={() => {
            (onChat ?? onClose)();
            if (plan) controller.reviewPlan(plan, row?.id); else void controller.reopen();
          }} />}
          {plan && !row && (!!assigned.length || plan.paused) && <Button disabled={busy} label={plan.paused ? "恢复后续派发" : "暂停后续派发"}
            onPress={() => void controller.controlPlan(plan, plan.paused ? "resume" : "pause")} />}
          {plan && !!assigned.length && <Button label={row ? "撤回授权" : "撤回未执行的授权"} disabled={busy} variant="danger"
            onPress={() => void controller.controlPlan(plan, "withdraw", assigned)} />}
          {checkButton(row, store, snapshot)}
          {task?.queue && task.delivery === "queued" && task.boundSessionId && task.freshness === "current" && ["pending", "paused"].includes(task.result) && <>
            {task.result === "paused" && <Button label="重新确认" onPress={() => { (onChat ?? onClose)(); void controller.openFromOrigin({ kind: "recheck", dispatchId: task.dispatchId, attemptId: task.attemptId, queueRevision: task.queue!.revision }); }} />}
            <Button label="撤回授权" variant="danger" onPress={() => void controller.removeWaitingPersonalItem(task.target.hostId, task.boundSessionId!, task.queue!.itemId, task.queue!.revision)} />
          </>}
        </>}
      </View>
      {task ? <TaskFollowSettings task={task} /> : <TaskFollowSettings turnId={turnId} threadId={scope.threadId} previewId={row?.id} />}
      {link("执行配置", row ? task?.requested.model ?? row.preview?.choice?.model ?? "" : `${rows.length} 项`, () => push({ ...page, info: "执行配置" }))}
      {link("原始委托", "", () => push({ ...page, info: "原始委托" }))}
      <View style={[inline, { flexWrap: "wrap", paddingVertical: 12 }]}>
        <Button label={`查看${name}会话`} onPress={onChat ?? onClose} />
        {workbench && <Button label="打开 DSH 会话" onPress={workbench} />}
      </View>
    </>;
  };
  return <CodexSheet visible title={page.info ?? "任务详情"} fullScreen={page.full} onBack={back} onClose={back}
    scroll={false} bottomInset={bottomInset} headerAction={!page.full && !page.info ? expand : undefined}>
    <ScrollView key={stack.length} ref={scroll} style={page.full ? { flex: 1 } : { flexShrink: 1 }}
      onContentSizeChange={() => { if (page.offset && scrollY.current === page.offset) scroll.current?.scrollTo({ y: page.offset, animated: false }); }}
      onScroll={e => { scrollY.current = e.nativeEvent.contentOffset.y; }} scrollEventThrottle={16}
      contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 12 }}>{content()}</ScrollView>
  </CodexSheet>;
}
