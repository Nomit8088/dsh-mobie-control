import { memo, useCallback, useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import type { BotPrivateStep } from "@dsh-mobile/protocol";
import type { BotStore } from "../../store/bot-store.ts";
import { text } from "./Primitives.tsx";
import { useCodexColors, useCodexFonts } from "./tokens.ts";

const status = {
  preparing: "准备中", running: "进行中", succeeded: "已完成", failed: "失败", waiting: "等待确认", stopped: "已停止", unknown: "待核实",
};
const symbols = { preparing: "○", running: "◷", succeeded: "✓", failed: "!", waiting: "◷", stopped: "■", unknown: "?" };

type StepProps = { step: BotPrivateStep; turnId: string; store: BotStore };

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

const Step = memo(function Step({ step, turnId, store }: StepProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const tone = step.state === "failed" ? colors.danger : step.state === "waiting" || step.state === "unknown" ? colors.warn : colors.textSecondary;
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 34, paddingStart: 12, flexWrap: "wrap" }}>
    <Text style={text(fonts.small, { color: colors.text, flex: 1 })}>{step.label}</Text>
    <Text style={text(fonts.small, { color: tone })}>{status[step.state]}</Text>
    {step.retryable && <RetryRead step={step} turnId={turnId} store={store} />}
  </View>;
});

export const PrivateSteps = memo(function PrivateSteps({ store, turnId, messageId }: { store: BotStore; turnId?: string; messageId?: string }) {
  const id = turnId ?? store.getSnapshot().active?.privateOperations?.find(op => op.source.sourceMessageId === messageId)?.source.turnId ?? "";
  const source = store.privateSteps;
  const group = useSyncExternalStore(useCallback(fn => source.subscribe(id, fn), [source, id]), () => source.get(id));
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  if (!group?.steps.length) return null;
  const { steps, total, expanded } = group;
  const current = steps.find(s => s.state === "waiting") ?? [...steps].reverse().find(s => s.state !== "succeeded") ?? steps[steps.length - 1]!;
  const count = steps.filter(s => s.state === "succeeded").length;
  const partial = total > steps.length;
  const summary = `${current.label} · ${status[current.state]}`;
  return <View>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: !!expanded }}
      accessibilityLabel={`${summary}，${partial ? `显示 ${steps.length} 步` : `已完成 ${count} 步`}，共 ${total} 步`} onPress={() => source.toggle(id)}
      style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Text style={text(fonts.small, { color: colors.textSecondary })}>{symbols[current.state]}</Text>
      <Text numberOfLines={1} style={text(fonts.small, { flexShrink: 1, color: colors.textSecondary })}>{summary}</Text>
      <Text style={text(fonts.small, { color: colors.textSecondary })}>{partial ? `共 ${total} 步` : `${count}/${total}`} {expanded ? "⌃" : "⌄"}</Text>
    </Pressable>
    {expanded && steps.map(step => <Step key={step.toolCallId} step={step} store={store} turnId={id} />)}
    {expanded && total > steps.length && <Text style={text(fonts.small, { color: colors.textSecondary })}>仅列出 {steps.length} 步</Text>}
  </View>;
});
