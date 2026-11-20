import { CAP_PLATFORM_SESSION_ACCESS, CAP_WORKSPACE_LIST, type QuestionItem } from "@dsh-mobile/protocol";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, Share, Text, TextInput, View } from "react-native";
import { randomUUID } from "expo-crypto";
import { Directory } from "expo-file-system";
import { WebView } from "react-native-webview";
import { DEFAULT_ATTACHMENT_LIMITS } from "../../attachments/limits.ts";
import { pickFromCamera, pickFromFiles, pickFromLibrary, readAttachmentBytes } from "../../attachments/picker.ts";
import { buildSendContent, hasSendableContent, type AttachmentUploadState, type DraftAttachment } from "../../attachments/types.ts";
import { buildChatRows, chatTurnActive, createChatReducer, queueStripSummary } from "../../chat/index.ts";
import { renderConversationMarkdown } from "../../chat/conversation-export.ts";
import { messageText } from "../../chat/message-quote.ts";
import { encodeBase64, previewMode, shouldStartPreviewNavigation } from "../../preview/model.ts";
import { buildViewerDocument } from "../../preview/viewer/document.ts";
import { createNativeSpeechInput } from "../../speech/native.ts";
import { getNativeModule } from "../../../modules/dsh-mobile-native/index.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { PlatformBusinessRpcError } from "../../protocol/platform-client.ts";
import { visiblePlatformSessions, type PlatformBusinessSession, type PlatformBusinessState, type PlatformBusinessStore } from "../../store/platform-business.ts";
import { pendingCardFromQuestion } from "../../store/logic.ts";
import { PendingCardView } from "../components/PendingCardView.tsx";
import { AttachmentDock } from "./AttachmentDock.tsx";
import { ChatRows } from "./ChatRows.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

export function PlatformBusinessPanel({ business }: { business: PlatformBusinessStore }) {
  const state = useSyncExternalStore(business.subscribe, business.getSnapshot);
  if (state.active === null) return null;
  return <ConnectedPanel key={JSON.stringify(state.active)} business={business} state={state} />;
}

function failureLabel(error: unknown, fallback: string): string {
  switch (error instanceof PlatformBusinessRpcError ? error.code : null) {
    case "resource/not-found": return "此会话已不可用，可能已失去访问权限";
    case "permission/denied": return "当前账号不再有权执行此操作";
    case "revision/conflict": return "共享设置已变更。请重新读取后再编辑";
    case "authority/unavailable": return "平台中心或授权服务暂不可用，未能确认操作";
    case "operation/conflict": return "操作发生冲突，请刷新并核对当前状态";
    case "operation/unknown":
    case "transport/request-timeout": return "未能确认操作结果。请先刷新并核对，避免重复提交";
    case "request/invalid": return "请检查账号 ID，移除重复项或会话所有者";
    default: return fallback;
  }
}

function useAction(current: () => boolean) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  function run(action: () => Promise<string | void>, fallback = "暂时无法读取平台业务数据") {
    if (pending.current || !current()) return;
    pending.current = true;
    setBusy(true);
    setNotice("");
    void action().then((result) => {
      if (result && current()) setNotice(result);
    }).catch((error: unknown) => {
      if (current()) setNotice(failureLabel(error, fallback));
    }).finally(() => {
      pending.current = false;
      if (current()) setBusy(false);
    });
  }
  return { busy, notice, run };
}

function Button({ label, onPress, onLongPress, disabled = false }: { label: string; onPress: () => void; onLongPress?: () => void; disabled?: boolean }) {
  const colors = useCodexColors();
  return <Pressable accessibilityRole="button" disabled={disabled} accessibilityState={{ disabled }} onPress={onPress} onLongPress={onLongPress}
    style={{ minHeight: 44, justifyContent: "center", opacity: disabled ? 0.5 : 1 }}>
    <Text style={text(metrics.font.body, { color: colors.text, weight: "600" })}>{label}</Text>
  </Pressable>;
}

function SpeechMic({ scope, revision, epoch, textRef, writeText, disabled }: {
  scope: string;
  revision: { current: number };
  epoch: number;
  textRef: { current: string };
  writeText: (text: string) => void;
  disabled: boolean;
}) {
  const locked = useRef(disabled);
  locked.current = disabled;
  const session = useMemo(() => {
    let native = {};
    try { native = getNativeModule(); } catch { native = {}; }
    return createNativeSpeechInput(native).createSession({
      readDraft: () => locked.current ? null : { scope, revision: revision.current, text: textRef.current },
      applyDraft: (text) => { revision.current += 1; writeText(text); },
    });
  }, [scope, revision, textRef, writeText]);
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  useEffect(() => {
    void session.refresh();
    return () => session.dispose();
  }, [session]);
  useEffect(() => { session.sync(); }, [session, epoch, disabled]);
  const listening = snapshot.phase === "listening" || snapshot.phase === "transcribing";
  return <Button label={snapshot.availability === "unavailable" ? "语音不可用" : listening ? "停止语音" : "语音输入"}
    disabled={disabled || snapshot.availability === "unavailable" || snapshot.phase === "starting"}
    onPress={() => { if (snapshot.phase === "idle") void session.start(); else void session.stop(); }} />;
}

