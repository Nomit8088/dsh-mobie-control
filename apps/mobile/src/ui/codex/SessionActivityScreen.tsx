import { MAX_SUBAGENT_TEXT, type SessionActivityHistoryValue, type SessionJob, type SessionSubagent } from "@dsh-mobile/protocol";
import { useEffect, useRef, useState } from "react";
import { AppState, Modal, ScrollView, Text, View } from "react-native";
import { useTheme } from "../../theme/ThemeProvider.tsx";

import { encodeQuotes, hasQuote, type ChatQuote } from "../../chat/quote-cards.ts";
import { PlatformBusinessRpcError } from "../../protocol/platform-client.ts";
import { failureLabel } from "../../screens/platform-chat/helpers.ts";
import type { PlatformBusinessState, PlatformBusinessStore } from "../../store/platform-business.ts";
import { canMessageAgent } from "../../store/platform-business/types.ts";
import { KeyboardViewport } from "../hooks/KeyboardViewport.tsx";
import { screenEdges, useScreenInsets } from "../hooks/useScreenInsets.ts";
import { JobOutputView, SubagentHistoryView } from "./ActivityDetailViews.tsx";
import { appendJobOutput, mergeAgentHistory, oldestRecordSeq, recordedUserMessages, type JobOutputBuffer } from "./activity-helpers.ts";
import { atLiveEdge } from "./chat-feedback.ts";
import { ChatZoom } from "./ChatZoom.tsx";
import { CodexComposer, ComposerIconButton } from "./Composer.tsx";
import { ChevronRightIcon, RefreshIcon } from "./icons.tsx";
import { ActionButton, ListRow, text } from "./Primitives.tsx";
import { QuoteCards } from "./QuoteCards.tsx";
import { agentDescription, AGENT_ACTIVITY_LABELS, isLiveJob, SessionActivityList, type ActivitySelection, type ActivityTab } from "./SessionActivityList.tsx";
import { TopBar, TopBarBackButton, TopBarTitle } from "./TopBar.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

interface Props {
  business: PlatformBusinessStore;
  state: PlatformBusinessState;
  sessionId: string;
  title: string;
  tab: ActivityTab | null;
  onClose: () => void;
  onCopyText: (value: string) => void;
}

interface Conversation {
  draft: string;
  quotes: ChatQuote[];
  awaiting: { messageId: string; value: string; quotes: ChatQuote[] }[];
  sending?: boolean;
  error?: string;
  uncertain?: boolean;
}

// Keep unsent text and inbox receipts across page changes, only for this live session.
export function SessionActivityScreen(props: Props) {
  const { state, sessionId } = props;
  if (!state.active || state.accessLost || state.sessionId !== sessionId || !state.caps.includes("session/activity")) return null;
  return <ActivitySession key={JSON.stringify([state.active, state.mode, sessionId])} {...props} />;
}

function ActivitySession(props: Props) {
  const [conversations, setConversations] = useState(() => new Map<string, Conversation>());
  const positions = useRef(new Map<string, number>());
  return props.tab && <ActivityPages {...props} tab={props.tab} conversations={conversations} positions={positions.current}
    update={(id, value) => setConversations((old) => new Map(old).set(id, value))} />;
}

type Conversations = {
  conversations: Map<string, Conversation>;
  positions: Map<string, number>;
  update: (id: string, value: Conversation) => void;
};

function useForegroundRefresh(refresh: () => void, interval: number | null) {
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => {
    if (!interval) return;
    const timer = setInterval(() => { if (AppState.currentState === "active") latest.current(); }, interval);
    return () => clearInterval(timer);
  }, [interval]);
}

