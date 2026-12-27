import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Keyboard, Pressable, Text, TextInput, View } from "react-native";
import {
  BOT_GROUP_DEFAULT_CHAIN_REPLIES,
  BOT_GROUP_MIN_BOTS,
  BOT_GROUP_MAX_BOTS,
  BOT_GROUP_MAX_CHAIN_REPLIES,
  BOT_GROUP_MAX_TITLE,
  BOT_GROUP_ROUTING_MODES,
  BotError,
  parseBotGroupRpcArgs,
  type BotGroupCreateArgs,
  type BotGroupRoutingMode,
  type BotGroupSummary,
} from "@dsh-mobile/protocol";
import { duplicateMentionNames } from "../chat/group-mentions.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { groupErrorMessage, type ActiveBotGroup, type BotGroupStore, type BotGroupTarget } from "../store/bot-group-store.ts";
import { BotAvatar } from "../ui/codex/BotAvatar.tsx";
import { BotGroupPushSettings } from "../ui/codex/BotGroupPushSettings.tsx";
import { CheckIcon } from "../ui/codex/icons.tsx";
import { ManagementGroup, ManagementPage, ManagementRow } from "../ui/codex/ManagementPage.tsx";
import { ActionButton, Hint, Pill, text } from "../ui/codex/Primitives.tsx";
import { CodexSheet } from "../ui/codex/Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { KeyboardViewport } from "../ui/hooks/KeyboardViewport.tsx";
import { useScreenInsets } from "../ui/hooks/useScreenInsets.ts";

const ROUTING: Record<BotGroupRoutingMode, { label: string; subtitle: string }> = {
  auto: { label: "自动", subtitle: "安排适合的 Bot 回复，按需交给另一位成员。" },
  mention_only: { label: "仅 @", subtitle: "由消息中 @ 的 Bot 回复。" },
  all: { label: "全员", subtitle: "未使用 @ 时，按成员顺序回复，直到达到发言上限。" },
};

type GroupDraft = Required<BotGroupCreateArgs>;
type GroupSettings = GroupDraft & { revision: number };
type GroupRemoval = "bot/group/clear" | "bot/group/delete";

export interface MemberChoice {
  botId: string;
  displayName: string;
  avatar?: string | undefined;
  available: boolean;
}

export function ChoiceRow({ label, subtitle, leading, selected, disabled, onPress, role, order }: {
  label: string;
  subtitle?: string;
  leading?: ReactNode;
  selected: boolean;
  disabled: boolean;
  onPress: () => void;
  role: "radio" | "checkbox";
  order?: number;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityLabel={[label, subtitle, order ? `发言顺序 ${order}` : null].filter(Boolean).join("，")}
      accessibilityState={{ checked: selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row", alignItems: "center", gap: metrics.space.md,
        minHeight: 52, paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.sm,
        backgroundColor: pressed ? colors.bgRow : undefined, opacity: disabled ? 0.55 : 1,
      })}
    >
      {leading}
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>{label}</Text>
        {subtitle ? <Text style={text(fonts.small, { color: colors.textSecondary })}>{subtitle}</Text> : null}
      </View>
      <View style={{ width: 26, height: 26, alignItems: "center", justifyContent: "center", borderWidth: 1,
        borderRadius: role === "radio" ? 13 : 8, borderColor: selected ? colors.borderStrong : colors.border,
        backgroundColor: selected ? colors.bgPill : undefined }}>
        {selected && order ? <Text style={text(fonts.tiny, { color: colors.text, weight: "700" })}>{order}</Text>
          : selected ? <CheckIcon size={16} color={colors.text} /> : null}
      </View>
    </Pressable>
  );
}

export function GroupTitleField({ title, disabled, onChange }: { title: string; disabled: boolean; onChange: (value: string) => void }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <ManagementGroup title="群名">
      <TextInput
        accessibilityLabel="群名"
        value={title}
        onChangeText={onChange}
        maxLength={BOT_GROUP_MAX_TITLE}
        placeholder="输入群名"
        placeholderTextColor={colors.textTertiary}
        editable={!disabled}
        returnKeyType="done"
        style={text(fonts.body, { color: colors.text, minHeight: 52, paddingHorizontal: metrics.space.md })}
      />
    </ManagementGroup>
  );
}