function SessionPendingCard({ item, busy, business, sessionId, run, pendingApproval, setPendingApproval }: {
  item: PlatformBusinessState["pending"][number];
  busy: boolean;
  business: PlatformBusinessStore;
  sessionId: string;
  run: (action: () => Promise<string | void>, fallback?: string) => void;
  pendingApproval: PlatformBusinessState["pending"][number] | null;
  setPendingApproval: (value: PlatformBusinessState["pending"][number] | null) => void;
}) {
  const colors = useCodexColors();
  const muted = text(metrics.font.small, { color: colors.textSecondary });
  if (item.kind === "question") {
    return <PendingCardView compact
      card={pendingCardFromQuestion({ ...item, questions: item.questions as QuestionItem[], answerable: item.answerable && !busy })}
      onApprove={() => {}}
      onAnswer={(answers) => run(async () => {
        if (!business.getSnapshot().pending.includes(item)) throw new PlatformBusinessRpcError("permission/denied");
        await business.respondPending(sessionId, item.pendingId, { kind: "question", answers });
        return "答复已提交";
      })} />;
  }
  return <View>
    <Text style={muted}>{`待审批 · ${item.toolName}`}</Text>
    {item.answerable && <>
      {item.displayReason && <Text style={muted}>{item.displayReason}</Text>}
      {item.commandText && <Text style={muted}>{item.commandText}</Text>}
      {pendingApproval === item ? <>
        <Button label="确认允许一次" disabled={busy} onPress={() => run(async () => {
          if (!business.getSnapshot().pending.includes(item)) throw new PlatformBusinessRpcError("permission/denied");
          await business.respondPending(sessionId, item.pendingId, { kind: "approval", value: "allowed-once" });
          setPendingApproval(null);
          return "审批已提交";
        })} />
        <Button label="取消" onPress={() => setPendingApproval(null)} />
      </> : <Button label="允许一次" disabled={busy} onPress={() => setPendingApproval(item)} />}
      <Button label="拒绝" disabled={busy} onPress={() => run(async () => {
        if (!business.getSnapshot().pending.includes(item)) throw new PlatformBusinessRpcError("permission/denied");
        await business.respondPending(sessionId, item.pendingId, { kind: "approval", value: "rejected" });
        return "审批已提交";
      })} />
    </>}
  </View>;
}

