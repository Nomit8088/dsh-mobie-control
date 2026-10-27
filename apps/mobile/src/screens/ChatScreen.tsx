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
import { useEffect, useMemo, useState } from "react";
import { AppState, FlatList, Keyboard, Pressable, StatusBar, Text, TextInput, View } from "react-native";

import type { ChatDeliverableView, ChatItem, ChatToolItem, GoalProgressView, TodoItemView } from "../contracts/chat.ts";
import { buildChatRows, type ChatRowModel } from "../chat/reducer.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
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
import { SessionQueuePanel } from "../ui/codex/SessionQueuePanel.tsx";
import { AttachmentDock, AttachmentTray } from "../ui/codex/AttachmentDock.tsx";
import { CommandPicker } from "../ui/codex/CommandPicker.tsx";
import { CodexComposer } from "../ui/codex/Composer.tsx";
import { useAttachmentDraft } from "../ui/codex/useAttachmentDraft.ts";
import { ChevronLeftIcon } from "../ui/codex/icons.tsx";
import { ActionButton, Badge, text } from "../ui/codex/Primitives.tsx";
import { SessionContextChip, SessionInfoSheet } from "../ui/codex/SessionInfo.tsx";
import { buildSessionInfoRows } from "../ui/codex/session-info.ts";
import { CodexSheet } from "../ui/codex/Sheet.tsx";
import { COMPOSER_CLEARANCE, metrics, SECTION_CARD_GAP, SECTION_CARD_INSET, useCodexColors } from "../ui/codex/tokens.ts";
import { avatarStateFor, type AvatarState } from "../ui/brand/avatar-state.ts";
import { ReplySignature, WhaleAvatar } from "../ui/brand/WhaleAvatar.tsx";
import { PendingCardView } from "../ui/components/PendingCardView.tsx";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";

const TOP_INSET = StatusBar.currentHeight ?? 24;
const BOTTOM_INSET = 12;

/**
 * S11: standing todo/goal progress. Long agent turns otherwise look stuck on a
 * phone; the `todos` projection already carries the checklist, so this is a
 * pure render of host state — it never infers progress from chat events.
 *
 * Rendered as an inset card on the section rail (docs/mobile-ui-chatgpt-style.md
 * §2.1): the chat page stacks title bar / session cards / conversation canvas,
 * and the cards must not dissolve into the message list.
 */
function ProgressStrip({ todos, goal }: { todos: TodoItemView[] | null; goal: GoalProgressView | null }) {
  const colors = useCodexColors();
  const [expanded, setExpanded] = useState(false);
  if (todos === null && goal === null) return null;
  if (todos !== null && todos.length === 0 && goal === null) return null;

  const done = todos?.filter((item) => item.status === "completed").length ?? 0;
  const total = todos?.length ?? 0;
  const active = todos?.find((item) => item.status === "in_progress");
  const headline = goal?.objective ?? active?.content ?? (total > 0 ? `${String(done)}/${String(total)} 已完成` : "目标进行中");

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`任务进度：${headline}，点击${expanded ? "收起" : "展开"}`}
      onPress={() => setExpanded((value) => !value)}
      style={({ pressed }) => ({
        marginHorizontal: SECTION_CARD_INSET,
        marginTop: SECTION_CARD_GAP,
        paddingHorizontal: metrics.space.md,
        paddingVertical: metrics.space.sm,
        borderRadius: metrics.radius.card - 4,
        borderWidth: 1,
        borderColor: pressed ? colors.borderStrong : colors.border,
        backgroundColor: pressed ? colors.bgRow : colors.bgSection,
        gap: 2,
      })}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text style={text(metrics.font.micro, { color: colors.textTertiary })}>
          {total > 0 ? `任务 ${String(done)}/${String(total)}` : "任务"}
        </Text>
        <Text style={text(metrics.font.micro, { color: colors.textSecondary, flex: 1 })} numberOfLines={1}>
          {headline}
        </Text>
      </View>
      {expanded && todos !== null
        ? todos.map((item, index) => (
            <Text
              key={String(index) + item.content}
              style={text(metrics.font.micro, {
                color: item.status === "completed" ? colors.textTertiary : colors.textSecondary,
              })}
            >
              {item.status === "completed" ? "✓" : item.status === "in_progress" ? "▶" : "○"} {item.content}
            </Text>
          ))
        : null}
    </Pressable>
  );
}

