import { useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { BOT_TASK_PUSH_KINDS, isBotTaskPushKind, type BotTaskPushKind } from "@dsh-mobile/protocol";
import { useAppStore } from "../../store/AppStoreProvider.tsx";
import { supportsTaskPush, unsupportedPlatformPush } from "../../store/platform-push.ts";
import { CodexSwitch } from "./Controls.tsx";
import { Hint, text } from "./Primitives.tsx";
import { useCodexColors, useCodexFonts } from "./tokens.ts";

const labels: Record<BotTaskPushKind, string> = {
  "bot/task-milestone": "阶段进展（静默）",
  "bot/task-attention": "需要关注",
  "bot/task-result": "任务结果",
};
const noSubscription = () => () => {};

export function BotTaskPushSettings({ nodeId, botId }: { nodeId?: string; botId?: string } = {}) {
  const { platformPush: push, botStore } = useAppStore(state => state.deps);
  const status = useSyncExternalStore(push?.subscribe ?? noSubscription, push?.getSnapshot ?? unsupportedPlatformPush);
  const context = useSyncExternalStore(botStore?.subscribe ?? noSubscription, () => {
    const active = botStore?.getSnapshot().active;
    return active?.connectionState === "connected" && !active.offlineReadOnly ? active.context : null;
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  if (!push || !status.taskPush || !supportsTaskPush(context) || (nodeId && context.nodeId !== nodeId) || (botId && context.botId !== botId)) return null;
  const pref = status.botPreferences?.find(p => p.nodeId === context.nodeId && p.botId === context.botId);
  const enabled = pref?.kinds.filter(isBotTaskPushKind) ?? [];
  const change = async (kind: BotTaskPushKind, checked: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      const next = checked ? [...enabled, kind] : enabled.filter(k => k !== kind);
      setError(!await push.setTaskPushKinds(context, next));
    } catch { setError(true); }
    finally { setBusy(false); }
  };
  return <View>
    <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>任务通知</Text>
    {BOT_TASK_PUSH_KINDS.map(kind => {
      const allowed = (kind === "bot/task-milestone" ? status.milestoneStatus : status.notifications) === "enabled";
      return <View key={kind} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={text(fonts.body, { color: colors.text })}>{labels[kind]}{allowed ? "" : " · 系统已关闭"}</Text>
        <CodexSwitch accessibilityLabel={labels[kind]} value={enabled.includes(kind)} disabled={busy || (!allowed && !enabled.includes(kind))}
          onValueChange={value => void change(kind, value)} />
      </View>;
    })}
    <Hint>{error ? "暂时无法更新，请检查连接和推送支持。" : enabled.length && !pref?.synced ? "任务通知待同步" : "通知受系统权限、勿扰和后台限制影响。"}</Hint>
  </View>;
}
