import { CAP_PLATFORM_SESSION_ACCESS, type QuestionItem } from "@dsh-mobile/protocol";
import { randomUUID } from "expo-crypto";
import { Directory } from "expo-file-system";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState, FlatList, Keyboard, ScrollView, Share, StatusBar, Text, TextInput, View, useWindowDimensions } from "react-native";
import { WebView } from "react-native-webview";

import { getNativeModule } from "../../modules/dsh-mobile-native/index.ts";
import { DEFAULT_ATTACHMENT_LIMITS } from "../attachments/limits.ts";
import { pickFromCamera, pickFromFiles, pickFromLibrary, readAttachmentBytes } from "../attachments/picker.ts";
import { buildSendContent, hasSendableContent, type AttachmentUploadState, type DraftAttachment } from "../attachments/types.ts";
import { ChatRowsCache, chatTurnActive, createChatReducer, queueStripSummary, type ChatRowModel } from "../chat/index.ts";
import { renderConversationMarkdown } from "../chat/conversation-export.ts";
import type { ChatToolItem } from "../contracts/chat.ts";
import type { SpeechSession, SpeechSnapshot } from "../contracts/speech.ts";
import { deliverablePreviewAction } from "../preview/deliverable-view.ts";
import { encodeBase64, previewMode, shouldStartPreviewNavigation } from "../preview/model.ts";
import { buildViewerDocument, parseViewerMessage, viewerNeedsResourceDiscovery, type ViewerResource } from "../preview/viewer/document.ts";
import { PlatformBusinessRpcError } from "../protocol/platform-client.ts";
import { createNativeSpeechInput } from "../speech/native.ts";
import { pendingCardFromQuestion } from "../store/logic.ts";
import type { PlatformBusinessState, PlatformBusinessStore } from "../store/platform-business.ts";
import { platformScopeKey } from "../store/platform-scope.ts";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { AttachmentDock } from "../ui/codex/AttachmentDock.tsx";
import { ChatRow } from "../ui/codex/ChatRows.tsx";
import { CodexComposer, ComposerIconButton } from "../ui/codex/Composer.tsx";
import { CameraIcon, ChevronLeftIcon, ChevronRightIcon, FileIcon, GalleryIcon, InfoIcon, RefreshIcon } from "../ui/codex/icons.tsx";
import { ActionButton, text } from "../ui/codex/Primitives.tsx";
import { CodexSheet, SheetRow } from "../ui/codex/Sheet.tsx";
import { ToolCallDetail } from "../ui/codex/ToolCallViews.tsx";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";
import { PendingCardView } from "../ui/components/PendingCardView.tsx";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";

const BOTTOM_INSET = 12;
const DRAFT_LIMIT = 4000;
const TOP_INSET = StatusBar.currentHeight ?? 24;

type Pending = PlatformBusinessState["pending"][number];
type Active = NonNullable<PlatformBusinessState["active"]>;
type RunAction = (action: () => Promise<string | void>, fallback?: string) => void;
type Draft = { text: string; attachments: DraftAttachment[] };
type Sheet = "session" | "activity" | "commands" | "plugins" | "queue" | "access" | "files" | "preview" | "attachments" | "send" | "tool" | "reasoning";

const sheetTitles: Record<Sheet, string> = {
  session: "会话详情", activity: "目标与活动", commands: "命令与技能", plugins: "插件交互", queue: "发送队列",
  access: "访问与分叉", files: "交付文件", preview: "文件预览", attachments: "添加附件", send: "发送方式",
  tool: "工具调用", reasoning: "思考过程",
};

// A close can publish before Android unmounts the screen. Wait for the previous
// screen's final save when it reopens in the same authenticated runtime.
const draftWrites = new WeakMap<Active, Map<string, Promise<void>>>();

function trackDraftOperation(owner: Active, sessionId: string, perform: () => Promise<void>) {
  let writes = draftWrites.get(owner);
  if (!writes) {
    writes = new Map();
    draftWrites.set(owner, writes);
  }
  const previous = writes.get(sessionId);
  const result = previous ? previous.then(perform, perform) : perform();
  const settled = result.then(() => {}, () => {});
  writes.set(sessionId, settled);
  void settled.then(() => { if (writes.get(sessionId) === settled) writes.delete(sessionId); });
  return result;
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
    default: return fallback;
  }
}

function SessionPendingCard({ item, busy, business, sessionId, run, pendingApproval, setPendingApproval }: {
  item: Pending;
  busy: boolean;
  business: PlatformBusinessStore;
  sessionId: string;
  run: RunAction;
  pendingApproval: Pending | null;
  setPendingApproval: (item: Pending | null) => void;
}) {
  const colors = useCodexColors();
  const muted = text(metrics.font.small, { color: colors.textSecondary });
  const checkPending = () => {
    if (!business.getSnapshot().pending.includes(item)) throw new PlatformBusinessRpcError("permission/denied");
  };
  if (item.kind === "question") {
    return <PendingCardView compact card={pendingCardFromQuestion({ ...item, questions: item.questions as QuestionItem[], answerable: item.answerable && !busy })}
      onApprove={() => {}} onAnswer={(answers) => run(async () => {
        checkPending();
        await business.respondPending(sessionId, item.pendingId, { kind: "question", answers });
        return "答复已提交";
      }, "未能提交答复")} />;
  }
  const respond = (value: "allowed-once" | "rejected") => run(async () => {
    checkPending();
    await business.respondPending(sessionId, item.pendingId, { kind: "approval", value });
    setPendingApproval(null);
    return "审批已提交";
  }, "未能提交审批");
  return <View style={{ backgroundColor: colors.bgElevated, borderRadius: metrics.radius.card, borderWidth: 1,
    borderColor: colors.border, padding: metrics.space.md, gap: metrics.space.sm }}>
    <Text style={text(metrics.font.body, { weight: "600", color: colors.text })}>{`待审批 · ${item.toolName}`}</Text>
    {item.answerable && <>
      {item.displayReason && <Text style={muted}>{item.displayReason}</Text>}
      {item.commandText && <Text selectable style={muted}>{item.commandText}</Text>}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
        {pendingApproval === item ? <>
          <ActionButton label="确认允许一次" variant="primary" disabled={busy} onPress={() => respond("allowed-once")} />
          <ActionButton label="取消" variant="secondary" onPress={() => setPendingApproval(null)} />
        </> : <ActionButton label="允许一次" variant="secondary" disabled={busy} onPress={() => setPendingApproval(item)} />}
        <ActionButton label="拒绝" variant="secondary" disabled={busy} onPress={() => respond("rejected")} />
      </View>
    </>}
  </View>;
}