export function ChatScreen() {
  const colors = useCodexColors();

  const phase = useAppStore((state) => state.phase);
  const activeSessionId = useAppStore((state) => state.activeSessionId);
  const title = useAppStore((state) => state.activeSessionTitle);
  const chat = useAppStore((state) => state.chat);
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

  const [command, setCommand] = useState("");
  const [commandSheetOpen, setCommandSheetOpen] = useState(false);
  const loadSessionPalette = useAppStore((state) => state.loadSessionPalette);
  const executeSessionCommand = useAppStore((state) => state.executeSessionCommand);
  const [composerHeight, setComposerHeight] = useState(COMPOSER_CLEARANCE);
  const refreshSessionMetrics = useAppStore((state) => state.refreshSessionMetrics);
  const refreshSessionSettings = useAppStore((state) => state.refreshSessionSettings);
  const currentHostId = useAppStore((state) => state.currentHostId);
  const workspaces = useAppStore((state) => state.workspaces);
  const sessionWorkspaceId = useAppStore((state) => state.sessions.find((item) => item.sessionId === state.activeSessionId)?.workspaceId);
  const rawWorkspaceLabel = workspaces?.items.find((item) => item.workspaceId === sessionWorkspaceId)?.title;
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

  // A chat screen is only reachable through a live subscription. `chat` is
  // briefly null while a resync/reconnect rebuilds the window, so the guard is
  // deliberately keyed on the *session* being released (which only
  // closeSession/host switch do), never on transient empty data.
  const sessionReleased = activeSessionId === null;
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
  // Staged attachment ids are host-scoped (protocol §5.10): switching computers
  // must never carry a draft (and its uploadId) to the new host.
  useEffect(() => {
    draft.clear();
    draft.close();
  }, [currentHostId]);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [infoOpen, setInfoOpen] = useState(false);
  const [selectedTool, setSelectedTool] = useState<ChatToolItem | null>(null);
  const [selectedReasoning, setSelectedReasoning] = useState<string | null>(null);
  const [steerSheetOpen, setSteerSheetOpen] = useState(false);
  // Keep expansion outside virtualized rows and scope it to the host/session.
  const [expandedRows, setExpandedRows] = useState<Set<string>>(() => new Set());
  const expansionScope = `${currentHostId ?? ""}:${activeSessionId ?? ""}:`;
  function toggleRow(key: string): void {
    const scopedKey = expansionScope + key;
    setExpandedRows((previous) => {
      const next = new Set(previous);
      if (next.has(scopedKey)) next.delete(scopedKey);
      else next.add(scopedKey);
      return next;
    });
  }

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

  // Build inverted chat rows (streaming -> pending -> items in reverse)
  const rows = useMemo(() => buildChatRows(chat, activePending), [chat, activePending]);

  const isGenerating = chat?.streaming !== undefined;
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
    leaveChat();
  }

  async function handleSend(mode: "queue" | "steer" = "queue"): Promise<void> {
    const trimmed = command.trim();
    const attachments = draft.effectiveAttachments;
    // Attachments-only is a valid prompt; duplicate-ignore only a fully empty send.
    if (trimmed.length === 0 && attachments.length === 0) return;
    if (phase.kind !== "ready") {
      showToast("电脑未连接，无法发送", "warn");
      return;
    }

    const ok = await sendChatMessage(trimmed, mode, attachments);
    if (ok) {
      setCommand("");
      draft.clear();
      draft.close();
      setSteerSheetOpen(false);
      showToast(mode === "steer" ? "已打断并发送指令" : "指令已发送", "success");
    } else {
      // Keep text + drafts: the store already reports why, and the user may retry.
      showToast("发送失败，请重试", "error");
    }
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: TOP_INSET }}>
      {/*
        Title bar: its own surface tone (colors.bgHeader) so the three stacked
        layers of this page stay readable — title bar / session cards /
        conversation canvas (docs/mobile-ui-chatgpt-style.md §2.1).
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

        <View style={{ flex: 1, gap: 1 }}>
          <Text style={text(metrics.font.header, { weight: "600", color: colors.text })} numberOfLines={1}>
            {title ?? "会话"}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            {/* The avatar doubles as the live agent indicator for this session. */}
            <WhaleAvatar state={avatarState} size={18} variant="disc" />
            <Text style={text(metrics.font.micro, { color: colors.textTertiary })} numberOfLines={1}>
              {avatarState.label} · {phaseLabel(phase)}
            </Text>
            {isGenerating ? <Badge label="生成中…" tone="running" /> : null}
          </View>
        </View>

        {/*
          Replaces the old refresh ring and "⋯": both were unclear on a phone and
          their targets live elsewhere (history paging is in the list footer,
          renaming is in the sheet). This states steps / speed / context and
          opens the detail sheet.
        */}
        <SessionContextChip
          info={sessionInfo}
          onPress={() => {
            Keyboard.dismiss();
            setInfoOpen(true);
          }}
        />
      </View>

      {/*
        Session card rail. Cards sit on colors.bgSection with a hairline border
        and their own inset, so they read as cards instead of dissolving into
        the chat canvas.
      */}
      <ProgressStrip todos={chat?.todos ?? null} goal={chat?.goal ?? null} />
      <SessionActivityPanel key={`activity:${currentHostId}:${activeSessionId}`} />
      {/*
        Pending inbox queue (protocol §5.13): shows what is queued while a turn is
        running, so "sent while busy" is visibly pending instead of silently lost.
        Keyed by session so its sheet never leaks a row across sessions; the data
        itself is authoritative (`inbox` projection), never local guesswork.
      */}
      <SessionQueuePanel key={`queue:${currentHostId}:${activeSessionId}`} />

      <KeyboardViewport>
        <FlatList<ChatRowModel<PendingCard>>
          inverted
          data={rows}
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
            if (hasMore && !loadingHistory) void loadOlderHistory();
          }}
          ListEmptyComponent={
            <View style={{ paddingVertical: metrics.space.xxl, alignItems: "center" }}>
              <Text style={text(metrics.font.small, { color: colors.textTertiary, textAlign: "center" })}>
                还没有消息。在下方输入框发送指令开始。
              </Text>
            </View>
          }
          ListFooterComponent={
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
              return <ToolCallGroup items={row.items} expanded={expandedRows.has(expansionScope + row.key)} onToggle={() => toggleRow(row.key)} onOpenTool={setSelectedTool} />;
            }
            if (row.item.kind === "notice" && row.item.compaction !== undefined) {
              return <CompactionNotice content={row.item.text} stats={row.item.compaction} truncated={row.item.truncated} expanded={expandedRows.has(expansionScope + row.key)} onToggle={() => toggleRow(row.key)} />;
            }

            return (
              <ChatItemView
                item={row.item}
                onOpenTool={setSelectedTool}
                deliverableEnabled={fileCapability}
                onOpenDeliverable={(file) => {
                  if (activeSessionId === null) return;
                  navigate({ name: "file_preview", sessionId: activeSessionId, seq: file.seq, index: file.index, title: file.name });
                }}
                avatarState={avatarState}
              />
            );
          }}
        />

        {/* Floating Composer */}
        <CodexComposer
          value={command}
          onChange={setCommand}
          onSend={() => void handleSend("queue")}
          onPlus={() => {
            // Offline and "host lacks attachment support" are different answers.
            if (phase.kind !== "ready") {
              showToast("电脑未连接，无法添加附件", "warn");
              return;
            }
            draft.toggle();
            // DeepSeek keeps the input above the sheet; dismissing the keyboard
            // leaves room for the cards instead of hiding them behind it.
            if (!draft.open) Keyboard.dismiss();
          }}
          onMic={() => void handleSend("steer")}
          onSendLongPress={() => setSteerSheetOpen(true)}
          placeholder={isGenerating ? "追加指令（排队执行）…" : "发送消息…"}
          sending={sending}
          disabled={phase.kind !== "ready"}
          plusExpanded={draft.open}
          attachmentPanel={
            <AttachmentDock
              busy={draft.busy}
              onPick={(source) => void draft.pick(source)}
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
              onRemove={draft.remove}
            />
          }
          hasAttachments={draft.attachments.length > 0}
          canSend={command.trim().length > 0 || draft.attachments.length > 0}
          attachmentsBusy={draft.busy}
          accessory={draft.open ? undefined : <DshSessionConfig mode="session" />}
          onHeightChange={setComposerHeight}
          bottomInset={BOTTOM_INSET}
        />
      </KeyboardViewport>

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
          setCommand((current) => skillInvocationDraft(current, name));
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
        subtitle="选择如何投递这条指令"
        bottomInset={BOTTOM_INSET}
        scroll={false}
      >
        <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
          <View style={{ gap: 4 }}>
            <Text style={text(metrics.font.body, { weight: "600", color: colors.text })}>
              打断并引导 (Steer)
            </Text>
            <Text style={text(metrics.font.small, { color: colors.textSecondary })}>
              立即打断电脑端当前正在执行的回合，优先处理你刚才输入的内容。
            </Text>
          </View>
          <ActionButton
            label="立即打断并发送"
            variant="primary"
            disabled={command.trim().length === 0 && draft.attachments.length === 0}
            onPress={() => void handleSend("steer")}
          />
          <ActionButton
            label="取消"
            variant="secondary"
            onPress={() => setSteerSheetOpen(false)}
          />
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
  onOpenTool,
  onOpenDeliverable,
  deliverableEnabled,
  avatarState,
}: {
  item: ChatItem;
  onOpenTool: (tool: ChatToolItem) => void;
  /** Opens the deliverable preview route; absent capability greys the cards out. */
  onOpenDeliverable: (file: ChatDeliverableView) => void;
  deliverableEnabled: boolean;
  /** Live agent state, shown as the reply's signature. */
  avatarState: AvatarState;
}) {
  const colors = useCodexColors();
  switch (item.kind) {
    case "user":
      return <UserBubble text={item.text} time={item.time} truncated={item.truncated} attachments={item.attachments} />;
    case "assistant":
      return (
        <AssistantBubble
          text={item.text}
          time={item.time}
          truncated={item.truncated}
          signature={avatarState}
        />
      );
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
