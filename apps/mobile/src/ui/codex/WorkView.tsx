import { useLayoutEffect, useRef, useState } from "react";
import { Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import type { BotWorkItem, BotWorkView } from "@dsh-mobile/protocol";
import type { WorkDisplay } from "../../chat/work-progress.ts";
import { ActionButton, Card, Hint, text } from "./Primitives.tsx";
import { ChevronDownIcon, ChevronRightIcon, CloseIcon, ListIcon } from "./icons.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { useCodexColors, useCodexFonts } from "./tokens.ts";

const run = { accepted: "已受理", running: "运行中", ended: "本轮已结束", failed: "本轮失败",
  cancelled: "已取消", interrupted: "已中断", unknown: "执行情况待核实" };
const goal = { complete: "目标已完成", incomplete: "目标未完成", unverified: "目标完成情况待核实" };
const artifact = { declared: "已声明文件，能否打开待核实", readable: "文件可打开", unverified: "文件待核实" };

/** Keep temporary results out of message history, quote, copy and reply actions. */
export function WorkView({ state, title, bottomInset, composing, onSource, onChoose, canOpen, onAsk, onOpen, onNext, onDismiss, onShown, onConnections }: {
  state: WorkDisplay | null;
  title?: string;
  bottomInset?: number;
  composing?: boolean;
  onConnections?: () => void;
  onSource: (index: number) => void;
  onChoose: (ordinal: number) => void;
  canOpen?: (ordinal: number) => boolean;
  onAsk?: (ordinal: number) => void;
  onOpen: (ordinal: number) => void;
  onNext: () => void;
  onDismiss: () => void;
  onShown?: (view: BotWorkView) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { height } = useWindowDimensions();
  const current = useRef<WorkDisplay | null>(null);
  const view = state?.view;
  const [display, setDisplay] = useState<{ requestId?: string; threadId?: string; viewRef?: string; mode: "folded" | "full" | "summary" }>({ mode: "summary" });
  const mode = display.requestId === view?.requestId && display.threadId === view?.threadId && display.viewRef === view?.viewRef
    ? display.mode : "summary";
  const change = (mode: typeof display.mode) => setDisplay({ requestId: view?.requestId, threadId: view?.threadId, viewRef: view?.viewRef, mode });
  const full = mode === "full", collapsed = mode === "folded";
  useLayoutEffect(() => { if (composing) change("folded"); }, [composing]);
  useLayoutEffect(() => {
    const previous = current.current?.view;
    current.current = state;
    if (view && previous !== view) onShown?.(view);
  }, [state, onShown, view]);
  useLayoutEffect(() => () => { current.current = null; }, []);
  if (!state) return null;
  const { source, options, message } = state;
  const press = (action: () => void) => () => { if (current.current === state) action(); };
  const body = text(fonts.small, { color: colors.text });
  const heading = text(fonts.small, { color: colors.text, weight: "600", flexShrink: 1 });
  const muted = text(fonts.tiny, { color: colors.textSecondary });
  const row = { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 34 } as const;
  const items = view?.outcome === "found" ? view.items : [];
  const count = view?.outcome === "found" && view.coverage === "complete" ? view.count : undefined;
  const label = [source || title || "查询结果", count !== undefined ? `共 ${count} 项` : undefined].filter(Boolean).join(" · ");
  const list = items.length > 0;
  const close = <Pressable accessibilityRole="button" accessibilityLabel="关闭" accessibilityHint="清除临时查询结果" hitSlop={5}
    onPress={press(onDismiss)} style={{ width: 30, minHeight: 32, justifyContent: "center", alignItems: "center" }}>
    <CloseIcon size={14} color={colors.text} />
  </Pressable>;
  let filePosition = 0;
  const fileNumber = (item: BotWorkItem) => item.artifact === "declared" || item.artifact === "readable"
    ? `第${++filePosition}份 · ` : "";
  const rows = items.map((item, index) => {
    const ordinal = index + 1;
    const file = item.artifact && fileNumber(item) + artifact[item.artifact];
    const summary = [item.run && run[item.run], item.goal && goal[item.goal], file].filter(Boolean).join(" · ");
    const open = item.entryRef && (!canOpen || canOpen(ordinal));
    const name = item.label ?? "工作记录";
    const detail = full || items.length === 1;
    const facts = item.facts?.map(fact => fact.text).join("\n");
    const inline = !summary && facts && facts.length <= 12 && !facts.includes("\n");
    const status = inline ? facts : summary;
    const action = open ? onOpen : onAsk;
    return <View key={ordinal} style={{ borderTopWidth: 1, borderColor: colors.hairline }}>
      <Pressable accessibilityRole="button" disabled={!action} accessibilityLabel={`${open ? "查看原记录" : "追问"} ${ordinal}. ${name} ${status}`}
        style={row} onPress={press(() => { change(open ? "summary" : "folded"); action?.(ordinal); })}>
        <Text style={muted}>{String(ordinal).padStart(2, "0")}</Text>
        <Text numberOfLines={detail ? undefined : 1} style={[body, { flex: 1 }]}>{name}</Text>
        {!!status && <Text numberOfLines={detail ? undefined : 1} style={[muted, { maxWidth: "51%" },
          (item.goal === "complete" || (inline && status === "健康")) && { color: colors.v2Green }]}>{status}</Text>}
        {action && <ChevronRightIcon size={11} color={colors.text} />}
      </Pressable>
      {!!facts && !inline && <Text numberOfLines={detail ? undefined : 1} style={[muted, { paddingBottom: 5 }]}>{facts}</Text>}
    </View>;
  });
  const next = view?.phase === "final" && view.outcome === "found" && view.nextCursor
    ? <ActionButton size="sm" label="下一页" onPress={press(onNext)} /> : null;
  const warning = message ?? (view?.outcome === "found" && view.coverage !== "complete" ? "仅显示已查到的内容，范围未查全。" : undefined);
  return <>
    <ScrollView style={{ maxHeight: height <= 470 ? "20%" : "34%", flexGrow: 0 }} keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingHorizontal: 13, paddingBottom: 2 }}>
      <Card style={{ paddingHorizontal: 13, paddingTop: 4, paddingBottom: 6, gap: 0, borderWidth: 1, borderColor: colors.border,
        borderRadius: 16, backgroundColor: colors.bgRow }}>
        <View style={row}>
          {list ? <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: !collapsed }}
            onPress={press(() => change(collapsed ? "summary" : "folded"))} style={[row, { flex: 1 }]}>
            <ListIcon size={16} color={colors.text} />
            <Text numberOfLines={1} style={heading}>{label}</Text>
            <View style={{ transform: [{ rotate: collapsed ? "180deg" : "0deg" }] }}><ChevronDownIcon size={12} color={colors.text} /></View>
          </Pressable> : <View style={{ flex: 1 }}>
            {!!source && <Text style={heading}>{source}</Text>}
            {options?.length && !message ? <Text style={heading}>请选择要查询的来源</Text> : null}
            {view?.outcome === "choose" && <Text style={heading}>{"prompt" in view ? view.prompt : "你想查哪一项？"}</Text>}
            {view?.outcome === "unavailable" && <Hint>{view.coverage === "partial"
              ? "已查范围内暂未核实到符合条件的记录，范围未查全。请回原入口核对。" : "暂时无法核实，请回原入口查看。"}</Hint>}
            {count === 0 && <Hint>没有符合条件的记录。</Hint>}
            {warning && <Text accessibilityLiveRegion="polite" style={muted}>{warning}</Text>}
          </View>}
          {close}
        </View>
        {(!list || !collapsed) && <>
          {list && warning && <Text accessibilityLiveRegion="polite" style={muted}>{warning}</Text>}
          {options?.map((name, i) => <ActionButton key={i} label={name} onPress={press(() => onSource(i))} />)}
          {source && !options && <ActionButton size="sm" label="回原 Bot 查看" onPress={press(() => onOpen(0))} />}
          {state.personal && onConnections && <ActionButton size="sm" label="连接与设备" onPress={press(onConnections)} />}
          {view?.outcome === "choose" && "items" in view && view.items.map((item, i) =>
            <ActionButton key={i} label={`${i + 1}. ${fileNumber(item)}${item.label}`} onPress={press(() => onChoose(i + 1))} />)}
          {!full && rows.slice(0, 3)}
          {list && <Pressable accessibilityRole="button" accessibilityLabel="查看全部查询结果" style={row} onPress={press(() => change("full"))}>
            <Text style={text(fonts.small, { weight: "600", color: colors.replyActionInk })}>{next ? `查看本页 ${items.length} 项` : `查看全部 ${items.length} 项`}</Text>
            <ChevronRightIcon size={11} color={colors.replyActionInk} />
          </Pressable>}
          {!full && next}
        </>}
      </Card>
    </ScrollView>
    {list && full && <CodexSheet visible title="查询结果" bottomInset={bottomInset ?? 0} onClose={press(() => change("summary"))}>
      <View style={{ paddingHorizontal: 16 }}>
        <Text style={heading}>{label}</Text>
        {warning && <Text style={muted}>{warning}</Text>}
        {rows}{next}
      </View>
    </CodexSheet>}
  </>;
}
