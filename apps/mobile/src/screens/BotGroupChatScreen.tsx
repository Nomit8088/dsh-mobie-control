import { useTheme } from "../theme/ThemeProvider.tsx";
import { ChatReveal, useLiveEdge } from "../ui/codex/ChatEffects.tsx";
import { BusyIndicator, PulseView, useHaptics } from "../ui/codex/Motion.tsx";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentRef, type ReactNode } from "react";
import { AppState, FlatList, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import {
  BOT_GROUP_MAX_TEXT, BotError, isBotChatImageMimeType,
  type BotDshDispatchReceipt, type BotGroupBotView, type BotGroupMessage, type BotMemoryChangeEvent, type BotSharedGroupMember,
} from "@dsh-mobile/protocol";
import { getNativeModule } from "../../modules/dsh-mobile-native/index.ts";
import type { SpeechSession } from "../contracts/speech.ts";
import { createNativeSpeechInput } from "../speech/native.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { botDshApprovalTarget, isBotDshTool } from "../store/bot-dsh-view.ts";
import {
  canCancelGroupChain, canUndoGroupMemoryEvent, groupErrorMessage, type ActiveBotGroup, type BotGroupStore, type BotGroupTarget, type GroupToolActivity,
} from "../store/bot-group-store.ts";
import { AttachmentDock } from "../ui/codex/AttachmentDock.tsx";
import { DictationBar, dictationErrorMessage } from "../ui/codex/DictationBar.tsx";
import type { PlatformAccountClient } from "../agent/platform-account.ts";
import {
  activeMentionQuery, duplicateMentionNames, filterMentionCandidates, insertMentionAtWithBindings,
  insertMentionWithBindings, mentionResolutionError, resolveMentionTargets, shiftMentionBindings,
  type MentionBinding, type MentionCandidate,
} from "../chat/group-mentions.ts";
import { senderRunEdges, type MessageRunEdges } from "../chat/message-runs.ts";
import { BUBBLE_AVATAR_SIZE, BUBBLE_INDENT, ChatBubbleRow, PeerBubbleFrame } from "../ui/codex/ChatBubbles.tsx";
import { UserAvatar, useAccountAvatar } from "../ui/codex/UserAvatar.tsx";
import { BotAvatar } from "../ui/codex/BotAvatar.tsx";
import { BotConfirmationCard } from "../ui/codex/BotConfirmationCard.tsx";
import { GroupAvatarStack } from "../ui/codex/BotGroupHomeSection.tsx";
import { BotMemoryCapsule } from "../ui/codex/BotMemoryCapsule.tsx";
import { BotReplySources } from "../ui/codex/BotReplySources.tsx";
import { BotToolCallGroup } from "../ui/codex/BotToolCallGroup.tsx";
import { ManagementIconButton } from "../ui/codex/ManagementPage.tsx";
import { MarkdownBlock } from "../ui/codex/MarkdownBlock.tsx";
import { ActionButton, Hint, text } from "../ui/codex/Primitives.tsx";
import { CodexSheet, SheetRow } from "../ui/codex/Sheet.tsx";
import { ArrowUpIcon, ChevronDownIcon, ChevronRightIcon, FileIcon, GalleryIcon, GearIcon, LaptopIcon, MicIcon, PlusIcon, ReceiptIcon, StopIcon } from "../ui/codex/icons.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { GROUP_ATTACHMENT_LABELS, useGroupAttachments } from "./useGroupAttachments.ts";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { screenEdges, useScreenInsets } from "../ui/hooks/useScreenInsets.ts";
import { TopBar, TopBarBackButton, TopBarTitle } from "../ui/codex/TopBar.tsx";

const NO_MEMBERS: readonly BotGroupBotView[] = [];
const NO_MESSAGES: readonly BotGroupMessage[] = [];

interface Props {
  readonly groupController: BotGroupStore;
  readonly target: BotGroupTarget;
  readonly onBack: () => void;
  readonly onSettings: () => void;
  readonly onOpenDshReceipt: (receipt: BotDshDispatchReceipt) => void;
}

export function BotGroupChatScreen(props: Props) {
  const { groupController, target } = props;
  const { active: state, scope } = useSyncExternalStore(groupController.subscribe, groupController.getSnapshot);
  const active = state?.nodeId === target.nodeId && state.groupId === target.groupId && state.shared === target.shared ? state : null;
  const key = JSON.stringify([scope, target.nodeId, target.groupId, target.shared, target.shared ? active?.contentGeneration : null]);
  return <GroupChat key={key} {...props} active={active} />;
}

function GroupChat({ groupController, target, onBack, onSettings, onOpenDshReceipt, active }: Props & { active: ActiveBotGroup | null }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const showToast = useAppStore(state => state.showToast);
  const platformAccount = useAppStore(state => state.deps.platformAccount);
  const [draft, setDraft] = useState("");
  const [mentionBindings, setMentionBindings] = useState<readonly MentionBinding[]>([]);
  const [attachmentSheet, setAttachmentSheet] = useState(false);
  const [cursor, setCursor] = useState(0);
  const [pendingSelection, setPendingSelection] = useState<{ start: number; end: number } | undefined>(undefined);
  const [localError, setLocalError] = useState<string | null>(null);
  const [away, setAway] = useState(false);
  const draftRevision = useRef(0);
  const sending = useRef(false);
  const { reduceMotion } = useTheme();
  const haptic = useHaptics();
  const [focus, setFocus] = useState({ id: "", pulse: 0 });
  const [focused, setFocused] = useState(false);
  const layout = useRef({ content: 0, footer: 0, card: 0 });
  const followsLatest = useRef(true);
  const timeline = useRef<FlatList<BotGroupMessage>>(null);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const online = active?.state === "online";
  const members = active?.summary?.members ?? active?.sharedView?.bots ?? NO_MEMBERS;
  const available = useMemo(() => members.filter(member => member.status === "active" && member.ready), [members]);
  const duplicateNames = useMemo(() => duplicateMentionNames(members), [members]);
  const memberLabel = (name: string, id: string) => duplicateNames.has(name) ? `${name} · 尾号 ${id.slice(-4)}` : name;
  // Selections from the candidate picker or avatar long-press carry stable `botId` bindings alongside `@Name`.
  const mentionResolution = useMemo(() => resolveMentionTargets(draft, mentionBindings, available, members),
    [draft, mentionBindings, available, members]);
  const selected = mentionResolution.botIds;
  const mentionIssueError = mentionResolutionError(mentionResolution);
  const mentionQuery = online && available.length ? activeMentionQuery(draft, cursor) : null;
  const mentionMatches = mentionQuery ? filterMentionCandidates(available, mentionQuery.query) : [];
  const mentionNames: readonly MentionCandidate[] = useMemo(() => members.map(({ botId, displayName }) => ({ botId, displayName })), [members]);
  const selfAccountId = active?.accountId ?? platformAccount?.getAuthorizedSession()?.accountId;
  const profile = useSyncExternalStore(platformAccount?.subscribeAccountProfile ?? noSubscribe,
    () => platformAccount?.getAccountProfile() ?? null);
  const selfName = profile?.displayName ?? "我";
  const selfAvatar = useAccountAvatar(platformAccount, selfAccountId);
  const selfAvatarKey = selfAvatar === undefined ? "?" : selfAvatar === null ? "-"
    : selfAvatar.kind === "preset" ? selfAvatar.preset : `${selfAvatar.dataUri.length}:${selfAvatar.dataUri.slice(-16)}`;
  const turn = active?.chain?.activeTurn;
  const nextBotId = active?.chain?.queuedBotIds.find(id => id !== turn?.speakerBotId);
  const nextBot = nextBotId ? members.find(member => member.botId === nextBotId) : undefined;
  const plainChat = target.shared && active?.summary?.group.routingMode === "mention_only" && selected.length === 0;
  const busy = Boolean(active?.pending || (active?.chain && !plainChat));
  const personal = !target.shared;
  const notify = useCallback((message: string, tone: "warn" | "error") => showToast(message, tone), [showToast]);
  const files = useGroupAttachments({ groupController, target, policy: online && personal ? active.attachmentPolicy ?? null : null, notify });
  const imageFormats = active?.attachmentPolicy?.mimeTypes.filter(isBotChatImageMimeType) ?? [];
  const showDsh = groupController.canShowDshActivity(target);
  const pluginClipboard = useAppStore(state => state.deps.pluginClipboard);
  const copyText = pluginClipboard && pluginClipboard.available !== false ? async (value: string) => {
    try {
      await pluginClipboard.copy(value, Date.now() + 3_000);
      showToast("已复制到剪贴板", "success");
      return true;
    } catch {
      showToast("复制失败", "warn");
      return false;
    }
  } : undefined;
  // IM runs per sender; the live reply is appended so it continues its speaker's run.
  const messages = useMemo(() => active?.messages.filter(message => {
    if (message.senderKind !== "bot" || message.text.trim()) return true;
    const metadata = message.metadata;
    return Boolean(metadata?.sources?.length ||
      metadata?.dshDispatches?.some(receipt => groupController.dshReceiptContext(target, receipt)) || metadata?.memoryEvents?.length);
  }) ?? NO_MESSAGES, [active?.messages, active?.dshAccess, groupController, target, online]);
  const latest = messages.at(-1)?.messageId;
  const edge = useLiveEdge({ scope: `${target.nodeId}:${target.groupId}:${target.shared}`, ready: online && !active?.loadingHistory,
    latest, streaming: !!turn }, away, `${latest}:${turn?.text.length ?? 0}`);
  const visibleConfirmations = target.shared ? [] : turn?.confirmations.filter(card => !isBotDshTool(card.toolName)
    || groupController.canShowDshActivity(target, botDshApprovalTarget(card)?.hostId ?? "")) ?? [];
  const confirmations = visibleConfirmations.length;
  const runKeys = [...messages.map(message => {
    if (message.senderKind === "system") return null;
    if (message.senderKind === "bot" && !message.text.trim()) return undefined;
    return `${message.senderKind}:${message.senderId}`;
  }), turn ? `bot:${turn.speakerBotId}` : undefined];

  const composerState = useRef({ draft, cursor, bindings: mentionBindings });
  composerState.current = { draft, cursor, bindings: mentionBindings };
  const updateDraft = useCallback((value: string) => {
    ++draftRevision.current;
    const nextBindings = shiftMentionBindings(composerState.current.draft, value, composerState.current.bindings);
    composerState.current = { ...composerState.current, draft: value, bindings: nextBindings };
    setDraft(value);
    setMentionBindings(nextBindings);
    setLocalError(null);
  }, []);
  const [speech, setSpeech] = useState<SpeechSession>();
  useLayoutEffect(() => {
    if (!online) { setSpeech(undefined); return; }
    const session = createNativeSpeechInput(getNativeModule()).createSession({
      foreground: AppState.currentState === "active",
      readDraft: () => {
        const { active: group, scope } = groupController.getSnapshot();
        if (sending.current || !group || group.state !== "online" || group.retired || group.nodeId !== target.nodeId
          || group.groupId !== target.groupId || group.shared !== target.shared || group.contentGeneration !== active.contentGeneration) return null;
        return { scope: JSON.stringify([scope, group.accountId, group.nodeId, group.groupId, group.shared, group.contentGeneration, group.chain?.chainId]),
          revision: draftRevision.current, text: composerState.current.draft };
      },
      applyDraft: value => {
        if (value.length > BOT_GROUP_MAX_TEXT) { showToast(dictationErrorMessage("too_long"), "warn"); return; }
        updateDraft(value);
        setCursor(value.length);
        setPendingSelection({ start: value.length, end: value.length });
      },
    });
    const subscription = AppState.addEventListener("change", state => session.setForeground(state === "active"));
    const unsubscribe = groupController.subscribe(() => session.sync());
    setSpeech(session);
    void session.refresh();
    return () => { unsubscribe(); subscription.remove(); session.dispose(); };
  }, [online, groupController, active?.contentGeneration, target.nodeId, target.groupId, target.shared, updateDraft, showToast]);
  const speechState = useSyncExternalStore(speech?.subscribe ?? noSubscribe, () => speech?.getSnapshot());
  useLayoutEffect(() => { speech?.sync(); }, [speech, draft]);
  useEffect(() => {
    if (speechState?.error) showToast(dictationErrorMessage(speechState.error), "warn");
  }, [speechState?.error, showToast]);
  const speaking = !!speechState && speechState.phase !== "idle";
  const canSend = online && !busy && !files.uploading && !files.hasFailed && !speaking && Boolean(draft.trim() || files.refs.length);
  const pickMention = (bot: BotGroupBotView) => {
    if (!mentionQuery) return;
    ++draftRevision.current;
    const next = insertMentionWithBindings(composerState.current.draft, composerState.current.bindings, mentionQuery, composerState.current.cursor, bot);
    composerState.current = { draft: next.draft, cursor: next.cursor, bindings: next.bindings };
    setDraft(next.draft);
    setCursor(next.cursor);
    setMentionBindings(next.bindings);
    setLocalError(null);
    setPendingSelection({ start: next.cursor, end: next.cursor });
  };
  // Long-press a Bot avatar to @ it, like a messenger. Only Bots that can reply now are offered.
  // FlatList keeps rendered rows until extraData changes, so the handler reads the draft from a ref.
  const mentionBot = (botId: string) => {
    const bot = online ? available.find(member => member.botId === botId) : undefined;
    if (!bot) return undefined;
    return () => {
      ++draftRevision.current;
      const next = insertMentionAtWithBindings(composerState.current.draft, composerState.current.bindings, composerState.current.cursor, bot);
      composerState.current = { draft: next.draft, cursor: next.cursor, bindings: next.bindings };
      setDraft(next.draft);
      setCursor(next.cursor);
      setMentionBindings(next.bindings);
      setLocalError(null);
      setPendingSelection({ start: next.cursor, end: next.cursor });
      input.current?.focus();
    };
  };
  const scrollLatest = () => {
    followsLatest.current = true;
    setAway(false);
    timeline.current?.scrollToEnd({ animated: false });
  };
  const locateLatest = () => {
    haptic("selection");
    if (!confirmations) { scrollLatest(); return; }
    Keyboard.dismiss();
    const { content, footer, card } = layout.current;
    timeline.current?.scrollToOffset({ offset: Math.max(0, content - footer + card - 24), animated: !reduceMotion });
    const id = visibleConfirmations[0]?.confirmId;
    if (id) setFocus(previous => ({ id, pulse: previous.pulse + 1 }));
  };
  const send = async () => {
    if (!canSend || sending.current || (speech && speech.getSnapshot().phase !== "idle")) return;
    if (mentionIssueError) {
      setLocalError(mentionIssueError);
      return;
    }
    sending.current = true;
    haptic("light");
    const revision = draftRevision.current;
    setLocalError(null);
    const refs = files.refs;
    try {
      if (await groupController.send(target, draft.trim(), selected, refs)) {
        files.consume(refs);
        if (revision === draftRevision.current) {
          composerState.current = { draft: "", cursor: 0, bindings: [] };
          setDraft("");
          setCursor(0);
          setMentionBindings([]);
        }
        scrollLatest();
      }
    } catch (error) {
      if (error instanceof BotError && error.code === "attachment/expired") files.expire();
      setLocalError(groupErrorMessage(error));
    } finally { sending.current = false; }
  };

  const terminal = active?.state === "unavailable";
  const status = terminal ? "无法访问" : online ? confirmations ? `待你确认 ${confirmations} 项` : active.chain ? "正在回复"
    : active.sharedView ? `${active.sharedView.members.length} 位成员 · ${available.length} 位可用 Bot` : `已连接 · ${available.length} 位可用 Bot`
    : active?.state === "offline" ? "连接中断" : "连接中…";
  const error = active?.error ?? localError ?? mentionIssueError;

  return <View style={{ flex: 1, backgroundColor: colors.bg, ...screenEdges(insets) }}>
    <TopBar>
      <TopBarBackButton onPress={() => { speech?.cancel(); onBack(); }} />
      <GroupAvatarStack members={members} size={24} />
      <TopBarTitle title={active?.sharedView?.title ?? active?.summary?.group.title ?? (target.shared ? "协作群" : "个人群")}
        subtitle={status} subtitleLive />
      <ManagementIconButton label="群聊设置" disabled={target.shared ? !active?.sharedView : !online} onPress={() => { speech?.cancel(); Keyboard.dismiss(); onSettings(); }}>
        <GearIcon size={21} color={colors.text} />
      </ManagementIconButton>
    </TopBar>
    <KeyboardViewport>
      {target.shared ? <View style={[styles.notice, { backgroundColor: colors.bgRow }]}>
        <Hint style={{ flex: 1 }}>多人共享群 · 仅使用群共享记忆与公共能力，不读取任何人的私人记忆与已连应用</Hint>
      </View> : null}
      {error || (active?.state === "offline" && !error) ? <View style={[styles.notice, { backgroundColor: colors.bgRow }]}>
        <Hint accessibilityLiveRegion="polite" style={{ flex: 1 }}>{error ?? (target.shared ? "重新验证访问权限后将读取群聊记录。" : "当前显示本机记录。")}</Hint>
        {active?.state === "offline" ? <ActionButton label="重连" size="sm" onPress={() => groupController.reconnect()} /> : null}
      </View> : null}
      {active?.pending?.status === "unknown" ? <View style={[styles.notice, styles.wrap, { backgroundColor: colors.bgRow }]}>
        <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.warn, flexBasis: "100%" })}>上一条消息结果待确认，请核对聊天记录。</Text>
        <ActionButton label="核对消息" size="sm" onPress={() => groupController.reconnect()} />
        {online ? <ActionButton label="已核对" size="sm" onPress={() => groupController.acknowledgeUnknown(target)} /> : null}
      </View> : null}
      <FlatList ref={timeline} data={messages} keyExtractor={item => item.messageId}
        keyboardShouldPersistTaps="handled" contentContainerStyle={styles.timeline}
        extraData={`${online}:${available.map(bot => `${bot.botId}:${bot.displayName}`).join(",")}:${selfName}:${selfAvatarKey}:${mentionNames.length}:${active?.anchorBot?.botId ?? ""}:${active?.memoryEnabled === true}:${active?.undoneMemoryEventIds?.length ?? 0}`}
        maintainVisibleContentPosition={{ minIndexForVisible: 1 }}
        onScroll={event => {
          const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
          const atLatest = contentSize.height - contentOffset.y - layoutMeasurement.height < 95;
          followsLatest.current = atLatest;
          setAway(!atLatest);
        }} scrollEventThrottle={100}
        onLayout={() => { if (followsLatest.current) timeline.current?.scrollToEnd({ animated: false }); }}
        onContentSizeChange={(_, height) => { layout.current.content = height; if (followsLatest.current) timeline.current?.scrollToEnd({ animated: false }); }}
        ListHeaderComponent={active?.nextCursor ? <ActionButton label={active.loadingHistory ? "正在读取…" : "加载更早消息"}
          disabled={active.loadingHistory || !online} size="sm" style={{ alignSelf: "center" }}
          onPress={() => { followsLatest.current = false; void groupController.loadOlder(target); }} /> : undefined}
        ListEmptyComponent={!turn && !terminal ? <View style={styles.empty}>
          {active?.state === "connecting" ? <BusyIndicator color={colors.textSecondary} /> : <>
            <GroupAvatarStack members={members} size={42} />
            <Hint>{online ? available.length ? "发一条消息开始群聊。输入 @ 可以指定 Bot 回复。" : "发一条消息开始群聊。" : "暂无可显示的群聊记录。"}</Hint>
          </>}
        </View> : undefined}
        renderItem={({ item, index }) => <ChatReveal enter={edge.fresh === item.messageId}><GroupMessage item={item} online={online} memberNames={members}
          runEdges={senderRunEdges(runKeys, index, false)} onCopyText={copyText} mentionNames={mentionNames}
          onMentionBot={item.senderKind === "bot" ? mentionBot(item.senderId) : undefined}
          botLabel={memberLabel(item.senderName, item.senderId)}
          platformAccount={platformAccount} self={{ name: selfName, avatar: <UserAvatar avatar={selfAvatar} name={selfName} size={BUBBLE_AVATAR_SIZE} /> }}
          accounts={active?.sharedView?.members} accountId={selfAccountId} canOpenReceipt={receipt => Boolean(groupController.dshReceiptContext(target, receipt))} onOpenReceipt={onOpenDshReceipt}
          onLinkError={() => showToast("无法打开来源链接", "warn")}
          memory={personal && active ? <GroupMemoryEvents group={active} message={item}
            onInspect={message => showToast(message, "warn")}
            onUndo={async event => {
              if (event.action !== "created" && !event.previousContent) {
                showToast("缺少变更前的内容，请在该 Bot 的对话中手动编辑记忆。", "warn");
                return;
              }
              try {
                await groupController.undoMemoryEvent(target, item.messageId, event.eventId);
                showToast("已撤销记忆变更", "success");
              } catch (reason) { showToast(groupErrorMessage(reason), "error"); }
            }} /> : null} /></ChatReveal>}
        ListFooterComponent={<View onLayout={({ nativeEvent }) => { layout.current.footer = nativeEvent.layout.height; }} style={{ gap: metrics.space.sm }}>
          {turn ? <StreamingReply name={memberLabel(turn.botName, turn.speakerBotId)} waiting={confirmations > 0}
            avatar={turn.botAvatar ?? members.find(bot => bot.botId === turn.speakerBotId)?.avatar}
            content={turn.text} online={online} runEdges={senderRunEdges(runKeys, runKeys.length - 1, false)}
            onMention={mentionBot(turn.speakerBotId)}
            turnId={turn.turnId} tools={turn.tools?.filter(tool => showDsh || !isBotDshTool(tool.toolName))} /> : null}
          {turn && visibleConfirmations.map((confirmation, index) => <View key={`${turn.turnId}:${confirmation.confirmId}`}
            onLayout={({ nativeEvent }) => { if (index === 0) layout.current.card = nativeEvent.layout.y; }}
            style={{ gap: metrics.space.xs, paddingLeft: BUBBLE_INDENT }}>
            <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>{memberLabel(turn.botName, turn.speakerBotId)} 请求确认</Text>
            <BotConfirmationCard focusPulse={confirmation.confirmId === focus.id ? focus.pulse : 0} confirmation={confirmation} answerable={online}
              busy={active?.confirming === confirmation.confirmId} blocked={Boolean(active?.confirming) && active?.confirming !== confirmation.confirmId}
              onRespond={decision => { setLocalError(null); void groupController.confirm(target, confirmation.confirmId, decision)
                .catch(reason => setLocalError(groupErrorMessage(reason))); }} />
          </View>)}
          {active?.notice ? <Hint accessibilityLiveRegion="polite">{active.notice}</Hint> : null}
        </View>} />
      {away && !confirmations ? <ChatReveal enter style={{ alignSelf: "center", marginBottom: metrics.space.xs }}>
        <ActionButton icon={<ChevronDownIcon />} label={edge.unread ? "有新内容" : "回到最新"} onPress={locateLatest} />
      </ChatReveal> : null}
      {online && active.chain ? <View style={[styles.chain, { backgroundColor: colors.bgRow, borderColor: colors.hairline }]}>
        {confirmations ? <Pressable accessibilityRole="button" accessibilityLabel={`定位待确认事项，共 ${confirmations} 项`} onPress={locateLatest}
          style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minHeight: 44, opacity: pressed ? 0.6 : 1 })}>
          <ReceiptIcon size={19} color={colors.v2Amber} />
          <Text style={text(fonts.small, { color: colors.v2Amber, weight: "600", flexShrink: 1 })}>待你确认 {confirmations} 项</Text>
          <ChevronRightIcon color={colors.v2Amber} />
        </Pressable> : <>
          {turn ? <BotAvatar name={turn.botName} avatar={turn.botAvatar ?? members.find(bot => bot.botId === turn.speakerBotId)?.avatar} size={27} /> : <BusyIndicator size="small" color={colors.textSecondary} />}
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "600" })}>
              {turn ? `${memberLabel(turn.botName, turn.speakerBotId)} 正在回复` : "正在安排回复"}
            </Text>
            {nextBot ? <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textSecondary })}>下一位 · {memberLabel(nextBot.displayName, nextBot.botId)}</Text> : null}
          </View>
        </>}
        {canCancelGroupChain(active) ? <ManagementIconButton label="停止本轮回复" disabled={active.cancelling} onPress={() => {
          setLocalError(null);
          void groupController.cancel(target).catch(reason => setLocalError(groupErrorMessage(reason)));
        }}><StopIcon color={colors.danger} /></ManagementIconButton> : null}
      </View> : null}
      {terminal ? null : <View style={[styles.composer, { backgroundColor: colors.bg }]}>
        {mentionMatches.length ? <View accessibilityLabel="选择要 @ 的 Bot" style={[styles.picker, { borderColor: colors.border, backgroundColor: colors.bgElevated }]}>
          <ScrollView keyboardShouldPersistTaps="always" style={{ maxHeight: 236 }}>
            {mentionMatches.map(bot => <Pressable key={bot.botId} accessibilityRole="button"
              accessibilityLabel={duplicateNames.has(bot.displayName) ? `@ ${bot.displayName}，尾号 ${bot.botId.slice(-4)}` : `@ ${bot.displayName}`}
              onPress={() => pickMention(bot)}
              style={({ pressed }) => [styles.mentionRow, { backgroundColor: pressed ? colors.bgPill : "transparent" }]}>
              <BotAvatar name={bot.displayName} avatar={bot.avatar} size={32} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={text(fonts.body, { color: colors.text })}>{bot.displayName}</Text>
                {duplicateNames.has(bot.displayName) ? <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textTertiary })}>同名成员 · {bot.botId.slice(-4)}</Text> : null}
              </View>
              {selected.includes(bot.botId) ? <Text style={text(fonts.tiny, { color: colors.textTertiary })}>已 @</Text> : null}
            </Pressable>)}
          </ScrollView>
        </View> : null}
        {files.items.length ? <View style={{ gap: metrics.space.xs }}>
          <ChatReveal enter signal={files.items.length}><AttachmentDock drafts={files.items.map(item => item.draft)}
            uploads={Object.fromEntries(files.items.map(item => [item.draft.localId, item.upload]))}
            disabled={files.uploading} onRemove={files.remove} onRetry={files.enabled ? files.retry : undefined} /></ChatReveal>
          {files.uploading ? <View style={[styles.wrap, { alignItems: "center", gap: metrics.space.xs }]}>
            <Hint style={{ flex: 1 }}>正在上传附件…</Hint>
            <ActionButton label="取消上传" size="sm" onPress={files.cancel} />
          </View> : null}
          {files.failures.length ? <Hint accessibilityLiveRegion="polite">{files.failures.join("；")}。请重试或移除后再发送。</Hint> : null}
          {active?.anchorBot ? <Hint>附件由「{active.anchorBot.displayName}」读取，该 Bot 不可用时整条回复会停止。</Hint> : null}
        </View> : null}
        {speech && speaking && <DictationBar phase={speechState.phase} session={speech} />}
        <View style={[styles.inputWrap, { borderColor: focused ? colors.replyActionInk : colors.capsuleBorder, backgroundColor: focused ? colors.bg : colors.capsule }]}>
          <TextInput ref={input} accessibilityLabel="群聊消息" accessibilityHint="回车换行，使用发送按钮提交" multiline submitBehavior="newline"
            underlineColorAndroid="transparent" disableFullscreenUI editable={online} value={draft} maxLength={BOT_GROUP_MAX_TEXT}
            onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
            onChangeText={updateDraft} selection={pendingSelection}
            onSelectionChange={event => { setCursor(event.nativeEvent.selection.end); setPendingSelection(undefined); }}
            placeholder={online ? available.length ? "发消息，输入 @ 指定 Bot" : "发消息" : "等待群聊连接"} placeholderTextColor={colors.textTertiary}
            style={text(fonts.title, { color: colors.text, flex: 1, minWidth: 0, minHeight: 44, maxHeight: 140, lineHeight: Math.round(fonts.title * 1.5),
              paddingVertical: 10, paddingLeft: metrics.space.md })} />
          {files.enabled ? <ManagementIconButton label="添加附件" disabled={!online || files.uploading || speaking} onPress={() => { Keyboard.dismiss(); setAttachmentSheet(true); }}>
            <PlusIcon size={20} color={colors.text} />
          </ManagementIconButton> : null}
          {online && speech && speechState?.availability === "available" && !speaking && !draft.trim() && !files.items.length ? (
            <ManagementIconButton label="群聊语音听写" onPress={() => void speech.start()}><MicIcon size={20} color={colors.text} /></ManagementIconButton>
          ) : <ManagementIconButton label="发送群聊消息" disabled={!canSend} onPress={() => { void send(); }}>
            <ChatReveal signal={canSend}><View style={[styles.sendIcon, { backgroundColor: canSend ? colors.text : colors.bgPill }]}>
              <ArrowUpIcon color={canSend ? colors.invert : colors.textTertiary} />
            </View></ChatReveal>
          </ManagementIconButton>}
        </View>
      </View>}
    </KeyboardViewport>
    {files.enabled ? <CodexSheet visible={attachmentSheet} title="添加附件" bottomInset={insets.bottom} onClose={() => setAttachmentSheet(false)}>
      {imageFormats.length ? <SheetRow icon={<GalleryIcon />} title="从相册选择图片"
        note={imageFormats.map(mime => GROUP_ATTACHMENT_LABELS[mime] ?? mime).join(" / ")}
        onPress={() => { setAttachmentSheet(false); void files.pick("library"); }} /> : null}
      <SheetRow icon={<FileIcon />} title="选择文件"
        note={(active?.attachmentPolicy?.mimeTypes ?? []).map(mime => GROUP_ATTACHMENT_LABELS[mime] ?? mime).join(" / ")}
        onPress={() => { setAttachmentSheet(false); void files.pick("files"); }} />
    </CodexSheet> : null}
    <ToastHost bottomOffset={insets.bottom + 80} />
  </View>;
}

