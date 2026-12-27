import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Alert, AppState, Keyboard, TextInput, View } from "react-native";
import {
  BOT_GROUP_DEFAULT_CHAIN_REPLIES, BOT_GROUP_MAX_BOTS, BOT_GROUP_MAX_CHAIN_REPLIES, BOT_SHARED_GROUP_INVITE_MAX_USES, BotError,
  isBotSharedGroupInviteToken, isBotSharedGroupTitle, type BotGroupRoutingMode,
  type BotSharedGroupInvite, type BotSharedGroupMember, type BotSharedGroupView,
} from "@dsh-mobile/protocol";
import type { SharedBotGroupInviteAction } from "../agent/platform-account.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { groupErrorMessage, type ActiveBotGroup, type BotGroupStore, type BotGroupTarget, type GroupReplySettings } from "../store/bot-group-store.ts";
import { BotAvatar } from "../ui/codex/BotAvatar.tsx";
import { BotGroupPushSettings } from "../ui/codex/BotGroupPushSettings.tsx";
import { formatLocalDateTime } from "../ui/codex/bot-ui-helpers.ts";
import { CopyIcon, PowerIcon, TrashIcon } from "../ui/codex/icons.tsx";
import { ManagementGroup, ManagementPage, ManagementRow } from "../ui/codex/ManagementPage.tsx";
import { ActionButton, Hint, text } from "../ui/codex/Primitives.tsx";
import { CodexSheet } from "../ui/codex/Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { useScreenInsets } from "../ui/hooks/useScreenInsets.ts";
import { ChoiceRow, GroupMemberChoices, GroupNotice, GroupReplyOptions, GroupTitleField, toggleMember, type MemberChoice } from "./BotGroupSettingsScreen.tsx";

interface EntryProps {
  groupController: BotGroupStore;
  onClose: () => void;
  onEntered: (target: BotGroupTarget) => void;
}

/** Runtime defaults for a new collaboration group; other choices are applied after the group comes online. */
const SHARED_REPLY_DEFAULTS: GroupReplySettings = { routingMode: "mention_only", maxChainReplies: BOT_GROUP_DEFAULT_CHAIN_REPLIES };