export function GroupMemberChoices({ members, selectedIds, limit, minimum = BOT_GROUP_MIN_BOTS, disabled, onToggle }: {
  members: readonly MemberChoice[];
  selectedIds: readonly string[];
  limit: number;
  minimum?: number;
  disabled: boolean;
  onToggle: (botId: string) => void;
}) {
  const duplicates = duplicateMentionNames(members);
  return (
    <ManagementGroup title={`发言 Bot · ${selectedIds.length} / ${limit}`} hint={`选择同一节点的 ${minimum}–${limit} 位个人 Bot。数字表示全员模式的发言顺序。`}>
      {members.length ? members.map(member => {
        const order = selectedIds.indexOf(member.botId) + 1;
        return (
          <ChoiceRow
            key={member.botId}
            label={member.displayName}
            subtitle={[duplicates.has(member.displayName) && `同名成员 · 尾号 ${member.botId.slice(-4)}`, !member.available && "暂不可用"].filter(Boolean).join(" · ") || undefined}
            leading={<BotAvatar name={member.displayName} avatar={member.avatar} size={36} />}
            selected={order > 0}
            disabled={disabled || (!order && (!member.available || selectedIds.length >= limit))}
            role="checkbox"
            order={order}
            onPress={() => onToggle(member.botId)}
          />
        );
      }) : <ManagementRow label="暂无可选成员" />}
    </ManagementGroup>
  );
}

export function GroupReplyOptions({ draft, disabled, maxReplies, onChange }: {
  draft: Pick<GroupDraft, "routingMode" | "maxChainReplies">;
  disabled: boolean;
  maxReplies: number;
  onChange: (patch: Partial<Pick<GroupDraft, "routingMode" | "maxChainReplies">>) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <View style={{ gap: metrics.space.lg }}>
      <ManagementGroup title="回复方式">
        {BOT_GROUP_ROUTING_MODES.map(mode => (
          <ChoiceRow key={mode} {...ROUTING[mode]} role="radio" selected={draft.routingMode === mode}
            disabled={disabled} onPress={() => onChange({ routingMode: mode })} />
        ))}
      </ManagementGroup>
      <View style={{ gap: metrics.space.sm }}>
        <Text accessibilityRole="header" style={text(fonts.tiny, { color: colors.textSecondary, weight: "600", marginHorizontal: metrics.space.xs })}>
          每条消息最多发言次数
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.xs }}>
          {Array.from({ length: maxReplies }, (_, index) => index + 1).map(count => (
            <Pill key={count} tone={count === draft.maxChainReplies ? "active" : "idle"} accessibilityLabel={`最多 ${count} 次发言`}
              onPress={disabled ? undefined : () => onChange({ maxChainReplies: count })} style={{ minHeight: 44, minWidth: 44, justifyContent: "center" }}>
              <Text style={text(fonts.body, { color: colors.text, weight: count === draft.maxChainReplies ? "700" : "400" })}>{count}</Text>
            </Pill>
          ))}
        </View>
      </View>
    </View>
  );
}

export function GroupNotice({ message, error = false }: { message: string; error?: boolean }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: error ? colors.danger : colors.textSecondary })}>{message}</Text>;
}

export function toggleMember(ids: readonly string[], botId: string): readonly string[] {
  return ids.includes(botId) ? ids.filter(id => id !== botId) : [...ids, botId];
}

