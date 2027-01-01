import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { FlatList, Share, Text, View } from "react-native";
import type { BotToolTraceResult } from "@dsh-mobile/protocol";
import { planReply } from "../../chat/bot-reply-plan.ts";
import { replyRows } from "../../chat/bot-reply-view.ts";
import type { PluginClipboard } from "../../contracts/plugin-interactions.ts";
import type { BotChatMessage, BotStore } from "../../store/bot-store.ts";
import { MarkdownBlock } from "./MarkdownBlock.tsx";
import { ParagraphActions } from "./ParagraphActions.tsx";
import { text } from "./Primitives.tsx";
import { Step } from "./PrivateSteps.tsx";
import { CodexSheet, SheetRow } from "./Sheet.tsx";
import { useCodexColors, useCodexFonts } from "./tokens.ts";
import { ClockIcon, CodeBracketsIcon, CopyIcon, FileIcon, QuoteIcon } from "./icons.tsx";

const eventKinds = { add: "加载", remove: "释放", read: "读取", write: "写入" };
const statuses = { ok: "成功", failed: "失败", cancelled: "已取消", unknown: "待核实" };

function TraceDetails({ trace }: { trace: BotToolTraceResult | "loading" }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const style = text(fonts.small, { color: colors.text });
  if (trace === "loading" || trace.state === "unavailable") return <Text accessibilityLiveRegion="polite" style={style}>
    {trace === "loading" ? "正在读取详情…" : "本次详情已不可用"}
  </Text>;
  const tokens = [trace.inputTokens !== undefined && `输入 ${trace.inputTokens}`,
    trace.outputTokens !== undefined && `输出 ${trace.outputTokens}`,
    trace.cachedInputTokens !== undefined && `缓存输入 ${trace.cachedInputTokens}`].filter(Boolean);
  return <>
    <Text style={style}>模型请求 {trace.modelRequests} 次 · 能力发现 {trace.discoveries} 次</Text>
    <Text style={style}>业务调用 {trace.businessCalls} 次 · 总耗时 {trace.elapsedMs} 毫秒</Text>
    {!!tokens.length && <Text style={style}>Token · {tokens.join(" · ")}</Text>}
    {trace.events.map(event => <Text key={event.seq} style={style}>
      {[`${event.seq}. 第 ${event.step} 步`, `${eventKinds[event.kind]} · ${event.label}`,
        event.status && statuses[event.status], event.elapsedMs !== undefined && `${event.elapsedMs} 毫秒`].filter(Boolean).join(" · ")}
    </Text>)}
    {trace.truncated && <Text style={text(fonts.tiny, { color: colors.textSecondary })}>仅显示部分事件，总计包含全部调用</Text>}
  </>;
}

function ReplyTools({ message, store }: { message: BotChatMessage; store: BotStore }) {
  const colors = useCodexColors();
  const turn = store.replyRecordTurn(message) ?? "";
  const steps = store.privateSteps;
  const group = useSyncExternalStore(useCallback(fn => steps.subscribe(turn, fn), [steps, turn]), () => steps.get(turn));
  const [records, setRecords] = useState(false);
  const [detail, setDetail] = useState<{ message: BotChatMessage; trace: BotToolTraceResult | "loading" }>();
  const trace = detail?.message === message ? detail.trace : undefined;
  const cancel = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    setDetail(undefined);
    setRecords(false);
    return () => { cancel.current?.(); cancel.current = undefined; };
  }, [message, store]);
  const toggleTrace = () => {
    if (cancel.current) {
      cancel.current();
      cancel.current = undefined;
      setDetail(undefined);
    } else {
      setDetail({ message, trace: "loading" });
      cancel.current = store.openToolTrace(message, trace => setDetail({ message, trace }));
    }
  };
  const canTrace = store.canViewToolTrace(message);
  return <>
    {!!group?.steps.length && <SheetRow icon={<ClockIcon color={colors.textSecondary} />} title={records ? "收起操作记录" : "操作记录"} onPress={() => setRecords(!records)} />}
    {records && group && <View style={{ paddingHorizontal: 16, gap: 6 }}>
      {group.steps.map(step => <Step key={step.toolCallId} store={store} turnId={turn} step={step} />)}
      {group.total > group.steps.length && <Text>仅显示部分记录</Text>}
    </View>}
    {canTrace && <SheetRow icon={<CodeBracketsIcon color={colors.textSecondary} />} title={trace ? "收起技术详情" : "技术详情"} onPress={toggleTrace} />}
    {canTrace && trace && <View style={{ padding: 16, gap: 8 }}><TraceDetails trace={trace} /></View>}
  </>;
}

export function PrivateReplyMenu({ message, scope, store, onClose, onQuote, clipboard, notify, linksEnabled }: {
  message: BotChatMessage;
  store?: BotStore;
  scope: string;
  onClose: () => void;
  onQuote: ((value: string, start: number) => void) | undefined;
  clipboard: PluginClipboard | undefined | null;
  notify: (message: string, tone: "success" | "warn") => void;
  linksEnabled: boolean;
}) {
  const [reading, setReading] = useState(false);
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { text: value, messageId, truncated } = message;
  const rows = useMemo(() => !reading ? [] : replyRows({ key: messageId, kind: "message" },
    planReply({ messageId, text: value, sourceRevision: value, scope })).reverse(), [reading, value, messageId, scope]);
  const copy = !clipboard || clipboard.available === false ? undefined : (content: string) => {
    const result = clipboard.copy(content, Date.now() + 3000);
    void result.then(() => notify(truncated ? "已复制 · 仅限已加载部分" : "已复制到剪贴板", "success"), () => notify("复制失败", "warn"));
    return result;
  };
  const quote = onQuote && ((content: string, start: number) => { onQuote(content, start); onClose(); });
  return <CodexSheet visible bottomInset={0} onClose={onClose} title={reading ? "单独阅读" : "回复操作"} scroll={!reading}>
    {truncated && <Text style={text(fonts.small, { paddingHorizontal: 16, color: colors.warn })}>回复已截断，仅包含已加载部分</Text>}
    {reading ? <FlatList data={rows} keyExtractor={row => row.key} style={{ flexShrink: 1 }}
      contentContainerStyle={{ padding: 16, maxWidth: 660, width: "100%", alignSelf: "center", gap: 10 }}
      renderItem={({ item }) => <View style={{ gap: 10 }}>{item.section?.parts.map(part =>
        <ParagraphActions key={part.key} text={value.slice(part.start, part.end)} sourceOffsets onCopy={copy}
          onQuote={quote && ((content, start = 0) => quote(content, part.start + start))}>
          <MarkdownBlock nodes={part.nodes} linksEnabled={linksEnabled} selectable={false} onCopyCode={copy} />
        </ParagraphActions>)}</View>} /> : <>
      <SheetRow title="单独阅读" icon={<FileIcon color={colors.textSecondary} />} onPress={() => setReading(true)} />
      {copy ? <SheetRow title="复制回复" icon={<CopyIcon color={colors.textSecondary} />} onPress={() => { void copy(value); onClose(); }} />
        : <SheetRow title="分享回复" onPress={() => { void Share.share({ message: value }).catch(() => notify("无法分享回复", "warn")); }} />}
      {quote && <SheetRow title="引用回复" icon={<QuoteIcon color={colors.textSecondary} />} onPress={() => quote(value, 0)} />}
      {store && <ReplyTools store={store} message={message} />}
    </>}
  </CodexSheet>;
}