function ActivityPages({ business, state, sessionId, title, tab: initialTab, onClose, onCopyText, conversations, positions, update }:
  Props & { tab: ActivityTab } & Conversations) {
  const { reduceMotion } = useTheme();
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const [tab, setTab] = useState(initialTab);
  const [selection, setSelection] = useState<ActivitySelection | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const polling = useRef(false);
  const active = useRef(true);
  const current = () => {
    const snapshot = business.getSnapshot();
    return active.current && snapshot.active === state.active && snapshot.sessionId === sessionId && !snapshot.accessLost;
  };
  const activity = state.activity?.sessionId === sessionId ? state.activity : null;
  const job = selection?.kind === "job" ? activity?.jobs.find((item) => item.id === selection.job.id) : undefined;
  const agent = selection?.kind === "agent" ? activity?.subagents.find((item) => item.id === selection.agent.id) : undefined;
  const canStop = !!activity?.support.jobKill && state.caps.includes("session/job/kill");
  const canReadOutput = !!activity?.support.jobOutput && state.caps.includes("session/job/output");
  const refresh = async (stop?: SessionJob, quiet = false) => {
    if (locked.current || (quiet && polling.current) || !current()) return;
    if (stop && business.getSnapshot().activity?.jobs.find((item) => item.id === stop.id)?.status !== "running") return;
    if (quiet) polling.current = true;
    else locked.current = true;
    if (!quiet) { setBusy(true); setNotice(""); }
    let requested = false;
    try {
      if (stop) {
        await business.killJob(stop.id);
        if (!current()) return;
        requested = true;
        setNotice("已请求停止任务");
      }
      await business.refreshActivity();
    } catch (error) {
      if (current() && !quiet) setNotice(requested ? "已请求停止，暂时无法刷新状态" : failureLabel(error, stop ? "暂时无法停止任务" : "暂时无法读取会话活动"));
    } finally {
      if (quiet) polling.current = false;
      else locked.current = false;
      if (current() && !quiet) setBusy(false);
    }
  };
  useEffect(() => {
    active.current = true;
    void refresh();
    return () => { active.current = false; };
  }, []);
  const live = agent || activity?.subagents.some((entry) => entry.activity === "running") || activity?.jobs.some((entry) => isLiveJob(entry.status));
  useForegroundRefresh(() => void refresh(undefined, true), live && !(job && canReadOutput) ? 5000 : null);
  const back = () => {
    if (!selection) return onClose();
    setSelection(null);
    setNotice("");
    void refresh(undefined, true);
  };
  const common = { business, state, sessionId, title, current, onCopyText, onClose, back, refresh: () => void refresh() };
  return <Modal visible animationType={reduceMotion ? "none" : "slide"} statusBarTranslucent navigationBarTranslucent onRequestClose={back}>
    <View style={{ flex: 1, backgroundColor: colors.bg, ...screenEdges(insets), paddingBottom: insets.bottom }}>
      <KeyboardViewport>
        {!!notice && <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.textSecondary, padding: metrics.space.md })}>{notice}</Text>}
        {selection?.kind === "agent" ? <AgentChat key={selection.agent.id} {...common} agent={agent ?? selection.agent}
          available={!!agent} conversations={conversations} positions={positions} update={update} />
          : selection?.kind === "job" ? <JobPage key={selection.job.id} {...common} job={job ?? selection.job}
            busy={busy} canStop={canStop && !!job} canReadOutput={canReadOutput} onStop={() => void refresh(job)} />
          : <>
            <TopBar>
              <TopBarBackButton onPress={onClose} /><TopBarTitle title="会话活动" subtitle={title} />
              <ComposerIconButton label="刷新活动" disabled={busy} onPress={common.refresh}><RefreshIcon color={colors.text} /></ComposerIconButton>
            </TopBar>
            <SessionActivityList activity={activity} tab={tab} onTab={setTab} busy={busy} canStop={canStop}
              onSelect={(item) => { setNotice(""); setSelection(item); }} onStop={(item) => void refresh(item)} />
          </>}
      </KeyboardViewport>
    </View>
  </Modal>;
}

type PageProps = Pick<Props, "business" | "state" | "sessionId" | "title" | "onCopyText" | "onClose"> & {
  current: () => boolean; back: () => void; refresh: () => void;
};

