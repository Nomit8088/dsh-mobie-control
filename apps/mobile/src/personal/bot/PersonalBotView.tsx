import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { BackHandler, FlatList, ScrollView, Text, TextInput, View } from "react-native";
import { BOT_THREAD_MAX_TITLE, type PersonalStatus } from "@dsh-mobile/protocol";
import { KeyboardViewport } from "../../ui/hooks/KeyboardViewport.tsx";
import { ChatBubbleRow } from "../../ui/codex/ChatBubbles.tsx";
import { BotAvatar } from "../../ui/codex/BotAvatar.tsx";
import { ActionButton, ListRow, text } from "../../ui/codex/Primitives.tsx";
import { TopBar, TopBarBackButton, TopBarTitle } from "../../ui/codex/TopBar.tsx";
import { useCodexColors, useCodexFonts } from "../../ui/codex/tokens.ts";
import { AlertSettings } from "../AlertSettings.tsx";
import { RemovalView, type OnRemoved } from "../RemovalView.tsx";
import { RouteSettings } from "../RouteSettings.tsx";
import type { RouteSelection } from "../routes.ts";
import { pendingBotOperation, type PersonalBot } from "./bot.ts";

const status: Record<PersonalStatus, string> = {
  intent: "已登记，待核实", dispatching: "正在投递", accepted: "已受理", not_dispatched: "未发送",
  running: "正在回复", completed: "已完成", cancelled: "已取消", failed: "失败", incomplete: "未完成", unknown: "结果待核实",
};
const actions = { "bot/turn/send": "消息", "bot/thread/create": "新建话题", "bot/model/set": "切换模型" };
const workbenchNotice = '当前连接是独立个人 Bot，没有查询电脑任务的权限。请返回连接列表，选择已配对的个人工作台，重新核对授权后打开原会话查看进度或结果。';

