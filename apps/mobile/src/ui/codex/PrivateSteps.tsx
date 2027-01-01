import { memo, useCallback, useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import type { BotPrivateStep } from "@dsh-mobile/protocol";
import type { BotStore } from "../../store/bot-store.ts";
import { DISPATCH_PREVIEW_STEP, STOP_REQUEST_STEP } from "../../store/private-steps.ts";
import { AlertCircleIcon, ChevronDownIcon, ClockIcon, HandIcon, QuestionCircleIcon, StopIcon, SuccessIcon, SyncIcon } from "./icons.tsx";
import { text } from "./Primitives.tsx";
import { useCodexColors, useCodexFonts } from "./tokens.ts";

const status = {
  preparing: "准备中", running: "进行中", succeeded: "已完成", failed: "失败", waiting: "等待确认", stopped: "已停止", unknown: "待核实",
};

function stepStatus(step: BotPrivateStep) {
  if (step.label === "调用工具" && step.state === "succeeded") return "已记录";
  if (step.label === STOP_REQUEST_STEP) {
    if (step.state === "succeeded") return "请求已处理，是否停止待核实";
    if (step.state === "stopped") return "请求已取消或被拒绝";
  }
  if (step.label === DISPATCH_PREVIEW_STEP && step.state === "succeeded") return "";
  return status[step.state];
}

type StepProps = { step: BotPrivateStep; turnId: string; store: BotStore; compact?: boolean };

function StepStateIcon({ state }: { state: BotPrivateStep["state"] }) {
  const colors = useCodexColors();
  const green = colors.v2Green ?? colors.online;
  const amber = colors.v2Amber ?? colors.warn;
  if (state === "succeeded") return <SuccessIcon size={16} color={green} />;
  if (state === "failed") return <AlertCircleIcon size={15} color={colors.danger} />;
  if (state === "stopped") return <StopIcon size={12} color={colors.textSecondary} />;
  if (state === "waiting") return <HandIcon size={16} color={amber} />;
  if (state === "unknown") return <QuestionCircleIcon size={16} color={amber} />;
  if (state === "running") return <SyncIcon size={16} color={colors.replyActionInk} />;
  return <ClockIcon size={14} color={colors.replyActionInk ?? colors.textSecondary} />;
}

function RetryRead({ step, turnId, store }: StepProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const busy = useSyncExternalStore(store.subscribe, () => {
    const active = store.getSnapshot().active;
    return !!(active?.streaming || active?.inFlightRequest);
  });
  return <Pressable accessibilityRole="button" accessibilityLabel={`重新查询，${step.label}`}
    disabled={busy} accessibilityState={{ disabled: busy }}
    style={{ justifyContent: "center", minHeight: 44 }} onPress={() => void store.retryPrivateRead(turnId, step)}>
    <Text style={text(fonts.small, { color: busy ? colors.textSecondary : colors.text, weight: "600" })}>{busy ? "当前回合结束后可重查" : "重新查询"}</Text>
  </Pressable>;
}

export const Step = memo(function Step({ step, turnId, store, compact }: StepProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const tone = step.state === "failed" ? colors.danger
    : step.state === "waiting" || step.state === "unknown" ? (colors.v2Amber ?? colors.warn)
    : step.state === "running" ? (colors.replyActionInk ?? colors.text)
    : colors.textSecondary;
  if (compact && (step.state === "succeeded" || step.state === "waiting") && step.label !== STOP_REQUEST_STEP) {
    const Icon = step.state === "succeeded" ? SuccessIcon : ClockIcon;
    return <View accessible accessibilityLabel={`${step.label}，${stepStatus(step)}`}
      style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 28 }}>
      <Icon size={14} color={colors.textSecondary} />
      <Text style={text(fonts.small, { flex: 1, color: colors.textSecondary })}>{step.label}{step.state === "waiting" && !step.label.startsWith("等待") ? " · 等待确认" : ""}</Text>
    </View>;
  }
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 32, flexWrap: "wrap" }}>
    <StepStateIcon state={step.state} />
    <Text style={text(fonts.small, { color: step.state === "running" ? tone : colors.text, weight: step.state === "running" ? "600" : "400", flex: 1 })}>
      {step.label === "调用工具" ? "操作记录（用途未区分）" : step.label}
    </Text>
    <Text style={text(fonts.tiny, { color: tone })}>{stepStatus(step)}</Text>
    {step.retryable && <RetryRead step={step} turnId={turnId} store={store} />}
  </View>;
});