function ConnectedPanel({ business, state }: { business: PlatformBusinessStore; state: PlatformBusinessState }) {
  const colors = useCodexColors();
  const current = () => business.getSnapshot().active === state.active;
  const { busy, notice, run } = useAction(current);
  const [draft, setDraft] = useState<{ workspaceId: string | null; text: string; submitted: boolean } | null>(null);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ items: PlatformBusinessSession[]; hasMore: boolean; nextCursor?: string } | null>(null);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [rename, setRename] = useState("");
  const visible = visiblePlatformSessions(state);
  const rows = found?.items ?? visible;
  const canOpen = state.caps.includes("session/history") || state.caps.includes("session/subscribe");
  const canDraft = canOpen && state.caps.includes("session/list") && state.caps.includes("session/send");
  const refresh = async () => {
    await business.loadCapabilities();
    if (current()) await business.listSessions();
    if (current()) await Promise.all([business.refreshPending(), business.subscribeNotifications()]);
  };
  const initialized = useRef(false);
  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;
    run(refresh);
  }, [business]);

  const muted = text(metrics.font.small, { color: colors.textSecondary });
  return <View style={{ gap: metrics.space.sm }}>
    <Text accessibilityLiveRegion="polite" style={muted}>{state.mode === "shared" ? "共享实例已连接" : "独享实例已连接"}</Text>
    <Button label="刷新平台会话" disabled={busy} onPress={() => run(refresh)} />
    {state.caps.includes("schedule/read") && <>
      <Button label="刷新定时计划" disabled={busy} onPress={() => run(async () => {
        const rows = await business.loadSchedules();
        return `定时计划 ${rows.length}`;
      })} />
      {state.schedules?.map((item) => <View key={item.id}>
        <Text style={muted}>{`${item.title} · ${item.status} · ${item.scheduledAt}`}</Text>
        {item.status === "active" && state.caps.includes("schedule/pause") && <Button label={`暂停 ${item.title}`} disabled={busy} onPress={() => run(async () => { await business.pauseSchedule(item); return "已暂停"; })} />}
        {item.status === "paused" && state.caps.includes("schedule/resume") && <Button label={`继续 ${item.title}`} disabled={busy} onPress={() => run(async () => { await business.resumeSchedule(item); return "已继续"; })} />}
        {state.caps.includes("schedule/delete") && <Button label={`删除 ${item.title}`} disabled={busy} onPress={() => run(async () => { await business.deleteSchedule(item); return "已删除"; })} />}
        {state.caps.includes("schedule/run") && item.status !== "inactive" && <Button label={`运行 ${item.title}`} disabled={busy} onPress={() => run(async () => {
          const outcome = await business.runSchedule(item);
          return outcome === "unknown" ? "运行结果未知，请勿重复提交" : "已请求运行一次";
        })} />}
      </View>)}
    </>}
    {state.workspaces && <>
      <Text style={muted}>工作区（只读） · {state.workspaces.length} 个</Text>
      <Button label="全部会话" disabled={busy || state.workspaceId === null} onPress={() => { setDraft(null); business.selectWorkspace(null); }} />
      {state.workspaces.map(({ workspaceId, title, sessionCount }) => <Button key={workspaceId}
        label={`${title || workspaceId} · ${sessionCount} 个可见会话`} disabled={busy || state.workspaceId === workspaceId}
        onPress={() => { setDraft(null); business.selectWorkspace(workspaceId); }} />)}
    </>}
    {state.canCreate && (!state.caps.includes(CAP_WORKSPACE_LIST) || state.workspaces !== null) && (draft && draft.workspaceId === state.workspaceId && canDraft ? <>
      <TextInput accessibilityLabel="平台新会话首条消息" placeholder="输入首条消息" placeholderTextColor={colors.textTertiary}
        multiline maxLength={4000} editable={!busy && !draft.submitted} value={draft.text}
        onChangeText={(value) => setDraft({ ...draft, text: value })} style={{ color: colors.text }} />
      <Button label="创建并发送" disabled={busy || draft.submitted || !draft.text.trim()} onPress={() => run(async () => {
        setDraft({ ...draft, submitted: true });
        await business.sendFirstMessage(draft.text);
        if (current()) setDraft(null);
        return "首条消息已加入发送队列";
      }, "首条消息未确认。请刷新并核对会话与消息，再决定是否重试。")} />
      <Button label="关闭草稿" disabled={busy} onPress={() => setDraft(null)} />
    </> : <Button label={state.workspaceId === null && state.workspaces ? "新建未分组会话" : "新建平台会话"} disabled={busy} onPress={() => {
      if (canDraft) {
        business.closeSelection();
        setDraft({ workspaceId: state.workspaceId, text: "", submitted: false });
        return;
      }
      run(async () => {
        const sessionId = await business.createSession();
        if (current()) await business.listSessions();
        if (current() && canOpen && visiblePlatformSessions(business.getSnapshot())?.some((row) => row.sessionId === sessionId)) await business.openHistory(sessionId);
        return "会话已创建";
      }, "未能确认创建结果。请先刷新会话，避免重复创建。");
    }} />)}
    {state.caps.includes("session/search") && <>
      <TextInput accessibilityLabel="搜索平台会话" placeholder="搜索会话" placeholderTextColor={colors.textTertiary}
        editable={!busy} maxLength={200} value={query} onChangeText={setQuery} style={{ color: colors.text }} />
      <Button label="搜索会话" disabled={busy || query.trim().length === 0} onPress={() => run(async () => {
        const page = await business.searchSessions(query);
        if (current()) setFound(page);
        return page.hasMore ? "还有更多搜索结果" : "搜索完成";
      }, "搜索没有完成。")} />
      {found?.hasMore === true && <Button label="更多搜索结果" disabled={busy} onPress={() => run(async () => {
        const page = await business.searchSessions(query, found.nextCursor);
        if (current()) setFound({ items: [...found.items, ...page.items], hasMore: page.hasMore, ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }) });
        return page.hasMore ? "还有更多搜索结果" : "搜索完成";
      }, "搜索没有完成。")} />}
      {found && <Button label="清除搜索" disabled={busy} onPress={() => setFound(null)} />}
    </>}
    {rows?.length === 0 && <Text style={muted}>{found ? "没有匹配的会话" : "没有可用会话"}</Text>}
    {rows?.map((row) => {
      const sessionId = row.sessionId;
      const title = `${row.pinned === true ? "置顶 · " : ""}${row.archived === true ? "已归档 · " : ""}${row.title || sessionId}`;
      return <View key={sessionId}>
        <Button label={title} disabled={busy || !canOpen || state.sessionId === sessionId} onPress={() => {
          setDraft(null);
          void business.openHistory(sessionId).catch(() => { /* Selection panel can refresh a failed load. */ });
        }} />
        <Button label={menuId === sessionId ? "收起管理" : "管理"} disabled={busy} onPress={() => {
          setMenuId(menuId === sessionId ? null : sessionId);
          setRename(row.title ?? "");
        }} />
        {menuId === sessionId && <>
          {state.caps.includes("session/rename") && <>
            <TextInput accessibilityLabel="会话标题" placeholder="会话标题" placeholderTextColor={colors.textTertiary}
              editable={!busy} maxLength={200} value={rename} onChangeText={setRename} style={{ color: colors.text }} />
            <Button label="重命名" disabled={busy || rename.trim().length === 0} onPress={() => run(async () => {
              await business.renameSession(sessionId, rename);
              return "标题已更新";
            }, "重命名没有完成。")} />
          </>}
          {row.archived === true && state.caps.includes("session/unarchive") && <Button label="取消归档" disabled={busy} onPress={() => run(async () => {
            await business.unarchiveSession(sessionId);
            return "已取消归档";
          }, "取消归档没有完成。")} />}
          {row.archived !== true && state.caps.includes("session/archive") && <Button label="归档" disabled={busy} onPress={() => run(async () => {
            await business.archiveSession(sessionId);
            return "已归档";
          }, "归档没有完成。")} />}
          {row.pinned === true && state.caps.includes("session/unpin") && <Button label="取消置顶" disabled={busy} onPress={() => run(async () => {
            await business.unpinSession(sessionId);
            return "已取消置顶";
          }, "取消置顶没有完成。")} />}
          {row.pinned !== true && state.caps.includes("session/pin") && <Button label="置顶" disabled={busy} onPress={() => run(async () => {
            await business.pinSession(sessionId);
            return "已置顶";
          }, "置顶没有完成。")} />}
          {found === null && state.caps.includes("session/reorder") && <Button label="移到列表末尾" disabled={busy} onPress={() => run(async () => {
            await business.reorderSession(sessionId);
            return "顺序已更新";
          }, "排序没有完成。")} />}
        </>}
      </View>;
    })}
    {state.sessionId !== null && <SelectedSession key={state.sessionId} business={business} state={state} sessionId={state.sessionId} />}
    {state.accessLost && <Text accessibilityLiveRegion="polite" style={muted}>此会话的访问权限已失效</Text>}
    {(busy || notice !== "") && <Text accessibilityLiveRegion="polite" accessibilityState={{ busy }} style={muted}>{busy ? "操作提交中…" : notice}</Text>}
    <Button label="断开平台实例" onPress={() => business.disconnect()} />
  </View>;
}