export function PersonalBotView({ bot, onBack, onRemoved, onConnectRoute }: {
  bot: PersonalBot; onBack(): void; onRemoved?: OnRemoved; onConnectRoute?: (route: RouteSelection) => void;
}) {
  const colors = useCodexColors(), fonts = useCodexFonts();
  const state = useSyncExternalStore(bot.subscribe, bot.getSnapshot);
  const { threadId, subscriptionKey, threads, messages, stream, models, operations, issue, usage } = state;
  const { client } = bot;
  const [page, showPage] = useState<"chat" | "settings" | "routes">("chat");
  const pageEpoch = useRef(0);
  const epoch = pageEpoch.current;
  function setPage(next: typeof page) {
    if (epoch !== pageEpoch.current || page === next) return;
    pageEpoch.current++;
    showPage(next);
  }
  const [drafts, setDrafts] = useState(new Map<string, { text: string; operationId?: string }>());
  const currentDrafts = useRef(drafts);
  const [title, setTitle] = useState<{ text: string; operationId?: string }>({ text: "" });
  const currentTitle = useRef(title);
  function putTitle(value: string, operationId?: string) {
    currentTitle.current = { text: value, operationId };
    setTitle(currentTitle.current);
  }
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const lock = useRef(false);
  const hint = text(fonts.small, { color: colors.textSecondary });
  const body = text(fonts.body, { color: colors.text, lineHeight: fonts.body * 1.5 });
  const input = { ...body, borderWidth: 1, borderColor: colors.border, borderRadius: 16, backgroundColor: colors.bgElevated,
    minHeight: 46, maxHeight: 140, paddingHorizontal: 14, paddingVertical: 10 };
  const entry = threadId ? drafts.get(threadId) : undefined;
  const draft = entry?.operationId ? "" : entry?.text ?? "";
  const selected = threads.find(t => t.threadId === threadId);
  const latest = operations.findLast(r => r.resourceId === threadId || r.method !== "bot/turn/send");
  const pending = bot.pendingCount();
  function putDraft(id: string, value: string, operationId?: string) {
    const next = new Map(currentDrafts.current).set(id, { text: value, operationId });
    currentDrafts.current = next;
    setDrafts(next);
  }
  function current() {
    const live = bot.getSnapshot();
    return epoch === pageEpoch.current && !!subscriptionKey && live.subscriptionKey === subscriptionKey && live.threadId === threadId;
  }
  const edit = (value: string) => { if (threadId && current()) putDraft(threadId, value); };
  const run = async (action: () => Promise<unknown>) => {
    if (lock.current || !current()) return;
    lock.current = true;
    setBusy(true);
    setNotice("");
    try { await action(); }
    catch (error) {
      if (error instanceof Error && error.message === 'work/independent') return setNotice(workbenchNotice);
      if (error instanceof Error && error.message === "turn/model-not-allowed" && bot.getSnapshot().issue) return;
      setNotice(error instanceof Error && error.message === "storage/unavailable"
        ? "无法保存或核实操作记录。请检查手机存储空间并核对原操作。"
        : "操作未能核实。请检查连接和权限，并核对原操作。");
    }
    finally { lock.current = false; setBusy(false); }
  };
  function back() {
    if (page !== "chat") { setPage("chat"); return; }
    onBack();
  }
  // This in-memory copy never enters the operation journal and can only restore the original draft.
  useEffect(() => {
    if (busy) return;
    for (const row of operations) {
      if (row.method === "bot/thread/create" && currentTitle.current.operationId === row.operationId && !pendingBotOperation(row)) {
        putTitle(row.status === "not_dispatched" ? currentTitle.current.text : "");
      }
      const held = currentDrafts.current.get(row.resourceId);
      if (!held?.operationId || held.operationId !== row.operationId || row.method !== "bot/turn/send" || pendingBotOperation(row)) continue;
      putDraft(row.resourceId, row.status === "not_dispatched" ? held.text : "");
    }
  }, [busy, operations]);
  useEffect(() => {
    if (page === "routes") return;
    const listener = BackHandler.addEventListener("hardwareBackPress", () => { back(); return true; });
    return () => listener.remove();
  });
  if (page === "routes") return <RouteSettings client={client} onClose={() => setPage("settings")} onConnect={onConnectRoute} />;
  const rows = [...messages];
  if (stream?.text) rows.push({ role: "assistant", text: stream.text, createdAt: stream.at,
    messageId: `stream:${stream.turnId}`, turnId: stream.turnId });
  const name = client.binding.name;
  return <KeyboardViewport>
    <TopBar>
      <TopBarBackButton onPress={back} />
      <TopBarTitle title={page === "chat" ? name : "话题与设置"} subtitle={page === "chat" ? selected?.title ?? "独立 Bot" : name} />
      {page === "chat" && <ActionButton size="sm" label="话题与设置" onPress={() => setPage("settings")} />}
    </TopBar>
    {(!!notice || !!issue || !!latest || pending > 0) && <View style={{ paddingHorizontal: 16, paddingVertical: 8, gap: 6 }}>
      {!!(notice || issue) && <Text accessibilityRole="alert" style={text(fonts.small, { color: colors.danger })}>{notice || issue}</Text>}
      {notice === workbenchNotice && <ActionButton label="返回连接列表" size="sm" onPress={onBack} />}
      {latest && <Text accessibilityLiveRegion="polite" style={hint}>{actions[latest.method]} · {status[latest.status]}
        {latest.method === "bot/turn/send" && latest.status === "completed" ? usage ? ` · ${usage.totalTokens} tokens` : " · 用量未提供" : ""}</Text>}
      {pending > 0 && <ActionButton label={`核对 ${pending} 项原操作`} size="sm" disabled={busy} onPress={() => void run(() => bot.recover())} />}
    </View>}
    {page === "settings" ? <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, gap: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={body}>我的话题</Text>
        <ActionButton size="sm" label={client.supports("bot/model/options") ? "刷新话题和模型" : "刷新话题"}
          disabled={busy} onPress={() => void run(() => bot.refreshSettings())} />
      </View>
      {threads.map(t => <ListRow key={t.threadId} accessibilityLabel={t.title} onPress={() => void run(async () => {
        await bot.open(t.threadId); setPage("chat");
      })}>
        <Text style={body}>{t.title}{t.threadId === threadId ? "（当前）" : ""}</Text>
        <Text style={hint}>{t.isMain ? "主话题 · " : ""}{t.messageCount} 条消息</Text>
      </ListRow>)}
      {bot.canWrite("bot/thread/create") && <>
        <TextInput accessibilityLabel="新话题标题" placeholder="话题名称" placeholderTextColor={colors.textSecondary}
          editable={!busy} maxLength={BOT_THREAD_MAX_TITLE} value={title.operationId ? "" : title.text}
          onChangeText={value => { if (current()) putTitle(value); }} style={input} />
        <ActionButton label="新建话题" disabled={busy || !!title.operationId || !title.text.trim()} onPress={() => void run(async () => {
          if (busy || title.operationId || !title.text.trim() || currentTitle.current !== title) return;
          const result = await bot.createThread(title.text, id => {
            if (currentTitle.current === title) putTitle(title.text, id);
          });
          if (result.status === "completed") {
            if (currentTitle.current === title) putTitle("");
            setPage("chat");
          }
        })} />
      </>}
      {models && <Text style={body}>当前模型 · {models.selectedModel ?? "暂不可用"}</Text>}
      {models && bot.canWrite("bot/model/set") && models.modelCatalog.map(model => <ActionButton key={model} label={model}
        disabled={busy || model === models.selectedModel} onPress={() => {
          if (!busy && model !== models.selectedModel && models === bot.getSnapshot().models) void run(() => bot.setModel(model));
        }} />)}
      {onConnectRoute && client.supports("personal/routes/get") && client.native.preparePersonalVpnRoute &&
        <ActionButton label="外出访问 · 已有系统 VPN" disabled={busy} onPress={() => setPage("routes")} />}
      <AlertSettings alerts={bot.alerts} />
      <RemovalView client={client} native={client.native} keyRef={client.binding.keyRef} onRemoved={onRemoved} freeze={() => bot.dispose()} />
    </ScrollView> : <>
      <FlatList key={threadId} data={rows.reverse()} inverted keyExtractor={item => item.messageId} style={{ flex: 1 }}
        contentContainerStyle={{ padding: 16, gap: 12 }} maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 48 }}
        ListEmptyComponent={<Text style={hint}>{state.loading ? "正在读取话题…" : "当前话题暂无消息。"}</Text>}
        ListFooterComponent={state.cursor ? <ActionButton label="加载更多消息" disabled={busy} onPress={() => void run(() => bot.older())} /> : undefined}
        renderItem={({ item }) => <ChatBubbleRow role={item.role} content={item.text} time={item.createdAt} linksEnabled={false}
          avatar={<BotAvatar name={name} size={32} />} tone="bot" />} />
      <View style={{ padding: 12, gap: 8, borderTopWidth: 1, borderColor: colors.hairline }}>
        {bot.canWrite("bot/turn/send") ? <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-end" }}>
          <TextInput key={subscriptionKey} accessibilityLabel="输入消息" value={draft} editable={!busy} multiline maxLength={64000} onChangeText={edit}
            placeholder="发送文字消息" placeholderTextColor={colors.textSecondary} style={[input, { flex: 1 }]} />
          <ActionButton label="发送" variant="primary" disabled={busy || !draft.trim()} onPress={() => void run(async () => {
            if (!threadId || !draft.trim() || currentDrafts.current.get(threadId) !== entry) return;
            await bot.send(draft, id => {
              if (currentDrafts.current.get(threadId) === entry) putDraft(threadId, draft, id);
            });
          })} />
        </View> : <Text style={hint}>{busy || state.loading ? "正在处理…" : pending ? "请等待原回合结束，或核对原操作。"
          : "当前仅可查看历史。请在 Bot 节点核对模型可用性和聊天权限。"}</Text>}
      </View>
    </>}
  </KeyboardViewport>;
}
