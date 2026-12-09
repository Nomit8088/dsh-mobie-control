import { useCallback, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ActivityIndicator, FlatList, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import {
  BOT_GROUP_MAX_TEXT, BotError, isBotChatImageMimeType,
  type BotConnectorHint, type BotDshDispatchReceipt, type BotGroupBotView, type BotGroupMessage, type BotMemoryChangeEvent, type BotSharedGroupMember,
} from "@dsh-mobile/protocol";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { isBotDshTool } from "../store/bot-dsh-view.ts";
import {
  canCancelGroupChain, canUndoGroupMemoryEvent, groupErrorMessage, type ActiveBotGroup, type BotGroupStore, type BotGroupTarget, type GroupToolActivity,
} from "../store/bot-group-store.ts";
import { AttachmentDock } from "../ui/codex/AttachmentDock.tsx";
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
import { ArrowUpIcon, ChevronLeftIcon, ChevronRightIcon, FileIcon, GalleryIcon, GearIcon, LaptopIcon, PlusIcon, StopIcon } from "../ui/codex/icons.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { AppConnectionsModal } from "./AppConnectionsScreen.tsx";
import { GROUP_ATTACHMENT_LABELS, useGroupAttachments } from "./useGroupAttachments.ts";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { screenEdges, useScreenInsets } from "../ui/hooks/useScreenInsets.ts";

const NO_MEMBERS: readonly BotGroupBotView[] = [];

interface Props {
  readonly groupController: BotGroupStore;
  readonly target: BotGroupTarget;
  readonly onBack: () => void;
  readonly onSettings: () => void;
  readonly onOpenDshReceipt: (receipt: BotDshDispatchReceipt) => void;
}

export function BotGroupChatScreen(props: Props) {
  const { groupController, target } = props;
  const state = useSyncExternalStore(groupController.subscribe, groupController.getSnapshot).active;
  const active = state?.nodeId === target.nodeId && state.groupId === target.groupId && state.shared === target.shared ? state : null;
  return <GroupChat key={target.shared ? active?.contentGeneration ?? -1 : 0} {...props} active={active} />;
}

function GroupChat({ groupController, target, onBack, onSettings, onOpenDshReceipt, active }: Props & { active: ActiveBotGroup | null }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const showToast = useAppStore(state => state.showToast);
  const platformAccount = useAppStore(state => state.deps.platformAccount);
  const [draft, setDraft] = useState("");
  const [attachmentSheet, setAttachmentSheet] = useState(false);
  const [connector, setConnector] = useState<{ connector: BotConnectorHint; botId: string; displayName: string } | null>(null);
  const [mentions, setMentions] = useState<readonly string[]>([]);
  const [mentionPicker, setMentionPicker] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [away, setAway] = useState(false);
  const draftRevision = useRef(0);
  const sending = useRef(false);
  const followsLatest = useRef(true);
  const timeline = useRef<FlatList<BotGroupMessage>>(null);
  const online = active?.state === "online";
  const members = active?.summary?.members ?? active?.sharedView?.bots ?? NO_MEMBERS;
  const available = members.filter(member => member.status === "active" && member.ready);
  const selected = mentions.filter(id => available.some(member => member.botId === id));
  const turn = active?.chain?.activeTurn;
  const nextBotId = active?.chain?.queuedBotIds.find(id => id !== turn?.speakerBotId);
  const nextBot = nextBotId ? members.find(member => member.botId === nextBotId) : undefined;
  const plainChat = target.shared && active?.summary?.group.routingMode === "mention_only" && selected.length === 0;
  const busy = Boolean(active?.pending || (active?.chain && !plainChat));
  const personal = !target.shared;
  const notify = useCallback((message: string, tone: "warn" | "error") => showToast(message, tone), [showToast]);
  const files = useGroupAttachments({ groupController, target, policy: online && personal ? active.attachmentPolicy ?? null : null, notify });
  const imageFormats = active?.attachmentPolicy?.mimeTypes.filter(isBotChatImageMimeType) ?? [];
  const canSend = online && !busy && !files.uploading && !files.hasFailed && Boolean(draft.trim() || files.refs.length);
  const showDsh = groupController.canShowDshActivity(target);

  const updateDraft = (value: string) => {
    ++draftRevision.current;
    if (/(?:^|\s)@$/u.test(value) && value.length > draft.length && available.length) {
      setDraft(value.slice(0, -1));
      setMentionPicker(true);
    } else setDraft(value);
  };
  const toggleMention = (id: string) => {
    ++draftRevision.current;
    setMentions(selected.includes(id) ? selected.filter(item => item !== id) : [...selected, id]);
  };
  const scrollLatest = () => {
    followsLatest.current = true;
    setAway(false);
    timeline.current?.scrollToEnd({ animated: false });
  };
  const send = async () => {
    if (!canSend || sending.current) return;
    sending.current = true;
    const revision = draftRevision.current;
    setLocalError(null);
    setMentionPicker(false);
    const refs = files.refs;
    try {
      if (await groupController.send(target, draft.trim(), selected, refs)) {
        files.consume(refs);
        if (revision === draftRevision.current) {
          setDraft("");
          setMentions([]);
        }
        scrollLatest();
      }
    } catch (error) {
      if (error instanceof BotError && error.code === "attachment/expired") files.expire();
      setLocalError(groupErrorMessage(error));
    } finally { sending.current = false; }
  };

  const terminal = active?.state === "unavailable";
  const status = terminal ? "无法访问" : online ? active.chain ? "正在回复" : "已连接"
    : active?.state === "offline" ? "连接中断" : "连接中…";
  const error = active?.error ?? localError;

  return <View style={{ flex: 1, backgroundColor: colors.bg, ...screenEdges(insets) }}>
    <View style={[styles.topbar, { borderBottomColor: colors.hairline }]}>
      <ManagementIconButton label="返回" onPress={onBack}><ChevronLeftIcon size={20} color={colors.text} /></ManagementIconButton>
      <GroupAvatarStack members={members} size={24} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} accessibilityRole="header" style={text(fonts.title, { color: colors.text, weight: "700" })}>
          {active?.sharedView?.title ?? active?.summary?.group.title ?? (target.shared ? "协作群" : "个人群")}
        </Text>
        <Text accessibilityLiveRegion="polite" style={text(fonts.tiny, { color: colors.textSecondary })}>{status}</Text>
      </View>
      <ManagementIconButton label="群聊设置" disabled={target.shared ? !active?.sharedView : !online} onPress={() => { Keyboard.dismiss(); onSettings(); }}>
        <GearIcon size={21} color={colors.text} />
      </ManagementIconButton>
    </View>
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
      <FlatList ref={timeline} data={active?.messages ?? []} keyExtractor={item => item.messageId}
        keyboardShouldPersistTaps="handled" contentContainerStyle={styles.timeline}
        extraData={`${online}:${active?.anchorBot?.botId ?? ""}:${active?.memoryEnabled === true}:${active?.undoneMemoryEventIds?.length ?? 0}`}
        maintainVisibleContentPosition={{ minIndexForVisible: 1 }}
        onScroll={event => {
          const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
          const atLatest = contentSize.height - contentOffset.y - layoutMeasurement.height < 95;
          followsLatest.current = atLatest;
          setAway(!atLatest);
        }} scrollEventThrottle={100}
        onContentSizeChange={() => { if (followsLatest.current) timeline.current?.scrollToEnd({ animated: false }); }}
        ListHeaderComponent={active?.nextCursor ? <ActionButton label={active.loadingHistory ? "正在读取…" : "加载更早消息"}
          disabled={active.loadingHistory || !online} size="sm" style={{ alignSelf: "center" }}
          onPress={() => { followsLatest.current = false; void groupController.loadOlder(target); }} /> : undefined}
        ListEmptyComponent={!turn && !terminal ? <View style={styles.empty}>
          {active?.state === "connecting" ? <ActivityIndicator color={colors.textSecondary} /> : <>
            <GroupAvatarStack members={members} size={42} />
            <Hint>{online ? available.length ? "发一条消息开始群聊。输入 @ 可以指定 Bot 回复。" : "发一条消息开始群聊。" : "暂无可显示的群聊记录。"}</Hint>
          </>}
        </View> : undefined}
        renderItem={({ item }) => <GroupMessage item={item} online={online} memberNames={members}
          accounts={active?.sharedView?.members} accountId={active?.accountId} canOpenReceipt={receipt => Boolean(groupController.dshReceiptContext(target, receipt))} onOpenReceipt={onOpenDshReceipt}
          onLinkError={() => showToast("无法打开来源链接", "warn")}
          onManageConnector={personal && online && platformAccount ? hint => {
            Keyboard.dismiss();
            setConnector({ connector: hint, botId: item.senderId, displayName: item.senderName });
          } : undefined}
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
            }} /> : null} />}
        ListFooterComponent={<View style={{ gap: metrics.space.sm }}>
          {turn ? <SpeakerReply name={turn.botName} avatar={turn.botAvatar ?? members.find(bot => bot.botId === turn.speakerBotId)?.avatar} content={turn.text} online={online} streaming
            turnId={turn.turnId} tools={turn.tools?.filter(tool => showDsh || !isBotDshTool(tool.toolName))} /> : null}
          {!target.shared && turn?.confirmations.map(confirmation => <View key={`${turn.turnId}:${confirmation.confirmId}`} style={{ gap: metrics.space.xs }}>
            <View style={styles.speaker}>
              <BotAvatar name={turn.botName} avatar={turn.botAvatar} size={24} />
              <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>{turn.botName} 请求确认</Text>
            </View>
            <BotConfirmationCard confirmation={confirmation} answerable={online} busy={Boolean(active?.confirming)}
              onRespond={decision => { setLocalError(null); void groupController.confirm(target, confirmation.confirmId, decision)
                .catch(reason => setLocalError(groupErrorMessage(reason))); }} />
          </View>)}
          {active?.notice ? <Hint accessibilityLiveRegion="polite">{active.notice}</Hint> : null}
        </View>} />
      {away ? <ActionButton label="回到最新" size="sm" style={{ alignSelf: "center", marginBottom: metrics.space.xs }} onPress={scrollLatest} /> : null}
      {online && active.chain ? <View style={[styles.chain, { backgroundColor: colors.bgRow, borderColor: colors.hairline }]}>
        {turn ? <BotAvatar name={turn.botName} avatar={turn.botAvatar ?? members.find(bot => bot.botId === turn.speakerBotId)?.avatar} size={27} /> : <ActivityIndicator size="small" color={colors.textSecondary} />}
        <View accessibilityLiveRegion="polite" style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "600" })}>
            {turn ? `${turn.botName} 正在回复` : "正在安排回复"}
          </Text>
          {nextBot ? <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textSecondary })}>下一位 · {nextBot.displayName}</Text> : null}
        </View>
        {canCancelGroupChain(active) ? <ManagementIconButton label="停止本轮回复" disabled={active.cancelling} onPress={() => {
          setLocalError(null);
          void groupController.cancel(target).catch(reason => setLocalError(groupErrorMessage(reason)));
        }}><StopIcon color={colors.danger} /></ManagementIconButton> : null}
      </View> : null}
      {terminal ? null : <View style={[styles.composer, { backgroundColor: colors.bg, borderTopColor: colors.hairline }]}>
        {mentionPicker && online ? <View style={[styles.picker, { borderColor: colors.border, backgroundColor: colors.bgElevated }]}>
          <View style={styles.pickerHeader}>
            <Text style={text(fonts.small, { color: colors.text, weight: "600", flex: 1 })}>选择要回复的 Bot</Text>
            <ActionButton label="完成" size="sm" onPress={() => setMentionPicker(false)} />
          </View>
          <ScrollView horizontal keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: metrics.space.xs }}>
            {available.map(bot => {
              const checked = selected.includes(bot.botId);
              return <Pressable key={bot.botId} accessibilityRole="checkbox" accessibilityState={{ checked }}
                accessibilityLabel={bot.displayName} onPress={() => toggleMention(bot.botId)}
                style={[styles.mention, { backgroundColor: checked ? colors.bgPill : colors.bgRow, borderColor: checked ? colors.borderStrong : colors.border }]}>
                <BotAvatar name={bot.displayName} avatar={bot.avatar} size={24} />
                <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, maxWidth: 150 })}>{checked ? "✓ " : ""}{bot.displayName}</Text>
              </Pressable>;
            })}
          </ScrollView>
        </View> : null}
        {online && selected.length ? <View style={[styles.wrap, styles.chips]}>
          {selected.map(id => {
            const bot = available.find(member => member.botId === id)!;
            return <Pressable key={id} onPress={() => toggleMention(id)} accessibilityRole="button" accessibilityLabel={`移除 @ ${bot.displayName}`}
              style={[styles.mention, { backgroundColor: colors.bgPill, borderColor: colors.border }]}>
              <Text style={text(fonts.tiny, { color: colors.text })}>@{bot.displayName} ×</Text>
            </Pressable>;
          })}
        </View> : null}
        {files.items.length ? <View style={{ gap: metrics.space.xs }}>
          <AttachmentDock drafts={files.items.map(item => item.draft)}
            uploads={Object.fromEntries(files.items.map(item => [item.draft.localId, item.upload]))}
            disabled={files.uploading} onRemove={files.remove} onRetry={files.enabled ? files.retry : undefined} />
          {files.uploading ? <View style={[styles.wrap, { alignItems: "center", gap: metrics.space.xs }]}>
            <Hint style={{ flex: 1 }}>正在上传附件…</Hint>
            <ActionButton label="取消上传" size="sm" onPress={files.cancel} />
          </View> : null}
          {files.failures.length ? <Hint accessibilityLiveRegion="polite">{files.failures.join("；")}。请重试或移除后再发送。</Hint> : null}
          {active?.anchorBot ? <Hint>附件由「{active.anchorBot.displayName}」读取，该 Bot 不可用时整条回复会停止。</Hint> : null}
        </View> : null}
        <View style={[styles.inputWrap, { borderColor: colors.border, backgroundColor: colors.bgElevated }]}>
          {files.enabled ? <ManagementIconButton label="添加附件" disabled={!online || files.uploading} onPress={() => { Keyboard.dismiss(); setAttachmentSheet(true); }}>
            <PlusIcon size={20} color={colors.text} />
          </ManagementIconButton> : null}
          <ManagementIconButton label="@ Bot" disabled={!online || available.length === 0} onPress={() => setMentionPicker(value => !value)}>
            <Text style={text(fonts.title, { color: colors.text, weight: "600" })}>@</Text>
          </ManagementIconButton>
          <TextInput accessibilityLabel="群聊消息" multiline editable={online} value={draft} maxLength={BOT_GROUP_MAX_TEXT}
            onChangeText={updateDraft} placeholder={online ? "发消息" : "等待群聊连接"} placeholderTextColor={colors.textTertiary}
            style={text(fonts.body, { color: colors.text, flex: 1, minHeight: 44, maxHeight: 120, paddingVertical: metrics.space.sm })} />
          <ManagementIconButton label="发送群聊消息" disabled={!canSend} onPress={() => { void send(); }}>
            <View style={[styles.sendIcon, { backgroundColor: canSend ? colors.text : colors.bgPill }]}>
              <ArrowUpIcon color={canSend ? colors.invert : colors.textTertiary} />
            </View>
          </ManagementIconButton>
        </View>
      </View>}
    </KeyboardViewport>
    {connector && platformAccount && personal ? <AppConnectionsModal initialConnectorId={connector.connector} client={platformAccount}
      target={{ nodeId: target.nodeId, botId: connector.botId, displayName: connector.displayName }} onClose={() => setConnector(null)} /> : null}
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

