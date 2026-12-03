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
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentRef } from "react";
import {
  ActivityIndicator,
  AppState,
  Keyboard,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  BOT_ALLOWED_ATTACHMENT_MIME_TYPES,
  BOT_CAP_ATTACHMENTS,
  BOT_CAP_PERSONAL_SETTINGS,
  BOT_CAP_SCHEDULES,
  BOT_DEFAULT_LIMITS,
  type BotAttachmentRef,
  type BotDeliverableSummary,
  type ControlModelOption,
} from "@dsh-mobile/protocol";
import { getNativeModule } from "../../modules/dsh-mobile-native/index.ts";
import { pickFromFiles, pickFromLibrary, readAttachmentBytes } from "../attachments/picker.ts";
import type { AttachmentLimits } from "../attachments/types.ts";
import { saveBytesToPhone } from "../preview/save-to-phone.ts";
import type { ViewerMode } from "../preview/viewer/model.ts";
import { createNativeSpeechInput } from "../speech/native.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { botAppearancePreference, botPrefKey } from "../store/bot-home-prefs.ts";
import type { BotLoadedDeliverable, BotStoreSnapshot } from "../store/bot-store.ts";
import { resolveBotAppearance } from "../theme/bot-appearance.ts";
import { ChatAvatar } from "../ui/brand/ChatAvatar.tsx";
import { BotAvatar } from "../ui/codex/BotAvatar.tsx";
import { BotConfirmationCard } from "../ui/codex/BotConfirmationCard.tsx";
import { BotSchedulesSheet } from "../ui/codex/BotSchedulesSheet.tsx";
import { humanizeBotTool, type BotToolPresentationKind } from "../ui/codex/bot-ui-helpers.ts";
import { ChatMessageRow } from "../ui/codex/ChatRows.tsx";
import { CodexComposer } from "../ui/codex/Composer.tsx";
import { CodexSwitch } from "../ui/codex/Controls.tsx";
import { DeliverablePreviewModal, type PreviewFile } from "../ui/codex/DeliverablePreview.tsx";
import { CardIconTile, FileTypeBadge } from "../ui/codex/FileTypeBadge.tsx";
import {
  AlertCircleIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  CloseIcon,
  FileIcon,
  GalleryIcon,
  GearIcon,
  GlobeIcon,
  SearchIcon,
  ThinkIcon,
} from "../ui/codex/icons.tsx";
import { MarkdownBlock } from "../ui/codex/MarkdownBlock.tsx";
import { PulseView } from "../ui/codex/Motion.tsx";
import { personalBotError, personalBotStateLabel } from "../ui/codex/personal-bot-view.ts";
import { ActionButton, Card, Hint, text } from "../ui/codex/Primitives.tsx";
import { formatByteSize } from "../ui/codex/session-progress.ts";
import { botModelName, botModelOption, botModelSelection } from "../ui/codex/bot-model-name.ts";
import { SessionModelPicker, modelEffortLabel } from "../ui/codex/SessionModelPicker.tsx";
import { CodexSheet, SheetRow } from "../ui/codex/Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { useBotHomePrefs } from "../ui/hooks/useBotHomePrefs.ts";
import { MessageColumn } from "../ui/hooks/MessageColumn.tsx";
import { screenEdges, useScreenInsets } from "../ui/hooks/useScreenInsets.ts";
import { ManagedBotAppearanceSheet } from "./ManagedBotAppearanceSheet.tsx";
import { AppConnectionsModal, BotConnectorSettingsRows, type BotConnectorRoute } from "./AppConnectionsScreen.tsx";
import { PersonalBotSettings } from "./PersonalBotSettings.tsx";

export interface BotChatScreenProps {
  nodeId: string;
  botId: string;
  personalScope?: number;
}

const noSubscription = () => () => {};
const noSnapshot = (): BotStoreSnapshot | null => null;

function inferAttachmentMimeType(name: string, explicitMime?: string): string | null {
  if (explicitMime && (BOT_ALLOWED_ATTACHMENT_MIME_TYPES as readonly string[]).includes(explicitMime)) {
    return explicitMime;
  }
  const lower = name.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "text/markdown";
  if (lower.endsWith(".csv")) return "text/csv";
  if (lower.endsWith(".json")) return "application/json";
  if (lower.endsWith(".txt") || lower.endsWith(".log")) return "text/plain";
  return null;
}

