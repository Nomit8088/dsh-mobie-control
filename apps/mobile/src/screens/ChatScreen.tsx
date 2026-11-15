/**
 * ChatScreen: optimized mobile session viewer and interaction surface.
 *
 * Implements the mobile screen optimization requirements:
 * 1. Compact Process: Tools and thinking are collapsed into 1-2 line pills.
 * 2. Bottom Sheet Drill-down: Tapping tool pills or thinking pills opens CodexSheet.
 * 3. Clamped Code & Output: Code blocks have vertical height clamping and horizontal scroll.
 * 4. FlatList inverted pagination: Smooth pull-older-history on scroll to top.
 * 5. ChatGPT / Codex visual style: Neutral monochrome, flat, hairline accents.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState, FlatList, Keyboard, Linking, Pressable, StatusBar, Text, TextInput, View } from "react-native";

import type { ChatAttachmentView, ChatDeliverableView, ChatItem, ChatToolItem } from "../contracts/chat.ts";
import type { SpeechDraftTarget, SpeechSession, SpeechSnapshot } from "../contracts/speech.ts";
import { MessageImageReader } from "../attachments/message-images.ts";
import { ChatRowsCache, chatTurnActive, type ChatRowModel } from "../chat/index.ts";
import { activeChatTurn, chatTurnMarks } from "../chat/turn-rail.ts";
import { useAppStore, useAppStoreApi } from "../store/AppStoreProvider.tsx";
import { isPendingRespondable, phaseLabel, skillInvocationDraft, type PendingCard } from "../store/logic.ts";
import {
  AssistantBubble,
  CommandStatusRow,
  CompactionNotice,
  DeliverableCard,
  NoticeBubble,
  StreamingBubble,
  ThinkingDetailSheet,
  ToolCallGroup,
  ToolCallPill,
  ToolDetailSheet,
  UserBubble,
} from "../ui/codex/ChatMessageViews.tsx";
import { DshSessionConfig } from "../ui/codex/DshControlPanel.tsx";
import { SessionActivityPanel } from "../ui/codex/SessionActivityPanel.tsx";
import { SessionGoalPanel } from "../ui/codex/SessionGoalPanel.tsx";
import { SessionProgressCard } from "../ui/codex/SessionProgressCard.tsx";
import { SessionQueuePanel } from "../ui/codex/SessionQueuePanel.tsx";
import { AttachmentDock, AttachmentTray } from "../ui/codex/AttachmentDock.tsx";
import { CommandPicker } from "../ui/codex/CommandPicker.tsx";
import { CodexComposer } from "../ui/codex/Composer.tsx";
import { TurnRail } from "../ui/codex/TurnRail.tsx";
import { useAttachmentDraft } from "../ui/codex/useAttachmentDraft.ts";
import { ChevronLeftIcon, CloseIcon, MicIcon } from "../ui/codex/icons.tsx";
import { ActionButton, text } from "../ui/codex/Primitives.tsx";
import { SessionContextChip, SessionInfoSheet } from "../ui/codex/SessionInfo.tsx";
import { buildSessionInfoRows } from "../ui/codex/session-info.ts";
import { CodexSheet } from "../ui/codex/Sheet.tsx";
import { COMPOSER_CLEARANCE, metrics, SECTION_CARD_GAP, SECTION_CARD_INSET, useCodexColors } from "../ui/codex/tokens.ts";
import { avatarStateFor, type AvatarState } from "../ui/brand/avatar-state.ts";
import { ReplySignature, WhaleAvatar } from "../ui/brand/WhaleAvatar.tsx";
import { PendingCardView } from "../ui/components/PendingCardView.tsx";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { useChatReadingPosition } from "../ui/hooks/useChatReadingPosition.ts";
import { useComposerPersistence } from "../ui/hooks/useComposerPersistence.ts";
import { appendMessageQuote } from "../chat/message-quote.ts";
import { ConversationExportSheet } from "../ui/codex/ConversationExportSheet.tsx";
import { PluginInteractionsSheet } from "../ui/codex/PluginInteractionsSheet.tsx";
import type { InteractionOwner } from "../plugins/interactions.ts";
import type { PluginInteractionEffect } from "@dsh-mobile/protocol";

const TOP_INSET = StatusBar.currentHeight ?? 24;
const BOTTOM_INSET = 12;

export function ChatScreen() {
  const colors = useCodexColors();
  const store = useAppStoreApi();

  const phase = useAppStore((state) => state.phase);
  const activeSessionId = useAppStore((state) => state.activeSessionId);
  const localDraft = useAppStore((state) => state.localDraft);
  const route = useAppStore((state) => state.routes.at(-1));
  const isLocalDraft = route?.name === "draft" && route.draftId === localDraft?.id;
  const composerDraft = localDraft !== null && (isLocalDraft || localDraft.sessionId === activeSessionId) ? localDraft : null;
  const sendError = useAppStore((state) => state.sendError);
  const creatingSession = useAppStore((state) => state.creatingSession);
  const title = useAppStore((state) => state.activeSessionTitle);
  const chat = useAppStore((state) => state.chat);
  const chatSubId = useAppStore((state) => state.chatSubId);
  const pending = useAppStore((state) => state.pending);
  const sending = useAppStore((state) => state.sending);
  const stopping = useAppStore((state) => state.stopping);
  const loadingHistory = useAppStore((state) => state.loadingHistory);

  const leaveChat = useAppStore((state) => state.leaveChat);
  const navigate = useAppStore((state) => state.navigate);
  const fileCapability = useAppStore((state) => state.fileCapability);
  const loadOlderHistory = useAppStore((state) => state.loadOlderHistory);
  const sendChatMessage = useAppStore((state) => state.sendChatMessage);
  const stopCurrentSession = useAppStore((state) => state.stopCurrentSession);
  const respondApproval = useAppStore((state) => state.respondApproval);
  const respondQuestion = useAppStore((state) => state.respondQuestion);
  const showToast = useAppStore((state) => state.showToast);
  const renameSession = useAppStore((state) => state.renameSession);
  const attachmentCapability = useAppStore((state) => state.attachmentCapability);
  const attachmentLimits = useAppStore((state) => state.attachmentLimits);
  const attachmentUploads = useAppStore((state) => state.attachmentUploads);

  const draft = useAttachmentDraft({
    capability: attachmentCapability,
    limits: attachmentLimits,
    maxCount: attachmentLimits.maxCount,
    uploads: attachmentUploads,
    onError: (message) => showToast(message, "warn"),
  });

  const [command, setCommand] = useState(composerDraft?.text ?? "");
  const [commandSheetOpen, setCommandSheetOpen] = useState(false);
  const loadSessionPalette = useAppStore((state) => state.loadSessionPalette);
  const executeSessionCommand = useAppStore((state) => state.executeSessionCommand);
  const [composerHeight, setComposerHeight] = useState(COMPOSER_CLEARANCE);
  const refreshSessionMetrics = useAppStore((state) => state.refreshSessionMetrics);
  const refreshSessionSettings = useAppStore((state) => state.refreshSessionSettings);
  const currentHostId = useAppStore((state) => state.currentHostId);
  const bindingId = useAppStore((state) => state.hosts.find((host) => host.binding.hostId === state.currentHostId)?.binding.bindingId);
  const client = useAppStore((state) => state.deps.client);
  const attachmentScope = JSON.stringify([currentHostId, bindingId, activeSessionId, phase.kind, phase.kind === "ready" ? phase.generation : null, phase.kind === "ready" ? phase.hostBootId : null]);
  const imageReader = useMemo(() => {
    if (phase.kind !== "ready" || activeSessionId === null || !client.sessionAttachment || !client.capabilities?.includes("session/attachment")) return null;
    const originPhase = client.phase;
    const isCurrent = () => {
      const state = store.getState();
      return state.currentHostId === currentHostId && state.activeSessionId === activeSessionId &&
        state.hosts.some((host) => host.binding.hostId === currentHostId && host.binding.bindingId === bindingId) &&
        client.currentHost?.hostId === currentHostId && client.currentHost?.bindingId === bindingId && client.phase === originPhase && client.phase.kind === "ready";
    };
    return new MessageImageReader({ sessionId: activeSessionId, isCurrent, read: (args) => client.sessionAttachment!(args) });
  }, [client, store, attachmentScope]);
  useEffect(() => () => imageReader?.clear(), [imageReader]);
  const loadMessageImage = useMemo(() => imageReader === null ? undefined : (attachment: ChatAttachmentView, signal?: AbortSignal) => imageReader.load(attachment.attachmentId ?? "", signal), [imageReader]);
  const workspaces = useAppStore((state) => state.workspaces);
  const sessionWorkspaceId = useAppStore((state) => state.sessions.find((item) => item.sessionId === state.activeSessionId)?.workspaceId);
  const workspaceId = composerDraft?.workspaceId ?? sessionWorkspaceId;
  const rawWorkspaceLabel = workspaces?.items.find((item) => item.workspaceId === workspaceId)?.title;
  const workspaceLabel = typeof rawWorkspaceLabel === "string" && rawWorkspaceLabel.length > 0 ? rawWorkspaceLabel : "未分组";
  const sessionSettings = useAppStore((state) => state.sessionSettings);
  const catalog = useAppStore((state) => state.controlCatalog);
  const projectedPreset = typeof chat?.projections?.agentPreset === "string" ? chat.projections.agentPreset : undefined;
  const presetId = sessionSettings?.sessionId === activeSessionId ? sessionSettings.preset ?? projectedPreset : projectedPreset;
  const preset = catalog?.presets.find((item) => item.id === presetId);
  /*
   * Host-supplied labels are strings BY CONSTRUCTION, but only string-typed in
   * the wire contract: `control/catalog` and `workspace/list` are cast, not
   * deep-validated (`app-client.ts` `controlCatalog`). `buildSessionInfoRows`
   * calls `.trim()` on both, so a non-string would throw during this screen's
   * render — and the root ErrorBoundary (App.tsx) then replaces the WHOLE
   * navigator with a "界面渲染出错" screen that has no back affordance at all.
   * The header owns the only visible way home, so it must never be the thing
   * that throws.
   */
  const rawPresetLabel = preset?.label ?? presetId;
  const presetLabel = typeof rawPresetLabel === "string" && rawPresetLabel.length > 0 ? rawPresetLabel : "未提供";

  // A local draft is a valid chat surface before any host subscription exists.
  // Only leave when neither a draft nor an active Session owns the screen.
  const sessionReleased = activeSessionId === null && !isLocalDraft;
  useEffect(() => {
    if (sessionReleased) leaveChat();
  }, [sessionReleased, leaveChat]);
  useEffect(() => {
    if (phase.kind !== "ready" || activeSessionId === null) return;
    let active = true;
    const refresh = () => {
      if (!active || AppState.currentState !== "active") return;
      void refreshSessionMetrics();
      void refreshSessionSettings();
    };
    refresh();
    const timer = setInterval(refresh, 5000);
    const subscription = AppState.addEventListener("change", (next) => { if (next === "active") refresh(); });
    return () => { active = false; clearInterval(timer); subscription.remove(); };
  }, [phase.kind, activeSessionId, currentHostId, refreshSessionMetrics, refreshSessionSettings]);
  // Keep the composer through first-send materialization, and restore text and
  // attachments passed from the home composer. A different host/draft/session
  // gets its own contents, including when an old native picker resolves late.
  const composerScope = `${currentHostId ?? ""}:${bindingId ?? ""}:${composerDraft?.id ?? activeSessionId ?? ""}`;
  const seedText = composerDraft?.text;
  const seedAttachments = composerDraft?.attachments;
  const speechSession = useRef<SpeechSession | null>(null);
  const inputRevision = useRef(0);
  useEffect(() => {
    restoreCommand(seedText ?? "");
    draft.restore(seedAttachments ?? []);
    draft.close();
  }, [composerScope, seedText, seedAttachments]);
  const chatDrafts = useAppStore((state) => state.deps.chatDrafts);
  const conversationExport = useAppStore((state) => state.deps.conversationExport);
  const composerPersistence = useComposerPersistence({
    store: chatDrafts,
    scope: currentHostId && bindingId ? composerDraft ? {
      hostId: currentHostId, bindingId, kind: "new", workspaceId: composerDraft.workspaceId,
      allowUngrouped: composerDraft.allowUngrouped,
    } : activeSessionId ? { hostId: currentHostId, bindingId, kind: "session", sessionId: activeSessionId, workspaceId: sessionWorkspaceId } : null : null,
    ...(composerDraft ? { seed: { text: composerDraft.text, hasAttachments: composerDraft.attachments.length > 0, createBlocked: composerDraft.status === "uncertain" } } : {}),
    restore: restoreCommand,
    error: () => showToast("本机文字草稿未能保存或恢复，请保留当前输入后重试", "warn"),
  });
  const composerNow = useRef({ scope: composerScope, command });
  composerNow.current = { scope: composerScope, command };
  const sendFlight = useRef<{ scope: string; token: object } | null>(null);
  const [preparingScope, setPreparingScope] = useState<string | null>(null);
  const preparingSend = preparingScope === composerScope;
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const composerLocked = () => sendFlight.current?.scope === composerScope;
  function restoreCommand(next: string): void {
    speechSession.current?.cancel();
    inputRevision.current++;
    composerNow.current.command = next;
    setCommand(next);
  }
  function changeCommand(next: string): void {
    if (composerLocked()) return;
    speechSession.current?.cancel();
    inputRevision.current++;
    composerNow.current.command = next;
    setCommand(next);
    composerPersistence.update(next, draft.attachments.length > 0);
  }
  const speech = useAppStore((state) => state.deps.speech);
  const [speechState, setSpeechState] = useState<SpeechSnapshot>({ phase: "idle", availability: "unknown" });
  const [speechPanelOpen, setSpeechPanelOpen] = useState(false);
  useEffect(() => { setSpeechPanelOpen(false); }, [composerScope]);
  const readSpeechDraft = (): SpeechDraftTarget | null => {
    const state = store.getState();
    const top = state.routes.at(-1);
    const binding = state.hosts.find(host => host.binding.hostId === state.currentHostId)?.binding.bindingId;
    if (!mounted.current || !composerPersistence.ready || composerLocked() || state.sending || state.creatingSession || draft.busy ||
      state.currentHostId !== currentHostId || binding !== bindingId ||
      (top?.name !== "chat" && top?.name !== "draft") ||
      (composerDraft ? state.localDraft?.id !== composerDraft.id : state.activeSessionId !== activeSessionId || state.localDraft !== null)) return null;
    return { scope: JSON.stringify([state.currentHostId, binding, state.activeSessionId, state.localDraft?.id, top,
      state.phase.kind, state.phase.kind === "ready" ? state.phase.generation : null,
      state.phase.kind === "ready" ? state.phase.hostBootId : null]), revision: inputRevision.current, text: composerNow.current.command };
  };
  const speechCallbacks = useRef({ readDraft: readSpeechDraft, applyDraft: changeCommand });
  speechCallbacks.current = { readDraft: readSpeechDraft, applyDraft: changeCommand };
  useEffect(() => {
    if (!speech) { setSpeechState({ phase: "idle", availability: "unavailable" }); return; }
    const session = speech.createSession({ readDraft: () => speechCallbacks.current.readDraft(),
      applyDraft: value => speechCallbacks.current.applyDraft(value), foreground: AppState.currentState === "active" });
    speechSession.current = session;
    const update = () => setSpeechState(session.getSnapshot());
    const unsubscribe = session.subscribe(update);
    const unsubscribeStore = store.subscribe(() => session.sync());
    const appListener = AppState.addEventListener("change", value => session.setForeground(value === "active"));
    update(); void session.refresh();
    return () => { session.dispose(); unsubscribe(); unsubscribeStore(); appListener.remove(); if (speechSession.current === session) speechSession.current = null; };
  }, [store, speech, composerScope]);
  useEffect(() => { speechSession.current?.sync(); }, [attachmentScope, command, composerPersistence.ready, sending, creatingSession, draft.busy, route]);
  const speechBusy = speechState.phase !== "idle";
  const speechErrors: Record<string, string> = {
    unavailable: "系统语音识别不可用。请在系统的“语音输入”设置中安装或启用识别服务；没有该页面时可在应用商店搜索“语音识别”。",
    permission_denied: "未获得录音权限，可再次点击语音重试。", permission_blocked: "录音权限已被禁用，请在系统设置中允许麦克风后重试。",
    network: "语音服务网络异常，请稍后重试。", audio: "麦克风不可用，请检查是否被其他应用占用。",
    no_match: "没有识别到文字，请重试。", busy: "系统语音服务繁忙，请稍后重试。",
    language_unavailable: "系统语音服务暂不支持当前语言。", timeout: "语音识别超时，请重试。",
    too_long: "识别后文字超出草稿长度限制，原草稿已保留。", failed: "语音识别失败，请重试。",
  };
  const attachmentCount = useRef({ scope: composerScope, count: draft.attachments.length });
  useEffect(() => {
    const previous = attachmentCount.current;
    attachmentCount.current = { scope: composerScope, count: draft.attachments.length };
    if (previous.scope === composerScope && previous.count !== draft.attachments.length) {
      composerPersistence.update(composerNow.current.command, draft.attachments.length > 0);
    }
  }, [composerScope, draft.attachments.length]);
  const [pluginOpen, setPluginOpen] = useState(false);
  const interactionRoute = useRef<{ value: object | undefined; epoch: number }>({ value: undefined, epoch: 0 });
  useEffect(() => { setPluginOpen(false); }, [attachmentScope]);
  const readInteractionOwner = (): InteractionOwner | null => {
    const state = store.getState();
    if (!mounted.current || AppState.currentState !== "active" || state.phase.kind !== "ready" || client.phase.kind !== "ready" ||
      state.activeSessionId !== activeSessionId || !activeSessionId || state.currentHostId !== currentHostId ||
      state.routes.at(-1)?.name !== "chat" || !composerPersistence.ready || composerLocked() || state.sending || state.creatingSession ||
      client.currentHost?.hostId !== currentHostId || client.currentHost.bindingId !== bindingId || state.deps.client !== client) return null;
    const route = state.routes.at(-1);
    if (interactionRoute.current.value !== route) interactionRoute.current = { value: route, epoch: interactionRoute.current.epoch + 1 };
    return { scope: JSON.stringify([attachmentScope, state.phase.generation, state.phase.hostBootId, client.phase.generation, state.chatSubId, interactionRoute.current.epoch]),
      sessionId: activeSessionId, client, draftRevision: inputRevision.current,
      isConnectionCurrent: (() => {
        const generation = client.phase.generation;
        return () => client.phase.kind === "ready" && client.phase.generation === generation &&
          client.currentHost?.hostId === currentHostId && client.currentHost.bindingId === bindingId;
      })() };
  };
  const applyInteractionEffect = (effect: PluginInteractionEffect, owner: InteractionOwner): void => {
    const current = readInteractionOwner();
    if (!current || current.scope !== owner.scope || current.client !== owner.client) return;
    if (effect.type === "insert") {
      if (current.draftRevision !== owner.draftRevision) return;
      const value = composerNow.current.command + effect.text;
      if (value.length > 32768) { showToast("返回文字超过草稿长度限制，未填入", "warn"); return; }
      changeCommand(value);
    } else if (effect.type === "toast") showToast(effect.text, "info");
    else if (effect.type === "copy") {
      const copier = store.getState().deps.pluginClipboard;
      if (!copier || owner.tapExpiresAt === undefined) { showToast("当前安装包不支持复制插件文字，请更新 APK", "warn"); return; }
      void copier.copy(effect.text, owner.tapExpiresAt).then(() => {
        if (readInteractionOwner()?.scope === owner.scope) showToast("已复制插件文字", "info");
      }).catch(() => { if (readInteractionOwner()?.scope === owner.scope) showToast("复制未完成，操作可能已结束或卡片已过期", "warn"); });
    }
  };
  const interactionCallbacks = useRef({ readOwner: readInteractionOwner, applyEffect: applyInteractionEffect });
  interactionCallbacks.current = { readOwner: readInteractionOwner, applyEffect: applyInteractionEffect };
  const [exportOpen, setExportOpen] = useState(false);
  useEffect(() => { setExportOpen(false); }, [composerScope]);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [infoOpen, setInfoOpen] = useState(false);
  const [selectedTool, setSelectedTool] = useState<ChatToolItem | null>(null);
  const [selectedReasoning, setSelectedReasoning] = useState<string | null>(null);
  const [steerSheetOpen, setSteerSheetOpen] = useState(false);

  // Filter pending approvals or questions relevant to this active session
  const activePending = useMemo(
    () =>
      Object.values(pending).filter(
        (card) =>
          card.sessionId === activeSessionId &&
          (card.status === "pending" || card.status === "submitting" || isPendingRespondable(card)),
      ),
    [pending, activeSessionId],
  );

  // Keep historical rows/groups through streaming updates; reset across owners
  // and connection generations, even when the host reuses session/item ids.
  const rowsCache = useMemo(() => new ChatRowsCache<PendingCard>(), [store, client]);
  const rows = useMemo(() => rowsCache.getRows(chat, activePending, attachmentScope), [rowsCache, chat, activePending, attachmentScope]);
  const openVoiceInputSettings = () => {
    void Linking.sendIntent("android.settings.VOICE_INPUT_SETTINGS").catch(() =>
      Linking.openURL("market://search?q=语音识别").catch(() => showToast("无法打开语音设置，请在系统设置中搜索“语音输入”", "warn")));
  };
  const chatReadingStore = useAppStore((state) => state.deps.chatReadingStore);
  const reading = useChatReadingPosition({
    scope: currentHostId && bindingId && activeSessionId ? { hostId: currentHostId, bindingId, sessionId: activeSessionId } : null,
    storage: chatReadingStore,
    rows,
    latestSeq: chat?.items.at(-1)?.seq ?? null,
    streamToken: JSON.stringify([chat?.streaming?.attemptId, chat?.streaming?.nextIndex,
      chat?.items.slice(-1).filter((item) => item.kind === "tool").map((item) => [item.id, item.status, item.resultText?.length]),
      activePending.map((card) => [card.pendingId, card.status])]),
    historyReady: chat !== null && chat.lastSeq !== null && chatSubId !== null,
    hasMore: chat?.hasMore ?? false,
    loadingHistory,
    loadOlderHistory,
    online: phase.kind === "ready",
  });
  const turnMarks = useMemo(() => chatTurnMarks(rows), [rows]);
  const activeTurn = activeChatTurn(turnMarks, reading.visibleIndex, reading.following);

  const isGenerating = chat?.streaming !== undefined;
  const turnActive = chatTurnActive(chat);
  const hasMore = chat?.hasMore ?? false;

  /**
   * Everything the header chip and its detail sheet show, computed once from
   * authoritative projections (never from the loaded chat window).
   */
  const sessionInfo = useMemo(
    () =>
      buildSessionInfoRows({
        metrics: chat?.metrics,
        projections: chat?.projections,
        workspaceLabel,
        presetLabel,
      }),
    [chat?.metrics, chat?.projections, workspaceLabel, presetLabel],
  );

  /**
   * Live avatar state for the assistant identity: offline outranks everything,
   * then anything waiting on the user, then what the agent is doing right now.
   */
  const avatarState = useMemo(() => {
    const kinds = activePending
      .map((card) =>
        card.kind === "approval" ? ("approval" as const) : card.kind === "question" ? ("question" as const) : null,
      )
      .filter((kind): kind is "approval" | "question" => kind !== null);
    const streaming = chat?.streaming;
    const reasoningNow = (streaming?.reasoningText ?? "").trim().length > 0;
    const writingNow = (streaming?.text ?? "").trim().length > 0;
    return avatarStateFor({
      online: phase.kind === "ready",
      pendingKinds: kinds,
      streaming: writingNow,
      // While the agent reasons but has written nothing yet, it is thinking.
      reasoning: reasoningNow && !writingNow,
    });
  }, [activePending, phase.kind, chat]);

  function handleBack(): void {
    speechSession.current?.cancel();
    leaveChat();
  }

  async function handleSend(mode: "queue" | "steer" = "queue"): Promise<void> {
    speechSession.current?.cancel();
    const trimmed = command.trim();
    const attachments = draft.effectiveAttachments;
    // Attachments-only is a valid prompt; duplicate-ignore only a fully empty send.
    if (trimmed.length === 0 && attachments.length === 0) return;
    if (phase.kind !== "ready") {
      showToast("电脑未连接，无法发送", "warn");
      return;
    }

    if (!composerPersistence.ready || composerLocked() || draft.busy || sending || creatingSession) return;
    const token = {};
    sendFlight.current = { scope: composerScope, token };
    setPreparingScope(composerScope);
    const submittedDraftId = composerDraft?.id;
    const submittedBindingId = store.getState().hosts.find((host) => host.binding.hostId === currentHostId)?.binding.bindingId;
    const persistence = composerPersistence.capture();
    try {
      try { await composerPersistence.beforeSend(); }
      catch { showToast("草稿尚未保存，请稍后重试发送", "warn"); return; }
      const beforeDispatch = store.getState();
      if (!mounted.current || composerNow.current.scope !== composerScope || beforeDispatch.currentHostId !== currentHostId ||
          beforeDispatch.hosts.find((host) => host.binding.hostId === currentHostId)?.binding.bindingId !== submittedBindingId ||
          (submittedDraftId !== undefined ? beforeDispatch.localDraft?.id !== submittedDraftId : beforeDispatch.activeSessionId !== activeSessionId)) return;
      const ok = await sendChatMessage(trimmed, mode, attachments);
      if (ok) await persistence?.sent(trimmed);
      const current = store.getState();
      const currentRoute = current.routes.at(-1);
      // A late completion cannot clear the input of a different draft/Session.
      // First-send success clears localDraft in the store; the seed effect above
      // clears that completed composer's contents when it becomes a real chat.
      if (!mounted.current || current.currentHostId !== currentHostId ||
          current.hosts.find((host) => host.binding.hostId === current.currentHostId)?.binding.bindingId !== submittedBindingId ||
          (currentRoute?.name !== "chat" && currentRoute?.name !== "draft") ||
          (submittedDraftId !== undefined ? current.localDraft?.id !== submittedDraftId :
            current.activeSessionId !== activeSessionId || current.localDraft !== null)) return;
      if (ok) {
        if (composerNow.current.command !== command) return;
        setCommand("");
        draft.clear();
        draft.close();
        setSteerSheetOpen(false);
        showToast(mode === "steer" ? "已提交立即发送" : turnActive ? "已加入待发送队列" : "消息已发送", "success");
      } else {
        // Keep text + drafts: the store already reports why, and the user may retry.
        showToast("消息尚未发送，请查看提示", "error");
      }
    } finally {
      if (sendFlight.current?.token === token) {
        sendFlight.current = null;
        if (mounted.current && composerNow.current.scope === composerScope) setPreparingScope(null);
      }
    }
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: TOP_INSET }}>
      {/*
        Title bar: its own surface tone (colors.bgHeader) so the three stacked
        layers of this page stay readable — title bar / session cards /
        conversation canvas (docs/app/ui-style.md §2.1).
      */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: metrics.space.md,
          paddingVertical: metrics.space.sm,
          backgroundColor: colors.bgHeader,
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
          gap: metrics.space.sm,
        }}
      >
        {/*
          A real 44dp hit target (the same box every other screen's back button
          uses — `ScreenScaffold.tsx`), not the bare chevron: this is the one
          control that must stay reachable while a turn is generating, and a
          ~19dp-wide target next to a status text is easy to miss on a phone.
        */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="返回会话列表"
          accessibilityHint="退出会话并返回控制页"
          onPress={handleBack}
          hitSlop={10}
          style={({ pressed }) => ({
            minWidth: 44,
            minHeight: 44,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: 22,
            backgroundColor: pressed ? colors.bgRow : "transparent",
          })}
        >
          <ChevronLeftIcon size={18} color={colors.text} />
        </Pressable>

        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text style={text(metrics.font.header, { weight: "600", color: colors.text })} numberOfLines={1}>
            {isLocalDraft ? "新会话" : title ?? "会话"}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
            <WhaleAvatar state={avatarState} size={18} variant="disc" />
            <Text style={text(metrics.font.micro, { color: colors.textTertiary, flexShrink: 1 })} numberOfLines={1}>
              {isLocalDraft ? workspaceLabel : isGenerating ? "生成中…" : avatarState.label} · {phaseLabel(phase)}
            </Text>
          </View>
        </View>

        {/* Keep one bounded menu target; detailed metrics and secondary actions live in its sheet. */}
        {activeSessionId !== null ? <SessionContextChip
          info={sessionInfo}
          onPress={() => {
            Keyboard.dismiss();
            setInfoOpen(true);
          }}
        /> : null}
      </View>

      {/*
        Session card rail. Cards sit on colors.bgSection with a hairline border
        and their own inset, so they read as cards instead of dissolving into
        the chat canvas.
      */}
      {sendError ? <View style={{ marginHorizontal: SECTION_CARD_INSET, marginVertical: metrics.space.sm, gap: metrics.space.sm }}>
        <Text accessibilityRole="alert" style={text(metrics.font.small, { color: colors.danger })}>{sendError}</Text>
        {isLocalDraft && localDraft?.status === "uncertain" ? <ActionButton label="另开新会话" variant="secondary" onPress={() => {
          const draftId = localDraft.id;
          Alert.alert("另开新会话", "上次创建结果未知，电脑端可能已有一个空白会话。继续将保留它，并另开一个新会话。", [
            { text: "取消", style: "cancel" },
            { text: "继续新建", onPress: () => {
              if (store.getState().localDraft?.id === draftId) void store.getState().abandonUncertainDraft();
            } },
          ]);
        }} /> : null}
      </View> : null}
      {activeSessionId !== null ? <>
      <SessionGoalPanel key={`goal:${currentHostId}:${activeSessionId}`} />
      <SessionProgressCard key={`progress:${currentHostId}:${activeSessionId}`} todos={chat?.todos ?? null} />
      <View style={{ flexDirection: "row", marginHorizontal: SECTION_CARD_INSET, marginTop: SECTION_CARD_GAP,
        borderRadius: metrics.radius.card - 4, borderWidth: 1, borderColor: colors.border,
        backgroundColor: colors.bgSection, overflow: "hidden" }}>
        <SessionActivityPanel compact key={`activity:${currentHostId}:${activeSessionId}`} />
        <View style={{ width: 1, backgroundColor: colors.border, marginVertical: 10 }} />
        <SessionQueuePanel compact key={`queue:${currentHostId}:${activeSessionId}`} />
      </View>
      </> : null}

      <KeyboardViewport>
        <FlatList<ChatRowModel<PendingCard>>
          key={reading.listKey}
          ref={reading.listRef}
          inverted
          data={rows}
          extraData={reading.expandedRows}
          maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
          onScroll={reading.onScroll}
          onScrollBeginDrag={reading.onScrollBeginDrag}
          scrollEventThrottle={80}
          viewabilityConfig={reading.viewabilityConfig}
          onViewableItemsChanged={reading.onViewableItemsChanged}
          onScrollToIndexFailed={reading.onScrollToIndexFailed}
          onContentSizeChange={reading.onContentSizeChange}
          keyExtractor={(row) => row.key}
          style={{ flex: 1 }}
          /*
            `inverted` flips the content container too, so `paddingTop` renders at
            the *visual* bottom. The composer clearance therefore belongs in
            paddingTop: putting it in paddingBottom pushed messages under the
            floating composer, where the newest reply was hidden behind it.
          */
          contentContainerStyle={{
            paddingHorizontal: metrics.space.lg,
            paddingTop: composerHeight,
            paddingBottom: metrics.space.md,
          }}
          onEndReachedThreshold={0.25}
          onEndReached={() => {
            if (reading.status === "ready" && hasMore && !loadingHistory) void loadOlderHistory();
          }}
          ListEmptyComponent={
            <View style={{ paddingVertical: metrics.space.xxl, alignItems: "center" }}>
              <Text style={text(metrics.font.small, { color: colors.textTertiary, textAlign: "center" })}>
                还没有消息。在下方输入框发送指令开始。
              </Text>
            </View>
          }
          ListFooterComponent={isLocalDraft ? undefined :
            <View style={{ paddingVertical: metrics.space.md, alignItems: "center" }}>
              {loadingHistory ? (
                <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>
                  正在加载更早的历史消息…
                </Text>
              ) : hasMore ? (
                <Pressable onPress={() => void loadOlderHistory()} hitSlop={8}>
                  <Text style={text(metrics.font.tiny, { color: colors.textSecondary })}>
                    ↑ 点击加载更早历史
                  </Text>
                </Pressable>
              ) : (
                <Text style={text(metrics.font.micro, { color: colors.textTertiary })}>
                  已是最早的消息
                </Text>
              )}
            </View>
          }
          renderItem={({ item: row }) => {
            if (row.kind === "streaming") {
              return (
                <StreamingBubble
                  text={row.text}
                  reasoningText={row.reasoningText}
                  stopping={stopping}
                  onStop={() => void stopCurrentSession()}
                  onOpenReasoning={(r) => setSelectedReasoning(r)}
                />
              );
            }

            if (row.kind === "pending") {
              return (
                <View style={{ marginVertical: metrics.space.xs }}>
                  <PendingCardView
                    card={row.card}
                    compact
                    onApprove={(val) => void respondApproval(row.card.pendingId, val)}
                    onAnswer={(answers) => void respondQuestion(row.card.pendingId, answers)}
                  />
                </View>
              );
            }

            if (row.kind === "tool-group") {
              return <ToolCallGroup items={row.items} expanded={reading.expandedRows.has(row.key)} onToggle={() => reading.toggleRow(row.key)} onOpenTool={setSelectedTool} />;
            }
            if (row.item.kind === "notice" && row.item.compaction !== undefined) {
              return <CompactionNotice content={row.item.text} stats={row.item.compaction} truncated={row.item.truncated} expanded={reading.expandedRows.has(row.key)} onToggle={() => reading.toggleRow(row.key)} />;
            }

            return (
              <ChatItemView
                item={row.item}
                onQuote={!sending && composerPersistence.ready ? (message) => {
                  const quoted = appendMessageQuote(composerNow.current.command, message);
                  if (quoted !== null) changeCommand(quoted);
                } : undefined}
                onOpenTool={setSelectedTool}
                deliverableEnabled={fileCapability}
                onOpenDeliverable={(file) => {
                  if (activeSessionId === null) return;
                  navigate({ name: "file_preview", sessionId: activeSessionId, seq: file.seq, index: file.index, title: file.name });
                }}
                avatarState={avatarState}
                loadImage={loadMessageImage}
                attachmentScope={attachmentScope}
              />
            );
          }}
        />

        {reading.status !== "ready" ? (
          <View pointerEvents="box-none" style={{ position: "absolute", top: 8, left: metrics.space.lg, right: 36 }}>
            <Text accessibilityLiveRegion="polite" style={text(metrics.font.tiny, { color: colors.textSecondary })}>
              {reading.status === "unavailable" ? "上次阅读的消息已不在当前历史中" :
                reading.status === "paused" ? "尚未找到上次阅读位置" :
                reading.status === "retry" ? "阅读位置恢复尚未完成" : "正在恢复阅读位置…"}
            </Text>
            {reading.status === "paused" || reading.status === "retry" ? <Pressable accessibilityRole="button" accessibilityLabel="继续恢复上次阅读位置"
              onPress={reading.retryRestore} style={{ minHeight: 44, justifyContent: "center", alignSelf: "flex-start" }}>
              <Text style={text(metrics.font.small, { color: colors.text })}>继续恢复</Text>
            </Pressable> : null}
          </View>
        ) : null}
        {activeSessionId !== null && turnMarks.length > 0 && (turnMarks.length > 1 || !reading.following) ? (
          <View pointerEvents="box-none" style={{ position: "absolute", top: 8, right: 0, bottom: composerHeight + 8, justifyContent: "center" }}>
            <TurnRail marks={turnMarks} activeKey={activeTurn?.key ?? null} unread={reading.unread}
              onJump={(mark) => reading.jumpToRow(mark.index)} />
          </View>
        ) : null}

        {/* Floating Composer */}
        <CodexComposer
          value={command}
          onChange={changeCommand}
          onSend={() => void handleSend("queue")}
          onPlus={() => {
            if (composerLocked()) return;
            // Offline and "host lacks attachment support" are different answers.
            if (phase.kind !== "ready") {
              showToast("电脑未连接，无法添加附件", "warn");
              return;
            }
            if (!draft.open) { speechSession.current?.cancel(); setSpeechPanelOpen(false); }
            draft.toggle();
            // DeepSeek keeps the input above the sheet; dismissing the keyboard
            // leaves room for the cards instead of hiding them behind it.
            if (!draft.open) Keyboard.dismiss();
          }}
          onAction={() => {
            if (turnActive) void stopCurrentSession();
            else { Keyboard.dismiss(); setCommandSheetOpen(true); }
          }}
          actionKind={turnActive ? "stop" : "commands"}
          actionLabel={stopping ? "正在停止" : turnActive ? "停止当前回合" : "打开命令和技能"}
          actionDisabled={phase.kind !== "ready" || stopping}
          actionBusy={stopping}
          showSendOptions={turnActive}
          sendLabel={turnActive ? "排队发送" : "发送消息"}
          onSendLongPress={() => { Keyboard.dismiss(); setSteerSheetOpen(true); }}
          placeholder={turnActive ? "追加指令（排队执行）…" : "发送消息…"}
          sending={sending || creatingSession || preparingSend}
          disabled={phase.kind !== "ready" || sending || creatingSession || preparingSend}
          plusExpanded={draft.open}
          attachmentPanel={
            <AttachmentDock
              busy={draft.busy || preparingSend}
              onPick={(source) => { if (!composerLocked()) void draft.pick(source); }}
              onCommand={() => {
                if (phase.kind !== "ready") {
                  showToast("电脑未连接，无法使用命令", "warn");
                  return;
                }
                Keyboard.dismiss();
                setCommandSheetOpen(true);
              }}
            />
          }
          attachmentTray={
            <AttachmentTray
              attachments={draft.attachments}
              uploads={attachmentUploads}
              maxCount={attachmentLimits.maxCount}
              onRemove={(id) => { if (!composerLocked()) draft.remove(id); }}
            />
          }
          hasAttachments={draft.attachments.length > 0}
          canSend={composerPersistence.ready && composerDraft?.status !== "uncertain" && (command.trim().length > 0 || draft.attachments.length > 0)}
          attachmentsBusy={draft.busy}
          accessory={<View>
            {speechPanelOpen ? <View style={{ marginHorizontal: metrics.space.lg, marginBottom: metrics.space.sm,
              paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.xs, borderRadius: metrics.radius.card,
              backgroundColor: colors.bgRow, borderWidth: 1, borderColor: colors.border, gap: 2 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
                <MicIcon size={16} color={colors.textSecondary} />
                <Text accessibilityLiveRegion="polite" style={text(metrics.font.small, { color: colors.text, flex: 1 })}>
                  {speechState.phase === "starting" ? "正在启动语音…" : speechState.phase === "listening" ? "正在聆听…" :
                    speechState.phase === "transcribing" ? "正在识别…" : "语音输入"}
                </Text>
                <Pressable accessibilityRole="button" accessibilityLabel={speechBusy ? "取消语音输入" : "收起语音输入"}
                  onPress={() => { speechSession.current?.cancel(); setSpeechPanelOpen(false); }}
                  style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}>
                  <CloseIcon size={14} color={colors.textSecondary} />
                </Pressable>
              </View>
              <Text style={text(metrics.font.tiny, { color: colors.textSecondary })}>系统识别可能联网处理音频 · 仅填入草稿</Text>
              {speechState.error || speechState.availability === "unavailable" ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite"
                style={text(metrics.font.tiny, { color: colors.danger, lineHeight: 19 })}>
                {speechErrors[speechState.error ?? "unavailable"]}
              </Text> : null}
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.md }}>
                {!speechBusy ? <Pressable accessibilityRole="button" accessibilityLabel="开始语音输入"
                  disabled={!composerPersistence.ready || sending || creatingSession || preparingSend || draft.busy}
                  onPress={() => { void speechSession.current?.start(); }}
                  style={{ minHeight: 44, justifyContent: "center" }}>
                  <Text style={text(metrics.font.small, { color: colors.text, weight: "600" })}>{speechState.error ? "重试" : "开始说话"}</Text>
                </Pressable> : null}
                {speechState.phase === "listening" ? <Pressable accessibilityRole="button" accessibilityLabel="结束录音并识别"
                  onPress={() => { void speechSession.current?.stop(); }} style={{ minHeight: 44, justifyContent: "center" }}>
                  <Text style={text(metrics.font.small, { color: colors.text, weight: "600" })}>完成</Text>
                </Pressable> : null}
                {speechState.availability === "unavailable" || speechState.error === "unavailable" ? <Pressable accessibilityRole="button" accessibilityLabel="打开语音输入设置"
                  onPress={openVoiceInputSettings} style={{ minHeight: 44, justifyContent: "center" }}>
                  <Text style={text(metrics.font.small, { color: colors.textSecondary })}>打开语音输入设置</Text>
                </Pressable> : null}
                {speechState.error === "permission_blocked" ? <Pressable accessibilityRole="button" accessibilityLabel="打开麦克风权限设置"
                  onPress={() => { void Linking.openSettings().catch(() => showToast("无法打开系统设置，请手动允许麦克风权限", "warn")); }}
                  style={{ minHeight: 44, justifyContent: "center" }}>
                  <Text style={text(metrics.font.small, { color: colors.textSecondary })}>去设置</Text>
                </Pressable> : null}
              </View>
            </View> : null}
            {composerPersistence.attachmentWarning && draft.attachments.length === 0 ? <Text accessibilityLiveRegion="polite"
              style={text(metrics.font.tiny, { color: colors.textSecondary, paddingHorizontal: metrics.space.lg })}>上次草稿含附件，请重新选择附件后发送。</Text> : null}
            {!composerPersistence.ready ? <Text style={text(metrics.font.tiny, { color: colors.textSecondary, paddingHorizontal: metrics.space.lg })}>正在恢复本机文字草稿…</Text> : null}
            <View style={{ flexDirection: "row", alignItems: "center", paddingRight: metrics.space.lg }}>
              <View style={{ flex: 1, minWidth: 0 }}><DshSessionConfig mode={isLocalDraft ? "new" : "session"} showPreset={isLocalDraft} /></View>
              <Pressable accessibilityRole="button" accessibilityLabel="语音输入" accessibilityState={{ expanded: speechPanelOpen }}
                accessibilityHint="展开系统语音输入面板，识别结果只填入草稿"
                onPress={() => { Keyboard.dismiss(); setSpeechPanelOpen(true); void speechSession.current?.refresh(); }}
                style={({ pressed }) => ({ minWidth: 44, minHeight: 44, borderRadius: 22, alignItems: "center", justifyContent: "center",
                  backgroundColor: speechPanelOpen || pressed ? colors.bgPill : "transparent" })}>
                <MicIcon size={18} color={colors.textSecondary} />
              </Pressable>
            </View>
          </View>}
          onHeightChange={setComposerHeight}
          bottomInset={BOTTOM_INSET}
        />
      </KeyboardViewport>

      {pluginOpen && activeSessionId ? <PluginInteractionsSheet key={attachmentScope}
        readOwner={() => interactionCallbacks.current.readOwner()} applyEffect={(effect, owner) => interactionCallbacks.current.applyEffect(effect, owner)}
        retireEffects={() => store.getState().deps.pluginClipboard?.retire()}
        subscribeOwner={listener => store.subscribe(listener)} onClose={() => { store.getState().deps.pluginClipboard?.retire(); setPluginOpen(false); }} bottomInset={BOTTOM_INSET} /> : null}
      {exportOpen && chat !== null ? <ConversationExportSheet key={composerScope} input={chat}
        runtime={conversationExport} onClose={() => setExportOpen(false)} bottomInset={BOTTOM_INSET} /> : null}

      {/* Tool Call Inspection Sheet */}
      <ToolDetailSheet
        item={selectedTool}
        visible={selectedTool !== null}
        onClose={() => setSelectedTool(null)}
        bottomInset={BOTTOM_INSET}
      />

      {/* Thinking Chain Inspection Sheet */}
      <ThinkingDetailSheet
        content={selectedReasoning ?? ""}
        visible={selectedReasoning !== null}
        onClose={() => setSelectedReasoning(null)}
        bottomInset={BOTTOM_INSET}
      />

      {/* Session context / metrics detail sheet (opened from the header chip) */}
      <SessionInfoSheet
        visible={infoOpen}
        onClose={() => setInfoOpen(false)}
        info={sessionInfo}
        presetDescription={preset?.description}
        bottomInset={BOTTOM_INSET}
        onExport={activeSessionId === null ? undefined : () => { setInfoOpen(false); setExportOpen(true); }}
        onPlugins={activeSessionId !== null && phase.kind === "ready" && client.capabilities?.includes("plugin/interactions/v1")
          ? () => { setInfoOpen(false); setPluginOpen(true); } : undefined}
        onRename={() => {
          setInfoOpen(false);
          setRenameDraft(title ?? "");
          setRenameOpen(true);
        }}
      />

      <CommandPicker
        visible={commandSheetOpen}
        onClose={() => setCommandSheetOpen(false)}
        bottomInset={BOTTOM_INSET}
        load={loadSessionPalette}
        execute={executeSessionCommand}
        onInsertSkill={(name) => {
          changeCommand(skillInvocationDraft(composerNow.current.command, name));
          setCommandSheetOpen(false);
          draft.close();
        }}
        onExecuted={(message) => showToast(message, "success")}
        onFailed={(message) => showToast(message, "warn")}
      />

      {/* Steer / Mode Sheet */}
      <CodexSheet
        visible={steerSheetOpen}
        onClose={() => setSteerSheetOpen(false)}
        title="发送模式"
        bottomInset={BOTTOM_INSET}
        scroll={false}
      >
        <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
          <ActionButton
            label="排队发送"
            variant="primary"
            disabled={sending || (command.trim().length === 0 && draft.attachments.length === 0)}
            onPress={() => void handleSend("queue")}
          />
          {turnActive ? <>
            <Text style={text(metrics.font.small, { color: colors.textSecondary })}>在下一个执行边界优先处理这条消息。</Text>
            <ActionButton
              label="立即发送"
              variant="secondary"
              disabled={sending || (command.trim().length === 0 && draft.attachments.length === 0)}
              onPress={() => void handleSend("steer")}
            />
          </> : null}
        </View>
      </CodexSheet>

      <CodexSheet
        visible={renameOpen}
        onClose={() => setRenameOpen(false)}
        title="重命名会话"
        subtitle="只改本机看到的会话标题；电脑端会同步"
        bottomInset={20}
        scroll={false}
      >
        <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
          <View
            style={{
              borderRadius: 10,
              backgroundColor: colors.bgRow,
              borderWidth: 1,
              borderColor: colors.borderStrong,
              paddingHorizontal: metrics.space.md,
              height: 48,
              justifyContent: "center",
            }}
          >
            <TextInput
              value={renameDraft}
              onChangeText={setRenameDraft}
              placeholder="会话名称"
              placeholderTextColor={colors.textTertiary}
              maxLength={80}
              style={{ color: colors.text, fontSize: metrics.font.body }}
            />
          </View>
          <View style={{ flexDirection: "row", gap: metrics.space.sm }}>
            <ActionButton
              label="保存"
              variant="primary"
              disabled={renameDraft.trim().length === 0 || activeSessionId === null}
              onPress={async () => {
                if (activeSessionId === null) return;
                const ok = await renameSession(activeSessionId, renameDraft);
                if (ok) setRenameOpen(false);
              }}
            />
            <ActionButton label="取消" variant="secondary" onPress={() => setRenameOpen(false)} />
          </View>
        </View>
      </CodexSheet>

      {/*
        Toast host. Like SettingsScreen, this screen owns its chrome instead of
        using ScreenScaffold, so without this the store's `showToast` calls (send
        blocked, approval answers, rename, attachment capability) write state that
        expires unseen. Absolute + `pointerEvents="box-none"`: never intercepts a
        scroll or tap.
      */}
      <ToastHost />
    </View>
  );
}

