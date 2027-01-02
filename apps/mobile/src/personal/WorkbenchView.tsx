import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Alert, BackHandler, FlatList, Keyboard, Text, TextInput, View } from "react-native";
import type { PersonalStatus } from "@dsh-mobile/protocol";
import { buildChatRows, chatTurnActive } from "../chat/index.ts";
import { messageRunEdges, transcriptRunRole } from "../chat/message-runs.ts";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { ChatMessageRow, ChatRow } from "../ui/codex/ChatRows.tsx";
import { ActionButton, text } from "../ui/codex/Primitives.tsx";
import { TopBar, TopBarBackButton, TopBarTitle } from "../ui/codex/TopBar.tsx";
import type { TerminalTransport } from "../store/terminal.ts";
import { TerminalModal } from "../ui/codex/TerminalModal.tsx";
import { useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import type { PersonalWorkbench } from "./workbench.ts";
import { pendingOperation } from "./operations.ts";
import { SessionActions } from "./sensitive/SessionActions.tsx";
import type { RouteSelection } from "./routes.ts";
import { RouteSettings } from "./RouteSettings.tsx";
import { RemovalView, type OnRemoved } from "./RemovalView.tsx";
import { CacheControl } from "./CacheView.tsx";
import { AlertSettings } from "./AlertSettings.tsx";
import { PersonalTaskHome } from "./PersonalTaskHome.tsx";

const labels: Record<PersonalStatus, string> = {
  not_dispatched: "未发送", intent: "已登记，待核实", dispatching: "正在投递，待核实", unknown: "结果待核实",
  accepted: "电脑已受理", running: "正在执行", completed: "已完成", failed: "执行失败", cancelled: "已取消", incomplete: "未完成",
};
const nothing = () => {};
const noTools = new Set<string>();
const operationLabels = { "session/send": "最近消息", "session/create": "新建会话", "approval/respond": "处理审批", "question/respond": "回答提问" };

export function WorkbenchView({ bench, onBack, externalSwitch, onConnectRoute, onRemoved }: {
  bench: PersonalWorkbench; onBack: () => void; externalSwitch?: boolean; onConnectRoute?: (selection: RouteSelection) => void; onRemoved?: OnRemoved;
}) {
  const colors = useCodexColors(), fonts = useCodexFonts();
  const snapshot = useSyncExternalStore(bench.subscribe, bench.getSnapshot);
  const { sessions, operations, chat, pending, error, pendingRevision, settlement, subscriptionKey } = snapshot;
  const [drafts, setDrafts] = useState(new Map<string, { text: string }>());
  const currentDrafts = useRef(drafts);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [showRoutes, setShowRoutes] = useState(false);
  const [terminalTransport, setTerminalTransport] = useState<TerminalTransport | null>(null);
  const running = useRef(false);
  const submitted = useRef(new Map<string, { id?: string }>());
  const { client } = bench;
  const network = client.routeKind === "systemVpn" ? "系统 VPN" : "局域网";
  const selected = sessions.find(s => s.sessionId === chat?.sessionId);
  const canUseTerminal = !!selected && bench.supportsTerminal?.() === true;
  useEffect(() => {
    setTerminalTransport(null);
  }, [selected?.sessionId, subscriptionKey, bench]);
  const entry = selected && drafts.get(selected.sessionId);
  const draft = entry?.text ?? "";
  const latest = operations.findLast(r => !selected || r.resourceId === selected.sessionId);
  const message = selected && operations.findLast(r => r.method === "session/send" && r.resourceId === selected.sessionId);
  const pendingOps = operations.filter(pendingOperation);
  const unresolved = pendingOps.some(r => r.method === (selected ? "session/send" : "session/create") && (!selected || r.resourceId === selected.sessionId));
  const rows = buildChatRows(chat, []).filter(r => r.kind === "streaming" || r.kind === "item" && ["user", "assistant"].includes(r.item.kind));
  const roles = rows.map(transcriptRunRole);
  const hint = text(fonts.small, { color: colors.textSecondary });
  const body = text(fonts.body, { color: colors.text });
  function putDraft(id: string, value?: string) {
    const next = new Map(currentDrafts.current);
    if (value === undefined) next.delete(id);
    else next.set(id, { text: value });
    currentDrafts.current = next;
    setDrafts(next);
  }
  function current() {
    return !!subscriptionKey && subscriptionKey === bench.getSnapshot().subscriptionKey;
  }
  function edit(value: string) {
    if (!selected || !current()) return;
    submitted.current.delete(selected.sessionId);
    putDraft(selected.sessionId, value);
  }
  // Editing, even to the same text, detaches this draft from the earlier send.
  useEffect(() => {
    if (busy || !submitted.current.size) return;
    for (const row of operations) {
      if (row.method !== "session/send" || submitted.current.get(row.resourceId)?.id !== row.operationId || pendingOperation(row)) continue;
      submitted.current.delete(row.resourceId);
      if (row.status === "accepted") putDraft(row.resourceId);
    }
  }, [busy, operations]);
  function restore(value: string) {
    const load = () => {
      if (selected && currentDrafts.current.get(selected.sessionId) === entry && !running.current) edit(value);
    };
    if (!draft || draft === value) load();
    else Alert.alert("替换当前草稿？", "输入框已有未发送的文字。载入后请核对内容，再手动发送。", [
      { text: "保留当前文字", style: "cancel" }, { text: "载入离线草稿", onPress: load },
    ]);
  }
  async function run(job: () => Promise<unknown>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setNotice("");
    try { await job(); }
    catch { setNotice("操作未能核实，请检查连接和安全存储，先核对原操作。"); }
    finally { running.current = false; setBusy(false); }
  }
  function back() {
    if (showRoutes) { setShowRoutes(false); return; }
    if (selected) { setNotice(""); bench.back(); return; }
    if (externalSwitch) return onBack();
    if (pendingOps.length || busy) Alert.alert("离开工作台？", `有 ${pendingOps.length} 项结果待核实。电脑可能继续执行，重连后可查询原操作。`,
      [{ text: "留下", style: "cancel" }, { text: "断开连接", onPress: onBack }]);
    else onBack();
  }
  useEffect(() => {
    if (showRoutes) return;
    const handler = BackHandler.addEventListener("hardwareBackPress", () => { back(); return true; });
    return () => handler.remove();
  });

  if (showRoutes) return <RouteSettings client={client} onClose={() => setShowRoutes(false)} onConnect={onConnectRoute} />;
  return <KeyboardViewport>
    <TopBar>
      <TopBarBackButton onPress={back} />
      <TopBarTitle title={selected?.title ?? "工作台"}
        subtitle={selected ? `${client.binding.name} · ${network} · ${selected.canSend ? "可发送" : "只读"}` : `${network} · ${sessions.length} 个授权会话`} />
      {canUseTerminal && <ActionButton label="终端" size="sm" onPress={() => { Keyboard.dismiss(); setTerminalTransport(bench.createTerminalTransport()); }} />}
      {!selected && <ActionButton label="刷新" size="sm" disabled={busy} onPress={() => void run(() => bench.load())} />}
    </TopBar>
    {(notice || error || pending || latest || settlement || pendingOps.length > 0) && <View style={{ paddingHorizontal: 16, paddingVertical: 8, gap: 6 }}>
      {(notice || error) && <Text accessibilityRole="alert" style={text(fonts.small, { color: colors.danger })}>{notice || error}</Text>}
      {pending && <Text accessibilityLiveRegion="polite" style={body}>{selected?.canApprove || selected?.canAnswer
        ? "会话有待办。手机未获授权的事项请在电脑上处理。" : "当前会话有待办，请在电脑上处理。"}</Text>}
      {settlement && <Text accessibilityLiveRegion="polite" style={body}>{settlement}</Text>}
      {latest && <Text accessibilityLiveRegion="polite" style={hint}>{operationLabels[latest.method]} · {latest.interactionKey && latest.status === "accepted"
        ? "已提交，结算结果待核实" : labels[latest.status]}</Text>}
      {message && message !== latest && <Text accessibilityLiveRegion="polite" style={hint}>最近消息 · {labels[message.status]}</Text>}
      {message && <ActionButton label="查看消息请求号" size="sm"
        onPress={() => Alert.alert("消息请求号", `${message.operationId}\n\n可在电脑的「已授权的手机」中选择这台设备，点「核对消息受理」。请勿将请求号分享给他人。`)} />}
      {pendingOps.length > 0 && <ActionButton label={`核对 ${pendingOps.length} 项原操作`} disabled={busy} onPress={() => void run(() => bench.recover())} />}
    </View>}
    {chat && selected ? <>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", paddingHorizontal: 16, paddingTop: 8, gap: 8 }}>
        <SessionActions key={subscriptionKey} bench={bench} session={selected} revision={pendingRevision} initialPending={snapshot.initialPending} />
        <CacheControl key={subscriptionKey + ":cache"} cache={bench.cache} chat={chat} title={selected.title}
          onDraft={selected.canSend && !busy ? restore : undefined} />
      </View>
      <FlatList key={selected.sessionId} data={rows} inverted keyExtractor={row => row.key} style={{ flex: 1 }}
        contentContainerStyle={{ padding: 16, gap: 12 }} maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 48 }}
        ListEmptyComponent={<Text style={hint}>还没有消息。</Text>}
        ListFooterComponent={chat.hasMore && client.supports("session/history") ?
          <ActionButton label="加载更早的消息" disabled={busy} onPress={() => void run(() => bench.older())} /> : undefined}
        renderItem={({ item: row, index }) => {
          const runEdges = messageRunEdges(roles, index, true);
          if (row.kind === "streaming") return <ChatRow row={{ ...row, reasoningText: undefined }} expandedTools={noTools}
            onToggleTools={nothing} onOpenTool={nothing} onOpenReasoning={nothing} runEdges={runEdges} />;
          if (row.kind !== "item" || row.item.kind !== "user" && row.item.kind !== "assistant") return null;
          return <ChatMessageRow item={row.item} runEdges={runEdges} linksEnabled={false} />;
        }} />
      {selected.canSend && <View style={{ padding: 12, gap: 10, borderTopWidth: 1, borderColor: colors.hairline }}>
        <Text style={hint}>仅支持文字。电脑工具沿用此会话的审批设置。</Text>
        <View style={{ flexDirection: "row", gap: 10, alignItems: "flex-end" }}>
          <TextInput key={subscriptionKey} accessibilityLabel="输入会话消息" value={draft} onChangeText={edit} editable={!busy} multiline maxLength={64000}
            placeholder="输入消息" placeholderTextColor={colors.textSecondary} style={[body, { flex: 1, backgroundColor: colors.bgElevated,
              minHeight: 44, maxHeight: 140, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 10 }]} />
          <ActionButton label={chatTurnActive(chat) ? "排队" : "发送"} variant="primary" disabled={busy || !draft.trim() || unresolved}
            onPress={() => void run(async () => {
              if (!current() || busy || unresolved || !draft.trim() || currentDrafts.current.get(selected.sessionId) !== entry
                || submitted.current.has(selected.sessionId)) return;
              putDraft(selected.sessionId, draft);
              const attempt: { id?: string } = {};
              submitted.current.set(selected.sessionId, attempt);
              try { await bench.send(draft, subscriptionKey, id => { attempt.id = id; }); }
              finally { if (!attempt.id) submitted.current.delete(selected.sessionId); }
            })} />
        </View>
      </View>}
    </> : null}
    <PersonalTaskHome bench={bench} visible={!selected} sessions={sessions} operations={operations} run={run}>
      {!sessions.length && <Text style={hint}>此电脑暂无可见会话。请在电脑上核对授权。</Text>}
      {client.context.kind === "workbench" && client.supports("session/create") && client.context.workspaceIds.map(id => <ActionButton key={id} disabled={busy || unresolved}
        label={`在 ${id} 新建会话`} onPress={() => {
          if (!busy && !unresolved && snapshot === bench.getSnapshot()) void run(() => bench.create(id));
        }} />)}
      {onConnectRoute && client.supports("personal/routes/get") && client.native.preparePersonalVpnRoute &&
        <ActionButton label="外出访问 · 已有系统 VPN" disabled={busy} onPress={() => setShowRoutes(true)} />}
      <AlertSettings alerts={bench.alerts} />
      {!busy && <RemovalView native={client.native} keyRef={client.binding.keyRef} client={client} onRemoved={onRemoved} freeze={() => bench.dispose()} />}
    </PersonalTaskHome>
    {selected && canUseTerminal && terminalTransport && (
      <TerminalModal
        visible
        sessionId={selected.sessionId}
        sessionTitle={selected.title}
        transport={terminalTransport}
        onClose={() => setTerminalTransport(null)}
      />
    )}
  </KeyboardViewport>;
}