function PlatformPdf({ file }: { file: NonNullable<PlatformBusinessState["fileBytes"]> }) {
  const colors = useCodexColors();
  const { tokens } = useTheme();
  const html = useMemo(() => buildViewerDocument({ mode: "pdf", name: file.name,
    base64: encodeBase64(file.bytes), nonce: randomUUID(), dark: tokens.scheme === "dark" }), [file, tokens.scheme]);
  return <View style={{ height: 480 }}>
    {Boolean(file.missingFonts?.length) && <Text style={text(metrics.font.small, { color: colors.warn })}>
      缺少字体，排版可能不同 · {file.missingFonts?.join("、")}
    </Text>}
    <WebView source={{ html, baseUrl: "https://preview.invalid/" }} style={{ flex: 1, backgroundColor: colors.bg }}
      originWhitelist={["*"]} javaScriptEnabled domStorageEnabled={false} allowFileAccess={false}
      allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false} sharedCookiesEnabled={false}
      thirdPartyCookiesEnabled={false} mixedContentMode="never" setSupportMultipleWindows={false}
      onShouldStartLoadWithRequest={shouldStartPreviewNavigation} />
  </View>;
}

function SelectedSession({ business, state, sessionId }: { business: PlatformBusinessStore; state: PlatformBusinessState; sessionId: string }) {
  const colors = useCodexColors();
  const current = () => {
    const snapshot = business.getSnapshot();
    return snapshot.active === state.active && snapshot.sessionId === sessionId;
  };
  const { busy, notice, run } = useAction(current);
  const [draft, setDraft] = useState("");
  const [draftReady, setDraftReady] = useState(false);
  const speechRevision = useRef(0);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [speechEpoch, setSpeechEpoch] = useState(0);
  const noteDraft = (value: string | ((current: string) => string)) => {
    speechRevision.current += 1;
    setDraft(value);
    setSpeechEpoch((epoch) => epoch + 1);
  };
  const [attachments, setAttachments] = useState<DraftAttachment[]>([]);
  const [uploads, setUploads] = useState<Record<string, AttachmentUploadState>>({});
  const [sendMode, setSendMode] = useState<"queue" | "steer">("queue");
  const [queueEdit, setQueueEdit] = useState<{ id: string; text: string } | null>(null);
  const [shareDraft, setShareDraft] = useState<{ value: string; revision: number } | null>(null);
  const [confirmFork, setConfirmFork] = useState(false);
  const [forkNotice, setForkNotice] = useState("");
  const [pendingApproval, setPendingApproval] = useState<PlatformBusinessState["pending"][number] | null>(null);
  const [goalDraft, setGoalDraft] = useState("");
  const accessAvailable = state.caps.includes(CAP_PLATFORM_SESSION_ACCESS);
  const pendingHere = state.pending.filter((item) => item.sessionId === sessionId);
  const rows = useMemo(() => state.chat === null ? [] : [...buildChatRows(state.chat, pendingHere.map((item) => ({ pendingId: item.pendingId })))].reverse(), [pendingHere, state.chat]);
  const messages = useMemo(() => {
    if (state.chat !== null || state.history === null) return [];
    const reducer = createChatReducer(sessionId);
    const cursor = state.history.records.reduce((max, { event }) => Math.max(max, event.seq), 0);
    reducer.applySnapshot({ ...state.history, cursor, projections: {} }, sessionId);
    return reducer.getState().items.flatMap((item) => {
      const message = messageText(item);
      return message ? [{ ...message, seq: item.seq }] : [];
    });
  }, [state.chat, state.history, sessionId]);
  useEffect(() => {
    let cancelled = false;
    noteDraft("");
    setAttachments([]);
    setUploads({});
    setDraftReady(false);
    void business.loadDraft(sessionId).then((saved) => {
      if (cancelled) return;
      if (saved) {
        noteDraft(saved.text);
        setAttachments(saved.attachments.map((item) => ({
          localId: item.attachmentId, kind: item.kind, name: item.name ?? item.attachmentId, byteLength: 0, attachmentId: item.attachmentId,
        })));
      }
      setDraftReady(true);
    });
    return () => { cancelled = true; };
  }, [business, sessionId]);
  useEffect(() => {
    if (!draftReady || busy) return;
    const timer = setTimeout(() => { void business.saveDraft(sessionId, draft, attachments); }, 300);
    return () => clearTimeout(timer);
  }, [attachments, business, busy, draft, draftReady, sessionId]);
  useEffect(() => {
    if (!accessAvailable) return;
    run(async () => { await business.getSessionAccess(); });
  }, [accessAvailable, business, sessionId]);
  const uploadDraft = async (item: DraftAttachment) => {
    const bytes = await readAttachmentBytes(item);
    const uploaded = await business.uploadAttachment(item, bytes, (next) => {
      setUploads((current) => ({ ...current, [item.localId]: next }));
    });
    setAttachments((current) => current.map((row) => row.localId === item.localId ? { ...row, attachmentId: uploaded.attachmentId } : row));
  };
  const addAttachments = (pick: typeof pickFromFiles) => run(async () => {
    const remaining = DEFAULT_ATTACHMENT_LIMITS.maxCount - attachments.length;
    const picked = await pick({ limits: DEFAULT_ATTACHMENT_LIMITS, maxCount: remaining });
    if (picked.attachments.length > 0) {
      setAttachments((current) => [...current, ...picked.attachments].slice(0, DEFAULT_ATTACHMENT_LIMITS.maxCount));
      for (const item of picked.attachments) await uploadDraft(item);
    }
    if (picked.error !== undefined) return picked.error;
    return picked.attachments.length > 0 ? "附件已上传" : "未选择附件";
  });

  const muted = text(metrics.font.small, { color: colors.textSecondary });
  const input = { color: colors.text, borderColor: colors.border, borderWidth: 1, borderRadius: 8, padding: 10 };
  return <View style={{ gap: metrics.space.sm }}>
    <Button label="关闭会话" onPress={() => business.closeSelection()} />
    {state.caps.includes("session/subscribe") ? <>
      <Text accessibilityLiveRegion="polite" style={muted}>{state.following ? "正在接收会话更新" : "会话更新未连接"}</Text>
      <Button label={state.following ? "重新同步会话" : "接收会话更新"} disabled={busy} onPress={() => run(() => business.followSession())} />
    </> : <Button label="刷新会话历史" disabled={busy} onPress={() => run(() => business.refreshHistory())} />}
    {state.chat !== null ? <>
      <Text style={muted}>最近的会话消息</Text>
      {state.chat.hasMore && <Button label="加载更早的消息" disabled={busy || state.chat.loadingHistory} onPress={() => run(() => business.loadOlderHistory())} />}
      {rows.length === 0 ? <Text style={muted}>这段历史没有可显示的文字消息</Text> : <ChatRows rows={rows} renderPending={(pendingId) => {
        const item = pendingHere.find((row) => row.pendingId === pendingId);
        return item ? <SessionPendingCard item={item} busy={busy} business={business} sessionId={sessionId} run={run}
          pendingApproval={pendingApproval} setPendingApproval={setPendingApproval} /> : null;
      }} />}
    </> : state.history !== null && <>
      <Text style={muted}>最近的会话消息</Text>
      {messages.length === 0 && <Text style={muted}>这段历史没有可显示的文字消息</Text>}
      {messages.map(({ kind, text: value, truncated, seq }) => <Text selectable key={`${seq}:${kind}`} style={muted}>
        {kind === "user" ? "你" : "助手"} · {value}{truncated ? "（已截断）" : ""}
      </Text>)}
    </>}
    {state.caps.includes("session/goal/get") && <>
      <Button label="刷新会话目标" disabled={busy} onPress={() => run(async () => { await business.loadGoal(); return "目标已刷新"; })} />
      {state.goal?.goal && <>
        <Text style={muted}>{`目标 · ${state.goal.goal.phase} · ${state.goal.goal.objective}`}</Text>
        {state.caps.includes("session/goal/update") && <>
          <TextInput accessibilityLabel="会话目标" placeholder="修改目标" placeholderTextColor={colors.textTertiary}
            editable={!busy} maxLength={4000} value={goalDraft} onChangeText={setGoalDraft} style={input} />
          <Button label="保存目标" disabled={busy || goalDraft.trim().length === 0} onPress={() => run(async () => {
            await business.updateGoal({ kind: "edit", objective: goalDraft.trim() });
            setGoalDraft("");
            return "目标已更新";
          })} />
          <Button label={state.goal.goal.phase === "paused" ? "继续目标" : "暂停目标"} disabled={busy} onPress={() => run(async () => {
            await business.updateGoal({ kind: state.goal?.goal?.phase === "paused" ? "resume" : "pause" });
            return "目标状态已更新";
          })} />
        </>}
      </>}
    </>}
    {state.caps.includes("session/activity") && <>
      <Button label="刷新会话活动" disabled={busy} onPress={() => run(async () => {
        const activity = await business.refreshActivity();
        return `活动已刷新 · 子代理 ${activity.subagents.length} · 任务 ${activity.jobs.length}`;
      })} />
      {state.activity?.subagents.map((agent) => <Text key={agent.id} style={muted}>{`子代理 · ${agent.label ?? agent.id} · ${agent.activity}`}</Text>)}
      {state.activity?.jobs.map((job) => <View key={job.id}>
        <Text style={muted}>{`后台任务 · ${job.label} · ${job.status}${job.progress ? ` · ${job.progress}` : ""}`}</Text>
        {state.activity?.support.jobKill === true && job.status === "running" && state.caps.includes("session/job/kill") &&
          <Button label={`停止 ${job.label}`} disabled={busy} onPress={() => run(async () => { await business.killJob(job.id); return "已请求停止任务"; })} />}
      </View>)}
    </>}
    {state.caps.includes("command/list") && <>
      <Button label="刷新命令" disabled={busy} onPress={() => run(async () => { await business.listCommands(); return "命令已刷新"; })} />
      {state.commands?.map((command) => <Button key={command.name} label={`/${command.name}`} disabled={busy || command.attachments === true}
        onPress={() => noteDraft((value) => `${value}${value.trim().length > 0 ? " " : ""}/${command.name} `)} />)}
    </>}
    {state.caps.includes("skill/list") && <>
      <Button label="刷新技能" disabled={busy} onPress={() => run(async () => { await business.listSkills(); return "技能已刷新"; })} />
      {state.skills?.map((skill) => <Text key={skill.name} style={muted}>{`技能 · ${skill.name} · ${skill.description}`}</Text>)}
    </>}
    {state.caps.includes("plugin/interactions/v1") && <>
      <Button label="刷新插件交互" disabled={busy} onPress={() => run(async () => {
        const views = await business.listPluginInteractions();
        return `插件卡片 ${views.length}`;
      })} />
      {state.pluginViews?.map((view) => <View key={view.viewId}>
        <Text style={muted}>{`${view.title}${view.text ? ` · ${view.text}` : ""}`}</Text>
        {view.actions.map((action) => <Button key={action.actionId} label={action.label} disabled={busy} onPress={() => run(async () => {
          const value = await business.invokePluginInteraction(view, action.actionId);
          for (const effect of value.effects) if (effect.type === "insert") noteDraft((current) => `${current}${effect.text}`);
          return value.status === "unknown" ? "插件结果未知，请勿重复提交" : "插件操作已完成";
        })} />)}
        <Button label="关闭插件卡片" disabled={busy} onPress={() => run(async () => { await business.cancelPluginInteraction(view); return "已关闭插件卡片"; })} />
      </View>)}
    </>}
    {state.history !== null && state.caps.includes("session/send") && <><TextInput accessibilityLabel="平台会话消息" placeholder="输入消息" placeholderTextColor={colors.textTertiary}
      editable={!busy} multiline maxLength={4000} value={draft} onChangeText={noteDraft} style={input} />
    <SpeechMic scope={sessionId} revision={speechRevision} epoch={speechEpoch} textRef={draftRef} writeText={setDraft} disabled={busy || !draftReady} />
    {state.caps.includes("attachment/begin") && <>
      <Button label="拍照" disabled={busy} onPress={() => addAttachments(pickFromCamera)} />
      <Button label="从相册选择" disabled={busy} onPress={() => addAttachments(pickFromLibrary)} />
      <Button label="选择文件" disabled={busy} onPress={() => addAttachments(pickFromFiles)} />
      <AttachmentDock drafts={attachments} uploads={uploads} disabled={busy} onRemove={(localId) => {
        setAttachments((current) => current.filter((item) => item.localId !== localId));
        setUploads((current) => { const next = { ...current }; delete next[localId]; return next; });
        void business.abortAttachment(localId);
      }} />
    </>}
    {chatTurnActive(state.chat) && <Button label={sendMode === "steer" ? "发送方式：插入当前回合" : "发送方式：排队"} disabled={busy}
      onPress={() => setSendMode((mode) => mode === "steer" ? "queue" : "steer")} />}
    <Button label="发送到平台会话" disabled={busy || !attachments.every((item) => item.attachmentId !== undefined) || !hasSendableContent(draft.trim(), attachments)} onLongPress={chatTurnActive(state.chat) ? () => run(async () => {
      await business.sendMessage(buildSendContent(draft.trim(), attachments), "steer");
      noteDraft("");
      setAttachments([]);
      setUploads({});
      return "消息已插入当前回合";
    }, "未收到发送确认。请先刷新会话，确认后再发送。") : undefined} onPress={() => run(async () => {
      const mode = chatTurnActive(business.getSnapshot().chat) && sendMode === "steer" ? "steer" : "queue";
      await business.sendMessage(buildSendContent(draft.trim(), attachments), mode);
      noteDraft("");
      setAttachments([]);
      setUploads({});
      return mode === "steer" ? "消息已插入当前回合" : "消息已加入发送队列";
    }, "未收到发送确认。请先刷新会话，确认后再发送。")} />
    <Button label="导出会话" disabled={busy || state.chat === null} onPress={() => run(async () => {
      const chat = business.getSnapshot().chat;
      if (chat === null) return "没有可导出的消息";
      const preview = renderConversationMarkdown(chat);
      if (preview.status === "empty") return "没有可导出的消息";
      if (preview.status !== "ready") return "会话超出导出限制";
      await Share.share({ message: preview.markdown });
      return "已打开系统分享";
    }, "暂时无法导出会话")} /></>}
    {state.chat?.queue && state.caps.includes("session/projections") && <>
      <Text style={muted}>{queueStripSummary(state.chat.queue, 0, { online: true, supported: true })}</Text>
      <Button label="刷新队列" disabled={busy} onPress={() => run(async () => { await business.refreshProjections(); })} />
      {state.chat.queue.status === "ready" && state.chat.queue.items.map((item) => <View key={item.id}>
        <Text style={muted}>{item.text}</Text>
        {state.caps.includes("session/queue/update") && <>
          <Button label="移出队列" disabled={busy} onPress={() => run(async () => { await business.updateQueue(item.id, { kind: "remove" }); return "已移出队列"; })} />
          {item.target === "next-turn" && chatTurnActive(state.chat) && <Button label="提前执行" disabled={busy} onPress={() => run(async () => { await business.updateQueue(item.id, { kind: "steer" }); return "已请求提前执行"; })} />}
          {item.textOnly === true && (queueEdit?.id === item.id ? <>
            <TextInput accessibilityLabel="编辑排队消息" placeholderTextColor={colors.textTertiary} editable={!busy} maxLength={4000}
              value={queueEdit.text} onChangeText={(value) => setQueueEdit({ id: item.id, text: value })} style={input} />
            <Button label="保存排队消息" disabled={busy || queueEdit.text.trim().length === 0} onPress={() => run(async () => {
              await business.updateQueue(item.id, { kind: "edit", content: [{ type: "text", text: queueEdit.text }] });
              setQueueEdit(null);
              return "排队消息已更新";
            })} />
          </> : <Button label="编辑排队消息" disabled={busy} onPress={() => setQueueEdit({ id: item.id, text: item.text })} />)}
        </>}
      </View>)}
    </>}
    {state.caps.includes("session/stop") && chatTurnActive(state.chat) && <Button label="停止当前会话运行" disabled={busy} onPress={() => run(async () => {
      await business.stopSession();
      return "已请求停止";
    })} />}
    {accessAvailable && <>
      <Button label="刷新会话访问设置" disabled={busy} onPress={() => run(async () => {
        await business.getSessionAccess();
        setShareDraft(null);
      })} />
      {state.access && <>
        <Text style={muted}>所有者 · {state.access.ownerAccountId}</Text>
        {state.access.canManageSharing ? <>
          <Text style={muted}>当前共享账号 · {state.access.sharedWith.join("、") || "无"}</Text>
          <TextInput accessibilityLabel="共享账号 ID，每行一个" placeholder="每行输入一个账号 ID"
            placeholderTextColor={colors.textTertiary} editable={!busy} multiline maxLength={4096}
            value={shareDraft?.value ?? state.access.sharedWith.join("\n")}
            onChangeText={(value) => setShareDraft((draft) => ({ value, revision: draft?.revision ?? state.access!.accessRevision }))} style={input} />
          <Button label="保存共享设置" disabled={busy || shareDraft === null} onPress={() => {
            if (shareDraft === null) return;
            run(async () => {
              await business.setSessionAccess(shareDraft.value.split(/\r?\n/).map((id) => id.trim()).filter(Boolean), shareDraft.revision);
              setShareDraft(null);
              return "共享设置已生效";
            }, "未能确认共享设置。请刷新并核对当前访问设置。");
          }} />
        </> : <Text style={muted}>共享设置为只读</Text>}
      </>}
    </>}
    {state.canFork && <>
      {confirmFork ? <>
        <Text style={muted}>{state.mode === "shared"
          ? "你将拥有新的私有会话。它会复制源会话历史。即使你以后失去源会话的访问权限，复制的历史仍会保留。"
          : "分叉会新建一个会话，并复制源会话历史。"}</Text>
        <Button label="确认分叉" disabled={busy} onPress={() => run(async () => {
          setConfirmFork(false);
          setForkNotice("请先刷新会话并核对分叉结果，再决定是否重试");
          const fork = await business.forkSession(sessionId);
          if (!current()) return;
          await business.listSessions();
          if (current()) await business.openHistory(fork);
        }, "未能确认分叉结果。请刷新会话并核对，避免重复分叉。")} />
        <Button label="取消分叉" disabled={busy} onPress={() => setConfirmFork(false)} />
      </> : <Button label="分叉会话" disabled={busy} onPress={() => setConfirmFork(true)} />}
      {forkNotice !== "" && <Text style={muted}>{forkNotice}</Text>}
    </>}
    {state.chat === null && pendingHere.map((item) => <SessionPendingCard key={`${item.kind}:${item.pendingId}`} item={item} busy={busy}
      business={business} sessionId={sessionId} run={run} pendingApproval={pendingApproval} setPendingApproval={setPendingApproval} />)}
    {state.caps.includes("file") && <Button label="查看会话交付文件" disabled={busy} onPress={() => run(() => business.loadFiles())} />}
    {state.files?.length === 0 && <Text style={muted}>没有交付文件</Text>}
    {state.files?.map(({ seq, index, name, previewable, inWorkspace, kind, absent }) => {
      const available = inWorkspace && !absent;
      const mode = previewMode(name, kind);
      return <View key={`${seq}:${index}`}>
        <Text style={muted}>{name}</Text>
        {available && <>
          {previewable && kind === "text" && <Button label={`预览 ${name}`} disabled={busy} onPress={() => run(() => business.previewText({ seq, index }))} />}
          {(mode === "pdf" || (mode === "office" && state.caps.includes("file/preview"))) &&
            <Button label={`PDF 预览 ${name}`} disabled={busy} onPress={() => run(() => business.readFile({ seq, index }, "pdf"), "无法预览此 PDF")} />}
          <Button label={`下载 ${name}`} disabled={busy} onPress={() => run(async () => {
            await business.readFile({ seq, index }, "download");
            return "完整文件已下载，可以保存到手机";
          }, "无法下载此文件")} />
        </>}
      </View>;
    })}
    {state.preview && <View>
      <Text style={muted}>{state.preview.name}</Text>
      <Text selectable style={muted}>{state.preview.text}</Text>
    </View>}
    {state.fileBytes?.mode === "pdf" && <PlatformPdf file={state.fileBytes} />}
    {state.fileBytes?.mode === "download" && <Button label={`保存 ${state.fileBytes.name} 到手机`} disabled={busy} onPress={() => run(async () => {
      const download = state.fileBytes;
      if (!download) return;
      const directory = await Directory.pickDirectoryAsync();
      if (!current() || business.getSnapshot().fileBytes !== download) return;
      const name = download.name.replace(/[\\/]/g, "_").replace(/[\u0000-\u001f\u007f]/g, "_").slice(0, 180);
      if (!name.trim() || name === "." || name === "..") throw new Error("Invalid file name");
      const file = directory.createFile(name, "application/octet-stream");
      try { file.write(download.bytes); }
      catch (error) { if (file.exists) file.delete(); throw error; }
      return "已保存到选择的文件夹";
    }, "未保存文件")} />}
    {(state.preview || state.fileBytes) && <Button label="关闭文件" onPress={() => business.closeFile()} />}
    {(busy || notice !== "") && <Text accessibilityLiveRegion="polite" accessibilityState={{ busy }} style={muted}>{busy ? "操作提交中…" : notice}</Text>}
  </View>;
}
