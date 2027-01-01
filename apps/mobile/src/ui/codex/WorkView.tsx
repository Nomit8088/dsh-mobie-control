import { useLayoutEffect, useRef } from "react";
import { ScrollView, Text, View } from "react-native";
import type { BotWorkItem, BotWorkView } from "@dsh-mobile/protocol";
import type { WorkDisplay } from "../../chat/work-progress.ts";
import { ActionButton, Card, Hint, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

const run = { accepted: "已受理", running: "运行中", ended: "本轮已结束", failed: "本轮失败",
  cancelled: "已取消", interrupted: "已中断", unknown: "执行情况待核实" };
const goal = { complete: "目标已完成", incomplete: "目标未完成", unverified: "目标完成情况待核实" };
const artifact = { declared: "已声明文件，能否打开待核实", readable: "文件可打开", unverified: "文件待核实" };

/** Plain text only. Keep this outside the transcript, quote, copy and reply actions. */
export function WorkView({ state, onSource, onChoose, canOpen, onOpen, onNext, onDismiss, onShown, onConnections }: {
  state: WorkDisplay | null;
  onConnections?: () => void;
  onSource: (index: number) => void;
  onChoose: (ordinal: number) => void;
  canOpen?: (ordinal: number) => boolean;
  onOpen: (ordinal: number) => void;
  onNext: () => void;
  onDismiss: () => void;
  onShown?: (view: BotWorkView) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const current = useRef<WorkDisplay | null>(null);
  useLayoutEffect(() => {
    const previous = current.current?.view;
    current.current = state;
    if (state?.view && previous !== state.view) onShown?.(state.view);
  }, [state, onShown]);
  useLayoutEffect(() => () => { current.current = null; }, []);
  if (!state) return null;
  const { source, options, message, view } = state;
  const press = (action: () => void) => () => { if (current.current === state) action(); };
  const body = text(fonts.body, { color: colors.text });
  const title = text(fonts.body, { color: colors.text, weight: "600" });
  let filePosition = 0;
  const fileNumber = (item: BotWorkItem) => item.artifact === "declared" || item.artifact === "readable"
    ? `第${++filePosition}份 · ` : "";
  return <ScrollView style={{ maxHeight: "40%", flexGrow: 0 }} keyboardShouldPersistTaps="handled"
    contentContainerStyle={{ paddingHorizontal: metrics.space.lg, paddingBottom: metrics.space.xs }}>
    <Card style={{ padding: metrics.space.md, gap: metrics.space.sm }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
        <View style={{ flex: 1, gap: metrics.space.xs }}>
          {source && <Text style={title}>{source}</Text>}
          {message && <Hint accessibilityLiveRegion="polite">{message}</Hint>}
          {options?.length && !message ? <Text style={title}>请选择要查询的来源</Text> : null}
          {view?.outcome === "choose" && <Text style={title}>{"prompt" in view ? view.prompt : "你想查哪一项？"}</Text>}
          {view?.outcome === "unavailable" && <Hint>{view.coverage === 'partial'
            ? '已查范围内暂未核实到符合条件的记录，范围未查全。请回原入口核对。'
            : '暂时无法核实，请回原入口查看。'}</Hint>}
          {view?.outcome === "found" && !message && <Hint accessibilityLiveRegion="polite">
            {view.coverage !== "complete" ? "仅显示已查到的内容，范围未查全。"
              : view.count === 0 ? "没有符合条件的记录。" : view.count !== undefined ? `共 ${view.count} 项` : "查询结果"}
          </Hint>}
        </View>
        <ActionButton size="sm" label="关闭" accessibilityLabel="关闭临时查询" onPress={press(onDismiss)} />
      </View>
      {options?.map((label, i) => <ActionButton key={i} label={label} onPress={press(() => onSource(i))} />)}
      {source && !options && <ActionButton size="sm" label="回原 Bot 查看" onPress={press(() => onOpen(0))} />}
      {state.personal && onConnections && <ActionButton size="sm" label="连接与设备" onPress={press(onConnections)} />}
      {view?.outcome === "choose" && "items" in view && view.items.map((item, i) =>
        <ActionButton key={i} label={`${i + 1}. ${fileNumber(item)}${item.label}`} onPress={press(() => onChoose(i + 1))} />)}
      {view?.outcome === "found" && view.items.map((item, i) => {
        const file = item.artifact && fileNumber(item) + artifact[item.artifact];
        const status = [item.run && run[item.run], item.goal && goal[item.goal], file]
          .filter(Boolean).join(" · ");
        const label = `${i + 1}. ${item.label ?? "工作记录"}`;
        return <View key={i} style={{ gap: metrics.space.xs, borderTopWidth: 1, borderColor: colors.hairline, paddingTop: metrics.space.sm }}>
          <Text style={title}>{label}</Text>
          {status ? <Text style={body}>{status}</Text> : null}
          {item.facts?.map((fact, index) => <Text key={index} style={body}>{fact.text}</Text>)}
          {item.entryRef && (!canOpen || canOpen(i + 1)) && <ActionButton size="sm" label="查看原记录" accessibilityLabel={`查看原记录 ${label}`}
            onPress={press(() => onOpen(i + 1))} />}
        </View>;
      })}
      {view?.phase === "final" && view.outcome === "found" && view.nextCursor && <ActionButton label="下一页" onPress={press(onNext)} />}
    </Card>
  </ScrollView>;
}
