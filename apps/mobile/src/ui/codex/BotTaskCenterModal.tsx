/**
 * Full-screen managed Bot Task Center & Task Detail overlay (P4-A).
 *
 * Design & security invariants:
 * - Renders ONLY authorized tasks projected from the Bot node (`BotTasksSessionState`), never hardcoded items.
 * - Clearly separates task business state, command receipt phase, network state, and last sync time.
 * - Opening, refreshing, viewing detail, and returning NEVER invoke `bot/task/send` or stop any running task.
 * - Host status reconciliation (`bot/task/status`) is strictly explicit user-triggered and gated on `executeSupported`.
 * - Clearly attributes evidence items (`本人原文` / `DSH 原文` / `Bot 摘要 / 参考` / `外部上下文引用`) and never
 *   presents a Bot summary as the DSH host's full transcript.
 * - Follows `docs/app/ui-style.md` (explicit text color, 44dp touch targets, TalkBack labels).
 */
import * as React from "react";
import { useEffect } from "react";
import * as ReactNative from "react-native";
import { BackHandler, Keyboard, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type {
  BotDshDispatchReceipt,
  BotTaskFileView,
  BotTaskListFilter,
  BotTaskPendingHintState,
  BotTaskPendingHintView,
} from "@dsh-mobile/protocol";
import type { BotConnectionState } from "../../store/bot-store.ts";
import { BOT_TASK_CACHE_LIMITS } from "../../store/bot-task-cache.ts";
import {
  TASK_FILE_HOST_OFFLINE_TEXT,
  TASK_FILE_SAVE_WARNING,
  TASK_FILE_UNSUPPORTED_TEXT,
  type BotTaskFilesViewState,
} from "../../store/bot-task-files.ts";
import {
  TASK_QUEUE_OFFLINE_TEXT,
  TASK_QUEUE_UNSUPPORTED_TEXT,
  currentTaskQueueState,
  taskQueueItemEditable,
  taskQueueLocalText,
  type BotTaskQueueCandidate,
  type BotTaskQueueLocalMessage,
  type BotTaskQueueViewState,
} from "../../store/bot-task-queue.ts";
import type { BotTaskLocalDraft } from "../../store/bot-task-cache.ts";
import { describeBindRefusal, describeTaskRefusal, isTerminalTaskState, type BotTaskDetailState, type BotTasksSessionState } from "../../store/bot-tasks.ts";
import { correlateTaskPendingHint } from "../../store/pending-correlation.ts";
import type { PendingSettlementStatus, PlatformBusinessState } from "../../store/platform-business/types.ts";
import { useScreenInsets } from "../hooks/useScreenInsets.ts";
import {
  BOT_TASK_STATE_FILTER_OPTIONS,
  buildTaskWorkbenchReceipt,
  canExplicitlyReconcileCommand,
  describeCommandPhase,
  describeEvidenceMessage,
  describeLocalDraftStatus,
  describeTaskDegradedBanner,
  describeTaskHostOfflineBanner,
  describeBotTaskState,
  describeVerificationReason,
  extractTaskHostFilters,
  formatTaskActionLabel,
  formatTaskSyncTime,
  type BotTaskTone,
} from "./bot-task-view.ts";
import {
  describeTaskExportIneligible,
  describeTaskFileReason,
  describeTaskFileState,
  taskFileActionGate,
} from "./bot-task-file-view.ts";
import {
  TASK_QUEUE_LOCAL_DRAFT_DETAIL,
  TASK_QUEUE_LOCAL_DRAFT_LABEL,
  TASK_QUEUE_SECTION_HINT,
  TASK_QUEUE_TEXT_UNAVAILABLE,
  describeTaskQueueItem,
  taskQueueItemActions,
  taskQueuePreviewText,
} from "./bot-task-queue-view.ts";
import { formatByteSize } from "./session-progress.ts";
import { AlertCircleIcon, ChevronRightIcon, LaptopIcon, RefreshIcon } from "./icons.tsx";
import { BusyIndicator } from "./Motion.tsx";
import { ActionButton, Card, Hint, Pill, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts, type CodexColors } from "./tokens.ts";
import { TopBar, TopBarBackButton, TopBarTitle } from "./TopBar.tsx";

export interface BotTaskCenterOverlayProps {
  readonly dispatchPanel?: React.ReactNode;
  readonly onOpenCoordCenter?: () => void;
  readonly visible: boolean;
  readonly botTitle: string;
  readonly connectionState: BotConnectionState | undefined;
  readonly offlineReadOnly: boolean;
  readonly tasks: BotTasksSessionState;
  readonly taskInteractionsSupported?: boolean;
  readonly workbench?: Pick<PlatformBusinessState, "active" | "caps" | "pending" | "pendingSettlements"> | null;
  readonly now?: number;
  readonly onClose: () => void;
  readonly onReconnect: () => void;
  readonly onRefreshList: () => void;
  readonly onLoadMoreList: () => void;
  readonly onChangeFilter: (filters: { hostId?: string | null; state?: BotTaskListFilter }) => void;
  readonly onSelectTask: (taskId: string) => void;
  readonly onCloseDetail: () => void;
  readonly onRefreshDetail: (taskId: string) => void;
  readonly onLoadMoreEvidence: (taskId: string) => void;
  readonly onLoadMoreEvents: (taskId: string) => void;
  readonly onReviewConflict?: (taskId: string) => void;
  readonly onReconcileStatus: (taskId: string, commandId: string, requestId: string) => void;
  readonly onOpenWorkbench: (receipt: BotDshDispatchReceipt, options?: { interactionKey?: string }) => void;
  readonly onSaveLocalDraft?: (taskId: string, text: string) => void;
  readonly onDiscardLocalDraft?: (taskId: string) => void;
  readonly onReverifyLocalDraft?: (taskId: string) => void;
  /** P4-D: live `supportsBotTaskFiles(context)`. Cached file metadata is still shown offline. */
  readonly taskFilesSupported?: boolean;
  readonly onRefreshFiles?: (taskId: string) => void;
  readonly onLoadFileExports?: (taskId: string) => void;
  /** Explicit user action only: snapshot one declared deliverable. */
  readonly onSnapshotFile?: (taskId: string, exportId: string) => void;
  readonly onPreviewFile?: (snapshotId: string) => void;
  /** Called only after the user accepted the independent-copy warning. */
  readonly onSaveFile?: (snapshotId: string) => void;
  readonly onToggleFilePin?: (snapshotId: string, pin: boolean) => void;
  /** Called only after the user confirmed deletion. */
  readonly onDeleteFile?: (snapshotId: string) => void;
  /** P5: live `supportsBotTaskQueue(context)`. `false` shows a plain explanation; undefined hides the section. */
  readonly taskQueueSupported?: boolean;
  /** Live `supportsBotTaskQueueSubmit(context)` (queue + execute path). */
  readonly taskQueueSubmitSupported?: boolean;
  /** The phone's own thread messages, used only to show the user's own text for a queued `messageId`. */
  readonly queueMessages?: readonly BotTaskQueueLocalMessage[];
  /** The user's own sent messages that may be staged (from `BotStore.taskQueueStageCandidates`). */
  readonly queueCandidates?: readonly BotTaskQueueCandidate[];
  readonly onRefreshQueue?: (taskId: string) => void;
  /** Explicit user actions only. */
  readonly onStageQueueItem?: (taskId: string, messageId: string) => void;
  readonly onEditQueueItem?: (taskId: string, itemId: string, messageId: string) => void;
  /** Called only after the user confirmed withdrawal. */
  readonly onWithdrawQueueItem?: (taskId: string, itemId: string) => void;
  readonly onReviewQueueItem?: (taskId: string, itemId: string) => void;
  /** Called only after the separate submit confirmation. */
  readonly onSubmitQueueItem?: (taskId: string, itemId: string) => void;
}

/** Native confirmation; fails closed (does nothing) when no dialog host exists. */
function confirmThen(title: string, message: string, confirmLabel: string, destructive: boolean, onConfirm: () => void): void {
  const dialog = ReactNative.Alert;
  if (!dialog || typeof dialog.alert !== "function") return;
  dialog.alert(title, message, [
    { text: "取消", style: "cancel" },
    { text: confirmLabel, style: destructive ? "destructive" : "default", onPress: onConfirm },
  ]);
}

const DraftTextInput = ReactNative.TextInput ?? ("TextInput" as unknown as typeof ReactNative.TextInput);

function useOptionalState<T>(initial: T): [T, (next: T) => void] {
  if (typeof React.useState === "function") {
    return React.useState<T>(initial);
  }
  return [initial, () => {}];
}

function toneColor(tone: BotTaskTone, colors: CodexColors): string {
  switch (tone) {
    case "online": return colors.online;
    case "warn": return colors.warn;
    case "danger": return colors.danger;
    case "muted": return colors.textTertiary;
    default: return colors.text;
  }
}

function toneBg(tone: BotTaskTone, colors: CodexColors): string {
  switch (tone) {
    case "online": return colors.onlineSoft;
    case "danger": return colors.dangerSoft;
    case "warn": return colors.bgElevated;
    default: return colors.bgPill;
  }
}

function describePendingHintState(state: BotTaskPendingHintState): { label: string; tone: BotTaskTone } {
  switch (state) {
    case "open": return { label: "等待处理", tone: "warn" };
    case "continued": return { label: "后续回答", tone: "warn" };
    case "settled": return { label: "已结算", tone: "online" };
    case "expired": return { label: "已过期", tone: "muted" };
    case "cancelled": return { label: "已取消", tone: "muted" };
    case "revoked": return { label: "已撤销", tone: "danger" };
  }
}

function describeSettlementBadge(status: PendingSettlementStatus): { label: string; tone: BotTaskTone } {
  switch (status) {
    case "external": return { label: "已在其他端处理", tone: "muted" };
    case "settled": return { label: "已结算", tone: "online" };
    case "expired": return { label: "已过期", tone: "muted" };
    case "revoked": return { label: "已撤销", tone: "danger" };
    case "conflict": return { label: "已处理 / 冲突", tone: "warn" };
    case "closed-unconfirmed": return { label: "状态待核实", tone: "warn" };
    case "submitting":
    case "submitted":
    case "queued":
      return { label: "等待电脑端结算", tone: "warn" };
    case "failed":
      return { label: "提交失败", tone: "danger" };
  }
}

interface PendingHintPresentation {
  readonly label: string;
  readonly tone: BotTaskTone;
  readonly note?: string;
  readonly actionable: boolean;
}

function presentPendingHint(input: {
  readonly hint: BotTaskPendingHintView;
  readonly hostId: string;
  readonly hostOnline?: boolean;
  readonly connected: boolean;
  readonly hasWorkbenchReceipt: boolean;
  readonly workbench?: Pick<PlatformBusinessState, "active" | "caps" | "pending" | "pendingSettlements"> | null;
  readonly now: number;
}): PendingHintPresentation {
  const { hint, hostId, hostOnline, connected, hasWorkbenchReceipt, workbench, now } = input;
  const base = describePendingHintState(hint.state);
  const workbenchOnHost = Boolean(workbench?.active && workbench.active.hostId === hostId);
  if (workbench && workbenchOnHost) {
    const corr = correlateTaskPendingHint({
      hostId,
      connectedHostId: workbench.active?.hostId,
      sessionId: hint.sessionId,
      hint,
      hostConnected: true,
      hostCaps: workbench.caps,
      pendingItems: workbench.pending,
      settlements: workbench.pendingSettlements,
      now,
    });
    switch (corr.status) {
      case "old_host_fallback":
        return {
          label: base.label,
          tone: "warn",
          note: "当前主机版本不支持交互键关联，请前往原工作台核对",
          actionable: false,
        };
      case "settled": {
        const badge = describeSettlementBadge(corr.settlement.status);
        return { label: badge.label, tone: badge.tone, note: corr.reason, actionable: false };
      }
      case "closed": {
        const badge = describePendingHintState(corr.state);
        return { label: badge.label, tone: badge.tone, note: corr.reason, actionable: false };
      }
      case "expired":
        return { label: "已过期", tone: "muted", note: corr.reason, actionable: false };
      case "stale":
        return { label: "已失效", tone: "muted", note: corr.reason, actionable: false };
      case "in_progress":
        return {
          label: "等待电脑端结算",
          tone: "warn",
          note: corr.settlement?.detail ?? "已提交，等待电脑端结算确认",
          actionable: false,
        };
      case "offline":
        return { label: base.label, tone: "warn", note: corr.reason, actionable: false };
      case "matched":
        return {
          label: base.label,
          tone: base.tone,
          actionable: connected && hasWorkbenchReceipt && hostOnline !== false,
        };
    }
  }

  const isOpenHint = hint.state === "open" || hint.state === "continued";
  if (!isOpenHint) {
    return { label: base.label, tone: base.tone, actionable: false };
  }
  if (hint.expiresAt !== undefined && hint.expiresAt <= now) {
    return { label: "已过期", tone: "muted", note: "该待办已过期，不能继续沿用", actionable: false };
  }
  if (!connected || hostOnline === false) {
    return {
      label: base.label,
      tone: "warn",
      note: "原主机离线或当前未连接，暂无法核对或提交（审批需在线处理）",
      actionable: false,
    };
  }
  if (!hasWorkbenchReceipt) {
    return {
      label: base.label,
      tone: "warn",
      note: "任务尚未绑定原会话，暂不可前往原工作台核对",
      actionable: false,
    };
  }
  return { label: base.label, tone: base.tone, actionable: true };
}

function describeConnectionLabel(state: BotConnectionState | undefined, offlineReadOnly: boolean): { label: string; tone: BotTaskTone } {
  if (state === "revoked") return { label: "权限已收回", tone: "danger" };
  if (state === "reconnecting") return { label: "重连中…", tone: "warn" };
  if (offlineReadOnly || state === "offline") return { label: "离线只读", tone: "warn" };
  if (state === "connected") return { label: "已连接节点", tone: "online" };
  if (state === "connecting") return { label: "正在连接…", tone: "muted" };
  return { label: "未连接", tone: "muted" };
}

export function BotTaskCenterOverlay({
  dispatchPanel,
  onOpenCoordCenter,
  visible,
  botTitle,
  connectionState,
  offlineReadOnly,
  tasks,
  taskInteractionsSupported,
  workbench,
  now,
  onClose,
  onReconnect,
  onRefreshList,
  onLoadMoreList,
  onChangeFilter,
  onSelectTask,
  onCloseDetail,
  onRefreshDetail,
  onLoadMoreEvidence,
  onLoadMoreEvents,
  onReviewConflict,
  onReconcileStatus,
  onOpenWorkbench,
  onSaveLocalDraft,
  onDiscardLocalDraft,
  onReverifyLocalDraft,
  taskFilesSupported,
  onRefreshFiles,
  onLoadFileExports,
  onSnapshotFile,
  onPreviewFile,
  onSaveFile,
  onToggleFilePin,
  onDeleteFile,
  taskQueueSupported,
  taskQueueSubmitSupported,
  queueMessages,
  queueCandidates,
  onRefreshQueue,
  onStageQueueItem,
  onEditQueueItem,
  onWithdrawQueueItem,
  onReviewQueueItem,
  onSubmitQueueItem,
}: BotTaskCenterOverlayProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();

  const detail = tasks.detail;
  const revoked = connectionState === "revoked" || tasks.degradedReason === "revoked";
  const connected = connectionState === "connected" && !offlineReadOnly && !revoked;

  const detailTaskId = detail?.taskId ?? null;
  const savedDraftText = detailTaskId ? (tasks.localDrafts?.[detailTaskId]?.text ?? "") : "";
  const [draftState, setDraftState] = useOptionalState<{ taskId: string | null; text: string }>({
    taskId: detailTaskId,
    text: savedDraftText,
  });

  useEffect(() => {
    setDraftState({ taskId: detailTaskId, text: savedDraftText });
  }, [detailTaskId, savedDraftText]);

  const currentDraftText = draftState.taskId === detailTaskId ? draftState.text : savedDraftText;

  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      Keyboard.dismiss();
      if (detail) {
        onCloseDetail();
      } else {
        onClose();
      }
      return true;
    });
    return () => sub.remove();
  }, [visible, detail, onCloseDetail, onClose]);

  if (!visible) return null;

  const degradedBanner = describeTaskDegradedBanner(tasks.degradedReason, tasks.syncedAt);
  const connView = describeConnectionLabel(connectionState, offlineReadOnly);

  if (detail && !revoked) {
    const task = detail.task;
    const stateView = describeBotTaskState(task.state, task.latestCommand);
    const verifyNote = describeVerificationReason(task.verificationReason);
    const hostOfflineBanner = describeTaskHostOfflineBanner(task, connected);
    const hostOffline = task.target.hostOnline === false;
    const isTerminal = isTerminalTaskState(task.state);
    const localDraft = tasks.localDrafts?.[task.taskId] ?? null;
    const showLocalDraftSection = (!isTerminal && (!connected || offlineReadOnly || hostOffline)) || localDraft !== null;
    const workbenchReceipt = buildTaskWorkbenchReceipt(task);
    const latestCmd = task.latestCommand;
    const reconcileGate = canExplicitlyReconcileCommand(task, latestCmd, {
      executeSupported: tasks.executeSupported,
      connected,
      offlineReadOnly,
      revoked,
    });
    const evidence = detail.evidence;
    const events = detail.events;

    return (
      <View style={[styles.screen, { backgroundColor: colors.bg }]}>
        <TopBar>
          <TopBarBackButton label="返回任务列表" onPress={() => { Keyboard.dismiss(); onCloseDetail(); }} />
          <TopBarTitle
            title={task.title || task.taskId}
            subtitle={`${task.target.hostName || task.target.hostId} · 最近同步 ${formatTaskSyncTime(detail.syncedAt)}`}
            subtitleLive
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="刷新任务详情"
            accessibilityState={{ busy: detail.loading, disabled: !connected || detail.loading }}
            disabled={!connected || detail.loading}
            onPress={() => onRefreshDetail(task.taskId)}
            style={({ pressed }) => [styles.iconBtn, { backgroundColor: pressed ? colors.bgRow : "transparent", opacity: !connected || detail.loading ? 0.45 : 1 }]}
          >
            {detail.loading
              ? <BusyIndicator size="small" color={colors.textSecondary} />
              : <RefreshIcon size={18} color={colors.text} />}
          </Pressable>
        </TopBar>

        <ScrollView style={styles.scroll} contentContainerStyle={[styles.scrollContent, { paddingBottom: metrics.space.xxl + insets.bottom }]}>
          {dispatchPanel}
          {degradedBanner ? (
            <Card style={[styles.noticeCard, { borderColor: toneColor(degradedBanner.tone, colors) }]}>
              <Text style={text(fonts.small, { color: toneColor(degradedBanner.tone, colors), weight: "600" })}>
                {degradedBanner.title}
              </Text>
              <Text style={text(fonts.tiny, { color: colors.textSecondary })}>
                {degradedBanner.body}
              </Text>
              {tasks.degradedReason === "offline" ? (
                <View style={styles.inlineRow}>
                  <ActionButton label="重连并安全刷新" size="sm"
                  style={styles.touch} onPress={onReconnect} />
                </View>
              ) : null}
            </Card>
          ) : null}

          {hostOfflineBanner ? (
            <Card style={[styles.noticeCard, { borderColor: toneColor(hostOfflineBanner.tone, colors) }]}>
              <Text style={text(fonts.small, { color: toneColor(hostOfflineBanner.tone, colors), weight: "600" })}>
                {hostOfflineBanner.title}
              </Text>
              <Text style={text(fonts.tiny, { color: colors.textSecondary })}>
                {hostOfflineBanner.body}
              </Text>
            </Card>
          ) : null}

          {detail.error ? (
            <Card style={[styles.noticeCard, { borderColor: colors.danger }]}>
              <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger, weight: "600" })}>
                {detail.error}
              </Text>
            </Card>
          ) : null}

          {/* 1. Task status, network status & execution mode (explicitly separated) */}
          <Card style={styles.sectionCard}>
            <View style={styles.cardHeaderRow}>
              <View style={[styles.badge, { backgroundColor: toneBg(stateView.tone, colors), borderColor: colors.border }]}>
                <Text accessibilityLabel={stateView.accessibilityLabel} style={text(fonts.tiny, { color: toneColor(stateView.tone, colors), weight: "600" })}>
                  {stateView.label}
                </Text>
              </View>
              <View style={[styles.badge, { backgroundColor: toneBg(connView.tone, colors), borderColor: colors.border }]}>
                <Text style={text(fonts.tiny, { color: toneColor(connView.tone, colors), weight: "600" })}>
                  {connView.label}
                </Text>
              </View>
              <View style={[styles.badge, { backgroundColor: colors.bgPill, borderColor: colors.border }]}>
                <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "500" })}>
                  {tasks.executeSupported && task.canExecute ? "可执行" : "只读投影"}
                </Text>
              </View>
            </View>

            <View style={styles.metaGrid}>
              <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>
                电脑：{task.target.hostName || task.target.hostId}
              </Text>
              <Text style={text(fonts.tiny, { color: colors.textSecondary })}>
                工作区：{task.target.projectId} / {task.target.versionFamily} · 修订 r{task.revision} · 流序号 #{task.lastSeq}
              </Text>
              <Text style={text(fonts.tiny, { color: colors.textSecondary })}>
                会话绑定：{task.target.sessionId ? task.target.sessionId : "尚未创建或绑定宿主会话"}
              </Text>
              <Text style={text(fonts.tiny, { color: colors.textSecondary })}>
                允许范围：{task.actions.length ? task.actions.map(formatTaskActionLabel).join("、") : "无执行写权限"}
                {task.deniedActions.length ? ` · 禁止：${task.deniedActions.map(formatTaskActionLabel).join("、")}` : ""}
              </Text>
              <Text style={text(fonts.tiny, { color: colors.textTertiary })}>
                来源话题：{task.originThreadId} · 最后同步 {formatTaskSyncTime(detail.syncedAt)}
              </Text>
            </View>

            {task.needsVerification || verifyNote ? (
              <View style={[styles.verifyBox, { backgroundColor: colors.bgRow, borderColor: colors.warn }]}>
                <AlertCircleIcon size={16} color={colors.warn} />
                <Text style={text(fonts.tiny, { color: colors.warn, flex: 1 })}>
                  {verifyNote || "当前任务状态待核实，未自动重发命令。"}
                </Text>
              </View>
            ) : null}

            <View style={styles.actionRow}>
              {workbenchReceipt ? (
                <ActionButton
                  label="在工作台打开原会话"
                  variant="primary"
                  size="sm"
                  style={styles.touch}
                  disabled={!connected || hostOffline}
                  accessibilityLabel={
                    !connected
                      ? "当前离线，重连后可在工作台打开原会话"
                      : hostOffline
                        ? "目标电脑离线，待重新上线后可在工作台打开原会话"
                        : `在工作台打开 ${workbenchReceipt.hostName} 的原会话`
                  }
                  onPress={() => onOpenWorkbench(workbenchReceipt)}
                />
              ) : (
                <Hint>任务尚未绑定原会话，绑定后可直达工作台核对。</Hint>
              )}
              <ActionButton
                label={`返回 ${botTitle}`}
                size="sm"
                  style={styles.touch}
                accessibilityLabel="返回原 Bot 话题，不停止当前任务"
                onPress={() => { Keyboard.dismiss(); onClose(); }}
              />
            </View>
          </Card>

          {/* 1.25. Phone-local encrypted supplementary draft (strictly local, NEVER node-queued or auto-sent) */}
          {showLocalDraftSection ? (() => {
            const draftBadge = localDraft ? describeLocalDraftStatus(localDraft.status) : null;
            return (
              <Card style={styles.sectionCard}>
                <View style={styles.cardHeaderRow}>
                  <Text accessibilityRole="header" style={text(fonts.title, { color: colors.text, weight: "600" })}>
                    本机离线补充草稿
                  </Text>
                  {draftBadge ? (
                    <View style={[styles.badge, { backgroundColor: toneBg(draftBadge.tone, colors), borderColor: colors.border }]}>
                      <Text style={text(fonts.micro, { color: toneColor(draftBadge.tone, colors), weight: "600" })}>
                        {draftBadge.label}
                      </Text>
                    </View>
                  ) : null}
                </View>
                <Hint>
                  仅暂存于本机加密草稿（未送达节点，不会自动发送；审批类操作仅支持在线处理）
                </Hint>
                {localDraft && draftBadge ? (
                  <View style={[styles.subCard, { backgroundColor: colors.bgRow, borderColor: colors.border }]}>
                    <Text style={text(fonts.tiny, { color: toneColor(draftBadge.tone, colors), weight: "600" })}>
                      {localDraft.statusDetail || "仅暂存于本机加密草稿（未送达节点）"}
                    </Text>
                    <Text style={text(fonts.micro, { color: colors.textTertiary })}>
                      保存时间 {formatTaskSyncTime(localDraft.savedAt)}
                      {localDraft.verifiedAt ? ` · 核验时间 ${formatTaskSyncTime(localDraft.verifiedAt)}` : ""}
                      {` · 绑定修订 r${localDraft.expectedRevision}`}
                    </Text>
                    {isTerminal ? (
                      <Text style={text(fonts.small, { color: colors.text })}>{localDraft.text}</Text>
                    ) : null}
                  </View>
                ) : null}
                {!isTerminal ? (
                  <DraftTextInput
                    multiline
                    accessibilityLabel="本机离线补充草稿输入框"
                    placeholder="输入普通补充说明，仅保存在本机加密草稿…"
                    placeholderTextColor={colors.textTertiary}
                    value={currentDraftText}
                    maxLength={BOT_TASK_CACHE_LIMITS.maxDraftChars}
                    onChangeText={(value: string) => setDraftState({ taskId: detailTaskId, text: value })}
                    style={[
                      styles.draftInput,
                      {
                        color: colors.text,
                        backgroundColor: colors.bgRow,
                        borderColor: colors.border,
                        fontSize: fonts.small,
                      },
                    ]}
                  />
                ) : null}
                <View style={styles.actionRow}>
                  {!isTerminal ? (
                    <ActionButton
                      label="保存到本机草稿"
                      size="sm"
                  style={styles.touch}
                      disabled={!onSaveLocalDraft || currentDraftText.trim().length === 0}
                      onPress={() => onSaveLocalDraft?.(task.taskId, currentDraftText)}
                    />
                  ) : null}
                  {localDraft ? (
                    <>
                      <ActionButton
                        label="核验原任务状态"
                        size="sm"
                  style={styles.touch}
                        disabled={!connected || !onReverifyLocalDraft}
                        onPress={() => onReverifyLocalDraft?.(task.taskId)}
                      />
                      <ActionButton
                        label="丢弃草稿"
                        size="sm"
                  style={styles.touch}
                        variant="danger"
                        accessibilityLabel="丢弃本机草稿（需确认）"
                        disabled={!onDiscardLocalDraft}
                        onPress={() => confirmThen(
                          "丢弃本机草稿？",
                          "草稿只保存在这部手机，丢弃后无法恢复。",
                          "丢弃",
                          true,
                          () => {
                            setDraftState({ taskId: detailTaskId, text: "" });
                            onDiscardLocalDraft?.(task.taskId);
                          },
                        )}
                      />
                    </>
                  ) : null}
                </View>
              </Card>
            );
          })() : null}

          {/* 1.3. P5 node-held follow-ups (explicit stage / edit / withdraw / 复核 / confirmed submit only) */}
          {taskQueueSupported !== undefined ? (
            <TaskQueueSection
              detail={detail}
              queue={currentTaskQueueState(tasks)}
              supported={taskQueueSupported}
              submitSupported={taskQueueSubmitSupported === true}
              connected={connected}
              localDraft={localDraft}
              messages={queueMessages ?? []}
              candidates={queueCandidates ?? []}
              onRefreshQueue={onRefreshQueue}
              onStageQueueItem={onStageQueueItem}
              onEditQueueItem={onEditQueueItem}
              onWithdrawQueueItem={onWithdrawQueueItem}
              onReviewQueueItem={onReviewQueueItem}
              onSubmitQueueItem={onSubmitQueueItem}
            />
          ) : null}

          {/* 1.4. P4-D deliverable snapshots (node-held, explicitly imported, read-only) */}
          <TaskFilesSection
            detail={detail}
            files={tasks.files && tasks.files.taskId === task.taskId ? tasks.files : null}
            supported={taskFilesSupported === true}
            connected={connected}
            hostOffline={hostOffline}
            hasWorkbenchReceipt={workbenchReceipt !== null}
            onOpenWorkbench={workbenchReceipt ? () => onOpenWorkbench(workbenchReceipt) : undefined}
            onRefreshFiles={onRefreshFiles}
            onLoadFileExports={onLoadFileExports}
            onSnapshotFile={onSnapshotFile}
            onPreviewFile={onPreviewFile}
            onSaveFile={onSaveFile}
            onToggleFilePin={onToggleFilePin}
            onDeleteFile={onDeleteFile}
          />

          {/* 1.5. Read-only pending interaction hints (sensitive bodies and answers stay strictly on /mobile/v3) */}
          {detail.pendingHints.length > 0 ? (
            <Card style={styles.sectionCard}>
              <Text accessibilityRole="header" style={text(fonts.title, { color: colors.text, weight: "600" })}>
                待处理交互
              </Text>
              <Hint>
                {taskInteractionsSupported === false
                  ? "当前节点未协商交互关联能力；审批详情与答复提交均仅在原工作台通道（/mobile/v3）完成。"
                  : "审批详情、提问原文与答复提交均仅在原工作台通道（/mobile/v3）完成；此处仅展示只读待办提示，Bot 不会代答或代批。"}
              </Hint>
              {detail.pendingHints.map(hint => {
                const presentation = presentPendingHint({
                  hint,
                  hostId: task.target.hostId,
                  hostOnline: task.target.hostOnline,
                  connected,
                  hasWorkbenchReceipt: workbenchReceipt !== null,
                  workbench,
                  now: now ?? Date.now(),
                });
                const kindLabel = hint.kind === "approval" ? "审批" : "提问";
                return (
                  <View key={hint.interactionKey} style={[styles.subCard, { backgroundColor: colors.bgRow, borderColor: colors.border }]}>
                    <View style={styles.cardHeaderRow}>
                      <View style={[styles.badge, { backgroundColor: toneBg(presentation.tone, colors), borderColor: colors.border }]}>
                        <Text style={text(fonts.micro, { color: toneColor(presentation.tone, colors), weight: "600" })}>
                          {kindLabel}
                        </Text>
                      </View>
                      <Text style={text(fonts.tiny, { color: toneColor(presentation.tone, colors), weight: "600" })}>
                        {presentation.label}
                      </Text>
                    </View>
                    <Text style={text(fonts.micro, { color: colors.textSecondary, mono: true })}>
                      interactionKey: {hint.interactionKey.length > 24 ? `${hint.interactionKey.slice(0, 24)}…` : hint.interactionKey} · session: {hint.sessionId}
                    </Text>
                    {hint.expiresAt !== undefined ? (
                      <Text style={text(fonts.micro, { color: colors.textTertiary })}>
                        截止时间：{formatTaskSyncTime(hint.expiresAt)}
                      </Text>
                    ) : null}
                    {presentation.note ? (
                      <Text style={text(fonts.tiny, { color: colors.textSecondary })}>
                        {presentation.note}
                      </Text>
                    ) : null}
                    {workbenchReceipt ? (
                      <View style={styles.inlineRow}>
                        {presentation.actionable ? (
                          <ActionButton
                            label="前往原工作台核对并处理"
                            variant="primary"
                            size="sm"
                            style={styles.touch}
                            disabled={false}
                            accessibilityLabel={`前往 ${workbenchReceipt.hostName} 原工作台核对并处理${kindLabel}`}
                            onPress={() => onOpenWorkbench(workbenchReceipt, { interactionKey: hint.interactionKey })}
                          />
                        ) : (
                          <ActionButton
                            label="查看原会话"
                            size="sm"
                            style={styles.touch}
                            disabled={!connected || hostOffline}
                            accessibilityLabel={
                              !connected
                                ? "当前离线，重连后可查看原会话"
                                : hostOffline
                                  ? "目标电脑离线，待重新上线后可查看原会话"
                                  : `前往 ${workbenchReceipt.hostName} 查看原会话`
                            }
                            onPress={() => onOpenWorkbench(workbenchReceipt)}
                          />
                        )}
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </Card>
          ) : null}

          {/* 2. Command receipts & explicit host status reconciliation */}
          <Card style={styles.sectionCard}>
            <Text accessibilityRole="header" style={text(fonts.title, { color: colors.text, weight: "600" })}>
              命令回执与主机查证
            </Text>
            <Hint accessibilityLiveRegion="polite">{connected
              ? "受理或排队后仍需等待执行结果。任务完成后，工作区可能仍被占用。"
              : "当前仅供查看。切网、解锁或重新打开后，请先刷新并核对原命令，结果不明时请勿重发。"}</Hint>
            {detail.commands.length === 0 ? (
              <Hint>尚无已记录的主机命令回执。</Hint>
            ) : (
              detail.commands.map(cmd => {
                const refusal = describeTaskRefusal(cmd);
                const bindRefusal = describeBindRefusal(cmd);
                const phaseView = refusal
                  ? { label: "未执行", tone: "warn" as const }
                  : bindRefusal ? { label: "创建前已拒绝", tone: "warn" as const } : describeCommandPhase(cmd.phase);
                const cmdGate = canExplicitlyReconcileCommand(task, cmd, {
                  executeSupported: tasks.executeSupported,
                  connected,
                  offlineReadOnly,
                  revoked,
                });
                return (
                  <View key={cmd.commandId} style={[styles.subCard, { backgroundColor: colors.bgRow, borderColor: colors.border }]}>
                    <View style={styles.cardHeaderRow}>
                      <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>
                        {cmd.kind === "bind" ? "绑定会话命令" : "任务消息命令"} · r{cmd.revision}
                      </Text>
                      <Text style={text(fonts.tiny, { color: toneColor(phaseView.tone, colors), weight: "600" })}>
                        {phaseView.label}
                      </Text>
                    </View>
                    <Text style={text(fonts.micro, { color: colors.textSecondary, mono: true })}>
                      commandId: {cmd.commandId.slice(0, 16)}… · requestId: {cmd.requestId.slice(0, 20)}…
                    </Text>
                    <Text style={text(fonts.micro, { color: colors.textTertiary })}>
                      session: {cmd.sessionId ?? "未知"} · turn: {cmd.turnId ?? "未分配"} · sourceSeq: {cmd.sourceSeq ?? "—"}
                    </Text>
                    {refusal ? <Hint>{refusal}</Hint> : null}
                    {bindRefusal ? <Hint>{bindRefusal}</Hint> : null}
                    {cmdGate.allowed ? (
                      <View style={styles.inlineRow}>
                        <ActionButton
                          label={detail.reconciling ? "正在核对主机…" : "核对主机原命令状态"}
                          size="sm"
                          style={styles.touch}
                          disabled={detail.reconciling}
                          onPress={() => onReconcileStatus(task.taskId, cmd.commandId, cmd.requestId)}
                        />
                      </View>
                    ) : cmd.needsVerification && cmdGate.reason ? (
                      <Hint>{cmdGate.reason}</Hint>
                    ) : null}
                  </View>
                );
              })
            )}
            {connected && detail.canReviewConflict && onReviewConflict ? (
              <ActionButton size="sm" style={styles.touch} label="本人复核原命令（只读，保留锁定）"
                onPress={() => onReviewConflict(task.taskId)} />
            ) : null}
            {detail.conflictAudit ? <Hint>{detail.conflictAudit} · 复核只记录结论，原文仍受保护。</Hint> : null}
            {detail.reconcileMessage ? (
              <Text accessibilityLiveRegion="polite" style={text(fonts.tiny, { color: colors.warn })}>
                {detail.reconcileMessage}
              </Text>
            ) : null}
            {!reconcileGate.allowed && reconcileGate.reason && detail.commands.length > 0 ? (
              <Hint>{reconcileGate.reason}</Hint>
            ) : null}
          </Card>

          {/* 3. Original evidence (paginated user context) */}
          <Card style={styles.sectionCard}>
            <Text accessibilityRole="header" style={text(fonts.title, { color: colors.text, weight: "600" })}>
              原文依据（已核验上下文）
            </Text>
            <Hint>
              下方按顺序展示本人已授权的上下文原文与约束。宿主完整对话原文请前往原工作台核对，本页不以摘要冒充原文。
            </Hint>
            {evidence?.loading && evidence.items.length === 0 ? (
              <View style={styles.loadingRow}>
                {!detail.loading && <BusyIndicator size="small" color={colors.textSecondary} />}
                <Text style={text(fonts.tiny, { color: colors.textSecondary })}>正在读取原文依据…</Text>
              </View>
            ) : evidence?.error ? (
              <Text style={text(fonts.small, { color: colors.danger })}>{evidence.error}</Text>
            ) : !evidence || evidence.items.length === 0 ? (
              <Hint>暂无可展示的原文依据。</Hint>
            ) : (
              <View style={{ gap: metrics.space.sm }}>
                {evidence.items.map((msg, index) => {
                  const attr = describeEvidenceMessage(msg, index);
                  return (
                    <View key={msg.messageId} style={[styles.subCard, { backgroundColor: colors.bgRow, borderColor: colors.border }]}>
                      <View style={styles.cardHeaderRow}>
                        <View style={[styles.badge, { backgroundColor: toneBg(attr.tone, colors), borderColor: colors.border }]}>
                          <Text style={text(fonts.micro, { color: toneColor(attr.tone, colors), weight: "600" })}>
                            {attr.badge}
                          </Text>
                        </View>
                        <Text style={text(fonts.micro, { color: colors.textTertiary, flex: 1 })}>
                          {attr.subtitle}
                        </Text>
                      </View>
                      <Text style={text(fonts.small, { color: colors.text })}>{msg.text}</Text>
                      {msg.options?.length ? (
                        <Text style={text(fonts.micro, { color: colors.textSecondary })}>
                          选项：{msg.options.map(opt => `[${opt.id}] ${opt.text}`).join(" / ")}
                        </Text>
                      ) : null}
                      {msg.selectedIds?.length ? (
                        <Text style={text(fonts.micro, { color: colors.online, weight: "600" })}>
                          已选选项：{msg.selectedIds.join(", ")}
                        </Text>
                      ) : null}
                      {msg.selectedItemId ? (
                        <Text style={text(fonts.micro, { color: colors.online, weight: "600" })}>
                          引用条目：{msg.selectedItemId}
                        </Text>
                      ) : null}
                      {msg.deniedActions?.length ? (
                        <Text style={text(fonts.micro, { color: colors.danger, weight: "600" })}>
                          显式限制：禁止 {msg.deniedActions.map(formatTaskActionLabel).join("、")}
                        </Text>
                      ) : null}
                    </View>
                  );
                })}
                {evidence.nextCursor ? (
                  <ActionButton
                    label={evidence.loading ? "正在加载…" : "加载更多原文依据"}
                    size="sm"
                    style={styles.touch}
                    disabled={!connected || evidence.loading}
                    onPress={() => onLoadMoreEvidence(task.taskId)}
                  />
                ) : null}
              </View>
            )}
          </Card>

          {/* 4. Task stream progress events */}
          <Card style={styles.sectionCard}>
            <Text accessibilityRole="header" style={text(fonts.title, { color: colors.text, weight: "600" })}>
              任务进度记录
            </Text>
            {events?.loading && events.events.length === 0 ? (
              <View style={styles.loadingRow}>
                {!detail.loading && <BusyIndicator size="small" color={colors.textSecondary} />}
                <Text style={text(fonts.tiny, { color: colors.textSecondary })}>正在加载进度记录…</Text>
              </View>
            ) : events?.error ? (
              <Text style={text(fonts.small, { color: colors.danger })}>{events.error}</Text>
            ) : !events || events.events.length === 0 ? (
              <Hint>暂无进度记录。</Hint>
            ) : (
              <View style={{ gap: metrics.space.xs }}>
                {events.events.map(ev => (
                  <View key={`${ev.taskId}:${ev.seq}`} style={[styles.eventRow, { borderColor: colors.hairline }]}>
                    <Text style={text(fonts.micro, { color: colors.textTertiary, mono: true })}>
                      #{ev.seq} · {formatTaskSyncTime(ev.recordedAt)} · {ev.source}
                    </Text>
                    <Text style={text(fonts.small, { color: colors.text })}>{ev.summary}</Text>
                    {ev.phase || ev.turnId || ev.sourceSeq !== undefined ? (
                      <Text style={text(fonts.micro, { color: colors.textSecondary })}>
                        {[
                          ev.phase ? describeCommandPhase(ev.phase).label : null,
                          ev.turnId ? `turn=${ev.turnId}` : null,
                          ev.sourceSeq !== undefined ? `sourceSeq=${ev.sourceSeq}` : null,
                        ].filter(Boolean).join(" · ")}
                      </Text>
                    ) : null}
                  </View>
                ))}
                {events.hasMore ? (
                  <ActionButton
                    label={events.loading ? "正在加载…" : "加载更多记录"}
                    size="sm"
                    style={styles.touch}
                    disabled={!connected || events.loading}
                    onPress={() => onLoadMoreEvents(task.taskId)}
                  />
                ) : null}
              </View>
            )}
          </Card>
        </ScrollView>
      </View>
    );
  }

  // List view (任务中心)
  const canBrowseTopics = connected && !!onOpenCoordCenter;
  const firstLoad = tasks.loading && !tasks.items.length;
  const refreshDisabled = !connected || !tasks.supported || tasks.loading;
  const hostFilters = extractTaskHostFilters(tasks.items, tasks.knownHosts, tasks.hostFilter);
  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <TopBar>
        <TopBarBackButton label={`返回 ${botTitle}`} onPress={() => { Keyboard.dismiss(); onClose(); }} />
        <TopBarTitle
          title="任务中心"
          subtitle={tasks.syncedAt ? `${connView.label} · 最近同步 ${formatTaskSyncTime(tasks.syncedAt)}` : connView.label}
          subtitleLive
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tasks.loading && !firstLoad ? "正在刷新任务列表" : "刷新任务列表"}
          accessibilityState={{ busy: tasks.loading && !firstLoad, disabled: refreshDisabled }}
          disabled={refreshDisabled}
          onPress={onRefreshList}
          style={({ pressed }) => [styles.iconBtn, { backgroundColor: pressed ? colors.bgRow : "transparent", opacity: refreshDisabled ? 0.6 : 1 }]}
        >
          {tasks.loading && !firstLoad
            ? <BusyIndicator size="small" color={colors.textSecondary} />
            : <RefreshIcon size={18} color={colors.text} />}
        </Pressable>
      </TopBar>

      <ScrollView style={styles.scroll} contentContainerStyle={[styles.scrollContent, { paddingBottom: metrics.space.xxl + insets.bottom }]}>
        {canBrowseTopics ? <ActionButton label="跨话题跟进" onPress={onOpenCoordCenter} /> : null}
        {dispatchPanel}
        {degradedBanner && !(canBrowseTopics && (tasks.degradedReason === "old_node" || tasks.degradedReason === "no_permission")) ? (
          <Card style={[styles.noticeCard, { borderColor: toneColor(degradedBanner.tone, colors) }]}>
            <Text style={text(fonts.small, { color: toneColor(degradedBanner.tone, colors), weight: "600" })}>
              {degradedBanner.title}
            </Text>
            <Text style={text(fonts.tiny, { color: colors.textSecondary })}>
              {degradedBanner.body}
            </Text>
            {tasks.degradedReason === "offline" ? (
              <View style={styles.inlineRow}>
                <ActionButton label="重连并安全刷新" size="sm"
                  style={styles.touch} onPress={onReconnect} />
              </View>
            ) : null}
          </Card>
        ) : null}

        {tasks.error && !tasks.loading ? (
          <Card style={[styles.noticeCard, { borderColor: colors.danger }]}>
            <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger, weight: "600" })}>
              {tasks.error}
            </Text>
          </Card>
        ) : null}

        {!revoked && tasks.supported ? (
          <View style={{ gap: metrics.space.sm }}>
            {hostFilters.length > 1 || tasks.hostFilter !== null ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
                {hostFilters.map(opt => {
                  const selected = tasks.hostFilter === opt.hostId;
                  return (
                    <Pill
                      key={opt.hostId ?? "all_hosts"}
                      tone={selected ? "active" : "idle"}
                      accessibilityLabel={`按电脑筛选：${opt.label}`}
                      onPress={() => onChangeFilter({ hostId: opt.hostId })}
                    >
                      <LaptopIcon size={14} color={selected ? colors.text : colors.textSecondary} />
                      <Text style={text(fonts.tiny, { color: selected ? colors.text : colors.textSecondary, weight: selected ? "600" : "400" })}>
                        {opt.label}
                      </Text>
                    </Pill>
                  );
                })}
              </ScrollView>
            ) : null}

            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
              {BOT_TASK_STATE_FILTER_OPTIONS.map(opt => {
                const selected = tasks.stateFilter === opt.value;
                return (
                  <Pill
                    key={opt.value}
                    tone={selected ? "active" : "idle"}
                    accessibilityLabel={`按状态筛选：${opt.label}`}
                    onPress={() => onChangeFilter({ state: opt.value })}
                  >
                    <Text style={text(fonts.tiny, { color: selected ? colors.text : colors.textSecondary, weight: selected ? "600" : "400" })}>
                      {opt.label}
                    </Text>
                  </Pill>
                );
              })}
            </ScrollView>
          </View>
        ) : null}

        {revoked ? null : firstLoad ? (
          <View style={styles.loadingRow}>
            <BusyIndicator size="small" color={colors.textSecondary} />
            <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.textSecondary })}>正在加载已关联任务…</Text>
          </View>
        ) : !tasks.items.length && (!tasks.loaded || tasks.error || !tasks.supported) ? null : tasks.items.length === 0 ? (
          <Card style={styles.sectionCard}>
            <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>
              {canBrowseTopics ? "暂无已关联受管任务" : "暂无已关联任务"}
            </Text>
            <Hint>
              这里只显示本人明确关联的受管任务，不会自动收录电脑上的全部会话。返回原话题继续对话不会停止任何任务。
            </Hint>
          </Card>
        ) : (
          <View style={{ gap: metrics.space.md }}>
            {tasks.items.map(item => {
              const stateView = describeBotTaskState(item.state, item.latestCommand);
              const verifyText = describeVerificationReason(item.verificationReason);
              const receipt = buildTaskWorkbenchReceipt(item);
              return (
                <Card key={item.taskId} style={styles.taskCard}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`查看任务 ${item.title}，电脑 ${item.target.hostName || item.target.hostId}，${stateView.label}`}
                    onPress={() => onSelectTask(item.taskId)}
                    style={({ pressed }) => [styles.taskCardBody, { opacity: pressed ? 0.78 : 1 }]}
                  >
                    <View style={styles.cardHeaderRow}>
                      <View style={styles.hostLabelRow}>
                        <LaptopIcon size={15} color={colors.textSecondary} />
                        <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textSecondary, weight: "600", flexShrink: 1 })}>
                          {item.target.hostName || item.target.hostId}
                        </Text>
                        {connected && item.target.hostOnline === false ? (
                          <View style={[styles.badge, { backgroundColor: toneBg("warn", colors), borderColor: colors.warn }]}>
                            <Text style={text(fonts.micro, { color: colors.warn, weight: "600" })}>
                              目标电脑离线
                            </Text>
                          </View>
                        ) : null}
                      </View>
                      <View style={[styles.badge, { backgroundColor: toneBg(stateView.tone, colors), borderColor: colors.border }]}>
                        <Text style={text(fonts.micro, { color: toneColor(stateView.tone, colors), weight: "600" })}>
                          {stateView.label}
                        </Text>
                      </View>
                    </View>

                    <Text style={text(fonts.title, { color: colors.text, weight: "600" })}>
                      {item.title || item.taskId}
                    </Text>

                    {item.summary ? (
                      <Text style={text(fonts.small, { color: colors.textSecondary })}>{item.summary}</Text>
                    ) : null}

                    {item.needsVerification && verifyText ? (
                      <Text style={text(fonts.tiny, { color: colors.warn })}>{verifyText}</Text>
                    ) : null}

                    <View style={styles.cardFooterRow}>
                      <Text style={text(fonts.micro, { color: colors.textTertiary, flex: 1 })}>
                        最近同步 {formatTaskSyncTime(item.syncedAt)} · r{item.revision}
                      </Text>
                      <ChevronRightIcon size={12} color={colors.textTertiary} />
                    </View>
                  </Pressable>

                  <View style={[styles.cardActions, { borderTopColor: colors.hairline }]}>
                    <ActionButton label="详情与原文" size="sm"
                  style={styles.touch} onPress={() => onSelectTask(item.taskId)} />
                    {receipt ? (
                      <ActionButton
                        label="打开工作台"
                        size="sm"
                  style={styles.touch}
                        disabled={!connected || item.target.hostOnline === false}
                        onPress={() => onOpenWorkbench(receipt)}
                      />
                    ) : null}
                  </View>
                </Card>
              );
            })}

            {tasks.nextCursor ? (
              <ActionButton
                label={tasks.loadingMore ? "正在加载…" : "加载更多任务"}
                size="sm"
                style={styles.touch}
                disabled={!connected || tasks.loadingMore}
                onPress={onLoadMoreList}
              />
            ) : null}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