/** The live reply of the current speaker, in the same left bubble as finished Bot messages. */
function StreamingReply({ name, avatar, content, online, runEdges, turnId, tools, onMention, waiting }: {
  name: string; avatar?: string | undefined; content: string; online: boolean; runEdges: MessageRunEdges;
  waiting: boolean;
  onMention?: (() => void) | undefined;
  turnId: string; tools?: readonly GroupToolActivity[] | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <PeerBubbleFrame avatar={<BotAvatar name={name} avatar={avatar} size={BUBBLE_AVATAR_SIZE} />} name={name} runEdges={runEdges}
    onAvatarLongPress={onMention} avatarLongPressLabel={`@ ${name}`} stretchBody
    header={tools?.length ? <BotToolCallGroup turnId={turnId} tools={tools} /> : undefined}>
    <ChatReveal signal={!!content.trim()}>{content.trim() ? <MarkdownBlock source={content} linksEnabled={online} /> : <Text style={text(fonts.body, { color: colors.textSecondary })}>{waiting ? "等待确认" : "正在组织回复…"}</Text>}</ChatReveal>
    {!waiting && online && !tools?.length && <PulseView active minOpacity={0.2} duration={650} style={{ alignSelf: "flex-start" }}>
      <Text importantForAccessibility="no" style={text(fonts.small, { color: colors.warn })}>▍</Text>
    </PulseView>}
  </PeerBubbleFrame>;
}

function GroupMessage({ item, botLabel, online, memberNames, mentionNames, onMentionBot, platformAccount, self, accounts, accountId, runEdges, onCopyText, canOpenReceipt,
  onOpenReceipt, onLinkError, memory }: {
  item: BotGroupMessage; online: boolean; memberNames: readonly BotGroupBotView[];
  botLabel: string;
  mentionNames: readonly MentionCandidate[];
  /** Present when this Bot can be @-mentioned now; bound to a long press on its avatar. */
  onMentionBot?: (() => void) | undefined;
  platformAccount: PlatformAccountClient | undefined;
  self: { name: string; avatar: ReactNode };
  accounts?: readonly BotSharedGroupMember[] | undefined; accountId?: string | undefined;
  runEdges: MessageRunEdges;
  onCopyText?: ((value: string) => Promise<boolean>) | undefined;
  canOpenReceipt: (receipt: BotDshDispatchReceipt) => boolean;
  onOpenReceipt: (receipt: BotDshDispatchReceipt) => void;
  onLinkError: () => void;
  memory: ReactNode;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  if (item.senderKind === "system") return <Hint style={{ textAlign: "center" }}>{item.text}</Hint>;
  if (item.senderKind === "account") {
    // Older messages carry mentions only as IDs; show those that the text does not already spell out.
    const missing = item.mentions?.flatMap(id => {
      const member = memberNames.find(bot => bot.botId === id);
      return member && !item.text.includes(`@${member.displayName}`) ? [`@${member.displayName}`] : [];
    });
    const lead = missing?.length ? missing.join("  ") : undefined;
    const other = Boolean(accountId && item.senderId !== accountId);
    if (!other) return <ChatBubbleRow role="user" plain content={item.text} time={item.createdAt} lead={lead} mentions={mentionNames}
      avatar={null} selfAvatar={self.avatar} runEdges={runEdges} onCopyText={onCopyText} />;
    const name = accounts?.find(member => member.accountId === item.senderId)?.displayName ?? item.senderName;
    return <ChatBubbleRow role="assistant" tone="member" plain content={item.text} time={item.createdAt} lead={lead} mentions={mentionNames}
      avatar={<MemberAvatar client={platformAccount} accountId={item.senderId} name={name} />} name={name} runEdges={runEdges} onCopyText={onCopyText} />;
  }
  return <View style={{ gap: metrics.space.xs }}>
    <ChatBubbleRow role="assistant" content={item.text} time={item.createdAt} linksEnabled={online} runEdges={runEdges} onCopyText={onCopyText}
      avatar={<BotAvatar name={item.senderName} avatar={item.senderAvatar ?? memberNames.find(bot => bot.botId === item.senderId)?.avatar} size={BUBBLE_AVATAR_SIZE} />}
      name={botLabel} onAvatarLongPress={onMentionBot} avatarLongPressLabel={`@ ${botLabel}`} />
    {item.metadata?.dshDispatches?.filter(canOpenReceipt).map((receipt, index) => <Pressable
      key={`${receipt.hostId}:${receipt.sessionId}:${index}`} accessibilityRole="button"
      accessibilityLabel={`在工作台打开 ${receipt.hostName} 的会话`} onPress={() => { Keyboard.dismiss(); onOpenReceipt(receipt); }}
      style={({ pressed }) => [styles.receipt, { backgroundColor: colors.bgElevated, borderColor: colors.border, opacity: pressed ? 0.75 : 1 }]}>
      <LaptopIcon size={17} color={colors.textSecondary} />
      <View style={{ flex: 1 }}>
        <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>在工作台打开会话</Text>
        <Hint>{receipt.hostName} · {receipt.workspaceName}</Hint>
      </View>
      <ChevronRightIcon color={colors.textTertiary} />
    </Pressable>)}
    {item.metadata?.sources?.length ? <View style={{ paddingLeft: BUBBLE_INDENT }}>
      <BotReplySources sources={item.metadata.sources} linksEnabled={online} onLinkError={onLinkError} />
    </View> : null}
    {memory}
  </View>;
}

function MemberAvatar({ client, accountId, name }: { client: PlatformAccountClient | undefined; accountId: string; name: string }) {
  return <UserAvatar avatar={useAccountAvatar(client, accountId)} name={name} size={BUBBLE_AVATAR_SIZE} />;
}

const noSubscribe = () => () => {};

/**
 * Personal-group memory capsules. Undo uses the route anchor's connection, so only account memory or the anchor
 * Bot's own memory is mutable here; another speaker's memory is managed in that Bot's own chat.
 */
function GroupMemoryEvents({ group, message, onInspect, onUndo }: {
  group: ActiveBotGroup;
  message: BotGroupMessage;
  onInspect: (hint: string) => void;
  onUndo: (event: BotMemoryChangeEvent) => Promise<void>;
}) {
  const events = message.metadata?.memoryEvents ?? [];
  if (message.senderKind !== "bot" || !events.length) return null;
  const anchorId = group.anchorBot?.botId;
  const owned = anchorId ? events.filter(event => event.scope === "account" || message.senderId === anchorId) : [];
  const foreign = anchorId ? events.filter(event => !owned.includes(event)) : events;
  const undone = group.undoneMemoryEventIds ?? [];
  const botHint = `请在「${message.senderName}」的对话中管理记忆`;
  const inspect = (scope: BotMemoryChangeEvent["scope"]) => onInspect(scope === "account" ? "请在任一个人 Bot 的对话中查看「我的记忆」" : botHint);
  return <View style={{ paddingLeft: BUBBLE_INDENT, gap: metrics.space.xs }}>
    {owned.length ? <BotMemoryCapsule events={owned} undoneEventIds={undone}
      canMutate={owned.every(event => canUndoGroupMemoryEvent(group, message, event))} onInspect={inspect} onUndo={onUndo} /> : null}
    {foreign.length ? <BotMemoryCapsule events={foreign} undoneEventIds={undone} canMutate={false} onInspect={inspect} onUndo={async () => {}} /> : null}
    {foreign.length && anchorId ? <Hint>{botHint}</Hint> : null}
  </View>;
}

const styles = StyleSheet.create({
  notice: { flexDirection: "row", alignItems: "center", gap: metrics.space.xs, paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.xs },
  wrap: { flexDirection: "row", flexWrap: "wrap" },
  timeline: { paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.lg, gap: metrics.space.md, alignSelf: "center", width: "100%", maxWidth: 780 },
  empty: { padding: metrics.space.lg, alignItems: "center", gap: metrics.space.md },
  receipt: { borderWidth: StyleSheet.hairlineWidth, borderRadius: metrics.radius.card, padding: metrics.space.sm, marginLeft: BUBBLE_INDENT,
    flexDirection: "row", alignItems: "center", minHeight: 48, gap: metrics.space.sm },
  chain: { flexDirection: "row", alignItems: "center", gap: metrics.space.sm, borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: metrics.space.lg, minHeight: 48 },
  composer: { paddingHorizontal: 14, paddingVertical: metrics.space.sm, gap: metrics.space.xs },
  picker: { borderWidth: 1, borderRadius: metrics.radius.card, paddingVertical: metrics.space.xs, overflow: "hidden" },
  mentionRow: { flexDirection: "row", alignItems: "center", gap: metrics.space.sm, minHeight: 48, paddingHorizontal: metrics.space.md },
  inputWrap: { flexDirection: "row", alignItems: "flex-end", gap: metrics.space.xs, borderWidth: 1, borderRadius: metrics.radius.capsule,
    paddingHorizontal: metrics.space.sm, paddingVertical: metrics.space.xs, minHeight: 56 },
  sendIcon: { width: 33, height: 33, borderRadius: 17, alignItems: "center", justifyContent: "center" },
});
