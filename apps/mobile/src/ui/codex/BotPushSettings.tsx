/**
 * Normal Bot push notification switches + per-Bot local mute control (CET-19: D2, D4).
 *
 * Distinct from `BotTaskPushSettings.tsx` (which manages the 3 task push kinds when
 * `taskPush` is negotiated):
 *  - Normal push kinds (`bot/turn-ended`, `bot/confirm-request`, `bot/schedule-fired`)
 *    call `platformPush.syncBotPreferences(nodeId, botId, nextNormalKinds)`, which
 *    preserves any task push kinds atomically inside `PlatformPush`.
 *  - Local mute writes directly to `notificationPrefs.setTargetMuted(botTargetKey(...))`
 *    and stays usable even when Android notification permissions are off or FCM is unavailable.
 */
import { useState, useSyncExternalStore } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { BotPushKind } from "@dsh-mobile/protocol";

import { useAppStore } from "../../store/AppStoreProvider.tsx";
import {
  botTargetKey,
  DEFAULT_NOTIFICATION_PREFS,
} from "../../store/notification-prefs.ts";
import {
  type PlatformPushSnapshot,
  unsupportedPlatformPush,
} from "../../store/platform-push.ts";
import { CodexSwitch } from "./Controls.tsx";
import { Hint, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export const BOT_NORMAL_PUSH_KINDS = [
  "bot/turn-ended",
  "bot/confirm-request",
  "bot/schedule-fired",
] as const;

export type BotNormalPushKind = (typeof BOT_NORMAL_PUSH_KINDS)[number];

export const BOT_NORMAL_PUSH_LABELS: Readonly<Record<BotNormalPushKind, string>> = Object.freeze({
  "bot/turn-ended": "回合完成",
  "bot/confirm-request": "确认请求",
  "bot/schedule-fired": "定时简报",
});

const noSubscription = () => () => {};
const emptyPrefs = () => DEFAULT_NOTIFICATION_PREFS;

export function isBotNormalPushKind(kind: BotPushKind): kind is BotNormalPushKind {
  return (BOT_NORMAL_PUSH_KINDS as readonly string[]).includes(kind);
}

export function toggleBotNormalPushKind(
  current: readonly BotNormalPushKind[],
  kind: BotNormalPushKind,
  enabled: boolean,
): BotNormalPushKind[] {
  const next = new Set<BotNormalPushKind>(current);
  if (enabled) next.add(kind);
  else next.delete(kind);
  return BOT_NORMAL_PUSH_KINDS.filter((item) => next.has(item));
}

export interface BotPushAvailability {
  readonly canEnable: boolean;
  readonly hint: string;
}

export function getBotPushAvailabilityHint(
  status: PlatformPushSnapshot,
  hasPush: boolean,
): BotPushAvailability {
  if (!hasPush) {
    return { canEnable: false, hint: "当前设备暂不支持独立推送，本机静音仍可独立使用。" };
  }
  if (status.notifications === "appNotificationsDisabled") {
    return { canEnable: false, hint: "系统通知已关闭，请在系统设置开启后接收推送。" };
  }
  if (status.notifications === "channelDisabled") {
    return { canEnable: false, hint: "独立推送通道已关闭，请在系统设置中开启。" };
  }
  if (status.nativeStatus === "playServicesUnavailable") {
    return { canEnable: false, hint: "Google Play 服务不可用，独立推送暂不可用。" };
  }
  if (status.nativeStatus === "storageUnavailable") {
    return { canEnable: false, hint: "本机推送状态暂不可读，请稍后重试。" };
  }
  if (status.nativeStatus === "unsupported" || status.nativeStatus === "notConfigured" || status.status === "unsupported") {
    return { canEnable: false, hint: "独立推送当前不可用，本机静音仍可独立使用。" };
  }
  if (status.status === "checking") {
    return { canEnable: false, hint: "正在核对推送通道…" };
  }
  if (status.notifications !== "enabled") {
    return { canEnable: false, hint: "请先在系统设置中开启通知权限。" };
  }
  return { canEnable: true, hint: "通知受系统权限、免打扰和后台限制影响。" };
}

export function BotPushSettings({ nodeId, botId }: { nodeId?: string; botId?: string } = {}) {
  const { platformPush: push, botStore, notificationPrefs } = useAppStore((state) => state.deps);
  const status = useSyncExternalStore(
    push?.subscribe ?? noSubscription,
    push?.getSnapshot ?? unsupportedPlatformPush,
  );
  const prefs = useSyncExternalStore(
    notificationPrefs?.subscribe ?? noSubscription,
    notificationPrefs?.getSnapshot ?? emptyPrefs,
  );
  const activeTarget = useSyncExternalStore(botStore?.subscribe ?? noSubscription, () => {
    const active = botStore?.getSnapshot().active;
    return active ? `${active.nodeId}\0${active.botId}` : "";
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const colors = useCodexColors();
  const fonts = useCodexFonts();

  const [activeNodeId = "", activeBotId = ""] = activeTarget ? activeTarget.split("\0") : [];
  const resolvedNodeId = nodeId || activeNodeId;
  const resolvedBotId = botId || activeBotId;
  if (!resolvedNodeId || !resolvedBotId) return null;

  const pref = status.botPreferences?.find(
    (entry) => entry.nodeId === resolvedNodeId && entry.botId === resolvedBotId,
  );
  const enabledNormal = pref?.kinds.filter(isBotNormalPushKind) ?? [];
  const availability = getBotPushAvailabilityHint(status, Boolean(push));
  const targetKey = botTargetKey(resolvedNodeId, resolvedBotId);
  const muted = prefs.mutedTargets[targetKey]?.muted === true;
  const muteDisabled = !notificationPrefs || prefs.scope === null;

  const changeKind = async (kind: BotNormalPushKind, checked: boolean) => {
    if (!push || busy) return;
    setBusy(true);
    setError(false);
    try {
      const next = toggleBotNormalPushKind(enabledNormal, kind, checked);
      const ok = await push.syncBotPreferences(resolvedNodeId, resolvedBotId, next);
      setError(!ok);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  const toggleMute = (checked: boolean) => {
    if (!notificationPrefs || prefs.scope === null) return;
    notificationPrefs.setTargetMuted(targetKey, checked ? { muted: true } : null);
  };

  const hintText = error
    ? "暂时无法更新推送设置，请检查连接和推送支持。"
    : enabledNormal.length > 0 && !pref?.synced && availability.canEnable
      ? "消息推送待同步"
      : availability.hint;

  return (
    <View style={styles.section}>
      <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>消息通知</Text>
      <View style={styles.rows}>
        <View style={styles.row}>
          <View style={styles.labelCol}>
            <Text style={text(fonts.body, { color: colors.text })}>本机静音</Text>
            <Text style={text(fonts.micro, { color: colors.textSecondary })}>
              静音期间仍累加未读灰点，不弹窗不响铃
            </Text>
          </View>
          <CodexSwitch
            accessibilityLabel="Bot 本机静音"
            value={muted}
            disabled={muteDisabled}
            onValueChange={toggleMute}
          />
        </View>
        {BOT_NORMAL_PUSH_KINDS.map((kind) => {
          const checked = enabledNormal.includes(kind);
          const disabled = busy || !push || (!availability.canEnable && !checked);
          return (
            <View key={kind} style={styles.row}>
              <Text style={text(fonts.body, { color: colors.text })}>
                {BOT_NORMAL_PUSH_LABELS[kind]}
                {!availability.canEnable && push ? " · 暂不可用" : ""}
              </Text>
              <CodexSwitch
                accessibilityLabel={BOT_NORMAL_PUSH_LABELS[kind]}
                value={checked}
                disabled={disabled}
                onValueChange={(value) => void changeKind(kind, value)}
              />
            </View>
          );
        })}
      </View>
      <Hint>{hintText}</Hint>
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: metrics.space.xs,
  },
  rows: {
    gap: metrics.space.xs,
  },
  row: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: metrics.space.md,
  },
  labelCol: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
});