interface TaskQueueSectionProps {
  readonly detail: BotTaskDetailState;
  readonly queue: BotTaskQueueViewState | null;
  readonly supported: boolean;
  readonly submitSupported: boolean;
  readonly connected: boolean;
  readonly localDraft: BotTaskLocalDraft | null;
  readonly messages: readonly BotTaskQueueLocalMessage[];
  readonly candidates: readonly BotTaskQueueCandidate[];
  readonly onRefreshQueue: ((taskId: string) => void) | undefined;
  readonly onStageQueueItem: ((taskId: string, messageId: string) => void) | undefined;
  readonly onEditQueueItem: ((taskId: string, itemId: string, messageId: string) => void) | undefined;
  readonly onWithdrawQueueItem: ((taskId: string, itemId: string) => void) | undefined;
  readonly onReviewQueueItem: ((taskId: string, itemId: string) => void) | undefined;
  readonly onSubmitQueueItem: ((taskId: string, itemId: string) => void) | undefined;
}

/** Native choice list for 编辑 (up to two replacement messages); fails closed without a dialog host. */
function chooseReplacement(candidates: readonly BotTaskQueueCandidate[], onPick: (messageId: string) => void): void {
  const dialog = ReactNative.Alert;
  if (!dialog || typeof dialog.alert !== "function") return;
  dialog.alert(
    "改为哪条消息？",
    candidates.length > 0 ? "只能选择本话题里你自己已发送、尚未用于任务的消息。" : "本话题里没有可用于替换的消息。先在对话里发送新的跟进，再回来编辑。",
    [
      { text: "取消", style: "cancel" },
      ...candidates.slice(0, 2).map(candidate => ({
        text: `改为：${taskQueuePreviewText(candidate.text, 16)}`,
        onPress: () => onPick(candidate.messageId),
      })),
    ],
  );
}

