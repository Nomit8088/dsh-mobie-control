import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { createChatReducer } from "../../chat/index.ts";
import { messageText } from "../../chat/message-quote.ts";
import type { PlatformBusinessState, PlatformBusinessStore } from "../../store/platform-business.ts";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

export function PlatformBusinessPanel({ business }: { business: PlatformBusinessStore }) {
  const state = useSyncExternalStore(business.subscribe, business.getSnapshot);
  if (state.active === null) return null;
  const generation = state.active;
  return <ConnectedPanel key={JSON.stringify(generation)} business={business} state={state} />;
}

function ConnectedPanel({ business, state }: { business: PlatformBusinessStore; state: PlatformBusinessState }) {
  const colors = useCodexColors();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [draft, setDraft] = useState("");
  const messages = useMemo(() => {
    if (state.sessionId === null || state.history === null) return [];
    const reducer = createChatReducer(state.sessionId);
    const cursor = state.history.records.reduce((max, { event }) => Math.max(max, event.seq), 0);
    reducer.applySnapshot({ ...state.history, cursor, projections: {} }, state.sessionId);
    return reducer.getState().items.flatMap((item) => {
      const message = messageText(item);
      return message ? [{ ...message, seq: item.seq }] : [];
    });
  }, [state.history, state.sessionId]);

  useEffect(() => {
    if (state.sessions === null) run(() => business.listSessions());
    // Initial read per connected panel. Later re-reads are explicit.
  }, [business]);

  function run(action: () => Promise<void>, failure = "暂时无法读取平台业务数据") {
    if (pending.current) return;
    const identity = state.active;
    const current = () => business.getSnapshot().active === identity;
    pending.current = true;
    setBusy(true);
    setNotice("");
    void action().catch(() => {
      if (current()) setNotice(failure);
    }).finally(() => {
      pending.current = false;
      if (current()) setBusy(false);
    });
  }

  const muted = text(metrics.font.small, { color: colors.textSecondary });
  const button = (label: string, onPress: () => void, disabled = busy) => (
    <Pressable accessibilityRole="button" disabled={disabled} accessibilityState={{ disabled }} onPress={onPress}
      style={{ minHeight: 44, justifyContent: "center", opacity: disabled ? 0.5 : 1 }}>
      <Text style={text(metrics.font.body, { color: colors.text, weight: "600" })}>{label}</Text>
    </Pressable>
  );

  return <View style={{ gap: metrics.space.sm }}>
    <Text accessibilityLiveRegion="polite" style={muted}>独享实例已连接</Text>
    {button("刷新平台会话", () => run(() => business.listSessions()))}
    {state.sessions?.length === 0 && <Text style={muted}>没有可用会话</Text>}
    {state.sessions?.map(({ sessionId, title }) => <View key={sessionId}>
      {button(title || sessionId, () => run(async () => {
        if (state.sessionId !== sessionId) setDraft("");
        await business.openHistory(sessionId);
      }))}
    </View>)}
    {state.sessionId !== null && state.history !== null && <View style={{ gap: metrics.space.sm }}>
      <Text style={muted}>最近的会话消息</Text>
      {messages.length === 0 && <Text style={muted}>这段历史没有可显示的文字消息</Text>}
      {messages.map(({ kind, text: value, truncated, seq }) => <Text selectable key={`${seq}:${kind}`} style={muted}>
        {kind === "user" ? "你" : "助手"} · {value}{truncated ? "（已截断）" : ""}
      </Text>)}
      <TextInput accessibilityLabel="平台会话消息" placeholder="输入消息" placeholderTextColor={colors.textTertiary}
        editable={!busy} multiline maxLength={4000} value={draft} onChangeText={setDraft}
        style={{ color: colors.text, borderColor: colors.border, borderWidth: 1, borderRadius: 8, padding: 10 }} />
      {button("发送到平台会话", () => run(async () => {
        const identity = state.active;
        await business.sendMessage(draft);
        if (business.getSnapshot().active !== identity) return;
        setDraft("");
        setNotice("消息已加入发送队列");
      }, "未收到发送确认。请先刷新会话，确认后再发送。"), busy || draft.trim().length === 0)}
    </View>}
    {notice !== "" && <Text accessibilityLiveRegion="polite" style={muted}>{notice}</Text>}
    {button("断开独享实例", () => business.disconnect(), false)}
  </View>;
}