function JobPage({ business, job, current, back, refresh, onCopyText, canReadOutput, canStop, busy, onStop }: PageProps & {
  job: SessionJob; canReadOutput: boolean; canStop: boolean; busy: boolean; onStop: () => void;
}) {
  const [buffer, setBuffer] = useState<JobOutputBuffer | null>(null);
  const [auto, setAuto] = useState(isLiveJob(job.status));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const reading = useRef(false);
  const read = async (fromStart = false) => {
    if (!canReadOutput || !current() || reading.current) return;
    reading.current = true;
    setLoading(true);
    setError("");
    try {
      const result = await business.readJobOutput(job.id, { from: fromStart ? 0 : buffer?.next ?? 0 });
      if (current()) setBuffer(appendJobOutput(fromStart ? null : buffer, result));
    } catch (err) {
      setError(failureLabel(err, "无法读取后台任务输出"));
      setAuto(false);
    } finally {
      reading.current = false;
      setLoading(false);
    }
  };
  useEffect(() => {
    if (canReadOutput && (!buffer || (auto && !isLiveJob(job.status) && isLiveJob(buffer.job.status)))) void read();
  }, [canReadOutput, job.status]);
  useForegroundRefresh(() => { if (!busy) void read(); }, canReadOutput && auto && isLiveJob(job.status) ? 2500 : null);
  return <>
    <TopBar>
      <TopBarBackButton onPress={back} /><TopBarTitle title="任务输出" subtitle={job.kind} />
      <ActionButton label="刷新状态" size="sm" disabled={busy || loading} onPress={refresh} />
    </TopBar>
    <ScrollView contentContainerStyle={{ padding: metrics.space.lg }}>
      <JobOutputView job={job} buffer={canReadOutput ? buffer : null} canReadOutput={canReadOutput} loading={loading} error={error}
        busy={busy} canKill={canStop} autoRefresh={auto} onToggleAutoRefresh={() => setAuto(!auto)} onRefresh={read}
        onKill={onStop} onCopyText={onCopyText} />
    </ScrollView>
  </>;
}

