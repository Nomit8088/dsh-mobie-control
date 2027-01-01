import { useEffect, useState } from "react";
import { Keyboard, Text, View, type TextStyle } from "react-native";
import type { BotCoordEvent, BotCoordResults, BotDispatchPending, BotDshDispatchReceipt } from "@dsh-mobile/protocol";
import type { BotCoordSnapshot, BotCoordStore, BotCoordTimeline } from "../../store/bot-coord.ts";
import { ActionButton, Card, Hint, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

const decision = {
  submitting: "正在提交决定…", pending: "待确认", claimed: "节点已认领本次决定", settled: "决定已处理，请核对投递状态",
  unknown: "结果待核实，请勿重复派发", denied: "已拒绝", expired: "已过期", invalidated: "原确认已失效",
  check: "未核实本次决定，请查看最新状态",
};
const routes = { ordinary: "普通派发", personal: "个人队列", managed: "受管任务" };
const delivery = { prepared: "待投递", queued: "排队中", sending: "发送中", accepted: "已受理", denied: "未投递", failed: "投递失败", unknown: "投递待核实" };
const execution = { unknown: "结果待核实", running: "运行中", succeeded: "执行成功", failed: "执行失败", cancelled: "已取消", interrupted: "已中断" };
const freshness = { current: "已核实", stale: "信息可能过期", offline: "主机离线" };
const kinds = { progress: "进度", milestone: "阶段成果", pending: "待处理", closed: "状态更新", failure: "异常", final: "最终结果" };
const time = (ms: number) => new Date(ms).toLocaleString();

function latestReport(goals: BotCoordSnapshot["goals"]) {
  let latest: BotCoordEvent | undefined;
  let running = false;
  for (const { events, items, lastSeq } of goals) {
    // A verified recovery supersedes this item's old failure and claim only in the collapsed summary.
    const recovered = new Map<string, number>();
    for (const item of items) {
      if (item.route !== "ordinary" || item.delivery !== "accepted" || item.execution !== "running") continue;
      const proof = events.find(e => e.itemId === item.itemId && e.kind === "progress" && e.revision === item.revision && e.seq <= lastSeq);
      if (proof && events.some(e => e.itemId === item.itemId && e.kind === "failure" && e.seq < proof.seq && e.revision < proof.revision)) {
        recovered.set(item.itemId, proof.seq);
        running ||= item.freshness === "current";
      }
    }
    let report: BotCoordEvent | undefined;
    for (const event of events) {
      if (event.kind === "progress" || event.kind === "pending") continue;
      if ((event.kind === "failure" || event.kind === "closed") && event.seq < (recovered.get(event.itemId) ?? 0)) continue;
      if (!report || event.seq > report.seq || (event.seq === report.seq && event.occurredAt > report.occurredAt)) report = event;
    }
    if (report && (!latest || report.occurredAt >= latest.occurredAt)) latest = report;
  }
  if (!latest) return running ? "已受理 · 运行中" : "本话题跟进";
  const summary = latest.summary?.replace(/\s+/g, " ").trim();
  return summary ? `${kinds[latest.kind]} · ${summary}` : kinds[latest.kind];
}

export function renderCoordTimeline({ items, syncedAt, events, truncated }: BotCoordTimeline, body: TextStyle,
  origin?: { hosts?: ReadonlySet<string> | null; onOpen?: (receipt: BotDshDispatchReceipt) => void }) {
  return <>
    <Hint>上次同步 {time(syncedAt)}</Hint>
    {items.map(item => <View key={item.itemId}>
      <Text style={body}>{routes[item.route]} · {delivery[item.delivery]} · {execution[item.execution]}</Text>
      <Hint>{freshness[item.freshness]} · {time(item.updatedAt)}</Hint>
      {item.receipt && origin?.hosts?.has(item.receipt.hostId) && origin.onOpen ?
        <ActionButton label={`工作台查证 · ${item.receipt.hostName} · 尾号 ${item.receipt.sessionId.slice(-8)}`}
          onPress={() => origin.onOpen?.(item.receipt!)} /> : null}
      {item.pending === "approval" && item.route === "ordinary" && item.delivery === "prepared"
        ? <Hint>{origin ? "等待本人在本话题确认普通派发。" : "等待本人在发起话题确认普通派发。"}</Hint>
        : item.pending !== "none" ? <Hint>{item.pending === "approval" ? "待审批" : "待补充回答"}，请在原工作台处理。</Hint> : null}
    </View>)}
    {truncated ? <Hint>部分历史不可用，当前状态已重新核实。</Hint> : null}
    {events.map(event => <View key={event.eventId}>
      <Hint>{time(event.occurredAt)} · {kinds[event.kind]}</Hint>
      {event.summary ? <Text style={body}>{event.summary}</Text> : null}
    </View>)}
  </>;
}

export function BotCoordCard({ store, snapshot, pending, bottomInset, onOpen, hosts, onOpenTopic, onReviewPending, focusApproval }: {
  focusApproval?: (row: BotDispatchPending) => boolean;
  onOpen?: (receipt: BotDshDispatchReceipt) => void; hosts?: ReadonlySet<string> | null;
  onOpenTopic?: (goalId: string) => void;
  onReviewPending?: (confirmId: string) => void;
  store: BotCoordStore; snapshot: BotCoordSnapshot; pending: BotDispatchPending[]; bottomInset: number;
}) {
  const [open, setOpen] = useState(false);
  const [armed, setArmed] = useState<BotDispatchPending | null>(null);
  const [loaded, setLoaded] = useState<BotCoordResults["bot/coord/plan"]>();
  const [planBusy, setPlanBusy] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (focusApproval) { setFocused(true); setOpen(true); }
  }, [focusApproval]);
  const { plan, focusPending, focusItemId } = snapshot;
  const visible = open || !!focusPending || !!plan;
  const visiblePending = plan ? [] : focusPending ? pending.filter(row => row.confirmId === focusPending.confirmId
    && row.revision === focusPending.revision) : focused ? (focusApproval ? pending.filter(focusApproval) : []) : pending;
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const body = text(fonts.small, { color: colors.text });
  const title = text(fonts.body, { color: colors.text, weight: "600" });
  const { goals, online, busy, error } = snapshot;
  const displayed = plan ?? (online && loaded && goals.some(g => g.goal.goalId === loaded.goalId
    && g.goal.revision === loaded.revision) ? loaded : undefined);
  useEffect(() => {
    if (open && !plan && !focused && !focusPending && displayed) store.shownPlan(displayed);
  }, [open, plan, focused, focusPending, displayed, store]);
  useEffect(() => {
    if (armed && (!online || !pending.includes(armed))) setArmed(null);
  }, [armed, online, pending]);
  useEffect(() => {
    if (!pending.length) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [pending.length]);
  if (!pending.length && !goals.length && !error && !snapshot.decision && !snapshot.pendingCursor && !snapshot.goalCursor && !visible) return null;
  const count = pending.filter(p => p.expiresAt > now).length;
  const titleLine = count ? `普通派发待确认 · ${count}` : online ? latestReport(goals) : "本话题跟进";
  const label = online ? titleLine : `${titleLine} · 离线只读`;
  const display = [...label];
  const disabled = !online || busy;
  const planAction = async (goalId: string, action?: () => Promise<unknown>) => {
    if (planBusy) return;
    setPlanBusy(goalId);
    try {
      if (action) await action();
      if (plan) store.closeOriginal();
      setLoaded(await store.plan(goalId));
    } catch { setLoaded(undefined); }
    finally { setPlanBusy(null); }
  };
  return <>
    <ActionButton label={display.length > 24 ? display.slice(0, 23).join("") + "…" : label}
      accessibilityLabel={label} size="sm" variant={count ? "primary" : "secondary"}
      style={{ marginHorizontal: metrics.space.lg, marginVertical: metrics.space.xs }}
      onPress={() => { Keyboard.dismiss(); setFocused(false); setOpen(true); if (online) void store.refresh(); }} />
    <CodexSheet visible={visible} title="本话题跟进" bottomInset={bottomInset} onClose={() => {
      if (plan || focusPending) store.closeOriginal();
      setArmed(null); setOpen(false);
    }}>
      {visible && <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
        {!online ? <Hint>离线只读，以下是上次核实的记录。</Hint> : null}
        {error ? <Hint accessibilityLiveRegion="polite">{error}</Hint> : null}
        {online ? <ActionButton label={busy ? "核实中…" : "刷新"} disabled={busy} onPress={() => void store.refresh()} /> : null}
        {snapshot.decision ? <Hint accessibilityLiveRegion="polite">普通派发 · {decision[snapshot.decision.state]}</Hint> : null}
        {(focused || focusPending) && !plan && !visiblePending.length && !busy && !snapshot.decision && <Hint>当前无法核实原派发，请返回刷新。</Hint>}
        {visiblePending.map(row => {
          const p = row.preview;
          const expired = now >= row.expiresAt;
          const submit = (approved: boolean) => {
            if (disabled || expired) return;
            if (approved && armed !== row) { setArmed(row); return; }
            setArmed(null);
            void store.decide(row, approved);
          };
          return <Card key={row.confirmId}>
            <Text style={title}>普通派发 · {p.title}</Text>
            <Hint>{p.summary}</Hint>
            <Text style={body}>电脑 {p.hostName} · 工作区 {p.workspaceName}</Text>
            <Text style={body}>{p.action === "create_and_send" ? "新建会话并发送" : `接续 ${p.sessionName ?? "会话"} · 尾号 ${p.sessionId?.slice(-8)}`}</Text>
            <Hint>拟发指令预览可能已脱敏或截短。批准后仅执行原请求，继续聊天或停止回复不会改变这项待办。</Hint>
            <Text selectable style={body}>{p.instruction}</Text>
            <Hint>{expired ? "已过期" : `有效期至 ${time(row.expiresAt)}`}</Hint>
            <ActionButton label={onReviewPending ? "选择模型并核对派发" : armed === row ? "再次点击 · 确认派发" : "允许本次派发"} variant="primary" disabled={disabled || expired} onPress={() => {
              if (onReviewPending) {
                setArmed(null);
                setOpen(false);
                if (focusPending) store.closeOriginal();
                onReviewPending(row.confirmId);
                return;
              }
              submit(true);
            }} />
            <ActionButton label="拒绝派发" variant="danger" disabled={disabled || expired} onPress={() => submit(false)} />
          </Card>;
        })}
        {!focused && !plan && !focusPending && snapshot.pendingCursor && online ? <ActionButton label="更多待办" disabled={busy} onPress={() => void store.refresh("pending")} /> : null}
        {!focusPending && (!focused || !!plan) && goals.filter(t => !plan || t.goal.goalId === plan.goalId).map(timeline => <Card key={timeline.goal.goalId}>
          <Text style={title}>{timeline.goal.title}</Text>
          {!plan && online && onOpenTopic ? <ActionButton label="查看任务话题" accessibilityLabel={`查看任务话题 ${timeline.goal.title}`}
            onPress={() => { setArmed(null); setOpen(false); onOpenTopic(timeline.goal.goalId); }} /> : null}
          {!plan && online ? <ActionButton label={planBusy === timeline.goal.goalId ? "计划处理中…" : displayed?.goalId === timeline.goal.goalId ? "刷新独立事项" : "查看独立事项计划"}
            disabled={!!planBusy} onPress={() => void planAction(timeline.goal.goalId)} /> : null}
          {displayed && displayed.goalId === timeline.goal.goalId ? <View style={{ gap: metrics.space.xs }}>
            <Hint>{`独立事项 ${displayed.summary.received}/${displayed.summary.total} · 成功 ${displayed.summary.successful} · 失败 ${displayed.summary.failed}`}</Hint>
            {!plan && online ? <ActionButton label={timeline.goal.hold ? "解除计划暂停" : "暂停未发事项"} disabled={!!planBusy}
              onPress={() => void planAction(timeline.goal.goalId, () => store.holdPlan(timeline.goal.goalId, displayed.revision, !timeline.goal.hold))} /> : null}
            {displayed.items.map((item, index) => focusItemId && focusItemId !== item.itemId ? null : <View key={item.itemId}>
              <Text style={body}>第{index + 1}项 · {item.label} · {routes[item.route]} · {delivery[item.delivery]} · {execution[item.execution]}</Text>
              <Hint>{plan ? "目前无法单独暂停此事项。这里只核对状态，计划未更改。"
                : item.ready ? "可按原入口执行" : `暂不可执行：${item.reason ?? "状态未就绪"}`}</Hint>
              {!plan && online && item.ready && item.delivery === "prepared" && item.execution === "unknown" && item.freshness === "current" ? <ActionButton label="取消此事项" disabled={!!planBusy || busy}
                onPress={() => void planAction(timeline.goal.goalId, () => store.cancelPlanItem(timeline.goal.goalId, item.itemId, item.revision))} /> : null}
            </View>)}
          </View> : null}
          {!plan && renderCoordTimeline(timeline, body, { hosts, onOpen: online && onOpen ? receipt => {
            setArmed(null); setOpen(false); onOpen(receipt);
          } : undefined })}
        </Card>)}
        {!focused && !plan && !focusPending && snapshot.goalCursor && online ? <ActionButton label="更多跟进" disabled={busy} onPress={() => void store.refresh("goals")} /> : null}
        {!focused && !pending.length && !goals.length && !busy && !error && !snapshot.decision ? <Hint>本话题暂无待办和跟进。</Hint> : null}
      </View>}
    </CodexSheet>
  </>;
}