export const PrivateSteps = memo(function PrivateSteps({ store, turnId, messageId, inline, computer, host }: {
  store: BotStore; turnId?: string; messageId?: string; inline?: boolean; computer?: boolean; host?: string;
}) {
  const id = turnId ?? store.getSnapshot().active?.privateOperations?.find(op => op.source.sourceMessageId === messageId)?.source.turnId ?? "";
  const source = store.privateSteps;
  const group = useSyncExternalStore(useCallback(fn => source.subscribe(id, fn), [source, id]), () => source.get(id));
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  if (!group?.steps.length) return null;
  const { steps, total, expanded } = group;
  const issue = steps.find(s => s.state === "waiting") ?? steps.findLast(s => s.state === "failed" || s.state === "unknown"
    || s.state === "stopped" || s.label === STOP_REQUEST_STEP || s.label === DISPATCH_PREVIEW_STEP);
  const desktop = computer || steps.some(s => /^(操作电脑|查看电脑|执行电脑命令|核对浏览器操作)/.test(s.label));
  if (inline && !issue && !desktop && !expanded) return null;
  const current = issue ?? steps.findLast(s => s.state !== "succeeded") ?? steps[steps.length - 1]!;
  const count = steps.filter(s => s.state === "succeeded").length;
  const allDone = count === total && current.state === "succeeded";
  const partial = total > steps.length;
  if (desktop) {
    const recent = steps.slice(-3);
    if (issue && !recent.includes(issue)) recent[0] = issue;
    return <View style={{ paddingHorizontal: 4 }}>
      <Pressable accessibilityRole="button" accessibilityLabel="电脑操作" accessibilityState={{ expanded: !group.folded }}
        onPress={() => source.fold(id)} style={{ flexDirection: "row", alignItems: "center", minHeight: 42 }}>
        <Text numberOfLines={1} style={text(fonts.small, { weight: "600", color: colors.text, flex: 1 })}>{host ? `电脑操作 · ${host}` : "电脑操作"}</Text>
        <View style={{ transform: [{ rotate: group.folded ? "0deg" : "180deg" }] }}><ChevronDownIcon size={13} color={colors.text} /></View>
      </Pressable>
      {!group.folded && <>
        {(expanded ? steps : recent).map(step => <Step compact key={step.toolCallId} step={step} store={store} turnId={id} />)}
        {total > 3 && <Pressable accessibilityRole="button" accessibilityState={{ expanded: !!expanded }} onPress={() => source.toggle(id)}
          style={{ minHeight: 38, justifyContent: "center", paddingLeft: 22 }}>
          <Text style={text(fonts.small, { weight: "600", color: colors.replyActionInk })}>
            {expanded ? "收起" : partial ? `查看已载入的 ${steps.length} 步（共 ${total} 步）` : `全部 ${total} 步`}
          </Text>
        </Pressable>}
      </>}
    </View>;
  }
  // Legacy ledgers used the same generic label for discovery and real calls.
  const ambiguous = steps.some(s => s.label === "调用工具");
  const summary = current.label === STOP_REQUEST_STEP && current.state === "succeeded" ? stepStatus(current)
    : current.label === DISPATCH_PREVIEW_STEP && current.state === "succeeded" ? current.label
    : ambiguous && !issue ? "操作记录" : current.label === "调用工具" ? `操作记录 · ${stepStatus(current)}`
    : allDone && !partial ? `已完成 ${total} 项操作` : `${current.label} · ${stepStatus(current)}`;
  return <View>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: !!expanded }}
      accessibilityLabel={ambiguous ? summary : `${summary}，${partial ? `显示 ${steps.length} 步` : `已完成 ${count} 步`}，共 ${total} 步`} onPress={() => source.toggle(id)}
      style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 7 }}>
      <StepStateIcon state={current.state} />
      <Text numberOfLines={1} style={text(fonts.small, { flexShrink: 1, color: colors.textSecondary, weight: "500" })}>{summary}</Text>
      {!allDone && !ambiguous ? <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{partial ? `共 ${total} 步` : `${count}/${total}`}</Text> : null}
      <View style={{ transform: [{ rotate: expanded ? "180deg" : "0deg" }] }}>
        <ChevronDownIcon size={12} color={colors.textSecondary} />
      </View>
    </Pressable>
    {expanded && <View style={{ marginLeft: 7, paddingLeft: 13, borderLeftWidth: 2, borderLeftColor: colors.border, gap: 2, marginBottom: 6 }}>
      {steps.map(step => <Step key={step.toolCallId} step={step} store={store} turnId={id} />)}
      {total > steps.length && <Text style={text(fonts.tiny, { color: colors.textSecondary })}>仅列出 {steps.length} 步</Text>}
    </View>}
  </View>;
});