export function BotGroupCreateScreen({ groupController, onClose, onCreated }: {
  groupController: BotGroupStore;
  onClose: () => void;
  onCreated: (target: BotGroupTarget) => void;
}) {
  const { scope, nodes, refreshing, directoryError } = useSyncExternalStore(groupController.subscribe, groupController.getSnapshot);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [draft, setDraft] = useState<GroupDraft>({ title: "", botIds: [], routingMode: "auto", maxChainReplies: BOT_GROUP_DEFAULT_CHAIN_REPLIES });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resultUnknown, setResultUnknown] = useState(false);
  const submitting = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const availableNodes = nodes.filter(node => node.candidates.length >= BOT_GROUP_MIN_BOTS);
  const node = availableNodes.find(entry => entry.nodeId === selectedNode) ?? availableNodes[0];
  const members = node?.candidates.map(bot => ({ ...bot, available: true })) ?? [];
  const maxBots = node?.limits.maxBotsPerGroup ?? BOT_GROUP_MAX_BOTS;
  const maxReplies = node?.limits.maxChainReplies ?? BOT_GROUP_MAX_CHAIN_REPLIES;
  const fields: GroupDraft = {
    ...draft,
    title: draft.title.trim(),
    botIds: selectedNode === node?.nodeId ? draft.botIds.filter(id => members.some(bot => bot.botId === id)) : [],
    maxChainReplies: Math.min(draft.maxChainReplies, maxReplies),
  };
  const validated = parseBotGroupRpcArgs("bot/group/create", fields);
  const canCreate = scope !== null && !!node && !!validated && fields.botIds.length <= maxBots && !resultUnknown;

  function change(patch: Partial<GroupDraft>) {
    setDraft(previous => ({ ...previous, ...patch }));
    setError(null);
  }

  async function submit() {
    if (scope === null || !node || !validated || !canCreate || submitting.current || groupController.getSnapshot().scope !== scope) return;
    submitting.current = true;
    setBusy(true);
    setError(null);
    Keyboard.dismiss();
    const current = () => mounted.current && groupController.getSnapshot().scope === scope;
    try {
      const { group } = await groupController.create(node.nodeId, validated, scope);
      if (current()) onCreated({ nodeId: group.nodeId, groupId: group.groupId });
    } catch (err) {
      if (!current()) return;
      if (!(err instanceof BotError) || /^(?:transport\/|internal\/|protocol\/bad-frame)/.test(err.code)) {
        setResultUnknown(true);
      } else {
        setError(groupErrorMessage(err));
      }
    } finally {
      submitting.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <KeyboardViewport>
      <ManagementPage title="创建个人群" onBack={() => { Keyboard.dismiss(); onClose(); }} columns={false}>
        <GroupTitleField title={draft.title} disabled={busy || scope === null} onChange={title => change({ title })} />
        {node ? (
          <>
            <ManagementGroup title="Bot 节点">
              {availableNodes.length === 1 ? <ManagementRow label={node.label} /> : availableNodes.map(option => (
                <ChoiceRow key={option.nodeId} label={option.label} role="radio" selected={node.nodeId === option.nodeId} disabled={busy}
                  onPress={() => { if (node.nodeId !== option.nodeId) { setSelectedNode(option.nodeId); change({ botIds: [] }); } }} />
              ))}
            </ManagementGroup>
            <GroupMemberChoices members={members} selectedIds={fields.botIds} limit={maxBots} disabled={busy} onToggle={id => {
              setSelectedNode(node.nodeId);
              change({ botIds: toggleMember(fields.botIds, id) });
            }} />
            <GroupReplyOptions draft={fields} disabled={busy} maxReplies={maxReplies} onChange={change} />
          </>
        ) : (
          <GroupNotice message={refreshing ? "正在核对可用节点…" : directoryError ?? "需要同一支持群聊的节点上有至少两位已就绪的个人 Bot。"} />
        )}
        {resultUnknown ? <GroupNotice message="未能确认是否已创建。请返回群聊列表核对结果。" error /> : null}
        {error ? <GroupNotice message={error} error /> : null}
        <ActionButton label={busy ? "正在创建…" : "创建群聊"} variant="primary" disabled={busy || !canCreate} onPress={() => void submit()} />
      </ManagementPage>
    </KeyboardViewport>
  );
}

function settingsFrom({ group, members }: BotGroupSummary): GroupSettings {
  return { revision: group.revision, title: group.title, routingMode: group.routingMode, maxChainReplies: group.maxChainReplies,
    botIds: members.filter(member => member.status === "active").map(member => member.botId) };
}

function settingsChanges(base: GroupSettings, draft: GroupDraft): Partial<GroupDraft> {
  const title = draft.title.trim();
  return {
    ...(title !== base.title ? { title } : {}),
    ...(draft.routingMode !== base.routingMode ? { routingMode: draft.routingMode } : {}),
    ...(draft.maxChainReplies !== base.maxChainReplies ? { maxChainReplies: draft.maxChainReplies } : {}),
    ...(draft.botIds.length !== base.botIds.length || draft.botIds.some((id, index) => id !== base.botIds[index]) ? { botIds: draft.botIds } : {}),
  };
}

