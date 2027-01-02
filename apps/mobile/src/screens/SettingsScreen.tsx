import { platformPushStatusLabel, unsupportedPlatformPush } from "../store/platform-push.ts";
import { summarizeAccountWebhooks } from "../store/platform-webhooks.ts";
import type { WebhookView } from "@dsh-mobile/protocol";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Image, Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions } from "react-native";

import whaleMark from "../../assets/brand/whale-maid.png";
import { useNotificationSettings } from "../native/notification-settings.ts";
import {
  PRIVATE_CHAT_V2, REPLY_ACTIONS, DISPATCH_CONFIG, effectivePrivateChat, getPrivateChatSettings,
  privateChatBuild, savePrivateChatSetting, subscribePrivateChatSettings,
} from "../chat/private-chat-variant.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { emptyPlatformBackground, type PlatformBackgroundServiceState } from "../store/platform-background.ts";
import { noComputersSubscription } from "../store/platform-computers.ts";
import { DEFAULT_NOTIFICATION_PREFS, type NotificationPrivacyMode } from "../store/notification-prefs.ts";
import type { AppEventStreamSnapshot } from "../transport/app-event-stream.ts";
import {
  AVATAR_PRESETS,
  DEFAULT_ASSISTANT_NAME,
  DEFAULT_AVATAR_PRESET,
  MAX_ASSISTANT_NAME_LENGTH,
  normalizeAssistantName,
  resolveAssistantDisplayName,
} from "../theme/appearance-identity.ts";
import { pickCustomAvatarImage } from "../theme/avatar-picker.ts";
import {
  TERMINAL_CURSOR_OPTIONS,
  TERMINAL_FONT_SIZE_OPTIONS,
  TERMINAL_THEME_OPTIONS,
  resolveTerminalFontMetrics,
  resolveTerminalPalette,
  type TerminalCursorStyle,
  type TerminalFontSizeId,
} from "../theme/terminal-themes.ts";
import { type FontScaleName, type ThemeMode } from "../theme/types.ts";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { AvatarPortrait } from "../ui/brand/AvatarPortrait.tsx";
import { SessionAvatar } from "../ui/brand/SessionAvatar.tsx";
import { DiagnosticsCard } from "../ui/codex/DiagnosticsCard.tsx";
import { AlertCircleIcon, BellIcon, GearIcon, InfoIcon, LaptopIcon, PhoneIcon, RefreshIcon, SuccessIcon, SunIcon } from "../ui/codex/icons.tsx";
import { ManagementGroup, ManagementHero, ManagementPage, ManagementRow } from "../ui/codex/ManagementPage.tsx";
import { ActionButton, Card, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts, useCodexFontScale } from "../ui/codex/tokens.ts";
import { resolveLayoutFrame } from "../ui/hooks/layout-frame.ts";
import { useScreenInsets } from "../ui/hooks/useScreenInsets.ts";
import { AppUpdateCard } from "../update/AppUpdateCard.tsx";
import { APP_BUILD_LABEL, APP_VERSION_FALLBACK } from "../version.ts";

const THEME_OPTIONS = [
  { value: "system", label: "跟随系统" },
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
] as const;

const FONT_OPTIONS = [
  { value: "small", label: "小" },
  { value: "standard", label: "标准" },
  { value: "large", label: "大" },
] as const;

const CHANNELS = [
  ["cetus-session-results", "会话结果"],
  ["cetus-interactions", "审批、提问与手机授权"],
  ["cetus-bot-messages", "Bot 与群聊消息"],
  ["cetus-background-connection", "后台连接状态"],
  ["cetus-phone-control", "手机查看与操作"],
] as const;

export const PRIVACY_MODE_OPTIONS = [
  { value: "source", label: "显示来源与事件类型" },
  { value: "hidden", label: "隐藏来源" },
] as const;

const MINUTES_PER_DAY = 24 * 60;
const emptyNotificationPrefs = () => DEFAULT_NOTIFICATION_PREFS;
const emptyEventStream: AppEventStreamSnapshot = {
  status: "idle",
  lastSeq: 0,
  accountId: null,
  registrationId: null,
  truncated: false,
};
const getEmptyEventStream = () => emptyEventStream;

const EVENT_STREAM_STATUS_LABELS: Record<AppEventStreamSnapshot["status"], string> = {
  idle: "待连接",
  probing: "检测中…",
  connecting: "正在连接…",
  connected: "实时消息已连接",
  unsupported: "当前 Gateway 暂不支持",
  stopped: "已停止",
};

