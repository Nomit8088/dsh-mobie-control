/**
 * Standalone remote Bot chat screen (`/bot/v1`, M4).
 *
 * Strictly decoupled from `PlatformChatScreen.tsx`: reuses only atomic UI components from
 * `src/ui/codex/` (`ChatMessageRow`, `MarkdownBlock`, `CodexComposer`, `SessionModelPicker`,
 * `ApprovalRequestCard`, `DeliverablePreviewModal`, `CodexSheet`, `Primitives`), attachment
 * pickers (`src/attachments/picker.ts`), and native speech-to-draft (`src/speech/native.ts`).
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
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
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
  type BotSchedule,
  type ControlModelOption,
} from "@dsh-mobile/protocol";
import { getNativeModule } from "../../modules/dsh-mobile-native/index.ts";
import { pickFromFiles, pickFromLibrary, readAttachmentBytes } from "../attachments/picker.ts";
import type { AttachmentLimits } from "../attachments/types.ts";
import type { ViewerMode } from "../preview/viewer/model.ts";
import { createNativeSpeechInput } from "../speech/native.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import type { BotLoadedDeliverable, BotStoreSnapshot } from "../store/bot-store.ts";
import { ApprovalRequestCard } from "../ui/codex/ApprovalRequestCard.tsx";
import { ChatMessageRow } from "../ui/codex/ChatRows.tsx";
import { BotAvatar } from "../ui/codex/BotAvatar.tsx";
import { personalBotError, personalBotStateLabel } from "../ui/codex/personal-bot-view.ts";
import { PersonalBotSettings } from "./PersonalBotSettings.tsx";
import { CodexComposer } from "../ui/codex/Composer.tsx";
import { DeliverablePreviewModal, type PreviewFile } from "../ui/codex/DeliverablePreview.tsx";
import {
  ChevronLeftIcon,
  ClockIcon,
  CloseIcon,
  DotIcon,
  FileIcon,
  GalleryIcon,
  GearIcon,
  RefreshIcon,
  StopIcon,
  ThinkIcon,
} from "../ui/codex/icons.tsx";
import { MarkdownBlock } from "../ui/codex/MarkdownBlock.tsx";
import { ActionButton, Badge, Card, Hint, Pill, text } from "../ui/codex/Primitives.tsx";
import { formatByteSize } from "../ui/codex/session-progress.ts";
import { SessionModelPicker } from "../ui/codex/SessionModelPicker.tsx";
import { CodexSheet, SheetRow } from "../ui/codex/Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { useScreenInsets } from "../ui/hooks/useScreenInsets.ts";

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
  else if (mime === "application/json" || lowerName.endsWith(".json") || lowerName.endsWith(".ts") || lowerName.endsWith(".js") || lowerName.endsWith(".py")) {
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

function connectionBadge(
  state: NonNullable<BotStoreSnapshot["active"]>["connectionState"],
  offlineReadOnly: boolean,
): { label: string; tone: "online" | "warn" | "danger" | "muted" } {
  if (state === "connected") return { label: "已连接", tone: "online" };
  if (state === "connecting") return { label: "连接中", tone: "warn" };
  if (state === "reconnecting") return { label: "重连中", tone: "warn" };
  if (state === "revoked") return { label: "权限已撤销", tone: "danger" };
  if (offlineReadOnly || state === "offline") return { label: "离线只读", tone: "muted" };
  if (state === "error") return { label: "连接异常", tone: "danger" };
  return { label: "未连接", tone: "muted" };
}

function toolPhaseLabel(phase: string): string {
  switch (phase) {
    case "started": return "运行中";
    case "progress": return "处理中";
    case "completed": return "已完成";
    case "failed": return "失败";
    case "awaiting_confirmation": return "等待确认";
    default: return phase;
  }
}

function formatArgsPreview(preview: unknown): string | undefined {
  if (preview === undefined || preview === null) return undefined;
  if (typeof preview === "string") return preview.trim() || undefined;
  try {
    return JSON.stringify(preview, null, 2);
  } catch {
    return String(preview);
  }
}

function formatScheduleTiming(schedule: BotSchedule): string {
  if (schedule.cron) {
    return `周期：${schedule.cron}${schedule.timezone ? ` (${schedule.timezone})` : ""}`;
  }
  if (schedule.runAt !== undefined) {
    return `单次：${new Date(schedule.runAt).toLocaleString()}`;
  }
  return "未配置触发时间";
}

function defaultTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai";
  } catch {
    return "Asia/Shanghai";
  }
}

export function BotChatScreen({ nodeId, botId, personalScope }: BotChatScreenProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const back = useAppStore(state => state.back);
  const showToast = useAppStore(state => state.showToast);
  const { botStore, pluginClipboard } = useAppStore(state => state.deps);
  const snapshot = useSyncExternalStore(botStore?.subscribe ?? noSubscription, botStore?.getSnapshot ?? noSnapshot);
  const active = snapshot?.active && snapshot.active.nodeId === nodeId && snapshot.active.botId === botId
    ? snapshot.active
    : null;

  const personal = snapshot?.personal;
  const personalItem = personal?.directory?.bots.find(item => item.nodeId === nodeId && item.botId === botId);
  const lifecycle = personalItem?.state ?? (personalScope === undefined ? undefined : "unverified");
  const canConnect = lifecycle === undefined || lifecycle === "ready";
  const [settingsOpen, setSettingsOpen] = useState(false);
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
  const [confirmingIds, setConfirmingIds] = useState<Record<string, boolean>>({});
  const [previewState, setPreviewState] = useState<{
    visible: boolean;
    summary: BotDeliverableSummary | null;
    loading: boolean;
    file: PreviewFile | null;
    textPreview: { name: string; text: string } | null;
    error: string | null;
  }>({ visible: false, summary: null, loading: false, file: null, textPreview: null, error: null });

  // Schedule creation form state inside schedules sheet.
  const [creatingSchedule, setCreatingSchedule] = useState(false);
  const [scheduleName, setScheduleName] = useState("");
  const [schedulePrompt, setSchedulePrompt] = useState("");
  const [scheduleMode, setScheduleMode] = useState<"cron" | "once">("cron");
  const [scheduleCron, setScheduleCron] = useState("0 9 * * *");
  const [scheduleMinutesFromNow, setScheduleMinutesFromNow] = useState("30");
  const [scheduleSubmitting, setScheduleSubmitting] = useState(false);

  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);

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

  const speechState = useSyncExternalStore(
    speechSession.subscribe,
    speechSession.getSnapshot,
  );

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

  const handleCopyText = useCallback((value: string) => {
    if (!pluginClipboard) return;
    void pluginClipboard.copy(value, Date.now() + 3_000).then(
      () => showToast("已复制到剪贴板", "success"),
      () => showToast("复制失败", "warn"),
    );
  }, [pluginClipboard, showToast]);

  const isConnected = active?.connectionState === "connected";
  const offlineReadOnly = active?.offlineReadOnly === true;
  const revoked = active?.connectionState === "revoked";
  const hasUnknownTurn = active?.inFlightRequest?.outcome === "unknown";
  const isSending = active?.inFlightRequest?.outcome === "sending";
  const isStreaming = active?.streaming !== null && active?.streaming !== undefined;
  const caps = active?.context?.negotiatedCaps ?? [];
  const supportsSchedules = caps.includes(BOT_CAP_SCHEDULES) || (active?.schedules.length ?? 0) > 0;
  const supportsAttachments = caps.includes(BOT_CAP_ATTACHMENTS) && isConnected && !offlineReadOnly;
  const composerDisabled = !isConnected || offlineReadOnly || revoked || hasUnknownTurn || isStreaming || isSending || uploadingAttachment;
  const canSend = !composerDisabled && (draft.trim().length > 0 || attachments.length > 0);

  const modelOptions: ControlModelOption[] = useMemo(
    () => (active?.modelCatalog ?? []).map(modelId => ({
      id: modelId,
      provider: "Bot 白名单",
      model: modelId,
      label: modelId,
    })),
    [active?.modelCatalog],
  );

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

  const handlePickAttachment = useCallback(async (source: "library" | "files") => {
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
    const picked = source === "library"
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
  }, [active?.context, attachments.length, botStore, showToast]);

  const handleOpenDeliverable = useCallback(async (summary: BotDeliverableSummary) => {
    if (!botStore) return;
    setPreviewState({
      visible: true,
      summary,
      loading: true,
      file: null,
      textPreview: null,
      error: null,
    });
    try {
      const loaded = await botStore.readDeliverable(summary.deliverableId);
      const resolved = resolveDeliverablePreview(loaded);
      setPreviewState({
        visible: true,
        summary,
        loading: false,
        file: resolved.file ?? null,
        textPreview: resolved.textPreview ?? null,
        error: null,
      });
    } catch (error) {
      setPreviewState({
        visible: true,
        summary,
        loading: false,
        file: null,
        textPreview: null,
        error: error instanceof Error ? error.message : "无法读取交付物",
      });
    }
  }, [botStore]);

  const handleCreateSchedule = useCallback(async () => {
    if (!botStore || scheduleSubmitting) return;
    const prompt = schedulePrompt.trim();
    if (!prompt) {
      showToast("请输入定时任务指令内容", "warn");
      return;
    }
    setScheduleSubmitting(true);
    try {
      const name = scheduleName.trim() || undefined;
      if (scheduleMode === "cron") {
        const cron = scheduleCron.trim();
        if (!cron) {
          showToast("请输入 Cron 表达式", "warn");
          return;
        }
        await botStore.createSchedule({
          ...(name ? { name } : {}),
          prompt,
          cron,
          timezone: defaultTimeZone(),
        });
      } else {
        const minutes = Number(scheduleMinutesFromNow.trim());
        if (!Number.isFinite(minutes) || minutes < 1) {
          showToast("请输入有效的延后分钟数（至少 1 分钟）", "warn");
          return;
        }
        await botStore.createSchedule({
          ...(name ? { name } : {}),
          prompt,
          runAt: Date.now() + Math.round(minutes * 60_000),
          timezone: defaultTimeZone(),
        });
      }
      setScheduleName("");
      setSchedulePrompt("");
      setCreatingSchedule(false);
      showToast("已创建定时任务", "success");
    } catch (error) {
      showToast(error instanceof Error ? error.message : "创建定时任务失败", "error");
    } finally {
      setScheduleSubmitting(false);
    }
  }, [botStore, scheduleCron, scheduleMinutesFromNow, scheduleMode, scheduleName, schedulePrompt, scheduleSubmitting, showToast]);

  if (!botStore) {
    return (
      <View style={[styles.screen, { backgroundColor: colors.bg, paddingTop: insets.top, justifyContent: "center", padding: metrics.space.xl }]}>
        <Hint>Bot 服务不可用</Hint>
        <ActionButton label="返回" onPress={back} style={{ alignSelf: "flex-start", marginTop: metrics.space.md }} />
      </View>
    );
  }

  const badge = active ? connectionBadge(active.connectionState, offlineReadOnly) : { label: "连接中", tone: "warn" as const };
  const liveEntry = snapshot?.bots.find(item => item.nodeId === nodeId && item.bot.botId === botId);
  const cachedEntry = snapshot?.cachedBots.find(item => item.nodeId === nodeId && item.botId === botId);
  const title = personalItem?.displayName ?? liveEntry?.bot.displayName ?? cachedEntry?.displayName ?? active?.displayName ?? "Bot";
  const avatar = personalItem?.avatar ?? liveEntry?.bot.avatar ?? cachedEntry?.avatar ?? null;
  const subtitle = personalItem ? "个人 Bot" : active?.nodeDisplayName ?? liveEntry?.nodeDisplayName ?? "远端 Bot";
  const identity = { name: title, avatar: <BotAvatar avatar={avatar} name={title} size={25} /> };
  const ownerScope = personal?.scope ?? null;
  const canManage = !!personalItem && ownerScope !== null && (lifecycle === "ready" || lifecycle === "failed" || lifecycle === "disabled");
  const settingsButton = canManage && <Pressable accessibilityRole="button" accessibilityLabel="Bot 设置" onPress={() => {
    Keyboard.dismiss();
    setSettingsOpen(true);
  }} style={({ pressed }) => [styles.headerBtn, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}>
    <GearIcon size={18} color={colors.text} />
  </Pressable>;
  const settings = canManage && <PersonalBotSettings visible={settingsOpen} item={personalItem} scope={ownerScope} store={botStore}
    instructionsAvailable={isConnected && caps.includes(BOT_CAP_PERSONAL_SETTINGS)} onClose={() => setSettingsOpen(false)} />;

  if (!canConnect) {
    const label = lifecycle === "unverified" ? "正在核对 Bot" : personalBotStateLabel[lifecycle!];
    const notice = lifecycle === "preparing" ? "正在为你的个人 Bot 准备服务。就绪后会自动连接，也可以稍后从首页打开。"
      : lifecycle === "failed" ? "这次准备未能完成。可回到首页查看创建名额后再试。"
        : lifecycle === "deleting" ? "已停用访问，正在清理 Bot 数据。"
          : lifecycle === "deleted" ? "此个人 Bot 已删除。"
            : lifecycle === "disabled" ? "此个人 Bot 已停用。" : "正在读取你的个人 Bot 状态。";
    const waitForStatus = lifecycle === "preparing" || lifecycle === "deleting" || lifecycle === "unverified";
    const retry = waitForStatus || lifecycle === "failed";
    return <View style={[styles.screen, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      <View style={[styles.header, { backgroundColor: colors.bgHeader, borderBottomColor: colors.border }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="返回首页" onPress={back}
          style={({ pressed }) => [styles.headerBtn, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}>
          <ChevronLeftIcon size={18} color={colors.text} />
        </Pressable>
        <BotAvatar avatar={avatar} name={title} size={38} />
        <View style={styles.headerTitleBox}>
          <Text accessibilityRole="header" numberOfLines={1} style={text(fonts.header, { color: colors.text, weight: "600" })}>{title}</Text>
          <Hint>个人 Bot</Hint>
        </View>
        {settingsButton}
      </View>
      <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: "center", padding: metrics.space.xl, paddingBottom: insets.bottom + metrics.space.xl }}>
        <Card style={{ padding: metrics.space.xl, gap: metrics.space.md, alignItems: "flex-start" }}>
          {waitForStatus && !personal?.error && <ActivityIndicator color={colors.textSecondary} />}
          <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={text(fonts.large, { color: colors.text, weight: "700" })}>{label}</Text>
          <Hint>{notice}</Hint>
          {personal?.error && <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>{personalBotError(personal.error)}</Text>}
          {retry && <ActionButton label="刷新状态" disabled={personal?.refreshing} onPress={() => void botStore.refreshPersonalDirectory()} />}
          {!waitForStatus && <ActionButton label="返回首页" onPress={back} />}
        </Card>
      </ScrollView>
      {settings}
    </View>;
  }

  return (
    <KeyboardAvoidingView
      style={[styles.screen, { backgroundColor: colors.bg, paddingTop: insets.top }]}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      {/* Header */}
      <View style={[styles.header, { backgroundColor: colors.bgHeader, borderBottomColor: colors.border }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="返回首页"
          onPress={back}
          style={({ pressed }) => [styles.headerBtn, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}
        >
          <ChevronLeftIcon size={18} color={colors.text} />
        </Pressable>
        <BotAvatar avatar={avatar} name={title} size={38} />
        <View style={styles.headerTitleBox}>
          <Text accessibilityRole="header" numberOfLines={1} style={text(fonts.header, { color: colors.text, weight: "600" })}>
            {title}
          </Text>
          <View style={styles.headerMeta}>
            <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textSecondary, flexShrink: 1 })}>
              {subtitle}
            </Text>
            <Badge label={badge.label} tone={badge.tone} />
          </View>
        </View>
        {supportsSchedules && !revoked && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="定时任务"
            onPress={() => {
              Keyboard.dismiss();
              setSchedulesOpen(true);
              if (isConnected) void botStore.refreshSchedules();
            }}
            style={({ pressed }) => [styles.headerBtn, { backgroundColor: pressed ? colors.bgRow : "transparent" }]}
          >
            <ClockIcon size={17} color={colors.text} />
          </Pressable>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="刷新或重连 Bot"
          disabled={active?.connectionState === "connecting" || active?.connectionState === "reconnecting"}
          onPress={() => void botStore.reconnectActive()}
          style={({ pressed }) => [
            styles.headerBtn,
            {
              backgroundColor: pressed ? colors.bgRow : "transparent",
              opacity: active?.connectionState === "connecting" || active?.connectionState === "reconnecting" ? 0.45 : 1,
            },
          ]}
        >
          <RefreshIcon size={17} color={colors.text} />
        </Pressable>
        {settingsButton}
      </View>

      {/* Status banners */}
      {revoked && (
        <View style={[styles.banner, { backgroundColor: colors.dangerSoft, borderBottomColor: colors.border }]}>
          <Text style={text(fonts.small, { color: colors.danger, flex: 1 })}>
            {active?.lastError || "你对该 Bot 的访问权限已失效，本机离线缓存已清理。"}
          </Text>
          <ActionButton label="返回首页" size="sm" onPress={back} />
        </View>
      )}

      {!revoked && offlineReadOnly && (
        <View style={[styles.banner, { backgroundColor: colors.bgRow, borderBottomColor: colors.border }]}>
          <Text style={text(fonts.tiny, { color: colors.textSecondary, flex: 1 })}>
            离线只读模式 · 仅展示本机加密缓存，外部链接已禁用
            {active?.offlineSavedAt ? ` · 缓存于 ${new Date(active.offlineSavedAt).toLocaleString()}` : ""}
          </Text>
          <ActionButton label="重连" size="sm" onPress={() => void botStore.reconnectActive()} />
        </View>
      )}

      {hasUnknownTurn && (
        <View style={[styles.banner, { backgroundColor: colors.bgElevated, borderBottomColor: colors.border }]}>
          <Text style={text(fonts.tiny, { color: colors.warn, flex: 1 })}>
            {active?.inFlightRequest?.message || "上一轮发送结果未知，不会自动重发，请先核对历史。"}
          </Text>
          <ActionButton label="核对历史" size="sm" onPress={() => void botStore.reconcileUnknownTurn()} />
        </View>
      )}

      {!revoked && !offlineReadOnly && active?.lastError && !hasUnknownTurn && (
        <View style={[styles.banner, { backgroundColor: colors.dangerSoft, borderBottomColor: colors.border }]}>
          <Text style={text(fonts.tiny, { color: colors.danger, flex: 1 })}>{active.lastError}</Text>
        </View>
      )}

      {/* Transcript */}
      <ScrollView
        ref={scrollRef}
        style={styles.transcript}
        contentContainerStyle={styles.transcriptContent}
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => {
          if (isStreaming) scrollRef.current?.scrollToEnd({ animated: false });
        }}
      >
        {active?.hasMoreHistory && (
          <ActionButton
            label={active.loadingHistory ? "正在加载历史…" : "加载更早消息"}
            size="sm"
            disabled={active.loadingHistory}
            onPress={() => void botStore.loadMoreHistory()}
            style={{ alignSelf: "center" }}
          />
        )}

        {personalItem && isConnected && active?.historyLoaded && active.messages.length === 0 && !active.hasMoreHistory && !active.streaming && (
          <ChatMessageRow item={{ id: "personal-bot-welcome", seq: 0, kind: "assistant", time: 0,
            text: "你好！我是你的个人 Bot。你可以问我问题、和我一起整理想法，或告诉我你想完成的事。" }}
            assistantIdentity={identity} linksEnabled={false} />
        )}
        {!personalItem && active && active.messages.length === 0 && !active.streaming && (
          <View style={styles.emptyState}>
            {active.connectionState === "connecting" ? (
              <>
                <ActivityIndicator color={colors.textSecondary} />
                <Hint>正在建立端到端鉴权会话…</Hint>
              </>
            ) : (
              <>
                <Text style={text(fonts.title, { color: colors.text, weight: "600", textAlign: "center" })}>
                  {title}
                </Text>
                {active.description ? (
                  <Text style={text(fonts.small, { color: colors.textSecondary, textAlign: "center" })}>
                    {active.description}
                  </Text>
                ) : null}
                <Hint style={{ textAlign: "center" }}>
                  {offlineReadOnly
                    ? "当前暂无本机缓存对话，连上节点后即可开始对话。"
                    : "发送一条消息开始对话。"}
                </Hint>
              </>
            )}
          </View>
        )}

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
              linksEnabled={!offlineReadOnly}
              assistantIdentity={identity}
              onCopyText={pluginClipboard ? handleCopyText : undefined}
            />
            {msg.deliverables && msg.deliverables.length > 0 && (
              <View style={styles.deliverableStrip}>
                {msg.deliverables.map(deliv => (
                  <Pressable
                    key={deliv.deliverableId}
                    accessibilityRole="button"
                    accessibilityLabel={`预览交付物 ${deliv.fileName}`}
                    disabled={offlineReadOnly || !isConnected}
                    onPress={() => void handleOpenDeliverable(deliv)}
                    style={({ pressed }) => [
                      styles.deliverableChip,
                      {
                        borderColor: colors.border,
                        backgroundColor: pressed ? colors.bgPill : colors.bgRow,
                        opacity: offlineReadOnly || !isConnected ? 0.55 : 1,
                      },
                    ]}
                  >
                    <FileIcon size={14} color={colors.textSecondary} />
                    <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.text, flexShrink: 1 })}>
                      {deliv.fileName}
                    </Text>
                    <Text style={text(fonts.micro, { color: colors.textTertiary })}>
                      {formatByteSize(deliv.bytes)}
                    </Text>
                  </Pressable>
                ))}
              </View>
            )}
          </View>
        ))}

        {/* Active streaming assistant bubble + tool progress */}
        {active?.streaming && (
          <View style={[styles.streamingBox, { borderColor: colors.borderStrong, backgroundColor: colors.bg }]}>
            <View style={styles.streamingTopRow}>
              <View style={styles.streamingLabelRow}>
                <BotAvatar avatar={avatar} name={title} size={25} />
                <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600", flexShrink: 1 })}>
                  {title} 正在回复…
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="停止生成"
                onPress={() => void botStore.cancelActiveTurn("user_cancelled")}
                style={({ pressed }) => [
                  styles.stopBtn,
                  { borderColor: colors.border, backgroundColor: pressed ? colors.bgRow : colors.bgPillIdle },
                ]}
              >
                <StopIcon size={11} color={colors.danger} />
                <Text style={text(fonts.tiny, { color: colors.danger, weight: "600" })}>停止</Text>
              </Pressable>
            </View>

            {active.streaming.tools.length > 0 && (
              <View style={styles.toolList}>
                {active.streaming.tools.map(tool => (
                  <View
                    key={tool.toolCallId}
                    style={[styles.toolRow, { backgroundColor: colors.bgRow, borderColor: colors.hairline }]}
                  >
                    <DotIcon
                      size={6}
                      color={
                        tool.phase === "completed"
                          ? colors.online
                          : tool.phase === "failed"
                            ? colors.danger
                            : colors.warn
                      }
                    />
                    <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.text, weight: "600" })}>
                      {tool.toolName}
                    </Text>
                    <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textSecondary, flex: 1 })}>
                      {tool.summary || toolPhaseLabel(tool.phase)}
                    </Text>
                  </View>
                ))}
              </View>
            )}

            {active.streaming.reasoning.trim().length > 0 && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="查看思考过程"
                onPress={() => setReasoningSheet(active.streaming?.reasoning ?? null)}
                style={({ pressed }) => [
                  styles.reasoningBtn,
                  { backgroundColor: colors.bgElevated, borderColor: colors.border, opacity: pressed ? 0.75 : 1 },
                ]}
              >
                <ThinkIcon size={14} color={colors.textSecondary} />
                <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "500" })}>
                  查看深度思考内容
                </Text>
              </Pressable>
            )}

            {active.streaming.text.trim().length > 0 ? (
              <MarkdownBlock source={active.streaming.text} linksEnabled={!offlineReadOnly} onCopyCode={handleCopyText} />
            ) : (
              <Text style={text(fonts.body, { color: colors.textSecondary })}>正在组织回答…</Text>
            )}
          </View>
        )}

        {/* Session deliverables drawer / quick strip */}
        {active && active.deliverables.length > 0 && !offlineReadOnly && (
          <Card style={{ gap: metrics.space.xs }}>
            <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>本会话交付物</Text>
            <View style={styles.deliverableStrip}>
              {active.deliverables.map(deliv => (
                <Pressable
                  key={deliv.deliverableId}
                  accessibilityRole="button"
                  accessibilityLabel={`查看交付物 ${deliv.fileName}`}
                  disabled={!isConnected}
                  onPress={() => void handleOpenDeliverable(deliv)}
                  style={({ pressed }) => [
                    styles.deliverableChip,
                    { borderColor: colors.border, backgroundColor: pressed ? colors.bgPill : colors.bgRow },
                  ]}
                >
                  <FileIcon size={14} color={colors.textSecondary} />
                  <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.text, flexShrink: 1 })}>
                    {deliv.fileName}
                  </Text>
                    <Text style={text(fonts.micro, { color: colors.textTertiary })}>
                      {formatByteSize(deliv.bytes)}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </Card>
          )}

        {/* Pending confirmations */}
        {active?.pendingConfirmations.map(entry => {
          const id = entry.confirmation.confirmId;
          const confirming = confirmingIds[id] === true;
          return (
            <View key={id} style={{ gap: metrics.space.xs }}>
              <ApprovalRequestCard
                toolName={entry.confirmation.title || entry.confirmation.toolName}
                displayReason={entry.confirmation.summary}
                reason={entry.confirmation.toolName !== entry.confirmation.title ? entry.confirmation.toolName : undefined}
                commandText={formatArgsPreview(entry.confirmation.argsPreview)}
                answerable={isConnected && !offlineReadOnly && !revoked}
                busy={entry.submitting}
                confirming={confirming}
                riskLevel="high"
                canRejectWithReason
                onConfirmChange={next => setConfirmingIds(prev => ({ ...prev, [id]: next }))}
                onRespond={value => {
                  setConfirmingIds(prev => ({ ...prev, [id]: false }));
                  void botStore.respondConfirmation(id, value === "allowed-once" ? { approved: true } : { approved: false });
                }}
                onRejectWithReason={reason => {
                  setConfirmingIds(prev => ({ ...prev, [id]: false }));
                  void botStore.respondConfirmation(id, { approved: false, reason });
                }}
              />
              {entry.error ? (
                <Text style={text(fonts.tiny, { color: colors.danger, paddingHorizontal: metrics.space.xs })}>
                  {entry.error}
                </Text>
              ) : null}
            </View>
          );
        })}
      </ScrollView>

      {/* Composer (strictly NO permissionControl / no DSH shield) */}
      <CodexComposer
        value={draft}
        onChange={updateDraft}
        onSend={() => void handleSend()}
        onAttachments={supportsAttachments ? () => { Keyboard.dismiss(); setAttachmentSheetOpen(true); } : undefined}
        modelControl={
          modelOptions.length > 0 && !offlineReadOnly && !revoked
            ? {
                label: active?.selectedModel || modelOptions[0]?.label || "默认模型",
                onPress: () => { Keyboard.dismiss(); setModelPickerOpen(true); },
              }
            : undefined
        }
        onVoice={
          !composerDisabled && speechState.availability !== "unavailable"
            ? handleToggleVoice
            : undefined
        }
        voiceBusy={speechState.phase === "listening" || speechState.phase === "starting" || speechState.phase === "transcribing"}
        voiceDisabled={composerDisabled}
        voiceLabel={speechState.phase === "listening" ? "停止语音输入" : "语音输入"}
        inputLabel={`发送给 ${title} 的消息`}
        sendLabel="发送消息"
        placeholder={
          revoked
            ? "访问权限已撤销"
            : offlineReadOnly
              ? "离线只读模式，暂不可发送消息"
              : hasUnknownTurn
                ? "请先核对上一轮结果"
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
                    hitSlop={8}
                  >
                    <CloseIcon size={12} color={colors.textSecondary} />
                  </Pressable>
                </View>
              ))}
            </View>
          ) : undefined
        }
      />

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
        models={modelOptions}
        current={
          active?.selectedModel
            ? { provider: "Bot 白名单", model: active.selectedModel }
            : undefined
        }
        saving={active?.savingModel === true}
        applyLabel="切换 Bot 模型"
        onApply={selection => {
          void botStore.setModel(selection.model).then(ok => {
            if (ok) {
              setModelPickerOpen(false);
              showToast(`已切换模型：${selection.model}`, "success");
            } else {
              showToast("切换模型失败", "error");
            }
          });
        }}
      />

      {/* Personal Schedules Sheet */}
      <CodexSheet
        visible={schedulesOpen}
        title="Bot 定时任务"
        bottomInset={insets.bottom}
        avoidKeyboard
        onClose={() => {
          setSchedulesOpen(false);
          setCreatingSchedule(false);
        }}
      >
        <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
          {active?.schedulesError && (
            <Text style={text(fonts.small, { color: colors.danger })}>{active.schedulesError}</Text>
          )}
          {active?.schedulesLoading && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
              <ActivityIndicator size="small" color={colors.textSecondary} />
              <Hint>正在读取定时任务…</Hint>
            </View>
          )}
          {!creatingSchedule && (
            <>
              <View style={{ flexDirection: "row", gap: metrics.space.sm }}>
                <ActionButton
                  label="新建定时任务"
                  variant="primary"
                  size="sm"
                  disabled={!isConnected || offlineReadOnly}
                  onPress={() => setCreatingSchedule(true)}
                />
                <ActionButton
                  label="刷新"
                  size="sm"
                  disabled={!isConnected || active?.schedulesLoading === true}
                  onPress={() => void botStore.refreshSchedules()}
                />
              </View>
              {(active?.schedules.length ?? 0) === 0 ? (
                <Hint>当前 Bot 还没有个人定时任务。</Hint>
              ) : (
                <ScrollView nestedScrollEnabled style={{ maxHeight: 300 }} contentContainerStyle={{ gap: metrics.space.sm }}>
                  {active?.schedules.map(item => (
                    <Card key={item.scheduleId} style={{ gap: metrics.space.xs }}>
                      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: metrics.space.sm }}>
                        <Text numberOfLines={1} style={text(fonts.body, { color: colors.text, weight: "600", flex: 1 })}>
                          {item.name || "未命名定时任务"}
                        </Text>
                        <Badge
                          label={item.status === "active" ? "运行中" : item.status === "paused" ? "已暂停" : item.status}
                          tone={item.status === "active" ? "online" : "muted"}
                        />
                      </View>
                      <Text numberOfLines={2} style={text(fonts.small, { color: colors.textSecondary })}>
                        {item.prompt}
                      </Text>
                      <Text style={text(fonts.micro, { color: colors.textTertiary })}>
                        {formatScheduleTiming(item)}
                      </Text>
                      {isConnected && !offlineReadOnly && (
                        <View style={{ flexDirection: "row", gap: metrics.space.sm, paddingTop: metrics.space.xs }}>
                          {item.status === "active" ? (
                            <ActionButton
                              label="暂停"
                              size="sm"
                              onPress={() => void botStore.pauseSchedule(item.scheduleId).catch(err => showToast(err instanceof Error ? err.message : "暂停失败", "error"))}
                            />
                          ) : item.status === "paused" ? (
                            <ActionButton
                              label="恢复"
                              size="sm"
                              onPress={() => void botStore.resumeSchedule(item.scheduleId).catch(err => showToast(err instanceof Error ? err.message : "恢复失败", "error"))}
                            />
                          ) : null}
                          <ActionButton
                            label="删除"
                            size="sm"
                            variant="danger"
                            onPress={() => void botStore.deleteSchedule(item.scheduleId).catch(err => showToast(err instanceof Error ? err.message : "删除失败", "error"))}
                          />
                        </View>
                      )}
                    </Card>
                  ))}
                </ScrollView>
              )}
            </>
          )}

          {creatingSchedule && (
            <View style={{ gap: metrics.space.sm }}>
              <TextInput
                accessibilityLabel="定时任务名称"
                placeholder="任务名称（可选）"
                placeholderTextColor={colors.textTertiary}
                value={scheduleName}
                onChangeText={setScheduleName}
                style={[styles.inputField, { color: colors.text, borderColor: colors.border, backgroundColor: colors.bgRow, fontSize: fonts.body }]}
              />
              <TextInput
                accessibilityLabel="定时任务提示词"
                placeholder="到期时自动向 Bot 发送的指令…"
                placeholderTextColor={colors.textTertiary}
                value={schedulePrompt}
                onChangeText={setSchedulePrompt}
                multiline
                style={[styles.inputField, { color: colors.text, borderColor: colors.border, backgroundColor: colors.bgRow, fontSize: fonts.body, minHeight: 72, textAlignVertical: "top" }]}
              />
              <View style={{ flexDirection: "row", gap: metrics.space.xs }}>
                <Pill tone={scheduleMode === "cron" ? "active" : "idle"} onPress={() => setScheduleMode("cron")}>
                  <Text style={text(fonts.tiny, { color: colors.text })}>Cron 周期</Text>
                </Pill>
                <Pill tone={scheduleMode === "once" ? "active" : "idle"} onPress={() => setScheduleMode("once")}>
                  <Text style={text(fonts.tiny, { color: colors.text })}>单次延后</Text>
                </Pill>
              </View>
              {scheduleMode === "cron" ? (
                <TextInput
                  accessibilityLabel="Cron 表达式"
                  placeholder="例如：0 9 * * *（每天上午 9 点）"
                  placeholderTextColor={colors.textTertiary}
                  autoCapitalize="none"
                  autoCorrect={false}
                  value={scheduleCron}
                  onChangeText={setScheduleCron}
                  style={[styles.inputField, { color: colors.text, borderColor: colors.border, backgroundColor: colors.bgRow, fontSize: fonts.small }]}
                />
              ) : (
                <TextInput
                  accessibilityLabel="延后分钟数"
                  placeholder="多少分钟后执行（例如 30）"
                  placeholderTextColor={colors.textTertiary}
                  keyboardType="number-pad"
                  value={scheduleMinutesFromNow}
                  onChangeText={setScheduleMinutesFromNow}
                  style={[styles.inputField, { color: colors.text, borderColor: colors.border, backgroundColor: colors.bgRow, fontSize: fonts.small }]}
                />
              )}
              <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: metrics.space.sm }}>
                <ActionButton label="取消" size="sm" disabled={scheduleSubmitting} onPress={() => setCreatingSchedule(false)} />
                <ActionButton
                  label={scheduleSubmitting ? "正在保存…" : "保存任务"}
                  variant="primary"
                  size="sm"
                  disabled={scheduleSubmitting}
                  onPress={() => void handleCreateSchedule()}
                />
              </View>
            </View>
          )}
        </View>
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

      {/* Deliverable Preview Modal */}
      <DeliverablePreviewModal
        visible={previewState.visible}
        title={previewState.summary?.fileName ?? "交付物预览"}
        subtitle={
          previewState.summary
            ? `${previewState.summary.mimeType} · ${formatByteSize(previewState.summary.bytes)}`
            : undefined
        }
        loading={previewState.loading}
        file={previewState.file}
        textPreview={previewState.textPreview}
        error={previewState.error ? { message: previewState.error, retry: true } : null}
        onRetry={
          previewState.summary
            ? () => void handleOpenDeliverable(previewState.summary!)
            : undefined
        }
        onClose={() => setPreviewState({ visible: false, summary: null, loading: false, file: null, textPreview: null, error: null })}
      />

      <ToastHost bottomOffset={insets.bottom + 80} />
    </KeyboardAvoidingView>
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
    gap: metrics.space.xs,
  },
  headerBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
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
    gap: metrics.space.xs,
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
    padding: metrics.space.md,
    borderRadius: 18,
    borderBottomLeftRadius: 4,
    borderWidth: 1,
    gap: metrics.space.sm,
  },
  streamingTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: metrics.space.sm,
  },
  streamingLabelRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
    flex: 1,
  },
  stopBtn: {
    minHeight: 34,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: metrics.space.md,
    borderRadius: metrics.radius.chip,
    borderWidth: 1,
  },
  toolList: {
    gap: metrics.space.xs,
  },
  toolRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.xs,
    paddingHorizontal: metrics.space.sm,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
  },
  reasoningBtn: {
    minHeight: 38,
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.xs,
    paddingHorizontal: metrics.space.md,
    borderRadius: 10,
    borderWidth: 1,
    alignSelf: "flex-start",
  },
  deliverableStrip: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: metrics.space.xs,
  },
  deliverableChip: {
    minHeight: 38,
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.xs,
    paddingHorizontal: metrics.space.md,
    paddingVertical: 6,
    borderRadius: 10,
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
  inputField: {
    minHeight: 44,
    paddingHorizontal: metrics.space.md,
    paddingVertical: metrics.space.sm,
    borderRadius: 10,
    borderWidth: 1,
  },
});
