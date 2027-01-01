import { useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { BOT_TASK_PUSH_KINDS, isBotTaskPushKind, type BotFollowMode, type BotTaskPushKind, type DispatchWireTask } from "@dsh-mobile/protocol";
import { chatFollowProjection, followChoice, followMode, followTargets, phoneLevel, phoneLevels, type FollowPlans, type FollowTarget } from "../../chat/chat-follow.ts";
import { useAppStore } from "../../store/AppStoreProvider.tsx";
import type { BotCoordTimeline } from "../../store/bot-coord.ts";
import type { ActiveBotSessionSnapshot } from "../../store/bot-store.ts";
import { supportsTaskPush, unsupportedPlatformPush } from "../../store/platform-push.ts";
import { CodexSwitch } from "./Controls.tsx";
import { BellIcon, CheckIcon, ChevronRightIcon, ClockIcon, WaveIcon } from "./icons.tsx";
import { Hint, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { useCodexColors, useCodexFonts } from "./tokens.ts";

const labels: Record<BotTaskPushKind, string> = {
  "bot/task-milestone": "阶段进展（静默）", "bot/task-attention": "需要关注", "bot/task-result": "任务结果",
};
const chatLabels = { off: "关闭", quiet: "安静", key: "关键变化", detail: "详细进展", inherit: "使用 Bot 默认设置" };
const chatNotes = {
  off: "停止额外跟进，电脑任务继续执行", quiet: "需要你处理或遇到重要异常时汇报",
  key: "额外汇报已核实的重要成果和工作完成", detail: "增加主要执行阶段的汇报",
};
const pushLabels = ["关闭", "仅需处理", "关键提醒", "详细进展"];
const pushNotes = ["仅在应用内查看", "待处理事项和重要异常", "增加已核实的关键成果与整体完成提醒", "额外展示静默阶段通知"];
const noSubscription = () => () => {};
const empty = () => null;

export function useChatFollow(active: ActiveBotSessionSnapshot | null, tasks: readonly DispatchWireTask[], goals?: readonly BotCoordTimeline[], plans?: FollowPlans) {
  const coord = useAppStore(state => state.deps.botStore?.coord);
  const thread = active?.activeThreadId ?? active?.context?.threadId;
  const snapshot = useSyncExternalStore(coord?.subscribe ?? noSubscription, () => {
    const current = coord?.getSnapshot();
    return current && current.nodeId === active?.nodeId && current.botId === active.botId && current.threadId === thread ? current.chatFollow : undefined;
  });
  const waiting = active?.context?.chatFollow === true && !snapshot && !tasks.some(t => t.source.spaceId);
  return useMemo(() => chatFollowProjection(thread, snapshot, tasks, goals, plans, waiting), [thread, snapshot, tasks, goals, plans, waiting]);
}

function SettingRow({ title, note, icon, onPress, selected, disabled, compact }: {
  title: string; note?: string; icon?: ReactNode; onPress(): void; selected?: boolean; disabled?: boolean; compact?: boolean;
}) {
  const colors = useCodexColors(), fonts = useCodexFonts();
  return <Pressable accessibilityRole={selected === undefined ? "button" : "radio"}
    accessibilityState={{ disabled, checked: selected }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => ({ flexDirection: "row", gap: 13, alignItems: "center", minHeight: compact ? 48 : 54,
      paddingHorizontal: compact ? 12 : 19, paddingVertical: compact ? 8 : 10,
      backgroundColor: pressed ? colors.bgPill : "transparent", opacity: disabled ? 0.42 : 1 })}>
    {icon}
    <View style={{ flex: 1, gap: 2 }}>
      <Text style={text(fonts.body, { color: colors.text, weight: compact ? "600" : "400" })}>{title}</Text>
      {!!note && <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{note}</Text>}
    </View>
    {selected === undefined ? <ChevronRightIcon size={15} color={colors.text} />
      : selected ? <CheckIcon size={16} color={colors.replyActionInk} />
        : <View style={{ width: 14, height: 14, borderRadius: 7, borderWidth: 1.25, borderColor: colors.text }} />}
  </Pressable>;
}

export function TaskFollowSettings(target: FollowTarget) {
  return <BotTaskPushSettings target={target} />;
}

export function BotTaskPushSettings({ nodeId, botId, target }: { nodeId?: string; botId?: string; target?: FollowTarget } = {}) {
  const { platformPush: push, botStore } = useAppStore(state => state.deps);
  const navigate = useAppStore(state => state.navigate);
  const toast = useAppStore(state => state.showToast);
  const status = useSyncExternalStore(push?.subscribe ?? noSubscription, push?.getSnapshot ?? unsupportedPlatformPush);
  const context = useSyncExternalStore(botStore?.subscribe ?? noSubscription, () => {
    const active = botStore?.getSnapshot().active;
    return active?.connectionState === "connected" && !active.offlineReadOnly ? active.context : null;
  });
  const coord = useSyncExternalStore(botStore?.coord?.subscribe ?? noSubscription, botStore?.coord?.getSnapshot ?? empty);
  const turn = target && ("task" in target ? target.task.source.turnId : "turnId" in target ? target.turnId : undefined);
  const dispatch = botStore?.privateDispatch;
  const plan = useSyncExternalStore(listener => turn && dispatch ? dispatch.subscribe(listener) : () => {},
    () => turn ? dispatch?.getSnapshot().plans[turn] : undefined);
  const [panel, setPanel] = useState<"chat" | "push" | "nested" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const saving = useRef(false);
  const colors = useCodexColors(), fonts = useCodexFonts();
  if (!context || (nodeId && context.nodeId !== nodeId) || (botId && context.botId !== botId)) return null;
  const canPush = !!push && !!status.taskPush && supportsTaskPush(context);
  const prefs = context.chatFollow && coord?.online && coord.nodeId === context.nodeId && coord.botId === context.botId
    && coord.threadId === (botStore?.getSnapshot().active?.activeThreadId ?? context.threadId) ? coord.chatFollow : undefined;
  if (target && (!prefs || prefs.threadId !== ("task" in target ? target.task.source.threadId : target.threadId))) return null;
  if (!prefs && !canPush) return null;
  const targets = followTargets(target, plan ? { [plan.turnId]: plan } : undefined);
  const value = prefs && followMode(prefs, targets);
  const pref = status.botPreferences?.find(p => p.nodeId === context.nodeId && p.botId === context.botId);
  const enabled = pref?.kinds.filter(isBotTaskPushKind) ?? [];
  const level = phoneLevel(enabled);
  const close = () => { setPanel(panel === "nested" ? "chat" : null); setError(false); };
  const change = async (mode: BotFollowMode | readonly BotTaskPushKind[]) => {
    if (saving.current || botStore?.getSnapshot().active?.context !== context) return;
    saving.current = true;
    setBusy(true);
    try {
      const ok = typeof mode === "string" ? prefs && await botStore?.coord.changeChatFollow(prefs, targets[0]!, mode)
        : canPush && await push.setTaskPushKinds(context, mode);
      if (botStore?.getSnapshot().active?.context !== context) return;
      if (!ok) { setError(true); return; }
      close();
      if (typeof mode === "string") toast("跟进方式已更新", "success");
    } catch { setError(true); }
    finally { saving.current = false; setBusy(false); }
  };
  const allowed = (kind: BotTaskPushKind) => (kind === "bot/task-milestone" ? status.milestoneStatus : status.notifications) === "enabled";
  // Preserve independent legacy selections until a level is explicitly chosen on a compatible node.
  if (!context.chatFollow) return canPush ? <View>
    <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>任务通知</Text>
    {BOT_TASK_PUSH_KINDS.map(kind => <View key={kind} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
      <Text style={text(fonts.body, { color: colors.text })}>{labels[kind]}{allowed(kind) ? "" : " · 系统已关闭"}</Text>
      <CodexSwitch accessibilityLabel={labels[kind]} value={enabled.includes(kind)} disabled={busy || (!allowed(kind) && !enabled.includes(kind))}
        onValueChange={checked => void change(checked ? [...enabled, kind] : enabled.filter(k => k !== kind))} />
    </View>)}
    <Hint>{error ? "暂时无法更新，请检查连接和推送支持。" : enabled.length && !pref?.synced ? "任务通知待同步" : "通知受系统权限、勿扰和后台限制影响。"}</Hint>
  </View> : null;
  const pushRow = (nested: boolean) => canPush && <SettingRow compact={!nested} title="手机任务通知"
    icon={<BellIcon size={19} color={colors.textSecondary} />} note={pushLabels[level] ?? enabled.map(k => labels[k]).join("、")}
    onPress={() => setPanel(nested ? "nested" : "push")} />;
  const chat = panel === "chat";
  const title = target ? "本次工作跟进" : "聊天主动跟进";
  const modes: BotFollowMode[] = target ? ["inherit", "off", "quiet", "key", "detail"] : ["quiet", "key", "detail"];
  const chosen = prefs && followChoice(prefs, targets);
  return <View>
    {!target && <Text style={text(fonts.small, { color: colors.textSecondary, marginBottom: 4 })}>工作与任务</Text>}
    <View style={target ? undefined : { borderRadius: 16, backgroundColor: colors.bgElevated }}>
      {value && <SettingRow compact title={target ? "跟进方式" : title} note={chatLabels[value]}
        icon={target ? undefined : <WaveIcon size={19} color={colors.textSecondary} />} onPress={() => setPanel("chat")} />}
      {!target && pushRow(false)}
    </View>
    {!target && pref && !pref.synced && <Hint>任务通知待同步</Hint>}
    <CodexSheet visible={!!panel} onClose={close} bottomInset={0} title={chat ? title : "手机任务通知"}>
      {chat && prefs ? <>
        {modes.map(mode => <SettingRow key={mode} title={chatLabels[mode]} selected={mode === chosen} disabled={busy}
          icon={mode === "inherit" ? <ClockIcon size={19} /> : undefined}
          note={mode === "inherit" ? chatLabels[followMode(prefs, ["bot"])] : chatNotes[mode]} onPress={() => void change(mode)} />)}
        {pushRow(true)}
      </> : canPush ? <>
        {phoneLevels.map((kinds, i) => <SettingRow key={i} title={pushLabels[i]!} note={pushNotes[i]} selected={i === level}
          disabled={busy || kinds.some(kind => !enabled.includes(kind) && !allowed(kind))} onPress={() => void change(kinds)} />)}
        <SettingRow title="通知与后台" note="免打扰和隐私显示" icon={<BellIcon size={19} color={colors.textSecondary} />}
          onPress={() => { setPanel(null); navigate({ name: "settings_notifications" }); }} />
      </> : null}
      {error && <Hint>暂时无法更新，请检查连接和推送支持。</Hint>}
    </CodexSheet>
  </View>;
}