export function formatMinuteOfDay(minute: number): string {
  const safe = Number.isFinite(minute) ? Math.trunc(minute) : 0;
  const wrapped = ((safe % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const hh = String(Math.floor(wrapped / 60)).padStart(2, "0");
  const mm = String(wrapped % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function shiftMinuteOfDay(minute: number, deltaMinutes: number): number {
  const safe = Number.isFinite(minute) ? Math.trunc(minute) : 0;
  const delta = Number.isFinite(deltaMinutes) ? Math.trunc(deltaMinutes) : 0;
  return (((safe + delta) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
}

export function formatQuietHoursRange(startMinute: number, endMinute: number): string {
  const start = formatMinuteOfDay(startMinute);
  const end = formatMinuteOfDay(endMinute);
  if (start === end) return `${start} – ${end}（起止相同，暂未生效）`;
  return startMinute > endMinute ? `${start} – ${end}（跨午夜）` : `${start} – ${end}`;
}

const SERVICE_LABELS: Record<PlatformBackgroundServiceState["status"], string> = {
  off: "未运行", starting: "正在启动…", running: "运行中", stopping: "正在停止…", stopped: "已停止", restricted: "受限",
};

const SERVICE_REASONS: Record<NonNullable<PlatformBackgroundServiceState["reason"]>, string> = {
  notForeground: "请打开 App 以启动后台服务",
  backgroundRestricted: "Android 限制了后台运行",
  platformFence: "等待电脑连接并核实授权",
  userStopped: "用户已停止服务",
  startDenied: "Android 阻止了服务启动",
  startFailed: "后台服务启动失败",
};

const SETTINGS_MENU_MAX_WIDTH = 800;
const SETTINGS_MENU_COLUMN_MIN_WIDTH = 230;

export function SettingsScreen() {
  const back = useAppStore((state) => state.back);
  const navigate = useAppStore((state) => state.navigate);
  const version = useAppStore((state) => state.appVersion) ?? APP_VERSION_FALLBACK;
  const { width, height, fontScale: systemFontScale } = useWindowDimensions();
  const { landscape } = resolveLayoutFrame(width, height);
  const { left, right } = useScreenInsets();
  const appFontScale = useCodexFontScale();
  const menuWidth = Math.min(SETTINGS_MENU_MAX_WIDTH, width - left - right - 2 * metrics.space.lg);
  const twoColumns = menuWidth >= 2 * SETTINGS_MENU_COLUMN_MIN_WIDTH * appFontScale * systemFontScale + metrics.space.sm;

  const notifications = (
    <ManagementRow label="通知与后台" subtitle="系统通知权限、Webhook 与后台连接" leading={<SettingsGlyph kind="bell" />}
      onPress={() => navigate({ name: "settings_notifications" })} />
  );
  const phone = (
    <ManagementRow label="手机能力与授权" subtitle="查看已授权范围，管理资源与任务" leading={<SettingsGlyph kind="phone" />}
      onPress={() => navigate({ name: "device_control" })} />
  );
  const appearance = (
    <ManagementRow label="外观与显示" subtitle="主题、字号、动画与触觉反馈" leading={<SettingsGlyph kind="sun" />}
      onPress={() => navigate({ name: "settings_appearance" })} />
  );
  const about = (
    <ManagementRow label="关于与更新" leading={<SettingsGlyph kind="info" />} value={`v${version}`}
      onPress={() => navigate({ name: "settings_about" })} />
  );

  return (
    <ManagementPage title="设置" onBack={back} columns={false} plain={!landscape}>
      {landscape ? (
        <View style={settingsStyles.landscapeMenu}>
          {twoColumns ? <>
            <View style={settingsStyles.shortcutRow}>
              <Card style={settingsStyles.shortcut}>{notifications}</Card>
              <Card style={settingsStyles.shortcut}>{phone}</Card>
            </View>
            <View style={settingsStyles.shortcutRow}>
              <Card style={settingsStyles.shortcut}>{appearance}</Card>
              <Card style={settingsStyles.shortcut}>{about}</Card>
            </View>
          </> : (
            <ManagementGroup>
              {notifications}
              {phone}
              {appearance}
              {about}
            </ManagementGroup>
          )}
        </View>
      ) : <>
        <ManagementGroup title="通用">
          {notifications}
          {phone}
          {appearance}
        </ManagementGroup>
        <ManagementGroup title="应用">{about}</ManagementGroup>
      </>}
      <PrivateChatSettings />
    </ManagementPage>
  );
}

function PrivateChatSettings() {
  const { saved, busy, error } = useSyncExternalStore(subscribePrivateChatSettings, getPrivateChatSettings);
  const next = effectivePrivateChat(saved);
  const pending = next.chat !== PRIVATE_CHAT_V2 || next.actions !== REPLY_ACTIONS || next.dispatch !== DISPATCH_CONFIG;
  const rows = [
    ["chat", "新版私聊", "查看话题记录、执行步骤和待确认操作", ""],
    ["actions", "回复快捷操作", "在支持的回复下显示可用操作", !next.chat && "请先开启新版私聊"],
    ["dispatch", "派发前配置", "核对目标电脑、会话、模型和思考强度", !next.actions && "请先开启回复快捷操作"],
  ] as const;
  const hint = pending ? "已保存，完全退出并重新启动 App 后生效。" : "修改后需重启 App。本机所有账号共用，实际功能取决于节点支持和账号权限。";
  return (
    <ManagementGroup title="Bot 私聊" hint={error || (busy ? "正在保存…" : hint)}>
      {rows.map(([name, label, description, dependency]) => {
        const reason = !privateChatBuild[name] ? "此安装包已禁用该功能" : dependency;
        const subtitle = reason || description;
        return <ManagementRow key={name} label={label} subtitle={subtitle} checked={next[name]}
          disabled={busy || !!reason} onPress={() => void savePrivateChatSetting(name, !next[name])} />;
      })}
    </ManagementGroup>
  );
}

const settingsStyles = StyleSheet.create({
  landscapeMenu: {
    width: "100%",
    maxWidth: SETTINGS_MENU_MAX_WIDTH,
    alignSelf: "center",
    gap: metrics.space.sm,
  },
  shortcutRow: {
    flexDirection: "row",
    gap: metrics.space.sm,
  },
  shortcut: {
    flex: 1,
    minWidth: 0,
    justifyContent: "center",
    padding: 0,
    overflow: "hidden",
  },
});

export function SettingsNotificationsScreen() {
  const back = useAppStore((state) => state.back);
  const navigate = useAppStore((state) => state.navigate);
  const showToast = useAppStore((state) => state.showToast);
  const { notificationSettings: api, platformAccount: account, platformBackground: background, platformPush: push,
    notificationPrefs, appEventStream } = useAppStore(state => state.deps);
  const { snapshot, refresh } = useNotificationSettings(api);
  const runtime = useSyncExternalStore(background?.subscribe ?? noComputersSubscription,
    background?.getSnapshot ?? emptyPlatformBackground);
  const pushState = useSyncExternalStore(push?.subscribe ?? noComputersSubscription, push?.getSnapshot ?? unsupportedPlatformPush);
  const prefs = useSyncExternalStore(notificationPrefs?.subscribe ?? noComputersSubscription,
    notificationPrefs?.getSnapshot ?? emptyNotificationPrefs);
  const eventStream = useSyncExternalStore(appEventStream?.subscribe ?? noComputersSubscription,
    appEventStream?.getSnapshot ?? getEmptyEventStream);
  const prefsEditable = Boolean(notificationPrefs && prefs.scope !== null);
  const [busy, setBusy] = useState(false);
  const [testStatus, setTestStatus] = useState<{ message: string; state: "pending" | "posted" | "failed" }>();
  const colors = useCodexColors();
  const [webhookStatus, setWebhookStatus] = useState<
    | { status: "idle" }
    | { status: "ready"; serverEnabled: boolean; webhooks: WebhookView[] }
    | { status: "unsupported" }
  >({ status: "idle" });
  const pending = useRef(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const currentAccountId = account?.getAuthorizedSession()?.accountId ?? null;
  useEffect(() => {
    if (!account || !currentAccountId) {
      setWebhookStatus({ status: "idle" });
      return;
    }
    let cancelled = false;
    void account.listPushWebhooks().then(res => {
      if (cancelled || !mounted.current) return;
      if (!res.ok) {
        if (res.status === 404) setWebhookStatus({ status: "unsupported" });
        else if (res.code === "authority/unavailable") setWebhookStatus({ status: "ready", serverEnabled: false, webhooks: [] });
        else setWebhookStatus({ status: "idle" });
        return;
      }
      setWebhookStatus({ status: "ready", serverEnabled: res.value.enabled, webhooks: res.value.webhooks });
    });
    return () => { cancelled = true; };
  }, [account, currentAccountId]);

  async function run(action: () => Promise<void>, failure: string, reread = false) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try { await action(); }
    catch { if (mounted.current) showToast(failure, "error"); }
    finally {
      pending.current = false;
      if (mounted.current) {
        setBusy(false);
        if (reread) refresh();
      }
    }
  }

  const unknown = !api ? "不可用" : snapshot === undefined ? "读取中…" : "未知";
  const showState = (value: boolean | undefined, yes: string, no: string) => value === true ? yes : value === false ? no : unknown;
  const permission = snapshot?.notificationsEnabled;
  const request = api?.requestPermission;
  const openBackground = api?.openBackgroundSettings;
  const showTestNotification = api?.showTestNotification;
  const canRequest = permission === false && snapshot?.canAskAgain && request;
  const testBlocked = !showTestNotification ? "当前版本不可用"
    : permission === false && !canRequest ? "系统通知未允许"
    : snapshot?.channels?.["cetus-session-results"] === false ? "会话结果通道已关闭" : undefined;
  const { service, identity, hosts, enabledCount, connectedCount } = runtime;
  const backgroundRestricted = service?.reason === "backgroundRestricted" ? true
    : service?.backgroundRestricted ?? snapshot?.backgroundRestricted;
  const countUnknown = background ? "等待手机登记与电脑授权" : "不可用";
  const needsRestart = service?.userStopped || service?.reason === "startFailed" || service?.reason === "startDenied";
  const canResume = identity && !runtime.resuming && needsRestart && (
    prefs.backgroundEventsEnabled || [...hosts.values()].some(host => host.preferences.backgroundEnabled && host.status !== "notAuthorized")
  );

  const testNotification = () => {
    if (!showTestNotification || testBlocked) return;
    void run(async () => {
      setTestStatus({ state: "pending", message: "正在试发通知…" });
      try {
        if (canRequest) await canRequest();
        if (!mounted.current) return;
        const outcome = await showTestNotification();
        if (!mounted.current) return;
        const message = outcome === "posted" ? "已试发通知" : outcome === "blocked" ? "系统阻止了试发，请核对通知权限与会话结果通道。"
          : outcome === "notForeground" ? "请在 App 前台试发通知。" : "试发通知失败，请重试。";
        setTestStatus({ state: outcome === "posted" ? "posted" : "failed", message });
        showToast(message, outcome === "posted" ? "success" : "error");
      } catch (cause) {
        if (mounted.current) setTestStatus({ state: "failed", message: "试发通知失败，请重试。" });
        throw cause;
      }
    }, "试发通知失败", true);
  };

  return (
    <ManagementPage title="通知与后台" onBack={back}>
      <ManagementGroup title="系统通知">
        <ManagementRow label="系统通知权限" value={showState(permission, "已允许", "未允许")} />
        {canRequest ? (
          <ManagementRow label="允许通知" chevron={false} leading={<BellIcon size={18} />} disabled={busy} onPress={() => void run(canRequest, "无法请求系统通知权限", true)} />
        ) : null}
        {api ? <ManagementRow label="打开系统设置" leading={<GearIcon size={18} />} disabled={busy} onPress={() => void run(() => api.openSettings(), "无法打开系统设置")} /> : null}
        <ManagementRow label="试发通知" subtitle={testBlocked ?? testStatus?.message ?? "使用会话结果通道"} chevron={false}
          leading={!testBlocked && testStatus?.state === "posted" ? <SuccessIcon color={colors.online} size={18} />
            : testBlocked || testStatus?.state === "failed" ? <AlertCircleIcon color={colors.warn} size={18} /> : <BellIcon size={18} />}
          disabled={busy || !!testBlocked} onPress={showTestNotification ? testNotification : undefined} />
      </ManagementGroup>
      <ManagementGroup title="通知通道">
        {api?.channelsSupported === false ? <ManagementRow label="Android 此版本没有独立通知通道" /> : CHANNELS.map(([id, label]) => (
          <ManagementRow key={id} label={label} value={showState(snapshot?.channels?.[id], "可接收", "接收受阻")} />
        ))}
      </ManagementGroup>
      <ManagementGroup title="隐私与免打扰" hint={prefsEditable ? "锁屏态始终隐藏来源与正文，仅解锁后按上述偏好展示。" : "登录后可配置本机通知隐私与免打扰规则。"}>
        <AppearanceChoices<NotificationPrivacyMode>
          label="通知隐私显示"
          options={PRIVACY_MODE_OPTIONS}
          value={prefs.privacyMode}
          disabled={!prefsEditable}
          onChange={(mode) => notificationPrefs?.setPrivacyMode(mode)}
        />
        <ManagementRow
          label="全局免打扰"
          subtitle="静音期间仍累加未读灰点，不弹窗不响铃"
          checked={prefs.dnd.enabled} disabled={!prefsEditable}
          onPress={() => notificationPrefs?.updateDnd({ enabled: !prefs.dnd.enabled })}
        />
        <ManagementRow
          label="每日静默时段"
          subtitle={formatQuietHoursRange(prefs.dnd.startMinute, prefs.dnd.endMinute)}
          checked={prefs.dnd.quietHoursEnabled} disabled={!prefsEditable}
          onPress={() => notificationPrefs?.updateDnd({ quietHoursEnabled: !prefs.dnd.quietHoursEnabled })}
        />
        {prefs.dnd.quietHoursEnabled ? (
          <View style={quietHoursStyles.editor}>
            <QuietTimeRow
              label="开始时间"
              minute={prefs.dnd.startMinute}
              disabled={!prefsEditable}
              onChange={(startMinute) => notificationPrefs?.updateDnd({ startMinute })}
            />
            <QuietTimeRow
              label="结束时间"
              minute={prefs.dnd.endMinute}
              disabled={!prefsEditable}
              onChange={(endMinute) => notificationPrefs?.updateDnd({ endMinute })}
            />
          </View>
        ) : null}
        <ManagementRow
          label="紧急审批/确认穿透静音"
          subtitle="全局免打扰或静默时段内仍提醒待审批、提问与确认请求"
          accessibilityLabel="紧急审批或确认穿透静音"
          checked={prefs.dnd.allowUrgentBypass} disabled={!prefsEditable}
          onPress={() => notificationPrefs?.updateDnd({ allowUrgentBypass: !prefs.dnd.allowUrgentBypass })}
        />
      </ManagementGroup>
      <ManagementGroup title="独立推送">
        <ManagementRow label="推送通道" value={platformPushStatusLabel(pushState)} />
        {(() => {
          const summary = webhookStatus.status === "ready"
            ? summarizeAccountWebhooks(webhookStatus.webhooks, webhookStatus.serverEnabled, Date.now())
            : null;
          return (
            <ManagementRow
              label="Webhook 离线提醒"
              subtitle={webhookStatus.status === "unsupported" ? "当前 Gateway 版本暂不支持" : summary?.subtitle ?? "飞书、企业微信、钉钉、Bark、Gotify、通用 Webhook"}
              value={webhookStatus.status === "unsupported" ? "暂不支持" : summary?.value}
              leading={<BellIcon size={18} />}
              onPress={() => navigate({ name: "settings_webhooks" })}
            />
          );
        })()}
        <ManagementRow label="管理各电脑的提醒" leading={<LaptopIcon size={18} />} onPress={() => navigate({ name: "computers" })} />
      </ManagementGroup>
      <ManagementGroup title="后台连接" hint="开启「统一后台实时送达」后，无需 Tailscale、纯 Bot 或无 GMS 手机也可保持单条实时事件流；进程被系统强杀后可由上方 Webhook 离线提醒兜底。">
        <ManagementRow
          label="统一后台实时送达"
          subtitle={
            appEventStream
              ? `${EVENT_STREAM_STATUS_LABELS[eventStream.status]} · 免 Tailscale，纯 Bot 与无 GMS 手机可用`
              : "免 Tailscale，纯 Bot 与无 GMS 手机可用"
          }
          checked={prefs.backgroundEventsEnabled}
          disabled={!prefsEditable || !background || eventStream.status === "unsupported"}
          onPress={() => {
            const enabled = !prefs.backgroundEventsEnabled;
            notificationPrefs?.setBackgroundEventsEnabled(enabled);
            background?.requestEventsIntent(enabled);
          }}
        />
        <ManagementRow label="本机前台服务" value={service ? SERVICE_LABELS[service.status] : showState(snapshot?.backgroundRunning, "运行中", "未运行")}
          subtitle={runtime.resuming ? "正在启动后台服务" : service?.reason ? SERVICE_REASONS[service.reason] : undefined} />
        <ManagementRow label="Android 后台限制" value={showState(backgroundRestricted, "受限", "未限制")} />
        <ManagementRow label="后台已开启的电脑" value={identity ? enabledCount : countUnknown} />
        <ManagementRow label="后台已连接的电脑" value={identity ? connectedCount : countUnknown}
          subtitle={identity && connectedCount > 0 && service?.running === false ? "前台服务尚未运行" : undefined} />
        {background && canResume ? <ManagementRow label={service?.userStopped ? "恢复后台服务" : "重试启动后台服务"} chevron={false} leading={<RefreshIcon size={18} />}
          subtitle={backgroundRestricted ? "Android 限制了后台运行" : undefined} disabled={busy || backgroundRestricted === true}
          onPress={() => void run(async () => {
            if (!await background.resume()) throw new Error("Background service cannot be resumed");
          }, "无法恢复后台服务", true)} /> : null}
        {openBackground ? <ManagementRow label="打开系统电池设置" leading={<GearIcon size={18} />} disabled={busy}
          onPress={() => void run(openBackground, "无法打开系统电池设置")} /> : null}
        <ManagementRow label="管理各电脑的连接" leading={<LaptopIcon size={18} />} onPress={() => navigate({ name: "computers" })} />
      </ManagementGroup>
    </ManagementPage>
  );
}

export function SettingsAppearanceScreen() {
  const back = useAppStore((state) => state.back);
  const showToast = useAppStore((state) => state.showToast);
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const {
    settings,
    resolvedScheme,
    systemReduceMotion,
    motionReady,
    reduceMotion,
    assistantAvatarUri,
    setMode,
    setFontScale,
    setHaptics,
    setSimplifiedShadows,
    setShowSessionGoal,
    setShowSessionSendQueue,
    setShowSessionActivities,
    setShowSessionTurnScrubber,
    setAssistantName,
    setAssistantAvatarPreset,
    setCustomAssistantAvatar,
    resetAssistantIdentity,
    setTerminalTheme,
    setTerminalFontSize,
    setTerminalCursorStyle,
  } = useTheme();
  const terminalPalette = resolveTerminalPalette(settings.terminalTheme, resolvedScheme);
  const terminalFont = resolveTerminalFontMetrics(settings.terminalFontSize);
  const [draftName, setDraftName] = useState(settings.assistantName);
  const [pickingAvatar, setPickingAvatar] = useState(false);

  useEffect(() => {
    setDraftName(settings.assistantName);
  }, [settings.assistantName]);

  const normalizedDraft = normalizeAssistantName(draftName);
  const nameChanged = normalizedDraft !== settings.assistantName;
  const hasCustomIdentity =
    settings.assistantName !== "" || settings.assistantAvatarPreset !== DEFAULT_AVATAR_PRESET || assistantAvatarUri !== null;

  const chooseCustomAvatar = () => {
    if (pickingAvatar) return;
    setPickingAvatar(true);
    void pickCustomAvatarImage()
      .then((result) => {
        if (result.ok) {
          setCustomAssistantAvatar(result.dataUri);
          showToast("已更新会话头像图标", "success");
        } else if (!result.cancelled && result.error) {
          showToast(result.error, "warn");
        }
      })
      .finally(() => setPickingAvatar(false));
  };

  return (
    <ManagementPage title="外观与显示" onBack={back}>
      <ManagementGroup title="主题">
        <AppearanceChoices<ThemeMode> label="深色模式" options={THEME_OPTIONS} value={settings.mode} onChange={setMode} />
      </ManagementGroup>
      <ManagementGroup title="显示">
        <AppearanceChoices<FontScaleName> label="字号大小" options={FONT_OPTIONS} value={settings.fontScale} onChange={setFontScale} />
        <ManagementRow label="减少动画" subtitle={!motionReady ? "正在读取系统动画设置…" : systemReduceMotion ? "系统已开启减少动画。关闭系统选项后可在这里调整。" : "关闭头像呼吸、面板滑入与交互动效"}
          checked={reduceMotion} disabled={!motionReady || systemReduceMotion} onPress={() => setSimplifiedShadows(!settings.simplifiedShadows)} />
        <AppearanceSwitch label="触觉反馈" subtitle="切换、拖动和操作结果跟随系统触感设置"
          value={settings.haptics} onValueChange={setHaptics} />
      </ManagementGroup>
      <ManagementGroup title="终端样式" hint="托管工作台与个人直连会话终端共用这套外观，仅保存在本机。切换终端字号时会自动调整宿主机终端行列数。">
        <View style={{ padding: metrics.space.md, gap: metrics.space.md }}>
          <View
            style={{
              backgroundColor: terminalPalette.background,
              borderColor: terminalPalette.chromeBorder,
              borderWidth: 1,
              borderRadius: 12,
              paddingHorizontal: 12,
              paddingVertical: 10,
              gap: 3,
            }}
          >
            <Text style={{ fontFamily: "monospace", fontSize: terminalFont.px, lineHeight: terminalFont.lineHeight, color: terminalPalette.ansi[2] }}>
              ~/cetus-mobile <Text style={{ color: terminalPalette.ansi[4] }}>main</Text>
            </Text>
            <Text style={{ fontFamily: "monospace", fontSize: terminalFont.px, lineHeight: terminalFont.lineHeight, color: terminalPalette.foreground }}>
              <Text style={{ color: terminalPalette.cursor }}>$ </Text>
              pnpm test:bridge
            </Text>
            <Text style={{ fontFamily: "monospace", fontSize: terminalFont.px, lineHeight: terminalFont.lineHeight, color: terminalPalette.muted }}>
              ✓ 5 passed (172ms) · 0 failed
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center" }}>
              <Text style={{ fontFamily: "monospace", fontSize: terminalFont.px, lineHeight: terminalFont.lineHeight, color: terminalPalette.cursor }}>
                ${" "}
              </Text>
              <View
                style={{
                  width: settings.terminalCursorStyle === "bar" ? 2 : Math.max(7, Math.round(terminalFont.px * 0.58)),
                  height: settings.terminalCursorStyle === "underline" ? 2 : Math.round(terminalFont.px * 1.15),
                  marginTop: settings.terminalCursorStyle === "underline" ? Math.round(terminalFont.px * 0.95) : 0,
                  backgroundColor: terminalPalette.cursor,
                  borderRadius: settings.terminalCursorStyle === "block" ? 2 : 0,
                }}
              />
            </View>
          </View>

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
            {TERMINAL_THEME_OPTIONS.map((opt) => {
              const selected = settings.terminalTheme === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  onPress={() => setTerminalTheme(opt.id)}
                  style={({ pressed }) => ({
                    width: "48%",
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: selected ? colors.accent : colors.border,
                    backgroundColor: selected ? colors.accentSoft : pressed ? colors.bgRow : colors.bg,
                    padding: 10,
                    gap: 6,
                  })}
                >
                  <View
                    style={{
                      height: 30,
                      borderRadius: 7,
                      borderWidth: 1,
                      borderColor: opt.swatchBorder,
                      backgroundColor: opt.swatchBg,
                      paddingHorizontal: 8,
                      flexDirection: "row",
                      alignItems: "center",
                    }}
                  >
                    <Text style={{ fontFamily: "monospace", fontSize: 10, color: opt.swatchAccent }}>$</Text>
                    <Text style={{ fontFamily: "monospace", fontSize: 10, color: opt.swatchFg }}> ls -la</Text>
                  </View>
                  <Text style={text(fonts.small, { color: colors.text, weight: selected ? "600" : "400" })}>
                    {opt.label}
                  </Text>
                  <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textTertiary })}>
                    {opt.subtitle}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
        <AppearanceChoices<TerminalFontSizeId>
          label="终端字号"
          options={TERMINAL_FONT_SIZE_OPTIONS}
          value={settings.terminalFontSize}
          onChange={setTerminalFontSize}
        />
        <AppearanceChoices<TerminalCursorStyle>
          label="光标样式"
          options={TERMINAL_CURSOR_OPTIONS}
          value={settings.terminalCursorStyle}
          onChange={setTerminalCursorStyle}
        />
      </ManagementGroup>
      <ManagementGroup title="会话页面" hint="工作台会话和 Bot 会话都会使用这些开关。工作台里关闭后，计划、队列和活动仍可在右上角「会话详情」查看；记录转轮关闭后，两侧会话都不再显示右侧刻度。">
        <AppearanceSwitch label="计划与时间线" subtitle="在会话顶部显示当前进度"
          value={settings.showSessionGoal} onValueChange={setShowSessionGoal} />
        <AppearanceSwitch label="发送队列" subtitle="在输入框上方显示待发送消息"
          value={settings.showSessionSendQueue} onValueChange={setShowSessionSendQueue} />
        <AppearanceSwitch label="子代理与后台任务" subtitle="运行状态、记录与输出"
          value={settings.showSessionActivities} onValueChange={setShowSessionActivities} />
        <AppearanceSwitch label="记录转轮" subtitle="在会话右侧显示快速定位刻度与轮次缩略"
          value={settings.showSessionTurnScrubber} onValueChange={setShowSessionTurnScrubber} />
      </ManagementGroup>
      <ManagementGroup title="会话助手标识" hint="设置工作台会话顶栏和助手回复使用的头像与名称，仅保存在本机。">
        <View style={{ padding: metrics.space.md, gap: metrics.space.md }}>
          <View style={{
            flexDirection: "row",
            alignItems: "center",
            gap: metrics.space.md,
            padding: metrics.space.md,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.bgRow,
          }}>
            <SessionAvatar status="processing" variant="header" />
            <SessionAvatar status="history" variant="reply" />
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text numberOfLines={1} style={text(fonts.body, { color: colors.text, weight: "600" })}>
                {resolveAssistantDisplayName(draftName)}
              </Text>
              <Text style={text(fonts.micro, { color: colors.textTertiary })}>顶栏与回复署名预览</Text>
            </View>
          </View>

          <View style={{ gap: metrics.space.xs }}>
            <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>显示名称</Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
              <TextInput
                accessibilityLabel="会话助手显示名称"
                placeholder={DEFAULT_ASSISTANT_NAME}
                placeholderTextColor={colors.textTertiary}
                maxLength={MAX_ASSISTANT_NAME_LENGTH}
                value={draftName}
                onChangeText={setDraftName}
                returnKeyType="done"
                style={{
                  flex: 1,
                  minHeight: 44,
                  paddingHorizontal: metrics.space.md,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.bgRow,
                  color: colors.text,
                  fontSize: fonts.body,
                }}
              />
              <ActionButton
                label="保存名称"
                size="sm"
                variant="primary"
                disabled={!nameChanged}
                style={{ minHeight: 44 }}
                onPress={() => {
                  setAssistantName(draftName);
                  showToast("已更新会话显示名称", "success");
                }}
              />
            </View>
          </View>

          <View style={{ gap: metrics.space.xs }}>
            <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>头像图标</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
              {AVATAR_PRESETS.map((preset) => {
                const selected = settings.assistantAvatarPreset === preset.id;
                return (
                  <Pressable
                    key={preset.id}
                    accessibilityRole="radio"
                    accessibilityLabel={`头像预设 ${preset.label}`}
                    accessibilityState={{ checked: selected }}
                    onPress={() => setAssistantAvatarPreset(preset.id)}
                    style={({ pressed }) => ({
                      minHeight: 44,
                      paddingHorizontal: metrics.space.md,
                      paddingVertical: metrics.space.xs,
                      borderRadius: 12,
                      borderWidth: 1,
                      borderColor: selected ? colors.borderStrong : colors.border,
                      backgroundColor: selected ? colors.bgPill : pressed ? colors.bgRow : colors.bg,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: metrics.space.xs,
                    })}
                  >
                    <AvatarPortrait preset={preset.id} size={32} />
                    <Text style={text(fonts.small, { color: selected ? colors.text : colors.textSecondary, weight: selected ? "600" : "400" })}>
                      {preset.label}
                    </Text>
                  </Pressable>
                );
              })}
              {assistantAvatarUri !== null && (
                <Pressable
                  accessibilityRole="radio"
                  accessibilityLabel="头像预设 自定义图"
                  accessibilityState={{ checked: settings.assistantAvatarPreset === "custom" }}
                  onPress={() => setAssistantAvatarPreset("custom")}
                  style={({ pressed }) => ({
                    minHeight: 44,
                    paddingHorizontal: metrics.space.md,
                    paddingVertical: metrics.space.xs,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: settings.assistantAvatarPreset === "custom" ? colors.borderStrong : colors.border,
                    backgroundColor: settings.assistantAvatarPreset === "custom" ? colors.bgPill : pressed ? colors.bgRow : colors.bg,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: metrics.space.xs,
                  })}
                >
                  <SessionAvatar status="history" variant="reply" presetOverride="custom" />
                  <Text style={text(fonts.small, {
                    color: settings.assistantAvatarPreset === "custom" ? colors.text : colors.textSecondary,
                    weight: settings.assistantAvatarPreset === "custom" ? "600" : "400",
                  })}>
                    自定义图
                  </Text>
                </Pressable>
              )}
            </View>
          </View>

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
            <ActionButton
              label={pickingAvatar ? "正在选择图片…" : "从相册选择图标"}
              size="sm"
              disabled={pickingAvatar}
              style={{ minHeight: 44 }}
              onPress={chooseCustomAvatar}
            />
            {hasCustomIdentity && (
              <ActionButton
                label="恢复默认"
                size="sm"
                variant="secondary"
                disabled={pickingAvatar}
                style={{ minHeight: 44 }}
                onPress={() => {
                  resetAssistantIdentity();
                  setDraftName("");
                  showToast("已恢复默认头像与名称", "info");
                }}
              />
            )}
          </View>
        </View>
      </ManagementGroup>
    </ManagementPage>
  );
}

function AppearanceSwitch({ label, subtitle, value, onValueChange }: {
  label: string;
  subtitle: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
}) {
  return (
    <ManagementRow label={label} subtitle={subtitle} checked={value} onPress={() => onValueChange(!value)} />
  );
}

function QuietTimeRow({ label, minute, disabled, onChange }: {
  label: string;
  minute: number;
  disabled: boolean;
  onChange: (nextMinute: number) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <View style={quietHoursStyles.row}>
      <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600", flex: 1 })}>{label}</Text>
      <View style={quietHoursStyles.controls}>
        <ActionButton
          label="-1小时"
          size="sm"
          disabled={disabled}
          onPress={() => onChange(shiftMinuteOfDay(minute, -60))}
        />
        <Text style={text(fonts.body, { color: colors.text, weight: "600", minWidth: 52, textAlign: "center" })}>
          {formatMinuteOfDay(minute)}
        </Text>
        <ActionButton
          label="+1小时"
          size="sm"
          disabled={disabled}
          onPress={() => onChange(shiftMinuteOfDay(minute, 60))}
        />
        <ActionButton
          label="+30分"
          size="sm"
          disabled={disabled}
          onPress={() => onChange(shiftMinuteOfDay(minute, 30))}
        />
      </View>
    </View>
  );
}

const quietHoursStyles = StyleSheet.create({
  editor: {
    paddingHorizontal: metrics.space.md,
    paddingBottom: metrics.space.md,
    gap: metrics.space.sm,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: metrics.space.sm,
    flexWrap: "wrap",
  },
  controls: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.xs,
  },
});

function AppearanceChoices<T extends string>({ label, options, value, onChange, disabled = false }: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const scale = useCodexFontScale();
  const window = useWindowDimensions();
  const vertical = (window.width - 2 * (metrics.space.lg + metrics.space.md)) / (scale * window.fontScale) < 215;
  return (
    <View style={{ padding: metrics.space.md, gap: metrics.space.sm, opacity: disabled ? 0.55 : 1 }}>
      <Text style={text(fonts.body, { weight: "600", color: colors.text })}>{label}</Text>
      <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: vertical ? "column" : "row",
        padding: 3, gap: 3, borderWidth: 1, borderColor: colors.border, borderRadius: 12, backgroundColor: colors.bgRow }}>
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <Pressable key={option.value} accessibilityRole="radio" accessibilityState={{ checked: selected, disabled }}
              disabled={disabled} onPress={() => onChange(option.value)} style={({ pressed }) => ({ flex: vertical ? undefined : 1, minHeight: 44,
                borderRadius: 9, alignItems: "center", justifyContent: "center", padding: 4,
                backgroundColor: selected ? colors.bg : pressed ? colors.bgPill : "transparent" })}>
              <Text style={text(fonts.body, { color: selected ? colors.text : colors.textSecondary,
                textAlign: "center", weight: selected ? "600" : "400" })}>{option.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export function SettingsAboutScreen() {
  const back = useAppStore((state) => state.back);
  const version = useAppStore((state) => state.appVersion) ?? APP_VERSION_FALLBACK;
  const versionCode = useAppStore((state) => state.appBuild?.versionCode ?? state.deps.appVersionCode);
  const updateSupported = useAppStore((state) => state.updateSupported);
  const updateStatus = useAppStore((state) => state.updateStatus);
  const checkForUpdate = useAppStore((state) => state.checkForUpdate);
  const diagnostics = useAppStore((state) => state.deps.diagnostics);
  const [showUpdates, setShowUpdates] = useState(updateStatus.kind !== "idle");
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const versionLine = `Android · v${version}${versionCode !== undefined ? ` (${versionCode})` : ""}`;
  return (
    <ManagementPage title="关于与更新" onBack={back}>
      <ManagementHero title="Cetus" subtitle={APP_BUILD_LABEL ? `${versionLine}\n构建 ${APP_BUILD_LABEL}` : versionLine}
        leading={<Image source={whaleMark} style={{ width: 52, height: 52 }} resizeMode="contain" />} />
      <ManagementGroup>
        {updateSupported ? <ManagementRow label={showUpdates ? "应用更新" : "检查更新"} leading={<RefreshIcon size={18} />} expanded={showUpdates}
          onPress={() => {
            setShowUpdates(!showUpdates);
            if (!showUpdates && updateStatus.kind === "idle") void checkForUpdate();
          }} /> : <ManagementRow label="应用更新" leading={<RefreshIcon size={18} />} value="当前版本不可用" />}
        <ManagementRow label="本地诊断" leading={<InfoIcon size={18} />} expanded={showDiagnostics} onPress={() => setShowDiagnostics(!showDiagnostics)} />
      </ManagementGroup>
      {showUpdates && updateSupported ? <AppUpdateCard /> : null}
      {showDiagnostics ? <DiagnosticsCard runtime={diagnostics} /> : null}
    </ManagementPage>
  );
}

function SettingsGlyph({ kind }: { kind: "bell" | "phone" | "sun" | "info" }) {
  const colors = useCodexColors();
  const Icon = { bell: BellIcon, phone: PhoneIcon, sun: SunIcon, info: InfoIcon }[kind];
  return <View style={{ padding: 8, backgroundColor: colors.bgPill, borderRadius: 10 }}><Icon size={18} color={colors.textSecondary} /></View>;
}
