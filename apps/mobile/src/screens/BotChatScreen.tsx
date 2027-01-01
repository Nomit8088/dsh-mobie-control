import { measurePreviewSource } from "../ui/codex/preview-origin.ts";
import { CardFocus, ChatReveal, useLiveEdge } from "../ui/codex/ChatEffects.tsx";
import { BusyIndicator, PulseView, useHaptics } from "../ui/codex/Motion.tsx";
/**
 * Standalone remote Bot chat screen (`/bot/v1`).
 *
 * Strictly decoupled from `PlatformChatScreen.tsx`: reuses only atomic UI components from
 * `src/ui/codex/`, attachment pickers (`src/attachments/picker.ts`), deliverable phone save
 * (`src/preview/save-to-phone.ts`), and native speech-to-draft (`src/speech/native.ts`).
 *
 * Security & product boundaries enforced here:
 *  - No DSH permission shield, Git diff, fork, workspace file tree, or DevPreview.
 *  - Offline read-only mode disables Markdown external links (`linksEnabled={false}`).
 *  - Turns with `outcome === "unknown"` are never silently auto-replayed; user reconciles history first.
 *  - Remote Bot never invokes phone `ControlService`.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  Alert,
  AppState,
  FlatList,
  Keyboard,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import {
  BOT_CAP_AGENT_PROFILE,
  BOT_CAP_ATTACHMENTS,
  BOT_CAP_CHAT_FEATURES,
  BOT_CAP_MEMORY,
  BOT_CAP_PERSONAL,
  BOT_CAP_PERSONAL_SETTINGS,
  BOT_CAP_RECENT_HISTORY,
  BOT_CAP_SCHEDULES,
  BOT_CAP_SKILLS,
  BOT_CAP_THREADS,
  BOT_DEFAULT_LIMITS,
  type DispatchWireTask,
  isBotChatImageMimeType,
  isBotCoordTopicId,
  type BotAttachmentRef,
  BOT_REPLY_ACTION_MAX_ITEMS, type BotWireAction,
  type BotComputerExecPolicy,
  type BotContextV1,
  type BotDshDispatchReceipt,
  type BotMemoryScope,
  type BotPersonaPreset,
  type BotWebFeatureState,
  type BotDeliverableSummary,
  type ControlModelOption,
} from "@dsh-mobile/protocol";
import { getNativeModule } from "../../modules/dsh-mobile-native/index.ts";
import type { PlatformOverlayState } from "../agent/platform-overlay.ts";
import { pickFromFiles, pickFromLibrary, readAttachmentBytes } from "../attachments/picker.ts";
import type { ImageThumbnailEntry, ThumbnailSourceReader } from "../attachments/image-thumbnail-cache.ts";
import type { AttachmentLimits, AttachmentUploadState, DraftAttachment } from "../attachments/types.ts";
import {
  getNativeBotComputerSupport,
  pollNativeBotComputerSnapshot,
  startNativeBotComputerSnapshot,
  stopNativeBotComputerStream,
} from "../computer/native.ts";
import { isChromeTool } from "../computer/browser.ts";
import { saveBytesToPhone } from "../preview/save-to-phone.ts";
import type { ViewerMode } from "../preview/viewer/model.ts";
import { createNativeSpeechInput } from "../speech/native.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { botAppearancePreference, botPrefKey, botThreadSuggestionKey } from "../store/bot-home-prefs.ts";
import { replyTurnId, type BotLoadedDeliverable, type BotStoreSnapshot, type BotStore } from "../store/bot-store.ts";
import { confirmationBinding, dispatchBinding, type BotHomeTarget } from "../store/bot-home-tasks.ts";
import { ReplyActionStrip } from "../ui/codex/ReplyActionStrip.tsx";
import { canManageConnector, connectorGuide } from "../store/bot-connector-guide.ts";
import { planReply, type ReplyPlan } from "../chat/bot-reply-plan.ts";
import { replyPaintStore, replyRows } from "../chat/bot-reply-view.ts";
import { privateRecordRows } from "../chat/bot-reply-records.ts";
import { dispatchTaskCount, resolveTaskAnchors, visibleDispatch, visiblePlan } from "../chat/bot-task-anchors.ts";
import { DispatchDetail, DispatchTurnCard } from "../ui/codex/DispatchTurnCard.tsx";
import { useOutcomeDraft } from "../ui/codex/DispatchOutcome.tsx";
import { ChatTaskInbox } from "../ui/codex/ChatTaskInbox.tsx";
import { OvernightCatchUp } from "../ui/codex/OvernightCatchUp.tsx";
import type { ReadingPosition } from "../chat/bot-reading.ts";
import { PRIVATE_CHAT_V2, DISPATCH_CONFIG } from "../chat/private-chat-variant.ts";
import { DispatchSheet, PendingDispatchCard } from "../ui/codex/DispatchSheet.tsx";
import { dispatchTaskStatus } from "../store/private-dispatch.ts";
import { attachmentLabels, inferAttachmentMimeType } from "../chat/private-attachments.ts";
import { PrivateChatHeader } from "../ui/codex/PrivateChatHeader.tsx";
import { PrivateReplyMenu } from "../ui/codex/PrivateReplyMenu.tsx";
import { usePrivateApprovalLocation } from "../ui/codex/PrivateApprovalLocation.tsx";
import { DictationBar, dictationErrorMessage } from "../ui/codex/DictationBar.tsx";
import { PrivateComposer, usePrivateDrafts } from "../ui/codex/PrivateComposer.tsx";
import { PrivateSteps } from "../ui/codex/PrivateSteps.tsx";
import { PrivateApprovalCard, PrivateApprovalDetails, PrivateApprovalList, usePendingApprovalIds } from "../ui/codex/PrivateApproval.tsx";
import { PrivateApprovalHistory } from "../ui/codex/PrivateApprovalHistory.tsx";
import { AutoReviewSettings } from "../ui/codex/AutoReviewSettings.tsx";
import type { ApprovalNavigation } from "../store/notification-navigation.ts";
import { BotLatestButton, useBotReading } from "../ui/codex/BotReading.tsx";
import { ChatZoom } from "../ui/codex/ChatZoom.tsx";
import { ParagraphActions } from "../ui/codex/ParagraphActions.tsx";
import { QuoteCards } from "../ui/codex/QuoteCards.tsx";
import { decodeQuotes, encodeQuotes, hasQuote, type ChatQuote } from "../chat/quote-cards.ts";
import { createEmptyBotTasksState } from "../store/bot-tasks.ts";
import { TASK_FILE_SAVE_WARNING, type BotTaskFileContent } from "../store/bot-task-files.ts";
import { botDshApprovalTarget, isBotDshTool, isBotRouteApproval, scopedDshHosts, scopedDshTasks } from "../store/bot-dsh-view.ts";
import { currentApproval, usesLiveConfirmation } from "../chat/private-approval.ts";
import type { PlatformBusinessState } from "../store/platform-business.ts";
import { resolveBotAppearance } from "../theme/bot-appearance.ts";
import { useTheme } from "../theme/ThemeProvider.tsx";
import {
  supportsBotDispatchConfig,
  supportsBotModelOptions,
  supportsBotPrivateApproval,
  supportsBotReplyActions,
  supportsBotRouteOptions,
  supportsBotTaskFiles,
  supportsBotTaskInteractions,
  supportsBotTaskQueue,
  supportsBotTaskQueueSubmit,
} from "../transport/bot-connection.ts";
import { ChatAvatar } from "../ui/brand/ChatAvatar.tsx";
import { AttachmentDock } from "../ui/codex/AttachmentDock.tsx";
import { BotAvatar } from "../ui/codex/BotAvatar.tsx";
import { BotReplyGroup } from "../ui/codex/BotReplyGroup.tsx";
import { BotComputerModal } from "../ui/codex/BotComputerModal.tsx";
import { BotComputerPreviewCard } from "../ui/codex/BotComputerPreviewCard.tsx";
import { BotConfirmationCard } from "../ui/codex/BotConfirmationCard.tsx";
import { BotCoordCard } from "../ui/codex/BotCoordCard.tsx";
import { BotCoordTopics } from "../ui/codex/BotCoordTopics.tsx";
import { WorkView } from "../ui/codex/WorkView.tsx";
import { BotTaskPushSettings, useChatFollow } from "../ui/codex/BotTaskPushSettings.tsx";
import { BotPushSettings } from "../ui/codex/BotPushSettings.tsx";
import { BotMemoryCapsule } from "../ui/codex/BotMemoryCapsule.tsx";
import { BotReplySources } from "../ui/codex/BotReplySources.tsx";
import { BotSchedulesSheet } from "../ui/codex/BotSchedulesSheet.tsx";
import { personalTargets } from "../store/personal-queue.ts";
import { PersonalSessionSheet } from "../ui/codex/PersonalSessionSheet.tsx";
import { BotRouteChoicePanel } from "../ui/codex/BotRouteChoicePanel.tsx";
import { BotTaskDispatchPanel } from "../ui/codex/BotTaskDispatchPanel.tsx";
import { knownTaskVersion } from "../store/bot-task-dispatch.ts";
import { BotTaskCenterOverlay } from "../ui/codex/BotTaskCenterModal.tsx";
import { botTaskSummaryBarView } from "../ui/codex/bot-task-view.ts";
import { BotThreadsSheet } from "../ui/codex/BotThreadsSheet.tsx";
import { botScrubTranscript, buildBotTranscriptRows, type BotTranscriptRow } from "../ui/codex/bot-transcript.ts";
import {
  BOT_COMPUTER_EXEC_POLICY_OPTIONS,
  botFirstMessageExamples,
  canManageBotComputerSettings,
  describeBotComputerCapsule,
  describeBotComputerStatusStrip,
  formatBotComputerExecPolicyLabel,
  formatPersonaPresetLabel,
  humanizeBotTool,
  isBotComputerToolName,
  shouldShowBotComputerEntry,
} from "../ui/codex/bot-ui-helpers.ts";
import { ChatTurnScrubber } from "../ui/codex/ChatTurnScrubber.tsx";
import { BUBBLE_AVATAR_SIZE, BUBBLE_INDENT, ChatBubbleRow, PeerBubbleFrame } from "../ui/codex/ChatBubbles.tsx";
import type { MessageAttachmentItem } from "../ui/codex/MessageAttachments.tsx";
import { messageRunEdges, type MessageRunRole } from "../chat/message-runs.ts";
import { CodexComposer } from "../ui/codex/Composer.tsx";
import { CodexSwitch } from "../ui/codex/Controls.tsx";
import { DeliverablePreviewModal, type PreviewFile } from "../ui/codex/DeliverablePreview.tsx";
import { FileTypeBadge } from "../ui/codex/FileTypeBadge.tsx";
import {
  AlertCircleIcon,
  ArrowUpIcon,
  ChatBubbleIcon,
  ChecklistIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  CloseIcon,
  FileIcon,
  GalleryIcon,
  GearIcon,
  FolderIcon,
  ConnectorsIcon,
  ControlIcon,
  MoreIcon,
  SlidersIcon,
  SparkIcon,
  LaptopIcon,
  ThinkIcon,
} from "../ui/codex/icons.tsx";
import { MarkdownBlock } from "../ui/codex/MarkdownBlock.tsx";
import { personalBotError, personalBotStateLabel } from "../ui/codex/personal-bot-view.ts";
import { scheduleThreadNames, shouldShowPersonaOnboarding } from "../ui/codex/personal-settings-view.ts";
import { botThreadCapsuleView, botThreadSuggestionTarget, type BotThreadSuggestionTarget } from "../ui/codex/bot-thread-view.ts";
import { PersonaOnboardingRow } from "../ui/codex/PersonaOnboardingRow.tsx";
import { ActionButton, Card, Hint, text } from "../ui/codex/Primitives.tsx";
import { formatByteSize } from "../ui/codex/session-progress.ts";
import { imageFilenameWithExt } from "../ui/codex/session-permissions.ts";
import { botModelName, botModelOption, botModelSelection } from "../ui/codex/bot-model-name.ts";
import { SessionModelPicker, modelEffortLabel } from "../ui/codex/SessionModelPicker.tsx";
import { CodexSheet, SheetRow } from "../ui/codex/Sheet.tsx";
import { activeTurnIndexFromVisibleRows, extractTurnAnchors, stripMarkdownForPreview, type TurnAnchor } from "../ui/codex/turn-scrubber-model.ts";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { useBotHomePrefs } from "../ui/hooks/useBotHomePrefs.ts";
import { MessageColumn } from "../ui/hooks/MessageColumn.tsx";
import { screenEdges, useScreenInsets } from "../ui/hooks/useScreenInsets.ts";
import { AppConnectionsModal, BotConnectorSettingsRows, type BotConnectorRoute } from "./AppConnectionsScreen.tsx";
import { BotMemoryScreen } from "./BotMemoryScreen.tsx";
import { BotManagedSkills } from "./BotManagedSkills.tsx";
import { BotSkillsScreen } from "./BotSkillsScreen.tsx";
import { ConnectorPage } from "./connector-ui.tsx";
import { PersonalBotSettings, SettingsGroup, SettingsRow } from "./PersonalBotSettings.tsx";
import { BotSpacesScreen } from "./BotSpacesScreen.tsx";
import { KnowledgeChatBar, KnowledgeReply, KnowledgeSaveSheet, type ChatNote, type KnowledgeReview } from "./KnowledgeChat.tsx";
import { EMPTY_BOT_KNOWLEDGE } from "../store/bot-knowledge.ts";
import { BotSpaceComposerChip, BotSpacePickerSheet, BotSpaceTransferCard, BotSpaceTransferSheet } from "../ui/codex/BotSpaceChatParts.tsx";
import { SPACES_LEGACY_MEMORY_TEXT, threadSpaceSubtitle } from "../ui/codex/bot-space-view.ts";
import { EMPTY_BOT_SPACES } from "../store/bot-spaces.ts";
import { TopBarBackButton } from "../ui/codex/TopBar.tsx";

export interface BotChatScreenProps {
  nodeId: string;
  botId: string;
  covered?: boolean;
  initialSettings?: boolean | undefined;
  onShowChat?: (() => void) | undefined;
  onOpenWorkBot?: (nodeId: string, botId: string) => void;
  approvalNavigation?: ApprovalNavigation | undefined;
  personalScope?: number;
  onOpenDshReceipt: (receipt: BotDshDispatchReceipt, options?: { interactionKey?: string }) => void;
  onOpenDshFile?: (coord: { hostId: string; sessionId: string; seq: number; index: number; name: string }, isCallerCurrent: () => boolean, retry: () => Promise<void>) => void;
}

const noSubscription = () => () => {};
const noSnapshot = (): BotStoreSnapshot | null => null;
const noSpacesSnapshot = () => EMPTY_BOT_SPACES;
const noKnowledgeSnapshot = () => EMPTY_BOT_KNOWLEDGE;
const noBusinessSnapshot = (): PlatformBusinessState | null => null;
const defaultOverlaySnapshot = (): PlatformOverlayState => "ready";
const INLINE_THUMBNAIL_POLL_MS = 2_500;

const webStateLabel: Record<BotWebFeatureState, string> = {
  available: "可用",
  unconfigured: "节点尚未配置",
  disabled: "未获启用",
};

const recoveryLabels = {
  checking: "正在核对原消息…",
  pending: "发送状态待确认",
  running: "Bot 已接收，正在处理",
  completed: "已确认完成",
  cancelled: "已确认取消",
  failed: "本次对话未完成，请核对原记录",
  incomplete: "已确认未完成",
  unknown: "仍无法确认这条消息的结果",
  not_dispatched: "已确认这条消息未开始执行",
  legacy: "已刷新历史，当前节点无法确认这条消息的结果",
  unavailable: "暂时无法读取原消息的状态",
} as const;

interface BotAttachmentDraft {
  readonly draft: DraftAttachment;
  readonly ref?: BotAttachmentRef;
  readonly upload?: AttachmentUploadState;
}

function resolveDeliverablePreview(loaded: Pick<BotLoadedDeliverable, "fileName" | "mimeType" | "bytes" | "byteLength">): {
  file?: PreviewFile;
  textPreview?: { name: string; text: string };
} {
  const mime = loaded.mimeType.toLowerCase();
  const lowerName = loaded.fileName.toLowerCase();
  let mode: ViewerMode | "download" = "download";
  if (mime.startsWith("image/")) mode = "image";
  else if (mime === "application/pdf" || lowerName.endsWith(".pdf")) mode = "pdf";
  else if (mime === "text/markdown" || lowerName.endsWith(".md") || lowerName.endsWith(".markdown")) mode = "markdown";
  else if (mime === "text/html" || lowerName.endsWith(".html") || lowerName.endsWith(".htm")) mode = "html";
  else if (mime === "text/csv" || lowerName.endsWith(".csv") || lowerName.endsWith(".xlsx")) mode = "spreadsheet";
  else if (
    mime === "application/json" ||
    lowerName.endsWith(".json") ||
    lowerName.endsWith(".ts") ||
    lowerName.endsWith(".js") ||
    lowerName.endsWith(".py")
  ) {
    mode = "code";
  } else if (mime.startsWith("text/")) {
    try {
      const decoded = new TextDecoder("utf-8", { fatal: true }).decode(loaded.bytes);
      return { textPreview: { name: loaded.fileName, text: decoded } };
    } catch {
      mode = "download";
    }
  }
  return {
    file: {
      mode,
      name: loaded.fileName,
      bytes: loaded.bytes,
      byteLength: loaded.byteLength,
    },
  };
}

/** Scope ends on task change, close, or revocation, including while Android's picker is open. */
function useTaskFilePreview(store: BotStore | null | undefined, taskId: string | undefined,
  showToast: (text: string, tone: "warn" | "success") => void) {
  const [preview, setPreview] = useState<{
    snapshotId: string;
    error?: string;
    loaded?: BotTaskFileContent;
    file?: PreviewFile;
    textPreview?: { name: string; text: string };
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const request = useRef(0);
  const close = useCallback(() => {
    request.current++;
    setPreview(null);
    setSaving(false);
  }, []);
  useLayoutEffect(() => {
    close();
    return () => { request.current++; };
  }, [store, taskId, close]);
  const stale = !!preview?.loaded && !preview.loaded.isCurrent();
  useLayoutEffect(() => { if (stale) close(); }, [stale, close]);

  const save = useCallback(async (content: BotTaskFileContent, id: number) => {
    const current = () => request.current === id && content.isCurrent();
    if (!current()) return;
    setSaving(true);
    try {
      const saved = await saveBytesToPhone(content.name, content.bytes, content.mime, current);
      if (saved && current()) showToast("已保存到所选手机文件夹（独立副本）", "success");
    } catch {
      if (current()) showToast("未能保存文件，请重试", "warn");
    } finally {
      if (request.current === id) setSaving(false);
    }
  }, [showToast]);

  const read = useCallback(async (snapshotId: string, mode: "preview" | "save") => {
    if (!store || !taskId || saving) return;
    const id = ++request.current;
    if (mode === "preview") setPreview({ snapshotId });
    const result = await store.readTaskFile(snapshotId);
    if (request.current !== id) return;
    if (!result.ok) {
      if (result.code === "turn/cancelled") close();
      else if (mode === "preview") setPreview({ snapshotId, error: result.message });
      else showToast(result.message, "warn");
      return;
    }
    const loaded = result.value;
    if (loaded.taskId !== taskId || !loaded.isCurrent()) return close();
    if (mode === "save") return save(loaded, id);
    setPreview({ snapshotId, loaded, ...resolveDeliverablePreview({
      fileName: loaded.name, mimeType: loaded.mime, bytes: loaded.bytes, byteLength: loaded.bytes.byteLength,
    }) });
  }, [store, taskId, saving, close, save, showToast]);

  const confirm = () => {
    const loaded = preview?.loaded;
    if (!loaded || saving || !loaded.isCurrent()) return;
    const id = request.current;
    Alert.alert("保存到手机？", `${TASK_FILE_SAVE_WARNING}。`, [
      { text: "取消", style: "cancel" },
      { text: "继续保存", onPress: () => void save(loaded, id) },
    ]);
  };
  return { preview: stale ? null : preview, saving, read, confirm, close };
}

function deriveBotStatus(input: {
  connectionState: NonNullable<BotStoreSnapshot["active"]>["connectionState"] | undefined;
  offlineReadOnly: boolean;
  gatewayPresence?: "online" | "offline" | "unknown" | undefined;
  hasPendingConfirm: boolean;
  hasUnknownTurn: boolean;
  streaming: NonNullable<BotStoreSnapshot["active"]>["streaming"] | undefined;
}): { label: string; tone: "online" | "warn" | "danger" | "muted"; thinking?: true } {
  const { connectionState, offlineReadOnly, gatewayPresence, hasPendingConfirm, hasUnknownTurn, streaming } = input;
  if (connectionState === "revoked") return { label: "权限已收回", tone: "danger" };
  if (connectionState === "error") return { label: "连接异常", tone: "danger" };
  if (connectionState === "connecting") return { label: "正在连接…", tone: "muted" };
  if (connectionState === "reconnecting") return { label: "正在重连续流…", tone: "warn" };
  if (offlineReadOnly || connectionState === "offline") return { label: "离线只读", tone: "muted" };
  if (hasUnknownTurn) return { label: "结果待核对", tone: "warn" };
  if (hasPendingConfirm) return { label: "等待确认", tone: "warn" };
  if (streaming) {
    if (streaming.tools.some(t => t.phase === "started" || t.phase === "progress")) return { label: "正在处理…", tone: "muted" };
    if (!streaming.text.trim() && streaming.thinking) {
      return { label: "正在思考…", tone: "muted", thinking: true };
    }
    return { label: "正在回复…", tone: "muted" };
  }
  if (connectionState === "connected") {
    if (gatewayPresence === "offline") return { label: "直连在线 · 网关未上报", tone: "warn" };
    return { label: "在线", tone: "online" };
  }
  return { label: "未连接", tone: "muted" };
}

const MAX_BOT_TURN_TEXT = 64_000; // bot/turn/send counts the encoded text, including quotes.

function ReplySuggestions({ store, messageId, operationTurn, onInvoke, thread }: {
  store: BotStore; messageId?: string; operationTurn?: string;
  onInvoke: (action: BotWireAction) => void;
  thread?: { label: string; onPress: () => void; onDismiss: () => void };
}) {
  const items = useSyncExternalStore(store.replyActions.subscribe, store.replyActions.get);
  const source = items[0]?.source;
  const matches = source?.sourceKind === "operation" ? source.turnId === operationTurn : source?.sourceMessageId === messageId;
  return <ReplyActionStrip items={matches ? items : []} onInvoke={onInvoke}
    thread={matches || items.length < BOT_REPLY_ACTION_MAX_ITEMS ? thread : undefined} />;
}

export function BotChatScreen({ nodeId, botId, personalScope, initialSettings, onShowChat, onOpenWorkBot, onOpenDshReceipt, onOpenDshFile, approvalNavigation, covered: behindDsh = false }: BotChatScreenProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { settings, reduceMotion } = useTheme();
  const insets = useScreenInsets();
  const { width: windowWidth } = useWindowDimensions();
  const wideHeader = windowWidth >= 520;
  const back = useAppStore(state => state.back);
  const showToast = useAppStore(state => state.showToast);
  const {
    botStore,
    pluginClipboard,
    openConnections,
    platformAccount,
    platformBusiness,
    platformOverlay,
    settingsStore,
  } = useAppStore(state => state.deps);
  const paint = useMemo(() => PRIVATE_CHAT_V2 && botStore ? replyPaintStore(botStore) : null, [botStore, nodeId, botId]);
  const snapshot = useSyncExternalStore(paint?.subscribe ?? botStore?.subscribe ?? noSubscription,
    paint?.getSnapshot ?? botStore?.getSnapshot ?? noSnapshot);
  const businessSnapshot = useSyncExternalStore(
    platformBusiness?.subscribe ?? noSubscription,
    platformBusiness?.getSnapshot ?? noBusinessSnapshot,
  );
  const active =
    snapshot?.active && snapshot.active.nodeId === nodeId && snapshot.active.botId === botId
      ? snapshot.active
      : null;

  const session = platformAccount?.getAuthorizedSession() ?? null;
  const { store: prefsStore, prefs } = useBotHomePrefs(
    settingsStore,
    session ? { platformOrigin: session.platformOrigin, accountId: session.accountId } : null,
  );
  const currentBotKey = botPrefKey(nodeId, botId);

  const liveEntry = snapshot?.bots.find(item => item.nodeId === nodeId && item.bot.botId === botId);
  const cachedEntry = snapshot?.cachedBots.find(item => item.nodeId === nodeId && item.botId === botId);
  const personal = snapshot?.personal;
  const personalItem = personal?.directory?.bots.find(item => item.nodeId === nodeId && item.botId === botId);
  const lifecycle = personalItem?.state ?? (personalScope === undefined ? undefined : "unverified");
  const canConnect = lifecycle === undefined || lifecycle === "ready";
  const ownerScope = personal?.scope ?? null;
  const canManagePersonal = Boolean(personalItem) && ownerScope !== null &&
    (lifecycle === "ready" || lifecycle === "failed" || lifecycle === "disabled");
  const revoked = active?.connectionState === "revoked";
  const canOpenSettings = !revoked && (personalItem ? canManagePersonal : canConnect && !!(liveEntry || cachedEntry || active));
  const connectChat = canConnect && (!initialSettings || canOpenSettings);

  // A notification can replace a settings-only route with the same Bot without remounting the screen.
  const [chatSettingsOpen, setChatSettingsOpen] = useState(false);
  const detailsOpen = canOpenSettings && (initialSettings === true || chatSettingsOpen);
  const fromHome = useRef(initialSettings);
  useLayoutEffect(() => { fromHome.current = initialSettings; }, [initialSettings]);
  const [quickOpen, setQuickOpen] = useState(false);
  const [startInMemory, setStartInMemory] = useState(false);
  const [chatConnector, setChatConnector] = useState<BotConnectorRoute | null>(null);
  const [fallbackDetailsPage, setFallbackDetailsPage] = useState<"menu" | "memory" | "devices" | "more" | "computer" | BotConnectorRoute>("menu");
  const [fallbackComputerBusy, setFallbackComputerBusy] = useState(false);
  const [fallbackComputerError, setFallbackComputerError] = useState<string | null>(null);
  const [deliverablesSheetOpen, setDeliverablesSheetOpen] = useState(false);
  const [composing, setComposing] = useState(false);
  const [listening, setListening] = useState(false);
  const [drafts, setDrafts] = useState(() => new Map<string, string>());
  const draftRevision = useRef(0);
  const sendingDraft = useRef(false);

  const [attachmentDrafts, setAttachmentDrafts] = useState<readonly BotAttachmentDraft[]>([]);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const attachmentUpload = useRef<AbortController | null>(null);
  const attachmentPickerOpen = useRef(false);
  const attachments = useMemo(() => attachmentDrafts.flatMap(item => item.ref ? [item.ref] : []), [attachmentDrafts]);
  const hasFailedAttachment = attachmentDrafts.some(item => item.upload?.status === "failed");
  const [attachmentSheetOpen, setAttachmentSheetOpen] = useState(false);
  const [approvalSheetOpen, setApprovalSheetOpen] = useState(false);
  const [selectionOpen, setSelectionOpen] = useState(false);
  const [modelPickerContext, setModelPickerContext] = useState<BotContextV1 | null>(null);
  const [schedulesOpen, setSchedulesOpen] = useState(false);
  const [queueContext, setQueueContext] = useState<BotContextV1 | null>(null);
  const [taskCenterRequested, setTaskCenterOpen] = useState(false);
  const [threadsOpen, setThreadsOpen] = useState(false);
  const [memoryScreen, setMemoryScreen] = useState<{ visible: boolean; scope: BotMemoryScope }>({
    visible: false,
    scope: "account",
  });
  const [skillsOpen, setSkillsOpen] = useState(false);
  // P7 spaces (only rendered when the connection negotiated `bot/v1/spaces`).
  const [spacesScreenOpen, setSpacesScreenOpen] = useState(false);
  const [knowledgeEntry, setKnowledgeEntry] = useState<ChatNote | null>();
  const [review, setReview] = useState<KnowledgeReview>();
  const creatingCitation = useRef(false);
  const openKnowledge = useCallback((note?: ChatNote) => {
    Keyboard.dismiss();
    setQuickOpen(false);
    setKnowledgeEntry(note ?? null);
    setSpacesScreenOpen(true);
  }, []);
  const [spacePickerOpen, setSpacePickerOpen] = useState(false);
  const [transferSheetOpen, setTransferSheetOpen] = useState(false);
  const spacesSnapshot = useSyncExternalStore(botStore?.spaces.subscribe ?? noSubscription, botStore?.spaces.getSnapshot ?? noSpacesSnapshot);
  const knowledge = useSyncExternalStore(botStore?.knowledge.subscribe ?? noSubscription, botStore?.knowledge.getSnapshot ?? noKnowledgeSnapshot);
  const draftOwner = JSON.stringify([session?.platformOrigin, session?.accountId, platformAccount?.currentGeneration(), nodeId, botId]);
  const privateDrafts = usePrivateDrafts(PRIVATE_CHAT_V2 ? botStore : undefined, draftOwner);
  const getDispatchSnapshot = useCallback(
    () => (DISPATCH_CONFIG && botStore ? botStore.privateDispatch.getSnapshot() : null),
    [botStore],
  );
  const subscribeDispatch = useCallback(
    (fn: () => void) => (DISPATCH_CONFIG && botStore ? botStore.privateDispatch.subscribe(fn) : () => {}),
    [botStore],
  );
  const privateDispatchSnap = useSyncExternalStore(subscribeDispatch, getDispatchSnapshot);
  const [directDispatchOpen, setDirectDispatchOpen] = useState(false);
  const [directDispatchText, setDirectDispatchText] = useState("");
  const [focusRequest, requestFocus] = useState(0);
  const [inbox, setInbox] = useState<"todo" | "overview">();
  const [taskPage, setTaskPage] = useState<{ context: BotContextV1; turnId: string; initialId: string; full: boolean;
    returnTo: "inbox" | "home" | "chat" }>();
  const privateScope = PRIVATE_CHAT_V2 ? botStore?.privateDraftScope() ?? null : null;
  useOutcomeDraft(privateDrafts, privateScope);
  useLayoutEffect(() => { setInbox(undefined); setTaskPage(undefined); }, [nodeId, botId, active?.connectionSerial]);
  useLayoutEffect(() => {
    setDirectDispatchOpen(false);
    setDirectDispatchText("");
    requestFocus(0);
  }, [privateScope, active?.connectionSerial]);
  const privateBusy = useSyncExternalStore(privateDrafts.subscribe, privateDrafts.hasContent);
  const draftKey = useCallback((thread: string | null) => {
    const route = thread ? botStore?.spaces.getSnapshot().threadRoutes[thread] : undefined;
    return JSON.stringify([draftOwner, thread, route?.spaceId, route?.contextId]);
  }, [draftOwner, botStore]);
  const draftScope = draftKey(active?.activeThreadId ?? active?.context?.threadId ?? null);
  const draft = drafts.get(draftScope) ?? "";
  const composer = useMemo(() => decodeQuotes(draft), [draft]);
  const draftRef = useRef({ scope: draftScope, composer });
  useLayoutEffect(() => { draftRef.current = { scope: draftScope, composer }; }, [draftScope, composer]);
  useLayoutEffect(() => { setDrafts(new Map()); }, [draftOwner]);
  const [computerModalOpen, setComputerModalOpen] = useState(false);
  const [computerApproval, setComputerApproval] = useState<{ id: string; binding: string; revision: number }>();
  const [appForeground, setAppForeground] = useState(() => AppState.currentState === "active");
  const [computerSupport] = useState(() => getNativeBotComputerSupport());
  const overlayState = useSyncExternalStore(
    platformOverlay?.subscribe ?? noSubscription,
    platformOverlay?.getSnapshot ?? defaultOverlaySnapshot,
  );
  const [liveThumb, setLiveThumb] = useState<{ turnId: string; dataUri: string } | null>(null);
  const [thumbSyncing, setThumbSyncing] = useState(false);
  const previewRequest = useRef<AbortController | null>(null);
  const [savingDeliverable, setSavingDeliverable] = useState(false);
  const [previewNotice, setPreviewNotice] = useState<string | undefined>(undefined);
  const [attachmentPreview, setAttachmentPreview] = useState<{
    visible: boolean;
    name: string;
    entry: ImageThumbnailEntry | null;
    notice?: string | undefined;
    saving?: boolean;
  }>({ visible: false, name: "", entry: null });
  const [previewState, setPreviewState] = useState<{
    request?: AbortController;
    visible: boolean;
    summary: BotDeliverableSummary | null;
    loading: boolean;
    loaded: BotLoadedDeliverable | null;
    file: PreviewFile | null;
    textPreview: { name: string; text: string } | null;
    error: string | null;
  }>({ visible: false, summary: null, loading: false, loaded: null, file: null, textPreview: null, error: null });

  const transcriptRef = useRef<FlatList<BotTranscriptRow>>(null);
  const [activeTurnIndex, setActiveTurnIndex] = useState(-1);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      attachmentUpload.current?.abort();
    };
  }, []);

  const [homeLocation, setHomeLocation] = useState<{ target: BotHomeTarget; context: BotContextV1 }>();
  useEffect(() => {
    if (!botStore || !connectChat) return;
    const target = botStore.takeHomeTask?.(nodeId, botId);
    setLocatingHome(!!target && !approvalNavigation && !initialSettings);
    const controller = new AbortController();
    const opened = botStore.openBot(nodeId, botId);
    if (target && !approvalNavigation && !initialSettings) {
      void opened.then(() => botStore.locateHomeTask(target, controller.signal)).catch(() => false).then(found => {
        if (controller.signal.aborted || !mounted.current) return;
        setLocatingHome(false);
        if (AppState.currentState !== "active") return;
        const context = botStore.getSnapshot().active?.context;
        if (found && context) setHomeLocation({ target, context });
        else showToast("无法核实原任务或审批，请返回刷新", "warn");
      });
    }
    return () => {
      controller.abort();
      botStore.closeBot();
    };
  }, [botStore, nodeId, botId, connectChat]);

  useEffect(() => {
    if (!canConnect) void botStore?.refreshPersonalDirectory();
  }, [botStore, canConnect]);

  const updateDraft = useCallback((next: string, scope = draftScope) => {
    draftRevision.current += 1;
    setDrafts(previous => {
      const result = new Map(previous);
      if (next) result.set(scope, next); else result.delete(scope);
      return result;
    });
  }, [draftScope]);
  const editText = useCallback((text: string) => {
    if (draftRef.current.scope === draftScope) updateDraft(encodeQuotes(text, draftRef.current.composer.quotes));
  }, [draftScope, updateDraft]);

  // Native speech-to-draft session, strictly scoped to this Bot conversation.
  const speechSession = useMemo(() => {
    const input = createNativeSpeechInput(PRIVATE_CHAT_V2 ? {} : getNativeModule());
    return input.createSession({
      readDraft: () => ({
        scope: draftScope,
        revision: draftRevision.current,
        text: draftRef.current.composer.text,
      }),
      applyDraft: editText,
      foreground: AppState.currentState === "active",
    });
  }, [draftScope, editText]);

  const speechState = useSyncExternalStore(speechSession.subscribe, speechSession.getSnapshot);
  const voiceBusy = speechState.phase === "listening" || speechState.phase === "starting" || speechState.phase === "transcribing";

  useEffect(() => {
    if (!PRIVATE_CHAT_V2) void speechSession.refresh();
    const sub = AppState.addEventListener("change", next => {
      const fg = next === "active";
      setAppForeground(fg);
      if (!PRIVATE_CHAT_V2) speechSession.setForeground(fg);
    });
    return () => {
      sub.remove();
      speechSession.dispose();
    };
  }, [speechSession]);

  useEffect(() => {
    if (PRIVATE_CHAT_V2 || !speechState.error) return;
    showToast(dictationErrorMessage(speechState.error), "warn");
  }, [speechState.error, showToast]);

  const handleCopyText = useMemo(() => !pluginClipboard || pluginClipboard.available === false ? undefined :
    (value: string) => {
      const result = pluginClipboard.copy(value, Date.now() + 3_000);
      void result.then(
        () => showToast("已复制到剪贴板", "success"),
        () => showToast("复制失败", "warn"),
      );
      return result;
    },
    [pluginClipboard, showToast],
  );

  const isConnected = active?.connectionState === "connected";
  const offlineReadOnly = active?.offlineReadOnly === true;
  const canManageDsh = !!active?.context && botStore?.isCurrentDshConnection(active.context) === true;
  const [locatingHome, setLocatingHome] = useState(false);
  const dshContext = appForeground && canManageDsh ? active.context : null;
  const botHosts = dshContext && active?.dshAccess?.context === dshContext ? active.dshAccess.hosts : null;
  const dshThread = active?.activeThreadId ?? dshContext?.threadId ?? "";
  const hasPersonalAccess = dshContext?.personal === true && dshContext.negotiatedCaps.includes(BOT_CAP_PERSONAL);
  const canConfirmPersonal = hasPersonalAccess && supportsBotRouteOptions(dshContext);
  const approvalThreadId = active?.activeThreadId ?? active?.context?.threadId;
  const threadConfirmations = useMemo(() => (active?.pendingConfirmations ?? []).filter(entry => !PRIVATE_CHAT_V2
    || (approvalThreadId && botStore?.isApprovalInThread(entry.confirmation.turnId, approvalThreadId))),
    [active?.pendingConfirmations, active?.streaming?.turnId, approvalThreadId, botStore]);
  const dshApproval = threadConfirmations.find(c => isBotDshTool(c.confirmation.toolName)
    && (c.confirmation.toolName !== "bot_dsh_personal" || canConfirmPersonal))?.confirmation;
  const dshTurn = dshApproval?.turnId ?? active?.streaming?.turnId;
  const dshSpace = (dshTurn && spacesSnapshot.turnRoutes[dshTurn]?.spaceId) || botStore?.spaces.sendTarget(dshThread)
    || spacesSnapshot.threadRoutes[dshThread]?.spaceId;
  const spaceRevision = spacesSnapshot.items.find(item => item.spaceId === dshSpace)?.revision;
  const [spaceAccess, setSpaceAccess] = useState<{ context: BotContextV1; space: string; revision: number; hosts: ReadonlySet<string>; source: ReadonlySet<string> } | null>(null);
  const dshHosts = !dshSpace ? botHosts : spaceAccess && spaceAccess.context === dshContext && spaceAccess.source === botHosts
    && spaceAccess.space === dshSpace && spaceAccess.revision === spaceRevision ? spaceAccess.hosts : null;
  const dshAuthorized = !!dshHosts?.size;
  const dispatchScope = useMemo(() => ({ hosts: dshHosts, threadId: dshThread, spaceId: dshSpace }), [dshHosts, dshThread, dshSpace]);
  const dispatchSheet = privateDispatchSnap && ((privateDispatchSnap.sheet.preview && !visibleDispatch(privateDispatchSnap.sheet.preview, dispatchScope))
    || (privateDispatchSnap.sheet.plan && !visiblePlan(privateDispatchSnap.sheet.plan, privateDispatchSnap, dispatchScope)))
    ? undefined : privateDispatchSnap?.sheet;
  const routeChoice = dshContext && active?.connectionState === "connected" && !active.offlineReadOnly
    && (dshSpace ? dshAuthorized : botHosts?.size !== 0) ? active.routeChoice : null;
  const hasDshReceipt = useMemo(() => active?.messages.some(message => message.dshDispatches?.length
    && (dshSpace || !botStore?.spaces.messageRoute(message.messageId))), [active?.messages, botStore, dshSpace, spacesSnapshot.turnRoutes]);
  const needsDsh = detailsOpen || taskCenterRequested || (PRIVATE_CHAT_V2 && dshContext?.dshDispatch === true && !dshSpace && !botHosts)
    || !!active?.tasks.items.length || !!active?.tasks.summaryItems.length
    || !!dshApproval || !!(dshSpace && (active?.routeChoice || privateDispatchSnap?.sheet.preview))
    || !PRIVATE_CHAT_V2 && active?.streaming?.tools.some(tool => tool.toolName !== "bot_resolve_execution_target" && isBotDshTool(tool.toolName)
      && (tool.toolName !== "bot_dsh_personal" || hasPersonalAccess)) || hasDshReceipt;
  const coordSnapshot = useSyncExternalStore(botStore?.coord?.subscribe ?? noSubscription, botStore?.coord?.getSnapshot ?? (() => null));
  const coord = appForeground && !revoked && active && !dshSpace && coordSnapshot?.nodeId === nodeId && coordSnapshot.botId === botId
    && coordSnapshot.threadId === (active.activeThreadId ?? active.context?.threadId) ? coordSnapshot : null;
  const coordHosts = coord?.online ? dshHosts : active?.dshAccess?.context === active?.context ? active?.dshAccess?.hosts : null;
  const coordPending = coord?.pending.filter(p => coordHosts?.has(p.preview.hostId) && !spacesSnapshot.turnRoutes[p.turnId]?.spaceId
    && !active?.privateChecking?.includes(p.confirmId)) ?? [];
  const checkingTopicAccess = dshContext?.coordTopics === true && !dshSpace && !botHosts
    && active?.connectionState === "connected" && !active.offlineReadOnly;
  const needsAccess = needsDsh || checkingTopicAccess || !!coord?.pending.length || !!coord?.goals.some(g => g.items.some(i => i.receipt));
  useEffect(() => {
    // The original-task locator checks access itself. Competing list requests cancel each other.
    if (!dshContext || !botStore || !needsAccess || (locatingHome && !botHosts)) return;
    const controller = new AbortController();
    // The node's account-wide list probes hosts. Never use it for discovery inside a routed space.
    if (dshSpace) {
      setSpaceAccess(null);
      if (!botHosts?.size || !platformAccount || !spaceRevision) return;
      void platformAccount.listBotSpacePolicies({ nodeId, botId, registrationId: dshContext.registrationId }, controller.signal).then(result => {
        if (!result.ok || !result.value || controller.signal.aborted || !botStore.isCurrentDshConnection(dshContext)) return;
        const hosts = scopedDshHosts(botHosts, result.value.items, botId, dshSpace, spaceRevision);
        setSpaceAccess({ context: dshContext, space: dshSpace, revision: spaceRevision, hosts, source: botHosts });
      }).catch(() => {});
    } else {
      void botStore.dshConnection(dshContext, { action: "list" }, controller.signal).catch(() => {});
    }
    return () => controller.abort();
  }, [botStore, dshContext, needsAccess, detailsOpen, dshSpace, spaceRevision, dshSpace ? botHosts : null, platformAccount, nodeId, botId, dshApproval?.confirmId, locatingHome]);
  const taskCenterOpen = dshAuthorized && taskCenterRequested;
  const coordCenter = useSyncExternalStore(botStore?.coordCenter.subscribe ?? noSubscription,
    botStore?.coordCenter.getSnapshot ?? (() => null));
  const work = botStore?.work;
  const workState = useSyncExternalStore(work?.subscribe ?? noSubscription, work?.getSnapshot ?? (() => null));
  const coordTopics = dshAuthorized && !dshSpace && botStore?.supportsCoordTopics() === true;
  const topicAccessNotice = checkingTopicAccess && coordCenter?.error && !coordCenter.detail && !coordCenter.answer && !coordCenter.goals.length;
  const currentTopics = () => {
    const current = botStore?.getSnapshot().active;
    return coordTopics && current?.context === dshContext && current?.dshAccess?.hosts === dshHosts
      && (current?.activeThreadId ?? current?.context?.threadId) === dshThread && botStore?.supportsCoordTopics() === true;
  };
  useEffect(() => { if (!dshAuthorized) setTaskCenterOpen(false); }, [dshAuthorized]);
  const eligibleConfirmations = useMemo(() => threadConfirmations.filter(entry =>
    !isBotDshTool(entry.confirmation.toolName) || ((entry.confirmation.toolName !== "bot_dsh_personal" || canConfirmPersonal)
      && dshHosts?.has(botDshApprovalTarget(entry.confirmation)?.hostId ?? "")
      && (spacesSnapshot.turnRoutes[entry.confirmation.turnId]?.spaceId ?? spacesSnapshot.threadRoutes[dshThread]?.spaceId) === dshSpace)),
    [threadConfirmations, canConfirmPersonal, dshHosts, dshSpace, dshThread, spacesSnapshot.turnRoutes, spacesSnapshot.threadRoutes]);
  const allowLookup = PRIVATE_CHAT_V2 && isConnected && !offlineReadOnly && !!active?.context && supportsBotPrivateApproval(active.context);
  const dispatchConfigEnabled = DISPATCH_CONFIG && !!botStore && isConnected && !offlineReadOnly && supportsBotDispatchConfig(active?.context);
  useEffect(() => {
    if (!DISPATCH_CONFIG || !botStore) return;
    botStore.setPrivateDispatchHandlers({
      onError: message => {
        if (message) showToast(message, "warn");
      },
      onOpenWorkbench: coord => {
        if (dshAuthorized && dshHosts?.has(coord.hostId)) {
          showToast("正在打开工作台会话…", "info");
          onOpenDshReceipt(coord);
          return;
        }
        // If host access cache was not yet loaded (e.g. initial connect raced), refresh once before denying.
        if (dshContext && !dshSpace) {
          showToast("正在校验电脑访问权限…", "info");
          void botStore.dshConnection(dshContext, { action: "list" }).then(view => {
            if (!mounted.current) return;
            if (view.botEnabled && view.hosts.some(h => h.hostId === coord.hostId)) {
              showToast("正在打开工作台会话…", "info");
              onOpenDshReceipt(coord);
            } else {
              showToast("当前账号无权打开该电脑会话", "warn");
            }
          }).catch(() => {
            if (mounted.current) showToast("当前账号无权打开该电脑会话", "warn");
          });
          return;
        }
        showToast("当前账号无权打开该电脑会话", "warn");
      },
      onOpenFile: (coord, retry, current) => {
        if (!dshAuthorized || !dshHosts?.has(coord.hostId)) {
          showToast("当前账号无权读取该交付文件", "warn");
          return;
        }
        if (!onOpenDshFile) {
          showToast("当前入口不支持读取交付文件", "warn");
          return;
        }
        onOpenDshFile(coord, () => {
          const access = botStore.getSnapshot().active?.dshAccess;
          return current() && access?.context === dshContext && access.hosts.has(coord.hostId)
            && (!dshSpace || (access.hosts === botHosts
              && botStore.spaces.getSnapshot().items.find(item => item.spaceId === dshSpace)?.revision === spaceRevision));
        }, retry);
      },
    });
    return () => botStore.setPrivateDispatchHandlers({});
  }, [botStore, botHosts, dshAuthorized, dshContext, dshHosts, dshSpace, spaceRevision, onOpenDshReceipt, onOpenDshFile, showToast]);

  const dispatchTaskList = useMemo(() => dispatchConfigEnabled && privateDispatchSnap && dshHosts
    ? Object.values(privateDispatchSnap.tasks).filter(task => visibleDispatch(task, dispatchScope)).sort((a, b) => b.updatedAt - a.updatedAt) : [],
  [dispatchConfigEnabled, privateDispatchSnap, dshHosts, dispatchScope]);

  // Foreground read-only polling for active dispatched tasks so status & verification update automatically without manual taps.
  const activeInspectTargets = useMemo(() => {
    return dispatchTaskList
      .filter(task =>
        (task.delivery === "accepted" && (task.result === "running" || task.result === "pending" || task.result === "needs_user"))
        || (task.delivery === "queued" && task.result === "pending")
        || task.delivery === "creating" || task.delivery === "configuring" || task.delivery === "sending",
      )
      .map(task => `${task.dispatchId}:${task.attemptId}`)
      .sort()
      .join("|");
  }, [dispatchTaskList]);

  useEffect(() => {
    if (!DISPATCH_CONFIG || !botStore || !isConnected || offlineReadOnly || !appForeground || !activeInspectTargets) return;
    let cancelled = false;
    const targets = activeInspectTargets.split("|").map(entry => {
      const idx = entry.indexOf(":");
      return { dispatchId: entry.slice(0, idx), attemptId: entry.slice(idx + 1) };
    });
    const pollOnce = () => {
      if (cancelled) return;
      for (const target of targets) {
        void botStore.privateDispatch.inspectTask(target.dispatchId, target.attemptId, { silent: true });
      }
    };
    const firstTimer = setTimeout(pollOnce, 1200);
    const interval = setInterval(pollOnce, 3000);
    return () => {
      cancelled = true;
      clearTimeout(firstTimer);
      clearInterval(interval);
    };
  }, [activeInspectTargets, appForeground, botStore, isConnected, offlineReadOnly]);
  const privateCards = allowLookup ? active?.privateCards : undefined;
  const visibleConfirmations = useMemo(() => !PRIVATE_CHAT_V2 ? eligibleConfirmations : eligibleConfirmations.filter(entry =>
    isConnected && !offlineReadOnly && active?.context && usesLiveConfirmation(active.context, entry.confirmation)
    && !privateCards?.some(card => card.confirmId === entry.confirmation.confirmId)),
    [eligibleConfirmations, privateCards, active?.context, isConnected, offlineReadOnly]);
  const pending = usePendingApprovalIds(PRIVATE_CHAT_V2 && active ? botStore ?? undefined : undefined, visibleConfirmations);
  const canManageComputerSettings = canManageBotComputerSettings(active?.context, active?.computer, revoked);
  const canShowComputerEntry = shouldShowBotComputerEntry(active?.context, active?.computer, revoked);
  const computerCapsule = canShowComputerEntry
    ? describeBotComputerCapsule(active?.computer, active?.computerStateMode, botId)
    : null;
  const computerStatusStrip = canShowComputerEntry
    ? describeBotComputerStatusStrip(active?.computer, active?.computerStateMode, active?.computerStateReason, botId)
    : null;
  const streamingComputerTools = useMemo(
    () => (active?.streaming?.tools ?? []).filter(t => isBotComputerToolName(t.toolName)),
    [active?.streaming?.tools],
  );
  const isThisBotOperatingMac =
    active?.computerStateMode === "bot_active" &&
    (!active.computer?.activeOwnerBotId || active.computer.activeOwnerBotId === botId);
  const streamingHasComputerActivity = Boolean(
    canShowComputerEntry &&
    active?.streaming &&
    (streamingComputerTools.length > 0 ||
      isThisBotOperatingMac ||
      active.computerStateMode === "human_takeover"),
  );
  const latestLiveComputerRecord = useMemo(
    () => (active?.computerTurnRecords ?? []).find(record => record.live) ?? null,
    [active?.computerTurnRecords],
  );
  const computerRecordByMessageId = useMemo(
    () => new Map((active?.computerTurnRecords ?? []).map(record => [record.messageId, record] as const)),
    [active?.computerTurnRecords],
  );
  const preferChrome = streamingHasComputerActivity
    ? isChromeTool(streamingComputerTools.at(-1)?.toolName)
    : latestLiveComputerRecord?.browser === true;
  const activeThumbnailTurnId = preferChrome ? null : streamingHasComputerActivity
    ? (active?.streaming?.turnId ?? null)
    : latestLiveComputerRecord?.turnId ?? null;
  const inlineComputer = prefs.inlineComputerKeys.includes(currentBotKey);
  const previewSetting = prefsStore && <View style={{ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 54 }}>
    <View style={{ flex: 1 }}>
      <Text style={text(fonts.body, { color: colors.text })}>在聊天中自动显示电脑画面</Text>
      <Text style={text(fonts.tiny, { color: colors.textSecondary })}>关闭时可按需全屏查看</Text>
    </View>
    <CodexSwitch accessibilityLabel="在聊天中自动显示电脑画面" value={inlineComputer}
      onValueChange={value => void prefsStore.setInlineComputer(currentBotKey, value).catch(() => showToast("保存电脑画面设置失败", "error"))} />
  </View>;
  const canPollInlineThumbnail = Boolean(
    inlineComputer && !behindDsh && !preferChrome &&
    botStore &&
    canShowComputerEntry &&
    isConnected &&
    !revoked &&
    !computerModalOpen &&
    appForeground &&
    computerSupport.snapshotSupported &&
    (platformOverlay === undefined || overlayState === "ready") &&
    active?.computer?.daemonOnline &&
    !active.computer.screenLocked &&
    active.computer.tccReady &&
    streamingHasComputerActivity &&
    active?.streaming?.turnId,
  );
  const openComputerModal = useCallback(() => {
    Keyboard.dismiss();
    setComputerApproval(undefined);
    if (isConnected && botStore) void botStore.refreshComputerStatus().catch(() => undefined);
    setComputerModalOpen(true);
  }, [botStore, isConnected]);

  const screenCard = computerApproval && appForeground && !behindDsh && allowLookup
    ? currentApproval(active, computerApproval.id) : undefined;
  const showScreenCard = screenCard && screenCard.turnId === active?.streaming?.turnId
    && screenCard.revision === computerApproval?.revision && confirmationBinding(screenCard) === computerApproval.binding
    && (screenCard.review?.hostId || eligibleConfirmations.some(({ confirmation }) => isBotComputerToolName(confirmation.toolName)
      && confirmationBinding(confirmation) === computerApproval.binding));
  useLayoutEffect(() => { setComputerApproval(undefined); setComputerModalOpen(false); }, [nodeId, botId, active?.connectionSerial, active?.activeThreadId]);

  // Wipe volatile in-memory thumbnail immediately when the live turn expires or session changes.
  useEffect(() => {
    if (!inlineComputer || !appForeground || !canShowComputerEntry || revoked || !isConnected || !activeThumbnailTurnId
      || !active?.computer?.daemonOnline || active.computer.screenLocked || !active.computer.tccReady) {
      setLiveThumb(null);
      return;
    }
    setLiveThumb(prev => (prev && prev.turnId !== activeThumbnailTurnId ? null : prev));
  }, [activeThumbnailTurnId, canShowComputerEntry, isConnected, revoked, inlineComputer, appForeground, active?.computer]);

  // Periodically sync downscaled 480px JPEG thumbnails strictly in volatile RAM while Bot operates Mac
  // and Tailnet is ALREADY ready (never auto-activates Tailscale for pure-Bot accounts).
  useEffect(() => {
    const turnId = active?.streaming?.turnId ?? null;
    if (!canPollInlineThumbnail || !turnId || !botStore) {
      setThumbSyncing(false);
      return;
    }
    let cancelled = false;
    let localSessionId: string | null = null;
    let streamSessionId: string | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let lastSeq = 0;

    const cleanup = () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (localSessionId) {
        const localId = localSessionId;
        localSessionId = null;
        void stopNativeBotComputerStream(localId);
      }
      if (streamSessionId) {
        const remoteId = streamSessionId;
        streamSessionId = null;
        void botStore.closeComputerStream(remoteId).catch(() => undefined);
      }
      if (!cancelled) setThumbSyncing(false);
    };

    void (async () => {
      try {
        const opened = await botStore.openComputerStream();
        if (cancelled) {
          void botStore.closeComputerStream(opened.sessionId).catch(() => undefined);
          return;
        }
        streamSessionId = opened.sessionId;
        const started = await startNativeBotComputerSnapshot({
          tailnetUrl: opened.tailnetUrl,
          expectedSpkiB64: opened.tlsSpkiSha256B64,
          sessionId: opened.sessionId,
          ticket: opened.ticket,
          generation: platformAccount?.currentGeneration() ?? null,
        });
        localSessionId = started?.localSessionId ?? null;
        if (cancelled || !started) {
          cleanup();
          return;
        }
        setThumbSyncing(true);

        const pollOnce = async () => {
          if (cancelled || !localSessionId) return;
          const res = await pollNativeBotComputerSnapshot(localSessionId, lastSeq).catch(() => null);
          if (cancelled || !res) return;
          if (res.status === "closed") {
            cleanup();
            return;
          }
          if (res.status === "ready" && res.seq > lastSeq) {
            lastSeq = res.seq;
            if (res.jpegBase64 && !res.unchanged) {
              setLiveThumb({ turnId, dataUri: `data:image/jpeg;base64,${res.jpegBase64}` });
            }
          }
        };

        void pollOnce();
        pollTimer = setInterval(() => {
          void pollOnce();
        }, INLINE_THUMBNAIL_POLL_MS);
      } catch {
        cleanup();
      }
    })();

    return () => {
      cancelled = true;
      cleanup();
    };
  }, [active?.streaming?.turnId, botStore, canPollInlineThumbnail, platformAccount]);

  useEffect(() => {
    if (!canOpenSettings) {
      setQuickOpen(false);
      setStartInMemory(false);
      setChatSettingsOpen(false);
      setFallbackDetailsPage("menu");
      if (initialSettings) back();
    }
  }, [back, canOpenSettings, initialSettings]);

  useEffect(() => {
    if (revoked) {
      setComputerModalOpen(false);
      setTaskCenterOpen(false);
      setThreadsOpen(false);
      setMemoryScreen({ visible: false, scope: "account" });
      setSkillsOpen(false);
      setSpacesScreenOpen(false);
      setSpacePickerOpen(false);
      setTransferSheetOpen(false);
      setLiveThumb(null);
      setChatConnector(null);
      setDrafts(new Map());
      attachmentUpload.current?.abort();
      setAttachmentDrafts([]);
      setUploadingAttachment(false);
    }
  }, [revoked]);

  useEffect(() => {
    if (typeof fallbackDetailsPage !== "string" && (!session || (fallbackDetailsPage.initialConnectorId === "dsh" && !canManageDsh))) {
      setFallbackDetailsPage(session ? "devices" : "menu");
    }
  }, [fallbackDetailsPage, session, canManageDsh]);
  useEffect(() => {
    if (!canShowComputerEntry) {
      setComputerModalOpen(false);
      setLiveThumb(null);
    }
  }, [canShowComputerEntry]);
  const isReconnecting = active?.connectionState === "reconnecting";
  const hasUnknownTurn = active?.inFlightRequest?.outcome === "unknown";
  const recovery = active?.turnRecovery;
  const recoveryRequest = recovery?.request ?? (hasUnknownTurn ? active?.inFlightRequest : null);
  const sameRecoveryTopic = !PRIVATE_CHAT_V2 || (!!recoveryRequest?.threadId && recoveryRequest.threadId ===
    (active?.activeThreadId ?? active?.context?.threadId) && (!recoveryRequest.draftScope || recoveryRequest.draftScope === privateScope));
  const recoveryMessageId = recoveryRequest ? `local:${recoveryRequest.requestId}` : null;
  const recoveryInline = Boolean(sameRecoveryTopic && recoveryMessageId && active?.messages.some(message => message.messageId === recoveryMessageId));
  const isSending = active?.inFlightRequest?.outcome === "sending";
  const isAwaitingReply = active?.inFlightRequest?.outcome === "dispatched";
  const isStreaming = active?.streaming !== null && active?.streaming !== undefined;
  const caps = active?.context?.negotiatedCaps ?? [];
  const recentHistory = caps.includes(BOT_CAP_RECENT_HISTORY) && active?.context?.recentHistory === true;
  const historyControl = active?.hasMoreHistory && active.historyCursor && isConnected ? (
    <ActionButton label={active.loadingHistory ? "正在加载历史…" : recentHistory ? "加载更早消息" : "加载更多历史"}
      size="sm" disabled={active.loadingHistory} onPress={() => void botStore?.loadMoreHistory()}
      style={{ alignSelf: "center" }} />
  ) : null;
  const supportsSchedules = caps.includes(BOT_CAP_SCHEDULES) || (active?.schedules.length ?? 0) > 0;
  const supportsThreads = caps.includes(BOT_CAP_THREADS);
  const supportsMemory = caps.includes(BOT_CAP_MEMORY);
  const supportsAgentProfile = caps.includes(BOT_CAP_AGENT_PROFILE);
  const supportsSkills = caps.includes(BOT_CAP_SKILLS);
  const supportsSpaces = isConnected && spacesSnapshot.supported;
  const spaceThreadId = active?.activeThreadId ?? active?.context?.threadId ?? null;
  const accountGeneration = platformAccount?.currentGeneration();
  const threadRoute = spaceThreadId ? spacesSnapshot.threadRoutes[spaceThreadId] : undefined;
  const showKnowledge = supportsSpaces && knowledge.hub && !revoked && !offlineReadOnly && knowledge.threadId === spaceThreadId;
  const knowledgeSpace = showKnowledge ? botStore?.knowledgeSpace() : undefined;
  const knowledgeRevision = spacesSnapshot.items.find(item => item.spaceId === knowledgeSpace)?.revision;
  const historySource = showKnowledge && active?.historyLoaded && !threadRoute && !spacesSnapshot.selection
    ? active.messages.find(item => item.role === "user" && item.messageId.startsWith("user:"))?.messageId : undefined;
  useEffect(() => {
    // Restore a primary route on re-entry. Without an explicit target this never binds or moves a topic.
    if (historySource && spacesSnapshot.loaded) void botStore?.spaces.resolve(historySource);
  }, [historySource, botStore, spacesSnapshot.loaded, knowledge.connKey, spaceThreadId]);
  useEffect(() => {
    if (!botStore || !knowledgeSpace || knowledgeRevision === undefined) return;
    if (!botStore.knowledge.getSnapshot().catalog) void botStore.knowledge.catalog();
    if (!botStore.knowledge.libraries(knowledgeSpace)?.loaded) void botStore.knowledge.list(knowledgeSpace);
  }, [botStore, knowledgeSpace, knowledgeRevision, knowledge.connKey, spaceThreadId, !!knowledge.catalog]);
  useLayoutEffect(() => { setReview(undefined); setKnowledgeEntry(undefined); }, [knowledge.connKey, spaceThreadId]);
  const threadSpaceKey = JSON.stringify([threadRoute?.spaceId, threadRoute?.contextId]);
  // 同话题重连也按上下文对象失效，不把授权对象交给计划。
  const replyScope = useMemo(() => PRIVATE_CHAT_V2 ? {
    key: JSON.stringify([session?.platformOrigin, session?.accountId, accountGeneration, nodeId, botId,
      active?.context?.accountId, active?.connectionState, active?.connectionSerial, offlineReadOnly, spaceThreadId, threadSpaceKey]),
  } : null, [session?.platformOrigin, session?.accountId, accountGeneration, nodeId, botId,
    active?.context, active?.connectionState, active?.connectionSerial, offlineReadOnly, spaceThreadId, threadSpaceKey]);
  const threadSpaceLabel = supportsSpaces ? threadSpaceSubtitle(spacesSnapshot, spaceThreadId) : null;
  const personalContext = dshAuthorized && !dshSpace && active?.context ? botStore?.personalContext() : null;
  const queueTargets = useMemo(() => personalContext && personalContext === active?.context
    ? personalTargets(active.messages.filter(message => !botStore?.spaces.messageRoute(message.messageId))).filter(receipt => dshHosts?.has(receipt.hostId))
    : [], [personalContext, active?.context, active?.messages, dshHosts, botStore]);
  useEffect(() => {
    if (personalContext !== queueContext || !queueTargets.length) setQueueContext(null);
  }, [personalContext, queueContext, queueTargets.length]);
  const taskInteractionsSupported = supportsBotTaskInteractions(active?.context);
  const taskFilesSupported = supportsBotTaskFiles(active?.context);
  const dispatchContext = dshAuthorized && !dshSpace ? botStore?.taskDispatchContext() : null;
  const taskQueueSupported = supportsBotTaskQueue(active?.context) && spaceThreadId === active?.context?.threadId
    && !botStore?.spaces.threadSpace(spaceThreadId) && !botStore?.spaces.sendTarget(spaceThreadId ?? "");
  const taskQueueSubmitSupported = !!dispatchContext && !botStore?.taskDispatch.state && supportsBotTaskQueueSubmit(active?.context)
    && knownTaskVersion(active?.tasks.detail?.task.target.versionFamily ?? "") && !active?.tasks.detail?.task.needsVerification
    && !active?.tasks.detail?.task.latestCommand?.refusal && !active?.tasks.detail?.pendingHints.some(h => h.state === "open" || h.state === "continued");
  const openTaskQueueKey = active?.tasks.detail?.taskId ?? null;
  // Zero-RPC: the user's own sent messages that may be staged as a follow-up of the open task.
  const taskQueueCandidates = useMemo(
    () => (botStore && openTaskQueueKey && taskQueueSupported ? botStore.taskQueueStageCandidates(openTaskQueueKey) : []),
    [botStore, openTaskQueueKey, taskQueueSupported, active?.messages, active?.activeThreadId, active?.tasks.queue, active?.tasks.detail?.evidence],
  );
  const openTaskFilesKey = active?.tasks.detail ? active.tasks.detail.taskId : null;
  const openTaskFiles = active?.tasks.detail?.files;
  useEffect(() => {
    // Zero-RPC: label snapshots that already have a verified phone copy for this scope and digest.
    if (botStore && openTaskFilesKey) void botStore.checkTaskFileLocalCopies(openTaskFilesKey);
  }, [botStore, openTaskFilesKey, openTaskFiles]);
  const taskState = useMemo(() => active?.tasks && dshHosts ? scopedDshTasks(active.tasks, dshHosts) : createEmptyBotTasksState(), [active?.tasks, dshHosts]);
  const taskSummaryBar = useMemo(
    () => botTaskSummaryBarView(taskState, { revoked, hasUnknownTurn }),
    [taskState, revoked, hasUnknownTurn],
  );
  const activeDispatchTask = dispatchTaskList.find(t => t.result === "needs_user") ?? dispatchTaskList.find(
    t => t.delivery === "creating" || t.delivery === "configuring" || t.delivery === "sending"
      || (t.delivery === "queued" && (t.result === "pending" || t.result === "paused"))
      || t.delivery === "unknown" || t.result === "unknown" || t.freshness !== "current"
      || (t.delivery === "accepted" && (t.result === "running" || t.result === "pending")),
  );
  const dispatchStatus = activeDispatchTask && dispatchTaskStatus(activeDispatchTask);
  const canShowTasksMenu = dshAuthorized && (coordTopics || taskState.supported || taskState.baseSupported || taskState.items.length > 0);
  const canShowHeaderTasks = (canShowTasksMenu || (dshAuthorized && dispatchConfigEnabled)) && isConnected && !revoked;
  const hasPendingDispatchPreview = Boolean(dispatchSheet?.preview || dispatchSheet?.unverifiedOperationId);
  const previewLabel = dispatchSheet?.unverifiedOperationId ? "派发待核实"
    : dispatchSheet?.confirming ? "等待派发回执" : hasPendingDispatchPreview ? "待确认派发" : undefined;
  const headerTaskLabel = (dispatchConfigEnabled ? previewLabel ?? dispatchStatus?.liveLabel : undefined)
    ?? (canShowTasksMenu && isConnected && taskSummaryBar.visible ? taskSummaryBar.label : undefined);
  const tasksMenuSubtitle = taskSummaryBar.visible
    ? `${taskSummaryBar.label} · ${taskSummaryBar.detail}`
    : coordTopics ? "跨话题查看任务进度" : taskState.supported
      ? (taskState.items.length > 0 ? `共 ${taskState.items.length} 个已关联任务` : "查看已关联的受管任务")
      : taskState.degradedReason === "old_node"
        ? "当前节点仅支持基础工作台入口"
        : "查看受管任务状态";
  const openTaskCenter = useCallback(() => {
    Keyboard.dismiss();
    setTaskCenterOpen(true);
    if (dispatchContext) void botStore?.refreshTaskSources(dispatchContext);
    if (botStore && isConnected && taskState.supported) {
      void botStore.refreshTasks();
    }
  }, [botStore, isConnected, taskState.supported, dispatchContext]);
  const chatThreads = useMemo(() => (active?.threads ?? []).filter(t => !isBotCoordTopicId(t.threadId)), [active?.threads]);
  const scheduleThreadTitles = useMemo(() => scheduleThreadNames(chatThreads), [chatThreads]);
  const threadCapsule = useMemo(
    () => botThreadCapsuleView(chatThreads, active?.activeThreadId ?? active?.context?.threadId),
    [chatThreads, active?.activeThreadId, active?.context?.threadId],
  );
  // Used or dismissed suggestions are remembered per account on this phone, so they stay hidden after restarts.
  // The page-local set covers the moment before the write lands and phones without a prefs scope.
  const [pageDismissedSuggestions, setPageDismissedSuggestions] = useState<ReadonlySet<string>>(() => new Set());
  const dismissedSuggestions = useMemo(() => {
    const prefix = `${currentBotKey}:`;
    const stored = prefs.dismissedThreadSuggestions.filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length));
    return new Set([...stored, ...pageDismissedSuggestions]);
  }, [currentBotKey, pageDismissedSuggestions, prefs.dismissedThreadSuggestions]);
  const threadSuggestion = useMemo(
    () => botThreadSuggestionTarget(active?.messages ?? [], {
      hidden: !supportsThreads || !isConnected || offlineReadOnly || revoked || isStreaming,
      dismissed: dismissedSuggestions,
    }),
    [active?.messages, supportsThreads, isConnected, offlineReadOnly, revoked, isStreaming, dismissedSuggestions],
  );
  const dismissThreadSuggestion = useCallback((messageId: string) => {
    setPageDismissedSuggestions(previous => new Set(previous).add(messageId));
    void prefsStore?.dismissThreadSuggestion(botThreadSuggestionKey(currentBotKey, messageId)).catch(() => {});
  }, [currentBotKey, prefsStore]);
  const openThreadsSheet = useCallback(() => {
    Keyboard.dismiss();
    setThreadsOpen(true);
    if (isConnected) void botStore?.refreshThreads();
  }, [botStore, isConnected]);
  const handleThreadSuggestion = useCallback(async (target: BotThreadSuggestionTarget) => {
    if (!botStore) return;
    Keyboard.dismiss();
    dismissThreadSuggestion(target.messageId);
    try {
      const source = botStore.knowledgeSpace();
      const created = await botStore.createThread(target.title);
      // Prefill only an empty composer so a draft in progress is never replaced; the user sends it.
      const next = botStore.getSnapshot().active;
      if (!mounted.current || next?.activeThreadId !== created.threadId || next.context !== active?.context) return;
      const scope = draftKey(next?.activeThreadId ?? next?.context?.threadId ?? null);
      const sameSpace = source === botStore.knowledgeSpace() && !target.triggerText.includes("【知识库引用】");
      const prefilled = sameSpace && Boolean(target.triggerText) && (PRIVATE_CHAT_V2
        ? privateDrafts.fillEmpty(botStore.privateDraftScope(), target.triggerText) : !drafts.get(scope)?.trim());
      if (prefilled && !PRIVATE_CHAT_V2) updateDraft(target.triggerText, scope);
      showToast(`已切换到新话题「${target.title}」${prefilled ? "，原问题已填入输入框" : ""}`, "success");
    } catch (err) {
      setPageDismissedSuggestions(previous => {
        const next = new Set(previous);
        next.delete(target.messageId);
        return next;
      });
      void prefsStore?.restoreThreadSuggestion(botThreadSuggestionKey(currentBotKey, target.messageId)).catch(() => {});
      showToast(err instanceof Error ? err.message : "创建话题失败", "error");
    }
  }, [active?.context, botStore, currentBotKey, dismissThreadSuggestion, draftKey, drafts, prefsStore, privateDrafts, showToast, updateDraft]);

  // First-chat persona quick picks: read the stored preset once per connection while the
  // owner's personal transcript is empty; the row renders only after the read says `default`.
  const personaContext = active?.context ?? null;
  const personaEmptyTranscript = (active?.messages.length ?? 0) === 0 && active?.streaming == null;
  const personaInputs = {
    canManagePersonal: Boolean(personalItem) && personal?.scope != null,
    personalState: personalItem?.state,
    connected: isConnected && !revoked,
    offlineReadOnly,
    personalSettingsCap: caps.includes(BOT_CAP_PERSONAL_SETTINGS),
    agentProfileCap: supportsAgentProfile,
    emptyTranscript: personaEmptyTranscript && active?.historyLoaded === true,
  };
  const personaReadEligible = shouldShowPersonaOnboarding({ ...personaInputs, loadedPreset: "default" });
  const [personaState, setPersonaState] = useState<{ context: BotContextV1; preset: BotPersonaPreset } | null>(null);
  const [personaSaving, setPersonaSaving] = useState<BotPersonaPreset | null>(null);
  const personaKnown = personaState !== null && personaState.context === personaContext;
  const showPersonaOnboarding = shouldShowPersonaOnboarding({
    ...personaInputs,
    loadedPreset: personaKnown ? personaState.preset : null,
  });
  useEffect(() => {
    if (!personaReadEligible || !botStore || !personaContext || personaKnown) return;
    const controller = new AbortController();
    void botStore.personalSettings(nodeId, botId, undefined, controller.signal).then(
      settings => {
        if (!controller.signal.aborted && mounted.current) {
          setPersonaState({ context: personaContext, preset: settings.personaPreset ?? "default" });
        }
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [botId, botStore, nodeId, personaContext, personaKnown, personaReadEligible]);
  const choosePersonaPreset = useCallback(async (preset: BotPersonaPreset) => {
    if (!botStore || !personaContext || personaSaving !== null) return;
    setPersonaSaving(preset);
    try {
      // Re-read for a fresh revision so a change made elsewhere is neither clobbered nor conflicting.
      const current = await botStore.personalSettings(nodeId, botId);
      const stored = current.personaPreset ?? "default";
      if (stored !== "default") {
        if (mounted.current) setPersonaState({ context: personaContext, preset: stored });
        showToast(`当前已使用「${formatPersonaPresetLabel(stored)}」回复风格`, "info");
        return;
      }
      const saved = await botStore.personalSettings(nodeId, botId, { expectedRevision: current.revision, personaPreset: preset });
      const next = saved.personaPreset ?? preset;
      if (mounted.current) setPersonaState({ context: personaContext, preset: next });
      showToast(`已设为「${formatPersonaPresetLabel(next)}」回复风格，可在 Bot 设置中修改`, "success");
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : "保存回复风格失败，请重试。", "error");
    } finally {
      if (mounted.current) setPersonaSaving(null);
    }
  }, [botId, botStore, nodeId, personaContext, personaSaving, showToast]);
  const skillsSummarySubtitle = active?.context?.skills
    ? `私有 ${active.context.skills.privateCount} / ${active.context.skills.maxPrivateSkills} · 公共 ${active.context.skills.publicCount}`
    : undefined;
  const chatFeatures = caps.includes(BOT_CAP_CHAT_FEATURES) ? active?.context?.chatFeatures : undefined;
  const attachmentMimeTypes = active?.attachmentMimeTypes;
  const supportsAttachments = Boolean(attachmentMimeTypes?.length) && caps.includes(BOT_CAP_ATTACHMENTS) && isConnected && !offlineReadOnly;
  const imageFormats = attachmentMimeTypes?.filter(isBotChatImageMimeType) ?? [];
  const fileFormats = attachmentMimeTypes?.filter(mime => !isBotChatImageMimeType(mime)) ?? [];
  const modelEfforts = active?.modelEfforts;
  const modelOptions: ControlModelOption[] = useMemo(
    () => (active?.modelCatalog ?? []).map(modelId => botModelOption(modelId, modelEfforts?.[modelId])),
    [active?.modelCatalog, modelEfforts],
  );
  const noAssignedModels = isConnected && !offlineReadOnly && modelOptions.length === 0;
  const composerDisabled =
    !isConnected || offlineReadOnly || revoked || noAssignedModels || hasUnknownTurn || isStreaming || isSending || isAwaitingReply || uploadingAttachment;
  const tooLong = draft.length > MAX_BOT_TURN_TEXT;
  const canSend = !composerDisabled && !voiceBusy && !hasFailedAttachment && !tooLong && (draft.trim().length > 0 || attachments.length > 0);
  useEffect(() => {
    if (!PRIVATE_CHAT_V2 && composerDisabled && voiceBusy) speechSession.cancel();
  }, [composerDisabled, speechSession, voiceBusy]);
  const quoteText = isConnected && !offlineReadOnly && !revoked ? (kind: ChatQuote["kind"], text: string, truncated?: boolean,
    messageId?: string, start = 0) => {
    if (kind === 'assistant' && messageId?.startsWith('read:')) return showToast('临时查询结果不能引用，请重新查询。', 'warn');
    if (PRIVATE_CHAT_V2) {
      const current = botStore?.getSnapshot().active;
      if (!messageId || !mounted.current || !current || current.context !== active?.context || currentScope.current !== replyScope) return;
      const origin = current.messages.find(message => message.messageId === messageId && message.role === kind);
      const source = origin?.text ?? (kind === "assistant" && current.streaming && messageId === `turn:${current.streaming.turnId}`
        ? current.streaming.text : undefined);
      if (source && kind === "user") {
        const body = decodeQuotes(source).text;
        if (source.endsWith(body)) start += source.length - body.length;
      }
      if (source?.slice(start, start + text.length) !== text) return showToast("原文已变化，请重新选择", "warn");
      const result = privateDrafts.quote(privateScope, { kind, text, messageId, start, end: start + text.length, ...(truncated && { truncated }) });
      if (result === "duplicate") showToast("这段已引用", "warn");
      if (result === "invalid") showToast("暂时无法引用，请检查话题和选区长度", "warn");
      return;
    }
    if (!text.trim() || draftRef.current.scope !== draftScope || sendingDraft.current ||
      botStore?.getSnapshot().active?.connectionState !== "connected") return;
    const quote = { kind, text, ...(truncated && { truncated: true }) };
    const current = draftRef.current.composer;
    if (hasQuote(current.quotes, quote)) return showToast("这段已引用", "warn");
    const next = encodeQuotes(current.text, [...current.quotes, quote]);
    if (next.length > MAX_BOT_TURN_TEXT) return showToast("引用过长，请缩小选区后再试", "warn");
    updateDraft(next);
  } : undefined;
  const activeScheduleCount = (active?.schedules ?? []).filter(item => item.status === "active").length;
  const selectedModelId = active?.selectedModel ?? chatFeatures?.defaultModel ?? undefined;
  const selectedModelHasEfforts = selectedModelId !== undefined && (modelEfforts?.[selectedModelId]?.length ?? 0) > 0;
  const anyModelHasEfforts = modelOptions.some(option => (option.reasoningEfforts?.length ?? 0) > 0);
  const canRefreshModelOptions = supportsBotModelOptions(active?.context);
  const canOpenModelPicker = isConnected && !offlineReadOnly && !revoked
    && (canRefreshModelOptions || modelOptions.length > 1 || selectedModelHasEfforts);

  const imageModels = active?.imageModels ?? [];
  const needsImageModel = attachments.some(attachment => isBotChatImageMimeType(attachment.mimeType)) &&
    !imageModels.some(model => model === selectedModelId);
  const imageModel = imageModels.find(model => model === chatFeatures?.defaultModel) ?? imageModels[0];

  const hasHistoryPage = Boolean(active?.hasMoreHistory && active.historyCursor && isConnected);
  // History includes tool-only assistant records. Keep rows that carry reply cards or a preview.
  const stepMessages = useMemo(() => new Set(PRIVATE_CHAT_V2 ? active?.privateOperations?.filter(op =>
    op.source.threadId === spaceThreadId && op.steps.length).map(op => op.source.sourceMessageId) : []), [active?.privateOperations, spaceThreadId]);
  const follow = useChatFollow(active, dispatchTaskList, coord?.goals, privateDispatchSnap?.plans);
  const transcriptMessages = useMemo(() => (active?.messages ?? []).filter(message =>
    follow.visible(message) && (sameRecoveryTopic || message.messageId !== recoveryMessageId) && (
    message.role === "user" || message.text.trim() || message.truncated || message.deliverables?.length || stepMessages.has(message.messageId) ||
    message.dshDispatches?.some(receipt => dshHosts?.has(receipt.hostId)) || message.sources?.length ||
    message.memoryEvents?.length || message.threadSuggestion || computerRecordByMessageId.has(message.messageId))
  ), [active?.messages, computerRecordByMessageId, dshHosts, stepMessages, sameRecoveryTopic, recoveryMessageId, follow]);
  const haptic = useHaptics();
  const [turnFocus, setTurnFocus] = useState({ key: "", pulse: 0 });
  const [focusPulse, setFocusPulse] = useState(0);
  const latestId = transcriptMessages.at(-1)?.messageId;
  const showConfirmations = visibleConfirmations.length > 0;
  const locateLatest = () => {
    haptic("selection");
    if (showConfirmations) {
      Keyboard.dismiss();
      setFocusPulse(value => value + 1);
      reading.scrollToIndex(transcriptRows.findIndex(row => row.kind === "confirmation"), 1);
    } else reading.scrollToLatest(true);
  };
  const locatedMessages = useMemo(() => new Map(transcriptMessages.map(message => [message.messageId, message] as const)), [transcriptMessages]);
  const reviewMessage = review && showKnowledge ? locatedMessages.get(review.messageId) : undefined;
  // Keep the original reply as the anchor even after a receipt arrives.
  const taskAnchors = useMemo(() => {
    if (!DISPATCH_CONFIG || !privateDispatchSnap) {
      return { byMessageId: new Map<string, DispatchWireTask[]>(), unanchored: [] as DispatchWireTask[],
        turnByMessageId: new Map<string, string>(), pendingMessageId: undefined };
    }
    return resolveTaskAnchors({
      messages: transcriptMessages,
      locatedMessages,
      tasks: dispatchTaskList,
      sheet: dispatchSheet,
      privateOperations: active?.privateOperations,
      threadId: approvalThreadId ?? null,
      turnIdFor: replyTurnId,
    });
  }, [active?.privateOperations, approvalThreadId, locatedMessages, privateDispatchSnap, dispatchSheet, dispatchTaskList, transcriptMessages]);
  const coreRows = useMemo(() => buildBotTranscriptRows({
    ...(coord && { reports: follow.reports, messageTimes: new Map(transcriptMessages.map(m => [m.messageId,m.createdAt])) }),
    messageIds: transcriptMessages.map(message => message.messageId),
    confirmationIds: visibleConfirmations.map(entry => entry.confirmation.confirmId),
    streaming: active?.streaming != null,
    reconnecting: isReconnecting,
    showRecovery: Boolean(recoveryRequest && !revoked && !recoveryInline),
    showTailHistory: !recentHistory && hasHistoryPage,
  }), [coord?.goals, follow.reports, transcriptMessages, isStreaming, hasHistoryPage, isReconnecting, recentHistory, recoveryInline, recoveryRequest, revoked, visibleConfirmations]);
  const stream = active?.streaming;
  const baseRows = useMemo(() => !replyScope ? coreRows : privateRecordRows(coreRows, locatedMessages, spaceThreadId,
    stream?.turnId, active?.privateOperations, privateCards, replyTurnId),
    [coreRows, replyScope, locatedMessages, spaceThreadId, stream?.turnId, active?.privateOperations, privateCards]);
  const previousPlan = useRef<ReplyPlan | undefined>(undefined);
  const livePlan = useMemo(() => stream && replyScope ? planReply({ scope: JSON.stringify([replyScope.key, threadSpaceKey]),
    turnId: stream.turnId, text: stream.text, sourceRevision: stream.lastSeq }, previousPlan.current, "append") : undefined,
  [stream, replyScope, threadSpaceKey]);
  useLayoutEffect(() => { previousPlan.current = livePlan; }, [livePlan]);
  const historyCache = useMemo(() => new WeakMap<object, { spaceKey: string; rows: BotTranscriptRow[] }>(), [replyScope]);
  // 短历史仅在可见时由组组件解析。长文与可信终帧在列表层排章节，流式刷新不重算历史。
  const historyRows = useMemo(() => !replyScope ? baseRows : baseRows.flatMap(row => {
    const message = row.messageId ? locatedMessages.get(row.messageId) : undefined;
    if (!message || message.role !== "assistant") return [row];
    const turnId = replyTurnId(message) ?? row.turnId;
    if (!turnId && message.text.length < 2048) return [row];
    const route = botStore?.spaces.messageRoute(message.messageId);
    const spaceKey = route?.threadId === spaceThreadId ? JSON.stringify([route.spaceId, route.contextId]) : threadSpaceKey;
    const cached = historyCache.get(message);
    if (cached?.spaceKey === spaceKey && cached.rows[0]?.turnId === row.turnId
      && cached.rows[0]?.groupedSteps === row.groupedSteps) return cached.rows;
    const source = { scope: JSON.stringify([replyScope.key, spaceKey]), messageId: message.messageId,
      text: message.text, sourceRevision: message.text };
    const rows = replyRows(row, turnId ? planReply({ ...source, turnId }, previousPlan.current, "final") : planReply(source));
    historyCache.set(message, { spaceKey, rows });
    return rows;
  }), [baseRows, replyScope, locatedMessages, botStore, spacesSnapshot, spaceThreadId, threadSpaceKey, historyCache]);
  const streamIndex = useMemo(() => historyRows.findIndex(row => row.kind === "streaming"), [historyRows]);
  const transcriptRows = useMemo(() => {
    if (!livePlan) return historyRows;
    if (streamIndex < 0) return historyRows;
    const rows = historyRows.slice();
    rows.splice(streamIndex, 1, ...replyRows(rows[streamIndex]!, livePlan));
    return rows;
  }, [historyRows, livePlan, streamIndex]);
  const extraChapters = transcriptRows.length - historyRows.length;
  const botRunRoles = useMemo(() => {
    const roles = historyRows.map((row): MessageRunRole => {
      if (row.kind === "streaming") return "assistant";
      if (row.kind === "history") return "break";
      const message = row.messageId ? locatedMessages.get(row.messageId) : undefined;
      return message && (message.role === "user" || message.text.trim() || message.truncated) ? message.role : "inside";
    });
    if (extraChapters) roles.splice(streamIndex, 0, ...Array<MessageRunRole>(extraChapters).fill("assistant"));
    return roles;
  }, [historyRows, locatedMessages, streamIndex, extraChapters]);
  const readingScope = replyScope?.key ?? draftScope;
  const positions = privateDrafts.positions;
  const [menu, setMenu] = useState<{ scope: string; messageId: string; position: ReadingPosition } | null>(null);
  useLayoutEffect(() => { setMenu(null); }, [readingScope]);
  const menuMessage = menu?.scope === readingScope && !revoked ? locatedMessages.get(menu.messageId) : null;
  const reading = useBotReading({ scope: readingScope, positionScope: privateScope ?? undefined, rows: transcriptRows, listRef: transcriptRef,
    bodyRevision: active?.replyBodyRevision ?? 0, reduceMotion, enabled: !behindDsh, positions: replyScope ? positions : undefined });
  const edge = useLiveEdge({ scope: readingScope,
    latest: latestId, streaming: !!active?.streaming, ready: isConnected && !active?.loadingHistory },
    reading.showLatest, `${latestId}:${active?.streaming?.lastSeq ?? 0}`);
  // 转轮只在历史或章节数量变化时更新索引，流中只改最后一个预览。
  const historicalAnchors = useMemo(() => {
    if (!settings.showSessionTurnScrubber) return [];
    const anchors = extractTurnAnchors(botScrubTranscript(historyRows, transcriptMessages, ""));
    if (extraChapters) for (const anchor of anchors) anchor.rowIndex += extraChapters;
    return anchors;
  }, [settings.showSessionTurnScrubber, historyRows, transcriptMessages, extraChapters]);
  const previewPrefix = stream?.text.slice(0, 512);
  const turnAnchors = useMemo(() => {
    const last = historicalAnchors.at(-1);
    if (!last || !previewPrefix) return historicalAnchors;
    const value = stripMarkdownForPreview(previewPrefix);
    if (!value) return historicalAnchors;
    const assistantPreview = value.length <= 140 ? value : `${value.slice(0, 139).trimEnd()}…`;
    return [...historicalAnchors.slice(0, -1), { ...last, assistantPreview }];
  }, [historicalAnchors, previewPrefix]);
  const turnAnchorsRef = useRef(turnAnchors);
  turnAnchorsRef.current = turnAnchors;
  const transcriptRowsRef = useRef(transcriptRows);
  transcriptRowsRef.current = transcriptRows;
  const viewabilityConfig = useRef(PRIVATE_CHAT_V2 ? { viewAreaCoveragePercentThreshold: 20 } : { itemVisiblePercentThreshold: 20 });
  const currentScope = useRef(replyScope);
  useLayoutEffect(() => { currentScope.current = replyScope; }, [replyScope]);
  const onViewableItemsChanged = useCallback(({ viewableItems }: { viewableItems: Array<{ index?: number | null }> }) => {
    if (currentScope.current !== replyScope) return;
    const indices = viewableItems.map(entry => entry.index).filter((value): value is number => typeof value === "number");
    if (replyScope && !indices.length) return;
    const next = activeTurnIndexFromVisibleRows(turnAnchorsRef.current, indices);
    setActiveTurnIndex(prev => (prev === next ? prev : next));
  }, [replyScope]);
  useEffect(() => {
    if (turnAnchors.length === 0) setActiveTurnIndex(-1);
    else if (activeTurnIndex < 0 || activeTurnIndex >= turnAnchors.length) setActiveTurnIndex(turnAnchors.length - 1);
  }, [activeTurnIndex, turnAnchors.length]);
  const scrollToTurn = useCallback((anchor: TurnAnchor) => {
    if (currentScope.current !== replyScope) return;
    Keyboard.dismiss();
    const list = transcriptRowsRef.current;
    const index = list.findIndex(row => row.key === anchor.rowKey);
    const targetIndex = index >= 0 || replyScope ? index : anchor.rowIndex;
    if (targetIndex < 0 || targetIndex >= list.length) return;
    setTurnFocus(previous => ({ key: anchor.rowKey, pulse: previous.pulse + 1 }));
    reading.scrollToIndex(targetIndex, 0.75);
  }, [replyScope, reading.scrollToIndex]);

  const handleSend = useCallback(async (modelOverride?: string) => {
    if (!botStore || !canSend || sendingDraft.current || (needsImageModel && !modelOverride) || draftRef.current.scope !== draftScope) return;
    speechSession.cancel();
    Keyboard.dismiss();
    if (!attachments.length && !composer.quotes.length && botStore.tryCoordQuery(draft)) {
      if (botStore.supportsCoordTopics()) updateDraft("");
      return;
    }
    sendingDraft.current = true;
    const textToSend = draft;
    const refs = attachments;
    const keepDraft = botStore.work?.enabled && !refs.length && !composer.quotes.length;
    if (!keepDraft) updateDraft("");
    const clearedRevision = draftRevision.current;
    setAttachmentDrafts([]);
    try {
      const result = await botStore.sendMessage(textToSend, { attachments: refs, ...(modelOverride ? { modelOverride } : {}),
        ...(botStore.work?.enabled && { draftCurrent: () => mounted.current && draftRef.current.scope === draftScope && clearedRevision === draftRevision.current }) });
      if (keepDraft && (result.ok || result.code === 'turn/result-unknown') && mounted.current
        && draftRef.current.scope === draftScope && clearedRevision === draftRevision.current) updateDraft("");
      if (mounted.current && draftRef.current.scope === draftScope && !result.ok) {
        if (result.code !== "turn/result-unknown" && clearedRevision === draftRevision.current && botStore.getSnapshot().active?.connectionState !== "revoked") {
          updateDraft(textToSend);
          setAttachmentDrafts(attachmentDrafts);
        }
        showToast(result.message, result.code === "turn/result-unknown" ? "warn" : "error");
      }
    } finally {
      sendingDraft.current = false;
    }
  }, [attachmentDrafts, attachments, botStore, canSend, composer.quotes.length, draft, draftScope, needsImageModel, showToast, speechSession, updateDraft]);

  const uploadDrafts = useCallback(async (drafts: readonly DraftAttachment[]) => {
    if (!botStore || !attachmentMimeTypes || !mounted.current || attachmentUpload.current) return;
    const initial = botStore.getSnapshot().active;
    if (initial?.connectionState !== "connected" || initial.nodeId !== nodeId || initial.botId !== botId) return;
    const operation = new AbortController();
    attachmentUpload.current = operation;
    setUploadingAttachment(true);
    const live = () => mounted.current && !operation.signal.aborted;
    const setFile = (localId: string, update: Partial<BotAttachmentDraft>) => {
      if (live()) setAttachmentDrafts(items => items.map(item => item.draft.localId === localId ? { ...item, ...update } : item));
    };
    try {
      for (const item of drafts) {
        if (!live()) break;
        const { localId } = item;
        const mimeType = inferAttachmentMimeType(item.name, item.mediaType);
        setFile(localId, { upload: { localId, status: "uploading", progress: 0 } });
        try {
          if (!mimeType || !attachmentMimeTypes.some(mime => mime === mimeType)) throw new Error("当前 Bot 无法读取此格式");
          const bytes = await readAttachmentBytes(item);
          const current = botStore.getSnapshot().active;
          if (!live()) break;
          if (current?.context !== initial.context || current.connectionState !== "connected") throw new Error("连接已变更，请重试");
          const ref = await botStore.uploadAttachment({
            fileName: item.name, mimeType, bytes, width: item.width, height: item.height, signal: operation.signal,
            onProgress: (sent, total) => setFile(localId, { upload: { localId, status: "uploading", progress: sent / total } }),
          });
          setFile(localId, { ref, draft: { ...item, attachmentId: ref.attachmentId }, upload: { localId, status: "uploaded", progress: 1 } });
        } catch (error) {
          const reason = error instanceof Error ? error.message : "附件上传失败";
          setFile(localId, { upload: { localId, status: "failed", progress: 0, error: reason } });
        }
      }
    } finally {
      attachmentUpload.current = null;
      if (mounted.current) setUploadingAttachment(false);
    }
  }, [attachmentMimeTypes, botId, botStore, nodeId]);

  const handlePickAttachment = useCallback(async (source: "library" | "files") => {
    setAttachmentSheetOpen(false);
    if (!botStore || !active?.context || !attachmentMimeTypes || attachmentUpload.current || attachmentPickerOpen.current) return;
    const limits: AttachmentLimits = {
      maxBytes: active.context.limits.maxAttachmentBytes || BOT_DEFAULT_LIMITS.maxAttachmentBytes,
      chunkBytes: active.context.limits.maxAttachmentChunkBytes || BOT_DEFAULT_LIMITS.maxAttachmentChunkBytes,
      maxCount: 4,
      ttlMs: 300_000,
    };
    const remaining = limits.maxCount - attachmentDrafts.length;
    if (remaining <= 0) {
      showToast("单次最多添加 4 个附件", "warn");
      return;
    }
    attachmentPickerOpen.current = true;
    try {
      const picked = await (source === "library" ? pickFromLibrary : pickFromFiles)({ limits, maxCount: remaining });
      const current = botStore.getSnapshot().active;
      if (!mounted.current || current?.nodeId !== nodeId || current.botId !== botId || current.connectionState === "revoked") return;
      if (picked.error) showToast(picked.error, "warn");
      if (picked.attachments.length === 0) return;
      setAttachmentDrafts(prev => [...prev, ...picked.attachments.map(draft => ({ draft }))]);
      if (current.connectionState !== "connected") {
        const pickedIds = new Set(picked.attachments.map(draft => draft.localId));
        setAttachmentDrafts(prev => prev.map(item => pickedIds.has(item.draft.localId) ? {
          ...item, upload: { localId: item.draft.localId, status: "failed", progress: 0, error: "连接中断，重连后可以重试" },
        } : item));
        return;
      }
      await uploadDrafts(picked.attachments);
    } finally {
      attachmentPickerOpen.current = false;
    }
  }, [active?.context, attachmentDrafts.length, attachmentMimeTypes, botId, botStore, nodeId, showToast, uploadDrafts]);

  const closeDeliverable = useCallback(() => {
    previewRequest.current?.abort();
    previewRequest.current = null;
    setPreviewNotice(undefined);
    setSavingDeliverable(false);
    setPreviewState({ visible: false, summary: null, loading: false, loaded: null, file: null, textPreview: null, error: null });
    setAttachmentPreview({ visible: false, name: "", entry: null });
  }, []);
  useLayoutEffect(() => {
    closeDeliverable();
    setDeliverablesSheetOpen(false);
    return () => previewRequest.current?.abort();
  }, [active?.context, accountGeneration, spaceThreadId, threadSpaceKey, isConnected, offlineReadOnly, closeDeliverable]);
  const canReadFile = useCallback(() => {
    const current = botStore?.getSnapshot().active;
    return mounted.current && !!current?.context && current.context === active?.context && !current.offlineReadOnly &&
      current.connectionState === "connected" && (current.activeThreadId ?? current.context.threadId) === spaceThreadId &&
      platformAccount?.currentGeneration() === accountGeneration && botStore?.isCurrentDeliverableConnection(current.context) === true;
  }, [botStore, active?.context, spaceThreadId, platformAccount, accountGeneration]);
  const handleOpenDeliverable = useCallback(
    async (summary: BotDeliverableSummary) => {
      if (!botStore || !canReadFile()) return;
      previewRequest.current?.abort();
      const request = previewRequest.current = new AbortController();
      setSavingDeliverable(false);
      setPreviewNotice(undefined);
      setPreviewState({
        visible: true,
        summary,
        loading: true,
        loaded: null,
        file: null,
        textPreview: null,
        error: null,
      });
      try {
        const loaded = await botStore.readDeliverable(summary.deliverableId, request.signal);
        if (request.signal.aborted || !canReadFile()) return;
        const resolved = resolveDeliverablePreview(loaded);
        setPreviewState({
          request,
          visible: true,
          summary,
          loading: false,
          loaded,
          file: resolved.file ?? null,
          textPreview: resolved.textPreview ?? null,
          error: null,
        });
      } catch (error) {
        if (request.signal.aborted || !canReadFile()) return;
        setPreviewState({
          visible: true,
          summary,
          loading: false,
          loaded: null,
          file: null,
          textPreview: null,
          error: error instanceof Error ? error.message : "无法读取交付物",
        });
      }
    },
    [botStore, canReadFile],
  );

  const currentFile = useCallback(() => !!previewState.request && !previewState.request.signal.aborted && canReadFile(),
    [previewState.request, canReadFile]);
  const handleSaveDeliverable = useCallback(() => {
    const loaded = previewState.loaded;
    if (!loaded || savingDeliverable || !currentFile()) return;
    setSavingDeliverable(true);
    setPreviewNotice(undefined);
    void saveBytesToPhone(loaded.fileName, loaded.bytes, loaded.mimeType || "application/octet-stream", currentFile)
      .then(
        saved => {
          if (currentFile() && saved) setPreviewNotice("已保存到所选手机文件夹");
        },
        () => {
          if (currentFile()) setPreviewNotice("未能保存文件，请重试");
        },
      )
      .finally(() => {
        if (currentFile()) setSavingDeliverable(false);
      });
  }, [previewState.loaded, savingDeliverable, currentFile]);

  const handleShareDeliverable = useCallback(() => {
    if (!currentFile()) return;
    if (previewState.textPreview) {
      void Share.share({ message: previewState.textPreview.text }).catch(() => {
        if (currentFile()) setPreviewNotice("暂时无法分享此内容");
      });
      return;
    }
    const loaded = previewState.loaded;
    if (!loaded) return;
    if (loaded.mimeType.startsWith("text/") || loaded.mimeType === "application/json") {
      try {
        const decoded = new TextDecoder("utf-8", { fatal: true }).decode(loaded.bytes);
        void Share.share({ message: decoded }).catch(() => {
          if (currentFile()) setPreviewNotice("暂时无法分享此内容");
        });
      } catch {
        setPreviewNotice("二进制文件请使用「保存到手机」后分享");
      }
    }
  }, [previewState.loaded, previewState.textPreview, currentFile]);

  // P4-D task deliverable snapshots: verified read via the store, preview reuses the deliverable viewer.
  const taskFile = useTaskFilePreview(botStore, active?.tasks.detail?.taskId, showToast);
  const taskFilePreview = taskFile.preview;

  const botAttachmentThumbnailReader = useMemo<ThumbnailSourceReader | undefined>(() => {
    if (!botStore) return undefined;
    return {
      canFetch: false,
      get: (attachmentId: string) => botStore.getAttachmentThumbnailState(attachmentId),
      subscribe: botStore.subscribeAttachmentThumbnails,
      request: () => {},
      retry: () => {},
    };
  }, [botStore]);
  const handleOpenSentAttachment = useCallback((item: MessageAttachmentItem) => {
    if (!botStore || !item.attachmentId) return;
    const entry = botStore.readCachedAttachmentThumbnail(item.attachmentId);
    if (!entry) return;
    setAttachmentPreview({
      visible: true,
      name: imageFilenameWithExt(item.name || "image", entry.mediaType),
      entry,
    });
  }, [botStore]);
  const handleSaveSentAttachment = useCallback(() => {
    const entry = attachmentPreview.entry;
    if (!entry?.bytes || attachmentPreview.saving || !canReadFile()) return;
    const fileName = imageFilenameWithExt(attachmentPreview.name || "image", entry.mediaType);
    const guard = () => canReadFile() && botStore?.readCachedAttachmentThumbnail(entry.attachmentId) === entry;
    setAttachmentPreview(prev => (prev.entry === entry ? { ...prev, saving: true, notice: undefined } : prev));
    void saveBytesToPhone(fileName, entry.bytes, entry.mediaType, guard)
      .then(
        saved => {
          if (guard() && saved) {
            setAttachmentPreview(prev => (prev.entry === entry ? { ...prev, saving: false, notice: "已保存图片到选择的文件夹" } : prev));
          } else if (mounted.current) {
            setAttachmentPreview(prev => (prev.entry === entry ? { ...prev, saving: false } : prev));
          }
        },
        () => {
          if (mounted.current) {
            setAttachmentPreview(prev => (prev.entry === entry ? { ...prev, saving: false, notice: "未保存图片，请重试" } : prev));
          }
        },
      );
  }, [attachmentPreview.entry, attachmentPreview.name, attachmentPreview.saving, botStore, canReadFile]);

  const reportTaskFileResult = useCallback((res: { ok: boolean; message?: string } | undefined) => {
    if (res && !res.ok && res.message && mounted.current) showToast(res.message, "warn");
  }, [showToast]);

  const reportTaskQueueResult = useCallback((res: { ok: boolean; code?: string; message?: string } | undefined) => {
    if (!res || res.ok || !res.message || !mounted.current) return;
    if (res.code === "turn/cancelled" || res.code === "busy") return;
    showToast(res.message, "warn");
  }, [showToast]);

  const title = personalItem?.displayName ?? liveEntry?.bot.displayName ?? cachedEntry?.displayName ?? active?.displayName ?? "Bot";
  const savedAppearance = botAppearancePreference(prefs, currentBotKey);
  const appearance = resolveBotAppearance(personalItem?.avatar ?? liveEntry?.bot.avatar ?? cachedEntry?.avatar,
    personalItem ? { avatar: null, accessory: savedAppearance?.accessory ?? null } : savedAppearance);
  const { avatar, accessory } = appearance;
  const currentModelLabel = (selectedModelId ? botModelName(selectedModelId).name : undefined) || modelOptions[0]?.label || undefined;
  const bubbleAvatar = <BotAvatar avatar={avatar} accessory={accessory} name={title} size={BUBBLE_AVATAR_SIZE} />;

  const request = canManagePersonal && lifecycle === "ready" && platformAccount && isConnected && !offlineReadOnly && !threadRoute
    && active?.connectorRequest && active.connectorRequest.context === active.context && active.connectorRequest.threadId === spaceThreadId
    && botStore && canManageConnector(botStore, active.context, active.connectorRequest.connector) ? active.connectorRequest : null;
  const [guide, setGuide] = useState<{ request: NonNullable<typeof request>; label: string } | null>(null);
  useEffect(() => {
    setGuide(null);
    if (!request || !botStore || !appForeground || chatConnector || detailsOpen) return;
    const controller = new AbortController();
    void connectorGuide(botStore, request.context, request, controller.signal).then(label => {
      if (!controller.signal.aborted && label) setGuide({ request, label });
    });
    return () => controller.abort();
  }, [request, botStore, appForeground, chatConnector, detailsOpen]);
  useEffect(() => { setChatConnector(null); }, [request]);
  const covered = behindDsh || !!taskPage || !!inbox || taskCenterOpen || detailsOpen || quickOpen || !!menuMessage || threadsOpen || attachmentSheetOpen || approvalSheetOpen || selectionOpen
      || previewState.visible || !!taskFilePreview || deliverablesSheetOpen || memoryScreen.visible || !!chatConnector
      || skillsOpen || spacesScreenOpen || spacePickerOpen || transferSheetOpen || !!reviewMessage || computerModalOpen || schedulesOpen
      || (!!modelPickerContext && modelPickerContext === active?.context) || !!queueContext || (!!coordCenter && (coordTopics || !!topicAccessNotice))
      || !!dispatchSheet?.open || directDispatchOpen;
  const location = usePrivateApprovalLocation({ store: botStore, scope: readingScope, navigation: approvalNavigation,
    threadId: spaceThreadId, rows: transcriptRows, reading, foreground: appForeground, allowLookup, blocked: covered,
    unavailable: () => showToast(allowLookup ? "未能定位原审批，请在审批记录中核对" : "当前话题中未找到这项审批", "warn") });
  const homeTarget = homeLocation && homeLocation.context === active?.context && appForeground && !approvalNavigation
    && homeLocation.target.origin.threadId === spaceThreadId ? homeLocation.target : undefined;
  const showTask = (turnId: string, initialId: string, target?: BotHomeTarget) => {
    if (!active?.context || !privateDispatchSnap || revoked || !appForeground) return;
    const index = transcriptRows.findIndex(row => row.messageId && taskAnchors.turnByMessageId.get(row.messageId) === turnId
      && (!row.section || row.section.last));
    if (index >= 0 && !target?.returnToInbox) {
      setTurnFocus(previous => ({ key: transcriptRows[index]!.key, pulse: previous.pulse + 1 }));
      reading.scrollToIndex(index, 0.75);
    }
    if (target && !target.presentation) return;
    setTaskPage({ context: active.context, turnId, initialId: target?.group ? "" : initialId, full: target?.presentation === "full",
      returnTo: target?.returnToInbox ? "inbox" : target ? "home" : "chat" });
  };
  useLayoutEffect(() => { setTaskPage(undefined); }, [privateScope, revoked, active?.context]);
  const focusApproval = useMemo(() => {
    const link = homeTarget?.link;
    return link?.kind === "pending" ? (row: (typeof coordPending)[number]) => row.preview.hostId === link.hostId
      && confirmationBinding(row) === link.confirmation : undefined;
  }, [homeTarget]);
  useEffect(() => {
    if (!homeLocation) return;
    if (!homeTarget) { setHomeLocation(undefined); return; }
    const { link, origin } = homeTarget;
    if (link.kind === "pending") return;
    setHomeLocation(undefined);
    if (link.kind === "card" || link.kind === "live") location.locate(origin.confirmId!);
    if (link.kind === "managed" && dshHosts?.has(link.hostId) && taskState.detail?.taskId === link.taskId) setTaskCenterOpen(true);
    if (link.kind === "dispatch") {
      const task = dispatchTaskList.find(t => t.attemptId === link.attemptId && dispatchBinding(t) === link.binding && t.revision >= link.revision);
      if (task?.source.turnId) showTask(task.source.turnId, task.attemptId, homeTarget);
      else showToast("无法核实原任务或审批，请返回刷新", "warn");
    }
    if (link.kind === "preview" && link.state === "waiting" && dshHosts?.has(link.hostId)) {
      showTask(link.turnId, link.previewId, homeTarget);
    }
  }, [homeLocation, homeTarget]);
  const stopId = stream?.turnId ?? (isAwaitingReply && active?.inFlightRequest?.threadId === spaceThreadId
    ? active?.inFlightRequest?.turnId : undefined);
  const stopPrivate = useCallback(() => {
    if (!mounted.current || !botStore || !stopId || !spaceThreadId || !privateScope || currentScope.current !== replyScope
      || botStore.privateDraftScope() !== privateScope || (stream && stream.threadId !== spaceThreadId)) return;
    void botStore.cancelActiveTurn("user_cancelled", { turnId: stopId, threadId: spaceThreadId, connectionSerial: active?.connectionSerial });
  }, [active?.connectionSerial, botStore, privateScope, replyScope, stopId, stream?.threadId, spaceThreadId]);
  // Live tool phases and route choices update the preview/picker, not existing message rows.
  const messageViews = useMemo(() => new WeakMap<BotTranscriptRow, React.ReactElement>(), [
    replyScope, privateScope, privateDrafts, botStore, spacesSnapshot, botRunRoles, locatedMessages, turnFocus, edge.fresh,
    title, avatar, accessory, colors, fonts, windowWidth, showToast, pluginClipboard, handleCopyText, handleOpenDeliverable,
    active?.computer, active?.computerStateMode, computerRecordByMessageId, liveThumb, overlayState, openComputerModal,
    inlineComputer, threadCapsule.label, insets.bottom, dispatchScope,
    dshHosts, dshSpace, onOpenDshReceipt, active?.undoneMemoryEventIds, supportsMemory, threadSuggestion, request, guide,
    appForeground, recoveryMessageId, active?.privateOperations, reading.capture, handleThreadSuggestion, platformOverlay,
    isConnected, offlineReadOnly, revoked, canShowComputerEntry, privateDispatchSnap, taskAnchors, showKnowledge, knowledge, latestId,
  ]);
  if (!botStore) {
    return (
      <View style={[styles.screen, { backgroundColor: colors.bg, justifyContent: "center", padding: metrics.space.xl, ...screenEdges(insets) }]}>
        <Hint>Bot 服务不可用</Hint>
        <ActionButton label="返回" onPress={back} style={{ alignSelf: "flex-start", marginTop: metrics.space.md }} />
      </View>
    );
  }
  const originThreadId = coordCenter?.link?.originThreadId;
  const sameThread = originThreadId === dshThread;
  const originBlock = (session: typeof active, input: typeof composer) => {
    if (!originThreadId || sameThread) return null;
    if (!coordTopics || isBotCoordTopicId(originThreadId) || botStore.spaces.threadSpace(originThreadId)
      || (originThreadId !== dshContext?.threadId && !session?.threads.some(t => t.threadId === originThreadId))) {
      return "无法确认发起话题的访问权限，请刷新话题列表。";
    }
    if (session?.streaming || session?.inFlightRequest) return "请等当前回复结束或核实发送状态后再切换。";
    if (attachmentDrafts.length || uploadingAttachment) return "请先处理当前话题的附件。";
    if (input.quotes.length) return "请先处理当前话题的引用。";
    if (input.text || voiceBusy) return "请先处理当前话题的草稿或语音输入。";
    return null;
  };
  const originAction = originThreadId ? {
    reason: originBlock(active, composer),
    onPress: async () => {
      if (!currentTopics() || botStore.coordCenter.getSnapshot() !== coordCenter) return;
      if (!sameThread && (sendingDraft.current || attachmentUpload.current || attachmentPickerOpen.current
        || draftRef.current.scope !== draftScope || originBlock(botStore.getSnapshot().active, draftRef.current.composer))) return;
      botStore.closeCoordCenter();
      if (taskCenterOpen) {
        setTaskCenterOpen(false);
        showChat();
      }
      if (sameThread) return;
      const loaded = await botStore.selectThread(originThreadId);
      const current = botStore.getSnapshot().active;
      if (!loaded && mounted.current && current?.context === dshContext && current?.activeThreadId === originThreadId) {
        showToast("未能加载发起话题，请在话题列表重新核实。", "warn");
      }
    },
  } : undefined;
  const connectionGuide = appForeground && request && guide?.request === request ? {
    connector: request.connector, label: guide.label, onPress: () => {
      const current = botStore.getSnapshot();
      if (current.active?.connectorRequest !== request || current.personal.scope !== ownerScope
        || (current.active.activeThreadId ?? current.active.context?.threadId) !== request.threadId
        || botStore.spaces.threadSpace(request.threadId) || !canManageConnector(botStore, request.context, request.connector)) return;
      Keyboard.dismiss();
      const id = request.service === "calendar" ? "google-calendar" : request.service === "drive" ? "google-drive" : request.service ?? request.connector;
      setChatConnector(guide.label === "连接设置" ? {} : { initialConnectorId: id });
    },
  } : undefined;

  const gatewayPresence = snapshot?.bots.find(item => item.nodeId === nodeId && item.bot.botId === botId)?.presence;
  const botStatus = deriveBotStatus({
    connectionState: active?.connectionState,
    offlineReadOnly,
    gatewayPresence,
    hasPendingConfirm: PRIVATE_CHAT_V2 ? pending.length > 0 : visibleConfirmations.length > 0,
    hasUnknownTurn,
    streaming: active?.streaming,
  });

  const statusLabel = canConnect ? botStatus.label : lifecycle === "unverified" ? "正在核对 Bot" : personalBotStateLabel[lifecycle];
  const summaryParts = [statusLabel, currentModelLabel].filter(Boolean).join(" · ");
  function openModel() {
    const context = active?.context;
    if (!context || !botStore || botStore.getSnapshot().active?.context !== context) return;
    Keyboard.dismiss();
    void botStore.refreshModelOptions();
    setModelPickerContext(context);
  }
  const canOpenMemory = canConnect && isConnected && (supportsMemory ||
    (canManagePersonal && supportsAgentProfile && caps.includes(BOT_CAP_PERSONAL_SETTINGS)));
  function openSettings(memory: boolean) {
    if (!canOpenSettings) return;
    Keyboard.dismiss();
    setQuickOpen(false);
    setStartInMemory(memory);
    setFallbackDetailsPage(memory ? "memory" : "menu");
    setChatSettingsOpen(true);
  }
  function closeSettings() {
    if (!mounted.current || initialSettings !== fromHome.current) return;
    if (initialSettings) back();
    else setChatSettingsOpen(false);
  }
  function showChat() {
    setChatSettingsOpen(false);
    if (initialSettings) onShowChat?.();
  }
  const avatarSettings = canOpenSettings ? () => openSettings(false) : undefined;
  const openDirectDispatch = () => {
    if (!dispatchConfigEnabled || !privateDrafts.live(privateScope) || botStore.getSnapshot().active?.context !== active?.context) {
      showToast("话题或连接已变化，请核对后重试", "warn");
      return;
    }
    setQuickOpen(false);
    const { text } = privateDrafts.current();
    if (text.trim()) {
      void botStore.privateDispatch.openFromOrigin({ kind: "direct", text }, { draftSnapshot: text });
    } else {
      setDirectDispatchText("");
      setDirectDispatchOpen(true);
    }
  };
  const dispatchNote = "只带入当前话题正文，引用和附件留在草稿中。确认前不创建会话或入队";
  const newTopicCitation = showKnowledge && supportsThreads && !composerDisabled && !privateBusy && !draft.trim()
    && !attachmentDrafts.length && !knowledge.reference ? async (note: ChatNote & { title: string }) => {
      const idle = (thread: string | null) => {
        const current = botStore.getSnapshot().active;
        const hub = botStore.knowledge.getSnapshot();
        return mounted.current && current?.context === active?.context && hub.connKey === knowledge.connKey && hub.threadId === thread
          && !current?.streaming && !current?.inFlightRequest && !hub.reference && !sendingDraft.current
          && !privateDrafts.hasContent() && !draftRef.current.composer.text && !attachmentUpload.current && !attachmentPickerOpen.current;
      };
      if (creatingCitation.current || !idle(spaceThreadId)) return;
      creatingCitation.current = true;
      try {
        const { threadId } = await botStore.createThread(undefined, undefined, note.spaceId);
        if (!idle(threadId)) return;
        const loaded = await botStore.knowledge.list(note.spaceId);
        if (!idle(threadId)) return;
        const result = loaded.ok ? botStore.knowledge.cite(note.spaceId, note.libraryId, note.ref, note.title) : loaded;
        if (!result.ok) showToast(result.message, "warn");
        else { setSpacesScreenOpen(false); setKnowledgeEntry(undefined); }
      } catch {
        if (idle(spaceThreadId)) showToast("创建话题失败，请检查连接。", "warn");
      } finally { creatingCitation.current = false; }
    } : undefined;
  const quickMenu = (
    <CodexSheet visible={quickOpen} bottomInset={insets.bottom} onClose={() => setQuickOpen(false)}>
      <View accessible accessibilityLabel={`${title}，${statusLabel}`} style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md, padding: metrics.space.xl }}>
        <BotAvatar avatar={avatar} accessory={accessory} name={title} size={42} />
        <View style={{ flex: 1 }}>
          <Text style={text(fonts.body, { weight: "600", color: colors.text })}>{title}</Text>
          <Text style={text(fonts.small, { color: colors.textSecondary })}>{statusLabel}</Text>
        </View>
      </View>
      {canOpenMemory ? <SheetRow icon={<ThinkIcon size={19} color={colors.textSecondary} />} title="管理记忆" onPress={() => openSettings(true)} /> : null}
      {showKnowledge && <SheetRow icon={<FolderIcon size={19} color={colors.textSecondary} />} title="知识库" onPress={() => openKnowledge()} />}
      {PRIVATE_CHAT_V2 && canConnect && !revoked && <>
        {supportsThreads && <SheetRow title="切换话题" icon={<ChatBubbleIcon size={19} color={colors.textSecondary} />} note={threadCapsule.label}
          onPress={() => { setQuickOpen(false); openThreadsSheet(); }} />}
        {canOpenModelPicker && <SheetRow title="对话设置" icon={<SlidersIcon size={19} color={colors.textSecondary} />} note={currentModelLabel}
          onPress={() => { setQuickOpen(false); openModel(); }} />}
        {allowLookup && <AutoReviewSettings store={botStore} />}
        {supportsSchedules && <SheetRow icon={<ClockIcon size={19} color={colors.textSecondary} />} title="定时例程"
          note={`${activeScheduleCount} 条启用中`} onPress={() => {
            setQuickOpen(false); setSchedulesOpen(true); if (isConnected) void botStore.refreshSchedules();
          }} />}
        {canShowComputerEntry && <SheetRow icon={<ControlIcon size={19} color={colors.textSecondary} />} title="电脑控制"
          onPress={() => { setQuickOpen(false); openComputerModal(); }} />}
        {(allowLookup || pending.length > 0) && <SheetRow icon={<ChecklistIcon size={19} color={colors.textSecondary} />}
          title={allowLookup ? "审批记录" : "待确认事项"} note={`${pending.length} 项待确认`}
          onPress={() => { setQuickOpen(false); location.setList(allowLookup ? "history" : "pending"); }} />}
        {dispatchConfigEnabled && <SheetRow icon={<ArrowUpIcon size={19} color={colors.textSecondary} />} title="派发到电脑（选模型与强度）"
          note={dispatchNote} accessibilityLabel={`派发到电脑，${dispatchNote}`} onPress={openDirectDispatch} />}
      </>}
      {canOpenSettings && <SheetRow icon={<GearIcon size={19} color={colors.textSecondary} />} title="Bot 设置" onPress={() => openSettings(false)} />}
    </CodexSheet>
  );
  const webCapabilitySummary = chatFeatures
    ? `联网搜索 ${webStateLabel[chatFeatures.webSearch]} · 网页读取 ${webStateLabel[chatFeatures.webRead]}`
    : isConnected ? "此节点尚未报告联网和附件读取能力" : undefined;

  const hasDeviceSettings = Boolean(webCapabilitySummary || (canManageComputerSettings && isConnected && active?.computer) ||
    (session && platformAccount && !revoked && (liveEntry || cachedEntry || active?.context)));

  // Non-ready personal Bot lifecycle stage (preparing / failed / deleting / deleted / disabled / unverified)
  if (!canConnect) {
    const label = statusLabel;
    const notice =
      lifecycle === "preparing"
        ? "正在为你的个人 Bot 初始化专属隔离空间。就绪后会自动连接，也可以先返回首页稍后再进。"
        : lifecycle === "failed"
          ? "这次准备未能完成。可刷新状态，或点右上角 ⋯ 删除后释放名额重新创建。"
          : lifecycle === "deleting"
            ? "已停用访问，正在清理对话历史、交付物与定时例程。"
            : lifecycle === "deleted"
              ? "此个人 Bot 已删除。"
              : lifecycle === "disabled"
                ? "此个人 Bot 已停用。"
                : "正在读取你的个人 Bot 状态。";
    const waitForStatus = lifecycle === "preparing" || lifecycle === "deleting" || lifecycle === "unverified";
    const retry = waitForStatus || lifecycle === "failed";

    return (
      <View style={[styles.screen, { backgroundColor: colors.bg, ...screenEdges(insets) }]}>
        <View style={[styles.header, { backgroundColor: colors.bg, borderBottomColor: colors.border }]}>
          <TopBarBackButton label="返回首页" onPress={back} />
          {avatarSettings ? <ChatAvatar signals={{ idle: false }} onOpenSettings={avatarSettings}>
            {motion => <BotAvatar avatar={avatar} accessory={accessory} name={title} size={36} motion={motion} />}
          </ChatAvatar> : <BotAvatar avatar={avatar} accessory={accessory} name={title} size={36} />}
          <View style={styles.headerTitleBox}>
            <Text accessibilityRole="header" numberOfLines={1} style={text(fonts.header, { color: colors.text, weight: "600" })}>
              {title}
            </Text>
            <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textSecondary })}>
              {label} · 个人 Bot
            </Text>
          </View>
          {canManagePersonal ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Bot 更多操作"
              onPress={() => {
                Keyboard.dismiss();
                setQuickOpen(true);
              }}
              style={({ pressed }) => [styles.headerBtn, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}
            >
              <MoreIcon size={22} color={colors.text} />
            </Pressable>
          ) : null}
        </View>
        <ScrollView
          contentContainerStyle={{
            flexGrow: 1,
            justifyContent: "center",
            alignItems: "center",
            padding: metrics.space.xxl,
            paddingBottom: insets.bottom + metrics.space.xxl,
            gap: metrics.space.md,
          }}
        >
          <BotAvatar avatar={avatar} accessory={accessory} name={title} size={82} />
          {waitForStatus && !personal?.error ? <BusyIndicator color={colors.textSecondary} /> : null}
          <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={text(fonts.large, { color: colors.text, weight: "700", textAlign: "center" })}>
            {label}
          </Text>
          <Hint style={{ textAlign: "center" }}>{notice}</Hint>
          {personal?.error ? (
            <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger, textAlign: "center" })}>
              {personalBotError(personal.error)}
            </Text>
          ) : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm, justifyContent: "center" }}>
            {retry ? (
              <ActionButton
                label="刷新状态"
                variant="primary"
                disabled={personal?.refreshing}
                onPress={() => void botStore.refreshPersonalDirectory()}
              />
            ) : null}
            {!waitForStatus ? <ActionButton label="返回首页" onPress={back} /> : null}
          </View>
        </ScrollView>
        {canManagePersonal ? quickMenu : null}
        {canManagePersonal && personalItem && ownerScope !== null ? (
          <PersonalBotSettings
            visible={detailsOpen}
            item={personalItem}
            scope={ownerScope}
            store={botStore}
            prefsStore={prefsStore}
            savedAccessory={accessory}
            instructionsAvailable={false}
            summarySubtitle={summaryParts}
            onDeleted={() => {
              void prefsStore?.removeKey(currentBotKey);
            }}
            onClose={closeSettings}
          />
        ) : null}
      </View>
    );
  }

  const subColor =
    botStatus.tone === "danger"
      ? colors.danger
      : botStatus.tone === "warn"
        ? colors.warn
        : botStatus.tone === "online"
          ? colors.online
          : colors.textSecondary;

  const recoveryStatus = recovery?.status ?? "pending";
  const recoveryNotice = recoveryRequest && !revoked ? (
    <View style={{ gap: metrics.space.xs, alignSelf: "stretch", paddingVertical: metrics.space.xs }}>
      <Hint accessibilityLiveRegion="polite">
        {recoveryLabels[recoveryStatus]}
        {!recoveryInline ? ` · ${new Date(recoveryRequest.createdAt).toLocaleString()}` : ""}
      </Hint>
      {sameRecoveryTopic && !recoveryInline && recoveryRequest.text && (hasUnknownTurn || recoveryStatus === "not_dispatched") ? (
        <Text numberOfLines={2} style={text(fonts.small, { color: colors.textSecondary })}>{recoveryRequest.text}</Text>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.xs }}>
        {hasUnknownTurn && !isStreaming ? (
          <ActionButton label={isConnected ? "检查发送状态" : "重连并检查"} size="sm"
            disabled={isReconnecting || recoveryStatus === "checking"}
            onPress={() => void botStore.reconcileUnknownTurn()} />
        ) : null}
        {hasUnknownTurn && (recoveryStatus === "legacy" || recoveryStatus === "unknown" || recoveryStatus === "unavailable") ? (
          <ActionButton label="保留状态，继续聊天" size="sm" onPress={() => {
            if (botStore.getSnapshot().active?.turnRecovery?.request.requestId === recoveryRequest.requestId) botStore.acknowledgeUnconfirmedTurn();
          }} />
        ) : null}
        {sameRecoveryTopic && recoveryStatus === "not_dispatched" && recoveryRequest.text !== undefined ? (
          <ActionButton label="恢复到输入框" size="sm"
            disabled={privateBusy || Boolean(draft.trim()) || attachmentDrafts.length > 0 || uploadingAttachment}
            onPress={() => {
              if (PRIVATE_CHAT_V2) {
                if (!privateDrafts.restore(privateScope)) showToast("当前话题的草稿已变化，未恢复", "warn");
                return;
              }
              const unsent = botStore.takeUnsentDraft();
              if (unsent?.text === undefined) return;
              updateDraft(unsent.text);
              setAttachmentDrafts((unsent.attachments ?? []).map(ref => ({ ref, draft: {
                localId: ref.attachmentId, attachmentId: ref.attachmentId, name: ref.fileName,
                kind: isBotChatImageMimeType(ref.mimeType) ? "image" : "file", byteLength: ref.bytes,
              } })));
            }} />
        ) : null}
      </View>
    </View>
  ) : null;

  const showEmptyTranscript = transcriptMessages.length === 0 && active?.streaming == null
    && !(PRIVATE_CHAT_V2 && transcriptRows.some(row => row.kind === "confirmation" || row.kind === "operation"));
  const transcriptFooter = (recentHistory && hasHistoryPage) || showEmptyTranscript ? (
    <View style={{ gap: metrics.space.md }}>
      {recentHistory && hasHistoryPage ? <View>{historyControl}</View> : null}
      {showEmptyTranscript ? (
        <View style={styles.emptyState}>
          {active?.connectionState === "connecting" ? (
            <>
              <BusyIndicator color={colors.textSecondary} />
              <Hint>{`正在连接 ${title}…`}</Hint>
            </>
          ) : (
            <>
              <BotAvatar avatar={avatar} accessory={accessory} name={title} size={64} />
              <Text style={text(fonts.title, { color: colors.text, weight: "600", textAlign: "center" })}>
                {title}
              </Text>
              {active?.description ? (
                <Text style={text(fonts.small, { color: colors.textSecondary, textAlign: "center" })}>
                  {active.description}
                </Text>
              ) : null}
              {showPersonaOnboarding ? (
                <PersonaOnboardingRow saving={personaSaving} onSelect={preset => void choosePersonaPreset(preset)} />
              ) : null}
              {isConnected && active?.historyLoaded && !hasUnknownTurn && !privateBusy && !draft.trim() && attachmentDrafts.length === 0 ? (
                <View style={{ flexDirection: "row", justifyContent: "center", flexWrap: "wrap", gap: metrics.space.sm }}>
                  {botFirstMessageExamples(chatFeatures).map(example => (
                    <ActionButton key={example.label} label={example.label} size="sm"
                      onPress={() => PRIVATE_CHAT_V2 ? privateDrafts.fillEmpty(privateScope, example.text) : updateDraft(example.text)} />
                  ))}
                </View>
              ) : !isConnected ? (
                <Hint style={{ textAlign: "center" }}>当前暂无本机缓存对话，连上节点后即可开始对话。</Hint>
              ) : null}
            </>
          )}
        </View>
      ) : null}
    </View>
  ) : undefined;
  const renderVisibleItem = (row: { item: BotTranscriptRow; index: number }) => {
    const { item } = row;
    if (!replyScope || item.kind !== "message" || item.messageId === recoveryMessageId) return renderTranscriptItem(row);
    const cached = messageViews.get(item);
    if (cached) return cached;
    const view = renderTranscriptItem(row);
    messageViews.set(item, view);
    return view;
  };
  const actionsEnabled = supportsBotReplyActions(active?.context) && isConnected && !offlineReadOnly && !revoked;
  const invokeAction = async (action: BotWireAction) => {
    const result = await botStore.invokeReplyAction(action);
    if (!mounted.current || !result || currentScope.current !== replyScope) return;
    if (result.kind === "approval") location.locate(result.confirmId);
    if (result.kind !== "navigate") return;
    if (result.target === "approval") location.locate(result.ref);
    if (result.target === "task" && botStore.supportsCoordTopics()) void botStore.openCoordTopic(action.source.threadId, result.ref);
    if (result.target === "message") {
      const rows = transcriptRowsRef.current;
      const index = rows.findLastIndex(row => row.messageId === result.ref);
      if (index < 0) return showToast("原消息未加载，请在本话题历史中查看", "warn");
      setTurnFocus(previous => ({ key: rows[index]!.key, pulse: previous.pulse + 1 }));
      reading.scrollToIndex(index, 0.75);
    }
  };
  const renderTranscriptItem = ({ item, index }: { item: BotTranscriptRow; index: number }) => {
    if (item.kind === "date") return <Text style={text(fonts.micro, { textAlign: "center", color: colors.textTertiary })}>{item.date}</Text>;
    if (item.kind === "operation" && item.turnId) return <>
      {!item.groupedSteps && <PrivateSteps store={botStore} turnId={item.turnId} />}
      {actionsEnabled && <ReplySuggestions store={botStore} operationTurn={item.turnId} onInvoke={invokeAction} />}
    </>;
    if (item.kind === "report" && item.report) return <View style={[styles.resumeNotice, { backgroundColor: colors.bgElevated, borderColor: colors.borderStrong }]}>
      <Text style={text(fonts.small, { color: colors.text, flex: 1 })}>
        {item.report.kind === "milestone" ? "阶段成果" : item.report.kind === "failure" ? "任务异常" : "任务结果"}
        {` · ${new Date(item.report.occurredAt).toLocaleString()}\n${item.report.summary ?? "请在跟进卡中核实"}`}
      </Text>
    </View>;
    if (item.kind === "history") return <View>{historyControl}</View>;
    if (item.kind === "recovery") return recoveryNotice ?? <View />;
    if (item.kind === "reconnecting") {
      return (
        <View style={[styles.resumeNotice, { backgroundColor: colors.bgElevated, borderColor: colors.borderStrong }]}>
          <BusyIndicator size="small" color={colors.textSecondary} />
          <Text style={text(fonts.tiny, { color: colors.textSecondary, flex: 1 })}>
            网络波动，正在按序号续接回复…
          </Text>
        </View>
      );
    }
    const livePreview = () => {
      if (!streamingHasComputerActivity || !active?.computer) return null;
      const lastTool = streamingComputerTools.at(-1);
      const view = lastTool && humanizeBotTool(lastTool);
      const summary = view ? (view.detail ? `${view.label} · ${view.detail}` : view.label)
        : isThisBotOperatingMac ? "Bot 正在操作 Mac 虚拟副屏…" : "查看 Mac 虚拟副屏";
      return <BotComputerPreviewCard mode="live_operating" compact={!inlineComputer} stateMode={active.computerStateMode === "bot_active" && !isThisBotOperatingMac ? null : active.computerStateMode}
        display={active.computer.display} syncingLive={thumbSyncing} summary={summary}
        thumbnailUri={!preferChrome && liveThumb?.turnId === active.streaming?.turnId ? liveThumb?.dataUri : null}
        tailnetHint={preferChrome ? "点击查看 Mac 专属 Chrome，接管后可登录"
          : platformOverlay && overlayState !== "ready" ? "点击按需接入 Tailnet 查看实时画面" : null}
        onPress={openComputerModal} />;
    };
    if (item.kind === "confirmation") {
      const id = item.confirmId!;
      const pulse = location.focus.id === id ? location.focus.pulse : 0;
      if (item.approvals && item.turnId) {
        const streaming = item.turnId === active?.streaming?.turnId;
        const controls = !item.splitHosts && isConnected && !offlineReadOnly && canShowComputerEntry && (streaming
          ? streamingHasComputerActivity : latestLiveComputerRecord?.turnId === item.turnId && !active?.streaming);
        return <View collapsable={false} ref={view => location.bind(id, view)}>
          <PrivateApprovalHistory key={readingScope} store={botStore} turnId={item.turnId} cards={item.approvals} pendingIds={pending}
            streaming={streaming} splitHosts={item.splitHosts} focusPulse={pulse} onDetailChange={setApprovalSheetOpen}
            preview={controls && streaming && inlineComputer ? livePreview() : null} onOpenComputer={controls ? confirmId => {
              openComputerModal();
              const card = confirmId && item.approvals?.find(row => row.confirmId === confirmId);
              if (card && streaming) setComputerApproval({ id: card.confirmId, binding: confirmationBinding(card), revision: card.revision });
            } : undefined} />
        </View>;
      }
      const entry = visibleConfirmations.find(candidate => candidate.confirmation.confirmId === id);
      if (!entry) return <View />;
      return (
        <View collapsable={false} ref={view => location.bind(id, view)}>
        <BotConfirmationCard
          privateChat={PRIVATE_CHAT_V2}
          focusPulse={pulse || (!replyScope && index === 0 ? focusPulse : 0)}
          confirmation={entry.confirmation}
          routeChanged={entry.routeChanged}
          answerable={isConnected && !offlineReadOnly && !revoked}
          busy={entry.submitting}
          error={entry.error}
          onRespond={decision => {
            void botStore.respondConfirmation(entry.confirmation.confirmId, decision).then(ok => {
              if (ok && mounted.current && botStore.getSnapshot().active?.context === active?.context) showToast("决定已提交", "info");
            });
          }}
        />
        </View>
      );
    }
    if (item.kind === "streaming" && active?.streaming) {
      const tools = item.groupedSteps ? null : <>
            {replyScope && <PrivateSteps inline store={botStore} turnId={active.streaming.turnId} />}
            {livePreview()}
          </>;
      if (replyScope && item.section) {
        const turnId = active.streaming.turnId;
        return <BotReplyGroup scope={replyScope} spaceKey={threadSpaceKey} section={item.section} streaming
          steps={tools} onSelectionChange={setSelectionOpen}
          onQuote={quoteText && ((value, start) => quoteText("assistant", value, false, `turn:${turnId}`, start))}
          messageId={active.streaming.turnId} content={active.streaming.text} time={active.streaming.startedAt} truncated={undefined}
          name={title} renderAvatar={size => <BotAvatar avatar={avatar} accessory={accessory} name={title} size={size} />}
          enter={false} linksEnabled={isConnected && !offlineReadOnly} clipboard={pluginClipboard} notify={showToast}>
          {null}
        </BotReplyGroup>;
      }
      return (
        <PeerBubbleFrame avatar={bubbleAvatar} runEdges={messageRunEdges(botRunRoles, index, true)} stretchBody header={tools}>
            <ChatReveal signal={!!active.streaming.text.trim()}>
            {active.streaming.text.trim().length > 0 ? (
              <ParagraphActions text={active.streaming.text} onCopy={handleCopyText} onQuote={quoteText && (value => quoteText("assistant", value))}>
                <MarkdownBlock source={active.streaming.text} selectable={false} linksEnabled={isConnected && !offlineReadOnly} onCopyCode={handleCopyText} />
              </ParagraphActions>
            ) : (
              <Text style={text(fonts.body, { color: colors.textSecondary })}>{visibleConfirmations.length ? "等待确认" : "正在组织回答…"}</Text>
            )}
            </ChatReveal>
            {appForeground && isConnected && !visibleConfirmations.length && !botStatus.thinking && !streamingHasComputerActivity && <PulseView active minOpacity={0.2} duration={650} style={{ alignSelf: "flex-start" }}>
              <Text importantForAccessibility="no" style={text(fonts.small, { color: colors.warn })}>
                ▍
              </Text>
            </PulseView>}
        </PeerBubbleFrame>
      );
    }
    const msg = item.messageId ? locatedMessages.get(item.messageId) : undefined;
    if (!msg) return <View />;
    const grouped = item.kind === "message" && msg.role === "assistant" ? replyScope : null;
    const cards = item.section && !item.section.last ? null : <>
        {turnFocus.key === item.key && <CardFocus pulse={turnFocus.pulse} />}
        <View style={{ gap: metrics.space.xs, paddingLeft: !grouped && msg.role === "assistant" ? BUBBLE_INDENT : 0 }}>
        {msg.messageId === recoveryMessageId ? recoveryNotice : null}
        {showKnowledge && msg.role === "assistant" && <KnowledgeReply key={msg.messageId} store={botStore} knowledge={knowledge}
          message={msg} latest={latestId === msg.messageId} open={openKnowledge} onSave={setReview} />}
        {(() => {
          const computerRecord = computerRecordByMessageId.get(msg.messageId);
          if (!computerRecord || item.groupedSteps || active?.computer?.botEnabled === false) return null;
          const canOpenLive = computerRecord.live && canShowComputerEntry && isConnected && !offlineReadOnly;
          return (
            <View style={{ alignSelf: "flex-start", width: grouped ? "100%" : "94%" }}>
              <BotComputerPreviewCard
                compact={!inlineComputer}
                mode={canOpenLive ? "live_completed" : "expired_locked"}
                stateMode={canOpenLive ? active?.computerStateMode : null}
                display={active?.computer?.display ?? null}
                thumbnailUri={canOpenLive && !computerRecord.browser && liveThumb?.turnId === computerRecord.turnId ? liveThumb.dataUri : null}
                summary={computerRecord.summary}
                tailnetHint={
                  canOpenLive && computerRecord.browser ? "点击查看 Mac 专属 Chrome" : canOpenLive && platformOverlay && overlayState !== "ready"
                    ? "点击按需接入 Tailnet 查看实时屏幕"
                    : null
                }
                onPress={canOpenLive ? openComputerModal : undefined}
              />
            </View>
          );
        })()}
        {dshAuthorized && (!botStore.spaces.messageRoute(msg.messageId) || botStore.spaces.messageRoute(msg.messageId)?.spaceId === dshSpace)
          ? msg.dshDispatches?.filter(receipt => dshHosts?.has(receipt.hostId)).map((receipt, index) => (
          <Pressable key={`${receipt.hostId}:${receipt.sessionId}:${index}`} accessibilityRole="button"
            accessibilityLabel={`在工作台打开关联会话，${receipt.hostName}，${receipt.workspaceName}，尾号 ${receipt.sessionId.slice(-8)}`}
            onPress={() => { Keyboard.dismiss(); onOpenDshReceipt(receipt); }}
            style={({ pressed }) => [styles.receiptCard, { backgroundColor: colors.bgElevated,
              borderColor: colors.border, opacity: pressed ? 0.75 : 1 }]}>
            <LaptopIcon size={16} color={colors.textSecondary} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>关联会话 · 在工作台打开</Text>
              <Hint>{receipt.hostName} · {receipt.workspaceName}</Hint>
              <Text style={text(fonts.tiny, { color: colors.textSecondary })}>会话尾号 {receipt.sessionId.slice(-8)}</Text>
            </View>
            <ChevronRightIcon size={11} color={colors.textTertiary} />
          </Pressable>
        )) : null}
        {msg.dispatchReceipt?.sessionId && dshAuthorized && dshHosts?.has(msg.dispatchReceipt.hostId)
          && (!botStore.spaces.messageRoute(msg.messageId) || botStore.spaces.messageRoute(msg.messageId)?.spaceId === dshSpace) ? (
          <Pressable accessibilityRole="button"
            accessibilityLabel={`在工作台打开派发任务会话，${msg.dispatchReceipt.hostName}，${msg.dispatchReceipt.workspaceName}，尾号 ${msg.dispatchReceipt.sessionId.slice(-8)}${msg.dispatchReceipt.files?.length ? `，声明了 ${msg.dispatchReceipt.files.length} 个文件` : ""}`}
            onPress={() => {
              Keyboard.dismiss();
              onOpenDshReceipt({
                hostId: msg.dispatchReceipt!.hostId,
                hostName: msg.dispatchReceipt!.hostName,
                workspaceName: msg.dispatchReceipt!.workspaceName,
                sessionId: msg.dispatchReceipt!.sessionId!,
              });
            }}
            style={({ pressed }) => [styles.receiptCard, { backgroundColor: colors.bgElevated,
              borderColor: colors.border, opacity: pressed ? 0.75 : 1 }]}>
            <LaptopIcon size={16} color={colors.textSecondary} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>
                {msg.dispatchReceipt.milestone === "needs_user" ? "等待处理审批或提问 · 在工作台打开" : "关联派发会话 · 在工作台打开"}
              </Text>
              <Hint>
                {msg.dispatchReceipt.hostName} · {msg.dispatchReceipt.workspaceName}
                {msg.dispatchReceipt.files?.length ? ` · 声明了 ${msg.dispatchReceipt.files.length} 个文件` : ""}
              </Hint>
            </View>
            <ChevronRightIcon size={11} color={colors.textTertiary} />
          </Pressable>
        ) : null}
        {msg.sources?.length || (connectionGuide && request?.messageId === msg.messageId) ? (
          <BotReplySources sources={msg.sources} guide={request?.messageId === msg.messageId ? connectionGuide : undefined}
            linksEnabled={isConnected && !offlineReadOnly}
            onLinkError={() => showToast("无法打开来源链接", "warn")} />
        ) : null}
        {msg.role === "user" && msg.turnError ? (
          <Text
            accessibilityRole="text"
            style={text(fonts.tiny, { color: colors.danger, textAlign: "right", paddingHorizontal: metrics.space.xs })}
          >
            {msg.turnError.message}
          </Text>
        ) : null}
        {msg.role === "assistant" && msg.memoryEvents?.length && supportsMemory ? (
          <BotMemoryCapsule
            events={msg.memoryEvents}
            undoneEventIds={active?.undoneMemoryEventIds ?? []}
            canMutate={isConnected && !offlineReadOnly && !revoked}
            onInspect={scope => {
              Keyboard.dismiss();
              setMemoryScreen({ visible: true, scope });
            }}
            onUndo={async event => {
              try {
                await botStore.undoMemoryEvent(event);
                showToast("已撤销记忆变更", "success");
              } catch (err) {
                showToast(err instanceof Error ? err.message : "撤销失败", "error");
              }
            }}
          />
        ) : null}
        {!actionsEnabled && threadSuggestion?.messageId === msg.messageId ? (
          <View style={styles.threadSuggestRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={threadSuggestion.label}
              accessibilityHint="新建这个话题并把原问题填入输入框，不会自动发送"
              onPress={() => void handleThreadSuggestion(threadSuggestion)}
              style={({ pressed }) => [styles.threadSuggestBtn, {
                backgroundColor: pressed ? colors.bgRow : colors.bgElevated, borderColor: colors.border,
              }]}
            >
              <ChatBubbleIcon size={14} color={colors.textSecondary} />
              <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "600", flexShrink: 1 })}>
                {threadSuggestion.label}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="不用另开话题"
              hitSlop={8}
              onPress={() => dismissThreadSuggestion(threadSuggestion.messageId)}
              style={({ pressed }) => [styles.threadSuggestDismiss, { opacity: pressed ? 0.6 : 1 }]}
            >
              <CloseIcon size={12} color={colors.textTertiary} />
            </Pressable>
          </View>
        ) : null}
        {msg.deliverables && msg.deliverables.length > 0 ? (
          <View style={styles.deliverableList}>
            <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>
              {`交付 ${msg.deliverables.length} 个文件 · ${formatByteSize(msg.deliverables.reduce((sum, file) => sum + file.bytes, 0))}`}
            </Text>
            {msg.deliverables.map(deliv => (
              <Pressable
                key={deliv.deliverableId}
                accessibilityRole="button"
                onPressIn={measurePreviewSource} accessibilityLabel={`预览交付物 ${deliv.fileName}`}
                disabled={offlineReadOnly || !isConnected}
                onPress={() => void handleOpenDeliverable(deliv)}
                style={({ pressed }) => [
                  styles.deliverableCard,
                  {
                    borderColor: colors.border,
                    backgroundColor: pressed ? colors.bgRow : colors.bgElevated,
                    opacity: offlineReadOnly || !isConnected ? 0.55 : 1,
                  },
                ]}
              >
                <FileTypeBadge name={deliv.fileName} size={38} />
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>
                    {deliv.fileName}
                  </Text>
                  <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textTertiary })}>
                    {`${formatByteSize(deliv.bytes)} · ${offlineReadOnly ? "离线暂不可预览" : "点击预览或保存"}`}
                  </Text>
                </View>
                <ChevronRightIcon size={13} color={colors.textTertiary} />
              </Pressable>
            ))}
          </View>
        ) : null}
        {dispatchConfigEnabled && dshAuthorized && privateDispatchSnap && msg.role === "assistant" &&
          <DispatchTurnCard store={botStore} snapshot={privateDispatchSnap} scope={dispatchScope} tasks={taskAnchors.byMessageId.get(msg.messageId) ?? []}
            messageId={msg.messageId} turnId={taskAnchors.turnByMessageId.get(msg.messageId)} bottomInset={insets.bottom}
            name={title} avatar={avatar} accessory={accessory} threadTitle={threadCapsule.label} />}
        </View>
    </>;
    if (grouped) {
      const route = botStore.spaces.messageRoute(msg.messageId);
      const threadSpace = spaceThreadId ? spacesSnapshot.threadRoutes[spaceThreadId] : undefined;
      const space = route?.threadId === spaceThreadId ? route : threadSpace;
      return <BotReplyGroup scope={grouped} spaceKey={JSON.stringify([space?.spaceId, space?.contextId])}
        taskCard={taskAnchors.byMessageId.has(msg.messageId) || taskAnchors.pendingMessageId === msg.messageId || Boolean(msg.dispatchReceipt)}
        detailed={Boolean(msg.sources?.length || msg.deliverables?.length || msg.dshDispatches?.length || msg.dispatchReceipt || taskAnchors.byMessageId.has(msg.messageId))}
        actions={actionsEnabled && !msg.dispatchReceipt && msg.messageId === latestId && <ReplySuggestions store={botStore} messageId={msg.messageId}
          operationTurn={item.turnId ?? replyTurnId(msg)}
          onInvoke={invokeAction} thread={threadSuggestion?.messageId === msg.messageId ? {
            label: threadSuggestion.label, onPress: () => void handleThreadSuggestion(threadSuggestion),
            onDismiss: () => dismissThreadSuggestion(msg.messageId),
          } : undefined} />}
        steps={!item.groupedSteps && <PrivateSteps inline={!!msg.text.trim()} store={botStore} messageId={msg.messageId} turnId={item.turnId ?? replyTurnId(msg)} />}
        onSelectionChange={setSelectionOpen}
        onMore={() => { Keyboard.dismiss(); setMenu({ scope: readingScope, messageId: msg.messageId, position: reading.capture() }); }}
        onQuote={quoteText && ((value, start) => quoteText("assistant", value, msg.truncated, msg.messageId, start))}
        section={item.section} messageId={msg.messageId} content={msg.text} time={msg.createdAt} truncated={msg.truncated}
        name={title} renderAvatar={size => <BotAvatar avatar={avatar} accessory={accessory} name={title} size={size} />}
        enter={edge.fresh === msg.messageId} linksEnabled={isConnected && !offlineReadOnly}
        clipboard={pluginClipboard} notify={showToast}>{cards}</BotReplyGroup>;
    }
    return (
      <View style={{ gap: metrics.space.xs }}>
        <ChatReveal enter={edge.fresh === msg.messageId}>
          <ChatBubbleRow privateChat role={msg.role} content={msg.text} time={msg.createdAt} truncated={msg.truncated}
            privateWidth={replyScope ? "85%" : undefined}
            onSelectionChange={replyScope ? setSelectionOpen : undefined}
            attachments={msg.attachments?.length ? msg.attachments.map(file => {
              const isImage = isBotChatImageMimeType(file.mimeType);
              return {
                key: file.attachmentId,
                kind: isImage ? "image" : "file",
                name: file.fileName,
                attachmentId: file.attachmentId,
                mimeType: file.mimeType,
                bytes: file.bytes,
                // MessageAttachmentGroup checks the read-only RAM reader reactively and hides preview hint when evicted.
                canPreview: isImage,
              };
            }) : undefined}
            attachmentThumbnailReader={botAttachmentThumbnailReader}
            onPressAttachment={handleOpenSentAttachment}
            onQuote={quoteText && ((value, start) => quoteText(msg.role, value, msg.truncated, msg.messageId, start))}
            avatar={bubbleAvatar} runEdges={messageRunEdges(botRunRoles, index, true)}
            linksEnabled={isConnected && !offlineReadOnly} onCopyText={handleCopyText} />
        </ChatReveal>
        {cards}
      </View>
    );
  };

  // Single-slot prioritized edge banner.
  const edgeBanner = revoked ? (
    <View style={[styles.banner, { backgroundColor: colors.dangerSoft, borderBottomColor: colors.border }]}>
      <Text style={text(fonts.small, { color: colors.danger, flex: 1 })}>
        {active?.lastError || "你对该 Bot 的访问权限已失效，本机离线缓存已自动清理。"}
      </Text>
      <ActionButton label="返回首页" size="sm" onPress={back} />
    </View>
  ) : hasUnknownTurn ? (
    <View style={[styles.banner, { backgroundColor: colors.bgElevated, borderBottomColor: colors.border }]}>
      <Text style={text(fonts.tiny, { color: colors.warn, flex: 1 })}>
        {recoveryLabels[recoveryStatus]}
      </Text>
      <ActionButton label={isConnected ? "检查状态" : "重连并检查"} size="sm"
        disabled={isReconnecting || recoveryStatus === "checking" || isStreaming}
        onPress={() => void botStore.reconcileUnknownTurn()} />
    </View>
  ) : offlineReadOnly ? (
    <View style={[styles.banner, { backgroundColor: colors.bgRow, borderBottomColor: colors.border }]}>
      <Text style={text(fonts.tiny, { color: colors.textSecondary, flex: 1 })}>
        离线只读 · 外部链接已禁用
        {active?.offlineSavedAt ? ` · 缓存于 ${new Date(active.offlineSavedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}
      </Text>
      <ActionButton label="重连" size="sm" onPress={() => void botStore.reconnectActive()} />
    </View>
  ) : noAssignedModels ? (
    <View style={[styles.banner, { backgroundColor: colors.bgElevated, borderBottomColor: colors.border }]}>
      <Text style={text(fonts.tiny, { color: colors.warn, flex: 1 })}>
        管理员尚未为当前账号分配可用模型，请联系管理员在 Gateway 中配置。
      </Text>
      <ActionButton label="刷新" size="sm" onPress={() => void botStore.reconnectActive()} />
    </View>
  ) : active?.actionUncertain && actionsEnabled ? (
    <View style={[styles.banner, { backgroundColor: colors.bgElevated, borderBottomColor: colors.border }]}>
      <Text style={text(fonts.tiny, { color: colors.warn, flex: 1 })}>快捷操作待核实</Text>
      <ActionButton label="重新核实" size="sm" onPress={() => void botStore.refreshPrivateRecords()} />
    </View>
  ) : active?.lastError ? (
    <View style={[styles.banner, { backgroundColor: colors.dangerSoft, borderBottomColor: colors.border }]}>
      <Text style={text(fonts.tiny, { color: colors.danger, flex: 1 })}>{active.lastError}</Text>
      <ActionButton label="重连" size="sm" onPress={() => void botStore.reconnectActive()} />
    </View>
  ) : null;

  const deliverables = active?.deliverables ?? [];
  const canShareLoaded = Boolean(
    previewState.textPreview ||
      (previewState.loaded &&
        (previewState.loaded.mimeType.startsWith("text/") || previewState.loaded.mimeType === "application/json")),
  );
  const transcriptContent = PRIVATE_CHAT_V2 ? [styles.transcriptContent,
    { paddingTop: 16, paddingBottom: 14, paddingHorizontal: windowWidth <= 354 ? 12 : 16, maxWidth: 692,
      width: "100%" as const, alignSelf: "center" as const }] : styles.transcriptContent;

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg, ...screenEdges(insets) }]}>
      <View style={{ flex: 1, display: taskCenterOpen ? "none" : "flex" }}
        accessibilityElementsHidden={taskCenterOpen}
        importantForAccessibility={taskCenterOpen ? "no-hide-descendants" : "auto"}>
      {PRIVATE_CHAT_V2 ? <PrivateChatHeader name={title} avatar={avatar} accessory={accessory}
        topic={threadCapsule.label} taskCount={canShowHeaderTasks ? dispatchTaskCount(dispatchTaskList, privateDispatchSnap, dispatchScope) : undefined}
        online={isConnected && !offlineReadOnly && appForeground} pending={pending.length} busy={isStreaming || isAwaitingReply}
        status={!appForeground ? "已暂停" : active?.cancellingTurnId ? "正在停止…" : isAwaitingReply ? "正在等待回复…" : statusLabel}
        signals={{ composing: composing || listening, idle: appForeground && isConnected && !offlineReadOnly && !active?.inFlightRequest && !isStreaming && !pending.length,
          thinking: appForeground && !pending.length && botStatus.thinking, completedTurnId: active?.completedTurnId }}
        uncertain={hasUnknownTurn || !!privateCards?.some(card => card.execution === "unknown")
           || (dispatchConfigEnabled && (dispatchStatus?.tone === "warn" || Boolean(dispatchSheet?.unverifiedOperationId)))}
        tasks={headerTaskLabel}
        onTasks={canShowHeaderTasks || (allowLookup && !revoked) ? () => { Keyboard.dismiss(); setInbox("overview"); } : undefined}
        onThreads={supportsThreads && !revoked ? openThreadsSheet : undefined}
        onOpenSettings={avatarSettings}
        onPending={() => { Keyboard.dismiss(); if (pending.length === 1) location.locate(pending[0]!); else setInbox("todo"); }}
        onBack={() => { privateDrafts.cancel(); Keyboard.dismiss(); back(); }}
        onMore={() => { Keyboard.dismiss(); setQuickOpen(true); }} /> :
      <View style={[styles.header, { backgroundColor: colors.bg, borderBottomColor: colors.border }]}>
        <TopBarBackButton label="返回首页" onPress={() => { speechSession.cancel(); Keyboard.dismiss(); back(); }} />

        <ChatAvatar onOpenSettings={avatarSettings} signals={{
          composing: composing || speechState.phase === "listening", idle: appForeground && botStatus.tone === "online" && !active?.inFlightRequest && !isStreaming,
          thinking: appForeground && botStatus.thinking,
          completedTurnId: active?.completedTurnId,
        }}>
          {motion => <BotAvatar avatar={avatar} accessory={accessory} name={title} size={36} motion={motion} />}
        </ChatAvatar>

        <View style={styles.headerTitleBox}>
          <Text accessibilityRole="header" numberOfLines={1} style={text(fonts.header, { color: colors.text, weight: "600" })}>
            {title}
          </Text>
          <View style={styles.headerMeta}>
            <Text accessibilityRole={showConfirmations ? "button" : undefined}
              accessibilityLabel={showConfirmations ? `${botStatus.label}，定位到待确认事项` : undefined}
              onPress={showConfirmations ? locateLatest : undefined} numberOfLines={1} style={text(fonts.micro, { color: subColor, weight: "600", flexShrink: 0 })}>
              {botStatus.label}
            </Text>
            {threadSpaceLabel ? (
              <Text numberOfLines={1} accessibilityLabel={`本话题空间：${threadSpaceLabel}`}
                style={text(fonts.micro, { color: colors.textSecondary, flexShrink: 1, minWidth: 0 })}>
                · {threadSpaceLabel}
              </Text>
            ) : null}
            {currentModelLabel && modelOptions.length <= 1 ? (
              <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textTertiary, flexShrink: 1, minWidth: 0 })}>
                · {currentModelLabel}
              </Text>
            ) : personalItem ? (
              <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textTertiary, flexShrink: 1, minWidth: 0 })}>
                · 个人 Bot
              </Text>
            ) : null}
          </View>
        </View>

        {computerCapsule ? (() => {
          const iconInk =
            computerCapsule.tone === "online"
              ? colors.online
              : computerCapsule.tone === "warn"
                ? colors.warn
                : computerCapsule.tone === "danger"
                  ? colors.danger
                  : computerCapsule.tone === "muted"
                    ? colors.textTertiary
                    : colors.text;
          const dotColor =
            computerCapsule.tone === "online"
              ? colors.online
              : computerCapsule.tone === "warn"
                ? colors.warn
                : computerCapsule.tone === "danger"
                  ? colors.danger
                  : computerCapsule.tone === "idle"
                    ? colors.online
                    : null;
          if (!wideHeader) {
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={computerCapsule.accessibilityLabel}
                onPress={openComputerModal}
                style={({ pressed }) => [
                  styles.headerBtn,
                  {
                    backgroundColor: pressed
                      ? colors.bgRow
                      : computerCapsule.tone === "online"
                        ? colors.onlineSoft
                        : computerCapsule.tone === "danger"
                          ? colors.dangerSoft
                          : "transparent",
                  },
                ]}
              >
                <ControlIcon size={18} color={iconInk} />
                {dotColor ? (
                  <View style={styles.computerDotWrap}>
                    <View style={[styles.computerDot, { backgroundColor: dotColor, borderColor: colors.bg }]} />
                  </View>
                ) : null}
              </Pressable>
            );
          }
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={computerCapsule.accessibilityLabel}
              onPress={openComputerModal}
              style={({ pressed }) => [
                styles.computerCapsule,
                {
                  backgroundColor:
                    pressed
                      ? colors.bgRow
                      : computerCapsule.tone === "online"
                        ? colors.onlineSoft
                        : computerCapsule.tone === "danger"
                          ? colors.dangerSoft
                          : colors.bgPill,
                  borderColor:
                    computerCapsule.tone === "warn"
                      ? colors.warn
                      : computerCapsule.tone === "danger"
                        ? colors.danger
                        : computerCapsule.tone === "online"
                          ? colors.online
                          : colors.border,
                },
              ]}
            >
              <ControlIcon size={16} color={iconInk} />
              <Text numberOfLines={1} style={text(fonts.micro, { color: iconInk, weight: "600" })}>
                {computerCapsule.label}
              </Text>
            </Pressable>
          );
        })() : null}

        {supportsSchedules && !revoked ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={activeScheduleCount > 0 ? `定时例程，${activeScheduleCount} 条启用中` : "定时例程"}
            onPress={() => {
              Keyboard.dismiss();
              setSchedulesOpen(true);
              if (isConnected) void botStore.refreshSchedules();
            }}
            style={({ pressed }) => [styles.headerBtn, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}
          >
            <ClockIcon size={18} color={colors.text} />
            {activeScheduleCount > 0 ? (
              <View style={[styles.schedDot, { backgroundColor: colors.online }]} />
            ) : null}
          </Pressable>
        ) : null}

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Bot 更多操作"
          onPress={() => {
            Keyboard.dismiss();
            setQuickOpen(true);
          }}
          style={({ pressed }) => [styles.headerBtn, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}
        >
          <MoreIcon size={22} color={colors.text} />
        </Pressable>
      </View>}

      {edgeBanner}

      {computerStatusStrip ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={computerStatusStrip.accessibilityLabel}
          onPress={openComputerModal}
          style={({ pressed }) => [
            styles.computerStrip,
            {
              backgroundColor: pressed
                ? colors.bgPill
                : computerStatusStrip.tone === "danger"
                  ? colors.dangerSoft
                  : colors.bgRow,
              borderBottomColor: colors.border,
            },
          ]}
        >
          <LaptopIcon
            size={14}
            color={computerStatusStrip.tone === "danger" ? colors.danger : colors.warn}
          />
          <Text
            numberOfLines={1}
            style={text(fonts.tiny, {
              color: computerStatusStrip.tone === "danger" ? colors.danger : colors.warn,
              weight: "600",
              flex: 1,
            })}
          >
            {computerStatusStrip.label}
          </Text>
          <View style={styles.computerStripAction}>
            <Text
              style={text(fonts.tiny, {
                color: computerStatusStrip.tone === "danger" ? colors.danger : colors.warn,
                weight: "600",
              })}
            >
              {computerStatusStrip.actionLabel}
            </Text>
            <ChevronRightIcon
              size={11}
              color={computerStatusStrip.tone === "danger" ? colors.danger : colors.warn}
            />
          </View>
        </Pressable>
      ) : null}

      {coord && <BotCoordCard key={JSON.stringify([nodeId, botId, coord.threadId, active?.connectionSerial])}
        store={botStore.coord} snapshot={coord} pending={coordPending} bottomInset={insets.bottom}
        focusApproval={focusApproval}
        onOpenTopic={coordTopics ? goalId => { if (currentTopics()) void botStore.openCoordTopic(coord.threadId, goalId); } : undefined}
        onReviewPending={dispatchConfigEnabled ? confirmId => {
          void botStore.privateDispatch.openFromOrigin({ kind: "pending", confirmId });
        } : undefined}
        onOpen={receipt => { if (isConnected && dshAuthorized && dshHosts?.has(receipt.hostId)) onOpenDshReceipt(receipt); }}
        hosts={dshAuthorized ? dshHosts : null} />}
      {routeChoice && <BotRouteChoicePanel key={routeChoice.intentId} store={botStore} choice={routeChoice}
        approvalVisible={visibleConfirmations.some(entry => entry.confirmation.turnId === active?.streaming?.turnId
          && isBotRouteApproval(entry.confirmation.toolName) && !entry.routeChanged && !entry.submitting
          && entry.confirmation.expiresAt > Date.now())} />}
      {personalContext && queueTargets.length > 0 && <ActionButton label={`接续会话 · ${queueTargets.length}`}
        size="sm" style={{ marginHorizontal: metrics.space.lg, marginVertical: metrics.space.xs }} onPress={() => { Keyboard.dismiss(); setQueueContext(personalContext); }} />}
      {!PRIVATE_CHAT_V2 && canShowTasksMenu && taskSummaryBar.visible ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={taskSummaryBar.accessibilityLabel}
          onPress={openTaskCenter}
          style={({ pressed }) => [
            styles.computerStrip,
            {
              minHeight: 44,
              backgroundColor: pressed ? colors.bgPill : colors.bgRow,
              borderBottomColor: colors.border,
            },
          ]}
        >
          <LaptopIcon
            size={15}
            color={taskSummaryBar.tone === "warn" ? colors.warn : taskSummaryBar.tone === "online" ? colors.online : colors.textSecondary}
          />
          <Text
            numberOfLines={1}
            style={text(fonts.tiny, {
              color: taskSummaryBar.tone === "warn" ? colors.warn : colors.text,
              weight: "600",
              flex: 1,
            })}
          >
            {taskSummaryBar.label}
          </Text>
          <View style={styles.computerStripAction}>
            <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "500" })}>
              {taskSummaryBar.detail}
            </Text>
            <ChevronRightIcon size={11} color={colors.textTertiary} />
          </View>
        </Pressable>
      ) : null}

      <KeyboardViewport>
        <MessageColumn>
        <View ref={location.viewport} collapsable={false} style={styles.transcriptArea}>
        <ChatZoom>
        {transcriptRows.length === 0 ? (
          <ScrollView style={styles.transcript} contentContainerStyle={transcriptContent} keyboardShouldPersistTaps="handled">
            {transcriptFooter}
          </ScrollView>
        ) : (
        <FlatList
          key={readingScope}
          ref={transcriptRef}
          showsVerticalScrollIndicator={!PRIVATE_CHAT_V2}
          inverted
          data={transcriptRows}
          keyExtractor={item => item.key}
          renderItem={renderVisibleItem}
          extraData={DISPATCH_CONFIG ? [location.focus, privateDispatchSnap] : location.focus}
          style={styles.transcript}
          contentContainerStyle={transcriptContent}
          keyboardShouldPersistTaps="handled"
          onViewableItemsChanged={onViewableItemsChanged}
          viewabilityConfig={viewabilityConfig.current}
          {...reading.listProps}
          ListFooterComponent={transcriptFooter}
        />
        )}
        </ChatZoom>
        {settings.showSessionTurnScrubber ? (
          <ChatTurnScrubber key={replyScope?.key ?? `${currentBotKey}:${active?.activeThreadId ?? active?.context?.threadId ?? ""}`}
            anchors={turnAnchors}
            activeIndex={activeTurnIndex}
            hasMore={active?.hasMoreHistory === true}
            onSelectTurn={scrollToTurn}
          />
        ) : null}
        {!replyScope && reading.showLatest ? (
          <ChatReveal enter style={{ position: "absolute", end: metrics.space.lg, bottom: metrics.space.sm }}>
            <Pressable accessibilityRole="button" onPress={locateLatest}
              accessibilityLabel={showConfirmations ? `定位到${visibleConfirmations.length}项待确认` : "回到最新"}
              style={({ pressed }) => [styles.backToLatest, { backgroundColor: pressed ? colors.bgRow : colors.bgElevated,
                borderColor: showConfirmations ? colors.warn : colors.borderStrong }]}>
              {showConfirmations || edge.unread || reading.hasNewBody ? <Text style={text(fonts.small, { color: showConfirmations ? colors.warn : colors.text })}>
                {showConfirmations ? `待确认 · ${visibleConfirmations.length}` : "有新内容"}
              </Text> : null}
              <ChevronDownIcon size={17} color={showConfirmations ? colors.warn : colors.text} />
            </Pressable>
          </ChatReveal>
        ) : null}
        {(location.goBack || (replyScope && reading.showLatest)) && (
          <View pointerEvents="box-none" style={[styles.readingActions, !location.goBack && {
            // Center over the text column. With a native clipboard, clear the extra 44dp copy action too.
            paddingLeft: 34 + (handleCopyText && windowWidth < 400 ? 2 * 44 : 0),
          }]}>
            {location.goBack && <ActionButton size="sm" label="返回阅读位置" onPress={location.goBack} style={{ flexShrink: 1 }} />}
            {replyScope && reading.showLatest && !attachmentSheetOpen && !previewState.visible && !taskFilePreview && (
              <BotLatestButton hasNewBody={reading.hasNewBody} onPress={() => reading.scrollToLatest(true)} />
            )}
          </View>
        )}
        </View>
        {work && workState && active && isConnected && !revoked && !offlineReadOnly && appForeground && (
          <WorkView state={workState} onDismiss={work.clear} onConnections={openConnections} composing={composing}
            bottomInset={insets.bottom} title={`${title} · ${threadCapsule.label}`}
            onAsk={ordinal => {
              if (work.getSnapshot() !== workState) return;
              if (PRIVATE_CHAT_V2) {
                if (privateDrafts.fillWorkAsk(privateScope, workState, ordinal)) requestFocus(value => value + 1);
                else showToast(privateDrafts.hasContent() ? '请先处理当前草稿，再选择追问。' : '暂时无法追问，请重新核对查询结果。', 'warn');
              } else if (!draftRef.current.composer.text && !draftRef.current.composer.quotes.length) updateDraft(`第 ${ordinal} 项现在怎么样了？`);
            }}
            canOpen={ordinal => botStore.canOpenWorkEntry(workState, ordinal)} onShown={view => {
            work.shownView(view);
            if (work.preview && view.phase === 'final' && view.outcome === 'found' && view.items.length === 1
              && view.items[0]?.artifact === 'readable' && !view.items[0].entryRef?.startsWith('we_')
              && !workState.source && !workState.message && botStore.canOpenWorkEntry(workState, 1)) {
              void botStore.openWorkEntry(workState, 1, () => {});
            }
          }} onSource={index => void work.chooseSource(workState, index)} onChoose={ordinal => void work.choose(workState, ordinal)}
          onNext={() => void work.choose(workState)} onOpen={ordinal => {
            const entry = workState.view?.outcome === 'found' && workState.view.items[ordinal - 1]?.entryRef;
            if ((workState.source || entry && entry.startsWith('we_'))
              && (privateDrafts.hasContent() || draftRef.current.composer.text || attachmentDrafts.length || voiceBusy)) {
              showToast('请先处理当前话题的草稿、附件或语音输入。', 'warn'); return;
            }
            void botStore.openWorkEntry(workState, ordinal, (node, bot) => onOpenWorkBot?.(node, bot), onOpenDshReceipt);
          }} />
        )}
        {dispatchConfigEnabled && botStore && dispatchSheet?.preview && !dispatchSheet.open && !taskAnchors.pendingMessageId ? (
          <View style={{ paddingHorizontal: metrics.space.lg, paddingBottom: metrics.space.xs }}>
            <PendingDispatchCard controller={botStore.privateDispatch} state={dispatchSheet} />
          </View>
        ) : null}
        {showKnowledge && <KnowledgeChatBar store={botStore} knowledge={knowledge} open={openKnowledge} notify={showToast} />}
        {PRIVATE_CHAT_V2 ? <PrivateComposer drafts={privateDrafts} store={botStore} title={title} focusRequest={focusRequest}
          onJumpQuote={(messageId, start = 0) => {
            const index = transcriptRows.findIndex(row => (row.messageId === messageId || (row.turnId && `turn:${row.turnId}` === messageId))
              && (row.kind === "message" || row.kind === "streaming") && (row.start ?? 0) <= start);
            if (index < 0) return false;
            reading.scrollToIndex(index, 0.5);
            setTurnFocus(previous => ({ key: transcriptRows[index]!.key, pulse: previous.pulse + 1 }));
            return true;
          }}
          canEdit={isConnected && !offlineReadOnly && !revoked && !noAssignedModels}
          canSend={!hasUnknownTurn && !isSending && !isAwaitingReply && !isStreaming}
          onStop={stopId && isConnected && privateScope && (!stream || stream.threadId === spaceThreadId) ? stopPrivate : undefined}
          stopDisabled={!!active?.cancellingTurnId} onFocusChange={setComposing} onListeningChange={setListening} bottomInset={Math.max(insets.bottom, metrics.space.sm)}
          onModel={canOpenModelPicker ? openModel : undefined}
          onSpace={supportsSpaces ? () => { Keyboard.dismiss(); setSpacePickerOpen(true); } : undefined}
          onTransfer={() => setTransferSheetOpen(true)} onSheetChange={setAttachmentSheetOpen} showToast={showToast} /> :
        <CodexComposer onFocusChange={setComposing}
          value={composer.text}
          onChange={editText}
          onSend={() => void handleSend()}
          onStop={isStreaming ? () => { paint?.flush(); void botStore.cancelActiveTurn("user_cancelled"); } : undefined}
          stopLabel="停止 Bot 回复"
          onAttachments={
            supportsAttachments && !voiceBusy
              ? () => {
                  Keyboard.dismiss();
                  setAttachmentSheetOpen(true);
                }
              : undefined
          }
          threadControl={
            supportsThreads && !revoked
              ? {
                  label: threadCapsule.label,
                  accessibilityLabel: threadCapsule.accessibilityLabel,
                  iconOnly: threadCapsule.iconOnly,
                  onPress: openThreadsSheet,
                }
              : undefined
          }
          modelControl={
            canOpenModelPicker
              ? {
                  label: currentModelLabel || "默认模型",
                  ...(selectedModelHasEfforts ? { effort: modelEffortLabel(active?.selectedReasoningEffort ?? undefined) } : {}),
                  onPress: openModel,
                }
              : undefined
          }
          dock={voiceBusy && <DictationBar phase={speechState.phase} session={speechSession} />}
          onVoice={!composerDisabled && !voiceBusy && speechState.availability !== "unavailable" ? () => void speechSession.start() : undefined}
          voicePhase={speechState.phase}
          voiceBusy={voiceBusy}
          voiceDisabled={composerDisabled}
          voiceLabel="语音听写"
          inputLabel={`发送给 ${title} 的消息`}
          sendLabel="发送消息"
          placeholder={
            revoked
              ? "访问权限已收回"
              : offlineReadOnly
                ? "离线只读模式，暂不可发送消息"
                : noAssignedModels
                  ? "管理员尚未分配可用模型"
                  : hasUnknownTurn
                    ? "上一条消息的发送状态待确认"
                    : isStreaming
                      ? "正在回复，右侧按钮仅停止 Bot 回复…"
                      : `给 ${title} 发消息…`
          }
          disabled={composerDisabled}
          canSend={canSend && !needsImageModel}
          sending={isSending || uploadingAttachment}
          bottomInset={Math.max(insets.bottom, metrics.space.sm)}
          accessory={
            attachmentDrafts.length > 0 || supportsSpaces || composer.quotes.length > 0 || tooLong ? (
              <View style={{ gap: metrics.space.xs }}>
                {composer.quotes.length > 0 && <QuoteCards key={draftScope} quotes={composer.quotes}
                  onRemove={index => updateDraft(encodeQuotes(composer.text, composer.quotes.filter((_, i) => i !== index)))} />}
                {tooLong && <Hint>消息与引用合计不能超过 64000 个字符，请删减后发送。</Hint>}
                {supportsSpaces ? (
                  <>
                    <BotSpaceTransferCard store={botStore} onToast={showToast} onPrepareAgain={() => setTransferSheetOpen(true)} />
                    <BotSpaceComposerChip store={botStore} threadId={spaceThreadId} disabled={composerDisabled}
                      onPress={() => { Keyboard.dismiss(); setSpacePickerOpen(true); }} />
                  </>
                ) : null}
                {needsImageModel ? (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: metrics.space.xs }}>
                    <Hint>当前模型只支持文字。</Hint>
                    {imageModel ? (
                      <ActionButton size="sm" label={`用 ${botModelName(imageModel).name} 发送这条`}
                        disabled={!canSend} onPress={() => void handleSend(imageModel)} />
                    ) : <Hint>请移除图片后发送。</Hint>}
                  </View>
                ) : null}
                {attachmentDrafts.length > 0 ? <ChatReveal enter signal={attachmentDrafts.length}>
                <AttachmentDock
                  drafts={attachmentDrafts.map(item => item.draft)}
                  uploads={Object.fromEntries(attachmentDrafts.map(item => [item.draft.localId, item.upload]))}
                  disabled={uploadingAttachment}
                  onRemove={localId => setAttachmentDrafts(items => items.filter(item => item.draft.localId !== localId))}
                  onRetry={supportsAttachments ? item => void uploadDrafts([item]) : undefined}
                />
                </ChatReveal> : null}
                {attachmentDrafts.length > 0 && hasFailedAttachment ? <Hint>请重试或移除上传失败的附件。</Hint> : null}
              </View>
            ) : undefined
          }
        />}
        </MessageColumn>
      </KeyboardViewport>
      </View>

      {!behindDsh && dispatchConfigEnabled && botStore && dispatchSheet?.open && (
        <DispatchSheet
          controller={botStore.privateDispatch}
          state={dispatchSheet}
          onDetail={showTask}
          bottomInset={insets.bottom}
        />
      )}
      {dispatchConfigEnabled && directDispatchOpen && (
        <CodexSheet
          visible={directDispatchOpen}
          title="派发指令到电脑"
          subtitle="输入本人原文，引用和附件仍留在聊天草稿中"
          bottomInset={insets.bottom}
          avoidKeyboard
          onClose={() => setDirectDispatchOpen(false)}
        >
          <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
            <TextInput
              value={directDispatchText}
              onChangeText={setDirectDispatchText}
              multiline
              placeholder="输入要派发到电脑的原文（保留空白和换行）"
              placeholderTextColor={colors.textTertiary}
              style={{
                minHeight: 120,
                borderWidth: 1,
                borderColor: colors.border,
                borderRadius: 10,
                padding: metrics.space.md,
                color: colors.text,
                textAlignVertical: "top",
              }}
            />
            <View style={{ flexDirection: "row", gap: metrics.space.sm }}>
              <View style={{ flex: 1 }}>
                <ActionButton label="取消" onPress={() => setDirectDispatchOpen(false)} />
              </View>
              <View style={{ flex: 1 }}>
                <ActionButton
                  label="下一步：核对配置"
                  variant="primary"
                  disabled={!directDispatchText.trim()}
                  onPress={() => {
                    if (!privateDrafts.live(privateScope) || botStore.getSnapshot().active?.context !== active?.context) return;
                    const textValue = directDispatchText;
                    setDirectDispatchOpen(false);
                    setDirectDispatchText("");
                    void botStore.privateDispatch.openFromOrigin({ kind: "direct", text: textValue });
                  }}
                />
              </View>
            </View>
          </View>
        </CodexSheet>
      )}
      {PRIVATE_CHAT_V2 && <OvernightCatchUp active={active} foreground={appForeground} tasks={dispatchTaskList} plans={privateDispatchSnap?.plans}
        blocked={!!(covered || approvalNavigation || homeLocation || locatingHome || initialSettings || location.detail || location.list || taskCenterRequested)}
        renderPlan={(group, close) => privateDispatchSnap && group[0]?.source.turnId && <DispatchTurnCard store={botStore} snapshot={privateDispatchSnap} onChat={close}
          scope={dispatchScope} tasks={group} messageId={group[0].source.sourceMessageId} turnId={group[0].source.turnId}
          bottomInset={insets.bottom} name={title} avatar={avatar} accessory={accessory} threadTitle={threadCapsule.label} />}
        onApproval={id => location.locate(id)} onTask={task => {
          if (task.source.turnId && visibleDispatch(task, dispatchScope)) showTask(task.source.turnId, task.attemptId);
        }} />}
      {taskPage && taskPage.context === active?.context && !behindDsh && appForeground && !revoked && privateDispatchSnap &&
        <DispatchDetail store={botStore} snapshot={privateDispatchSnap} scope={dispatchScope} turnId={taskPage.turnId}
          tasks={dispatchTaskList.filter(task => task.source.turnId === taskPage.turnId)} name={title} avatar={avatar} accessory={accessory}
          threadTitle={threadCapsule.label} bottomInset={insets.bottom} fullScreen={taskPage.full} initialId={taskPage.initialId}
          onChat={() => { setTaskPage(undefined); setInbox(undefined); if (dispatchSheet?.open) botStore.privateDispatch.minimize(); }}
          onClose={() => { setTaskPage(undefined); if (taskPage.returnTo === "home") back(); }} />}
      {inbox && !revoked && appForeground && !behindDsh && <ChatTaskInbox nodeId={nodeId} botId={botId} suspended={!!taskPage}
        initialBucket={inbox === "todo" ? "todo" : undefined} onLocated={setHomeLocation} onClose={() => setInbox(undefined)} />}
      {location.list && <PrivateApprovalList store={botStore} visible history={location.list === "history"}
        legacy={visibleConfirmations} onClose={() => location.setList(null)} onSelect={id => location.locate(id)} />}
      {allowLookup && location.detail && <PrivateApprovalDetails key={location.detail.confirmId} store={botStore} {...location.detail} />}
      {menuMessage && menu && <PrivateReplyMenu key={JSON.stringify([readingScope, menu.messageId, botStore.replyRecordTurn(menuMessage)])}
        message={menuMessage} scope={readingScope}
        store={appForeground && isConnected && !offlineReadOnly ? botStore : undefined}
        onQuote={quoteText && ((value, start) => quoteText("assistant", value, menuMessage.truncated, menuMessage.messageId, start))}
        onClose={() => { setMenu(null); reading.restore(menu.position); }} clipboard={pluginClipboard}
        notify={showToast} linksEnabled={isConnected && !offlineReadOnly} />}

      {botStore && queueContext && personalContext === queueContext && queueTargets.length > 0 &&
        <PersonalSessionSheet store={botStore} context={queueContext} targets={queueTargets}
          onClose={() => setQueueContext(null)} onOpen={onOpenDshReceipt} />}
      <BotTaskCenterOverlay
        visible={taskCenterOpen}
        onOpenCoordCenter={coordTopics ? () => { if (currentTopics()) void botStore.openCoordCenter(); } : undefined}
        dispatchPanel={botStore && dispatchContext ? <BotTaskDispatchPanel store={botStore} /> : null}
        botTitle={title}
        connectionState={active?.connectionState}
        offlineReadOnly={offlineReadOnly}
        tasks={taskState}
        taskInteractionsSupported={taskInteractionsSupported}
        taskFilesSupported={taskFilesSupported}
        onRefreshFiles={taskId => void botStore?.listTaskFiles(taskId).then(reportTaskFileResult)}
        onLoadFileExports={taskId => void botStore?.listTaskFileExports(taskId).then(reportTaskFileResult)}
        onSnapshotFile={(taskId, exportId) => void botStore?.snapshotTaskFile(taskId, exportId).then(reportTaskFileResult)}
        onPreviewFile={snapshotId => void taskFile.read(snapshotId, "preview")}
        onSaveFile={snapshotId => void taskFile.read(snapshotId, "save")}
        onToggleFilePin={(snapshotId, pin) => void botStore?.changeTaskFile(snapshotId, pin ? "pin" : "unpin").then(reportTaskFileResult)}
        onDeleteFile={snapshotId => void botStore?.changeTaskFile(snapshotId, "delete", { confirmed: true }).then(reportTaskFileResult)}
        taskQueueSupported={taskState.supported ? taskQueueSupported : undefined}
        taskQueueSubmitSupported={taskQueueSubmitSupported}
        queueMessages={active?.messages}
        queueCandidates={taskQueueCandidates}
        onRefreshQueue={taskId => void botStore?.loadTaskQueue(taskId).then(reportTaskQueueResult)}
        onStageQueueItem={(taskId, messageId) => void botStore?.stageTaskQueueItem(taskId, messageId).then(reportTaskQueueResult)}
        onEditQueueItem={(taskId, itemId, messageId) => void botStore?.editTaskQueueItem(taskId, itemId, messageId).then(reportTaskQueueResult)}
        onWithdrawQueueItem={(taskId, itemId) => void botStore?.withdrawTaskQueueItem(taskId, itemId).then(reportTaskQueueResult)}
        onReviewQueueItem={(taskId, itemId) => void botStore?.reviewTaskQueueItem(taskId, itemId).then(reportTaskQueueResult)}
        onSubmitQueueItem={(taskId, itemId) => {
          if (!botStore || !dispatchContext || botStore.taskDispatchContext() !== dispatchContext
            || botStore.getSnapshot().active?.tasks !== taskState) return;
          void botStore.submitTaskQueueItem(taskId, itemId, { confirmed: true }).then(reportTaskQueueResult);
        }}
        workbench={businessSnapshot}
        onClose={() => {
          botStore?.closeTaskDetail();
          setTaskCenterOpen(false);
        }}
        onReconnect={() => void botStore?.reconnectActive()}
        onRefreshList={() => void botStore?.refreshTasks()}
        onLoadMoreList={() => void botStore?.loadMoreTasks()}
        onChangeFilter={filters => void botStore?.setTaskFilters(filters)}
        onSelectTask={taskId => void botStore?.openTaskDetail(taskId)}
        onCloseDetail={() => botStore?.closeTaskDetail()}
        onRefreshDetail={taskId => void botStore?.refreshTaskDetail(taskId)}
        onLoadMoreEvidence={taskId => void botStore?.loadMoreTaskEvidence(taskId)}
        onLoadMoreEvents={taskId => void botStore?.loadMoreTaskEvents(taskId)}
        onReviewConflict={taskId => void botStore?.reviewTaskConflict(taskId)}
        onReconcileStatus={(taskId, commandId, requestId) => {
          void botStore?.reconcileTaskStatus(taskId, commandId, requestId);
        }}
        onOpenWorkbench={(receipt, options) => {
          Keyboard.dismiss();
          onOpenDshReceipt(receipt, options);
        }}
        onSaveLocalDraft={(taskId, draftText) => {
          const res = botStore?.saveTaskLocalDraft(taskId, draftText);
          if (res) {
            showToast(res.ok ? "仅暂存于本机加密草稿（未送达节点）" : res.reason, res.ok ? "info" : "warn");
          }
        }}
        onDiscardLocalDraft={taskId => {
          botStore?.discardTaskLocalDraft(taskId);
          showToast("已丢弃本机草稿", "info");
        }}
        onReverifyLocalDraft={taskId => {
          void botStore?.reverifyTaskLocalDraft(taskId).then(res => {
            if (!mounted.current || !res) return;
            const tone = res.status === "verified" ? "success" : res.status === "revoked" ? "error" : "warn";
            showToast(res.reason, tone);
          });
        }}
      />

      {chatConnector && request && platformAccount ? (
        <AppConnectionsModal {...chatConnector} client={platformAccount}
          target={{ nodeId, botId, displayName: title }} onClose={() => setChatConnector(null)} />
      ) : null}

      {/* Attachment source sheet */}
      <CodexSheet
        visible={!PRIVATE_CHAT_V2 && attachmentSheetOpen}
        title="添加附件"
        bottomInset={insets.bottom}
        onClose={() => setAttachmentSheetOpen(false)}
      >
        {imageFormats.length > 0 ? (
          <SheetRow icon={<GalleryIcon />} title="从相册选择图片"
            note={imageFormats.map(mime => attachmentLabels[mime]).join(" / ")}
            onPress={() => void handlePickAttachment("library")} />
        ) : <Hint style={{ marginHorizontal: metrics.space.xl }}>此 Bot 暂无可用的读图模型。</Hint>}
        <SheetRow icon={<FileIcon />} title="选择文件"
          note={[...fileFormats, ...imageFormats].map(mime => attachmentLabels[mime]).join(" / ")}
          onPress={() => void handlePickAttachment("files")} />
      </CodexSheet>

      {/* Whitelist Model Picker */}
      <SessionModelPicker
        visible={isConnected && modelPickerContext !== null && modelPickerContext === active?.context}
        onClose={() => setModelPickerContext(null)}
        bottomInset={insets.bottom}
        title={anyModelHasEfforts ? "模型与思考强度" : "切换助手模型"}
        emptyText="当前 Bot 没有可选模型"
        models={modelOptions}
        current={selectedModelId ? botModelSelection(selectedModelId, selectedModelHasEfforts ? active?.selectedReasoningEffort : null) : undefined}
        loading={active?.loadingModelOptions === true}
        saving={active?.savingModel === true}
        error={active?.modelOptionsError ?? undefined}
        onRetry={canRefreshModelOptions ? () => {
          if (modelPickerContext && botStore.getSnapshot().active?.context === modelPickerContext) {
            void botStore.refreshModelOptions();
          }
        } : undefined}
        applyLabel="切换 Bot 模型"
        onApply={selection => {
          const context = modelPickerContext;
          if (!context || botStore.getSnapshot().active?.context !== context) return;
          void botStore.setModel(selection.model, selection.reasoningEffort).then(ok => {
            if (!mounted.current || botStore.getSnapshot().active?.context !== context) return;
            if (ok) {
              setModelPickerContext(null);
              const effort = selection.reasoningEffort ? `，思考强度 ${modelEffortLabel(selection.reasoningEffort)}` : "";
              showToast(`已切换模型：${botModelName(selection.model).name}${effort}`, "success");
            } else {
              showToast("切换模型失败", "error");
            }
          });
        }}
      />

      {/* Personal Routine Schedules Sheet (D5) */}
      <BotSchedulesSheet
        visible={schedulesOpen}
        bottomInset={insets.bottom}
        schedules={active?.schedules ?? []}
        supportsThreads={supportsThreads}
        threadNames={scheduleThreadTitles}
        currentThreadId={active?.activeThreadId ?? active?.context?.threadId ?? null}
        loading={active?.schedulesLoading === true}
        error={active?.schedulesError ?? null}
        canMutate={isConnected && !offlineReadOnly && !revoked}
        onClose={() => setSchedulesOpen(false)}
        onRefresh={() => void botStore.refreshSchedules()}
        onCreate={async args => {
          await botStore.createSchedule(args);
        }}
        onPause={scheduleId => botStore.pauseSchedule(scheduleId)}
        onResume={async scheduleId => {
          await botStore.resumeSchedule(scheduleId);
        }}
        onDelete={scheduleId => botStore.deleteSchedule(scheduleId)}
        onToast={showToast}
      />

      {quickMenu}
      {canManagePersonal && personalItem && ownerScope !== null ? (
        <PersonalBotSettings
          visible={detailsOpen}
          initialPage={startInMemory ? "memory" : "menu"}
          taskCenterOpen={taskCenterOpen}
          showReconnect={!isConnected}
          item={personalItem}
          scope={ownerScope}
          store={botStore}
          prefsStore={prefsStore}
          savedAccessory={accessory}
          instructionsAvailable={isConnected && caps.includes(BOT_CAP_PERSONAL_SETTINGS)}
          agentProfileAvailable={isConnected && supportsAgentProfile}
          onSettingsLoaded={settings => {
            if (personaContext && supportsAgentProfile) {
              setPersonaState({ context: personaContext, preset: settings.personaPreset ?? "default" });
            }
          }}
          onOpenMemory={
            isConnected && supportsMemory
              ? scope => setMemoryScreen({ visible: true, scope })
              : undefined
          }
          onOpenSpaces={supportsSpaces ? () => setSpacesScreenOpen(true) : undefined}
          legacyMemoryNote={supportsSpaces ? "未分类旧记忆，不会注入" : undefined}
          onOpenSkills={
            isConnected && supportsSkills
              ? () => setSkillsOpen(true)
              : undefined
          }
          skillsSubtitle={skillsSummarySubtitle}
          dshAuthorized={canManageDsh}
          computerSettingsOption={
            canManageComputerSettings && isConnected && active?.computer
              ? {
                  enabled: active.computer.botEnabled !== false,
                  preview: previewSetting,
                  execPolicy: active.computer.execPolicy ?? "smart",
                }
              : undefined
          }
          summarySubtitle={summaryParts}
          webCapabilitySummary={webCapabilitySummary}
          onReconnect={
            !revoked && active?.connectionState !== "connecting" && active?.connectionState !== "reconnecting"
              ? () => void botStore.reconnectActive()
              : undefined
          }
          tasksOption={canShowTasksMenu ? { subtitle: tasksMenuSubtitle, onPress: openTaskCenter } : undefined}
          deliverablesOption={
            deliverables.length > 0 && !offlineReadOnly
              ? {
                  count: deliverables.length,
                  latestName: deliverables[0]?.fileName,
                  onPress: () => setDeliverablesSheetOpen(true),
                }
              : undefined
          }
          onDeleted={() => {
            void prefsStore?.removeKey(currentBotKey);
          }}
          onClose={closeSettings}
        />
      ) : !detailsOpen || taskCenterOpen ? null : typeof fallbackDetailsPage !== "string" ? (
        session && platformAccount && !revoked && (fallbackDetailsPage.initialConnectorId !== "dsh" || canManageDsh) ? <AppConnectionsModal {...fallbackDetailsPage} client={platformAccount} target={{ nodeId, botId, displayName: title }}
          onClose={() => setFallbackDetailsPage("devices")} /> : null
      ) : (
        <ConnectorPage key={fallbackDetailsPage}
          title={{ menu: "Bot 设置", devices: "应用与设备", computer: "Mac 电脑控制", memory: "记忆", more: "更多设置" }[fallbackDetailsPage]}
          onBack={() => {
            setFallbackComputerError(null);
            if (fallbackDetailsPage === "menu" || (startInMemory && fallbackDetailsPage === "memory")) closeSettings();
            else setFallbackDetailsPage(fallbackDetailsPage === "computer" ? "devices" : "menu");
          }}
        >
          {fallbackDetailsPage === "computer" && canManageComputerSettings && isConnected && active?.computer ? (() => {
            const enabled = active.computer.botEnabled !== false;
            const policy: BotComputerExecPolicy = active.computer.execPolicy ?? "smart";
            const applyFallbackPatch = (patch: { enabled?: boolean; execPolicy?: BotComputerExecPolicy }) => {
              if (fallbackComputerBusy) return;
              setFallbackComputerBusy(true);
              setFallbackComputerError(null);
              void botStore.setComputerSettings(patch).then(
                () => {
                  setFallbackComputerBusy(false);
                },
                err => {
                  setFallbackComputerBusy(false);
                  setFallbackComputerError(err instanceof Error ? err.message : "保存 Mac 电脑控制设置失败，请重试。");
                },
              );
            };
            return (
              <View style={{ gap: metrics.space.md }}>
                <Pressable
                  accessibilityRole="switch"
                  accessibilityLabel="允许此 Bot 控制我的 Mac"
                  accessibilityState={{ checked: enabled }}
                  disabled={fallbackComputerBusy}
                  onPress={() => applyFallbackPatch({ enabled: !enabled })}
                  style={({ pressed }) => ({
                    paddingHorizontal: metrics.space.md,
                    paddingVertical: metrics.space.md,
                    borderRadius: metrics.radius.card,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: pressed ? colors.bgRow : colors.bgElevated,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: metrics.space.md,
                    opacity: fallbackComputerBusy ? 0.65 : 1,
                  })}
                >
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>
                      允许此 Bot 控制我的 Mac
                    </Text>
                    <Text style={text(fonts.micro, { color: colors.textSecondary })}>
                      关闭后此 Bot 不挂载 Mac 桌面与命令工具，顶部屏幕入口也会隐藏
                    </Text>
                  </View>
                  <CodexSwitch
                    accessibilityLabel="允许此 Bot 控制我的 Mac"
                    value={enabled}
                    disabled={fallbackComputerBusy}
                    onValueChange={next => applyFallbackPatch({ enabled: next })}
                  />
                </Pressable>

                {enabled ? (
                  <View style={{ gap: metrics.space.sm }}>
                    {previewSetting}
                    <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>
                      本机命令授权模式
                    </Text>
                    {BOT_COMPUTER_EXEC_POLICY_OPTIONS.map(option => {
                      const selected = policy === option.value;
                      return (
                        <Pressable
                          key={option.value}
                          accessibilityRole="radio"
                          accessibilityLabel={option.label}
                          accessibilityState={{ selected }}
                          disabled={fallbackComputerBusy}
                          onPress={() => {
                            if (!selected) applyFallbackPatch({ execPolicy: option.value });
                          }}
                          style={({ pressed }) => ({
                            paddingHorizontal: metrics.space.md,
                            paddingVertical: metrics.space.md,
                            borderRadius: metrics.radius.card,
                            borderWidth: 1,
                            borderColor: selected ? colors.text : colors.border,
                            backgroundColor: pressed ? colors.bgRow : colors.bgElevated,
                            gap: 4,
                            opacity: fallbackComputerBusy ? 0.65 : 1,
                          })}
                        >
                          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: metrics.space.sm }}>
                            <Text style={text(fonts.body, { color: colors.text, weight: "600", flex: 1 })}>
                              {option.label}
                            </Text>
                            <Text style={text(fonts.tiny, { color: selected ? colors.online : colors.textTertiary, weight: "600" })}>
                              {selected ? "当前" : ""}
                            </Text>
                          </View>
                          <Text style={text(fonts.micro, { color: colors.textSecondary, lineHeight: Math.round(fonts.micro * 1.45) })}>
                            {option.description}
                          </Text>
                        </Pressable>
                      );
                    })}
                    <Hint>L0 硬禁红线（sudo、钥匙串/私钥路径、破坏性系统命令）在任何模式下都永不放行。</Hint>
                  </View>
                ) : (
                  <Hint>已关闭此 Bot 的 Mac 电脑控制权限。如需恢复，随时重新打开上方开关即可。</Hint>
                )}

                {fallbackComputerError ? (
                  <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>
                    {fallbackComputerError}
                  </Text>
                ) : null}
              </View>
            );
          })() : fallbackDetailsPage === "computer" ? <Hint>电脑控制当前不可用</Hint> : fallbackDetailsPage === "devices" ? (
            <>
              {webCapabilitySummary ? <Hint>{webCapabilitySummary}</Hint> : null}
              {canManageComputerSettings && isConnected && active?.computer ? (
                <SheetRow
                  title="Mac 电脑控制"
                  note={
                    active.computer.botEnabled !== false
                      ? `已开启 · ${formatBotComputerExecPolicyLabel(active.computer.execPolicy)}`
                      : "已关闭"
                  }
                  onPress={() => {
                    setFallbackComputerError(null);
                    setFallbackDetailsPage("computer");
                    void botStore.getComputerSettings().catch(() => undefined);
                  }}
                />
              ) : null}
              {session && platformAccount && !revoked && (liveEntry || cachedEntry || active?.context) ? (
                <BotConnectorSettingsRows onOpen={setFallbackDetailsPage} dshAuthorized={canManageDsh} />
              ) : null}
            </>
          ) : fallbackDetailsPage === "memory" ? (
            isConnected && supportsMemory ? (
              <>
                <SheetRow
                  title="我的记忆（L1）"
                  note={supportsSpaces ? "未分类旧记忆，不会注入" : "跨 Bot 共享的称呼、偏好与长期背景"}
                  onPress={() => {
                    setMemoryScreen({ visible: true, scope: "account" });
                  }}
                />
                <SheetRow
                  title="专属记忆（L2）"
                  note={supportsSpaces ? "未分类旧记忆，不会注入" : "仅本 Bot 生效的工作记忆与项目背景"}
                  onPress={() => {
                    setMemoryScreen({ visible: true, scope: "bot" });
                  }}
                />
              </>
            ) : <Hint>记忆当前不可用</Hint>
          ) : fallbackDetailsPage === "more" ? (
            <>
              <Hint>{summaryParts}</Hint>
              {!revoked ? <ActionButton label="重连" disabled={active?.connectionState === "connecting" || active?.connectionState === "reconnecting"} onPress={() => void botStore.reconnectActive()} /> : null}
              {canShowTasksMenu ? (
                <SheetRow
                  title="任务中心"
                  note={tasksMenuSubtitle}
                  onPress={openTaskCenter}
                />
              ) : null}
              {active?.description ? (
                <Card style={{ gap: metrics.space.xs }}>
                  <Text style={text(fonts.tiny, { color: colors.textTertiary, weight: "600" })}>简介</Text>
                  <Text style={text(fonts.small, { color: colors.textSecondary })}>{active.description}</Text>
                </Card>
              ) : null}

              {deliverables.length > 0 && !offlineReadOnly ? (
                <ActionButton
                  label={`查看本会话全部交付物（${deliverables.length}）`}
                  onPress={() => setDeliverablesSheetOpen(true)}
                />
              ) : null}

              <Hint>
                {`连接状态：${botStatus.label}${active?.nodeDisplayName ? ` · 节点：${active.nodeDisplayName}` : ""}`}
              </Hint>
            </>
          ) : (
            <>
              <Card style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md }}>
                <BotAvatar avatar={avatar} accessory={accessory} name={title} size={46} />
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text numberOfLines={1} style={text(fonts.body, { color: colors.text, weight: "700" })}>
                    {title}
                  </Text>
                  <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textSecondary })}>
                    {summaryParts}
                  </Text>
                </View>
                {!isConnected && !revoked ? (
                  <ActionButton
                    label="重连"
                    size="sm"
                    disabled={active?.connectionState === "connecting" || active?.connectionState === "reconnecting"}
                    onPress={() => {
                      showChat();
                      void botStore.reconnectActive();
                    }}
                  />
                ) : null}
              </Card>

              {canOpenMemory ? <SettingsGroup title="个性化">
                <SettingsRow icon={ThinkIcon} title="记忆" onPress={() => setFallbackDetailsPage("memory")} />
              </SettingsGroup> : null}
              {supportsSpaces || (isConnected && supportsSkills) || hasDeviceSettings ? (
                <SettingsGroup title="能力与资源">
                  {isConnected && supportsSkills ? <SettingsRow icon={SparkIcon} title="技能" note={skillsSummarySubtitle} onPress={() => setSkillsOpen(true)} /> : null}
                  {supportsSpaces ? <SettingsRow icon={FolderIcon} title="空间与知识库" onPress={() => setSpacesScreenOpen(true)} /> : null}
                  {hasDeviceSettings ? <SettingsRow icon={ConnectorsIcon} title="应用与设备" onPress={() => setFallbackDetailsPage("devices")} /> : null}
                </SettingsGroup>
              ) : null}
              <BotPushSettings nodeId={nodeId} botId={botId} />
              <BotTaskPushSettings />
              <SettingsGroup title="通用">
                <SettingsRow icon={GearIcon} title="更多设置" onPress={() => setFallbackDetailsPage("more")} />
              </SettingsGroup>
            </>
          )}
        </ConnectorPage>
      )}

      {/* Session Deliverables List Sheet (deduplicated from bottom of transcript) */}
      <CodexSheet
        visible={deliverablesSheetOpen}
        title={`本会话交付物（${deliverables.length}）`}
        bottomInset={insets.bottom}
        onClose={() => setDeliverablesSheetOpen(false)}
      >
        <ScrollView nestedScrollEnabled style={{ maxHeight: 360, paddingHorizontal: metrics.space.xl }} contentContainerStyle={{ gap: metrics.space.sm }}>
          {deliverables.map(deliv => (
            <Pressable
              key={deliv.deliverableId}
              accessibilityRole="button"
              onPressIn={measurePreviewSource} accessibilityLabel={`打开交付物 ${deliv.fileName}`}
              disabled={!isConnected}
              onPress={() => {
                setDeliverablesSheetOpen(false);
                void handleOpenDeliverable(deliv);
              }}
              style={({ pressed }) => [
                styles.deliverableCard,
                { borderColor: colors.border, backgroundColor: pressed ? colors.bgRow : colors.bgElevated },
              ]}
            >
              <FileTypeBadge name={deliv.fileName} size={38} />
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "600" })}>
                  {deliv.fileName}
                </Text>
                <Text style={text(fonts.micro, { color: colors.textTertiary })}>
                  {`${formatByteSize(deliv.bytes)} · 点击预览或保存`}
                </Text>
              </View>
              <ChevronRightIcon size={13} color={colors.textTertiary} />
            </Pressable>
          ))}
        </ScrollView>
      </CodexSheet>

      {/* Volatile in-memory preview for images sent in the current Bot session */}
      <DeliverablePreviewModal
        visible={attachmentPreview.visible}
        title={attachmentPreview.name || "图片预览"}
        subtitle={attachmentPreview.entry
          ? [
              attachmentPreview.entry.width && attachmentPreview.entry.height
                ? `${attachmentPreview.entry.width}×${attachmentPreview.entry.height}`
                : "",
              formatByteSize(attachmentPreview.entry.byteLength),
            ].filter(Boolean).join(" · ")
          : undefined}
        file={attachmentPreview.entry?.bytes ? {
          mode: "image",
          name: imageFilenameWithExt(attachmentPreview.name || "image", attachmentPreview.entry.mediaType),
          bytes: attachmentPreview.entry.bytes,
          byteLength: attachmentPreview.entry.byteLength,
        } : null}
        busy={attachmentPreview.saving}
        notice={attachmentPreview.notice}
        onSave={attachmentPreview.entry?.bytes ? {
          label: attachmentPreview.saving ? "正在保存…" : "保存到手机",
          onPress: handleSaveSentAttachment,
        } : undefined}
        onClose={() => setAttachmentPreview({ visible: false, name: "", entry: null })}
      />

      {/* Deliverable Preview Modal with Save & Share wired (D4) */}
      <DeliverablePreviewModal
        visible={previewState.visible}
        title={previewState.summary?.fileName ?? "交付物预览"}
        subtitle={
          previewState.summary
            ? `${previewState.summary.mimeType} · ${formatByteSize(previewState.summary.bytes)}`
            : undefined
        }
        loading={previewState.loading}
        busy={savingDeliverable}
        file={previewState.file}
        textPreview={previewState.textPreview}
        notice={previewNotice}
        error={previewState.error ? { message: previewState.error, retry: true } : null}
        onRetry={previewState.summary ? () => void handleOpenDeliverable(previewState.summary!) : undefined}
        onSave={
          previewState.loaded
            ? { label: savingDeliverable ? "正在保存…" : "保存到手机", onPress: handleSaveDeliverable }
            : undefined
        }
        onShare={canShareLoaded ? handleShareDeliverable : undefined}
        onClose={closeDeliverable}
      />

      {/* P4-D task deliverable snapshot preview (verified bytes; save warns about the independent copy) */}
      <DeliverablePreviewModal
        visible={!!taskFilePreview}
        title={taskFilePreview?.loaded?.name ?? "交付文件预览"}
        subtitle={taskFilePreview?.loaded
          ? `${taskFilePreview.loaded.mime} · ${formatByteSize(taskFilePreview.loaded.bytes.byteLength)}${taskFilePreview.loaded.fromLocalCopy ? " · 本机已缓存副本" : ""}`
          : undefined}
        loading={!!taskFilePreview && !taskFilePreview.loaded && !taskFilePreview.error}
        busy={taskFile.saving}
        file={taskFilePreview?.file ?? null}
        textPreview={taskFilePreview?.textPreview ?? null}
        error={taskFilePreview?.error ? { message: taskFilePreview.error, retry: true } : null}
        onRetry={taskFilePreview ? () => void taskFile.read(taskFilePreview.snapshotId, "preview") : undefined}
        onSave={taskFilePreview?.loaded
          ? { label: taskFile.saving ? "正在保存…" : "保存到手机", onPress: taskFile.confirm }
          : undefined}
        onClose={taskFile.close}
      />

      {coordCenter && (coordTopics || topicAccessNotice) ? <BotCoordTopics key={coordCenter.detail?.goal.goalId} store={botStore}
        center={coordCenter} origins={scheduleThreadTitles} originAction={originAction} bottomInset={insets.bottom} /> : null}

      {/* Multi-thread Switcher & Context Reset Sheet (`/bot/v1/threads`) */}
      <BotThreadsSheet
        key={JSON.stringify([draftOwner, active?.connectionSerial])}
        visible={threadsOpen}
        bottomInset={insets.bottom}
        threads={active?.threads ?? []}
        activeThreadId={active?.activeThreadId ?? active?.context?.threadId ?? null}
        loading={active?.threadsLoading === true}
        error={active?.threadsError ?? null}
        canMutate={isConnected && !offlineReadOnly && !revoked && !isStreaming}
        onClose={() => setThreadsOpen(false)}
        onRefresh={includeArchived => void botStore.refreshThreads({ includeArchived })}
        onOpenTopic={coordTopics ? threadId => { if (currentTopics()) void botStore.openCoordTopic(threadId); } : undefined}
        onSelect={async threadId => {
          await botStore.selectThread(threadId);
        }}
        onCreate={async title => {
          await botStore.createThread(title);
        }}
        onUpdate={async args => {
          if (isBotCoordTopicId(args.threadId) && !currentTopics()) throw new Error("连接已变更，请重新查看话题");
          await botStore.updateThread(args);
        }}
        onClear={async threadId => {
          await botStore.clearThread(threadId);
          if (PRIVATE_CHAT_V2) privateDrafts.dropThread(threadId);
        }}
        onDelete={async threadId => {
          if (isBotCoordTopicId(threadId) && !currentTopics()) throw new Error("连接已变更，请重新查看话题");
          await botStore.deleteThread(threadId);
          if (PRIVATE_CHAT_V2) privateDrafts.dropThread(threadId);
        }}
        onToast={showToast}
      />

      {/* Three-Tier Transparent Memory Manager (`/bot/v1/memory`) */}
      <BotMemoryScreen
        visible={memoryScreen.visible && supportsMemory && !revoked}
        store={botStore}
        botName={title}
        initialScope={memoryScreen.scope}
        maxPerScope={active?.context?.memory?.maxPerScope}
        subtitle={supportsSpaces ? SPACES_LEGACY_MEMORY_TEXT : undefined}
        canMutate={isConnected && !offlineReadOnly && !revoked}
        onClose={() => setMemoryScreen(prev => ({ ...prev, visible: false }))}
        onToast={showToast}
      />

      {/* P6/P7 spaces, owner memory and knowledge libraries (`bot/space/*`, `bot/knowledge/*`) */}
      {supportsSpaces ? (
        <>
          <BotSpacesScreen
            visible={spacesScreenOpen && !revoked}
            initialTab={knowledgeEntry !== undefined ? "knowledge" : "spaces"}
            initialNote={knowledgeEntry ?? undefined}
            initialSpaceId={knowledgeEntry !== undefined ? knowledgeSpace : undefined}
            onNewTopicCitation={newTopicCitation}
            store={botStore}
            botName={title}
            canMutate={isConnected && !offlineReadOnly && !revoked}
            onClose={() => { setSpacesScreenOpen(false); setKnowledgeEntry(undefined); }}
            onToast={showToast}
          />
          {review && reviewMessage && botStore.knowledgeMessageRoute(reviewMessage) && <KnowledgeSaveSheet
            key={review.messageId} store={botStore} knowledge={knowledge} message={reviewMessage} review={review}
            bottomInset={insets.bottom} onClose={() => setReview(undefined)} />}
          <BotSpacePickerSheet
            visible={spacePickerOpen}
            store={botStore}
            threadId={spaceThreadId}
            bottomInset={insets.bottom}
            onClose={() => setSpacePickerOpen(false)}
            onManage={() => setSpacesScreenOpen(true)}
            onTransfer={spacesSnapshot.knowledge ? () => setTransferSheetOpen(true) : undefined}
          />
          <BotSpaceTransferSheet
            visible={transferSheetOpen}
            store={botStore}
            messages={active?.messages ?? []}
            bottomInset={insets.bottom}
            onClose={() => setTransferSheetOpen(false)}
            onToast={showToast}
          />
        </>
      ) : null}

      {/* Read-only Declarative Markdown Skills Manager (`/bot/v1/skills`) */}
      <BotSkillsScreen
        visible={skillsOpen && supportsSkills && !revoked}
        managedSkills={isConnected && !offlineReadOnly && active?.context?.managedSkillSpaceId
          ? <BotManagedSkills store={botStore} context={active.context} /> : null}
        store={botStore}
        nodeId={nodeId}
        botId={botId}
        botName={title}
        canMutate={isConnected && !offlineReadOnly && !revoked}
        canToggleForBot={Boolean(
          canManagePersonal &&
          personalItem?.state === "ready" &&
          caps.includes(BOT_CAP_PERSONAL_SETTINGS) &&
          supportsAgentProfile,
        )}
        onClose={() => setSkillsOpen(false)}
        onToast={showToast}
      />

      {/* Admin Mac Computer Fullscreen Watch & Takeover Modal */}
      {computerModalOpen && canShowComputerEntry && active?.computer ? (
        <BotComputerModal
          key={`${nodeId}:${botId}`}
          preferChrome={preferChrome}
          currentBotId={botId}
          computer={active.computer}
          stateMode={active.computerStateMode}
          stateReason={active.computerStateReason}
          streaming={active.streaming}
          approval={showScreenCard && <PrivateApprovalCard key={screenCard.confirmId} store={botStore} confirmId={screenCard.confirmId} />}
          pendingConfirmations={computerApproval || !appForeground || !isConnected ? [] : visibleConfirmations.filter(({ confirmation }) =>
            confirmation.turnId === active.streaming?.turnId && isBotComputerToolName(confirmation.toolName))}
          botStore={botStore}
          platformAccount={platformAccount}
          platformOverlay={platformOverlay}
          onClose={() => setComputerModalOpen(false)}
          onToast={showToast}
        />
      ) : null}

      <ToastHost bottomOffset={insets.bottom + 80} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  header: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: metrics.space.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: metrics.space.sm,
  },
  headerBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
  },
  computerCapsule: {
    minHeight: 34,
    maxWidth: 132,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: metrics.radius.chip,
    borderWidth: 1,
  },
  schedDot: {
    position: "absolute",
    top: 9,
    right: 9,
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  computerDotWrap: {
    position: "absolute",
    top: 8,
    right: 8,
  },
  computerDot: {
    width: 9,
    height: 9,
    borderRadius: 4.5,
    borderWidth: 1.5,
  },
  computerStrip: {
    minHeight: 38,
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
    paddingHorizontal: metrics.space.lg,
    paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  computerStripAction: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
  },
  threadSuggestRow: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    maxWidth: "94%",
    gap: metrics.space.xs,
  },
  threadSuggestBtn: {
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 36,
    paddingHorizontal: metrics.space.md,
    borderRadius: metrics.radius.chip,
    borderWidth: StyleSheet.hairlineWidth,
  },
  threadSuggestDismiss: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitleBox: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  headerMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
    paddingHorizontal: metrics.space.lg,
    paddingVertical: metrics.space.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  transcriptArea: { flex: 1, minHeight: 0 },
  // Keep the jump target between reply actions on the left and the timestamp on the right.
  readingActions: {
    position: "absolute", bottom: 7, left: 12, right: 12,
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: metrics.space.sm,
  },
  backToLatest: {
    flexDirection: "row", gap: metrics.space.xs, paddingHorizontal: metrics.space.sm, elevation: 4,
    minWidth: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  transcript: {
    flex: 1,
  },
  transcriptContent: {
    paddingHorizontal: metrics.space.lg,
    paddingVertical: metrics.space.md,
    gap: metrics.space.md,
  },
  emptyState: {
    paddingVertical: metrics.space.xxl,
    paddingHorizontal: metrics.space.lg,
    alignItems: "center",
    gap: metrics.space.sm,
  },
  receiptCard: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
    paddingHorizontal: metrics.space.md,
    paddingVertical: metrics.space.sm,
    borderRadius: 12,
    borderWidth: 1,
  },
  resumeNotice: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
    paddingHorizontal: metrics.space.md,
    paddingVertical: metrics.space.sm,
    borderRadius: 12,
    borderWidth: 1,
    borderStyle: "dashed",
  },
  deliverableList: {
    gap: metrics.space.xs,
  },
  deliverableCard: {
    minHeight: 58,
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.md,
    paddingHorizontal: metrics.space.md,
    paddingVertical: metrics.space.sm + 2,
    borderRadius: metrics.radius.card,
    borderWidth: 1,
  },
});