function ChatItemView({
  item,
  onQuote,
  onOpenTool,
  onOpenDeliverable,
  deliverableEnabled,
  avatarState,
  loadImage,
  attachmentScope,
}: {
  item: ChatItem;
  onQuote?: (item: ChatItem) => void;
  onOpenTool: (tool: ChatToolItem) => void;
  /** Opens the deliverable preview route; absent capability greys the cards out. */
  onOpenDeliverable: (file: ChatDeliverableView) => void;
  deliverableEnabled: boolean;
  /** Live agent state, shown as the reply's signature. */
  avatarState: AvatarState;
  loadImage?: (attachment: ChatAttachmentView, signal?: AbortSignal) => Promise<string>;
  attachmentScope: string;
}) {
  const colors = useCodexColors();
  switch (item.kind) {
    case "user":
    case "assistant":
      return <View>
        {item.kind === "user" ? <UserBubble text={item.text} time={item.time} truncated={item.truncated} attachments={item.attachments} loadImage={loadImage} attachmentScope={attachmentScope} /> :
          <AssistantBubble text={item.text} time={item.time} truncated={item.truncated} signature={avatarState} />}
        {item.text.trim() && onQuote ? <Pressable accessibilityRole="button" accessibilityLabel="引用这条消息正文到输入框"
          onPress={() => onQuote(item)} style={{ alignSelf: item.kind === "user" ? "flex-end" : "flex-start", minHeight: 44,
            justifyContent: "center", paddingHorizontal: metrics.space.sm }}>
          <Text style={text(metrics.font.tiny, { color: colors.textSecondary })}>引用</Text>
        </Pressable> : null}
      </View>;
    case "tool":
      return <ToolCallPill item={item as ChatToolItem} onPress={onOpenTool} />;
    case "notice":
      return <NoticeBubble content={item.text} />;
    case "command":
      return <CommandStatusRow name={item.name} status={item.status} text={item.text} />;
    case "deliverable":
      return <DeliverableCard files={item.files} enabled={deliverableEnabled} onOpen={onOpenDeliverable} />;
    case "unknown":
    default:
      return (
        <View style={{ alignSelf: "flex-start", maxWidth: "88%", marginVertical: 4 }}>
          <Text style={text(metrics.font.tiny, { color: colors.textTertiary, mono: true })}>
            [系统事件 · {item.kind === "unknown" ? item.eventType : "unknown"}]
          </Text>
        </View>
      );
  }
}