function SpeakerReply({ name, avatar, content, online, date, streaming = false, turnId, tools }: {
  name: string; avatar?: string | undefined; content: string; online: boolean; date?: string; streaming?: boolean;
  turnId?: string; tools?: readonly GroupToolActivity[] | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <View style={styles.speakerReply}>
    <View style={styles.speaker}>
      <BotAvatar name={name} avatar={avatar} size={29} />
      <Text style={text(fonts.small, { color: colors.text, weight: "600", flexShrink: 1 })}>{name}</Text>
      {date ? <Text style={text(fonts.tiny, { color: colors.textTertiary })}>{date}</Text> : null}
    </View>
    {turnId && tools?.length ? <View style={{ paddingLeft: metrics.space.xl }}><BotToolCallGroup turnId={turnId} tools={tools} /></View> : null}
    {content || streaming ? <View style={{ paddingLeft: metrics.space.xl }}>
      {content ? <MarkdownBlock source={content} linksEnabled={online} /> : <Hint>正在组织回复…</Hint>}
    </View> : null}
  </View>;
}

function GroupMessage({ item, online, memberNames, accounts, accountId, canOpenReceipt, onOpenReceipt, onLinkError, onManageConnector, memory }: {
  item: BotGroupMessage; online: boolean; memberNames: readonly BotGroupBotView[];
  accounts?: readonly BotSharedGroupMember[] | undefined; accountId?: string | undefined;
  canOpenReceipt: (receipt: BotDshDispatchReceipt) => boolean;
  onOpenReceipt: (receipt: BotDshDispatchReceipt) => void;
  onLinkError: () => void;
  onManageConnector?: ((connector: BotConnectorHint) => void) | undefined;
  memory: ReactNode;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const time = new Date(item.createdAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  if (item.senderKind === "system") return <Hint style={{ textAlign: "center" }}>{item.text}</Hint>;
  if (item.senderKind === "account") {
    const mentions = item.mentions?.flatMap(id => {
      const member = memberNames.find(bot => bot.botId === id);
      return member ? [`@${member.displayName}`] : [];
    });
    const name = accounts?.find(member => member.accountId === item.senderId)?.displayName ?? item.senderName;
    const other = Boolean(accountId && item.senderId !== accountId);
    return <View style={[styles.account, { backgroundColor: other ? colors.bgRow : colors.bgPill, alignSelf: other ? "flex-start" : "flex-end" }]}>
      <View style={styles.speaker}>
        <View style={[styles.senderAvatar, { backgroundColor: colors.bgElevated }]}>
          <Text style={text(fonts.tiny, { color: colors.text, weight: "700" })}>{Array.from(name)[0]}</Text>
        </View>
        <Text style={text(fonts.small, { color: colors.text, weight: "600", flexShrink: 1 })}>{name}</Text>
        <Text style={text(fonts.tiny, { color: colors.textTertiary })}>{time}</Text>
      </View>
      {mentions?.length ? <Text style={text(fonts.small, { color: colors.textSecondary })}>{mentions.join("  ")}</Text> : null}
      <Text selectable style={text(fonts.body, { color: colors.text })}>{item.text}</Text>
    </View>;
  }
  return <View style={{ gap: metrics.space.xs }}>
    <SpeakerReply name={item.senderName} avatar={item.senderAvatar ?? memberNames.find(bot => bot.botId === item.senderId)?.avatar} content={item.text} online={online} date={time} />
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
    {item.metadata?.sources?.length || item.metadata?.connectorHints?.length ? <View style={{ paddingLeft: metrics.space.xl }}>
      <BotReplySources sources={item.metadata.sources} connectorHints={item.metadata.connectorHints}
        linksEnabled={online} onLinkError={onLinkError} {...(onManageConnector ? { onManageConnector } : {})} />
    </View> : null}
    {memory}
  </View>;
}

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
  return <View style={{ paddingLeft: metrics.space.xl, gap: metrics.space.xs }}>
    {owned.length ? <BotMemoryCapsule events={owned} undoneEventIds={undone}
      canMutate={owned.every(event => canUndoGroupMemoryEvent(group, message, event))} onInspect={inspect} onUndo={onUndo} /> : null}
    {foreign.length ? <BotMemoryCapsule events={foreign} undoneEventIds={undone} canMutate={false} onInspect={inspect} onUndo={async () => {}} /> : null}
    {foreign.length && anchorId ? <Hint>{botHint}</Hint> : null}
  </View>;
}

const styles = StyleSheet.create({
  topbar: { borderBottomWidth: StyleSheet.hairlineWidth, minHeight: 54, flexDirection: "row", alignItems: "center", gap: metrics.space.xs, paddingHorizontal: metrics.space.xs },
  notice: { flexDirection: "row", alignItems: "center", gap: metrics.space.xs, paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.xs },
  wrap: { flexDirection: "row", flexWrap: "wrap" },
  timeline: { paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.lg, gap: metrics.space.md, alignSelf: "center", width: "100%", maxWidth: 780 },
  empty: { padding: metrics.space.lg, alignItems: "center", gap: metrics.space.md },
  speaker: { flexDirection: "row", alignItems: "center", gap: metrics.space.xs },
  speakerReply: { gap: metrics.space.xs },
  senderAvatar: { width: 23, height: 23, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  account: { alignSelf: "flex-end", minWidth: 110, maxWidth: "87%", padding: metrics.space.md, gap: metrics.space.xs, borderRadius: metrics.radius.card },
  receipt: { borderWidth: StyleSheet.hairlineWidth, borderRadius: metrics.radius.card, padding: metrics.space.sm, marginLeft: metrics.space.xl,
    flexDirection: "row", alignItems: "center", minHeight: 48, gap: metrics.space.sm },
  chain: { flexDirection: "row", alignItems: "center", gap: metrics.space.sm, borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: metrics.space.lg, minHeight: 48 },
  composer: { paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.sm, borderTopWidth: StyleSheet.hairlineWidth, gap: metrics.space.xs },
  chips: { gap: metrics.space.xs },
  picker: { gap: metrics.space.xs, borderWidth: 1, borderRadius: metrics.radius.card, padding: metrics.space.sm },
  pickerHeader: { flexDirection: "row", alignItems: "center" },
  mention: { flexDirection: "row", alignItems: "center", gap: metrics.space.xs, minHeight: 44, borderWidth: 1, borderRadius: 22, paddingHorizontal: metrics.space.sm },
  inputWrap: { flexDirection: "row", alignItems: "flex-end", gap: metrics.space.xs, borderWidth: 1, borderRadius: 23, paddingHorizontal: 2 },
  sendIcon: { width: 33, height: 33, borderRadius: 17, alignItems: "center", justifyContent: "center" },
});