export function BotGroupSettingsScreen({ groupController, onClose, onOpenMemory, onDeleted }: {
  groupController: BotGroupStore;
  onClose: () => void;
  onOpenMemory: () => void;
  onDeleted: () => void;
}) {
  const { active, nodes, scope } = useSyncExternalStore(groupController.subscribe, groupController.getSnapshot);
  if (!active?.summary || scope === null) {
    return (
      <ManagementPage title="群聊设置" onBack={onClose}>
        <GroupNotice message={active?.error ?? (active?.state === "connecting" ? "正在读取群聊设置…" : "当前无法读取群聊设置。")} />
        {active?.state === "offline" ? <ActionButton label="重新连接" onPress={() => groupController.reconnect()} /> : null}
      </ManagementPage>
    );
  }
  const candidates = nodes.find(node => node.nodeId === active.nodeId)?.candidates ?? [];
  const members = new Map<string, MemberChoice>();
  for (const member of active.summary.members) {
    if (member.status === "active") members.set(member.botId, { ...member, available: member.ready });
  }
  for (const candidate of candidates) {
    members.set(candidate.botId, { ...candidate, available: members.get(candidate.botId)?.available ?? true });
  }
  return (
    <GroupSettingsForm key={`${scope}:${active.nodeId}:${active.groupId}`} groupController={groupController} scope={scope} active={active}
      latest={settingsFrom(active.summary)} members={members} onClose={onClose} onOpenMemory={onOpenMemory} onDeleted={onDeleted} />
  );
}

