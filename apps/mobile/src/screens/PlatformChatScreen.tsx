import { ChatReveal, CardFocus, ResultLine, useLiveEdge } from "../ui/codex/ChatEffects.tsx";
import { atLiveEdge, cardOffset, historyAnchor, turnSummary } from "../ui/codex/chat-feedback.ts";
import { ChatZoom } from "../ui/codex/ChatZoom.tsx";
import { useHaptics } from "../ui/codex/Motion.tsx";
import { CAP_ATTACHMENT, CAP_DEV_PREVIEW, CAP_FORGE_REVIEW, CAP_SESSION_QUEUE, CAP_PLATFORM_SESSION_ACCESS, CAP_SESSION_ATTACHMENT, CAP_SESSION_REFERENCES, CAP_SESSION_TURN_DIFF, CAP_TERMINAL, CAP_WORKSPACE_GIT_DIFF, CAP_WORKSPACE_TREE, GOAL_MAX_OBJECTIVE_CHARS, utf8, type SessionGoalAction, type DeliverableTarget, type HostCommandSummary, type HostSkillSummary, type ImageMediaType, type ModelSelection, type QuestionItem, type TurnDiffSummary, type WorkspaceTreeEntry } from "@dsh-mobile/protocol";
import { emptyForgeReviewState } from "../store/forge-review.ts";
import { SessionForgeSheet, SessionForgeTopBarButton } from "../ui/codex/SessionForgeStrip.tsx";
import { TerminalModal } from "../ui/codex/TerminalModal.tsx";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Alert, Animated, AppState, Easing, FlatList, Keyboard, Pressable, Share, StyleSheet, Switch, Text, TextInput, View, useWindowDimensions } from "react-native";

import { getNativeModule } from "../../modules/dsh-mobile-native/index.ts";
import { DEFAULT_ATTACHMENT_LIMITS } from "../attachments/limits.ts";
import { ThumbnailLoadQueue } from "../attachments/image-thumbnail-cache.ts";
import { evaluateComposerTextChange } from "../attachments/long-text.ts";
import { createScreenshotAttachment, createTextAttachment, pickFromCamera, pickFromFiles, pickFromLibrary, readAttachmentBytes } from "../attachments/picker.ts";
import { buildSendContent, hasSendableContent, type AttachmentUploadState, type DraftAttachment } from "../attachments/types.ts";
import { ChatRowsCache, createChatReducer, findCompactionCommand, queueStripSummary } from "../chat/index.ts";
import { renderConversationMarkdown } from "../chat/conversation-export.ts";
import { appendDiffQuote, type DiffLineSelection } from "../chat/diff-quote.ts";
import { composerPrompt, isDraftSkillName } from "../chat/draft.ts";
import { rankInputCandidates, replaceTrigger, type InputTrigger } from "../chat/input-trigger.ts";
import type { QueuedMessageView } from "../chat/queue.ts";
import { messageText } from "../chat/message-quote.ts";
import { fullAnswers } from "../chat/answer-copy.ts";
import { decodeQuotes, encodeQuotes, hasQuote, quotePreview, type ChatQuote } from "../chat/quote-cards.ts";
import { QuoteCards } from "../ui/codex/QuoteCards.tsx";
import { historyCursor, orderPendingCards, pendingMatches, transcriptRows, type TranscriptRow } from "../chat/transcript.ts";
import type { ChatAttachmentView, ChatItem, ChatToolItem } from "../contracts/chat.ts";
import type { SpeechSession, SpeechSnapshot } from "../contracts/speech.ts";
import { deliverablePreviewAction } from "../preview/deliverable-view.ts";
import { previewMode } from "../preview/model.ts";
import { saveBytesToPhone, saveTempFileToPhone } from "../preview/save-to-phone.ts";
import { PlatformBusinessRpcError } from "../protocol/platform-client.ts";
import { createNativeSpeechInput } from "../speech/native.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { isNonAnswerableSettlement, pendingKey, type PlatformBusinessState, type PlatformBusinessStore } from "../store/platform-business.ts";
import type { SessionReader } from "../store/platform-recent.ts";
import { readingTarget, resumedEdit } from "../store/platform-session-recovery.ts";
import { platformScopeKey } from "../store/platform-scope.ts";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { SessionAvatar } from "../ui/brand/SessionAvatar.tsx";
import { SESSION_AVATAR_LABELS, liveSessionAvatarCompletion, sessionAvatarFromChat } from "../ui/brand/session-avatar-status.ts";
import { SessionActivityScreen } from "../ui/codex/SessionActivityScreen.tsx";
import { TimelineModal } from "../ui/codex/TimelineModal.tsx";
import { timelineSummary } from "../ui/codex/TimelineModel.ts";
import { AttachmentDock } from "../ui/codex/AttachmentDock.tsx";
import { copyOrShareText } from "../ui/codex/copy-text.ts";
import { DeliverablePreviewModal } from "../ui/codex/DeliverablePreview.tsx";
import { ChatMessageRow, ChatRow, CompactionStatusRow } from "../ui/codex/ChatRows.tsx";
import { messageRunEdges, transcriptRunRole } from "../chat/message-runs.ts";
import { ChatTurnScrubber } from "../ui/codex/ChatTurnScrubber.tsx";
import { FileTypeBadge } from "../ui/codex/FileTypeBadge.tsx";
import { activeTurnIndexFromVisibleRows, extractTurnAnchors, type TurnAnchor } from "../ui/codex/turn-scrubber-model.ts";
import { TurnDiffModal } from "../ui/codex/TurnDiffModal.tsx";
import { TurnDiffPanel } from "../ui/codex/TurnDiffPanel.tsx";
import { OfflineOutboxBar } from "../ui/codex/OfflineOutboxBar.tsx";
import { WorkspaceTreeSheet } from "../ui/codex/WorkspaceTreeSheet.tsx";
import { DevPreviewModal, type ActiveDevPreviewSession } from "../ui/codex/DevPreviewModal.tsx";
import { DevPreviewSheet } from "../ui/codex/DevPreviewSheet.tsx";
import { startNativeDevPreview, stopNativeDevPreview, type NativeDevPreviewScreenshotResult } from "../dev-preview/native.ts";
import { buildScreenshotDraftPrompt } from "../dev-preview/policy.ts";
import type { OfflineOutboxItem } from "../store/platform-outbox.ts";
import { CodexComposer, ComposerIconButton } from "../ui/codex/Composer.tsx";
import { ComposerSuggestions, type ComposerSuggestion } from "../ui/codex/ComposerSuggestions.tsx";
import { CameraIcon, ChevronDownIcon, ChevronRightIcon, CloseIcon, FileIcon, GalleryIcon, ClockIcon, InfoIcon, InterveneIcon, MoreIcon, QueueIcon, SparkIcon, StopIcon } from "../ui/codex/icons.tsx";
import { ActionButton, Badge, Card, Pill, text } from "../ui/codex/Primitives.tsx";
import { SessionCommandPicker } from "../ui/codex/SessionCommandPicker.tsx";
import { modelEffortLabel, SessionModelPicker } from "../ui/codex/SessionModelPicker.tsx";
import { PermissionPresetIcon, SessionPermissionPicker, SessionPresetPicker } from "../ui/codex/SessionPermissionPicker.tsx";
import { imageFilenameWithExt, isHighRiskPermissionPreset, permissionOptionLabel, presetOptionLabel } from "../ui/codex/session-permissions.ts";
import { formatByteSize } from "../ui/codex/session-progress.ts";
import { SessionActionIcon } from "../ui/codex/SessionActionIcon.tsx";
import { isLiveJob, type ActivityTab } from "../ui/codex/SessionActivityList.tsx";
import { SessionProgressStrip, TodoMeter } from "../ui/codex/SessionProgressStrip.tsx";
import { SessionQueueDock } from "../ui/codex/SessionQueueDock.tsx";
import { SessionStatistics } from "../ui/codex/SessionStatistics.tsx";
import { ChatDetailPanel } from "../ui/codex/ChatDetailPanel.tsx";
import { CodexSheet, SheetRow } from "../ui/codex/Sheet.tsx";
import { WideSessionColumn } from "../ui/codex/WideSessionColumn.tsx";
import { ToolCallDetail } from "../ui/codex/ToolCallViews.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { isLandscapeDetailSheet } from "../ui/hooks/layout-frame.ts";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { MessageColumn } from "../ui/hooks/MessageColumn.tsx";
import { landscapeSymmetricPadding, screenEdges, useScreenInsets } from "../ui/hooks/useScreenInsets.ts";
import { useKeyboardOpen, useLayoutFrame } from "../ui/hooks/useLayoutFrame.ts";
import { useComposerTrigger } from "../ui/hooks/useComposerTrigger.ts";
import { useComposerReferences } from "../ui/hooks/useComposerReferences.ts";
import { attachmentFailure, failureLabel, fileFailure, isTurnRunning, teamFailureLabel } from "./platform-chat/helpers.ts";
import { pendingTone, SessionPendingCard } from "./platform-chat/SessionPendingCard.tsx";
import { SessionConnectionDetails, SessionSync } from "./platform-chat/SessionSync.tsx";
import {
  DRAFT_LIMIT,
  sheetTitles,
  type Draft,
  type FileFailure,
  type FileSelection,
  type ImagePreviewState,
  type LoadState,
  type ModelView,
  type Pending,
  type RunAction,
  type Sheet,
} from "./platform-chat/types.ts";
import { TopBarBackButton } from "../ui/codex/TopBar.tsx";

const noOutboxSub = () => () => {};
const EMPTY_OUTBOX_SNAPSHOT = { revision: 0, totalItems: 0 } as const;
const emptyOutboxSnap = () => EMPTY_OUTBOX_SNAPSHOT;
const EMPTY_FORGE_STATE = emptyForgeReviewState();
const emptyForgeSnap = () => EMPTY_FORGE_STATE;