/** 「节点暂存」: node-held follow-ups plus the phone draft row. Never shows node text or paths. */
function TaskQueueSection({
  detail,
  queue,
  supported,
  submitSupported,
  connected,
  localDraft,
  messages,
  candidates,
  onRefreshQueue,
  onStageQueueItem,
  onEditQueueItem,
  onWithdrawQueueItem,
  onReviewQueueItem,
  onSubmitQueueItem,
}: TaskQueueSectionProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const taskId = detail.taskId;
  const task = detail.task;

  if (!supported && !queue) {
    if (!connected) return null;
    return (
      <Card style={styles.sectionCard}>
        <Text accessibilityRole="header" style={text(fonts.title, { color: colors.text, weight: "600" })}>节点暂存</Text>
        <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{TASK_QUEUE_UNSUPPORTED_TEXT}</Text>
      </Card>
    );
  }

  const live = connected && supported;
  const items = queue?.items ?? [];
  const stageOpen = live && queue?.loaded === true && !queue.stale
    && task.state !== "denied" && task.state !== "detached" && task.state !== "expired";
  const stageBusy = queue?.busy.stage !== undefined;
  return (
    <Card style={styles.sectionCard}>
      <View style={styles.cardHeaderRow}>
        <Text accessibilityRole="header" style={text(fonts.title, { color: colors.text, weight: "600" })}>节点暂存</Text>
        {live && onRefreshQueue ? (
          <ActionButton
            label={queue?.loading ? "正在刷新…" : "刷新暂存"}
            size="sm"
            style={styles.touch}
            disabled={queue?.loading === true}
            accessibilityLabel="刷新节点暂存项（只读）"
            onPress={() => onRefreshQueue(taskId)}
          />
        ) : null}
      </View>
      <Hint>{TASK_QUEUE_SECTION_HINT} 暂存后尚未发送，重连时只核对状态。提交前请再次检查原文和目标。</Hint>
      <Text style={text(fonts.micro, { color: colors.textTertiary })}>
        最后同步 {formatTaskSyncTime(queue?.syncedAt ?? null)}
        {!connected ? ` · ${TASK_QUEUE_OFFLINE_TEXT}` : ""}
        {connected && queue?.stale ? " · 已重新连接，以下为之前的读取结果，请复核" : ""}
      </Text>
      {!supported && connected ? (
        <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{TASK_QUEUE_UNSUPPORTED_TEXT}</Text>
      ) : null}
      {queue?.error ? (
        <Text accessibilityLiveRegion="polite" style={text(fonts.tiny, { color: colors.danger, weight: "600" })}>{queue.error}</Text>
      ) : queue?.notice ? (
        <Text accessibilityLiveRegion="polite" style={text(fonts.tiny, { color: colors.online, weight: "600" })}>{queue.notice}</Text>
      ) : null}

      {localDraft ? (
        <View style={[styles.subCard, { backgroundColor: colors.bgRow, borderColor: colors.border }]}>
          <View style={styles.cardHeaderRow}>
            <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>补充说明</Text>
            <View accessibilityLabel={`暂存项状态：${TASK_QUEUE_LOCAL_DRAFT_LABEL}`} style={[styles.badge, { backgroundColor: toneBg("neutral", colors), borderColor: colors.border }]}>
              <Text style={text(fonts.micro, { color: toneColor("neutral", colors), weight: "600" })}>{TASK_QUEUE_LOCAL_DRAFT_LABEL}</Text>
            </View>
          </View>
          <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{TASK_QUEUE_LOCAL_DRAFT_DETAIL}</Text>
        </View>
      ) : null}

      {queue?.loaded && items.length === 0 ? <Hint>节点上没有这项任务的暂存跟进。</Hint> : null}
      {items.map(item => {
        const view = describeTaskQueueItem(item, detail.commands, task.latestCommand);
        const actions = taskQueueItemActions(item, {
          connected,
          supported,
          submitSupported,
          stale: queue?.stale === true,
          reviewed: queue?.reviewed[item.itemId] === true,
        });
        const busy = queue?.busy[item.itemId];
        const unknown = queue?.unknown[item.itemId];
        const ownText = taskQueueLocalText(item.messageId, messages);
        return (
          <View key={item.itemId} style={[styles.subCard, { backgroundColor: colors.bgRow, borderColor: colors.border }]}>
            <View style={styles.cardHeaderRow}>
              <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>第 {item.ordinal} 条跟进</Text>
              <View accessibilityLabel={view.accessibilityLabel} style={[styles.badge, { backgroundColor: toneBg(view.tone, colors), borderColor: toneColor(view.tone, colors) }]}>
                <Text style={text(fonts.micro, { color: toneColor(view.tone, colors), weight: "600" })}>{view.label}</Text>
              </View>
            </View>
            <Text style={text(fonts.small, { color: ownText === null ? colors.textTertiary : colors.text })}>
              {ownText === null ? TASK_QUEUE_TEXT_UNAVAILABLE : ownText}
            </Text>
            {view.reason ? <Text style={text(fonts.tiny, { color: toneColor(view.tone, colors) })}>{view.reason}</Text> : null}
            <Text style={text(fonts.micro, { color: colors.textTertiary })}>
              记录于 {formatTaskSyncTime(item.recordedAt)} · 版本 v{item.queueRevision}
              {!view.terminal ? ` · 保留至 ${formatTaskSyncTime(item.expiresAt)}` : ""}
            </Text>
            {unknown ? (
              <Text style={text(fonts.micro, { color: colors.warn, weight: "600" })}>{unknown === "submit" ? "提交结果未知，只核对原命令" : "上次操作结果未知，再次操作会沿用原操作编号"}</Text>
            ) : null}
            {actions.note ? <Text style={text(fonts.micro, { color: colors.textTertiary })}>{actions.note}</Text> : null}
            {actions.edit || actions.withdraw || actions.submit || actions.review ? (
              <View style={styles.inlineRow}>
                {actions.submit && !!ownText?.trim() && unknown !== "submit" ? (
                  <ActionButton
                    label={busy === "submit" ? "正在提交…" : "提交"}
                    size="sm"
                    variant="primary"
                    style={styles.touch}
                    disabled={busy !== undefined || !onSubmitQueueItem}
                    accessibilityLabel={`提交第 ${item.ordinal} 条跟进到目标电脑（需确认）`}
                    onPress={() => confirmThen(
                      "提交这条跟进？",
                      `将发给 ${task.target.hostName || task.target.hostId} · ${task.target.versionFamily} · ${task.target.sessionId}，不能撤回。`
                        + (items.some(other => other.itemId !== item.itemId && taskQueueItemEditable(other))
                          ? "其余等待中的跟进会因任务上下文变化而只能撤回。" : ""),
                      "确认提交",
                      false,
                      () => onSubmitQueueItem?.(taskId, item.itemId),
                    )}
                  />
                ) : null}
                {actions.review ? (
                  <ActionButton
                    label={busy === "review" ? "正在复核…" : "复核"}
                    size="sm"
                    style={styles.touch}
                    disabled={busy !== undefined || !onReviewQueueItem}
                    accessibilityLabel={`复核第 ${item.ordinal} 条跟进的状态（不会发送）`}
                    onPress={() => onReviewQueueItem?.(taskId, item.itemId)}
                  />
                ) : null}
                {actions.edit && unknown !== "submit" ? (
                  <ActionButton
                    label={busy === "edit" ? "正在保存…" : "编辑"}
                    size="sm"
                    style={styles.touch}
                    disabled={busy !== undefined || !onEditQueueItem}
                    accessibilityLabel={`改用另一条已发送的消息作为第 ${item.ordinal} 条跟进`}
                    onPress={() => chooseReplacement(candidates, messageId => onEditQueueItem?.(taskId, item.itemId, messageId))}
                  />
                ) : null}
                {actions.withdraw && unknown !== "submit" ? (
                  <ActionButton
                    label={busy === "withdraw" ? "正在撤回…" : "撤回"}
                    size="sm"
                    variant="danger"
                    style={styles.touch}
                    disabled={busy !== undefined || !onWithdrawQueueItem}
                    accessibilityLabel={`撤回第 ${item.ordinal} 条跟进（需确认）`}
                    onPress={() => confirmThen(
                      "撤回这条跟进？",
                      "撤回后节点不会再提交这一项；对话里的原消息不受影响。",
                      "撤回",
                      true,
                      () => onWithdrawQueueItem?.(taskId, item.itemId),
                    )}
                  />
                ) : null}
              </View>
            ) : null}
          </View>
        );
      })}

      {stageOpen ? (
        <View style={[styles.subCard, { backgroundColor: colors.bgRow, borderColor: colors.border }]}>
          <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>暂存一条跟进</Text>
          <Text style={text(fonts.tiny, { color: colors.textSecondary })}>
            从本话题里你自己已发送的消息中选择。问题回答、审批回复和已用于其他任务的消息不能暂存。
          </Text>
          {candidates.length === 0 ? (
            <Hint>暂无可暂存的消息。先在对话里发送跟进内容，再回来暂存。</Hint>
          ) : candidates.map(candidate => (
            <View key={candidate.messageId} style={[styles.eventRow, { borderColor: colors.hairline }]}>
              <Text style={text(fonts.small, { color: colors.text })}>{taskQueuePreviewText(candidate.text)}</Text>
              <View style={styles.inlineRow}>
                <ActionButton
                  label={stageBusy ? "正在暂存…" : "暂存这条"}
                  size="sm"
                  style={styles.touch}
                  disabled={stageBusy || !onStageQueueItem}
                  accessibilityLabel="把这条消息暂存到节点，等待复核后再提交"
                  onPress={() => onStageQueueItem?.(taskId, candidate.messageId)}
                />
              </View>
            </View>
          ))}
        </View>
      ) : null}
    </Card>
  );
}