export function BotSharedGroupCreateScreen({ groupController, onClose, onEntered }: EntryProps) {
  const { scope, sharedNodes, nodes, canCreateShared, refreshingShared } = useSyncExternalStore(groupController.subscribe, groupController.getSnapshot);
  const toast = useAppStore(state => state.showToast);
  const [title, setTitle] = useState("");
  const [reply, setReply] = useState<GroupReplySettings>(SHARED_REPLY_DEFAULTS);
  const [nodeId, setNodeId] = useState<string | null>(null);
  const [choices, setChoices] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [resultUnknown, setResultUnknown] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);
  const node = sharedNodes.find(item => item.nodeId === nodeId) ?? sharedNodes[0];
  const botIds = nodeId === node?.nodeId ? choices.filter(id => node.candidates.some(bot => bot.botId === id)) : [];
  const maxReplies = nodes.find(item => item.nodeId === node?.nodeId)?.limits.maxChainReplies ?? BOT_GROUP_MAX_CHAIN_REPLIES;
  const replyFields: GroupReplySettings = { ...reply, maxChainReplies: Math.min(reply.maxChainReplies, maxReplies) };
  const allowed = scope !== null && canCreateShared && !!node && botIds.length > 0 && isBotSharedGroupTitle(title.trim()) && !resultUnknown;

  async function create() {
    if (!allowed || !node || scope === null || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError(null);
    Keyboard.dismiss();
    try {
      const view = await groupController.saveShared({ action: "create", nodeId: node.nodeId, title: title.trim(), botIds }, scope);
      const target: BotGroupTarget = { nodeId: view.nodeId, groupId: view.groupId, shared: true };
      const custom = replyFields.routingMode !== SHARED_REPLY_DEFAULTS.routingMode
        || replyFields.maxChainReplies !== SHARED_REPLY_DEFAULTS.maxChainReplies;
      // Registered before navigation so opening the new route keeps it; the store fences scope and route changes.
      const applied = custom ? groupController.queueSharedReplySettings(target, replyFields, scope) : null;
      onEntered(target);
      void applied?.then(saved => {
        if (!saved && groupController.getSnapshot().scope === scope) toast("群已创建，回复方式未保存，可在群设置中修改", "warn");
      });
    } catch (reason) {
      if (reason instanceof BotError && ["transport/internal", "protocol/bad-frame", "authority/unavailable"].includes(reason.code)) {
        setResultUnknown(true);
        setError("未能确认协作群是否已创建。请返回群聊列表核对结果。");
      } else setError(groupErrorMessage(reason));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return <KeyboardViewport>
    <ManagementPage title="创建协作群" onBack={onClose} columns={false}>
      <GroupTitleField title={title} disabled={busy} onChange={setTitle} />
      {node ? <>
        <ManagementGroup title="Bot 节点">
          {sharedNodes.length === 1 ? <ManagementRow label={node.label} /> : sharedNodes.map(item => (
            <ChoiceRow key={item.nodeId} label={item.label} role="radio" selected={item.nodeId === node.nodeId} disabled={busy}
              onPress={() => { if (item.nodeId !== node.nodeId) { setNodeId(item.nodeId); setChoices([]); } }} />
          ))}
        </ManagementGroup>
        <GroupMemberChoices members={node.candidates.map(bot => ({ ...bot, available: true }))} selectedIds={botIds}
          minimum={1} limit={BOT_GROUP_MAX_BOTS} disabled={busy} onToggle={id => { setNodeId(node.nodeId); setChoices(toggleMember(botIds, id)); }} />
        <GroupReplyOptions draft={replyFields} disabled={busy} maxReplies={maxReplies}
          onChange={change => setReply(previous => ({ ...previous, ...change }))} />
      </> : <Hint>{refreshingShared ? "正在读取可用节点…" : "请先准备至少一位已就绪的个人 Bot。"}</Hint>}
      {error ? <GroupNotice message={error} error /> : null}
      <ActionButton variant="primary" label={busy ? "正在创建…" : "创建协作群"} disabled={!allowed || busy} onPress={() => void create()} />
    </ManagementPage>
  </KeyboardViewport>;
}

export function BotSharedGroupJoinScreen({ groupController, onClose, onEntered }: EntryProps) {
  const { scope, canJoinShared } = useSyncExternalStore(groupController.subscribe, groupController.getSnapshot);
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);
  const allowed = scope !== null && canJoinShared && isBotSharedGroupInviteToken(token.trim());

  async function join() {
    if (!allowed || scope === null || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError(null);
    Keyboard.dismiss();
    try {
      const view = await groupController.saveShared({ action: "join", token: token.trim() }, scope);
      setToken("");
      onEntered({ nodeId: view.nodeId, groupId: view.groupId, shared: true });
    } catch (reason) {
      setError(groupErrorMessage(reason));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return <KeyboardViewport>
    <ManagementPage title="加入协作群" onBack={onClose} columns={false}>
      {canJoinShared ? <>
        <ManagementGroup title="邀请码">
          <TextInput accessibilityLabel="邀请码" value={token} onChangeText={value => { setToken(value); setError(null); }}
            placeholder="粘贴群主发来的邀请码" placeholderTextColor={colors.textTertiary} autoCapitalize="none"
            autoCorrect={false} autoComplete="off" importantForAutofill="no" maxLength={192} editable={!busy}
            style={text(fonts.body, { color: colors.text, minHeight: 52, paddingHorizontal: metrics.space.md })} />
        </ManagementGroup>
        <ActionButton label={busy ? "正在加入…" : "加入协作群"} variant="primary" disabled={!allowed || busy} onPress={() => void join()} />
      </> : <Hint>当前账号暂时无法加入协作群。</Hint>}
      {error ? <GroupNotice message={error} error /> : null}
    </ManagementPage>
  </KeyboardViewport>;
}

type Removal = ({ kind: "member"; member: BotSharedGroupMember } | { kind: "leave" | "dissolve" | "clear" }) & { revision: number };

export function BotSharedGroupSettingsScreen({ groupController, onClose, onOpenMemory, onOpenInvites }: {
  groupController: BotGroupStore;
  onClose: () => void;
  onOpenMemory: () => void;
  onOpenInvites: () => void;
}) {
  const { active, scope, sharedNodes } = useSyncExternalStore(groupController.subscribe, groupController.getSnapshot);
  const view = active?.sharedView;
  if (!active?.shared || !view || scope === null) return <ManagementPage title="协作群设置" onBack={onClose}>
    <Hint>当前无法访问此协作群。</Hint>
  </ManagementPage>;
  const members = new Map<string, MemberChoice>();
  for (const bot of view.bots) members.set(bot.botId, { ...bot, available: bot.ready });
  for (const bot of sharedNodes.find(node => node.nodeId === view.nodeId)?.candidates ?? []) {
    members.set(bot.botId, { ...bot, available: members.get(bot.botId)?.available ?? true });
  }
  return <SharedSettingsForm key={JSON.stringify([scope, view.groupId, active.sharedRole])} groupController={groupController}
    active={active} view={view} scope={scope} choices={[...members.values()]} onClose={onClose} onOpenMemory={onOpenMemory} onOpenInvites={onOpenInvites} />;
}

function SharedSettingsForm({ groupController, active, view, scope, choices, onClose, onOpenMemory, onOpenInvites }: {
  groupController: BotGroupStore;
  active: ActiveBotGroup;
  view: BotSharedGroupView;
  scope: number;
  choices: readonly MemberChoice[];
  onClose: () => void;
  onOpenMemory: () => void;
  onOpenInvites: () => void;
}) {
  const toast = useAppStore(state => state.showToast);
  const colors = useCodexColors();
  const insets = useScreenInsets();
  const [patch, setPatch] = useState<{ revision: number; title?: string; botIds?: readonly string[] } | null>(null);
  const [routing, setRouting] = useState<{ revision: number; routingMode: BotGroupRoutingMode; maxChainReplies: number } | null>(null);
  const [confirmation, setConfirmation] = useState<Removal | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);
  const target: BotGroupTarget = { nodeId: view.nodeId, groupId: view.groupId, shared: true };
  const owner = active.sharedRole === "owner";
  const online = active.state === "online";
  const editable = owner && !busy;
  const record = active.summary?.group;
  const replyDraft = routing ?? record;
  const title = patch?.title ?? view.title;
  const botIds = patch?.botIds ?? view.botIds;
  const fieldsChanged = Boolean(patch && patch.revision !== view.revision);
  const routingChanged = Boolean(routing && record && routing.revision !== record.revision);
  const confirmationTitle = confirmation?.kind === "member" ? "移除成员" : confirmation?.kind === "dissolve" ? "解散协作群"
    : confirmation?.kind === "clear" ? "清空聊天记录" : "退出协作群";
  const clearing = confirmation?.kind === "clear";
  const canClear = owner && online && !active.chain;

  async function perform(work: () => Promise<unknown>, success: string, onDone?: () => void) {
    if (submitting.current || groupController.getSnapshot().scope !== scope) return;
    submitting.current = true;
    setBusy(true);
    setError(null);
    Keyboard.dismiss();
    try {
      await work();
      if (groupController.getSnapshot().scope !== scope) return;
      onDone?.();
      toast(success, "success");
    } catch (reason) {
      setError(groupErrorMessage(reason));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  function changeFields(fields: { title?: string; botIds?: readonly string[] }) {
    setPatch(previous => ({ revision: view.revision, ...previous, ...fields }));
    setError(null);
  }

  function saveFields() {
    if (!patch || !editable || fieldsChanged) return;
    const { revision, title, botIds } = patch;
    void perform(() => groupController.saveShared({ action: "update", groupId: view.groupId, expectedRevision: revision,
      ...(title === undefined ? {} : { title: title.trim() }), ...(botIds === undefined ? {} : { botIds }) }, scope), "群资料已保存", () => setPatch(null));
  }

  function saveRouting() {
    if (!routing || !editable || !online || routingChanged) return;
    const { revision, routingMode, maxChainReplies } = routing;
    void perform(() => groupController.update(target, { groupId: view.groupId, expectedRevision: revision, routingMode, maxChainReplies }),
      "回复设置已保存", () => setRouting(null));
  }

  function remove() {
    if (!confirmation) return;
    const { groupId } = view;
    const { revision } = confirmation;
    if (confirmation.kind === "clear") {
      if (!canClear) return;
      void perform(() => groupController.remove(target, "bot/group/clear"), "已清空聊天记录", () => setConfirmation(null));
    } else if (confirmation.kind === "member") {
      const accountId = confirmation.member.accountId;
      void perform(() => groupController.saveShared({ action: "members/remove", groupId, expectedRevision: revision, accountId }, scope), "已移除成员", () => setConfirmation(null));
    } else {
      const action = confirmation.kind;
      void perform(() => groupController.leaveShared(groupId, action, revision, scope), action === "dissolve" ? "已解散协作群" : "已退出协作群");
    }
  }

  return <KeyboardViewport>
    <ManagementPage title="协作群设置" columns={false} onBack={() => { Keyboard.dismiss(); onClose(); }}>
      <ManagementGroup title="群成员">
        {view.members.map(member => <ManagementRow key={member.accountId} label={member.displayName}
          value={`${member.role === "owner" ? "群主" : "成员"}${member.accountId === active.accountId ? " · 你" : ""}`}
          {...(owner && member.role !== "owner" ? { disabled: busy, accessibilityLabel: `移除成员 ${member.displayName}`,
            onPress: () => { setError(null); setConfirmation({ kind: "member", member, revision: view.revision }); } } : {})} />)}
      </ManagementGroup>
      {owner ? <>
        <GroupTitleField title={title} disabled={!editable || fieldsChanged} onChange={value => changeFields({ title: value })} />
        <GroupMemberChoices members={choices} selectedIds={botIds} limit={BOT_GROUP_MAX_BOTS} minimum={1} disabled={!editable || fieldsChanged}
          onToggle={id => changeFields({ botIds: toggleMember(botIds, id) })} />
        {fieldsChanged ? <ActionButton label="群资料已更新，读取最新资料" onPress={() => setPatch(null)} />
          : <ActionButton label="保存群资料" variant="primary" disabled={!editable || !patch || !isBotSharedGroupTitle(title.trim()) || (patch.botIds !== undefined && !patch.botIds.length)} onPress={saveFields} />}
      </> : <ManagementGroup title="发言 Bot">
        {view.bots.length ? view.bots.map(bot => <ManagementRow key={bot.botId} label={bot.displayName} value={bot.ready ? "可用" : "暂不可用"}
          leading={<BotAvatar name={bot.displayName} avatar={bot.avatar} size={34} />} />) : <ManagementRow label="暂无 Bot" />}
      </ManagementGroup>}
      {replyDraft ? <>
        <GroupReplyOptions draft={replyDraft} disabled={!editable || !online || routingChanged} maxReplies={active.limits?.maxChainReplies ?? BOT_GROUP_MAX_CHAIN_REPLIES}
          onChange={change => { if (record) setRouting(previous => ({ revision: record.revision, routingMode: record.routingMode,
            maxChainReplies: record.maxChainReplies, ...previous, ...change })); }} />
        {owner && (routingChanged ? <ActionButton label="回复设置已更新，读取最新设置" onPress={() => setRouting(null)} />
          : <ActionButton label="保存回复设置" disabled={!editable || !online || !routing} onPress={saveRouting} />)}
      </> : <Hint>连接后可读取回复设置。</Hint>}
      {!online ? <ActionButton label="重新连接" size="sm" onPress={() => groupController.reconnect()} /> : null}
      <BotGroupPushSettings nodeId={view.nodeId} groupId={view.groupId} shared />
      {error && !confirmation ? <GroupNotice message={error} error /> : null}
      <ManagementGroup>
        {owner ? <ManagementRow label="管理邀请" onPress={onOpenInvites} disabled={busy} /> : null}
        <ManagementRow label="群共享记忆" onPress={onOpenMemory} disabled={busy || !online} />
        {owner ? <ManagementRow label="清空聊天记录" tone="danger" chevron={false} leading={<TrashIcon size={18} color={colors.danger} />} disabled={busy || !online}
          onPress={() => { Keyboard.dismiss(); setError(null); setConfirmation({ kind: "clear", revision: view.revision }); }} /> : null}
        <ManagementRow label={owner ? "解散协作群" : "退出协作群"} tone="danger" chevron={false} leading={<PowerIcon size={18} color={colors.danger} />} disabled={busy}
          onPress={() => { setError(null); setConfirmation({ kind: owner ? "dissolve" : "leave", revision: view.revision }); }} />
      </ManagementGroup>
    </ManagementPage>
    <CodexSheet visible={confirmation !== null} title={confirmationTitle} bottomInset={insets.bottom}
      onClose={() => { if (!busy) setConfirmation(null); }}>
      <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
        <Hint>{confirmation?.kind === "member" ? `移除「${confirmation.member.displayName}」后，此成员将失去对群聊和群共享记忆的访问权限。`
          : confirmation?.kind === "dissolve" ? `解散「${view.title}」后，所有成员将失去访问权限，群聊记录与群共享记忆将被清除。`
            : clearing ? `将永久删除「${view.title}」中全部 ${view.members.length} 位成员看到的聊天记录和群摘要。群共享记忆会保留。`
            : `退出「${view.title}」后，你将失去对群聊和群共享记忆的访问权限。`}</Hint>
        {clearing && active.chain ? <GroupNotice message="请等候或停止当前回复后再清空。" /> : null}
        {clearing && !online ? <GroupNotice message="连接协作群后才能清空。" /> : null}
        {error ? <GroupNotice message={error} error /> : null}
        <ActionButton label={busy ? "正在处理…" : clearing ? "确认清空" : `确认${confirmationTitle}`} variant="danger"
          disabled={busy || (clearing && !canClear)} onPress={remove} />
        <ActionButton label="取消" disabled={busy} onPress={() => setConfirmation(null)} />
      </View>
    </CodexSheet>
  </KeyboardViewport>;
}

export function BotSharedGroupInvitesScreen({ groupController, onClose }: { groupController: BotGroupStore; onClose: () => void }) {
  const { active, scope } = useSyncExternalStore(groupController.subscribe, groupController.getSnapshot);
  const [foreground, setForeground] = useState(() => AppState.currentState === "active");
  useEffect(() => {
    const subscription = AppState.addEventListener("change", state => setForeground(state === "active"));
    return () => subscription.remove();
  }, []);
  const view = active?.sharedView;
  const member = view?.members.find(item => item.accountId === active?.accountId);
  if (scope === null || !view || member?.role !== "owner" || !foreground) {
    return <ManagementPage title="管理邀请" onBack={onClose}><Hint>当前无法管理此协作群的邀请。</Hint></ManagementPage>;
  }
  return <InviteManager key={JSON.stringify([scope, view.groupId, view.groupEpoch, member.memberEpoch, member.accountEpoch])} groupController={groupController}
    scope={scope} groupId={view.groupId} revision={view.revision} onClose={onClose} />;
}

function InviteManager({ groupController, scope, groupId, revision, onClose }: {
  groupController: BotGroupStore; scope: number; groupId: string; revision: number; onClose: () => void;
}) {
  const clipboard = useAppStore(state => state.deps.pluginClipboard);
  const toast = useAppStore(state => state.showToast);
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [items, setItems] = useState<readonly BotSharedGroupInvite[] | null>(null);
  const [uses, setUses] = useState("1");
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(false);
  const sending = useRef(false);
  const maxUses = Number(uses);
  const validUses = Number.isInteger(maxUses) && maxUses >= 1 && maxUses <= BOT_SHARED_GROUP_INVITE_MAX_USES;

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; clipboard?.retire(); };
  }, [clipboard]);

  async function run(input: SharedBotGroupInviteAction) {
    if (sending.current || AppState.currentState !== "active") return;
    sending.current = true;
    setBusy(true);
    setError(null);
    setToken(null);
    try {
      const response = await groupController.invites(input, scope);
      if (mounted.current) { setItems(response.invites); setToken(response.token ?? null); }
    } catch (reason) {
      if (mounted.current) setError(groupErrorMessage(reason));
    } finally {
      sending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  useEffect(() => { void run({ action: "list", groupId }); }, [groupId]);

  function confirmRevoke(invite: BotSharedGroupInvite) {
    Alert.alert("撤销这条邀请？", `此邀请码已使用 ${invite.usedCount} / ${invite.maxUses} 次，到期时间为 ${formatLocalDateTime(invite.expiresAt)}。撤销后无法再用它加入协作群，已加入的成员和其他邀请不受影响。`, [
      { text: "取消", style: "cancel" },
      { text: "确认撤销", style: "destructive", onPress: () => {
        const { scope: currentScope, active } = groupController.getSnapshot();
        if (!mounted.current || currentScope !== scope || active?.groupId !== groupId || active.sharedRole !== "owner") return;
        if (active.sharedView?.revision !== revision || invite.expiresAt <= Date.now()) {
          setError("群资料已更新或邀请已过期，请刷新邀请后核对。");
          return;
        }
        void run({ action: "revoke", groupId, inviteId: invite.inviteId, expectedRevision: revision });
      } },
    ]);
  }

  function copy() {
    const state = groupController.getSnapshot();
    if (!clipboard || !token || !mounted.current || state.scope !== scope || state.active?.groupId !== groupId
      || state.active.sharedRole !== "owner" || AppState.currentState !== "active") return;
    void clipboard.copy(token, Date.now() + 3_000).then(
      () => { if (mounted.current) toast("已复制邀请码", "success"); },
      () => { if (mounted.current) setError("暂时无法复制邀请码，请重试。"); },
    );
  }

  return <KeyboardViewport>
    <ManagementPage title="管理邀请" onBack={onClose} columns={false}>
      <ManagementGroup title="可使用次数" hint={`每个邀请码可使用 1–${BOT_SHARED_GROUP_INVITE_MAX_USES} 次，有效期为 24 小时。`}>
        <TextInput accessibilityLabel="可使用次数" value={uses} onChangeText={setUses} keyboardType="number-pad" maxLength={2} editable={!busy}
          style={text(fonts.body, { color: colors.text, minHeight: 52, paddingHorizontal: metrics.space.md })} />
      </ManagementGroup>
      <ActionButton label="生成邀请码" variant="primary" disabled={!validUses || busy} onPress={() => {
        Keyboard.dismiss(); void run({ action: "create", groupId, expectedRevision: revision, maxUses });
      }} />
      {token ? <ManagementGroup title="新邀请码" hint="请复制后发给要邀请的成员。离开此页后将无法再次查看原码。">
        <ManagementRow label={token} />
        {clipboard ? <ManagementRow label="复制邀请码" leading={<CopyIcon size={18} />} chevron={false} onPress={copy} /> : null}
      </ManagementGroup> : null}
      <ManagementGroup title="邀请记录">
        {items?.map(invite => {
          const expired = invite.status === "expired" || invite.expiresAt <= Date.now();
          const usedUp = invite.usedCount === invite.maxUses;
          const status = invite.status === "revoked" ? "已撤销" : expired ? "已过期" : usedUp ? "已用完" : "有效";
          return <ManagementRow key={invite.inviteId} label={`${status} · 已使用 ${invite.usedCount} / ${invite.maxUses} 次`}
            subtitle={`到期时间 ${formatLocalDateTime(invite.expiresAt)}`}
            value={invite.status === "active" && !expired && !usedUp ? <ActionButton label="撤销" variant="danger" size="sm" style={{ minHeight: 44 }} disabled={busy}
              accessibilityLabel={`撤销邀请，已使用 ${invite.usedCount} / ${invite.maxUses} 次，到期时间 ${formatLocalDateTime(invite.expiresAt)}`}
              onPress={() => confirmRevoke(invite)} /> : null} />;
        })}
        {items?.length ? null : <ManagementRow label={busy ? "正在读取邀请…" : items ? "暂无邀请" : "尚未读取邀请"} />}
      </ManagementGroup>
      {error ? <GroupNotice message={error} error /> : null}
      <ActionButton label="刷新邀请" disabled={busy} onPress={() => void run({ action: "list", groupId })} />
    </ManagementPage>
  </KeyboardViewport>;
}