function decodePreviewText(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function PlatformPreview({ file, business, allowResources }: {
  file: NonNullable<PlatformBusinessState["fileBytes"]>;
  business: PlatformBusinessStore;
  allowResources: boolean;
}) {
  const colors = useCodexColors();
  const { tokens } = useTheme();
  const { height } = useWindowDimensions();
  const allow = allowResources && (file.mode === "markdown" || file.mode === "html");
  const [track, setTrack] = useState(file);
  const [resources, setResources] = useState<Record<string, ViewerResource> | undefined>(allow ? undefined : file.mode === "markdown" ? {} : undefined);
  const [interactive, setInteractive] = useState(file.mode === "html" && allow);
  if (track !== file) {
    setTrack(file);
    setResources(allow ? undefined : file.mode === "markdown" ? {} : undefined);
    setInteractive(file.mode === "html" && allow);
  }
  const shownResources = track === file ? resources : allow ? undefined : file.mode === "markdown" ? {} : undefined;
  const shownInteractive = track === file ? interactive : file.mode === "html" && allow;
  const nonce = useMemo(() => randomUUID(), [file, shownResources, shownInteractive, tokens.scheme]);
  const document = useMemo(() => {
    if (file.mode === "download") return { html: "", discovering: false, error: "此文件只能下载" };
    try {
      const textual = file.mode === "markdown" || file.mode === "html" || file.mode === "code";
      const input = {
        mode: file.mode, name: file.name, nonce, dark: tokens.scheme === "dark",
        ...(textual ? { content: decodePreviewText(file.bytes) } : { base64: encodeBase64(file.bytes) }),
        ...(shownResources !== undefined ? { resources: shownResources } : {}),
        ...(file.mode === "html" ? { interactive: shownInteractive } : {}),
      };
      return { html: buildViewerDocument(input), discovering: viewerNeedsResourceDiscovery(input), error: null as string | null };
    } catch (error) {
      return { html: "", discovering: false, error: error instanceof Error ? error.message : "无法渲染此文件" };
    }
  }, [file, nonce, shownInteractive, shownResources, tokens.scheme]);
  const degrade = () => {
    if (file.mode === "html") setInteractive(false);
    setResources({});
  };
  return <View style={{ height: Math.min(480, height * 0.64), gap: metrics.space.xs }}>
    {Boolean(file.missingFonts?.length) && <Text style={text(metrics.font.small, { color: colors.warn })}>
      缺少字体，排版可能不同 · {file.missingFonts?.join("、")}
    </Text>}
    {document.error ? <Text style={text(metrics.font.small, { color: colors.warn })}>{document.error}</Text> : <WebView
      key={nonce} source={{ html: document.html, baseUrl: "https://preview.invalid/" }} style={{ flex: 1, backgroundColor: colors.bg }}
      originWhitelist={["*"]} javaScriptEnabled domStorageEnabled={false} allowFileAccess={false}
      allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false} sharedCookiesEnabled={false}
      thirdPartyCookiesEnabled={false} mixedContentMode="never" setSupportMultipleWindows={false}
      onShouldStartLoadWithRequest={shouldStartPreviewNavigation}
      {...(document.discovering ? { onMessage: (event: { nativeEvent: { data: string } }) => {
        const message = parseViewerMessage(event.nativeEvent.data, nonce);
        if (!message) return;
        if (message.type === "error") { degrade(); return; }
        if (message.paths.length === 0) { setResources({}); return; }
        void business.readPreviewResources(message.paths).then((loaded) => {
          if (business.getSnapshot().fileBytes !== file) return;
          setResources(loaded);
        }).catch(() => {
          if (business.getSnapshot().fileBytes !== file) return;
          degrade();
        });
      } } : {})} />}
  </View>;
}

