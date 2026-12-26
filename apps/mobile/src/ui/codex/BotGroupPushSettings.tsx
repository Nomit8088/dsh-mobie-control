/**
 * Group push notification switches + per-group local mute control (CET-19 Stage 2: D1, D2).
 *
 * - Personal groups (`shared: false`): reply completion (`bot/group-message`) + confirm cards (`bot/group-confirm-request`).
 * - Shared collaboration groups (`shared: true`): D1 strict — ONLY `@me` or human messages notify;
 *   Bot non-`@me` replies never disturb. Supports muted `@me` bypass (`allowMention`).
 */
import { useState, useSyncExternalStore } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { BotGroupPushKind } from "@dsh-mobile/protocol";

import { useAppStore } from "../../store/AppStoreProvider.tsx";
import {
  DEFAULT_NOTIFICATION_PREFS,
  groupTargetKey,
} from "../../store/notification-prefs.ts";
import { unsupportedPlatformPush } from "../../store/platform-push.ts";
import { getBotPushAvailabilityHint } from "./BotPushSettings.tsx";
import { CodexSwitch } from "./Controls.tsx";
import { Hint, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

const PERSONAL_GROUP_KINDS: readonly BotGroupPushKind[] = [
  "bot/group-message",
  "bot/group-confirm-request",
];

const SHARED_GROUP_KINDS: readonly BotGroupPushKind[] = [
  "bot/group-message",
  "bot/group-mention",
];

const GROUP_KIND_LABELS: Readonly<Record<BotGroupPushKind, string>> = Object.freeze({
  "bot/group-message": "新消息提醒",
  "bot/group-mention": "@我 提醒",
  "bot/group-confirm-request": "确认请求",
});

const noSubscription = () => () => {};
const emptyPrefs = () => DEFAULT_NOTIFICATION_PREFS;

export function toggleBotGroupPushKind(
  current: readonly BotGroupPushKind[],
  kind: BotGroupPushKind,
  enabled: boolean,
  shared: boolean,
): BotGroupPushKind[] {
  const allowed = shared ? SHARED_GROUP_KINDS : PERSONAL_GROUP_KINDS;
  const next = new Set<BotGroupPushKind>(current.filter(item => allowed.includes(item)));
  if (enabled && allowed.includes(kind)) next.add(kind);
  else next.delete(kind);
  return allowed.filter(item => next.has(item));
}

export function BotGroupPushSettings({
  nodeId,
  groupId,
  shared,
}: {
  nodeId: string;
  groupId: string;
  shared: boolean;
}) {
  const { platformPush: push, notificationPrefs } = useAppStore((state) => state.deps);
  const status = useSyncExternalStore(
    push?.subscribe ?? noSubscription,
    push?.getSnapshot ?? unsupportedPlatformPush,
  );
  const prefs = useSyncExternalStore(
    notificationPrefs?.subscribe ?? noSubscription,
    notificationPrefs?.getSnapshot ?? emptyPrefs,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const colors = useCodexColors();
  const fonts = useCodexFonts();

  if (!nodeId || !groupId) return null;

  const allowedKinds = shared ? SHARED_GROUP_KINDS : PERSONAL_GROUP_KINDS;
  const pref = status.groupPreferences?.find(
    (entry) => entry.nodeId === nodeId && entry.groupId === groupId && entry.shared === shared,
  );
  const enabledKinds = pref?.kinds.filter(kind => allowedKinds.includes(kind)) ?? [];
  const availability = getBotPushAvailabilityHint(status, Boolean(push));
  const targetKey = groupTargetKey(nodeId, groupId, shared);
  const muteRule = prefs.mutedTargets[targetKey];
  const muted = muteRule?.muted === true;
  const allowMention = muteRule?.allowMention === true;
  const muteDisabled = !notificationPrefs || prefs.scope === null;

  const changeKind = async (kind: BotGroupPushKind, checked: boolean) => {
    if (!push || busy) return;
    setBusy(true);
    setError(false);
    try {
      const next = toggleBotGroupPushKind(enabledKinds, kind, checked, shared);
      const ok = await push.syncGroupPreferences(nodeId, groupId, shared, next);
      setError(!ok);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  const toggleMute = (checked: boolean) => {
    if (!notificationPrefs || prefs.scope === null) return;
    notificationPrefs.setTargetMuted(
      targetKey,
      checked ? { muted: true, ...(shared && allowMention ? { allowMention: true } : {}) } : null,
    );
  };

  const toggleAllowMention = (checked: boolean) => {
    if (!notificationPrefs || prefs.scope === null || !muted) return;
    notificationPrefs.setTargetMuted(targetKey, { muted: true, allowMention: checked });
  };

  const hintText = error
    ? "暂时无法更新群推送设置，请检查连接和推送支持。"
    : enabledKinds.length > 0 && !pref?.synced && availability.canEnable
      ? "群消息推送待同步"
      : availability.hint;

  return (
    <View style={styles.section}>
      <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>群消息通知</Text>
      {shared ? (
        <Hint>多人协作群仅 @我 或真人消息提醒，Bot 普通发言不打扰。</Hint>
      ) : null}
      <View style={styles.rows}>
        <View style={styles.row}>
          <View style={styles.labelCol}>
            <Text style={text(fonts.body, { color: colors.text })}>本机静音</Text>
            <Text style={text(fonts.micro, { color: colors.textSecondary })}>
              静音期间仍累加未读灰点，不弹窗不响铃
            </Text>
          </View>
          <CodexSwitch
            accessibilityLabel="群聊本机静音"
            value={muted}
            disabled={muteDisabled}
            onValueChange={toggleMute}
          />
        </View>
        {shared && muted ? (
          <View style={styles.row}>
            <View style={styles.labelCol}>
              <Text style={text(fonts.body, { color: colors.text })}>仍允许 @我 提醒</Text>
              <Text style={text(fonts.micro, { color: colors.textSecondary })}>
                被其他成员 @ 时穿透本机静音
              </Text>
            </View>
            <CodexSwitch
              accessibilityLabel="静音时仍允许 @我 提醒"
              value={allowMention}
              disabled={muteDisabled}
              onValueChange={toggleAllowMention}
            />
          </View>
        ) : null}
        {allowedKinds.map((kind) => {
          const checked = enabledKinds.includes(kind);
          const disabled = busy || !push || (!availability.canEnable && !checked);
          const label = shared && kind === "bot/group-message" ? "真人新消息提醒" : GROUP_KIND_LABELS[kind];
          return (
            <View key={kind} style={styles.row}>
              <Text style={text(fonts.body, { color: colors.text })}>
                {label}
                {!availability.canEnable && push ? " · 暂不可用" : ""}
              </Text>
              <CodexSwitch
                accessibilityLabel={label}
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
    gap: metrics.space.sm,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: metrics.space.md,
    minHeight: 48,
  },
  labelCol: {
    flex: 1,
    gap: 2,
  },
});