function AgentChat({ agent, available, business, state, sessionId, title, back, current, onClose, onCopyText, refresh,
  conversations, positions, update }: PageProps & Conversations & { agent: SessionSubagent; available: boolean }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const label = agent.label?.trim() || agent.id;
  const muted = text(fonts.small, { color: colors.textSecondary });
  const [history, setHistory] = useState<SessionActivityHistoryValue | null>(null);
  const [loading, setLoading] = useState<"older" | "latest" | null>(null);
  const [error, setError] = useState("");
  const reading = useRef(false);
  const sending = useRef(false);
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const restore = useRef(positions.get(agent.id));
  const follow = useRef(restore.current === undefined);
  const [jump, setJump] = useState<"new" | "away" | null>(follow.current ? null : "away");
  const pendingPage = useRef<SessionActivityHistoryValue | null>(null);
  const resume = () => {
    positions.delete(agent.id);
    follow.current = true;
    restore.current = undefined;
    setJump(null);
    if (pendingPage.current) {
      setHistory(pendingPage.current);
      pendingPage.current = null;
    }
  };
  const canRead = available && agent.historyAvailable && state.caps.includes("session/activity/history");
  const canSend = canMessageAgent(state, sessionId, agent.id);
  const conversation: Conversation = conversations.get(agent.id) ?? { draft: "", quotes: [], awaiting: [] };
  const { draft, quotes, awaiting, uncertain } = conversation;
  const payload = encodeQuotes(draft, quotes);
  const tooLong = payload.length > MAX_SUBAGENT_TEXT;
  const editable = canSend && !conversation.sending && !uncertain;
  const addQuote = (value: ChatQuote) => {
    if (!editable || sending.current || !current() || !value.text.trim()) return;
    if (hasQuote(quotes, value)) return update(agent.id, { ...conversation, error: "已经引用了这段文字" });
    const next = [...quotes, value];
    if (encodeQuotes(draft, next).length > MAX_SUBAGENT_TEXT) {
      return update(agent.id, { ...conversation, error: "加入引用后消息过长，请选择较短的片段" });
    }
    update(agent.id, { draft, awaiting, quotes: next });
  };
  const read = async (older = false) => {
    if (reading.current || !canRead || !current()) return;
    const beforeSeq = history && oldestRecordSeq(history.records);
    if (older && (!history?.hasMore || beforeSeq == null)) return;
    const pendingAtStart = pendingPage.current;
    reading.current = true;
    setLoading(older ? "older" : "latest");
    setError("");
    try {
      const page = await business.loadSubagentHistory(agent.id, older && history && beforeSeq != null
        ? { throughSeq: history.cursor, beforeSeq } : undefined);
      if (!current() || (older && pendingAtStart !== pendingPage.current)) return;
      if (older) {
        follow.current = false;
        setJump(previous => previous ?? "away");
      } else if (!follow.current && history && page.cursor > history.cursor) {
        setJump("new");
      }
      const merged = mergeAgentHistory(history, page, older);
      // A non-overlapping poll would discard the page currently being read.
      if (!older && !follow.current && history && page.hasMore && merged === page) {
        pendingPage.current = page;
      } else {
        if (!older) pendingPage.current = null;
        setHistory(merged);
      }
    } catch (err) {
      setError(failureLabel(err, "无法读取子代理记录"));
    } finally {
      reading.current = false;
      setLoading(null);
    }
  };
  useEffect(() => { if (canRead) void read(); }, [canRead, agent.activity, awaiting.length]);
  useForegroundRefresh(() => void read(), canRead && (agent.activity === "running" || awaiting.length > 0) ? 3500 : null);
  useEffect(() => {
    if (!history || !awaiting.length || conversation.sending) return;
    const recorded = recordedUserMessages(history.records);
    const remaining = awaiting.filter(({ messageId }) => !recorded.has(messageId));
    if (remaining.length !== awaiting.length) update(agent.id, { ...conversation, awaiting: remaining });
  }, [history, conversation]);

  const send = async () => {
    if (!payload.trim() || tooLong || !editable || sending.current ||
      !current() || !canMessageAgent(business.getSnapshot(), sessionId, agent.id)) return;
    sending.current = true;
    update(agent.id, { draft, quotes, awaiting, sending: true });
    try {
      const result = await business.sendSubagentMessage(agent.id, payload);
      update(agent.id, { draft: "", quotes: [], awaiting: [...awaiting, { messageId: result.messageId, value: draft, quotes }] });
      if (!follow.current) setJump("new");
      if (current()) refresh();
    } catch (err) {
      const unknown = !(err instanceof PlatformBusinessRpcError) ||
        ["operation/unknown", "transport/request-timeout", "authority/unavailable", "protocol/bad-frame"].includes(err.code);
      update(agent.id, { draft, quotes, awaiting, uncertain: unknown, error: unknown ? "发送结果未知，请先核对记录，避免重复发送"
        : failureLabel(err, "消息未发送，已保留草稿") });
    } finally {
      sending.current = false;
    }
  };
  return <>
    <TopBar>
      <TopBarBackButton onPress={back} />
      <TopBarTitle title={label} subtitle={`${agentDescription(agent)} · ${AGENT_ACTIVITY_LABELS[agent.activity]} · 第 ${agent.depth} 层`} />
      <ComposerIconButton label="刷新子代理记录" disabled={!!loading} onPress={() => { refresh(); void read(); }}>
        <RefreshIcon color={colors.text} />
      </ComposerIconButton>
    </TopBar>
    <ListRow style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, paddingVertical: metrics.space.sm,
      backgroundColor: colors.bgSection }} onPress={onClose}>
      <Text numberOfLines={1} style={[muted, { flex: 1 }]}>{`返回主会话 · ${title}`}</Text>
      <ChevronRightIcon color={colors.textSecondary} />
    </ListRow>
    <View style={{ flex: 1 }}>
      <ChatZoom>
        <ScrollView ref={scroll} style={{ flex: 1 }} keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: metrics.space.lg, gap: metrics.space.md }}
          onScroll={({ nativeEvent: event }) => {
            if (!history || restore.current !== undefined) return;
            if (atLiveEdge(event.contentSize.height - event.layoutMeasurement.height - event.contentOffset.y)) {
              if (!follow.current) resume();
            } else {
              if (follow.current) setJump("away");
              follow.current = false;
              positions.set(agent.id, event.contentOffset.y);
            }
          }} scrollEventThrottle={16}
          onLayout={() => { if (history && follow.current) scroll.current?.scrollToEnd({ animated: false }); }}
          onContentSizeChange={() => {
            if (restore.current !== undefined && history) {
              scroll.current?.scrollTo({ y: restore.current, animated: false });
              restore.current = undefined;
            } else if (follow.current) scroll.current?.scrollToEnd({ animated: false });
          }}>
          {canRead ? <SubagentHistoryView subagent={agent} records={history?.records ?? []} cursor={history?.cursor ?? null}
            hasMore={!!history?.hasMore} truncated={!!history?.truncated} loading={loading === "latest"} loadingOlder={loading === "older"}
            error={error} onLoadOlder={() => void read(true)} onCopyText={onCopyText} {...(editable && { onQuote: addQuote })} />
            : <Text style={muted}>{available ? "当前无法读取此子代理的记录" : "此子代理已不在当前活动列表中"}</Text>}
          {canRead && awaiting.map((receipt) => <View key={receipt.messageId} style={{ alignSelf: "flex-end", maxWidth: "84%", gap: 4 }}>
            {!!receipt.quotes.length && <QuoteCards quotes={receipt.quotes} />}
            {!!receipt.value.trim() && <Text selectable style={text(fonts.body, { color: colors.invert, backgroundColor: colors.text, borderRadius: metrics.radius.chip,
              padding: metrics.space.md })}>{receipt.value}</Text>}
            <Text style={muted}>已送达收件箱，等待记录同步</Text>
          </View>)}
        </ScrollView>
      </ChatZoom>
      {canRead && jump && <ActionButton label={jump === "new" ? "有新内容 ↓" : "回到最新"} size="sm"
        style={{ position: "absolute", right: metrics.space.lg, bottom: metrics.space.sm }}
        onPress={() => { resume(); scroll.current?.scrollToEnd({ animated: false }); }} />}
    </View>
    {canSend ? <CodexComposer inputLabel={`给${label}的消息`} placeholder={`给「${label}」发送消息…`}
      value={draft} onChange={(value) => update(agent.id, { draft: value, quotes, awaiting })} maxLength={MAX_SUBAGENT_TEXT}
      sendLabel={`发送给${label}`} onSend={send} sending={!!conversation.sending} disabled={!editable}
      canSend={!!payload.trim() && !tooLong} bottomInset={0} accessory={quotes.length || conversation.error || tooLong ? <View style={{ gap: metrics.space.xs }}>
        {!!quotes.length && <QuoteCards quotes={quotes} {...(editable && { onRemove: (index: number) =>
          update(agent.id, { draft, awaiting, quotes: quotes.filter((_, i) => i !== index) }) })} />}
        {(conversation.error || tooLong) && <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.warn })}>
          {conversation.error || `含引用的消息不能超过 ${MAX_SUBAGENT_TEXT} 个字符`}</Text>}
        {uncertain && <ActionButton label="已核对，恢复编辑" size="sm" onPress={() => update(agent.id, { draft, quotes, awaiting })} />}
      </View> : null} /> : <Text style={[muted, { textAlign: "center", padding: metrics.space.md }]}>
      {agent.mode === "one-shot" ? "单次子代理，仅可查看记录" : "当前子代理会话只读"}
    </Text>}
  </>;
}