export function PlatformChatScreen({ business, state, sessionId, onBack }: {
  business: PlatformBusinessStore;
  state: PlatformBusinessState;
  sessionId: string;
  onBack: () => void;
}) {
  const colors = useCodexColors();
  const owner = state.active;
  const mounted = useRef(false);
  const action = useRef(false);
  const restored = useRef(false);
  const dirty = useRef(false);
  const revision = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [draft, setDraft] = useState<Draft>({ text: "", attachments: [] });
  const latestDraft = useRef(draft);
  const [draftReady, setDraftReady] = useState(false);
  const [draftNotice, setDraftNotice] = useState("");
  const [uploads, setUploads] = useState<Record<string, AttachmentUploadState>>({});
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [tool, setTool] = useState<ChatToolItem | null>(null);
  const [expandedTools, setExpandedTools] = useState<ReadonlySet<string>>(() => new Set());
  const [reasoning, setReasoning] = useState("");
  const [sendMode, setSendMode] = useState<"queue" | "steer">("queue");
  const [queueEdit, setQueueEdit] = useState<{ id: string; text: string } | null>(null);
  const [shareDraft, setShareDraft] = useState<{ value: string; revision: number } | null>(null);
  const [confirmFork, setConfirmFork] = useState(false);
  const [forkNotice, setForkNotice] = useState("");
  const [pendingApproval, setPendingApproval] = useState<Pending | null>(null);
  const [goalDraft, setGoalDraft] = useState("");

  const current = () => {
    const snapshot = business.getSnapshot();
    return mounted.current && owner !== null && snapshot.active === owner && snapshot.sessionId === sessionId;
  };
  const run: RunAction = (work, fallback = "暂时无法完成此操作") => {
    if (action.current || !current()) return;
    action.current = true;
    setBusy(true);
    setNotice("");
    void Promise.resolve().then(() => current() ? work() : undefined).then((message) => {
      if (message && current()) setNotice(message);
    }).catch((error: unknown) => {
      if (current()) setNotice(failureLabel(error, fallback));
    }).finally(() => {
      action.current = false;
      if (current()) setBusy(false);
    });
  };
  const flushDraft = () => {
    clearTimeout(timer.current);
    if (!owner || !restored.current || !dirty.current) return;
    const saved = latestDraft.current;
    dirty.current = false;
    return trackDraftOperation(owner, sessionId, () => business.saveDraft(sessionId, saved.text, saved.attachments, owner)).then(() => {
      if (current()) setDraftNotice("");
    }).catch(() => {
      if (latestDraft.current === saved) dirty.current = true;
      if (current()) setDraftNotice("草稿未能保存到手机，当前输入仍保留");
    });
  };
  const changeDraft = (next: Draft) => {
    if (!current() || !restored.current) return;
    revision.current += 1;
    latestDraft.current = next;
    setDraft(next);
    dirty.current = true;
    clearTimeout(timer.current);
    timer.current = setTimeout(flushDraft, 300);
  };
  const changeText = (value: string) => {
    if (value.length <= DRAFT_LIMIT) changeDraft({ ...latestDraft.current, text: value });
    else if (current()) setNotice(`草稿最多可输入 ${DRAFT_LIMIT} 个字符，原输入已保留`);
  };

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    const restore = async () => {
      try {
        await (owner ? draftWrites.get(owner)?.get(sessionId) : undefined);
        if (cancelled || !current()) return;
        const saved = await business.loadDraft(sessionId);
        if (cancelled || !current() || !saved) return;
        const next = { text: saved.text, attachments: saved.attachments.map((item) => ({ localId: item.attachmentId,
          kind: item.kind, name: item.name ?? item.attachmentId, byteLength: 0, attachmentId: item.attachmentId })) };
        latestDraft.current = next;
        setDraft(next);
      } catch {
        if (!cancelled && current()) setDraftNotice("未能恢复手机上的会话草稿");
      } finally {
        if (!cancelled && current()) {
          restored.current = true;
          setDraftReady(true);
        }
      }
    };
    void restore();
    return () => {
      cancelled = true;
      mounted.current = false;
      void flushDraft();
    };
  }, [business, owner, sessionId]);

  const speechRef = useRef<SpeechSession | null>(null);
  const [voice, setVoice] = useState<SpeechSnapshot>({ phase: "idle", availability: "unknown" });
  const speechCallbacks = useRef({ current, changeText });
  speechCallbacks.current = { current, changeText };
  useEffect(() => {
    let native = {};
    try { native = getNativeModule(); } catch { /* Optional native speech module. */ }
    const scope = JSON.stringify([owner && platformScopeKey(owner), owner?.connectionGeneration, sessionId]);
    const speech = createNativeSpeechInput(native).createSession({ foreground: AppState.currentState === "active",
      readDraft: () => speechCallbacks.current.current() && restored.current && !action.current ?
        { scope, revision: revision.current, text: latestDraft.current.text } : null,
      applyDraft: (value) => speechCallbacks.current.changeText(value),
    });
    speechRef.current = speech;
    setVoice(speech.getSnapshot());
    const unsubscribe = speech.subscribe(() => setVoice(speech.getSnapshot()));
    const detach = business.subscribe(() => speech.sync());
    const app = AppState.addEventListener("change", (next) => speech.setForeground(next === "active"));
    void speech.refresh();
    return () => {
      speechRef.current = null;
      unsubscribe();
      detach();
      app.remove();
      speech.dispose();
    };
  }, [business, owner, sessionId]);
  useEffect(() => { speechRef.current?.sync(); }, [draft, busy, draftReady]);

  const accessAvailable = state.caps.includes(CAP_PLATFORM_SESSION_ACCESS);
  useEffect(() => {
    if (accessAvailable) run(async () => { await business.getSessionAccess(); }, "无法读取会话访问设置");
  }, [accessAvailable, business, owner, sessionId]);

  const pendingHere = useMemo(() => state.pending.filter((item) => item.sessionId === sessionId), [state.pending, sessionId]);
  const rowsCache = useMemo(() => new ChatRowsCache(), [business, owner, sessionId]);
  const fallbackRows = useMemo<ChatRowModel[]>(() => {
    if (state.chat !== null || state.history === null) return [];
    const reducer = createChatReducer(sessionId);
    const cursor = state.history.records.reduce((max, { event }) => Math.max(max, event.seq), 0);
    reducer.applySnapshot({ ...state.history, cursor, projections: {} }, sessionId);
    return reducer.getState().items.slice().reverse().flatMap((item) =>
      item.kind === "user" || item.kind === "assistant" ? [{ kind: "item", key: `item:${item.kind}:${item.id}`, item }] : []);
  }, [state.chat, state.history, sessionId]);
  const rows = useMemo(() => {
    return state.chat !== null ? rowsCache.getRows(state.chat, [], owner) : fallbackRows;
  }, [fallbackRows, owner, rowsCache, state.chat]);

  const title = state.sessions?.find((row) => row.sessionId === sessionId)?.title?.trim() || sessionId;
  const supportsFollow = state.caps.includes("session/subscribe");
  const canWrite = state.history !== null && state.caps.includes("session/send");
  const allowAttachments = state.caps.includes("attachment/begin");
  const activeTurn = chatTurnActive(state.chat);
  const queue = state.caps.includes("session/projections") ? state.chat?.queue : undefined;
  const canSend = canWrite && draftReady && draft.attachments.every((item) => item.attachmentId !== undefined) && hasSendableContent(draft.text, draft.attachments);
  const voiceBusy = voice.phase !== "idle";
  const muted = text(metrics.font.small, { color: colors.textSecondary });
  const input = { color: colors.text, borderColor: colors.border, borderWidth: 1, borderRadius: 10,
    backgroundColor: colors.bgRow, padding: metrics.space.md };

  const openSheet = (next: Sheet) => { speechRef.current?.cancel(); Keyboard.dismiss(); setNotice(""); setSheet(next); };
  const openTool = (item: ChatToolItem) => { setTool(item); openSheet("tool"); };
  const openReasoning = (content: string) => { setReasoning(content); openSheet("reasoning"); };
  const toggleTools = (items: readonly ChatToolItem[]) => {
    const first = items[0];
    if (!first) return;
    setExpandedTools((previous) => {
      const next = new Set(previous);
      // An older history page can extend a group and change its row key.
      if (items.some((item) => previous.has(item.id))) {
        for (const item of items) next.delete(item.id);
      } else {
        next.add(first.id);
      }
      return next;
    });
  };
  const closeSheet = () => {
    Keyboard.dismiss();
    if (sheet === "preview" || sheet === "files") business.closeFile();
    setSheet(null);
  };
  const refresh = () => run(async () => {
    setRefreshing(true);
    try { await (supportsFollow ? business.followSession(current) : business.refreshHistory(current)); }
    finally { if (current()) setRefreshing(false); }
  }, "暂时无法加载会话消息，请重试");
  const stop = () => run(async () => { await business.stopSession(); return "已请求停止"; }, "未能确认停止请求");
  const loadOlder = () => run(async () => {
    setLoadingOlder(true);
    try { await business.loadOlderHistory(current); }
    finally { if (current()) setLoadingOlder(false); }
  }, "未能加载更早的消息");
  const uploadDraft = async (item: DraftAttachment) => {
    setUploads((previous) => ({ ...previous, [item.localId]: { localId: item.localId, progress: 0, status: "uploading" } }));
    try {
      const bytes = await readAttachmentBytes(item);
      if (!current()) return false;
      const result = await business.uploadAttachment(item, bytes, (next) => {
        if (current()) setUploads((previous) => ({ ...previous, [item.localId]: next }));
      });
      if (!current()) return false;
      changeDraft({ ...latestDraft.current, attachments: latestDraft.current.attachments.map((row) =>
        row.localId === item.localId ? { ...row, attachmentId: result.attachmentId } : row) });
      return true;
    } catch {
      if (current()) setUploads((previous) => ({ ...previous, [item.localId]: { localId: item.localId, progress: 0, status: "failed" } }));
      return false;
    }
  };
  const addAttachments = (pick: typeof pickFromFiles) => run(async () => {
    speechRef.current?.cancel();
    const limits = DEFAULT_ATTACHMENT_LIMITS;
    const remaining = limits.maxCount - latestDraft.current.attachments.length;
    if (remaining <= 0) return `每条消息最多可添加 ${limits.maxCount} 个附件`;
    const picked = await pick({ limits, maxCount: remaining });
    if (!current()) return;
    const selected = picked.attachments.slice(0, remaining);
    if (selected.length === 0) return picked.error;
    changeDraft({ ...latestDraft.current, attachments: [...latestDraft.current.attachments, ...selected] });
    setSheet(null);
    let failed = 0;
    for (const item of selected) {
      if (!current()) return;
      if (!await uploadDraft(item)) failed += 1;
    }
    if (failed > 0) return [picked.error, `${failed} 个附件上传失败，可重试或移除`].filter(Boolean).join(" · ");
    return picked.error ?? "附件已上传";
  }, "无法读取手机上的附件");
  const removeAttachment = (localId: string) => run(async () => {
    changeDraft({ ...latestDraft.current, attachments: latestDraft.current.attachments.filter((item) => item.localId !== localId) });
    setUploads((previous) => { const next = { ...previous }; delete next[localId]; return next; });
    await business.abortAttachment(localId);
  }, "附件已从草稿移除，未能确认取消上传");

  const send = (chosenMode = sendMode) => run(async () => {
    if (!canSend) return;
    speechRef.current?.cancel();
    setSending(true);
    try {
      await flushDraft();
      if (owner) await draftWrites.get(owner)?.get(sessionId);
      if (!current()) return;
      const mode = chatTurnActive(business.getSnapshot().chat) && chosenMode === "steer" ? "steer" : "queue";
      const value = latestDraft.current;
      const dispatch = async () => {
        if (!current()) throw new PlatformBusinessRpcError("resource/not-found");
        await business.sendMessage(buildSendContent(value.text.trim(), value.attachments), mode);
        const empty: Draft = { text: "", attachments: [] };
        dirty.current = false;
        latestDraft.current = empty;
        if (current()) {
          setDraft(empty);
          setUploads({});
        }
        if (owner) {
          try { await business.saveDraft(sessionId, empty.text, empty.attachments, owner); }
          catch { if (current()) setDraftNotice("消息已发送，手机上的草稿未能清除"); }
        }
      };
      if (owner) await trackDraftOperation(owner, sessionId, dispatch);
      else await dispatch();
      return mode === "steer" ? "消息已插入当前回合" : "消息已加入发送队列";
    } finally {
      if (current()) setSending(false);
    }
  }, "未收到发送确认。请先刷新会话，确认后再发送");
  const exportConversation = () => run(async () => {
    const chat = business.getSnapshot().chat;
    if (chat === null) return "没有可导出的消息";
    const preview = renderConversationMarkdown(chat);
    if (preview.status === "empty") return "没有可导出的消息";
    if (preview.status !== "ready") return "会话超出导出限制";
    await Share.share({ message: preview.markdown });
  }, "暂时无法导出会话");

  const selectFile = (seq: number, index: number) => run(async () => {
    if (business.getSnapshot().files === null) await business.loadFiles();
    if (!current()) return;
    const file = business.getSnapshot().files?.find((item) => item.seq === seq && item.index === index && item.inWorkspace && !item.absent);
    if (!file) { setSheet("files"); return "此交付物暂不可用"; }
    const action = deliverablePreviewAction(file.name, file.kind, business.getSnapshot().caps);
    setSheet("files");
    if (!action) return;
    await business.readFile({ seq, index }, action);
    if (current()) setSheet("preview");
  }, "暂时无法读取此交付物");

  const showNotice = (value: string, warning = false) => value.length > 0 && <Text accessibilityLiveRegion="polite"
    style={text(metrics.font.tiny, { color: warning ? colors.warn : colors.textSecondary })}>{value}</Text>;
  const button = (label: string, onPress: () => void, disabled = false) =>
    <ActionButton label={label} variant="secondary" disabled={busy || disabled} onPress={onPress} />;
  const menu = (label: string, next: Sheet, note?: string) => <SheetRow title={label} note={note} onPress={() => openSheet(next)}
    trailing={<ChevronRightIcon color={colors.textSecondary} />} />;
  const startVoice = () => {
    const speech = speechRef.current;
    if (action.current || !speech) return;
    if (voice.phase === "idle") void speech.start();
    else if (voice.phase === "listening") void speech.stop();
    else speech.cancel();
  };
  const voiceLabel = voice.availability === "unavailable" ? "语音不可用" : voice.phase === "listening" ? "结束录音并识别" :
    voice.phase === "transcribing" ? "取消语音识别" : "语音输入";
  const voiceDisabled = busy || !draftReady || voice.availability === "unavailable" || voice.phase === "starting";

  let sheetBody: ReactNode = null;
  switch (sheet) {
    case "session":
      sheetBody = <>
        {button(supportsFollow ? state.following ? "重新同步会话" : "接收会话更新" : "刷新会话历史", refresh)}
        {(state.caps.includes("session/goal/get") || state.caps.includes("session/activity")) && menu("目标与活动", "activity")}
        {(state.caps.includes("command/list") || state.caps.includes("skill/list")) && menu("命令与技能", "commands")}
        {state.caps.includes("plugin/interactions/v1") && menu("插件交互", "plugins")}
        {queue && menu("发送队列", "queue", queueStripSummary(queue, 0, { online: true, supported: true }))}
        {(accessAvailable || state.canFork) && menu("访问与分叉", "access")}
        {state.caps.includes("file") && menu("交付文件", "files")}
        {canWrite && state.chat !== null && button("导出会话", exportConversation)}
      </>;
      break;
    case "activity":
      sheetBody = <>
        {state.caps.includes("session/goal/get") && button("刷新会话目标", () => run(async () => { await business.loadGoal(); }))}
        {state.goal?.goal && <>
          <Text style={muted}>{`目标 · ${state.goal.goal.phase} · ${state.goal.goal.objective}`}</Text>
          {state.caps.includes("session/goal/update") && <>
            <TextInput accessibilityLabel="会话目标" placeholder="修改目标" placeholderTextColor={colors.textTertiary}
              editable={!busy} maxLength={DRAFT_LIMIT} value={goalDraft} onChangeText={setGoalDraft} style={input} />
            {button("保存目标", () => run(async () => {
              await business.updateGoal({ kind: "edit", objective: goalDraft.trim() });
              setGoalDraft("");
              return "目标已更新";
            }), !goalDraft.trim())}
            {button(state.goal.goal.phase === "paused" ? "继续目标" : "暂停目标", () => run(async () => {
              await business.updateGoal({ kind: state.goal?.goal?.phase === "paused" ? "resume" : "pause" });
              return "目标状态已更新";
            }))}
          </>}
        </>}
        {state.caps.includes("session/activity") && button("刷新会话活动", () => run(async () => {
          const activity = await business.refreshActivity();
          return `活动已刷新 · 子代理 ${activity.subagents.length} · 任务 ${activity.jobs.length}`;
        }))}
        {state.activity?.subagents.map((agent) => <Text key={agent.id} style={muted}>{`子代理 · ${agent.label ?? agent.id} · ${agent.activity}`}</Text>)}
        {state.activity?.jobs.map((job) => <View key={job.id} style={{ gap: metrics.space.xs }}>
          <Text style={muted}>{`后台任务 · ${job.label} · ${job.status}${job.progress ? ` · ${job.progress}` : ""}`}</Text>
          {state.activity?.support.jobKill === true && job.status === "running" && state.caps.includes("session/job/kill") &&
            button(`停止 ${job.label}`, () => run(async () => { await business.killJob(job.id); return "已请求停止任务"; }))}
        </View>)}
      </>;
      break;
    case "commands":
      sheetBody = <>
        {state.caps.includes("command/list") && button("刷新命令", () => run(async () => { await business.listCommands(); return "命令已刷新"; }))}
        {state.commands?.map((command) => <ActionButton key={command.name} label={`/${command.name}`} variant="secondary"
          disabled={busy || !draftReady || command.attachments === true} onPress={() => {
            const value = latestDraft.current.text;
            closeSheet();
            changeText(`${value}${value.trim() ? " " : ""}/${command.name} `);
          }} />)}
        {state.caps.includes("skill/list") && button("刷新技能", () => run(async () => { await business.listSkills(); return "技能已刷新"; }))}
        {state.skills?.map((skill) => <Text key={skill.name} style={muted}>{`技能 · ${skill.name} · ${skill.description}`}</Text>)}
      </>;
      break;
    case "plugins":
      sheetBody = <>
        {button("刷新插件交互", () => run(async () => { const cards = await business.listPluginInteractions(); return `插件卡片 ${cards.length}`; }))}
        {state.pluginViews?.map((view) => <View key={view.viewId} style={{ gap: metrics.space.xs }}>
          <Text style={muted}>{`${view.title}${view.text ? ` · ${view.text}` : ""}`}</Text>
          {view.actions.map((item) => <ActionButton key={item.actionId} variant="secondary" label={item.label} disabled={busy || !draftReady}
            onPress={() => run(async () => {
              const version = revision.current;
              const value = await business.invokePluginInteraction(view, item.actionId);
              if (!current()) return;
              if (value.status === "unknown") return "插件结果未知，请勿重复提交";
              const insert = value.effects.flatMap((effect) => effect.type === "insert" ? [effect.text] : []).join("");
              if (insert) {
                if (revision.current !== version || AppState.currentState !== "active") return "插件操作已完成，未改写当前草稿";
                if (latestDraft.current.text.length + insert.length > DRAFT_LIMIT) return "插件返回的文字超出草稿长度限制，原输入已保留";
                changeText(latestDraft.current.text + insert);
              }
              return "插件操作已完成";
            })} />)}
          {button("关闭插件卡片", () => run(async () => { await business.cancelPluginInteraction(view); return "已关闭插件卡片"; }))}
        </View>)}
      </>;
      break;
    case "queue":
      sheetBody = queue && <>
        <Text style={muted}>{queueStripSummary(queue, 0, { online: true, supported: true })}</Text>
        {button("刷新队列", () => run(() => business.refreshProjections(), "未能刷新发送队列"))}
        {queue.status === "ready" && queue.items.map((item) => <View key={item.id} style={{ gap: metrics.space.xs }}>
          <Text selectable style={muted}>{item.text}</Text>
          {state.caps.includes("session/queue/update") && <>
            {button("移出队列", () => run(async () => { await business.updateQueue(item.id, { kind: "remove" }); return "已移出队列"; }))}
            {item.target === "next-turn" && activeTurn && button("提前执行", () => run(async () => {
              await business.updateQueue(item.id, { kind: "steer" }); return "已请求提前执行";
            }))}
            {item.textOnly === true && (queueEdit?.id === item.id ? <>
              <TextInput accessibilityLabel="编辑排队消息" placeholderTextColor={colors.textTertiary} editable={!busy}
                multiline maxLength={DRAFT_LIMIT} value={queueEdit.text} onChangeText={(value) => setQueueEdit({ id: item.id, text: value })} style={input} />
              {button("保存排队消息", () => run(async () => {
                await business.updateQueue(item.id, { kind: "edit", content: [{ type: "text", text: queueEdit.text }] });
                setQueueEdit(null);
                return "排队消息已更新";
              }), !queueEdit.text.trim())}
              {button("取消编辑", () => setQueueEdit(null))}
            </> : button("编辑排队消息", () => setQueueEdit({ id: item.id, text: item.text })))}
          </>}
        </View>)}
      </>;
      break;
    case "access":
      sheetBody = <>
        {accessAvailable && <>
          {button("刷新会话访问设置", () => run(async () => { await business.getSessionAccess(); setShareDraft(null); }))}
          {state.access && <>
            <Text style={muted}>所有者 · {state.access.ownerAccountId}</Text>
            {state.access.canManageSharing ? <>
              <Text style={muted}>当前共享账号 · {state.access.sharedWith.join("、") || "无"}</Text>
              <TextInput accessibilityLabel="共享账号 ID，每行一个" placeholder="每行输入一个账号 ID"
                placeholderTextColor={colors.textTertiary} editable={!busy} multiline maxLength={4096}
                value={shareDraft?.value ?? state.access.sharedWith.join("\n")}
                onChangeText={(value) => {
                  const access = state.access;
                  if (access) setShareDraft((previous) => ({ value, revision: previous?.revision ?? access.accessRevision }));
                }} style={input} />
              {button("保存共享设置", () => {
                if (!shareDraft) return;
                run(async () => {
                  try { await business.setSessionAccess(shareDraft.value.split(/\r?\n/).map((id) => id.trim()).filter(Boolean), shareDraft.revision); }
                  catch (error) {
                    if (error instanceof PlatformBusinessRpcError && error.code === "request/invalid") return "请检查账号 ID，移除重复项或会话所有者";
                    throw error;
                  }
                  setShareDraft(null);
                  return "共享设置已生效";
                }, "未能确认共享设置。请刷新并核对当前访问设置");
              }, shareDraft === null)}
            </> : <Text style={muted}>共享设置为只读</Text>}
          </>}
        </>}
        {state.canFork && (confirmFork ? <>
          <Text style={muted}>{state.mode === "shared" ?
            "你将拥有新的私有会话。它会复制源会话历史。即使你以后失去源会话的访问权限，复制的历史仍会保留。" : "分叉会新建一个会话，并复制源会话历史。"}</Text>
          {button("确认分叉", () => run(async () => {
            setConfirmFork(false);
            setForkNotice("请先刷新会话并核对分叉结果，再决定是否重试");
            const id = await business.forkSession(sessionId);
            if (!current()) return;
            await business.listSessions();
            if (current()) await business.openHistory(id);
          }, "未能确认分叉结果。请刷新会话并核对，避免重复分叉"))}
          {button("取消分叉", () => setConfirmFork(false))}
        </> : button("分叉会话", () => setConfirmFork(true)))}
        {showNotice(forkNotice, true)}
      </>;
      break;
    case "files":
      sheetBody = <>
        {button(state.files === null ? "查看会话交付文件" : "刷新交付文件", () => run(async () => { await business.loadFiles(); }, "无法读取交付文件"))}
        {state.files?.length === 0 && <Text style={muted}>没有交付文件</Text>}
        {state.files?.map(({ seq, index, name, inWorkspace, kind, absent }) => {
          const action = deliverablePreviewAction(name, kind, state.caps);
          const office = previewMode(name, kind) === "office";
          return <View key={`${seq}:${index}`} style={{ gap: metrics.space.xs }}>
            <Text selectable style={muted}>{name}</Text>
            {inWorkspace && !absent && <>
              {action && button(`${office ? "PDF 预览" : "预览"} ${name}`, () => run(async () => {
                await business.readFile({ seq, index }, action);
                if (current()) setSheet("preview");
              }, "无法预览此文件"))}
              {button(`下载 ${name}`, () => run(async () => {
                await business.readFile({ seq, index }, "download");
                if (current()) setSheet("preview");
                return "完整文件已下载，可以保存到手机";
              }, "无法下载此文件"))}
            </>}
          </View>;
        })}
      </>;
      break;
    case "preview":
      sheetBody = <>
        {state.preview && <View style={{ gap: metrics.space.sm }}>
          <Text style={muted}>{state.preview.name}</Text>
          <Text selectable style={text(metrics.font.body, { color: colors.text })}>{state.preview.text}</Text>
        </View>}
        {state.fileBytes && state.fileBytes.mode !== "download" && <PlatformPreview file={state.fileBytes} business={business}
          allowResources={state.caps.includes("file/resource")} />}
        {state.fileBytes?.mode === "download" && button(`保存 ${state.fileBytes.name} 到手机`, () => run(async () => {
          const download = state.fileBytes;
          if (!download || business.getSnapshot().fileBytes !== download) return;
          const directory = await Directory.pickDirectoryAsync();
          if (!current() || business.getSnapshot().fileBytes !== download) return;
          const name = download.name.replace(/[\\/]/g, "_").replace(/[\u0000-\u001f\u007f]/g, "_").slice(0, 180);
          if (!name.trim() || name === "." || name === "..") throw new Error("Invalid file name");
          const file = directory.createFile(name, "application/octet-stream");
          try { file.write(download.bytes); }
          catch (error) { if (file.exists) file.delete(); throw error; }
          return "已保存到选择的文件夹";
        }, "未保存文件"))}
        {button("返回交付文件", () => { business.closeFile(); setSheet("files"); })}
      </>;
      break;
    case "tool": {
      const latest = state.chat?.items.find((item) => item.kind === "tool" && item.id === tool?.id);
      const detail = latest?.kind === "tool" ? latest : tool;
      sheetBody = detail && <ToolCallDetail item={detail} />;
      break;
    }
    case "reasoning":
      sheetBody = <View style={input}>
        <Text selectable style={text(metrics.font.small, { color: colors.textSecondary, lineHeight: Math.round(metrics.font.small * 1.45) })}>{reasoning}</Text>
      </View>;
      break;
    case "attachments":
      sheetBody = allowAttachments && !busy && <>
        <SheetRow title="拍照" icon={<CameraIcon color={colors.text} />} onPress={() => addAttachments(pickFromCamera)} />
        <SheetRow title="从相册选择" icon={<GalleryIcon color={colors.text} />} onPress={() => addAttachments(pickFromLibrary)} />
        <SheetRow title="选择文件" icon={<FileIcon color={colors.text} />} onPress={() => addAttachments(pickFromFiles)} />
      </>;
      break;
    case "send":
      sheetBody = <>
        <SheetRow title="排队发送" selected={sendMode === "queue"} onPress={() => { setSendMode("queue"); closeSheet(); }} />
        {activeTurn && <SheetRow title="插入当前回合" note="在下一个执行边界优先处理" selected={sendMode === "steer"}
          onPress={() => { setSendMode("steer"); closeSheet(); }} />}
        {button(voiceLabel, () => { closeSheet(); startVoice(); }, voiceDisabled)}
      </>;
      break;
  }

  const initialLoading = state.history === null && (refreshing || state.historyStatus === "loading");
  const olderLoading = loadingOlder || state.chat?.loadingHistory === true;
  // The inverted list header stays mounted when the user scrolls into older messages.
  const pendingHeader = pendingHere.length > 0 ? <View style={{ gap: metrics.space.sm }}>
    {pendingHere.map((item) => <SessionPendingCard key={`${item.kind}:${item.pendingId}`} item={item} busy={busy}
      business={business} sessionId={sessionId} run={run} pendingApproval={pendingApproval} setPendingApproval={setPendingApproval} />)}
  </View> : undefined;

  return <View style={{ flex: 1, paddingTop: TOP_INSET, backgroundColor: colors.bg }}>
    <View style={{ paddingHorizontal: metrics.space.sm, paddingVertical: metrics.space.xs, flexDirection: "row", alignItems: "center",
      gap: metrics.space.sm, backgroundColor: colors.bgHeader, borderBottomWidth: 1, borderBottomColor: colors.border }}>
      <ComposerIconButton label="返回会话列表" onPress={() => { speechRef.current?.cancel(); Keyboard.dismiss(); void flushDraft(); onBack(); }}>
        <ChevronLeftIcon size={18} color={colors.text} />
      </ComposerIconButton>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text accessibilityRole="header" numberOfLines={1} style={text(metrics.font.header, { color: colors.text, weight: "600" })}>{title}</Text>
        {supportsFollow && <Text accessibilityLiveRegion="polite" numberOfLines={1} style={text(metrics.font.tiny, { color: colors.textSecondary })}>
          {initialLoading ? "正在连接会话更新…" : state.following ? "正在接收会话更新" : "会话更新未连接"}
        </Text>}
      </View>
      <ComposerIconButton label={initialLoading ? "正在加载会话消息" : "刷新会话"} onPress={refresh} disabled={busy || initialLoading} busy={initialLoading}>
        <RefreshIcon color={colors.textSecondary} />
      </ComposerIconButton>
      <ComposerIconButton label="会话详情" onPress={() => openSheet("session")}>
        <InfoIcon size={19} color={colors.textSecondary} />
      </ComposerIconButton>
    </View>
    <KeyboardViewport>
      <FlatList<ChatRowModel> inverted data={rows} extraData={expandedTools} keyExtractor={(row) => row.key} style={{ flex: 1 }} keyboardShouldPersistTaps="handled"
        maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 36 }}
        contentContainerStyle={{ paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.sm, gap: metrics.space.md }}
        ListEmptyComponent={state.history === null || pendingHere.length === 0 ? <Text accessibilityLiveRegion="polite"
          style={[muted, { textAlign: "center", paddingVertical: metrics.space.xl }]}>
          {initialLoading ? "正在加载会话消息…" : state.historyStatus === "failed" ? "未能加载会话消息，可点击刷新重试" :
            state.history === null ? "会话消息尚未加载，可点击刷新" : "这段历史没有可显示的消息"}
        </Text> : undefined}
        ListHeaderComponent={pendingHeader}
        ListFooterComponent={state.chat?.hasMore || olderLoading ? <ActionButton label={olderLoading ? "正在加载更早的消息…" : "加载更早的消息"}
          variant="secondary" disabled={busy || olderLoading} onPress={loadOlder} /> : undefined}
        renderItem={({ item }) => <ChatRow row={item} expandedTools={expandedTools} onToggleTools={toggleTools}
          onOpenTool={openTool} onOpenReasoning={openReasoning} {...(state.caps.includes("file") ? { onOpenDeliverable: selectFile } : {})} />} />
      {canWrite ? <CodexComposer value={draft.text} onChange={(value) => { if (!action.current) changeText(value); }}
        onSend={() => send()} onSteer={activeTurn ? () => send("steer") : undefined} onSendOptions={activeTurn ? () => openSheet("send") : undefined}
        onAttachments={allowAttachments ? () => openSheet("attachments") : undefined} onVoice={startVoice}
        onStop={activeTurn && state.caps.includes("session/stop") ? stop : undefined}
        voiceLabel={voiceLabel} voiceBusy={voiceBusy} voiceDisabled={voiceDisabled}
        sendLabel={activeTurn ? sendMode === "steer" ? "插入当前回合" : "排队发送" : "发送消息"}
        placeholder={activeTurn ? "追加消息…" : "发送消息…"} disabled={busy || !draftReady} canSend={canSend}
        sending={sending} bottomInset={BOTTOM_INSET} accessory={<>
          {queue && button(queueStripSummary(queue, 0, { online: true, supported: true }), () => openSheet("queue"))}
          {allowAttachments && draft.attachments.length > 0 && <ScrollView keyboardShouldPersistTaps="handled"
            style={{ maxHeight: 105 }} contentContainerStyle={{ gap: metrics.space.xs }}>
            <AttachmentDock drafts={draft.attachments} uploads={uploads} disabled={busy} onRemove={removeAttachment} />
            {draft.attachments.filter((item) => uploads[item.localId]?.status === "failed").map((item) => <ActionButton
              key={item.localId} label={`重试上传 ${item.name}`} variant="secondary" disabled={busy}
              onPress={() => run(async () => await uploadDraft(item) ? "附件已上传" : "附件上传失败，可重试或移除")} />)}
          </ScrollView>}
          {!draftReady && showNotice("正在恢复会话草稿…")}
          {voiceBusy && showNotice(voice.phase === "listening" ? "正在聆听…" : voice.phase === "transcribing" ? "正在识别…" : "正在启动语音…")}
          {voice.error && showNotice(voice.error === "permission_denied" || voice.error === "permission_blocked" ?
            "未获得录音权限，请检查系统的麦克风权限" : "语音输入未完成，请重试", true)}
          {showNotice(draftNotice, true)}
          {sheet === null && showNotice(busy && !sending ? "操作提交中…" : notice)}
        </>} /> : <View style={{ paddingHorizontal: metrics.space.lg, paddingBottom: BOTTOM_INSET }}>
          {sheet === null && showNotice(busy ? "操作提交中…" : notice)}
          {activeTurn && state.caps.includes("session/stop") && button("停止当前会话运行", stop)}
        </View>}
    </KeyboardViewport>
    {sheet !== null && <CodexSheet visible onClose={closeSheet} title={sheetTitles[sheet]} bottomInset={BOTTOM_INSET}
      avoidKeyboard={sheet === "access" || sheet === "activity" || sheet === "queue"}
      scroll={sheet !== "preview" || state.fileBytes?.mode === "download" || state.fileBytes == null}>
      <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.sm }}>
        {sheetBody}
        {showNotice(busy ? "操作提交中…" : notice)}
      </View>
    </CodexSheet>}
  </View>;
}