function resolveDeliverablePreview(loaded: BotLoadedDeliverable): {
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

function deriveBotStatus(input: {
  connectionState: NonNullable<BotStoreSnapshot["active"]>["connectionState"] | undefined;
  offlineReadOnly: boolean;
  hasPendingConfirm: boolean;
  hasUnknownTurn: boolean;
  streaming: NonNullable<BotStoreSnapshot["active"]>["streaming"] | undefined;
}): { label: string; tone: "online" | "warn" | "danger" | "muted"; thinking?: true } {
  const { connectionState, offlineReadOnly, hasPendingConfirm, hasUnknownTurn, streaming } = input;
  if (connectionState === "revoked") return { label: "权限已收回", tone: "danger" };
  if (connectionState === "error") return { label: "连接异常", tone: "danger" };
  if (connectionState === "connecting") return { label: "正在连接…", tone: "muted" };
  if (connectionState === "reconnecting") return { label: "正在重连续流…", tone: "warn" };
  if (offlineReadOnly || connectionState === "offline") return { label: "离线只读", tone: "muted" };
  if (hasUnknownTurn) return { label: "结果待核对", tone: "warn" };
  if (hasPendingConfirm) return { label: "等待确认", tone: "warn" };
  if (streaming) {
    const activeTool = streaming.tools.find(t => t.phase === "started" || t.phase === "progress");
    if (activeTool) {
      const kind = humanizeBotTool(activeTool).kind;
      if (kind === "web" || kind === "search") return { label: "正在检索浏览…", tone: "muted" };
      return { label: "正在处理…", tone: "muted" };
    }
    if (!streaming.text.trim() && streaming.reasoning.trim()) {
      return { label: "正在思考…", tone: "muted", thinking: true };
    }
    return { label: "正在回复…", tone: "muted" };
  }
  if (connectionState === "connected") return { label: "在线", tone: "online" };
  return { label: "未连接", tone: "muted" };
}

function BotToolGlyph({ kind, color }: { kind: BotToolPresentationKind; color: string }) {
  switch (kind) {
    case "web":
      return <GlobeIcon size={13} color={color} />;
    case "search":
      return <SearchIcon size={13} color={color} />;
    case "schedule":
      return <ClockIcon size={13} color={color} />;
    case "download":
      return <FileIcon size={13} color={color} />;
    default:
      return <GearIcon size={13} color={color} />;
  }
}

export function BotChatScreen({ nodeId, botId, personalScope }: BotChatScreenProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const back = useAppStore(state => state.back);
  const showToast = useAppStore(state => state.showToast);
  const {
    botStore,
    pluginClipboard,
    platformAccount,
    platformComputers,
    platformRecent,
    platformBusiness,
    settingsStore,
  } = useAppStore(state => state.deps);
  const snapshot = useSyncExternalStore(botStore?.subscribe ?? noSubscription, botStore?.getSnapshot ?? noSnapshot);
  const active =
    snapshot?.active && snapshot.active.nodeId === nodeId && snapshot.active.botId === botId
      ? snapshot.active
      : null;

  const session = platformAccount?.getAuthorizedSession() ?? null;
  const { store: prefsStore, prefs } = useBotHomePrefs(
    settingsStore,
    session ? { platformOrigin: session.platformOrigin, accountId: session.accountId } : null,
  );
  const hasWorkbench = Boolean(
    (platformComputers?.getSnapshot().rows?.length ?? 0) > 0 ||
      (platformRecent?.getSnapshot().hosts.length ?? 0) > 0 ||
      platformBusiness?.getSnapshot().active !== null ||
      platformAccount?.getScope() !== null,
  );
  const currentBotKey = botPrefKey(nodeId, botId);
  const shownInWorkbench = prefs.workbenchKeys.includes(currentBotKey);

  const personal = snapshot?.personal;
  const personalItem = personal?.directory?.bots.find(item => item.nodeId === nodeId && item.botId === botId);
  const lifecycle = personalItem?.state ?? (personalScope === undefined ? undefined : "unverified");
  const canConnect = lifecycle === undefined || lifecycle === "ready";

  const [detailsOpen, setDetailsOpen] = useState(false);
  const [managedDetailsPage, setManagedDetailsPage] = useState<"menu" | "appearance" | BotConnectorRoute>("menu");
  const [deliverablesSheetOpen, setDeliverablesSheetOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const draftRef = useRef("");
  const draftRevision = useRef(0);
  draftRef.current = draft;

  const [attachments, setAttachments] = useState<BotAttachmentRef[]>([]);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const [attachmentSheetOpen, setAttachmentSheetOpen] = useState(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [schedulesOpen, setSchedulesOpen] = useState(false);
  const [reasoningSheet, setReasoningSheet] = useState<string | null>(null);
  const [savingDeliverable, setSavingDeliverable] = useState(false);
  const [previewNotice, setPreviewNotice] = useState<string | undefined>(undefined);
  const [previewState, setPreviewState] = useState<{
    visible: boolean;
    summary: BotDeliverableSummary | null;
    loading: boolean;
    loaded: BotLoadedDeliverable | null;
    file: PreviewFile | null;
    textPreview: { name: string; text: string } | null;
    error: string | null;
  }>({ visible: false, summary: null, loading: false, loaded: null, file: null, textPreview: null, error: null });

  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!botStore || !canConnect) return;
    void botStore.openBot(nodeId, botId);
    return () => {
      botStore.closeBot();
    };
  }, [botStore, nodeId, botId, canConnect]);

  useEffect(() => {
    if (!canConnect) void botStore?.refreshPersonalDirectory();
  }, [botStore, canConnect]);

  const updateDraft = useCallback((next: string) => {
    draftRevision.current += 1;
    setDraft(next);
  }, []);

  // Native speech-to-draft session, strictly scoped to this Bot conversation.
  const speechSession = useMemo(() => {
    const input = createNativeSpeechInput(getNativeModule());
    return input.createSession({
      readDraft: () => ({
        scope: `bot:${nodeId}:${botId}`,
        revision: draftRevision.current,
        text: draftRef.current,
      }),
      applyDraft: (nextText: string) => {
        draftRevision.current += 1;
        setDraft(nextText);
      },
      foreground: AppState.currentState === "active",
    });
  }, [nodeId, botId]);

  const speechState = useSyncExternalStore(speechSession.subscribe, speechSession.getSnapshot);

  useEffect(() => {
    void speechSession.refresh();
    const sub = AppState.addEventListener("change", next => {
      speechSession.setForeground(next === "active");
    });
    return () => {
      sub.remove();
      speechSession.dispose();
    };
  }, [speechSession]);

  const handleToggleVoice = useCallback(() => {
    if (speechState.phase === "listening" || speechState.phase === "starting") {
      void speechSession.stop();
    } else if (speechState.phase === "idle") {
      void speechSession.start();
    }
  }, [speechSession, speechState.phase]);

  const handleCopyText = useCallback(
    (value: string) => {
      if (!pluginClipboard) return;
      void pluginClipboard.copy(value, Date.now() + 3_000).then(
        () => showToast("已复制到剪贴板", "success"),
        () => showToast("复制失败", "warn"),
      );
    },
    [pluginClipboard, showToast],
  );

  const isConnected = active?.connectionState === "connected";
  const offlineReadOnly = active?.offlineReadOnly === true;
  const revoked = active?.connectionState === "revoked";
  useEffect(() => {
    if (revoked) setManagedDetailsPage("menu");
  }, [revoked]);
  const isReconnecting = active?.connectionState === "reconnecting";
  const hasUnknownTurn = active?.inFlightRequest?.outcome === "unknown";
  const isSending = active?.inFlightRequest?.outcome === "sending";
  const isStreaming = active?.streaming !== null && active?.streaming !== undefined;
  const caps = active?.context?.negotiatedCaps ?? [];
  const supportsSchedules = caps.includes(BOT_CAP_SCHEDULES) || (active?.schedules.length ?? 0) > 0;
  const supportsAttachments = caps.includes(BOT_CAP_ATTACHMENTS) && isConnected && !offlineReadOnly;
  const composerDisabled =
    !isConnected || offlineReadOnly || revoked || hasUnknownTurn || isStreaming || isSending || uploadingAttachment;
  const canSend = !composerDisabled && (draft.trim().length > 0 || attachments.length > 0);
  const activeScheduleCount = (active?.schedules ?? []).filter(item => item.status === "active").length;

  const modelEfforts = active?.modelEfforts;
  const modelOptions: ControlModelOption[] = useMemo(
    () => (active?.modelCatalog ?? []).map(modelId => botModelOption(modelId, modelEfforts?.[modelId])),
    [active?.modelCatalog, modelEfforts],
  );
  const selectedModelId = active?.selectedModel || undefined;
  const selectedModelHasEfforts = selectedModelId !== undefined && (modelEfforts?.[selectedModelId]?.length ?? 0) > 0;
  const anyModelHasEfforts = modelOptions.some(option => (option.reasoningEfforts?.length ?? 0) > 0);

  const handleSend = useCallback(async () => {
    if (!botStore || !canSend) return;
    speechSession.cancel();
    Keyboard.dismiss();
    const textToSend = draft;
    const refs = attachments;
    updateDraft("");
    setAttachments([]);
    const result = await botStore.sendMessage(textToSend, refs.length > 0 ? { attachments: refs } : {});
    if (!result.ok) {
      if (result.code !== "turn/result-unknown") {
        // Restore draft only when failure is deterministic (never for unknown outcome).
        updateDraft(textToSend);
        setAttachments(refs);
      }
      showToast(result.message, result.code === "turn/result-unknown" ? "warn" : "error");
    }
  }, [attachments, botStore, canSend, draft, showToast, speechSession, updateDraft]);

  const handlePickAttachment = useCallback(
    async (source: "library" | "files") => {
      setAttachmentSheetOpen(false);
      if (!botStore || !active?.context) return;
      const maxBytes = active.context.limits.maxAttachmentBytes || BOT_DEFAULT_LIMITS.maxAttachmentBytes;
      const chunkBytes = active.context.limits.maxAttachmentChunkBytes || BOT_DEFAULT_LIMITS.maxAttachmentChunkBytes;
      const limits: AttachmentLimits = {
        maxBytes,
        chunkBytes,
        maxCount: 4,
        ttlMs: 300_000,
      };
      const remaining = Math.max(0, 4 - attachments.length);
      if (remaining <= 0) {
        showToast("单次最多添加 4 个附件", "warn");
        return;
      }
      const picked =
        source === "library"
          ? await pickFromLibrary({ limits, maxCount: remaining })
          : await pickFromFiles({ limits, maxCount: remaining });
      if (picked.error) showToast(picked.error, "warn");
      if (picked.attachments.length === 0) return;

      setUploadingAttachment(true);
      try {
        const uploaded: BotAttachmentRef[] = [];
        for (const item of picked.attachments) {
          const mimeType = inferAttachmentMimeType(item.name, item.mediaType);
          if (!mimeType) {
            showToast(`不支持的附件格式：${item.name}`, "warn");
            continue;
          }
          const bytes = await readAttachmentBytes(item);
          const ref = await botStore.uploadAttachment({
            fileName: item.name,
            mimeType,
            bytes,
          });
          uploaded.push(ref);
        }
        if (uploaded.length > 0) {
          setAttachments(prev => [...prev, ...uploaded]);
          showToast(`已上传 ${uploaded.length} 个附件`, "success");
        }
      } catch (error) {
        showToast(error instanceof Error ? error.message : "附件上传失败", "error");
      } finally {
        setUploadingAttachment(false);
      }
    },
    [active?.context, attachments.length, botStore, showToast],
  );

  const handleOpenDeliverable = useCallback(
    async (summary: BotDeliverableSummary) => {
      if (!botStore) return;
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
        const loaded = await botStore.readDeliverable(summary.deliverableId);
        const resolved = resolveDeliverablePreview(loaded);
        if (!mounted.current) return;
        setPreviewState({
          visible: true,
          summary,
          loading: false,
          loaded,
          file: resolved.file ?? null,
          textPreview: resolved.textPreview ?? null,
          error: null,
        });
      } catch (error) {
        if (!mounted.current) return;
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
    [botStore],
  );

  const handleSaveDeliverable = useCallback(() => {
    const loaded = previewState.loaded;
    if (!loaded || savingDeliverable) return;
    setSavingDeliverable(true);
    setPreviewNotice(undefined);
    void saveBytesToPhone(loaded.fileName, loaded.bytes, loaded.mimeType || "application/octet-stream", () => mounted.current)
      .then(
        saved => {
          if (mounted.current && saved) setPreviewNotice("已保存到所选手机文件夹");
        },
        () => {
          if (mounted.current) setPreviewNotice("未能保存文件，请重试");
        },
      )
      .finally(() => {
        if (mounted.current) setSavingDeliverable(false);
      });
  }, [previewState.loaded, savingDeliverable]);

  const handleShareDeliverable = useCallback(() => {
    if (previewState.textPreview) {
      void Share.share({ message: previewState.textPreview.text }).catch(() => {
        if (mounted.current) setPreviewNotice("暂时无法分享此内容");
      });
      return;
    }
    const loaded = previewState.loaded;
    if (!loaded) return;
    if (loaded.mimeType.startsWith("text/") || loaded.mimeType === "application/json") {
      try {
        const decoded = new TextDecoder("utf-8", { fatal: true }).decode(loaded.bytes);
        void Share.share({ message: decoded }).catch(() => {
          if (mounted.current) setPreviewNotice("暂时无法分享此内容");
        });
      } catch {
        setPreviewNotice("二进制文件请使用「保存到手机」后分享");
      }
    }
  }, [previewState.loaded, previewState.textPreview]);

  if (!botStore) {
    return (
      <View style={[styles.screen, { backgroundColor: colors.bg, justifyContent: "center", padding: metrics.space.xl, ...screenEdges(insets) }]}>
        <Hint>Bot 服务不可用</Hint>
        <ActionButton label="返回" onPress={back} style={{ alignSelf: "flex-start", marginTop: metrics.space.md }} />
      </View>
    );
  }

  const liveEntry = snapshot?.bots.find(item => item.nodeId === nodeId && item.bot.botId === botId);
  const cachedEntry = snapshot?.cachedBots.find(item => item.nodeId === nodeId && item.botId === botId);
  const title = personalItem?.displayName ?? liveEntry?.bot.displayName ?? cachedEntry?.displayName ?? active?.displayName ?? "Bot";
  const savedAppearance = botAppearancePreference(prefs, currentBotKey);
  const appearance = resolveBotAppearance(personalItem?.avatar ?? liveEntry?.bot.avatar ?? cachedEntry?.avatar,
    personalItem ? { avatar: null, accessory: savedAppearance?.accessory ?? null } : savedAppearance);
  const { avatar, accessory } = appearance;
  const canEditManagedAppearance = Boolean(!personalItem && !revoked && (liveEntry || cachedEntry) && prefsStore);
  const currentModelLabel = (selectedModelId ? botModelName(selectedModelId).name : undefined) || modelOptions[0]?.label || undefined;
  const identity = { name: title, avatar: <BotAvatar avatar={avatar} accessory={accessory} name={title} size={22} /> };
  const ownerScope = personal?.scope ?? null;
  const canManagePersonal =
    Boolean(personalItem) &&
    ownerScope !== null &&
    (lifecycle === "ready" || lifecycle === "failed" || lifecycle === "disabled");

  const botStatus = deriveBotStatus({
    connectionState: active?.connectionState,
    offlineReadOnly,
    hasPendingConfirm: (active?.pendingConfirmations.length ?? 0) > 0,
    hasUnknownTurn,
    streaming: active?.streaming,
  });

  const workbenchToggle =
    hasWorkbench && prefsStore
      ? {
          enabled: shownInWorkbench,
          onToggle: () => {
            void prefsStore.toggleWorkbench(currentBotKey).then(shown => {
              showToast(shown ? `已在工作台显示「${title}」` : `已从工作台移除「${title}」`, "info");
            });
          },
        }
      : undefined;

  const summaryParts = [personalItem ? "个人 Bot" : "已授权 Bot", currentModelLabel].filter(Boolean).join(" · ");

  // Non-ready personal Bot lifecycle stage (preparing / failed / deleting / deleted / disabled / unverified)
  if (!canConnect) {
    const label = lifecycle === "unverified" ? "正在核对 Bot" : personalBotStateLabel[lifecycle!];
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
        <View style={[styles.header, { backgroundColor: colors.bgHeader, borderBottomColor: colors.border }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="返回首页"
            onPress={back}
            style={({ pressed }) => [styles.headerBtn, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}
          >
            <ChevronLeftIcon size={18} color={colors.text} />
          </Pressable>
          <BotAvatar avatar={avatar} accessory={accessory} name={title} size={36} />
          <View style={styles.headerTitleBox}>
            <Text accessibilityRole="header" numberOfLines={1} style={text(fonts.title, { color: colors.text, weight: "600" })}>
              {title}
            </Text>
            <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textSecondary })}>
              {label} · 个人 Bot
            </Text>
          </View>
          {canManagePersonal ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Bot 设置"
              onPress={() => {
                Keyboard.dismiss();
                setDetailsOpen(true);
              }}
              style={({ pressed }) => [styles.headerBtn, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}
            >
              <Text style={text(fonts.large, { color: colors.textSecondary, weight: "600" })}>⋯</Text>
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
          {waitForStatus && !personal?.error ? <ActivityIndicator color={colors.textSecondary} /> : null}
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
            workbenchToggle={workbenchToggle}
            onDeleted={() => {
              void prefsStore?.removeKey(currentBotKey);
            }}
            onClose={() => setDetailsOpen(false)}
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

  // Single-slot prioritized edge banner (strictly at most 1 banner visible at a time)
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
        {active?.inFlightRequest?.message || "上一轮发送结果未知，为防重复执行不会自动重发，请先核对历史。"}
      </Text>
      <ActionButton label="核对历史" size="sm" onPress={() => void botStore.reconcileUnknownTurn()} />
    </View>
  ) : offlineReadOnly ? (
    <View style={[styles.banner, { backgroundColor: colors.bgRow, borderBottomColor: colors.border }]}>
      <Text style={text(fonts.tiny, { color: colors.textSecondary, flex: 1 })}>
        离线只读 · 外部链接已禁用
        {active?.offlineSavedAt ? ` · 缓存于 ${new Date(active.offlineSavedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}
      </Text>
      <ActionButton label="重连" size="sm" onPress={() => void botStore.reconnectActive()} />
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

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg, ...screenEdges(insets) }]}>
      <View style={[styles.header, { backgroundColor: colors.bgHeader, borderBottomColor: colors.border }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="返回首页"
          onPress={() => {
            speechSession.cancel();
            Keyboard.dismiss();
            back();
          }}
          style={({ pressed }) => [styles.headerBtn, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}
        >
          <ChevronLeftIcon size={18} color={colors.text} />
        </Pressable>

        <ChatAvatar signals={{
          idle: botStatus.tone === "online" && !active?.inFlightRequest,
          thinking: botStatus.thinking,
          completedTurnId: active?.completedTurnId,
        }}>
          {motion => <BotAvatar avatar={avatar} accessory={accessory} name={title} size={36} motion={motion} />}
        </ChatAvatar>

        <View style={styles.headerTitleBox}>
          <Text accessibilityRole="header" numberOfLines={1} style={text(fonts.title, { color: colors.text, weight: "600" })}>
            {title}
          </Text>
          <View style={styles.headerMeta}>
            <Text numberOfLines={1} style={text(fonts.micro, { color: subColor, weight: "600" })}>
              {botStatus.label}
            </Text>
            {currentModelLabel && modelOptions.length <= 1 ? (
              <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textTertiary, flexShrink: 1 })}>
                · {currentModelLabel}
              </Text>
            ) : personalItem ? (
              <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textTertiary })}>
                · 个人 Bot
              </Text>
            ) : null}
          </View>
        </View>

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
          accessibilityLabel="Bot 设置与详情"
          onPress={() => {
            Keyboard.dismiss();
            setDetailsOpen(true);
          }}
          style={({ pressed }) => [styles.headerBtn, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}
        >
          <Text style={text(fonts.large, { color: colors.textSecondary, weight: "600" })}>⋯</Text>
        </Pressable>
      </View>

      {edgeBanner}

      <KeyboardViewport>
        <MessageColumn>
        <ScrollView
          ref={scrollRef}
          style={styles.transcript}
          contentContainerStyle={styles.transcriptContent}
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={() => {
            if (isStreaming) scrollRef.current?.scrollToEnd({ animated: false });
          }}
        >
          {active?.hasMoreHistory ? (
            <ActionButton
              label={active.loadingHistory ? "正在加载历史…" : "加载更早消息"}
              size="sm"
              disabled={active.loadingHistory}
              onPress={() => void botStore.loadMoreHistory()}
              style={{ alignSelf: "center" }}
            />
          ) : null}

          {active && active.messages.length === 0 && !active.streaming ? (
            <View style={styles.emptyState}>
              {active.connectionState === "connecting" ? (
                <>
                  <ActivityIndicator color={colors.textSecondary} />
                  <Hint>{`正在连接 ${title}…`}</Hint>
                </>
              ) : (
                <>
                  <BotAvatar avatar={avatar} accessory={accessory} name={title} size={64} />
                  <Text style={text(fonts.title, { color: colors.text, weight: "600", textAlign: "center" })}>
                    {title}
                  </Text>
                  {active.description ? (
                    <Text style={text(fonts.small, { color: colors.textSecondary, textAlign: "center" })}>
                      {active.description}
                    </Text>
                  ) : null}
                  <Hint style={{ textAlign: "center" }}>
                    {offlineReadOnly ? "当前暂无本机缓存对话，连上节点后即可开始对话。" : "发送一条消息开始对话。"}
                  </Hint>
                </>
              )}
            </View>
          ) : null}

          {active?.messages.map((msg, index) => (
            <View key={msg.messageId} style={{ gap: metrics.space.xs }}>
              <ChatMessageRow
                item={{
                  id: msg.messageId,
                  seq: index + 1,
                  kind: msg.role,
                  text: msg.text,
                  time: msg.createdAt,
                  ...(msg.truncated ? { truncated: true } : {}),
                }}
                assistantIdentity={identity}
                linksEnabled={!offlineReadOnly}
                onCopyText={pluginClipboard ? handleCopyText : undefined}
              />
              {msg.deliverables && msg.deliverables.length > 0 ? (
                <View style={styles.deliverableList}>
                  {msg.deliverables.map(deliv => (
                    <Pressable
                      key={deliv.deliverableId}
                      accessibilityRole="button"
                      accessibilityLabel={`预览交付物 ${deliv.fileName}`}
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
                        <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "600" })}>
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
            </View>
          ))}

          {/* Unified Streaming Bubble (exact same BotAvatar + name header as ChatMessageRow!) */}
          {active?.streaming ? (
            <View style={{ alignSelf: "flex-start", width: "94%", gap: metrics.space.xs }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
                {identity.avatar}
                <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600", flexShrink: 1 })}>
                  {identity.name}
                </Text>
              </View>
              <View style={[styles.streamingBox, { borderColor: colors.borderStrong, backgroundColor: colors.bg }]}>
                {active.streaming.tools.length > 0 ? (
                  <View style={styles.toolList}>
                    {active.streaming.tools.map(tool => {
                      const view = humanizeBotTool(tool);
                      const isDone = tool.phase === "completed";
                      const isErr = tool.phase === "failed";
                      const tileTone = view.blocked ? "amber" : isErr ? "red" : isDone ? "green" : "blue";
                      const iconColor = view.blocked
                        ? colors.warn
                        : isErr
                          ? colors.danger
                          : isDone
                            ? colors.online
                            : colors.text;
                      return (
                        <View
                          key={tool.toolCallId}
                          style={[
                            styles.toolRow,
                            {
                              backgroundColor: colors.bgRow,
                              borderColor: view.blocked ? colors.warn : colors.hairline,
                            },
                          ]}
                        >
                          <CardIconTile size={26} tone={tileTone}>
                            {view.blocked ? (
                              <AlertCircleIcon size={13} color={colors.warn} />
                            ) : (
                              <BotToolGlyph kind={view.kind} color={iconColor} />
                            )}
                          </CardIconTile>
                          <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                            <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.text, weight: "600" })}>
                              {view.label}
                            </Text>
                            {view.detail ? (
                              <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textSecondary })}>
                                {view.detail}
                              </Text>
                            ) : null}
                          </View>
                        </View>
                      );
                    })}
                  </View>
                ) : null}

                {active.streaming.reasoning.trim().length > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="查看思考过程"
                    onPress={() => setReasoningSheet(active.streaming?.reasoning ?? null)}
                    style={({ pressed }) => [
                      styles.reasoningBtn,
                      { backgroundColor: colors.bgElevated, borderColor: colors.border, opacity: pressed ? 0.75 : 1 },
                    ]}
                  >
                    <ThinkIcon size={15} color={colors.textSecondary} />
                    <Text style={text(fonts.small, { color: colors.textSecondary, weight: "500", flex: 1 })}>
                      深度思考 · 点击查看
                    </Text>
                    <ChevronRightIcon size={11} color={colors.textTertiary} />
                  </Pressable>
                ) : null}

                {active.streaming.text.trim().length > 0 ? (
                  <MarkdownBlock source={active.streaming.text} linksEnabled={!offlineReadOnly} onCopyCode={handleCopyText} />
                ) : (
                  <Text style={text(fonts.body, { color: colors.textSecondary })}>正在组织回答…</Text>
                )}

                <PulseView active minOpacity={0.2} duration={650} style={{ alignSelf: "flex-start" }}>
                  <Text importantForAccessibility="no" style={text(fonts.small, { color: colors.warn })}>
                    ▍
                  </Text>
                </PulseView>
              </View>
            </View>
          ) : null}

          {/* Reconnecting afterSeq resume feedback */}
          {isReconnecting ? (
            <View style={[styles.resumeNotice, { backgroundColor: colors.bgElevated, borderColor: colors.borderStrong }]}>
              <ActivityIndicator size="small" color={colors.textSecondary} />
              <Text style={text(fonts.tiny, { color: colors.textSecondary, flex: 1 })}>
                网络波动，正在按序号续接回复…
              </Text>
            </View>
          ) : null}

          {/* Dedicated 6-tuple BotConfirmationCards (D4) */}
          {active?.pendingConfirmations.map(entry => (
            <BotConfirmationCard
              key={entry.confirmation.confirmId}
              confirmation={entry.confirmation}
              answerable={isConnected && !offlineReadOnly && !revoked}
              busy={entry.submitting}
              error={entry.error}
              onRespond={decision => {
                void botStore.respondConfirmation(entry.confirmation.confirmId, decision);
              }}
            />
          ))}
        </ScrollView>

        {/* Composer: in-place 44dp red Stop button during streaming; single-row capsule when <=1 model; ZERO DSH shield */}
        <CodexComposer
          value={draft}
          onChange={updateDraft}
          onSend={() => void handleSend()}
          onStop={isStreaming ? () => void botStore.cancelActiveTurn("user_cancelled") : undefined}
          stopLabel="停止生成"
          onAttachments={
            supportsAttachments
              ? () => {
                  Keyboard.dismiss();
                  setAttachmentSheetOpen(true);
                }
              : undefined
          }
          modelControl={
            (modelOptions.length > 1 || selectedModelHasEfforts) && !offlineReadOnly && !revoked
              ? {
                  label: currentModelLabel || "默认模型",
                  ...(selectedModelHasEfforts ? { effort: modelEffortLabel(active?.selectedReasoningEffort ?? undefined) } : {}),
                  onPress: () => {
                    Keyboard.dismiss();
                    setModelPickerOpen(true);
                  },
                }
              : undefined
          }
          onVoice={!composerDisabled && speechState.availability !== "unavailable" ? handleToggleVoice : undefined}
          voiceBusy={
            speechState.phase === "listening" ||
            speechState.phase === "starting" ||
            speechState.phase === "transcribing"
          }
          voiceDisabled={composerDisabled}
          voiceLabel={speechState.phase === "listening" ? "停止语音输入" : "语音输入"}
          inputLabel={`发送给 ${title} 的消息`}
          sendLabel="发送消息"
          placeholder={
            revoked
              ? "访问权限已收回"
              : offlineReadOnly
                ? "离线只读模式，暂不可发送消息"
                : hasUnknownTurn
                  ? "请先核对上一轮结果"
                  : isStreaming
                    ? "正在回复，点右侧红色按钮可停止…"
                    : `给 ${title} 发消息…`
          }
          disabled={composerDisabled}
          canSend={canSend}
          sending={isSending || uploadingAttachment}
          bottomInset={Math.max(insets.bottom, metrics.space.sm)}
          accessory={
            attachments.length > 0 ? (
              <View style={styles.attachmentAccessory}>
                {attachments.map(att => (
                  <View
                    key={att.attachmentId}
                    style={[styles.attachmentPill, { backgroundColor: colors.bgRow, borderColor: colors.border }]}
                  >
                    <FileIcon size={13} color={colors.textSecondary} />
                    <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.text, maxWidth: 150 })}>
                      {att.fileName}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`移除附件 ${att.fileName}`}
                      onPress={() => setAttachments(prev => prev.filter(item => item.attachmentId !== att.attachmentId))}
                      hitSlop={10}
                    >
                      <CloseIcon size={12} color={colors.textSecondary} />
                    </Pressable>
                  </View>
                ))}
              </View>
            ) : undefined
          }
        />
        </MessageColumn>
      </KeyboardViewport>

      {/* Attachment source sheet */}
      <CodexSheet
        visible={attachmentSheetOpen}
        title="添加附件"
        bottomInset={insets.bottom}
        onClose={() => setAttachmentSheetOpen(false)}
      >
        <SheetRow
          icon={<GalleryIcon />}
          title="从相册选择图片"
          note="支持 PNG / JPEG / WebP / GIF"
          onPress={() => void handlePickAttachment("library")}
        />
        <SheetRow
          icon={<FileIcon />}
          title="选择文件"
          note="支持 PDF / Markdown / 文本 / CSV / JSON"
          onPress={() => void handlePickAttachment("files")}
        />
      </CodexSheet>

      {/* Whitelist Model Picker */}
      <SessionModelPicker
        visible={modelPickerOpen}
        onClose={() => setModelPickerOpen(false)}
        bottomInset={insets.bottom}
        title={anyModelHasEfforts ? "模型与思考强度" : "切换助手模型"}
        emptyText="当前 Bot 没有可选模型"
        models={modelOptions}
        current={selectedModelId ? botModelSelection(selectedModelId, selectedModelHasEfforts ? active?.selectedReasoningEffort : null) : undefined}
        saving={active?.savingModel === true}
        applyLabel="切换 Bot 模型"
        onApply={selection => {
          void botStore.setModel(selection.model, selection.reasoningEffort).then(ok => {
            if (ok) {
              setModelPickerOpen(false);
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

      {/* Unified Settings & Details Sheet (Personal Bot vs Managed Bot) */}
      {canManagePersonal && personalItem && ownerScope !== null ? (
        <PersonalBotSettings
          visible={detailsOpen}
          item={personalItem}
          scope={ownerScope}
          store={botStore}
          prefsStore={prefsStore}
          savedAccessory={accessory}
          instructionsAvailable={isConnected && caps.includes(BOT_CAP_PERSONAL_SETTINGS)}
          summarySubtitle={summaryParts}
          onReconnect={
            !revoked && active?.connectionState !== "connecting" && active?.connectionState !== "reconnecting"
              ? () => void botStore.reconnectActive()
              : undefined
          }
          workbenchToggle={workbenchToggle}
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
          onClose={() => setDetailsOpen(false)}
        />
      ) : detailsOpen && typeof managedDetailsPage !== "string" && platformAccount && !revoked ? (
        <AppConnectionsModal {...managedDetailsPage} client={platformAccount} target={{ nodeId, botId, displayName: title }}
          onClose={() => setManagedDetailsPage("menu")} />
      ) : detailsOpen && managedDetailsPage === "appearance" && canEditManagedAppearance && prefsStore ? (
        <ManagedBotAppearanceSheet
          key={currentBotKey}
          botKey={currentBotKey}
          name={title}
          appearance={appearance}
          prefsStore={prefsStore}
          onBack={() => setManagedDetailsPage("menu")}
          onClose={() => {
            setManagedDetailsPage("menu");
            setDetailsOpen(false);
          }}
        />
      ) : (
        <CodexSheet
          visible={detailsOpen}
          title="Bot 设置与详情"
          bottomInset={insets.bottom}
          onClose={() => {
            setManagedDetailsPage("menu");
            setDetailsOpen(false);
          }}
        >
          <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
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
              {!revoked ? (
                <ActionButton
                  label="重连"
                  size="sm"
                  disabled={active?.connectionState === "connecting" || active?.connectionState === "reconnecting"}
                  onPress={() => {
                    setDetailsOpen(false);
                    void botStore.reconnectActive();
                  }}
                />
              ) : null}
            </Card>

            {canEditManagedAppearance ? (
              <SheetRow title="更换形象" onPress={() => setManagedDetailsPage("appearance")} />
            ) : null}
            {session && !revoked && (liveEntry || cachedEntry || active?.context) ? (
              <BotConnectorSettingsRows onOpen={setManagedDetailsPage} />
            ) : null}

            {workbenchToggle ? (
              <Pressable
                accessibilityRole="switch"
                accessibilityLabel="在工作台显示"
                accessibilityState={{ checked: workbenchToggle.enabled }}
                onPress={workbenchToggle.onToggle}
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
                })}
              >
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>在工作台显示</Text>
                  <Text style={text(fonts.micro, { color: colors.textSecondary })}>
                    开启后在工作台顶部 Bots 折叠区快速进入
                  </Text>
                </View>
                <CodexSwitch
                  accessibilityLabel="在工作台显示"
                  value={workbenchToggle.enabled}
                  onValueChange={() => workbenchToggle.onToggle()}
                />
              </Pressable>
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
                onPress={() => {
                  setDetailsOpen(false);
                  setDeliverablesSheetOpen(true);
                }}
              />
            ) : null}

            <Hint>
              {`连接状态：${botStatus.label}${active?.nodeDisplayName ? ` · 节点：${active.nodeDisplayName}` : ""}`}
            </Hint>
          </View>
        </CodexSheet>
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
              accessibilityLabel={`打开交付物 ${deliv.fileName}`}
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

      {/* Reasoning modal sheet */}
      <CodexSheet
        visible={reasoningSheet !== null}
        title="深度思考过程"
        bottomInset={insets.bottom}
        onClose={() => setReasoningSheet(null)}
      >
        <ScrollView nestedScrollEnabled style={{ maxHeight: 360, paddingHorizontal: metrics.space.xl }}>
          <Text selectable style={text(fonts.small, { color: colors.textSecondary, lineHeight: Math.round(fonts.small * 1.5) })}>
            {reasoningSheet ?? ""}
          </Text>
        </ScrollView>
      </CodexSheet>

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
        onClose={() => {
          setPreviewNotice(undefined);
          setPreviewState({ visible: false, summary: null, loading: false, loaded: null, file: null, textPreview: null, error: null });
        }}
      />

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
  schedDot: {
    position: "absolute",
    top: 9,
    right: 9,
    width: 8,
    height: 8,
    borderRadius: 4,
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
  streamingBox: {
    paddingHorizontal: metrics.space.lg,
    paddingVertical: metrics.space.md,
    borderRadius: 18,
    borderBottomLeftRadius: 4,
    borderWidth: 1,
    gap: metrics.space.sm,
  },
  toolList: {
    gap: metrics.space.xs,
  },
  toolRow: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
    paddingHorizontal: metrics.space.sm,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: 1,
  },
  reasoningBtn: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
    paddingHorizontal: metrics.space.md,
    borderRadius: 10,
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
  attachmentAccessory: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: metrics.space.xs,
  },
  attachmentPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.xs,
    paddingHorizontal: metrics.space.sm,
    paddingVertical: 6,
    borderRadius: metrics.radius.chip,
    borderWidth: 1,
  },
});