interface TaskFilesSectionProps {
  readonly detail: BotTaskDetailState;
  readonly files: BotTaskFilesViewState | null;
  readonly supported: boolean;
  readonly connected: boolean;
  readonly hostOffline: boolean;
  readonly hasWorkbenchReceipt: boolean;
  readonly onOpenWorkbench: (() => void) | undefined;
  readonly onRefreshFiles: ((taskId: string) => void) | undefined;
  readonly onLoadFileExports: ((taskId: string) => void) | undefined;
  readonly onSnapshotFile: ((taskId: string, exportId: string) => void) | undefined;
  readonly onPreviewFile: ((snapshotId: string) => void) | undefined;
  readonly onSaveFile: ((snapshotId: string) => void) | undefined;
  readonly onToggleFilePin: ((snapshotId: string, pin: boolean) => void) | undefined;
  readonly onDeleteFile: ((snapshotId: string) => void) | undefined;
}

/** 「交付文件」: node-held snapshot cards plus the explicit 「从原会话导入」 list. */
function TaskFilesSection({
  detail,
  files,
  supported,
  connected,
  hostOffline,
  hasWorkbenchReceipt,
  onOpenWorkbench,
  onRefreshFiles,
  onLoadFileExports,
  onSnapshotFile,
  onPreviewFile,
  onSaveFile,
  onToggleFilePin,
  onDeleteFile,
}: TaskFilesSectionProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const taskId = detail.taskId;
  const snapshots: readonly BotTaskFileView[] = detail.files;
  const live = connected && supported;

  if (!supported && snapshots.length === 0) {
    // Offline without cached file cards: nothing verified to show.
    if (!connected) return null;
    // Old node or capability not negotiated: only the existing workbench entry.
    return (
      <Card style={styles.sectionCard}>
        <Text accessibilityRole="header" style={text(fonts.title, { color: colors.text, weight: "600" })}>
          交付文件
        </Text>
        <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{TASK_FILE_UNSUPPORTED_TEXT}</Text>
        {onOpenWorkbench ? (
          <View style={styles.inlineRow}>
            <ActionButton
              label="前往原工作台"
              size="sm"
              style={styles.touch}
              disabled={!connected || hostOffline}
              accessibilityLabel="前往原工作台查看交付文件"
              onPress={onOpenWorkbench}
            />
          </View>
        ) : null}
      </Card>
    );
  }

  const syncedAt = files?.syncedAt ?? detail.syncedAt;
  const exportsState = files?.exports ?? null;
  return (
    <Card style={styles.sectionCard}>
      <View style={styles.cardHeaderRow}>
        <Text accessibilityRole="header" style={text(fonts.title, { color: colors.text, weight: "600" })}>
          交付文件
        </Text>
        {live && onRefreshFiles ? (
          <ActionButton
            label={files?.loading ? "正在刷新…" : "刷新文件"}
            size="sm"
            style={styles.touch}
            disabled={files?.loading === true}
            accessibilityLabel="刷新交付文件快照列表"
            onPress={() => onRefreshFiles(taskId)}
          />
        ) : null}
      </View>
      <Text style={text(fonts.micro, { color: colors.textTertiary })}>
        最后同步 {formatTaskSyncTime(syncedAt)}
        {!connected ? " · 当前离线，仅显示已同步的快照信息" : ""}
      </Text>
      {hostOffline && live ? (
        <Text style={text(fonts.tiny, { color: colors.warn })}>
          {TASK_FILE_HOST_OFFLINE_TEXT}：已就绪的快照保存在 Bot 节点，仍可阅读；暂不能从原会话导入。
        </Text>
      ) : null}
      {!supported && connected ? (
        <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{TASK_FILE_UNSUPPORTED_TEXT}</Text>
      ) : null}
      {files?.error ? (
        <Text accessibilityLiveRegion="polite" style={text(fonts.tiny, { color: colors.danger, weight: "600" })}>
          {files.error}
        </Text>
      ) : files?.notice ? (
        <Text accessibilityLiveRegion="polite" style={text(fonts.tiny, { color: colors.online, weight: "600" })}>
          {files.notice}
        </Text>
      ) : null}

      {snapshots.length === 0 ? (
        <Hint>尚无交付文件快照。需要时可从原会话导入已声明的交付物。</Hint>
      ) : (
        snapshots.map(file => {
          const stateView = describeTaskFileState(file.state);
          const reason = describeTaskFileReason(file.reason);
          const busy = files?.busy[file.snapshotId];
          const localCopy = files?.localCopies[file.snapshotId] === true;
          const gate = taskFileActionGate(file, { connected: live, localCopy, busy: busy !== undefined });
          return (
            <View key={file.snapshotId} style={[styles.fileCard, { backgroundColor: colors.bgRow, borderColor: colors.border }]}>
              <View style={styles.cardHeaderRow}>
                <Text numberOfLines={2} style={text(fonts.small, { color: colors.text, weight: "600", flexShrink: 1 })}>
                  {file.pinned ? "★ " : ""}{file.name}
                </Text>
                <View
                  accessibilityLabel={`快照状态：${stateView.label}`}
                  style={[styles.badge, { backgroundColor: toneBg(stateView.tone, colors), borderColor: toneColor(stateView.tone, colors) }]}
                >
                  <Text style={text(fonts.micro, { color: toneColor(stateView.tone, colors), weight: "600" })}>
                    {stateView.label}
                  </Text>
                </View>
              </View>
              <Text style={text(fonts.micro, { color: colors.textSecondary })}>
                {formatByteSize(file.bytes)}
                {file.mime ? ` · ${file.mime}` : ""}
                {file.pinned ? " · 已收藏" : ""}
                {file.storedAt !== undefined ? ` · 保存于 ${formatTaskSyncTime(file.storedAt)}` : ""}
                {file.expiresAt !== undefined && !file.pinned ? ` · 保留至 ${formatTaskSyncTime(file.expiresAt)}` : ""}
              </Text>
              {reason ? (
                <Text style={text(fonts.tiny, { color: toneColor(stateView.tone, colors) })}>{reason}</Text>
              ) : null}
              {localCopy ? (
                <Text style={text(fonts.micro, { color: colors.online, weight: "600" })}>本机已缓存副本</Text>
              ) : null}
              {gate.reason ? (
                <Text style={text(fonts.micro, { color: colors.textTertiary })}>{gate.reason}</Text>
              ) : null}
              <View style={styles.inlineRow}>
                {stateView.readable ? (
                  <>
                    <ActionButton
                      label={busy === "read" ? "正在读取…" : "预览"}
                      size="sm"
                      style={styles.touch}
                      disabled={!gate.preview || !onPreviewFile}
                      accessibilityLabel={`预览 ${file.name}`}
                      onPress={() => onPreviewFile?.(file.snapshotId)}
                    />
                    <ActionButton
                      label="保存到手机"
                      size="sm"
                      style={styles.touch}
                      disabled={!gate.save || !onSaveFile}
                      accessibilityLabel={`保存 ${file.name} 到手机（独立副本，无法远程收回）`}
                      onPress={() => confirmThen(
                        "保存到手机？",
                        `${TASK_FILE_SAVE_WARNING}。`,
                        "继续保存",
                        false,
                        () => onSaveFile?.(file.snapshotId),
                      )}
                    />
                  </>
                ) : null}
                {live ? (
                  <>
                    <ActionButton
                      label={file.pinned ? "取消收藏" : "收藏"}
                      size="sm"
                      style={styles.touch}
                      disabled={!gate.pin || !onToggleFilePin}
                      accessibilityLabel={file.pinned ? `取消收藏 ${file.name}` : `收藏 ${file.name}`}
                      onPress={() => onToggleFilePin?.(file.snapshotId, !file.pinned)}
                    />
                    <ActionButton
                      label={busy === "delete" ? "正在删除…" : "删除"}
                      size="sm"
                      style={styles.touch}
                      variant="danger"
                      disabled={!gate.remove || !onDeleteFile}
                      accessibilityLabel={`删除快照 ${file.name}（需确认）`}
                      onPress={() => confirmThen(
                        "删除该快照？",
                        "删除后 Bot 节点上的这一版本将不可恢复；已保存到手机的独立副本不受影响。",
                        "删除",
                        true,
                        () => onDeleteFile?.(file.snapshotId),
                      )}
                    />
                  </>
                ) : null}
              </View>
            </View>
          );
        })
      )}

      {supported ? (
        <View style={[styles.subCard, { backgroundColor: colors.bgRow, borderColor: colors.border }]}>
          <View style={styles.cardHeaderRow}>
            <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>从原会话导入</Text>
            <ActionButton
              label={exportsState?.loading ? "正在读取…" : exportsState ? "刷新可导入文件" : "查看可导入文件"}
              size="sm"
              style={styles.touch}
              disabled={!live || hostOffline || !hasWorkbenchReceipt || exportsState?.loading === true || !onLoadFileExports}
              accessibilityLabel={
                !live
                  ? "当前离线，重连后可查看可导入文件"
                  : hostOffline
                    ? `${TASK_FILE_HOST_OFFLINE_TEXT}，暂不能从原会话导入`
                    : "查看原会话已声明、可生成快照的交付物"
              }
              onPress={() => onLoadFileExports?.(taskId)}
            />
          </View>
          {!hasWorkbenchReceipt ? (
            <Text style={text(fonts.tiny, { color: colors.textSecondary })}>任务尚未绑定原会话，暂无可导入的交付物。</Text>
          ) : hostOffline ? (
            <Text style={text(fonts.tiny, { color: colors.warn })}>{TASK_FILE_HOST_OFFLINE_TEXT}</Text>
          ) : null}
          {exportsState?.error ? (
            <Text style={text(fonts.tiny, { color: colors.danger })}>{exportsState.error}</Text>
          ) : null}
          {exportsState && !exportsState.loading && exportsState.items.length === 0 && !exportsState.error ? (
            <Hint>原会话暂无已声明的交付物。</Hint>
          ) : null}
          {exportsState?.items.map(item => {
            const busyKey = `export:${item.exportId}`;
            const snapping = files?.busy[busyKey] === "snapshot";
            return (
              <View key={item.exportId} style={[styles.eventRow, { borderColor: colors.hairline }]}>
                <Text style={text(fonts.small, { color: colors.text })}>
                  {item.name} · {formatByteSize(item.bytes)}
                </Text>
                {item.eligible ? (
                  <View style={styles.inlineRow}>
                    <ActionButton
                      label={snapping ? "正在生成快照…" : item.snapshotId ? "已有快照 · 重新生成" : "生成快照"}
                      size="sm"
                      style={styles.touch}
                      disabled={!live || hostOffline || snapping || !onSnapshotFile}
                      accessibilityLabel={`为 ${item.name} 生成只读快照`}
                      onPress={() => onSnapshotFile?.(taskId, item.exportId)}
                    />
                  </View>
                ) : (
                  <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{describeTaskExportIneligible(item.reason)}</Text>
                )}
              </View>
            );
          })}
          {exportsState?.truncated ? (
            <Text style={text(fonts.micro, { color: colors.textTertiary })}>仅显示部分交付物，更多内容请前往原工作台查看。</Text>
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  iconBtn: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  /** 44dp minimum touch target for compact buttons (docs/app/ui-style.md). */
  touch: { minHeight: 44 },
  fileCard: { padding: metrics.space.md, borderRadius: metrics.radius.card, borderWidth: 1, gap: metrics.space.xs },
  scroll: { flex: 1 },
  scrollContent: { padding: metrics.space.lg, gap: metrics.space.md, paddingBottom: metrics.space.xxl },
  noticeCard: { gap: metrics.space.xs, borderWidth: 1 },
  sectionCard: { gap: metrics.space.sm },
  taskCard: { padding: 0, overflow: "hidden" },
  taskCardBody: { padding: metrics.space.lg, gap: metrics.space.xs, minHeight: 44 },
  cardHeaderRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: metrics.space.xs },
  hostLabelRow: { flexDirection: "row", alignItems: "center", gap: metrics.space.xs, flexShrink: 1 },
  cardFooterRow: { flexDirection: "row", alignItems: "center", gap: metrics.space.xs, marginTop: metrics.space.xs },
  cardActions: { flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm, paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.sm, borderTopWidth: 1 },
  badge: { paddingHorizontal: metrics.space.sm, paddingVertical: 2, borderRadius: metrics.radius.chip, borderWidth: 1 },
  metaGrid: { gap: metrics.space.xs },
  verifyBox: { flexDirection: "row", alignItems: "flex-start", gap: metrics.space.sm, padding: metrics.space.sm, borderRadius: metrics.radius.card, borderWidth: 1 },
  actionRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: metrics.space.sm, marginTop: metrics.space.xs },
  inlineRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: metrics.space.sm, marginTop: metrics.space.xs },
  subCard: { padding: metrics.space.md, borderRadius: metrics.radius.card, borderWidth: 1, gap: metrics.space.xs },
  eventRow: { paddingVertical: metrics.space.sm, borderBottomWidth: 1, gap: 2 },
  filterRow: { flexDirection: "row", alignItems: "center", gap: metrics.space.sm, paddingVertical: 2 },
  loadingRow: { flexDirection: "row", alignItems: "center", gap: metrics.space.sm, paddingVertical: metrics.space.md },
  draftInput: {
    minHeight: 76,
    paddingHorizontal: metrics.space.md,
    paddingVertical: metrics.space.sm,
    borderRadius: metrics.radius.card,
    borderWidth: 1,
    textAlignVertical: "top",
  },
});