export function PlatformChatScreen({ business, state, sessionId, computerTitle, reader, onBack }: {
  business: PlatformBusinessStore;
  state: PlatformBusinessState;
  sessionId: string;
  computerTitle?: string | undefined;
  reader?: SessionReader | undefined;
  onBack: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { settings, reduceMotion } = useTheme();
  const insets = useScreenInsets();
  const frame = useLayoutFrame();
  const { fontScale } = useWindowDimensions();
  const keyboardOpen = useKeyboardOpen();
  const [landscapeHeaderCollapsed, setLandscapeHeaderCollapsed] = useState(true);
  const [landscapeProgressCollapsed, setLandscapeProgressCollapsed] = useState(true);
  const showToast = useAppStore((storeState) => storeState.showToast);
  const navigate = useAppStore((storeState) => storeState.navigate);
  const pluginClipboard = useAppStore((storeState) => storeState.deps.pluginClipboard);
  const platformOutbox = useAppStore((storeState) => storeState.deps.platformOutbox);
  const forgeReviewState = useSyncExternalStore(
    business.forgeReview?.subscribe ?? noOutboxSub,
    business.forgeReview?.getSnapshot ?? emptyForgeSnap,
  );
  const canForgeReview = state.mode === "exclusive" && state.caps.includes(CAP_FORGE_REVIEW) && forgeReviewState.eligible;
  const canUseTerminal = state.mode === "exclusive" && state.caps.includes(CAP_TERMINAL);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const sessionForgeBindings = forgeReviewState.bindingsBySession.get(sessionId) ?? [];
  const [forgeSheetOpen, setForgeSheetOpen] = useState(false);
  useEffect(() => {
    setForgeSheetOpen(false);
    setTerminalOpen(false);
    if (!canForgeReview) return;
    business.forgeReview?.ensureLoaded();
    void business.forgeReview?.refreshBindings(sessionId);
  }, [business, canForgeReview, sessionId]);
  const terminalTransport = useMemo(
    () => (terminalOpen && canUseTerminal ? business.createTerminalTransport() : null),
    [terminalOpen, canUseTerminal, business, state.active],
  );
  const outboxSnap = useSyncExternalStore(
    platformOutbox?.subscribe ?? noOutboxSub,
    platformOutbox?.getSnapshot ?? emptyOutboxSnap,
  );
  const owner = state.active;
  const mounted = useRef(false);
  const action = useRef(false);
  const restored = useRef(false);
  const revision = useRef(0);
  const [composing, setComposing] = useState(false);
  const [draft, setDraft] = useState<Draft>({ text: "", attachments: [] });
  const latestDraft = useRef(draft);
  const [draftReady, setDraftReady] = useState(false);
  const [draftNotice, setDraftNotice] = useState("");
  const [conflictingText, setConflictingText] = useState<string>();
  const [uploads, setUploads] = useState<Record<string, AttachmentUploadState>>({});
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [connectionDetails, setConnectionDetails] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [sheetStack, setSheetStack] = useState<readonly Sheet[]>([]);
  const sheet = sheetStack.at(-1) ?? null;
  const sheetOpenRef = useRef<Sheet | null>(null);
  const updateSheetStack = (updater: (previous: readonly Sheet[]) => readonly Sheet[]) => {
    setSheetStack((previous) => {
      const resolved = updater(previous);
      sheetOpenRef.current = resolved.at(-1) ?? null;
      return resolved;
    });
  };
  const [exportPreview, setExportPreview] = useState<{ name: string; markdown: string; bytes: Uint8Array } | null>(null);
  const [exportNotice, setExportNotice] = useState("");
  const fileAttempt = useRef<FileSelection | null>(null);
  const [fileStatus, setFileStatus] = useState<{ selection: FileSelection; error?: FileFailure } | null>(null);
  const [modelView, setModelView] = useState<ModelView | null>(null);
  const [modelRead, setModelRead] = useState<LoadState>({});
  const modelReadVersion = useRef(0);
  const [modelSaving, setModelSaving] = useState(false);
  const [commandRead, setCommandRead] = useState<LoadState>({});
  const [skillRead, setSkillRead] = useState<LoadState>({});
  const [commandRunning, setCommandRunning] = useState(false);
  const [compactOutcome, setCompactOutcome] = useState<{ status: "success" | "failed"; afterSeq: number | null;
    commandId?: string | undefined; detail?: string | undefined }>();
  const compactDispatching = useRef(false);
  const [commandError, setCommandError] = useState<{ name: string; message: string }>();
  const [selectedCommand, setSelectedCommand] = useState<string>();
  const commandTrigger = useRef<{ at: InputTrigger; value: string } | undefined>(undefined);
  const [unconfirmedCommands, setUnconfirmedCommands] = useState<ReadonlySet<string>>(() => new Set());
  const [tool, setTool] = useState<ChatToolItem | null>(null);
  const [expandedTools, setExpandedTools] = useState<ReadonlySet<string>>(() => new Set());
  const [reasoning, setReasoning] = useState("");
  const [awayFromLatest, setAwayFromLatest] = useState(() => !!reader && !state.pendingFocus && !atLiveEdge(reader.offset));
  const restoring = useRef(state.pendingFocus || !reader?.offset ? undefined : { ...reader });
  const restoredPage = useRef<{ live: boolean; oldest: string } | undefined>(undefined);
  const scrolled = useRef(false);
  const [pinching, setPinching] = useState(false);
  const turnRetry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelTurnRetry = () => {
    clearTimeout(turnRetry.current);
    turnRetry.current = undefined;
  };
  useEffect(() => cancelTurnRetry, [sessionId]);
  const [activeTurnIndex, setActiveTurnIndex] = useState(-1);
  const jumpAnim = useRef(new Animated.Value(0)).current;
  const transcriptRef = useRef<FlatList<TranscriptRow>>(null);
  const [forkPoint, setForkPoint] = useState<{ atSeq: number; turn?: number; time: number } | null>(null);
  const [forkNotice, setForkNotice] = useState("");
  const [pendingApproval, setPendingApproval] = useState<Pending | null>(null);
  const [goalDraft, setGoalDraft] = useState<{ id: string; revision: number; text: string } | null>(null);
  const [activityTab, setActivityTab] = useState<ActivityTab | null>(null);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [timelineStale, setTimelineStale] = useState(false);
  const [teamRead, setTeamRead] = useState<LoadState>({});
  const [imagePreview, setImagePreview] = useState<ImagePreviewState | null>(null);
  const [imagePreviewNotice, setImagePreviewNotice] = useState("");
  const imagePreviewAbort = useRef<AbortController | null>(null);
  const [diffModal, setDiffModal] = useState<{
    kind: "turn" | "workspace";
    eventSeq: number;
    summary: TurnDiffSummary;
    initialIndex: number;
    headerSubtitle?: string | undefined;
  } | null>(null);
  const [workspaceFilePreview, setWorkspaceFilePreview] = useState<{
    path: string;
    name: string;
    loading: boolean;
    file?: { name: string; mode: "code" | "markdown"; bytes: Uint8Array } | undefined;
    error?: { message: string; retry?: boolean } | undefined;
  } | null>(null);
  const workspaceFileAbort = useRef<AbortController | null>(null);
  const [outboxSendingId, setOutboxSendingId] = useState<string | null>(null);
  const [outboxUnknownIds, setOutboxUnknownIds] = useState<ReadonlySet<string>>(() => new Set());
  const [devPreviewSession, setDevPreviewSession] = useState<ActiveDevPreviewSession | null>(null);
  const devPreviewRef = useRef<ActiveDevPreviewSession | null>(null);
  devPreviewRef.current = devPreviewSession;

  useEffect(() => () => pluginClipboard?.retire(), [pluginClipboard]);

  const current = () => {
    const snapshot = business.getSnapshot();
    return mounted.current && owner !== null && snapshot.active === owner && snapshot.sessionId === sessionId;
  };
  const run: RunAction = (work, fallback = "暂时无法完成此操作") => {
    if (action.current || !current()) return;
    action.current = true;
    setBusy(true);
    setNotice("");
    void Promise.resolve().then(() => current() ? work() : undefined).then((result) => {
      if (!result || !current()) return;
      const { message, tone } = typeof result === "string" ? { message: result, tone: "info" as const } : result;
      if (sheetOpenRef.current !== null) setNotice(message);
      else showToast(message, tone);
    }).catch((error: unknown) => {
      if (current()) {
        setNotice(failureLabel(error, fallback));
      }
    }).finally(() => {
      action.current = false;
      if (current()) setBusy(false);
    });
  };
  const changeDraft = (next: Draft) => {
    if (!owner || !current() || !restored.current) return;
    const savedText = encodeQuotes(next.text, next.quotes ?? []);
    if (savedText.length > DRAFT_LIMIT) {
      showToast("正文和引用合计过长，请缩短正文或移除引用", "warn");
      return;
    }
    const edit = ++revision.current;
    latestDraft.current = next;
    setDraft(next);
    mirrorDraft(next);
    void business.saveDraft(sessionId, savedText, next.attachments, owner, next.skill, 300).then(() => {
      if (current() && revision.current === edit) setDraftNotice("");
    }).catch(() => {
      if (current() && revision.current === edit) setDraftNotice("草稿未能保存到手机，当前输入仍保留");
    });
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
        if (cancelled || !current()) return;
        const saved = await business.loadDraft(sessionId);
        if (cancelled || !current()) return;
        const next = { ...decodeQuotes(saved?.text ?? ""), skill: saved?.skill, attachments: (saved?.attachments ?? []).map((item) => ({ localId: item.attachmentId,
          kind: item.kind, name: item.name ?? item.attachmentId, byteLength: 0, attachmentId: item.attachmentId })) };
        const edit = resumedEdit(reader, next.text);
        restored.current = true;
        if (edit && !edit.conflict && edit.text.length <= bodyLimit(next)) {
          changeDraft({ ...next, text: edit.text });
          return;
        }
        if (edit) setConflictingText(edit.text);
        else mirrorDraft(next);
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

  // Per-session ACLs exist only in shared mode. An exclusive host advertises the capability but has no such method.
  const accessAvailable = !!state.history && state.mode === "shared" && state.caps.includes(CAP_PLATFORM_SESSION_ACCESS);
  useEffect(() => {
    if (accessAvailable) run(async () => { await business.getSessionAccess(); }, "无法读取会话访问设置");
  }, [accessAvailable, business, owner, sessionId]);

  const supportsFollow = state.caps.includes("session/subscribe");
  const synchronized = !state.accessLost && state.history !== null && (!supportsFollow || state.following);
  const pendingHere = useMemo(() => synchronized ? orderPendingCards(state.pending.filter((item) => item.sessionId === sessionId).map(item => {
    const result = state.pendingSettlements[pendingKey(item)];
    return result && item.answerable && isNonAnswerableSettlement(result.status) ? { ...item, answerable: false } : item;
  }), state.pendingFocus) : [], [state.pending, state.pendingSettlements, state.pendingFocus, synchronized, sessionId]);
  const approvalCount = pendingHere.filter((item) => item.answerable && item.kind === "approval").length;
  const questionCount = pendingHere.filter((item) => item.answerable && item.kind === "question").length;
  const pendingCount = approvalCount + questionCount;
  const rowsCache = useMemo(() => new ChatRowsCache(), [business, owner, sessionId]);
  const fallbackChat = useMemo(() => {
    if (state.chat !== null || state.history === null) return null;
    const reducer = createChatReducer(sessionId);
    reducer.applySnapshot({ ...state.history, cursor: historyCursor(state.history), projections: {} }, sessionId);
    return reducer.getState();
  }, [state.chat, state.history, sessionId]);
  const chatForRows = state.chat ?? fallbackChat ?? state.previewChat ?? null;
  const rows = useMemo(() => chatForRows === null ? [] : transcriptRows(rowsCache.getRows(chatForRows, [], owner), chatForRows.turnForkPoints,
    state.caps.includes(CAP_SESSION_TURN_DIFF) ? chatForRows.turnDiffMarkers : undefined), [chatForRows, owner, rowsCache, state.caps]);
  // Streaming deltas change the transient row, not the durable reply boundaries.
  const answers = useMemo(() => fullAnswers(rows), [chatForRows?.items, chatForRows?.turnForkPoints]);
  const haptic = useHaptics();
  // Only this screen's decisions may produce a delayed completion haptic. The store locks each pending ID before its first await.
  const waitingDecisions = useMemo(() => new Set<string>(), [business, owner, sessionId]);
  const runDecision = (item: Pending): RunAction => (work, fallback = "未能提交") => {
    if (!current()) return;
    const key = pendingKey(item);
    void work().then(result => {
      if (!current() || !result) return;
      const status = business.getSnapshot().pendingSettlements[key]?.status;
      if (status === "submitted" || status === "queued") waitingDecisions.add(key);
      if (status === "settled" && (typeof result === "string" || result.tone === "success")) haptic("success");
      if (typeof result === "string") showToast(result, pendingTone(status));
      else showToast(result.message, result.tone);
    }).catch((error: unknown) => {
      if (!current()) return;
      const receipt = business.getSnapshot().pendingSettlements[key];
      if (receipt?.status === "failed") haptic("error");
      showToast(receipt?.detail ?? failureLabel(error, fallback), pendingTone(receipt?.status));
    });
  };
  useEffect(() => {
    for (const key of waitingDecisions) {
      const receipt = state.pendingSettlements[key];
      if (receipt?.status === "submitting" || receipt?.status === "submitted" || receipt?.status === "queued") continue;
      waitingDecisions.delete(key);
      if (!receipt || receipt.sessionId !== sessionId || !current()) continue;
      if (receipt.status === "settled") haptic("success");
      showToast(receipt.detail, pendingTone(receipt.status));
    }
  }, [state.pendingSettlements, waitingDecisions, sessionId, haptic, showToast]);
  const boundary = state.chat?.turnBoundary;
  const capturedStart = useRef<{ owner: typeof owner; sessionId: string; seq: number; cursor: number; end?: number } | null>(null);
  useEffect(() => {
    if (!state.following || !state.chat) capturedStart.current = null;
    else if (boundary?.running) capturedStart.current = { owner, sessionId, seq: boundary.seq, cursor: state.chat.cursor };
    else if (capturedStart.current && boundary) capturedStart.current.end ??= boundary.seq;
  }, [boundary, state.following, state.chat?.cursor, owner, sessionId]);
  const start = capturedStart.current;
  const result = useMemo(() => state.following && state.chat && start && start.owner === owner && start.sessionId === sessionId &&
    start.cursor === state.chat.cursor && (start.end === undefined || start.end === boundary?.seq) ? turnSummary(state.chat, start.seq) : undefined, [owner, sessionId, start, state.chat, state.following, boundary]);
  const latest = chatForRows?.items.at(-1)?.id;
  const stream = chatForRows?.streaming;
  const edge = useLiveEdge({ scope: sessionId, ready: state.following && state.chat !== null, latest,
    streaming: !!stream && !stream.retainedUntilStepEnd }, awayFromLatest, `${latest}:${stream?.nextIndex ?? 0}`);
  const [focus, setFocus] = useState({ key: "", pulse: 0 });
  const pendingLayout = useRef({ height: 0, viewport: 0, tops: new Map<string, number>() });
  useEffect(() => {
    const active = new Set(pendingHere.map(item => `${item.kind}:${item.pendingId}`));
    for (const key of pendingLayout.current.tops.keys()) if (!active.has(key)) pendingLayout.current.tops.delete(key);
  }, [pendingHere]);
  const runRoles = useMemo(() => rows.map(transcriptRunRole), [rows]);
  const pendingCompaction = business.getPendingCompaction();
  const compactCommand = pendingCompaction && chatForRows ? findCompactionCommand(chatForRows.items, pendingCompaction.afterSeq) : undefined;
  const pendingCompactId = pendingCompaction?.operationId;
  const compactSettled = compactCommand !== undefined && compactCommand.status !== "running";
  useEffect(() => {
    if (!pendingCompaction || !pendingCompactId || pendingCompaction.status !== "unknown") return;
    if (compactSettled) {
      business.clearPendingCompaction(pendingCompactId);
      return;
    }
    const canFollow = state.caps.includes("session/subscribe");
    if (state.mode !== "shared" && state.following) return;
    let retired = false;
    let checking = false;
    const valid = () => !retired && current();
    const reconcile = () => {
      if (checking || !valid()) return;
      checking = true;
      const sync = business.getSnapshot().following ? undefined :
        (canFollow ? business.followSession(valid) : business.refreshHistory(valid));
      const ledger = state.mode === "shared" ? business.readCommandOperation(pendingCompactId).then((outcome) => {
        if (!valid() || outcome === "unknown") return;
        business.clearPendingCompaction(pendingCompactId);
        setCompactOutcome({ status: outcome, afterSeq: pendingCompaction.afterSeq });
      }) : undefined;
      void Promise.allSettled([sync, ledger]).then(() => { checking = false; });
    };
    reconcile();
    const timer = setInterval(reconcile, 5_000);
    return () => { retired = true; clearInterval(timer); };
  }, [business, owner, sessionId, pendingCompactId, pendingCompaction?.status, compactSettled, state.mode, state.following, state.caps]);

  const session = state.sessions?.find((row) => row.sessionId === sessionId);
  const title = session?.title?.trim() || sessionId;
  const workspace = state.workspaces?.find((row) => row.workspaceId === session?.workspaceId)?.title;
  const sessionContext = [computerTitle || state.hostLabel || "当前电脑", workspace].filter(Boolean).join(" / ");
  const canWrite = synchronized && state.caps.includes("session/send");
  const allowAttachments = state.caps.includes(CAP_ATTACHMENT);
  const canReadModel = !!state.history && state.caps.includes("session/settings/get");
  const canListCommands = state.caps.includes("command/list");
  const canListSkills = state.caps.includes("skill/list");
  const canReadWorkspaceGitDiff = state.caps.includes(CAP_WORKSPACE_GIT_DIFF);
  const canReadWorkspaceTree = state.caps.includes(CAP_WORKSPACE_TREE);
  const canDevPreview = state.mode === "exclusive" && state.caps.includes(CAP_DEV_PREVIEW);
  const outboxItems = useMemo(
    () => (platformOutbox && owner ? platformOutbox.getItems(owner, sessionId) : []),
    [outboxSnap.revision, owner, platformOutbox, sessionId],
  );
  const composerTrigger = useComposerTrigger(draft.text, canWrite && draftReady && !busy && sheet === null,
    canListCommands || !canListSkills ? "commands" : "skills");
  const trigger = composerTrigger.trigger;
  const catalogSource = trigger?.mark === "/" ? composerTrigger.source : undefined;
  const references = useComposerReferences(trigger, JSON.stringify([owner?.connectionGeneration, sessionId]), state.caps.includes(CAP_SESSION_REFERENCES),
    (query, quoted, signal) => business.listSessionReferences(query, quoted, signal));
  const activeTurn = isTurnRunning(state, sessionId);
  const ownerOnlyReason = state.mode !== "shared" ? undefined : state.access === null ? "正在确认当前会话的访问权限" :
    state.access.ownerAccountId !== owner?.accountId ? "只有会话所有者可以执行此操作" : undefined;
  const modelRunning = activeTurn || (!state.following && modelView?.settings.running === true);
  const modelUnavailable = !canReadModel ? "此电脑未提供会话模型设置" :
    !state.caps.includes("session/settings/update") || !state.caps.includes("control/catalog") ? "此电脑仅提供只读会话模型" :
    ownerOnlyReason ?? (modelRunning ? "本轮结束后可修改" :
      modelView?.catalog?.canSelectModel === false
        ? (modelView.catalog.models.length ? "电脑端暂不支持切换模型" : "未收到电脑端的可选模型列表，暂时无法切换")
        : undefined);
  const permissionOptions = modelView?.catalog?.permissions ?? [];
  const currentPermission = modelView?.settings.permission;
  const permissionHighRisk = Boolean(currentPermission && isHighRiskPermissionPreset(currentPermission));
  const permissionUnavailable = !canReadModel ? "此电脑未提供权限预设设置" :
    !state.caps.includes("session/settings/update") || !state.caps.includes("control/catalog") ? "此电脑仅提供只读权限预设" :
    ownerOnlyReason ?? (modelView?.catalog?.canSelectPermission === false ? "此电脑未开放权限预设切换" : undefined);
  const presetOptions = modelView?.catalog?.presets ?? [];
  const currentPreset = modelView?.settings.preset;
  const presetLocked = modelView?.settings.blank === false;
  const presetUnavailable = !canReadModel ? "此电脑未提供 Agent 预设设置" :
    !state.caps.includes("session/settings/update") || !state.caps.includes("control/catalog") ? "此电脑仅提供只读 Agent 预设" :
    ownerOnlyReason ?? (presetLocked ? "会话已开始，Agent 预设不可修改" : modelRunning ? "本轮结束后可修改" :
      modelView?.catalog?.canSelectPreset === false ? "此电脑未开放 Agent 预设切换" : undefined);
  const commandUnavailable = ownerOnlyReason ?? (!state.caps.includes("command/execute") ? "此电脑仅提供命令目录" : undefined);
  const queue = state.caps.includes("session/projections") ? state.chat?.queue : undefined;
  const hasMoreActions = (!canWrite && (canListCommands || canListSkills)) ||
    state.caps.includes("plugin/interactions/v1") || state.chat !== null;
  const projectedGoal = state.chat?.goal;
  const directGoal = state.goal?.goal;
  const currentGoal = state.goal === null ? projectedGoal : directGoal;
  const canReadTimeline = state.mode === "exclusive" && state.caps.includes("session/timeline/get");
  const timeline = canReadTimeline && state.timeline?.sessionId === sessionId && state.timeline.enabled ? state.timeline : null;
  const summary = useMemo(() => timeline && timelineSummary(timeline), [timeline]);
  const canReadTeam = state.mode === "exclusive" && state.caps.includes("session/team/get");
  const team = state.team?.sessionId === sessionId ? state.team : null;
  // The timeline replaces the header summary only. The original plan remains available in session details.
  const todos = state.chat?.todos?.filter((item) => item.content.trim().length > 0) ?? [];
  const hasPlan = Boolean(currentGoal || todos.length);
  const canLoadGoal = !!state.history && state.caps.includes("session/goal/get");
  const canReadActivities = state.caps.includes("session/activity");
  const showActivities = settings.showSessionActivities && canReadActivities;
  const observeGoal = canLoadGoal && (settings.showSessionGoal || sheet === "plan");
  const projectedGoalId = projectedGoal?.id;
  const projectedGoalRevision = projectedGoal?.revision;
  const projectedGoalAbsent = projectedGoal === null;
  useEffect(() => {
    if (observeGoal && owner) void business.loadGoal().catch(() => undefined);
  }, [business, owner, sessionId, observeGoal, projectedGoalId, projectedGoalRevision, projectedGoalAbsent]);
  const runningAgents = state.activity?.subagents.filter(agent => agent.activity === "running").length ?? 0;
  const runningJobs = state.activity?.jobs.filter(job => isLiveJob(job.status)).length ?? 0;
  const liveActivity = runningAgents + runningJobs > 0;
  const observeTimeline = canReadTimeline && !activityTab && (settings.showSessionGoal || timelineOpen || sheet === "session");
  useEffect(() => {
    if (!timeline) setTimelineOpen(false);
  }, [timeline]);
  useEffect(() => { setTimelineStale(false); }, [state.timeline]);
  useEffect(() => {
    if (!owner || !state.history || state.accessLost) return;
    const activity = showActivities && !activityTab && !timelineOpen;
    if (!observeTimeline && !activity) return;
    let loading = false;
    let disposed = false;
    const refreshPanels = async () => {
      if (disposed || loading || !current() || AppState.currentState !== "active") return;
      loading = true;
      const previous = business.getSnapshot().timeline;
      const [result] = await Promise.allSettled([observeTimeline && business.refreshTimeline(), activity && business.refreshActivity()]);
      if (!disposed && current() && result.status === "rejected" && previous === business.getSnapshot().timeline) setTimelineStale(true);
      loading = false;
    };
    void refreshPanels();
    const interval = setInterval(refreshPanels, activeTurn || liveActivity || timelineOpen ? 5000 : 30000);
    const listener = AppState.addEventListener("change", next => { if (next === "active") void refreshPanels(); });
    return () => { disposed = true; clearInterval(interval); listener.remove(); };
  }, [business, owner, sessionId, !!state.history, state.accessLost, activeTurn, liveActivity, observeTimeline, showActivities, activityTab, timelineOpen]);
  useEffect(() => {
    if (!canReadTeam || sheet !== "session" || !owner) return;
    let disposed = false;
    setTeamRead({ loading: true });
    void business.loadTeam().then(() => {
      if (!disposed && current()) setTeamRead({});
    }).catch((error: unknown) => {
      if (!disposed && current()) setTeamRead({ error: failureLabel(error, "读取失败，点按重试") });
    });
    return () => { disposed = true; };
  }, [business, sessionId, owner, canReadTeam, sheet]);
  const prompt = composerPrompt(encodeQuotes(draft.text, draft.quotes ?? []), draft.skill);
  const bodyLimit = (value: Draft) => value.quotes?.length
    ? Math.max(0, DRAFT_LIMIT - composerPrompt(encodeQuotes("x", value.quotes), value.skill).length + 1)
    : DRAFT_LIMIT;
  function mirrorDraft(value: Draft) {
    if (reader && state.caps.includes("session/send")) reader.draft = { saved: value.text, text: value.text, limit: bodyLimit(value),
      rich: !!(value.skill || value.quotes?.length || value.attachments.length) };
  }
  const compactDraft = !draft.quotes?.length && draft.text.trim() === "/compact" && canListCommands && draft.skill === undefined && draft.attachments.length === 0;
  const canSend = canWrite && draftReady && (!compactDraft || (!commandUnavailable && !pendingCompaction && !activeTurn)) && prompt.length <= DRAFT_LIMIT &&
    (draft.skill === undefined || canListSkills) && (draft.attachments.length === 0 || allowAttachments) &&
    draft.attachments.every((item) => item.attachmentId !== undefined) && hasSendableContent(prompt, draft.attachments);
  const voiceBusy = voice.phase !== "idle";
  const muted = text(fonts.small, { color: colors.textSecondary });
  const input = { color: colors.text, fontSize: fonts.body, borderColor: colors.border, borderWidth: 1, borderRadius: 10,
    backgroundColor: colors.bgRow, padding: metrics.space.md };

  const copyText = async (value: string) => {
    const copied = await copyOrShareText(value, { clipboard: pluginClipboard }) === "copied";
    if (current()) showToast(copied ? "已复制到剪贴板" : "复制失败，请尝试选取较短的内容", copied ? "success" : "error");
    return copied;
  };
  const addQuote = (quote: ChatQuote) => {
    if (!current() || !canWrite || !draftReady || action.current || !quote.text.trim()) return;
    const previous = latestDraft.current;
    const existing = previous.quotes ?? [];
    if (hasQuote(existing, quote)) { showToast("这段内容已引用", "info"); return; }
    const quotes = [...existing, quote];
    const encoded = encodeQuotes(previous.text, quotes);
    if (encoded.length > DRAFT_LIMIT || composerPrompt(encoded, previous.skill).length > DRAFT_LIMIT) {
      showToast("引用后将超出消息长度限制，请选择较短的片段", "warn");
      return;
    }
    changeDraft({ ...previous, quotes });
  };
  const quoteMessage = (item: ChatItem) => {
    const quote = messageText(item);
    if (quote) addQuote(quote);
  };
  const quoteDiff = (selection: DiffLineSelection) => {
    if (!canWrite || !draftReady || action.current) return;
    const next = appendDiffQuote(latestDraft.current.text, selection);
    if (next.length > bodyLimit(latestDraft.current)) {
      showToast(`草稿最多可输入 ${DRAFT_LIMIT} 个字符，未能加入代码引用`, "warn");
      return;
    }
    changeText(next);
    setDiffModal(null);
  };

  const openSheet = (next: Sheet) => {
    speechRef.current?.cancel();
    Keyboard.dismiss();
    setNotice("");
    sheetOpenRef.current = next;
    updateSheetStack(() => [next]);
  };
  const pushSheet = (next: Sheet) => {
    speechRef.current?.cancel();
    Keyboard.dismiss();
    setNotice("");
    sheetOpenRef.current = next;
    updateSheetStack((previous) => (previous.at(-1) === next ? previous : [...previous, next]));
  };
  const reloadModel = () => {
    if (!current() || !canReadModel || modelSaving) return;
    const version = ++modelReadVersion.current;
    setModelRead({ loading: true });
    const isLatest = () => current() && version === modelReadVersion.current;
    void business.loadSessionModel().then((value) => {
      if (!isLatest()) return;
      setModelView(value);
      setModelRead({});
    }).catch((error: unknown) => {
      if (isLatest()) setModelRead({ error: failureLabel(error, "暂时无法读取模型设置") });
    });
  };
  useEffect(() => {
    setExportPreview(null);
    setExportNotice("");
    setAwayFromLatest(!!restoring.current && !atLiveEdge(restoring.current.offset));
    setPinching(false);
    setActivityTab(null);
    setTimelineOpen(false);
    setTimelineStale(false);
    imagePreviewAbort.current?.abort();
    imagePreviewAbort.current = null;
    setImagePreview(null);
    setImagePreviewNotice("");
    setDiffModal(null);
    workspaceFileAbort.current?.abort();
    workspaceFileAbort.current = null;
    setWorkspaceFilePreview(null);
    setOutboxSendingId(null);
    setOutboxUnknownIds(new Set());
    if (devPreviewRef.current) {
      const prev = devPreviewRef.current;
      devPreviewRef.current = null;
      void stopNativeDevPreview(prev.localSessionId);
      void business.closeDevPreview(prev.previewId).catch(() => undefined);
    }
    setDevPreviewSession(null);
    return () => {
      imagePreviewAbort.current?.abort();
      imagePreviewAbort.current = null;
      workspaceFileAbort.current?.abort();
      workspaceFileAbort.current = null;
      if (devPreviewRef.current) {
        const prev = devPreviewRef.current;
        devPreviewRef.current = null;
        void stopNativeDevPreview(prev.localSessionId);
        void business.closeDevPreview(prev.previewId).catch(() => undefined);
      }
    };
  }, [business, owner, sessionId]);
  useEffect(() => { reloadModel(); }, [business, owner, sessionId, canReadModel]);
  const openModel = () => {
    openSheet("model");
    reloadModel();
  };
  const openPermission = (push = false) => {
    if (push) pushSheet("permission");
    else openSheet("permission");
    reloadModel();
  };
  const openPreset = (push = false) => {
    if (push) pushSheet("preset");
    else openSheet("preset");
    reloadModel();
  };
  const applyModel = (model: ModelSelection) => run(async () => {
    if (modelUnavailable || modelRead.loading || modelRead.error || modelView === null) return;
    modelReadVersion.current += 1;
    setModelSaving(true);
    try {
      const settings = await business.updateSessionModel(model);
      if (!current()) return;
      setModelView({ ...modelView, settings });
      if (sheetOpenRef.current === "model") {
        closeSheet();
      }
      return { message: "会话模型设置已更新", tone: "success" };
    } catch (error) {
      if (current()) setModelRead({ error: failureLabel(error, "未能应用模型设置") });
    } finally {
      if (current()) setModelSaving(false);
    }
  });
  const applyPermission = (permissionId: string) => run(async () => {
    modelReadVersion.current += 1;
    setModelSaving(true);
    try {
      const latest = business.getSnapshot();
      const stillOwner = latest.mode !== "shared" || (latest.access !== null && latest.access.ownerAccountId === owner?.accountId);
      if (!current() || !stillOwner || !latest.caps.includes("session/settings/update") || !latest.caps.includes("control/catalog")
        || modelRead.loading || modelRead.error || modelView === null || modelView.catalog?.canSelectPermission === false
        || !modelView.catalog?.permissions.some((option) => option.id === permissionId)) {
        throw new PlatformBusinessRpcError("control/permission-unavailable");
      }
      const settings = await business.updateSessionPermission(permissionId);
      if (!current()) return;
      setModelView({ ...modelView, settings });
      if (sheetOpenRef.current === "permission") {
        popSheet();
      }
      return { message: "会话权限预设已更新", tone: "success" };
    } catch (error) {
      if (current()) setModelRead({ error: failureLabel(error, "未能应用权限预设") });
    } finally {
      if (current()) setModelSaving(false);
    }
  });
  const applyPreset = (presetId: string) => run(async () => {
    modelReadVersion.current += 1;
    setModelSaving(true);
    try {
      if (presetUnavailable || modelRead.loading || modelRead.error || modelView === null || !modelView.settings.blank) {
        throw new PlatformBusinessRpcError("control/preset-unavailable");
      }
      const settings = await business.updateSessionPreset(presetId);
      if (!current()) return;
      setModelView({ ...modelView, settings });
      if (sheetOpenRef.current === "preset") {
        popSheet();
      }
      return { message: "会话 Agent 预设已更新", tone: "success" };
    } catch (error) {
      if (current()) setModelRead({ error: failureLabel(error, "未能应用 Agent 预设") });
    } finally {
      if (current()) setModelSaving(false);
    }
  });
  const reloadCatalog = (category: "commands" | "skills") => {
    const commands = category === "commands";
    if (!current() || (commands ? !canListCommands || commandRead.loading : !canListSkills || skillRead.loading)) return;
    const label = commands ? "命令" : "技能";
    const setRead = commands ? setCommandRead : setSkillRead;
    setRead({ loading: true });
    void (commands ? business.listCommands() : business.listSkills()).then(() => {
      if (current()) setRead({});
    }).catch((error: unknown) => {
      if (current()) setRead({ error: failureLabel(error, `暂时无法读取${label}`) });
    });
  };
  useEffect(() => {
    if (catalogSource === "commands" && state.commands === null) reloadCatalog("commands");
    if (catalogSource === "skills" && state.skills === null) reloadCatalog("skills");
  }, [catalogSource, owner, sessionId, canListCommands, canListSkills]);

  const openCommands = (command?: HostCommandSummary, at?: InputTrigger) => {
    commandTrigger.current = at && { at, value: latestDraft.current.text };
    setSelectedCommand(command?.name);
    setCommandError(undefined);
    openSheet("commands");
    if (!command) {
      reloadCatalog("commands");
      reloadCatalog("skills");
    }
  };
  const attachPastedText = (keepText: string, attachmentText: string) => run(async () => {
    speechRef.current?.cancel();
    const limits = DEFAULT_ATTACHMENT_LIMITS;
    const remaining = limits.maxCount - latestDraft.current.attachments.length;
    const picked = createTextAttachment(attachmentText, { limits, maxCount: remaining });
    const created = picked.attachments[0];
    if (!created) return { message: picked.error ?? "未能将粘贴内容转为附件", tone: "warn" };
    const baseDraft = latestDraft.current;
    changeDraft({ ...baseDraft, text: keepText, attachments: [...baseDraft.attachments, created] });
    const uploaded = await uploadDraft(created);
    if (!current()) return;
    return uploaded ? { message: "超长粘贴已自动转为文本附件", tone: "success" } : { message: "已转为文本附件，但上传失败，可重试或移除", tone: "warn" };
  }, "无法将超长粘贴保存为附件");
  const editComposerText = (value: string) => {
    if (action.current) return;
    if (value.length <= DRAFT_LIMIT && value.length > bodyLimit(latestDraft.current)) {
      setNotice("正文和引用合计过长，请缩短正文或移除引用");
      return;
    }
    const decision = evaluateComposerTextChange(latestDraft.current.text, value, {
      limit: DRAFT_LIMIT,
      allowAttachment: allowAttachments,
      remainingAttachments: DEFAULT_ATTACHMENT_LIMITS.maxCount - latestDraft.current.attachments.length,
      maxAttachmentBytes: DEFAULT_ATTACHMENT_LIMITS.maxBytes,
    });
    if (decision.kind === "accept") {
      composerTrigger.onChange(decision.text);
      changeDraft({ ...latestDraft.current, text: decision.text });
      return;
    }
    if (decision.kind === "convert-to-attachment") {
      composerTrigger.onChange(decision.keepText);
      attachPastedText(decision.keepText, decision.attachmentText);
      return;
    }
    if (current()) setNotice(decision.reason);
  };
  const insertSkill = (skill: HostSkillSummary, at?: InputTrigger) => {
    if (!current() || !canWrite || !draftReady || action.current || skill.commandConflict || !isDraftSkillName(skill.name)) return;
    const previous = latestDraft.current;
    const body = at ? replaceTrigger(previous.text, at, "") : previous.text;
    if (composerPrompt(encodeQuotes(body, previous.quotes ?? []), skill.name).length > DRAFT_LIMIT) {
      setNotice("请缩短草稿后再添加技能");
      closeSheet();
      return;
    }
    if (at) composerTrigger.replace(at, "");
    changeDraft({ ...previous, text: body, skill: skill.name });
    if (!at) closeSheet();
  };
  const consumeCommandTrigger = (at: { at: InputTrigger; value: string } | undefined) => {
    if (at && latestDraft.current.text === at.value) changeText(composerTrigger.replace(at.at, ""));
  };
  const executeCompact = (at?: { at: InputTrigger; value: string }) => {
    if (!current() || action.current || commandUnavailable || compactDispatching.current || pendingCompaction || activeTurn) return;
    compactDispatching.current = true;
    setCompactOutcome(undefined);
    const afterSeq = chatForRows?.lastSeq ?? null;
    const request = async () => {
      const commands = business.getSnapshot().commands ?? await business.listCommands();
      if (!current() || !commands.some(item => item.name === "compact" && !item.attachments)) {
        throw new PlatformBusinessRpcError("command/unavailable");
      }
      return business.executeCommand("compact", undefined, { onDispatched: () => consumeCommandTrigger(at) });
    };
    void request().then(async result => {
      if (!current()) return;
      if (!business.getSnapshot().following) {
        await (supportsFollow ? business.followSession(current) : business.refreshHistory(current)).catch(() => undefined);
      }
      if (current()) setCompactOutcome({ status: result.kind === "success" ? "success" : "failed", afterSeq,
        commandId: result.commandId, detail: result.text });
    }).catch((error: unknown) => {
      if (!current() || business.getPendingCompaction()) return;
      setCompactOutcome({ status: "failed", afterSeq, detail: failureLabel(error, "未能执行压缩") });
    }).finally(() => { compactDispatching.current = false; });
  };
  const executeOtherCommand = (command: HostCommandSummary, args?: string) => run(async () => {
    if (commandUnavailable || command.attachments || unconfirmedCommands.has(command.name)) return;
    const at = commandTrigger.current;
    setCommandRunning(true);
    setCommandError(undefined);
    try {
      const result = await business.executeCommand(command.name, args);
      if (!current()) return;
      if (!business.getSnapshot().following) {
        const sync = supportsFollow ? business.followSession(current) : business.refreshHistory(current);
        await sync.catch(() => undefined);
      }
      if (!current()) return;
      if (result.kind === "error") {
        setCommandError({ name: command.name, message: result.text || `/${command.name} 执行失败` });
        return;
      }
      consumeCommandTrigger(at);
      if (sheetOpenRef.current === "commands") {
        closeSheet();
      }
      return result.text || `已执行 /${command.name}`;
    } catch (error) {
      if (!current()) return;
      setCommandError({ name: command.name, message: failureLabel(error, "未能确认命令执行") });
      if (error instanceof PlatformBusinessRpcError && ["operation/unknown", "transport/request-timeout", "authority/unavailable"].includes(error.code)) {
        setUnconfirmedCommands((previous) => new Set([...previous, command.name]));
      }
    } finally {
      if (current()) setCommandRunning(false);
    }
  });
  const executeCommand = (command: HostCommandSummary, args?: string) => {
    if (command.name !== "compact") return executeOtherCommand(command, args);
    if (sheetOpenRef.current === "commands") closeSheet();
    executeCompact(commandTrigger.current);
  };
  const insertReference = (at: InputTrigger, mention: string, directory: boolean) => {
    const insert = directory || /^\s/u.test(draft.text.slice(at.end)) ? mention : `${mention} `;
    if (draft.text.length - (at.end - at.start) + insert.length > bodyLimit(draft)) {
      setNotice("草稿空间不足，未插入引用");
      return;
    }
    changeText(composerTrigger.replace(at, insert, !directory));
  };
  const suggestions = (() => {
    if (!trigger) return undefined;
    if (trigger.mark === "@") return <ComposerSuggestions source="references" onSource={composerTrigger.setSource}
      loading={references.loading} message={references.message} onClose={composerTrigger.dismiss}
      items={references.candidates.map(item => ({ key: `${item.kind}:${item.mention}`, name: item.label,
        description: item.kind === "directory" ? "工作区目录" : item.kind === "session" ? "会话" : "工作区文件",
        onPick: () => insertReference(trigger, item.mention, item.kind === "directory") }))} />;
    const commands = composerTrigger.source === "commands";
    const reading = commands ? commandRead : skillRead;
    const available = commands ? canListCommands : canListSkills;
    const label = commands ? "命令" : "技能";
    const items: ComposerSuggestion[] = commands ? rankInputCandidates((state.commands ?? []).filter(item => trigger.leading || item.hint === undefined), trigger.query)
      .map(item => ({ key: item.name, name: `/${item.name}`, description: item.description,
        disabled: Boolean(commandUnavailable || item.attachments || unconfirmedCommands.has(item.name) ||
          item.name === "compact" && (pendingCompaction || activeTurn || compactCommand?.status === "running")),
        onPick: () => {
          if (item.name === "compact") executeCompact({ at: trigger, value: latestDraft.current.text });
          else openCommands(item, trigger);
        } })) : rankInputCandidates(state.skills ?? [], trigger.query)
      .map(item => ({ key: item.name, name: `/${item.name}`, description: item.description,
        disabled: item.commandConflict, onPick: () => insertSkill(item, trigger) }));
    return <ComposerSuggestions source={composerTrigger.source} onSource={composerTrigger.setSource} items={available ? items : []}
      loading={reading.loading || available && !reading.error && (commands ? state.commands : state.skills) === null}
      message={!available ? `此电脑未提供${label}目录` : reading.error ?? (items.length === 0 && (commands ? state.commands : state.skills) !== null ? `没有匹配的${label}` : undefined)}
      action={reading.error ? { label: "重试", onPress: () => reloadCatalog(composerTrigger.source) } : undefined} onClose={composerTrigger.dismiss} />;
  })();
  const openSessionDetails = () => {
    openSheet("session");
    if (state.chat !== null && state.caps.includes("session/projections")) {
      run(() => business.refreshProjections(), "暂时无法刷新运行统计");
    }
  };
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
  const popSheet = () => {
    Keyboard.dismiss();
    setNotice("");
    if (sheetOpenRef.current === "preview") {
      fileAttempt.current = null;
      setFileStatus(null);
      business.closeFile();
    }
    updateSheetStack((previous) => previous.slice(0, -1));
  };
  const closeSheet = () => {
    Keyboard.dismiss();
    setNotice("");
    if (fileAttempt.current !== null || business.getSnapshot().fileBytes !== null || business.getSnapshot().preview !== null) {
      fileAttempt.current = null;
      setFileStatus(null);
      business.closeFile();
    }
    sheetOpenRef.current = null;
    updateSheetStack(() => []);
  };
  const openPanel = (target: ActivityTab | "timeline") => {
    speechRef.current?.cancel();
    closeSheet();
    if (target === "timeline") setTimelineOpen(true);
    else setActivityTab(target);
  };
  const closeImagePreview = () => {
    imagePreviewAbort.current?.abort();
    imagePreviewAbort.current = null;
    setImagePreview(null);
    setImagePreviewNotice("");
  };
  const canReadSessionAttachment = state.caps.includes(CAP_SESSION_ATTACHMENT);
  const imageThumbnailReader = useMemo(() => {
    if (!owner || !canReadSessionAttachment) return undefined;
    const scopeKey = JSON.stringify([owner.accountId, owner.hostId, owner.bindingId, owner.connectionGeneration, sessionId]);
    return new ThumbnailLoadQueue({
      scopeKey,
      maxConcurrency: 2,
      loader: async (attachmentId, signal) => {
        const loaded = await business.readSessionAttachment(attachmentId, signal);
        return {
          mediaType: loaded.mediaType,
          bytes: loaded.bytes,
          width: loaded.width,
          height: loaded.height,
        };
      },
    });
  }, [business, owner, sessionId, canReadSessionAttachment]);
  useEffect(() => {
    if (!imageThumbnailReader) return;
    imageThumbnailReader.mount();
    return () => imageThumbnailReader.dispose();
  }, [imageThumbnailReader]);
  const openImageAttachment = (attachment: ChatAttachmentView) => {
    if (!current() || !state.caps.includes(CAP_SESSION_ATTACHMENT) || !attachment.attachmentId) return;
    imagePreviewAbort.current?.abort();
    const controller = new AbortController();
    imagePreviewAbort.current = controller;
    setImagePreviewNotice("");
    setImagePreview({ attachment, loading: true });
    void business.readSessionAttachment(attachment.attachmentId, controller.signal).then((loaded) => {
      if (!current() || controller.signal.aborted || imagePreviewAbort.current !== controller) return;
      setImagePreview({
        attachment,
        loading: false,
        file: {
          name: imageFilenameWithExt(attachment.name, loaded.mediaType),
          mediaType: loaded.mediaType,
          bytes: loaded.bytes,
          width: loaded.width,
          height: loaded.height,
        },
      });
    }).catch((error: unknown) => {
      if (!current() || controller.signal.aborted || imagePreviewAbort.current !== controller) return;
      setImagePreview({
        attachment,
        loading: false,
        error: attachmentFailure(error),
      });
    });
  };
  const refresh = () => run(async () => {
    setRefreshing(true);
    try {
      await (supportsFollow ? business.followSession(current) : business.refreshHistory(current));
      if (current()) setRefreshFailed(false);
    } catch (error) {
      if (current()) setRefreshFailed(true);
      throw error;
    }
    finally { if (current()) setRefreshing(false); }
  }, "暂时无法加载会话消息，请重试");
  const stop = () => run(async () => {
    const latest = business.getSnapshot();
    if (AppState.currentState !== "active" || !latest.history || (supportsFollow && !latest.following)
      || !isTurnRunning(latest, sessionId) || latest.chat?.turnBoundary !== boundary
      || (!boundary?.running && latest.chat?.streaming?.attemptId !== state.chat?.streaming?.attemptId)
      || (!supportsFollow && latest.history !== state.history)) {
      return { message: "会话状态已变化，请同步后再确认停止", tone: "warn" };
    }
    await business.stopSession(() => current() && AppState.currentState === "active");
    return "已请求停止";
  }, "未能确认停止请求");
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
    if (selected.length === 0) return picked.error ? { message: picked.error, tone: "warn" } : undefined;
    changeDraft({ ...latestDraft.current, attachments: [...latestDraft.current.attachments, ...selected] });
    closeSheet();
    let failed = 0;
    for (const item of selected) {
      if (!current()) return;
      if (!await uploadDraft(item)) failed += 1;
    }
    if (failed > 0) return { message: [picked.error, `${failed} 个附件上传失败，可重试或移除`].filter(Boolean).join(" · "), tone: "warn" };
    return picked.error ? { message: picked.error, tone: "warn" } : { message: "附件已上传", tone: "success" };
  }, "无法读取手机上的附件");
  const removeAttachment = (localId: string) => run(async () => {
    changeDraft({ ...latestDraft.current, attachments: latestDraft.current.attachments.filter((item) => item.localId !== localId) });
    setUploads((previous) => { const next = { ...previous }; delete next[localId]; return next; });
    await business.abortAttachment(localId);
  }, "附件已从草稿移除，未能确认取消上传");

  const send = (mode: "queue" | "steer" = "queue") => run(async () => {
    if (!canSend) return;
    closeSheet();
    speechRef.current?.cancel();
    setSending(true);
    try {
      const latest = business.getSnapshot();
      if (mode === "steer" && (!latest.following || !isTurnRunning(latest, sessionId) || latest.chat?.turnBoundary !== boundary)) {
        throw new PlatformBusinessRpcError("session/steer-unavailable");
      }
      const value = latestDraft.current;
      const outgoing = composerPrompt(encodeQuotes(value.text, value.quotes ?? []), value.skill);
      if (outgoing.length > DRAFT_LIMIT) return "消息过长，请缩短正文或移除引用";
      await business.sendMessage(buildSendContent(outgoing, value.attachments), mode);
      if (current() && latestDraft.current === value) {
        const empty: Draft = { text: "", attachments: [] };
        revision.current += 1;
        latestDraft.current = empty;
        setDraft(empty);
        mirrorDraft(empty);
        setDraftNotice("");
        setUploads({});
      }
      if (mode === "steer") return "已提交介入请求";
      if (activeTurn) return "已提交排队请求";
    } finally {
      if (current()) setSending(false);
    }
  }, "未收到发送确认。请先刷新会话，确认后再发送");
  const exportConversation = () => {
    const chat = business.getSnapshot().chat;
    if (chat === null) { showToast("没有可导出的消息", "info"); return; }
    const preview = renderConversationMarkdown(chat);
    if (preview.status === "empty") { showToast("没有可导出的消息", "info"); return; }
    if (preview.status !== "ready") { showToast("会话超出导出限制", "warn"); return; }
    const base = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim() || sessionId;
    const name = `${base.slice(0, 80)}.md`;
    closeSheet();
    setExportNotice("");
    setExportPreview({ name, markdown: preview.markdown, bytes: new TextEncoder().encode(preview.markdown) });
  };

  const refreshFiles = () => run(async () => {
    try { await business.loadFiles(); }
    catch (error) { return fileFailure(error, "无法读取交付文件列表").message; }
  });
  const openFile = (selection: FileSelection) => run(async () => {
    fileAttempt.current = selection;
    setFileStatus({ selection });
    pushSheet("preview");
    const { seq, index, mode } = selection;
    try { await business.readFile({ seq, index }, mode); }
    catch (error) {
      if (current() && fileAttempt.current === selection) {
        setFileStatus({ selection, error: fileFailure(error, mode === "download" ? "无法下载此文件" : "无法预览此文件") });
      }
    }
  });
  const selectFile = (seq: number, index: number) => openFile({ seq, index, mode: "preview", fromList: false });

  const openDevPreviewPort = (port: number, path: string) => run(async () => {
    const endpoint = business.getDevPreviewEndpoint();
    if (!endpoint) return "当前连接未开放本地网页预览";
    const opened = await business.openDevPreview(sessionId, port, path);
    if (!current()) {
      void business.closeDevPreview(opened.previewId).catch(() => undefined);
      return;
    }
    let local: Awaited<ReturnType<typeof startNativeDevPreview>>;
    try {
      local = await startNativeDevPreview({
        targetOrigin: endpoint.httpsOrigin,
        expectedSpkiB64: endpoint.expectedSpkiB64,
        previewId: opened.previewId,
        previewToken: opened.token,
        initialPath: opened.initialPath,
      });
    } catch (error) {
      void business.closeDevPreview(opened.previewId).catch(() => undefined);
      throw error;
    }
    if (!current()) {
      void stopNativeDevPreview(local.localSessionId);
      void business.closeDevPreview(opened.previewId).catch(() => undefined);
      return;
    }
    if (devPreviewRef.current) {
      void stopNativeDevPreview(devPreviewRef.current.localSessionId);
      void business.closeDevPreview(devPreviewRef.current.previewId).catch(() => undefined);
    }
    closeSheet();
    setDevPreviewSession({
      previewId: opened.previewId,
      port: opened.port,
      initialPath: opened.initialPath,
      renewAfterMs: opened.renewAfterMs,
      localSessionId: local.localSessionId,
      localOrigin: local.localOrigin,
      bootstrapUrl: local.bootstrapUrl,
    });
  }, "无法打开宿主机本地网页预览");

  const attachPreviewScreenshot = async (
    captured: NativeDevPreviewScreenshotResult,
    context: { port: number; path: string },
  ) => {
    if (!current() || !allowAttachments || !canWrite || !draftReady) {
      showToast("当前会话无法添加图片附件", "warn");
      return;
    }
    const limits = DEFAULT_ATTACHMENT_LIMITS;
    const remaining = limits.maxCount - latestDraft.current.attachments.length;
    if (remaining <= 0) {
      showToast(`每条消息最多可添加 ${limits.maxCount} 个附件`, "warn");
      return;
    }
    const created = await createScreenshotAttachment(
      {
        uri: captured.uri,
        width: captured.width,
        height: captured.height,
        name: `preview-${context.port}-${Date.now()}.jpg`,
      },
      { limits, maxCount: remaining },
    );
    if (!current()) return;
    const draftImage = created.attachments[0];
    if (!draftImage) {
      showToast(created.error ?? "未能处理预览截图", "error");
      return;
    }
    const baseDraft = latestDraft.current;
    const promptUpdate = buildScreenshotDraftPrompt(baseDraft.text, context, bodyLimit(baseDraft));
    changeDraft({
      ...baseDraft,
      text: promptUpdate.text,
      attachments: [...baseDraft.attachments, draftImage],
    });
    const uploaded = await uploadDraft(draftImage);
    if (!current()) return;
    showToast(
      uploaded ? "已附带预览截图，补充修改说明后可发送" : "截图已加入草稿，但上传失败，可重试",
      uploaded ? "success" : "warn",
    );
  };

  const openWorkspaceGitDiff = () => run(async () => {
    const controller = new AbortController();
    const summary = await business.readWorkspaceGitDiffSummary(sessionId, controller.signal);
    if (!current()) return;
    if (summary === null) return "当前会话没有可用的工作区目录";
    if (!summary.isGitRepo) return "当前工作区不是 Git 仓库";
    if (summary.files.length === 0) {
      return `工作区暂无未提交变更${summary.branch ? `（${summary.branch}）` : ""}`;
    }
    closeSheet();
    setDiffModal({
      kind: "workspace",
      eventSeq: 0,
      summary,
      initialIndex: summary.files[0]?.index ?? 0,
      headerSubtitle: summary.branch ? `${summary.branch} · 工作区累计变更` : "工作区累计变更",
    });
  }, "暂时无法读取工作区 Git 变更");

  const openWorkspaceFile = (entry: WorkspaceTreeEntry) => {
    if (!current() || !canReadWorkspaceTree) return;
    if (entry.readable === false) {
      showToast("文件超过只读预览上限（256 KiB）", "warn");
      return;
    }
    workspaceFileAbort.current?.abort();
    const controller = new AbortController();
    workspaceFileAbort.current = controller;
    setWorkspaceFilePreview({ path: entry.path, name: entry.name, loading: true });
    void business
      .readWorkspaceFile(sessionId, entry.path, controller.signal)
      .then((result) => {
        if (controller.signal.aborted || !current()) return;
        const mode = previewMode(result.name, "text") === "markdown" ? "markdown" : "code";
        setWorkspaceFilePreview({
          path: result.path,
          name: result.name,
          loading: false,
          file: { name: result.name, mode, bytes: utf8(result.content) },
        });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || !current()) return;
        const code = error instanceof PlatformBusinessRpcError ? error.code : undefined;
        const message =
          code === "file/binary-unsupported"
            ? "二进制或非 UTF-8 文件不支持源码预览"
            : code === "file/too-large"
              ? "文件超过只读预览上限（256 KiB），未截断显示"
              : code === "file/resource-forbidden"
                ? "路径超出工作区安全边界或为符号链接，已拒绝读取"
                : failureLabel(error, "暂时无法读取此工作区文件");
        setWorkspaceFilePreview({
          path: entry.path,
          name: entry.name,
          loading: false,
          error: { message, retry: code !== "file/binary-unsupported" && code !== "file/too-large" && code !== "file/resource-forbidden" },
        });
      });
  };

  const confirmSendOutboxItem = (item: OfflineOutboxItem) => {
    if (!owner || !platformOutbox || !canWrite || action.current || outboxSendingId !== null || !current()) return;
    const latest = business.getSnapshot();
    if (!platformOutbox.getItems(owner, sessionId).includes(item) || !latest.history || latest.accessLost ||
      (supportsFollow && !latest.following) || !latest.caps.includes("session/send")) return;
    action.current = true;
    setBusy(true);
    setOutboxSendingId(item.id);
    setNotice("");
    void business
      .sendMessage([{ type: "text", text: item.text }], "queue", { clearDraft: false })
      .then(() => {
        if (!current()) return;
        platformOutbox.remove(owner, sessionId, item.id);
        setOutboxUnknownIds((prev) => {
          if (!prev.has(item.id)) return prev;
          const next = new Set(prev);
          next.delete(item.id);
          return next;
        });
        showToast(activeTurn ? "已提交排队请求" : "电脑已接收这条消息", "info");
      })
      .catch((error: unknown) => {
        if (!current()) return;
        const code = error instanceof PlatformBusinessRpcError ? error.code : undefined;
        if (code === "operation/unknown" || code === "transport/request-timeout" || code === "authority/unavailable") {
          setOutboxUnknownIds((prev) => new Set([...prev, item.id]));
          showToast("发送结果未知，请先核对对话历史后再决定是否移除", "warn");
        } else {
          showToast(failureLabel(error, "未能发送离线暂存消息"), "error");
        }
      })
      .finally(() => {
        action.current = false;
        if (current()) {
          setBusy(false);
          setOutboxSendingId(null);
        }
      });
  };

  const showNotice = (value: string, warning = false) => value.length > 0 && <Text accessibilityLiveRegion="polite"
    style={text(fonts.tiny, { color: warning ? colors.warn : colors.textSecondary })}>{value}</Text>;
  const button = (label: string, onPress: () => void, disabled = false) =>
    <ActionButton label={label} variant="secondary" disabled={busy || disabled} onPress={onPress} />;
  const menu = (label: string, next: Sheet, note?: string) => <SheetRow title={label} note={note} onPress={() => pushSheet(next)}
    trailing={<ChevronRightIcon color={colors.textSecondary} />} />;
  const startVoice = () => {
    const speech = speechRef.current;
    if (action.current || !speech) return;
    if (voice.phase === "idle") void speech.start();
    else if (voice.phase === "listening") void speech.stop();
    else speech.cancel();
  };
  const voiceLabel = voice.availability === "unavailable" ? "语音不可用" : voice.phase === "listening" ? "结束录音并识别" :
    voice.phase === "transcribing" ? "取消语音识别" : voice.phase === "starting" ? "取消启动语音输入" : "语音输入";
  const voiceDisabled = busy || !draftReady || voice.availability === "unavailable";

  const cardGroup = { padding: 0, overflow: "hidden", gap: 0 } as const;
  const canUpdateGoal = canLoadGoal && state.caps.includes("session/goal/update") && ownerOnlyReason === undefined;
  const planRef = currentGoal && typeof currentGoal.id === "string" && typeof currentGoal.revision === "number"
    ? { id: currentGoal.id, revision: currentGoal.revision } : null;
  const editingPlan = canUpdateGoal && goalDraft && planRef?.id === goalDraft.id ? goalDraft : null;
  const updatePlan = (ref: { id: string; revision: number }, change: SessionGoalAction) => run(async () => {
    const { goal } = await business.loadGoal();
    if (goal?.id !== ref.id || goal.revision !== ref.revision) {
      throw new PlatformBusinessRpcError("goal/stale-revision");
    }
    await business.updateGoal(change, ref);
    setGoalDraft(null);
    Keyboard.dismiss();
  }, "暂时无法更新计划，请刷新后核对");
  const confirmPlanDeletion = (ref: { id: string; revision: number }) => Alert.alert("删除计划", "确认后会移除当前会话计划。", [
    { text: "取消", style: "cancel" },
    { text: "删除", style: "destructive", onPress: () => updatePlan(ref, { kind: "clear" }) },
  ]);
  const paused = currentGoal?.phase === "paused";
  const resumePlan = paused || currentGoal?.phase === "blocked" || directGoal?.activation === "disarmed";
  const planStatus = paused ? "已暂停" : currentGoal?.phase === "blocked" ? "受阻" : currentGoal?.phase === "complete" ? "已完成"
    : resumePlan ? "待继续" : currentGoal?.phase === "active" ? "进行中" : "";
  const todoCount = todos.length;
  const todosComplete = todos.filter((item) => item.status === "completed").length;
  const currentStep = todos.find(item => item.status === "in_progress")?.content;
  const planTitle = !currentGoal && todoCount > 0 ? "待办" : "计划";
  const todoProgress = todoCount > 0 ? `${todosComplete}/${todoCount}` : undefined;
  const planSummary = currentGoal ? [planStatus, todoProgress].filter(Boolean).join(" · ") :
    todoProgress ? `${todoProgress} 已完成` : "";
  const planEditor = editingPlan && <View style={{ padding: metrics.space.sm, gap: metrics.space.xs }}>
    <TextInput accessibilityLabel="编辑计划" multiline editable={!busy} value={editingPlan.text} maxLength={GOAL_MAX_OBJECTIVE_CHARS}
      onChangeText={(value) => setGoalDraft({ ...editingPlan, text: value })} style={[input, { minHeight: 44, maxHeight: 120 }]} />
    <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: metrics.space.xs }}>
      <ActionButton label="取消" size="sm" disabled={busy} onPress={() => setGoalDraft(null)} />
      <ActionButton label="保存" size="sm" variant="primary" disabled={busy || !editingPlan.text.trim()}
        onPress={() => updatePlan(editingPlan, { kind: "edit", objective: editingPlan.text.trim() })} />
    </View>
  </View>;
  const planControls = canUpdateGoal && planRef && currentGoal && <>
    <ComposerIconButton label="编辑计划" disabled={busy}
      onPress={() => setGoalDraft({ ...planRef, text: currentGoal.objective ?? "" })}><SessionActionIcon kind="edit" /></ComposerIconButton>
    {currentGoal.phase !== "complete" && <ComposerIconButton label={resumePlan ? "继续计划" : "暂停计划"} disabled={busy}
      onPress={() => updatePlan(planRef, { kind: resumePlan ? "resume" : "pause" })}>
      <SessionActionIcon kind={resumePlan ? "resume" : "pause"} />
    </ComposerIconButton>}
    <ComposerIconButton label="删除计划" disabled={busy} onPress={() => confirmPlanDeletion(planRef)}><SessionActionIcon kind="delete" /></ComposerIconButton>
  </>;
  const showPlan = settings.showSessionGoal && (hasPlan || !!timeline);
  const activityButton = (tab: ActivityTab, label: string, count: number | undefined, active: number) => (
    <Pressable accessibilityRole="button" accessibilityLabel={count === undefined ? label : `${label} ${count}，${active} 项运行中`}
      onPress={() => openPanel(tab)} style={({ pressed }) => ({ flex: 1, minWidth: 0, minHeight: 44, flexDirection: "row",
        alignItems: "center", justifyContent: "center", gap: metrics.space.xs, paddingHorizontal: metrics.space.sm,
        borderLeftWidth: tab === "jobs" ? StyleSheet.hairlineWidth : 0, borderColor: colors.hairline,
        backgroundColor: pressed ? colors.bgPill : "transparent" })}>
      {!active && <SessionActionIcon kind={tab === "agents" ? "activity" : "terminal"} />}
      <Text numberOfLines={1} style={text(fonts.small, { weight: "600", color: colors.text, flexShrink: 1 })}>{label}{count === undefined ? "" : ` ${count}${state.activity?.truncated ? "+" : ""}`}</Text>
      {!!active && <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.v2Green })}>{active} 运行中</Text>}
      <ChevronRightIcon color={colors.textSecondary} />
    </Pressable>
  );
  const progress = summary?.progress;
  const percent = progress == null ? null : `${Math.floor(progress * 100)}%`;
  const needsTimelineRefresh = timelineStale || !!timeline?.error;
  const summaryLabel = summary && needsTimelineRefresh ? `待刷新 · ${summary.title}` : summary?.title;
  const progressCard = (direction: "column" | "row", plan: boolean, activity: boolean, fill = false) => (plan || activity) ? <Card style={{ ...cardGroup, borderWidth: 0, backgroundColor: colors.v2Soft, ...(fill ? { flex: 1 } : null), flexDirection: direction }}>
    {plan && (summary ? <Pressable accessibilityRole="button" accessibilityLabel={["查看时间线", summaryLabel, percent].filter(Boolean).join("，")}
      onPress={() => openPanel("timeline")} style={({ pressed }) => ({ ...(direction === "row" && { flex: 1 }), minWidth: 0, minHeight: 52,
        paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.sm, gap: metrics.space.xs, backgroundColor: pressed ? colors.bgPill : "transparent" })}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
        <ClockIcon size={16} color={colors.replyActionInk} />
        <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>时间线</Text>
        <Text numberOfLines={2} style={text(fonts.small, { flex: 1, minWidth: 0, color: needsTimelineRefresh ? colors.warn : colors.textSecondary })}>{summaryLabel}</Text>
        {percent && <Text style={text(fonts.small, { color: colors.replyActionInk, weight: "600" })}>{percent}</Text>}
        <ChevronRightIcon color={colors.textSecondary} />
      </View>
      {progress != null && <View style={{ height: 5, backgroundColor: colors.border, borderRadius: 3 }}>
        <View style={{ height: 5, width: `${progress * 100}%`, borderRadius: 3, backgroundColor: colors.replyActionInk }} />
      </View>}
    </Pressable> : <Pressable accessibilityRole="button" onPress={() => openSheet("plan")}
      style={({ pressed }) => ({ ...(direction === "row" && { flex: 1 }), minWidth: 0, minHeight: 44, flexDirection: "row", alignItems: "center",
        gap: metrics.space.sm, paddingHorizontal: metrics.space.md, backgroundColor: pressed ? colors.bgPill : "transparent" })}>
      <SessionActionIcon kind="goal" />
      <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>{planTitle}</Text>
      <Text numberOfLines={1} style={text(fonts.tiny, { color: paused ? colors.warn : colors.textSecondary, flex: 1, textAlign: "right" })}>
        {[planSummary, !resumePlan && currentGoal?.phase !== "complete" && currentStep].filter(Boolean).join(" · ")}
      </Text>
      <ChevronRightIcon color={colors.textSecondary} />
      {todoCount > 0 && <View style={{ position: "absolute", left: metrics.space.md, right: metrics.space.md, bottom: 1 }}>
        <TodoMeter completed={todosComplete} total={todoCount} />
      </View>}
    </Pressable>)}
    {activity && <View style={{ flexDirection: "row", ...(direction === "row" && { flex: 1.35 }), borderColor: colors.hairline,
      borderTopWidth: plan && direction === "column" ? StyleSheet.hairlineWidth : 0, borderLeftWidth: plan && direction === "row" ? StyleSheet.hairlineWidth : 0 }}>
      {activityButton("agents", "子代理", state.activity?.subagents.length, runningAgents)}
      {activityButton("jobs", "后台任务", state.activity?.jobs.length, runningJobs)}
    </View>}
  </Card> : null;
  const sessionPanels = (showPlan || showActivities) ? <View style={{ marginHorizontal: metrics.space.lg, marginTop: metrics.space.xs }}>
    {progressCard("column", showPlan, showActivities)}
  </View> : null;
  const landscapePlan = showPlan;
  const landscapeActivity = showActivities && liveActivity;
  const landscapeProgress = landscapePlan || landscapeActivity;
  const progressRecall = [landscapePlan ? (timeline ? "时间线" : planTitle) : "", landscapeActivity ? "会话活动" : ""].filter(Boolean).join(" · ");
  const landscapePanels = frame.landscape && !keyboardOpen && landscapeProgress && !landscapeProgressCollapsed ? <View style={{ marginHorizontal: metrics.space.lg, marginTop: metrics.space.xs, flexDirection: "row", alignItems: "center" }}>
    {progressCard(landscapePlan && landscapeActivity && frame.twoColumns && fonts.small * fontScale <= 18 ? "row" : "column", landscapePlan, landscapeActivity, true)}
    <ComposerIconButton label="收起计划和活动" onPress={() => setLandscapeProgressCollapsed(true)}>
      <View style={{ transform: [{ rotate: "180deg" }] }}><ChevronDownIcon size={14} color={colors.textSecondary} /></View>
    </ComposerIconButton>
  </View> : null;
  const updateQueue = async (itemId: string, change: Parameters<PlatformBusinessStore["updateQueue"]>[1]) => {
    try {
      const latest = business.getSnapshot();
      if (change.kind === "steer" && (!latest.following || !isTurnRunning(latest, sessionId) || latest.chat?.turnBoundary !== boundary)) {
        throw new PlatformBusinessRpcError("session/steer-unavailable");
      }
      const expected = queue?.status === "ready" && queue.items.find(item => item.id === itemId);
      if (!expected) throw new PlatformBusinessRpcError("session/queue-item-not-found");
      await business.updateQueue(itemId, change, expected);
    } catch (error) {
      // Both refusals mean this row is stale (already steered, claimed or
      // removed): re-read the inbox so it can no longer be acted on.
      const code = error instanceof PlatformBusinessRpcError ? error.code : undefined;
      if (code === "session/queue-item-not-found" || code === "session/steer-unavailable") {
        await business.refreshProjections().catch(() => undefined);
      }
      throw error;
    }
    if (!business.getSnapshot().following) {
      try { await business.refreshProjections(); }
      catch { if (current()) setNotice("操作已确认，暂时无法刷新队列"); }
    }
  };
  const deleteQueued = (item: QueuedMessageView) => Alert.alert("删除待发送消息", quotePreview(item.text).slice(0, 200), [
    { text: "取消", style: "cancel" },
    { text: "删除", style: "destructive", onPress: () => run(() => updateQueue(item.id, { kind: "remove" }), "未能确认删除，请重新同步会话后核对") },
  ]);
  const queueContent = queue?.status === "ready" && queue.items.length > 0 ? <SessionQueueDock
    keyboardOpen={keyboardOpen && settings.showSessionSendQueue} short={frame.landscape}
    attached={settings.showSessionSendQueue} items={queue.items} busy={busy} running={activeTurn} canUpdate={synchronized && state.caps.includes(CAP_SESSION_QUEUE)} canSteer={activeTurn && state.following}
    onSave={(id, value, done) => run(async () => {
      await updateQueue(id, { kind: "edit", content: [{ type: "text", text: value }] });
      done();
      Keyboard.dismiss();
    }, "未能确认队列消息保存，请重新同步会话后核对")}
    onDelete={deleteQueued} onSendNow={(id) => run(async () => {
      await updateQueue(id, { kind: "steer" });
      return "已提交介入请求";
    }, "未能确认介入，请重新同步会话后核对")} /> : null;
  const queueDock = settings.showSessionSendQueue ? queueContent : null;
  const planInDetails = (!settings.showSessionGoal || !!timeline) && (hasPlan || canLoadGoal);
  const queueInDetails = !settings.showSessionSendQueue && state.caps.includes("session/projections");
  const activitiesInDetails = !settings.showSessionActivities && canReadActivities;
  let sheetBody: ReactNode = null;
  switch (sheet) {
    case "session":
      sheetBody = <>
        {state.chat?.metrics && <SessionStatistics value={state.chat.metrics} />}
        {button(supportsFollow ? state.following ? "重新同步会话" : "接收会话更新" : "刷新会话历史", refresh)}
        {(state.caps.includes("file") || canForgeReview || canUseTerminal || canDevPreview || canReadWorkspaceGitDiff || canReadWorkspaceTree || canReadModel || hasMoreActions || canReadTeam || timeline || (canReadTimeline && timelineStale) || planInDetails || queueInDetails || activitiesInDetails) && (
          <Card style={cardGroup}>
            {canUseTerminal && (
              <SheetRow
                title="终端"
                note="连接当前会话工作目录的 DSH 交互式终端"
                onPress={() => {
                  closeSheet();
                  Keyboard.dismiss();
                  setTerminalOpen(true);
                }}
                trailing={<ChevronRightIcon color={colors.textSecondary} />}
              />
            )}
            {canForgeReview && (
              <SheetRow
                title="变更请求（PR / MR）"
                note={sessionForgeBindings.length > 0 ? `已关联 ${sessionForgeBindings.length} 个` : "关联已有 PR / MR"}
                onPress={() => {
                  closeSheet();
                  business.forgeReview?.ensureLoaded();
                  setForgeSheetOpen(true);
                }}
                trailing={<ChevronRightIcon color={colors.textSecondary} />}
              />
            )}
            {canDevPreview && (
              <SheetRow
                title="本地网页预览"
                note="经 Tailnet 预览宿主机开发服务并截屏回传"
                onPress={() => pushSheet("dev-preview")}
                trailing={<ChevronRightIcon color={colors.textSecondary} />}
              />
            )}
            {canReadWorkspaceGitDiff && (
              <SheetRow
                title="工作区变更（Git Diff）"
                note="查看当前工作区累计改动"
                onPress={openWorkspaceGitDiff}
                trailing={<ChevronRightIcon color={colors.textSecondary} />}
              />
            )}
            {canReadWorkspaceTree && (
              <SheetRow
                title="工作区文件"
                note="只读浏览源码目录"
                onPress={() => pushSheet("workspace-tree")}
                trailing={<ChevronRightIcon color={colors.textSecondary} />}
              />
            )}
            {state.caps.includes("file") && <SheetRow title="交付文件" trailing={<ChevronRightIcon color={colors.textSecondary} />} onPress={() => {
              pushSheet("files");
              if (business.getSnapshot().files === null) refreshFiles();
            }} />}
            {canReadTimeline && timelineStale && !timeline && <SheetRow title="时间线" note="读取失败，点按重试" onPress={() => run(async () => {
              await business.refreshTimeline();
            }, "暂时无法读取时间线")} />}
            {timeline && (!showPlan || frame.landscape) && <SheetRow title="时间线" note={summaryLabel ?? ""} onPress={() => openPanel("timeline")}
              trailing={<ChevronRightIcon color={colors.textSecondary} />} />}
            {(planInDetails || (!timeline && frame.landscape && showPlan)) && menu(planTitle, "plan", planSummary || undefined)}
            {queueInDetails && menu("发送队列", "queue", queue && queueStripSummary(queue, 0, { online: true, supported: true }))}
            {(activitiesInDetails || (frame.landscape && showActivities)) && <SheetRow title="子代理与后台任务" onPress={() => openPanel("agents")}
              trailing={<ChevronRightIcon color={colors.textSecondary} />} />}
            {canReadModel && <SheetRow
              title="权限预设"
              note={permissionOptionLabel(currentPermission, permissionOptions)}
              icon={<PermissionPresetIcon id={currentPermission} size={18} color={permissionHighRisk ? colors.danger : colors.textSecondary} />}
              onPress={() => openPermission(true)}
              trailing={<ChevronRightIcon color={colors.textSecondary} />}
            />}
            {canReadTeam && (teamRead.error ? <SheetRow title="Agent Team" note={teamRead.error} onPress={() => run(async () => {
              setTeamRead({ loading: true });
              try {
                await business.loadTeam();
                if (current()) setTeamRead({});
              } catch (error) {
                if (current()) setTeamRead({ error: failureLabel(error, "读取失败，点按重试") });
                throw error;
              }
            }, "暂时无法读取 Agent Team 状态")} /> : <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md, padding: metrics.space.md }}>
              <View style={{ flex: 1 }}>
                <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>Agent Team</Text>
                <Text style={muted}>{teamRead.loading ? "读取中…" : "使用共享任务板协作，关闭后保留任务和子代理"}</Text>
              </View>
              {team && !teamRead.loading && <Switch accessibilityLabel="Agent Team" value={team.enabled}
                disabled={busy || !state.caps.includes("session/team/update")} onValueChange={enabled => run(async () => {
                  try {
                    const updated = await business.setTeamEnabled(enabled);
                    if (current()) setTeamRead({});
                    if (updated.enabled !== enabled) {
                      return `宿主当前仍为${updated.enabled ? "已开启" : "已关闭"}，未与请求一致，请核对宿主状态后重试`;
                    }
                    return undefined;
                  } catch (error) {
                    let readbackEnabled: boolean | undefined;
                    if (current()) {
                      try {
                        const readback = await business.loadTeam();
                        readbackEnabled = readback.enabled;
                        if (current()) setTeamRead({});
                      } catch (readbackError) {
                        if (current()) setTeamRead({ error: failureLabel(readbackError, "读取失败，点按重试") });
                      }
                    }
                    if (readbackEnabled === enabled) {
                      return teamFailureLabel(error, "操作报错，但回读显示宿主状态已变更，未能确认持久化结果", readbackEnabled);
                    }
                    return teamFailureLabel(error, "未能确认 Agent Team 设置结果，请刷新核对", readbackEnabled);
                  }
                }, "设置结果未确认，请重新核对")} />}
            </View>)}
            {canReadModel && <SheetRow
              title="Agent 预设"
              note={presetOptionLabel(currentPreset, presetOptions)}
              icon={<SparkIcon size={16} color={colors.textSecondary} />}
              onPress={() => openPreset(true)}
              trailing={<ChevronRightIcon color={colors.textSecondary} />}
            />}
            {!canWrite && canReadModel && <SheetRow title="模型与思考强度" onPress={openModel} trailing={<ChevronRightIcon color={colors.textSecondary} />} />}
            {hasMoreActions && menu("更多操作", "more")}
          </Card>
        )}
      </>;
      break;
    case "more":
      sheetBody = <Card style={cardGroup}>
        {!canWrite && (canListCommands || canListSkills) && <SheetRow title="命令与技能" onPress={() => openCommands()} trailing={<ChevronRightIcon color={colors.textSecondary} />} />}
        {state.caps.includes("plugin/interactions/v1") && menu("插件交互", "plugins")}
        {state.chat !== null && <SheetRow title="导出会话（预览与保存）" onPress={exportConversation} trailing={<ChevronRightIcon color={colors.textSecondary} />} />}
      </Card>;
      break;
    case "plan":
      sheetBody = <>
        {currentGoal && <Card>
          {planStatus ? <View style={{ alignSelf: "flex-start" }}><Badge label={planStatus}
            tone={resumePlan ? "warn" : currentGoal.phase === "active" ? "running" : "idle"} /></View> : null}
          {currentGoal.objective ? <Text selectable style={text(fonts.body, { color: colors.text })}>{currentGoal.objective}</Text> : null}
          {currentGoal.blockedReason && <Text style={text(fonts.small, { color: colors.warn })}>{currentGoal.blockedReason.message}</Text>}
          {editingPlan ? planEditor : planControls && <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end" }}>
            {planControls}
          </View>}
        </Card>}
        <SessionProgressStrip todos={todos} />
        {state.caps.includes("session/goal/get") && <ActionButton label="刷新计划" size="sm" disabled={busy}
          onPress={() => run(async () => { await business.loadGoal(); }, "暂时无法刷新计划")} />}
        {!hasPlan && <Text style={muted}>暂无计划</Text>}
      </>;
      break;
    case "queue":
      sheetBody = <>
        {queueContent ?? <Text style={muted}>{queue?.status === "ready" ? "发送队列为空" : "暂时无法读取发送队列"}</Text>}
        {state.chat !== null && <ActionButton label="刷新发送队列" size="sm" disabled={busy}
          onPress={() => run(() => business.refreshProjections(), "暂时无法刷新发送队列")} />}
      </>;
      break;
    case "send-options":
      sheetBody = <Card style={cardGroup}>
        {activeTurn && state.following && canSend ? <>
          <SheetRow title="排队发送" icon={<QueueIcon color={colors.text} />} note="当前回合结束后处理" onPress={() => send()} />
          <SheetRow title="立即介入" icon={<InterveneIcon color={colors.replyActionInk} />} note="向正在运行的回合追加指示" onPress={() => send("steer")} />
        </> : <Text style={muted}>会话状态已变化，请返回输入区核对后发送。</Text>}
      </Card>;
      break;
    case "plugins":
      sheetBody = <>
        {button("刷新插件交互", () => run(async () => { const cards = await business.listPluginInteractions(); return `插件卡片 ${cards.length}`; }))}
        {state.pluginViews?.length === 0 && <Text style={muted}>当前没有插件交互卡片</Text>}
        {state.pluginViews?.map((view) => <Card key={view.viewId}>
          <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>{view.title}</Text>
          {view.text ? <Text style={muted}>{view.text}</Text> : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
            {view.actions.map((item) => <ActionButton key={item.actionId} size="sm" variant="secondary" label={item.label} disabled={busy || !draftReady}
              onPress={() => run(async () => {
                const version = revision.current;
                const value = await business.invokePluginInteraction(view, item.actionId);
                if (!current()) return;
                if (value.status === "unknown") return { message: "插件结果未知，请勿重复提交", tone: "warn" };
                const insert = value.effects.flatMap((effect) => effect.type === "insert" ? [effect.text] : []).join("");
                if (insert) {
                  if (revision.current !== version || AppState.currentState !== "active") return "插件操作已完成，未改写当前草稿";
                  if (latestDraft.current.text.length + insert.length > bodyLimit(latestDraft.current)) return "插件返回的文字超出草稿长度限制，原输入已保留";
                  changeText(latestDraft.current.text + insert);
                }
                return "插件操作已完成";
              })} />)}
            <ActionButton label="关闭卡片" size="sm" disabled={busy}
              onPress={() => run(async () => { await business.cancelPluginInteraction(view); return "已关闭插件卡片"; })} />
          </View>
        </Card>)}
      </>;
      break;
    case "fork":
      sheetBody = forkPoint && <Card>
        <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>
          {forkPoint.turn === undefined ? "此轮回复" : `第 ${forkPoint.turn} 轮`}
        </Text>
        <Text style={muted}>{state.mode === "shared" ?
          "新建一个私有会话，复制截至此轮结束的历史。复制的历史会保留在新会话中。" : "新建会话并复制截至此轮结束的历史。"}</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
          <ActionButton label="取消" size="sm" disabled={busy} onPress={closeSheet} />
          <ActionButton label="确认分叉" size="sm" variant="primary" disabled={busy || !state.canFork || forkNotice !== ""}
            onPress={() => run(async () => {
              let forkCreated = false;
              try {
                const id = await business.forkSession(sessionId, "chat", forkPoint.atSeq);
                forkCreated = true;
                if (!current()) return;
                await business.listSessions();
                if (current()) await business.openHistory(id);
              } catch (error) {
                if (!current()) return;
                const code = error instanceof PlatformBusinessRpcError ? error.code : undefined;
                if (forkCreated || code === "operation/unknown" || code === "transport/request-timeout") {
                  setForkNotice(forkCreated ? "分叉已创建，暂时无法打开。请在会话列表中查找。" : "请先刷新会话列表核对分叉结果。");
                  return;
                }
                throw error;
              }
            }, "未能确认分叉结果，请刷新会话列表核对")} />
        </View>
        {showNotice(forkNotice, true)}
      </Card>;
      break;
    case "files":
      sheetBody = <>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: metrics.space.sm }}>
          <Text style={muted}>{state.files ? `共 ${state.files.length} 个交付文件` : "点击加载交付文件"}</Text>
          <ActionButton label={state.files === null ? "加载列表" : "刷新"} size="sm" disabled={busy} onPress={refreshFiles} />
        </View>
        <Text style={muted}>按会话交付记录读取电脑上的当前版本。文件可能已变更或移除。</Text>
        {state.filesTruncated && <Text style={text(fonts.tiny, { color: colors.warn })}>仅列出部分交付文件</Text>}
        {state.files?.length === 0 && !state.filesTruncated && <Text style={muted}>没有交付文件</Text>}
        {state.files?.map(({ seq, index, name, inWorkspace, kind, absent }) => {
          const action = deliverablePreviewAction(name, kind, state.caps);
          const office = previewMode(name, kind) === "office";
          return <Card key={`${seq}:${index}`}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
              <FileTypeBadge name={name} size={36} />
              <Text selectable style={text(fonts.small, { color: colors.text, weight: "600", flex: 1 })}>{name}</Text>
            </View>
            {(inWorkspace === true || state.mode === "exclusive") && absent !== true ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
              {action && <ActionButton label={office ? "PDF 预览" : "预览"} size="sm" variant="primary" disabled={busy}
                onPress={() => openFile({ seq, index, mode: "preview", fromList: true })} />}
              <ActionButton label="下载" size="sm" disabled={busy}
                onPress={() => openFile({ seq, index, mode: "download", fromList: true })} />
            </View> : <Text style={text(fonts.tiny, { color: colors.warn })}>
              {absent === true ? "源文件暂不可用" : "无法确认源文件位于此会话的工作区内"}
            </Text>}
          </Card>;
        })}
      </>;
      break;
    case "tool": {
      const latest = state.chat?.items.find((item) => item.kind === "tool" && item.id === tool?.id);
      const detail = latest?.kind === "tool" ? latest : tool;
      sheetBody = detail && <ToolCallDetail item={detail} />;
      break;
    }
    case "reasoning":
      sheetBody = <Card>
        <Text selectable style={text(fonts.small, { color: colors.textSecondary, lineHeight: Math.round(fonts.small * 1.45) })}>{reasoning}</Text>
      </Card>;
      break;
    case "workspace-tree":
      sheetBody = canReadWorkspaceTree ? (
        <WorkspaceTreeSheet
          business={business}
          sessionId={sessionId}
          busy={busy}
          onOpenFile={openWorkspaceFile}
        />
      ) : (
        <Text style={muted}>此电脑未提供工作区文件只读浏览</Text>
      );
      break;
    case "dev-preview":
      sheetBody = canDevPreview ? (
        <DevPreviewSheet
          business={business}
          sessionId={sessionId}
          busy={busy}
          onOpenPreview={openDevPreviewPort}
        />
      ) : (
        <Text style={muted}>此电脑未开放宿主机本地网页预览</Text>
      );
      break;
    case "attachments":
      sheetBody = !allowAttachments ? <Text style={muted}>此电脑未开放附件</Text> : busy || !draftReady ?
        <Text accessibilityLiveRegion="polite" style={muted}>{busy ? "正在处理当前操作…" : "正在恢复会话草稿…"}</Text> : <Card style={cardGroup}>
          <Text style={muted}>上传完成后仍需发送。提交后无法撤回，送达也无法证明模型已读取。</Text>
          <SheetRow title="拍照" icon={<CameraIcon color={colors.text} />} onPress={() => addAttachments(pickFromCamera)} />
          <SheetRow title="从相册选择" icon={<GalleryIcon color={colors.text} />} onPress={() => addAttachments(pickFromLibrary)} />
          <SheetRow title="选择文件" icon={<FileIcon color={colors.text} />} onPress={() => addAttachments(pickFromFiles)} />
        </Card>;
      break;
  }

  const initialLoading = state.history === null && (refreshing || state.historyStatus === "loading");
  const syncStatus = refreshing || initialLoading ? "syncing" : refreshFailed && !synchronized ? "failed" : state.history === null ?
    state.historyStatus === "failed" ? "failed" : "unloaded" : synchronized ? null : "disconnected";
  useEffect(() => {
    if (!syncStatus) { setRefreshFailed(false); setConnectionDetails(false); }
  }, [syncStatus]);
  const olderLoading = loadingOlder || state.chat?.loadingHistory === true;
  const turnAnchors = useMemo(() => extractTurnAnchors(rows, pendingCount > 0), [rows, pendingCount]);
  const turnAnchorsRef = useRef(turnAnchors);
  turnAnchorsRef.current = turnAnchors;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 20 });
  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: Array<{ index?: number | null | undefined }> }) => {
    const indices = viewableItems.map((entry) => entry.index).filter((value): value is number => typeof value === "number");
    if (reader && scrolled.current) {
      const anchor = indices.map(index => rowsRef.current[index]).find(row => row?.kind === "item" &&
        (row.item.kind === "user" || row.item.kind === "assistant"));
      if (anchor) reader.anchor = anchor.key;
    }
    const next = activeTurnIndexFromVisibleRows(turnAnchorsRef.current, indices);
    setActiveTurnIndex((prev) => (prev === next ? prev : next));
  });
  useEffect(() => {
    if (turnAnchors.length === 0) {
      setActiveTurnIndex(-1);
    } else if (activeTurnIndex < 0 || activeTurnIndex >= turnAnchors.length) {
      setActiveTurnIndex(turnAnchors.length - 1);
    }
  }, [activeTurnIndex, turnAnchors.length]);
  useEffect(() => {
    const target = awayFromLatest ? 1 : 0;
    if (reduceMotion) {
      jumpAnim.setValue(target);
      return;
    }
    Animated.timing(jumpAnim, {
      toValue: target,
      duration: awayFromLatest ? 180 : 140,
      easing: awayFromLatest ? Easing.out(Easing.cubic) : Easing.in(Easing.cubic),
      useNativeDriver: true,
      isInteraction: false,
    }).start();
  }, [awayFromLatest, jumpAnim, reduceMotion]);
  const scrollToTurn = (anchor: TurnAnchor) => {
    scrolled.current = true;
    cancelTurnRetry();
    Keyboard.dismiss();
    const listRows = rowsRef.current;
    const index = listRows.findIndex((row) => row.key === anchor.rowKey);
    const targetIndex = index >= 0 ? index : anchor.rowIndex;
    if (targetIndex < 0 || targetIndex >= listRows.length) return;
    setFocus(previous => ({ key: `turn:${anchor.rowKey}`, pulse: previous.pulse + 1 }));
    transcriptRef.current?.scrollToIndex({
      index: targetIndex,
      animated: !reduceMotion,
      viewPosition: 0.75,
    });
  };
  const jumpToLatest = () => {
    scrolled.current = true;
    cancelTurnRetry();
    Keyboard.dismiss();
    const target = pendingHere.findLast(item => item.answerable);
    const layout = pendingLayout.current;
    const key = target ? `${target.kind}:${target.pendingId}` : "";
    const top = layout.tops.get(key);
    const offset = target && top !== undefined ? cardOffset(layout.height, top, layout.viewport) : 0;
    if (target) setFocus(previous => ({ key, pulse: previous.pulse + 1 }));
    haptic("selection");
    transcriptRef.current?.scrollToOffset({ offset, animated: !reduceMotion });
  };
  const settledCompact = compactOutcome && chatForRows ? findCompactionCommand(chatForRows.items, compactOutcome.afterSeq, compactOutcome.commandId) : undefined;
  const compactDisplay = compactOutcome && settledCompact?.status !== "success" && settledCompact?.status !== "error" ? compactOutcome : undefined;
  const compactMarker = pendingCompaction && !compactCommand ? <CompactionStatusRow status={pendingCompaction.status} /> :
    !pendingCompaction && compactDisplay ? <CompactionStatusRow status={compactDisplay.status} detail={compactDisplay.detail} /> : undefined;
  const pendingHeader = pendingHere.length > 0 || compactMarker || result ? <View style={{ gap: metrics.space.sm }}
    onLayout={({ nativeEvent }) => { pendingLayout.current.height = nativeEvent.layout.height; }}>
    {result && <ResultLine label={result} />}
    {compactMarker}
    {pendingHere.map((item) => <View key={`${item.kind}:${item.pendingId}`} onLayout={({ nativeEvent }) => { pendingLayout.current.tops.set(`${item.kind}:${item.pendingId}`, nativeEvent.layout.y); }}
      style={pendingMatches(item, state.pendingFocus) ? {
      borderWidth: 1, borderColor: colors.warn, borderRadius: metrics.radius.card, padding: metrics.space.xs,
    } : undefined}>
      <SessionPendingCard item={item} business={business} sessionId={sessionId} run={runDecision(item)}
        pendingApproval={pendingApproval} setPendingApproval={next => setPendingApproval(previous => next ?? (previous === item ? null : previous))} canRejectWithReason={canWrite} />
      {focus.key === `${item.kind}:${item.pendingId}` && <CardFocus pulse={focus.pulse} />}
    </View>)}
  </View> : undefined;
  const jumpScale = jumpAnim.interpolate({ inputRange: [0, 1], outputRange: [0.85, 1] });
  const jumpTranslateY = jumpAnim.interpolate({ inputRange: [0, 1], outputRange: [10, 0] });
  const floatingJumpButton = (
    <Animated.View
      pointerEvents={awayFromLatest ? "auto" : "none"}
      style={{
        position: "absolute",
        right: 16,
        bottom: 12,
        opacity: jumpAnim,
        transform: [{ scale: jumpScale }, { translateY: jumpTranslateY }],
      }}
    >
      {pendingCount > 0 ? (
        <Pill
          onPress={jumpToLatest}
          accessibilityLabel={`定位到${pendingCount}项待处理`}
          style={{
            minHeight: 44,
            borderRadius: 22,
            borderColor: colors.warn,
            backgroundColor: colors.bgElevated,
            elevation: 5,
            shadowColor: "#000000",
            shadowOpacity: 0.22,
            shadowRadius: 8,
            shadowOffset: { width: 0, height: 3 },
          }}
        >
          <ChevronDownIcon size={13} color={colors.warn} />
          <Text style={text(fonts.small, { color: colors.warn, weight: "600" })}>{`待处理 · ${pendingCount}`}</Text>
        </Pill>
      ) : edge.unread ? <Pill onPress={jumpToLatest} accessibilityLabel="有新内容，回到最新"
        style={{ minHeight: 44, backgroundColor: colors.bgElevated, elevation: 4 }}>
        <Text style={text(fonts.small, { color: colors.text })}>有新内容</Text><ChevronDownIcon color={colors.text} />
      </Pill> : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="回到最新"
          onPress={jumpToLatest}
          style={({ pressed }) => ({
            width: 44,
            height: 44,
            borderRadius: 22,
            alignItems: "center",
            justifyContent: "center",
            borderWidth: 1,
            borderColor: colors.borderStrong,
            backgroundColor: pressed ? colors.bgRow : colors.bgElevated,
            elevation: 5,
            shadowColor: "#000000",
            shadowOpacity: 0.22,
            shadowRadius: 8,
            shadowOffset: { width: 0, height: 3 },
          })}
        >
          <ChevronDownIcon size={15} color={colors.text} />
        </Pressable>
      )}
    </Animated.View>
  );
  const avatarStatus = sessionAvatarFromChat({
    connection: syncStatus ? syncStatus === "syncing" ? "connecting" : "disconnected" : supportsFollow ? "live" : "history",
    chat: state.chat,
    history: state.history,
    recentTurn: state.recentTurns.find((event) => event.sessionId === sessionId),
    running: activeTurn,
    pendingApproval: approvalCount > 0,
    pendingQuestion: questionCount > 0,
  });
  const taskLabel = initialLoading ? "正在同步消息" : avatarStatus === "approval" || avatarStatus === "question" ?
    [approvalCount ? `${approvalCount} 项待审批` : "", questionCount ? `${questionCount} 项待回答` : ""].filter(Boolean).join(" · ") :
    avatarStatus === "disconnected" && activeTurn ? "更新已断开 · 上次同步时仍在运行" : SESSION_AVATAR_LABELS[avatarStatus];
  const currentModel = modelView?.settings.model;
  const currentModelOption = modelView?.catalog?.models.find((model) => model.provider === currentModel?.provider && model.model === currentModel.model);
  const showStop = activeTurn && synchronized && state.caps.includes("session/stop");
  const headerText = <>
    <Text accessibilityRole="header" numberOfLines={1} style={text(fonts.header, { color: colors.text, weight: "600" })}>{title}</Text>
    <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", flexWrap: "wrap", columnGap: metrics.space.xs }}>
      <Text numberOfLines={1} style={[muted, { flexShrink: 1 }]}>{sessionContext}</Text>
      {!syncStatus && <Text style={text(fonts.tiny, { color: avatarStatus === "approval" ? colors.warn : activeTurn ? colors.online : colors.textSecondary })}>{`· ${taskLabel}`}</Text>}
    </View>
  </>;

  const landscapeDetail = frame.landscape && sheet !== null && isLandscapeDetailSheet(sheet);
  const detailOpen = frame.wide && landscapeDetail;
  const compactHeader = frame.landscape && (landscapeHeaderCollapsed || keyboardOpen);
  const showProgressRecall = frame.landscape && landscapeProgress && landscapeProgressCollapsed && !keyboardOpen;
  const titleBlock = compactHeader
    ? <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
      <Text accessibilityRole="header" numberOfLines={1} style={text(fonts.header, { color: colors.text, weight: "600", flexShrink: 1 })}>{title}</Text>
      <Text accessibilityLiveRegion="polite" numberOfLines={1} style={text(fonts.tiny, {
        color: avatarStatus === "approval" ? colors.warn : colors.textSecondary, maxWidth: "45%", flexShrink: 1,
      })}>{taskLabel}</Text>
    </View>
    : headerText;
  const edges = screenEdges(insets);
  const headerPadding = compactHeader ? 2 : metrics.space.xs;
  const quietLandscapeHeader = frame.landscape && compactHeader;
  const landscapeSide = frame.landscape ? landscapeSymmetricPadding(insets) : { paddingLeft: 0, paddingRight: 0 };
  return <View style={{ flex: 1, backgroundColor: colors.bg, ...(!frame.landscape && edges) }}>
    <View style={{ paddingLeft: metrics.space.sm + landscapeSide.paddingLeft,
      paddingRight: metrics.space.sm + landscapeSide.paddingRight,
      paddingTop: headerPadding + (frame.landscape ? edges.paddingTop : 0), paddingBottom: headerPadding,
      flexDirection: "row", alignItems: "center", gap: metrics.space.xs,
      // Same surface as the status bar and canvas, so the system bar and title bar read as one band.
      backgroundColor: colors.bg,
      borderBottomWidth: quietLandscapeHeader ? 0 : StyleSheet.hairlineWidth, borderBottomColor: colors.border }}>
      <TopBarBackButton label="返回会话列表" onPress={() => { speechRef.current?.cancel(); Keyboard.dismiss(); onBack(); }} />
      {compactHeader ? null : <SessionAvatar status={avatarStatus} motion={{
        composing, idle: avatarStatus === "idle" || avatarStatus === "completed",
        thinking: avatarStatus === "thinking",
        completedTurnId: state.following ? liveSessionAvatarCompletion(state.chat) : null,
      }} />}
      {pendingCount > 0 && state.following ? <Pressable accessibilityRole="button"
        accessibilityLabel={`${title}，${sessionContext}，查看待处理事项，${taskLabel}`} onPress={jumpToLatest}
        style={({ pressed }) => ({ flex: 1, minWidth: 0, minHeight: 44, paddingVertical: compactHeader ? 0 : metrics.space.xs, justifyContent: "center", opacity: pressed ? 0.72 : 1 })}>
        {titleBlock}
      </Pressable> : <View style={{ flex: 1, minWidth: 0, paddingVertical: metrics.space.xs, justifyContent: "center" }}>{titleBlock}</View>}
      {showStop && (frame.landscape || !canWrite) && <ComposerIconButton label="停止本轮" disabled={busy} onPress={stop}>
        <View style={{ width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: colors.dangerSoft }}>
          <StopIcon color={colors.danger} />
        </View>
      </ComposerIconButton>}
      {canForgeReview && !syncStatus && (
        <SessionForgeTopBarButton
          bindings={sessionForgeBindings}
          disabled={busy}
          onPress={() => {
            Keyboard.dismiss();
            if (sessionForgeBindings.length === 1) {
              navigate({ name: "forge_detail", url: sessionForgeBindings[0]!.key.url, returnTo: "session" });
              return;
            }
            business.forgeReview?.ensureLoaded();
            setForgeSheetOpen(true);
          }}
        />
      )}
      {showProgressRecall ? <Pressable accessibilityRole="button" accessibilityLabel={`唤出${progressRecall}`} onPress={() => setLandscapeProgressCollapsed(false)}
        style={({ pressed }) => ({ minHeight: 44, maxWidth: 120, justifyContent: "center", paddingHorizontal: metrics.space.sm, borderRadius: 12,
          backgroundColor: pressed ? colors.bgPill : "transparent" })}>
        <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>{progressRecall}</Text>
      </Pressable> : null}
      {frame.landscape && !keyboardOpen ? <ComposerIconButton label={compactHeader ? "展开会话信息" : "收起会话信息"} onPress={() => setLandscapeHeaderCollapsed((collapsed) => !collapsed)}>
        <View style={compactHeader ? undefined : { transform: [{ rotate: "180deg" }] }}><ChevronDownIcon size={14} color={colors.textSecondary} /></View>
      </ComposerIconButton> : null}
      {syncStatus ? <ComposerIconButton label="查看连接详情" onPress={() => setConnectionDetails(true)}>
        <InfoIcon size={19} color={colors.text} />
      </ComposerIconButton> : <ComposerIconButton label="会话详情" disabled={!state.history} onPress={openSessionDetails}>
        <MoreIcon size={21} color={colors.text} />
      </ComposerIconButton>}
    </View>
    {!frame.landscape && !keyboardOpen && sessionPanels}
    <View style={{ flex: 1, flexDirection: "row", minHeight: 0, ...(frame.landscape && landscapeSide) }}>
    {frame.wide ? <WideSessionColumn state={state} busy={busy} onOpen={(id) => {
      if (id === sessionId || busy) return;
      Keyboard.dismiss();
      closeSheet();
      void business.openHistory(id).catch(() => { if (current()) showToast("暂时无法打开会话", "warn"); });
    }} /> : null}
    <View style={{ flex: 1, minWidth: 0 }}>
    <KeyboardViewport>
      <MessageColumn>
      {landscapePanels}
      {syncStatus && rows.length > 0 && <SessionSync status={syncStatus} cached onRetry={refresh} />}
      <View style={{ flex: 1, position: "relative" }}>
      {rows.length === 0 && !pendingHeader && !olderLoading && !state.chat?.hasMore ?
        <SessionSync status={syncStatus ?? "empty"} readOnly={!canWrite} onRetry={refresh}
          onDetails={syncStatus ? () => setConnectionDetails(true) : undefined} /> : <>
      <ChatZoom key={sessionId} onPinchingChange={setPinching}>
      <FlatList<TranscriptRow> ref={transcriptRef} inverted data={rows} extraData={expandedTools} keyExtractor={(row) => row.key} style={{ flex: 1 }} keyboardShouldPersistTaps="handled"
        onScrollBeginDrag={() => { scrolled.current = true; cancelTurnRetry(); }}
        onContentSizeChange={(_, height) => {
          const saved = restoring.current;
          if (!saved || scrolled.current || !height || !transcriptRef.current) return;
          // A stream can resize the same page many times while an older anchor is still loading.
          const live = !!state.history;
          const oldest = rows.at(-1)?.key;
          if (!oldest || (restoredPage.current?.live === live && restoredPage.current.oldest === oldest)) return;
          restoredPage.current = { live, oldest };
          const target = readingTarget(saved, rows);
          if (!target) return;
          if (target.index !== undefined) transcriptRef.current.scrollToIndex({ index: target.index, animated: false, viewPosition: 0.5 });
          else transcriptRef.current.scrollToOffset({ offset: target.offset, animated: false });
          if (state.history && (!saved.anchor || !state.chat?.hasMore || rows.some(row => row.key === saved.anchor))) restoring.current = undefined;
        }}
        onLayout={({ nativeEvent }) => { pendingLayout.current.viewport = nativeEvent.layout.height; }}
        onScroll={({ nativeEvent }) => {
          const offset = Math.max(0, nativeEvent.contentOffset.y);
          setAwayFromLatest(!atLiveEdge(offset));
          if (reader && scrolled.current) {
            reader.offset = atLiveEdge(offset) ? 0 : offset;
            reader.newest = rows[0]?.key;
          }
        }} scrollEventThrottle={16}
        onViewableItemsChanged={onViewableItemsChanged.current}
        viewabilityConfig={viewabilityConfig.current}
        onScrollToIndexFailed={(info) => {
          if (turnRetry.current !== undefined) return;
          const key = rowsRef.current[info.index]?.key;
          if (!key) return;
          transcriptRef.current?.scrollToOffset({ offset: Math.max(0, info.averageItemLength * info.index), animated: false });
          turnRetry.current = setTimeout(() => {
            if (!mounted.current) return;
            const index = rowsRef.current.findIndex(row => row.key === key);
            if (index >= 0) {
              transcriptRef.current?.scrollToIndex({ index, animated: !reduceMotion, viewPosition: 0.75 });
            }
            turnRetry.current = undefined;
          }, 80);
        }}
        removeClippedSubviews={false} showsVerticalScrollIndicator={!settings.showSessionTurnScrubber || turnAnchors.length < 3}
        maintainVisibleContentPosition={awayFromLatest ? historyAnchor : undefined}
        contentContainerStyle={{ paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.sm, gap: metrics.space.md }}
        ListHeaderComponent={pendingHeader}
        ListFooterComponent={state.chat?.hasMore || olderLoading ? <ActionButton label={olderLoading ? "正在加载更早的消息…" : "加载更早的消息"}
          variant="secondary" disabled={busy || olderLoading} onPress={loadOlder} /> : rows.length === 1 ? <View style={{ height: 1 }} /> : undefined}
        renderItem={({ item, index }) => state.previewChat && item.kind === "item" && (item.item.kind === "user" || item.item.kind === "assistant")
          ? <ChatMessageRow item={item.item} linksEnabled={false} onCopyText={copyText} runEdges={messageRunEdges(runRoles, index, true)} />
          : item.kind === "turnDiff" ? <TurnDiffPanel business={business} sessionId={sessionId} eventSeq={item.eventSeq}
          onOpenFullScreen={(summary, fileIndex) => {
            Keyboard.dismiss();
            setDiffModal({ kind: "turn", eventSeq: item.eventSeq, summary, initialIndex: fileIndex });
          }} /> :
          <View><ChatReveal enter={item.kind === "item" && (item.item.kind === "assistant" || item.item.kind === "user") && edge.fresh === item.item.id}>
          <ChatRow row={item} expandedTools={expandedTools} onToggleTools={toggleTools} runEdges={messageRunEdges(runRoles, index, true)}
          compactionOutcomeUnknown={pendingCompaction?.status === "unknown" && item.kind === "item" && item.item.id === compactCommand?.id}
          onOpenTool={openTool} onOpenReasoning={openReasoning} onCopyText={copyText}
          onQuoteMessage={canWrite && draftReady ? quoteMessage : undefined}
          onQuoteText={canWrite && draftReady ? (text, kind) => addQuote({ text, kind }) : undefined}
          fullAnswer={item.kind === "item" ? answers.get(item.item.id) : undefined}
          onForkTurn={state.canFork ? (point) => {
            if (action.current || !current()) return;
            if (forkPoint?.atSeq !== point.atSeq) setForkNotice("");
            setForkPoint(point);
            openSheet("fork");
          } : undefined}
          {...(state.caps.includes("file") ? { onOpenDeliverable: selectFile } : {})}
          {...(state.caps.includes(CAP_SESSION_ATTACHMENT) ? { onOpenImageAttachment: openImageAttachment, imageThumbnailReader } : {})} /></ChatReveal>
          {focus.key === `turn:${item.key}` && <CardFocus pulse={focus.pulse} />}</View>} />
      </ChatZoom>
        {settings.showSessionTurnScrubber && (
          <ChatTurnScrubber key={sessionId} hidden={keyboardOpen || pinching} anchors={turnAnchors} activeIndex={activeTurnIndex} hasMore={state.chat?.hasMore === true} onSelectTurn={scrollToTurn} />
        )}
        {floatingJumpButton}
      </>}
      </View>
      {owner && platformOutbox && outboxItems.length > 0 && (
        <OfflineOutboxBar
          mode="confirm"
          keyboardOpen={keyboardOpen} short={frame.landscape}
          items={outboxItems}
          canSend={canWrite}
          running={activeTurn}
          busy={busy}
          sendingId={outboxSendingId}
          unknownIds={outboxUnknownIds}
          onConfirmSend={confirmSendOutboxItem}
          onEdit={(itemId, nextText) => {
            const res = platformOutbox.update(owner, sessionId, itemId, nextText);
            if (!res.ok) showToast(res.reason === "too-long" ? "内容超出长度限制" : "未能更新离线待发消息", "warn");
            return res.ok;
          }}
          onMove={(id, target) => current() && platformOutbox.move(owner, sessionId, id, target)}
          onRemove={(itemId) => platformOutbox.remove(owner, sessionId, itemId)}
        />
      )}
      {conflictingText && <ActionButton label="手机上的草稿已变化，复制离线编辑的文字" size="sm" variant="secondary" onPress={() => copyText(conflictingText)} />}
      {canWrite ? <CodexComposer value={draft.text} onChange={editComposerText} {...composerTrigger.input} onFocusChange={focused => {
        setComposing(focused);
        composerTrigger.input.onFocusChange?.(focused);
      }} suggestions={suggestions}
        compactWhenEmpty={!draft.quotes?.length && !draft.attachments.length && !draft.skill && !permissionHighRisk}
        maxLength={allowAttachments ? null : DRAFT_LIMIT}
        onSend={() => {
          if (!compactDraft) { send(); return; }
          const value = latestDraft.current.text;
          executeCompact({ at: { mark: "/", query: "compact", leading: true, quoted: false, start: 0, end: value.length }, value });
        }} onSendOptions={!compactDraft && activeTurn && state.following ? () => openSheet("send-options") : undefined}
        onAttachments={() => openSheet("attachments")} onVoice={startVoice}
        modelControl={{ label: currentModelOption?.label ?? currentModel?.model ?? "模型设置",
          effort: currentModel && (currentModel.reasoningEffort !== undefined || currentModelOption?.reasoningEfforts?.length) ?
            modelEffortLabel(currentModel.reasoningEffort) : undefined, onPress: openModel }}
        {...(canReadModel && (permissionOptions.length > 0 || currentPermission !== undefined) ? {
          permissionControl: {
            id: currentPermission,
            label: permissionOptionLabel(currentPermission, permissionOptions),
            highRisk: permissionHighRisk,
            onPress: () => openPermission(false),
          },
        } : {})}
        voiceLabel={voiceLabel} voiceBusy={voiceBusy} voicePhase={voice.phase} voiceDisabled={voiceDisabled}
        onStop={showStop && !frame.landscape ? stop : undefined} stopDisabled={busy} stopLabel="停止本轮"
        sendKind={compactDraft ? "compact" : activeTurn ? "queue" : "send"}
        sendLabel={compactDraft ? "压缩会话上下文" : activeTurn ? "排队发送" : "发送消息"}
        placeholder={activeTurn ? "追加消息…" : "发送消息…"} disabled={busy || !draftReady} canSend={canSend}
        sending={sending} bottomInset={insets.bottom} dock={queueDock} accessory={<>
          {!!draft.quotes?.length && <QuoteCards quotes={draft.quotes} onRemove={index => {
            const previous = latestDraft.current;
            if (previous.quotes && !action.current) changeDraft({ ...previous, quotes: previous.quotes.filter((_, i) => i !== index) });
          }} />}
          {draft.attachments.length > 0 && <ChatReveal enter signal={draft.attachments.length}><AttachmentDock drafts={draft.attachments} uploads={uploads} disabled={busy}
            onRemove={removeAttachment} onRetry={(item) => run(async () => await uploadDraft(item) ? "附件已上传" : "附件上传失败，可重试或移除")} /></ChatReveal>}
          {draft.skill && <Pressable accessibilityRole="button" accessibilityLabel={`移除技能 ${draft.skill}`} disabled={busy}
            onPress={() => changeDraft({ ...latestDraft.current, skill: undefined })}
            style={{ minHeight: 44, alignSelf: "flex-start", maxWidth: "100%", flexDirection: "row", alignItems: "center", gap: metrics.space.sm,
              paddingHorizontal: metrics.space.md, borderRadius: metrics.radius.chip, backgroundColor: colors.bgPill }}>
            <Text style={muted} numberOfLines={1}>{`技能 · ${draft.skill}`}</Text>
            <CloseIcon color={colors.textSecondary} size={12} />
          </Pressable>}
          {draft.attachments.length > 0 && !allowAttachments && showNotice("此电脑未开放附件，请移除附件后发送", true)}
          {draft.skill !== undefined && !canListSkills && showNotice("此电脑未开放技能，请移除技能后发送", true)}
          {prompt.length > DRAFT_LIMIT && showNotice("消息、引用与技能名称合计超出长度限制，请缩短草稿", true)}
          {!draftReady && showNotice("正在恢复会话草稿…")}
          {voiceBusy && showNotice(voice.phase === "listening" ? "正在聆听，点勾结束录音" : voice.phase === "transcribing" ? "正在转文字，点波形取消" : "正在启动语音，点叉取消")}
          {voice.error && showNotice(voice.error === "permission_denied" || voice.error === "permission_blocked" ?
            "未获得录音权限，请检查系统的麦克风权限" : "语音输入未完成，请重试", true)}
          {showNotice(draftNotice, true)}
          {sheet === null && showNotice(busy && !sending ? "操作提交中…" : notice)}
        </>} /> : state.caps.includes("session/send") && !state.accessLost ?
        <CodexComposer value={draft.text} onChange={changeText} maxLength={bodyLimit(draft)} disabled={!draftReady || sending}
          accessory={showNotice(draftNotice || "可先编辑，恢复后由你确认发送", !!draftNotice)}
          placeholder="可继续编辑…" sendKind="editing"
          sendLabel="恢复后手动发送" canSend={false} sending={false} bottomInset={insets.bottom} onSend={() => {}} /> :
        <View style={{ paddingHorizontal: metrics.space.lg, paddingBottom: insets.bottom }}>
          {queueDock}
           {sheet === null && showNotice(busy ? "操作提交中…" : notice)}
        </View>}
      </MessageColumn>
    </KeyboardViewport>
    </View>
    {detailOpen && sheet !== null && isLandscapeDetailSheet(sheet) ? <ChatDetailPanel title={sheet === "plan" ? planTitle : sheetTitles[sheet]} onClose={closeSheet}
      onBack={sheetStack.length > 1 ? popSheet : undefined}>
      {sheetBody}
      {showNotice(busy ? "操作提交中…" : notice)}
    </ChatDetailPanel> : null}
    </View>
    {connectionDetails && syncStatus && <SessionConnectionDetails status={syncStatus} context={sessionContext} onClose={() => setConnectionDetails(false)} />}
    <SessionActivityScreen business={business} state={state} sessionId={sessionId} title={title} tab={activityTab}
      onClose={() => setActivityTab(null)} onCopyText={copyText} />
    {timelineOpen && timeline && !state.accessLost && <TimelineModal
      view={timelineStale ? { ...timeline, error: "上次刷新失败，正在显示之前的进度。请刷新后再操作。" } : timeline} onClose={() => setTimelineOpen(false)}
      pending={pendingCount > 0 && state.following ? { approvalCount, questionCount, locate: () => {
        setTimelineOpen(false);
        requestAnimationFrame(() => { if (current()) jumpToLatest(); });
      } } : undefined}
      onRefresh={async () => { await business.refreshTimeline(); }}
      {...(state.caps.includes("session/timeline/update") && { onEdit: async (edit) => { await business.updateTimeline(edit); } })} />}
    {canUseTerminal && (
      <TerminalModal
        visible={terminalOpen}
        sessionId={sessionId}
        sessionTitle={title}
        transport={terminalTransport}
        onClose={() => setTerminalOpen(false)}
        onOpenAppearanceSettings={() => navigate({ name: "settings_appearance" })}
      />
    )}
    {canForgeReview && (
      <SessionForgeSheet
        visible={forgeSheetOpen}
        sessionId={sessionId}
        bindings={sessionForgeBindings}
        availableItems={forgeReviewState.items}
        bottomInset={insets.bottom}
        busy={busy}
        onClose={() => setForgeSheetOpen(false)}
        onOpenDetail={(url) => {
          Keyboard.dismiss();
          navigate({ name: "forge_detail", url, returnTo: "session" });
        }}
        onLink={async (url) => {
          const res = await business.forgeReview.linkSession(sessionId, url);
          showToast(`已关联 ${res.key.repository.split("/").at(-1) ?? res.key.repository} ${res.key.forge === "gitlab" ? "!" : "#"}${res.key.number}`, "success");
        }}
        onUnlink={async (url) => {
          await business.forgeReview.unlinkSession(sessionId, url);
          showToast("已移除关联", "info");
        }}
      />
    )}
    {sheet === "model" && <SessionModelPicker visible onClose={closeSheet} bottomInset={insets.bottom}
      models={modelView?.catalog?.models ?? []} {...(currentModel && { current: currentModel })}
      loading={modelRead.loading ?? false} saving={modelSaving} {...(modelRead.error && { error: modelRead.error })}
      {...(modelUnavailable && { unavailableReason: modelUnavailable })}
      applyNote="应用后，宿主也会尝试将这组设置保存为此电脑新会话的默认值。"
      onRetry={reloadModel} onApply={applyModel} />}
    {sheet === "permission" && <SessionPermissionPicker visible onClose={closeSheet}
      onBack={sheetStack.length > 1 ? popSheet : undefined} bottomInset={insets.bottom}
      permissions={permissionOptions} current={currentPermission}
      loading={modelRead.loading ?? false} saving={modelSaving} error={modelRead.error}
      unavailableReason={permissionUnavailable}
      computerTitle={computerTitle || state.hostLabel || "当前电脑"} sessionTitle={title}
      applyNote="权限预设立即对当前会话生效；运行中切换需等待当前工具完成。"
      onRetry={reloadModel} onSelect={applyPermission} />}
    {sheet === "preset" && <SessionPresetPicker visible onClose={closeSheet}
      onBack={sheetStack.length > 1 ? popSheet : undefined} bottomInset={insets.bottom}
      presets={presetOptions} current={currentPreset}
      loading={modelRead.loading ?? false} saving={modelSaving} error={modelRead.error}
      unavailableReason={presetUnavailable}
      applyNote="Agent 预设仅可在未开始对话的空白会话中切换。"
      onRetry={reloadModel} onSelect={applyPreset} />}
    {sheet === "commands" && <SessionCommandPicker visible onClose={closeSheet} bottomInset={insets.bottom}
      initialTab={canListCommands || !canListSkills ? "commands" : "skills"} initialCommand={selectedCommand}
      {...(state.commands && { commands: state.commands })} {...(state.skills && { skills: state.skills })}
      commandsLoading={commandRead.loading ?? false} skillsLoading={skillRead.loading ?? false}
      {...(commandRead.error && { commandsError: commandRead.error })} {...(skillRead.error && { skillsError: skillRead.error })}
      {...(!canListCommands && { commandsUnavailableReason: "此电脑未提供命令目录" })}
      {...(!canListSkills && { skillsUnavailableReason: "此电脑未提供技能目录" })}
      {...(commandUnavailable && { commandExecutionUnavailableReason: commandUnavailable })}
      {...((!canWrite || !draftReady) && { skillInsertionUnavailableReason: "当前会话暂时无法编辑草稿" })}
      commandUnavailableReason={(item) => unconfirmedCommands.has(item.name) ? "执行结果待确认，请查看会话中的命令记录" : undefined}
      executing={commandRunning} {...(commandError && { executionError: commandError })}
      onRetryCommands={() => reloadCatalog("commands")} onRetrySkills={() => reloadCatalog("skills")}
      onExecute={executeCommand} onInsertSkill={insertSkill} />}
    {!detailOpen && sheet !== null && sheet !== "model" && sheet !== "permission" && sheet !== "preset" && sheet !== "commands" && sheet !== "preview" && (
      <CodexSheet visible onClose={closeSheet} onBack={sheetStack.length > 1 ? popSheet : undefined}
        title={sheet === "plan" ? planTitle : sheetTitles[sheet]} bottomInset={insets.bottom}
        placement={landscapeDetail ? "end" : "bottom"}
        avoidKeyboard={sheet === "plan" || sheet === "queue"}>
        <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.sm }}>
          {sheetBody}
          {showNotice(busy ? "操作提交中…" : notice)}
        </View>
      </CodexSheet>
    )}
    {sheet === "preview" && (() => {
      const fileBytes = state.fileBytes;
      const previewTitle = fileBytes?.name ?? state.preview?.name ?? sheetTitles.preview;
      const previewSubtitle = fileBytes
        ? `${fileBytes.derived ? "PDF 预览" : fileBytes.mode === "download" ? "下载文件" : fileBytes.mode.toUpperCase()} · ${formatByteSize(fileBytes.byteLength ?? fileBytes.bytes.byteLength)}`
        : fileStatus?.selection.mode === "download" ? "准备下载…" : "读取文件中…";
      return (
        <DeliverablePreviewModal
          visible
          title={previewTitle}
          subtitle={previewSubtitle}
          file={fileBytes}
          textPreview={state.preview}
          loading={!fileStatus?.error && fileBytes === null && state.preview === null}
          busy={busy}
          error={fileStatus?.error}
          notice={busy ? "正在处理文件…" : notice}
          loadResources={state.caps.includes("file/resource") ? (paths) => business.readPreviewResources(paths) : undefined}
          onBack={sheetStack.length > 1 ? popSheet : undefined}
          onClose={closeSheet}
          onRetry={fileStatus?.selection ? () => openFile(fileStatus.selection) : undefined}
          onDownloadOriginal={fileStatus?.selection && (fileBytes?.derived === true || (fileStatus.error?.download && fileStatus.selection.mode === "preview"))
            ? () => openFile({ ...fileStatus.selection, mode: "download" })
            : undefined}
          onSave={fileBytes ? {
            label: fileBytes.derived ? "保存 PDF" : "保存到手机",
            onPress: () => run(async () => {
              const download = business.getSnapshot().fileBytes;
              if (!download || download !== fileBytes) return;
              const saveName = download.derived && !/\.pdf$/i.test(download.name) ? `${download.name}.pdf` : download.name;
              const mimeType = download.derived || download.mode === "pdf" ? "application/pdf" : "application/octet-stream";
              const guard = () => current() && business.getSnapshot().fileBytes === download;
              const saved = download.tempFileUri
                ? await saveTempFileToPhone(saveName, download.tempFileUri, mimeType, guard)
                : await saveBytesToPhone(saveName, download.bytes, mimeType, guard);
              if (saved) return "已保存到选择的文件夹";
            }, "未保存文件"),
          } : undefined}
        />
      );
    })()}
    {exportPreview !== null && (
      <DeliverablePreviewModal
        visible
        title={exportPreview.name}
        subtitle={`Markdown · ${formatByteSize(exportPreview.bytes.byteLength)}`}
        file={{ name: exportPreview.name, mode: "markdown", bytes: exportPreview.bytes }}
        notice={exportNotice}
        onClose={() => { setExportPreview(null); setExportNotice(""); }}
        onSave={{
          label: "保存 .md",
          onPress: () => {
            const target = exportPreview;
            setExportNotice("");
            void saveBytesToPhone(target.name, target.bytes, "text/markdown", () => current())
              .then((saved) => { if (saved && mounted.current) setExportNotice("已保存为 Markdown 文件"); })
              .catch(() => { if (mounted.current) setExportNotice("未保存文件"); });
          },
        }}
        onShare={() => {
          const target = exportPreview;
          void Share.share({ message: target.markdown }).catch(() => {
            if (mounted.current) setExportNotice("暂时无法导出会话");
          });
        }}
      />
    )}
    {imagePreview !== null && (
      <DeliverablePreviewModal
        visible
        title={imagePreview.file?.name ?? imagePreview.attachment.name}
        subtitle={imagePreview.file
          ? `${imagePreview.file.width}×${imagePreview.file.height} · ${formatByteSize(imagePreview.file.bytes.byteLength)}`
          : imagePreview.loading ? "正在读取历史图片…" : undefined}
        file={imagePreview.file ? {
          name: imagePreview.file.name,
          mode: "image",
          bytes: imagePreview.file.bytes,
        } : null}
        loading={imagePreview.loading}
        busy={busy}
        error={imagePreview.error}
        notice={imagePreviewNotice}
        onClose={closeImagePreview}
        onRetry={imagePreview.error?.retry ? () => openImageAttachment(imagePreview.attachment) : undefined}
        onSave={imagePreview.file ? {
          label: "保存到手机",
          onPress: () => {
            const target = imagePreview.file;
            if (!target) return;
            setImagePreviewNotice("");
            void saveBytesToPhone(target.name, target.bytes, target.mediaType, () => current())
              .then((saved) => { if (saved && mounted.current) setImagePreviewNotice("已保存图片到选择的文件夹"); })
              .catch(() => { if (mounted.current) setImagePreviewNotice("未保存图片"); });
          },
        } : undefined}
      />
    )}
    {diffModal !== null && (
      <TurnDiffModal
        visible
        business={business}
        sessionId={sessionId}
        eventSeq={diffModal.eventSeq}
        summary={diffModal.summary}
        initialIndex={diffModal.initialIndex}
        headerSubtitle={diffModal.headerSubtitle}
        loadPatch={
          diffModal.kind === "workspace"
            ? (file, signal) => business.readWorkspaceGitDiffPatch(sessionId, file.path, signal)
            : undefined
        }
        onClose={() => setDiffModal(null)}
        onQuoteDiff={canWrite && draftReady ? quoteDiff : undefined}
      />
    )}
    {workspaceFilePreview !== null && (
      <DeliverablePreviewModal
        visible
        title={workspaceFilePreview.name}
        subtitle={
          workspaceFilePreview.file
            ? `${workspaceFilePreview.path} · ${formatByteSize(workspaceFilePreview.file.bytes.byteLength)}`
            : workspaceFilePreview.path
        }
        file={workspaceFilePreview.file ?? null}
        loading={workspaceFilePreview.loading}
        error={workspaceFilePreview.error}
        onClose={() => {
          workspaceFileAbort.current?.abort();
          workspaceFileAbort.current = null;
          setWorkspaceFilePreview(null);
        }}
        onRetry={
          workspaceFilePreview.error?.retry
            ? () =>
                openWorkspaceFile({
                  name: workspaceFilePreview.name,
                  path: workspaceFilePreview.path,
                  kind: "file",
                })
            : undefined
        }
      />
    )}
    {devPreviewSession !== null && (
      <DevPreviewModal
        session={devPreviewSession}
        business={business}
        canAttachScreenshot={allowAttachments && canWrite && draftReady}
        onClose={() => setDevPreviewSession(null)}
        onScreenshotCaptured={attachPreviewScreenshot}
      />
    )}
    <ToastHost bottomOffset={insets.bottom + 116} />
  </View>;
}