function GroupSettingsForm({ groupController, scope, active, latest, members, onClose, onOpenMemory, onDeleted }: {
  groupController: BotGroupStore;
  scope: number;
  active: ActiveBotGroup;
  latest: GroupSettings;
  members: ReadonlyMap<string, MemberChoice>;
  onClose: () => void;
  onOpenMemory: () => void;
  onDeleted: () => void;
}) {
  const showToast = useAppStore(state => state.showToast);
  const insets = useScreenInsets();
  const [base, setBase] = useState(latest);
  const [draft, setDraft] = useState<GroupDraft>(latest);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<GroupRemoval | null>(null);
  const submitting = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const maxBots = active.limits?.maxBotsPerGroup ?? BOT_GROUP_MAX_BOTS;
  const maxReplies = active.limits?.maxChainReplies ?? BOT_GROUP_MAX_CHAIN_REPLIES;
  const changes = settingsChanges(base, draft);
  const dirty = Object.keys(changes).length > 0;
  const advanced = latest.revision > base.revision;
  const needsReload = conflict || (advanced && dirty);
  const online = active.state === "online" && !!active.limits;
  const canEdit = online && !busy && !advanced && !conflict;
  const choices = [...members.values(), ...draft.botIds.filter(id => !members.has(id)).map(id => ({
    botId: id, displayName: active.summary?.members.find(member => member.botId === id)?.displayName ?? "已移除 Bot", available: false,
  }))];
  const invalidMembers = changes.botIds !== undefined && (changes.botIds.length < BOT_GROUP_MIN_BOTS || changes.botIds.length > maxBots
    || changes.botIds.some(id => !members.get(id)?.available));
  const invalidReplies = changes.maxChainReplies !== undefined && changes.maxChainReplies > maxReplies;
  const target = { nodeId: active.nodeId, groupId: active.groupId };
  const patch = parseBotGroupRpcArgs("bot/group/update", { groupId: target.groupId, expectedRevision: base.revision, ...changes });
  const canSave = canEdit && !needsReload && !!patch && !invalidMembers && !invalidReplies;
  const deleting = confirmation === "bot/group/delete";
  const canRemove = online && (deleting || !active.chain);

  useEffect(() => {
    if (advanced && !dirty && !conflict && !busy) {
      setBase(latest);
      setDraft(latest);
    }
  }, [advanced, busy, conflict, dirty, latest]);

  const current = () => {
    const snapshot = groupController.getSnapshot();
    return snapshot.scope === scope && snapshot.active?.nodeId === target.nodeId && snapshot.active.groupId === target.groupId;
  };

  function readLatest() {
    if (!online || !advanced) return;
    let botIds = latest.botIds;
    if (changes.botIds) {
      const retainedDraft = draft.botIds.filter(id => latest.botIds.includes(id) || !base.botIds.includes(id));
      const addedRemotely = latest.botIds.filter(id => !base.botIds.includes(id) && !retainedDraft.includes(id));
      botIds = [...retainedDraft, ...addedRemotely];
    }
    setBase(latest);
    setDraft({ ...latest, ...changes, botIds });
    setConflict(false);
    setError(null);
  }

  function change(patch: Partial<GroupDraft>) {
    setDraft(previous => ({ ...previous, ...patch }));
    setError(null);
  }

  async function save() {
    if (!canSave || !patch || submitting.current || !current()) return;
    const currentGroup = groupController.getSnapshot().active;
    if (currentGroup?.state !== "online" || currentGroup.summary?.group.revision !== base.revision) return;
    submitting.current = true;
    setBusy(true);
    setError(null);
    Keyboard.dismiss();
    try {
      const result = await groupController.update(target, patch);
      if (!current() || !mounted.current) return;
      const applied = settingsFrom(result);
      setBase(applied);
      setDraft(applied);
      showToast("群聊设置已保存", "success");
    } catch (err) {
      if (!current() || !mounted.current) return;
      if (err instanceof BotError && err.code === "group/conflict") setConflict(true);
      else setError(groupErrorMessage(err));
    } finally {
      submitting.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function remove() {
    if (!canRemove || !confirmation || submitting.current || !current()) return;
    const method = confirmation;
    submitting.current = true;
    setBusy(true);
    setError(null);
    try {
      await groupController.remove(target, method);
      if (!current()) return;
      if (method === "bot/group/delete") {
        showToast("已删除群聊", "success");
        onDeleted();
      } else if (mounted.current) {
        setConfirmation(null);
        showToast("已清空聊天记录", "success");
      }
    } catch (err) {
      if (current() && mounted.current) setError(groupErrorMessage(err));
    } finally {
      submitting.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function close() {
    Keyboard.dismiss();
    onClose();
  }

  return (
    <KeyboardViewport>
      <ManagementPage title="群聊设置" columns={false} onBack={close}>
        {!online ? <View style={{ gap: metrics.space.sm }}>
          <GroupNotice message={active.error ?? (active.state === "connecting" ? "正在读取群聊设置…" : "连接群聊后可修改设置。")} />
          {active.state === "offline" ? <ActionButton label="重新连接" size="sm" onPress={() => groupController.reconnect()} /> : null}
        </View> : null}
        <GroupTitleField title={draft.title} disabled={!canEdit} onChange={title => change({ title })} />
        <GroupMemberChoices members={choices} selectedIds={draft.botIds} limit={maxBots} disabled={!canEdit}
          onToggle={id => change({ botIds: toggleMember(draft.botIds, id) })} />
        <GroupReplyOptions draft={draft} disabled={!canEdit} maxReplies={maxReplies} onChange={change} />
        {needsReload ? <View style={{ gap: metrics.space.sm }}>
          <GroupNotice message="此群聊的设置已更新。读取最新设置后可继续编辑。" error />
          <ActionButton label="读取最新设置" size="sm" disabled={!online || !advanced || busy} onPress={readLatest} />
        </View> : null}
        {invalidMembers ? <GroupNotice message={`请保留 ${BOT_GROUP_MIN_BOTS}–${maxBots} 位可用成员。`} error /> : null}
        {invalidReplies ? <GroupNotice message={`此节点最多允许 ${maxReplies} 次发言。`} error /> : null}
        {error && !confirmation ? <GroupNotice message={error} error /> : null}
        <ActionButton label={busy && !confirmation ? "正在保存…" : "保存设置"} variant="primary" disabled={!canSave} onPress={() => void save()} />
        <BotGroupPushSettings nodeId={active.nodeId} groupId={active.groupId} shared={false} />
        <ManagementGroup>
          <ManagementRow label="群聊记忆" disabled={busy || !online} onPress={() => { Keyboard.dismiss(); onOpenMemory(); }} />
          <ManagementRow label="清空聊天记录" tone="danger" disabled={busy || !online} onPress={() => {
            Keyboard.dismiss(); setError(null); setConfirmation("bot/group/clear");
          }} />
          <ManagementRow label="删除群聊" tone="danger" disabled={busy || !online} onPress={() => {
            Keyboard.dismiss(); setError(null); setConfirmation("bot/group/delete");
          }} />
        </ManagementGroup>
      </ManagementPage>
      <CodexSheet visible={confirmation !== null} title={deleting ? "删除群聊" : "清空聊天记录"} bottomInset={insets.bottom}
        onClose={() => { if (!submitting.current) setConfirmation(null); }}>
        <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
          <Hint>{deleting ? `将永久删除「${latest.title}」及其聊天记录、摘要和群聊记忆。` : `将永久清空「${latest.title}」的聊天记录和摘要，群聊记忆将保留。`}</Hint>
          {!deleting && active.chain ? <GroupNotice message="请等候或停止当前回复后再清空。" /> : null}
          {error ? <GroupNotice message={error} error /> : null}
          <ActionButton label={busy ? "正在处理…" : deleting ? "确认删除" : "确认清空"} variant="danger"
            disabled={busy || !canRemove} onPress={() => void remove()} />
          <ActionButton label="取消" disabled={busy} onPress={() => setConfirmation(null)} />
        </View>
      </CodexSheet>
    </KeyboardViewport>
  );
}
