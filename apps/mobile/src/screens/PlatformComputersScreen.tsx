import { platformPushStatusLabel, unsupportedPlatformPush } from "../store/platform-push.ts";
import { summarizeWebhooksForHost } from "../store/platform-webhooks.ts";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AppState, Keyboard, Pressable, RefreshControl, Text, TextInput, useWindowDimensions, View } from "react-native";
import type { PlatformInstance, WebhookView } from "@dsh-mobile/protocol";
import type { PlatformOverlayState } from "../agent/platform-overlay.ts";
import { useNotificationSettings } from "../native/notification-settings.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { emptyPlatformBackground, type PlatformBackgroundHost, type PlatformBackgroundServiceState } from "../store/platform-background.ts";
import type { PlatformBusinessState } from "../store/platform-business.ts";
import { COMPUTER_NAME_LIMIT, computerIcons, computerPresence, computerPresentation, emptyComputers, isValidComputerName, noComputersSubscription,
  type ComputerIconKey, type PlatformComputersSnapshot } from "../store/platform-computers.ts";
import { DEFAULT_PLATFORM_HOST_REMINDER_KINDS, resolvePlatformHostReminders, type PlatformHostPreferencePatch,
  type PlatformReminderKind } from "../store/platform-host-preferences.ts";
import { DEFAULT_NOTIFICATION_PREFS, hostTargetKey } from "../store/notification-prefs.ts";
import { ComputerIcon } from "../ui/codex/ComputerIcon.tsx";
import { PencilIcon, RefreshIcon } from "../ui/codex/icons.tsx";
import { ManagementGroup, ManagementHero, ManagementIconButton, ManagementPage, ManagementRow, ManagementTile } from "../ui/codex/ManagementPage.tsx";
import { overlayLabels, useOverlayState } from "../ui/codex/PlatformAccountControls.tsx";
import { failureLabel, instanceAvailability, sourceLabel } from "../ui/codex/platform-account-view.ts";
import { ActionButton, Hint, text } from "../ui/codex/Primitives.tsx";
import { CodexSheet } from "../ui/codex/Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { useScreenInsets } from "../ui/hooks/useScreenInsets.ts";

const REMINDERS = [
  { kind: "approval", label: "审批", capability: "notification/pending", channel: "cetus-interactions" },
  { kind: "question", label: "提问", capability: "notification/pending", channel: "cetus-interactions" },
  { kind: "turn-result", label: "回合结果", capability: "notification/subscribe", channel: "cetus-session-results" },
] as const;

function backgroundConnectionLabel(host: PlatformBackgroundHost, service: PlatformBackgroundServiceState | null,
  phase: PlatformOverlayState | null, resuming = false): string {
  if (resuming && service?.userStopped) return "正在启动后台服务";
  if (host.status === "off") return "已关闭";
  if (host.status === "notAuthorized") return "此手机未获电脑授权";
  if (host.status === "unsupported" || !service) return "本机后台服务不可用";
  if (service.backgroundRestricted || service.reason === "backgroundRestricted") return "Android 限制了后台运行";
  if (service.reason === "startDenied") return "Android 阻止了后台服务启动";
  if (service.reason === "startFailed") return "后台服务启动失败";
  if (service.reason === "platformFence") return "后台服务正在等待有效授权";
  if (service.reason === "notForeground") return "请打开 App 以启动后台服务";
  if (service.userStopped) return "后台服务已停止";
  if (host.status === "connected") return service.running ? "后台已连接" : "电脑已连接，等待后台服务";
  if (host.status === "reconnecting") return phase === "ready" ? "后台连接已中断，正在重连" : "后台连接已中断，等待网络恢复";
  if (service.status === "stopped") return "后台服务已中断，正在恢复";
  if (phase && phase !== "ready") return overlayLabels[phase];
  if (host.status === "connecting") return "正在连接电脑…";
  if (host.status === "restricted") return "后台连接受限";
  return "电脑未连接，等待重试";
}

function useComputers() {
  const { platformAccount: account, platformOverlay: overlay, platformBusiness: business, platformComputers: directory } = useAppStore(state => state.deps);
  const instances = useSyncExternalStore(directory?.subscribe ?? noComputersSubscription, directory?.getSnapshot ?? emptyComputers);
  const active = useSyncExternalStore(business?.subscribe ?? noComputersSubscription, () => business?.getSnapshot().active ?? null);
  const phase = useOverlayState(overlay);
  const session = account?.getAuthorizedSession();
  const foreground = active && phase === "ready" && active.accountId === session?.accountId
    && active.registrationId === overlay?.getReadyRegistrationId() ? active : null;
  return { session, directory, instances, active: foreground, phase };
}

function connectionStatus(row: PlatformInstance, state: PlatformComputersSnapshot, active: PlatformBusinessState["active"],
  phase: PlatformOverlayState | null, accountId: string) {
  const denied = state.denied.get(row.hostId);
  const permission = instanceAvailability(row, accountId);
  const restriction = denied?.detail === "missing-phone-grant" ? "本机未获此电脑授权"
    : denied?.detail === "missing-member" ? "账号已失去此电脑的成员资格"
    : denied ? "电脑授权受限" : !permission.connect ? permission.reason : undefined;
  const connected = !restriction && active?.hostId === row.hostId;
  const presence = computerPresence(state, row.hostId);
  const status = restriction ?? (connected ? "当前连接" : presence === "offline" ? "电脑离线"
    : presence === "online" ? "电脑在线 · 手机未连接" : phase === "ready" ? "未连接 · 电脑状态未知"
    : phase ? overlayLabels[phase] : "托管网络服务不可用");
  return { connected, restriction, status };
}

export function PlatformComputersScreen() {
  const colors = useCodexColors();
  const back = useAppStore(state => state.back);
  const navigate = useAppStore(state => state.navigate);
  const { session, directory, instances, active, phase } = useComputers();
  const background = useAppStore(state => state.deps.platformBackground);
  const runtime = useSyncExternalStore(background?.subscribe ?? noComputersSubscription, background?.getSnapshot ?? emptyPlatformBackground);
  const identity = runtime.identity;
  const sameRegistration = identity && session && identity.accountId === session.accountId && identity.platformId === session.platformId
    && identity.platformOrigin === session.platformOrigin && identity.registrationId === directory?.getRegistration()?.registrationId;
  const refresh = () => { void directory?.refresh(); };
  const { rows, refreshing, failure } = instances;
  return <ManagementPage plain columns={false} title="电脑管理" onBack={back} trailing={
    <ManagementIconButton label="刷新电脑" onPress={refresh} disabled={!directory || refreshing}><RefreshIcon /></ManagementIconButton>
  } scrollProps={{ refreshControl: <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.text} colors={[colors.text]} /> }}>
    {failure && <Hint accessibilityLiveRegion="polite">{rows === null ? "暂时无法查询电脑。" : "刷新失败，显示上次核实的电脑列表。"}{"\n"}{failureLabel(failure, "查询电脑")}</Hint>}
    {directory && session && rows?.length ? <ManagementGroup title="当前账号的电脑" hint={`${sourceLabel(instances)}\n查看电脑设置不会切换当前工作台。`}>
      {rows.map(row => {
        const { title, iconKey } = computerPresentation(instances, row.hostId, row.displayName);
        const { status, connected, restriction } = connectionStatus(row, instances, active, phase, session.accountId);
        const host = sameRegistration ? runtime.hosts.get(row.hostId) : undefined;
        const backgroundStatus = host?.preferences.backgroundEnabled && host.status !== "notAuthorized" && !restriction
          ? backgroundConnectionLabel(host, runtime.service, phase, runtime.resuming) : undefined;
        const subtitle = [row.osVersion, status, backgroundStatus].filter(Boolean).join(" · ");
        return <ManagementRow key={row.hostId} label={title} subtitle={subtitle}
          accessibilityLabel={`${title}，${computerIcons[iconKey]}，${subtitle}，查看电脑设置`}
          leading={<ManagementTile><ComputerIcon iconKey={iconKey} size={22} color={colors.replyActionInk} /></ManagementTile>}
          value={connected ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.v2Green }} /> : null}
          onPress={() => navigate({ name: "computer_detail", hostId: row.hostId })} />;
      })}
    </ManagementGroup> : <ManagementGroup title="当前账号的电脑">
      {!directory || !session ? <ManagementRow label="电脑管理服务不可用" />
        : rows === null && !failure ? <ManagementRow label="正在查询电脑…" />
        : rows === null ? <ManagementRow label="重试查询" onPress={refresh} disabled={refreshing} />
        : <ManagementRow label={failure ? "上次查询没有电脑" : "暂无电脑"}
          subtitle={failure ? undefined : "平台尚未为此账号返回电脑。"} />}
    </ManagementGroup>}
  </ManagementPage>;
}

export function PlatformComputerDetailScreen({ hostId }: { hostId: string }) {
  const computers = useComputers();
  const { session } = computers;
  const key = session && JSON.stringify([session.platformId, session.platformOrigin, session.accountId, session.loginSessionId, hostId]);
  return <ComputerDetail key={key} hostId={hostId} computers={computers} />;
}

function ComputerDetail({ hostId, computers }: { hostId: string; computers: ReturnType<typeof useComputers> }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { width, fontScale } = useWindowDimensions();
  const { left, right } = useScreenInsets();
  const back = useAppStore(state => state.back);
  const navigate = useAppStore(state => state.navigate);
  const showToast = useAppStore(state => state.showToast);
  const { platformAccount: account, platformBusiness: business, platformOverlay: overlay, platformBackground: background, platformPush: push,
    notificationSettings, notificationPrefs } = useAppStore(state => state.deps);
  const notifPrefs = useSyncExternalStore(
    notificationPrefs?.subscribe ?? noComputersSubscription,
    notificationPrefs?.getSnapshot ?? (() => DEFAULT_NOTIFICATION_PREFS),
  );
  const backgroundSnapshot = useSyncExternalStore(background?.subscribe ?? noComputersSubscription,
    background?.getSnapshot ?? emptyPlatformBackground);
  const pushStatus = useSyncExternalStore(push?.subscribe ?? noComputersSubscription, push?.getSnapshot ?? unsupportedPlatformPush);
  const businessCaps = useSyncExternalStore(business?.subscribe ?? noComputersSubscription,
    () => business?.getSnapshot().caps);
  const { snapshot: notifications, refresh: refreshNotifications } = useNotificationSettings(notificationSettings);
  const { session, directory, instances, active, phase } = computers;
  const registrationId = overlay?.getReadyRegistrationId();
  const [editor, setEditor] = useState<"name" | "icon" | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [savingConnection, setSavingConnection] = useState(false);
  const [webhookState, setWebhookState] = useState<
    | { status: "idle" }
    | { status: "loading" }
    | { status: "ready"; serverEnabled: boolean; webhooks: WebhookView[] }
    | { status: "unsupported" }
  >({ status: "idle" });
  const pendingConnection = useRef(false);
  const mounted = useRef(false);
  const row = instances.rows?.find(item => item.hostId === hostId);
  const presentation = computerPresentation(instances, hostId);
  const { displayNameOverride, originalName, title, iconKey } = presentation;
  const preference = instances.preferences.get(hostId);
  const canVerify = session && row ? instanceAvailability(row, session.accountId).connect : false;
  useEffect(() => {
    const registration = directory?.getRegistration();
    if (!canVerify || !registrationId || !business || registration?.registrationId !== registrationId) return;
    const controller = new AbortController();
    const current = () => AppState.currentState === "active" && directory?.getRegistration() === registration
      && overlay?.getReadyRegistrationId() === registrationId;
    void business.verifyHostAccess(hostId, registrationId, controller.signal, current).catch(() => {});
    return () => controller.abort();
  }, [business, canVerify, directory, hostId, instances.checkedAt, overlay, registrationId]);
  const editingUnavailable = preference === undefined || preference === null;

  useEffect(() => {
    if (!row) setEditor(null);
  }, [row]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const currentAccountId = session?.accountId ?? null;
  useEffect(() => {
    if (!account || !currentAccountId) {
      setWebhookState({ status: "idle" });
      return;
    }
    let cancelled = false;
    setWebhookState({ status: "loading" });
    void account.listPushWebhooks().then(res => {
      if (cancelled || !mounted.current) return;
      if (!res.ok) {
        if (res.status === 404) setWebhookState({ status: "unsupported" });
        else if (res.code === "authority/unavailable") setWebhookState({ status: "ready", serverEnabled: false, webhooks: [] });
        else setWebhookState({ status: "idle" });
        return;
      }
      setWebhookState({ status: "ready", serverEnabled: res.value.enabled, webhooks: res.value.webhooks });
    });
    return () => { cancelled = true; };
  }, [account, currentAccountId, hostId]);

  if (!session || !directory || !row) return <ManagementPage title="电脑设置" onBack={back}>
    <Hint>{instances.rows === null ? "尚未核实此电脑的权限" : "平台当前未返回这台电脑，请核对账号的电脑授权。"}</Hint>
  </ManagementPage>;

  const { status, connected, restriction } = connectionStatus(row, instances, active, phase, session.accountId);
  const identity = backgroundSnapshot.identity;
  const scope = identity && identity.accountId === session.accountId && identity.platformId === session.platformId
    && identity.platformOrigin === session.platformOrigin && identity.registrationId === directory.getRegistration()?.registrationId
    ? { ...identity, hostId } : null;
  const backgroundHost = scope ? backgroundSnapshot.hosts.get(hostId) : undefined;
  const { service } = backgroundSnapshot;
  const preferenceBlock = restriction ?? (backgroundHost?.status === "notAuthorized" ? "此手机未获电脑授权"
    : !background ? "逐台设置不可用"
    : !scope ? "等待手机登记与电脑授权核实"
    : !backgroundHost ? "本机偏好暂不可用" : undefined);
  const backgroundEnabled = backgroundHost?.preferences.backgroundEnabled === true;
  const backgroundRestricted = service?.backgroundRestricted === true || service?.reason === "backgroundRestricted"
    || notifications?.backgroundRestricted === true;
  const backgroundBlock = preferenceBlock ?? (!backgroundEnabled && !service ? "本机后台服务暂不可用" : undefined);
  const backgroundStatus = backgroundEnabled && backgroundRestricted ? "Android 限制了后台运行"
    : backgroundHost ? backgroundConnectionLabel(backgroundHost, service, phase, backgroundSnapshot.resuming) : undefined;
  const canResume = backgroundEnabled && !preferenceBlock && !backgroundRestricted && !backgroundSnapshot.resuming
    && (service?.userStopped || service?.reason === "startDenied" || service?.reason === "startFailed");

  const reminders = backgroundHost && resolvePlatformHostReminders(backgroundHost.preferences, backgroundHost.legacyTurnResults);
  const explicitKinds = backgroundHost?.preferences.reminders?.kinds ?? DEFAULT_PLATFORM_HOST_REMINDER_KINDS;
  const capabilities = connected && businessCaps?.length
    ? REMINDERS.filter(({ capability }) => businessCaps.includes(capability)).map(({ kind }) => kind)
    : backgroundHost?.reminderCapabilities;
  const online = connected || (backgroundHost?.status === "connected" && service?.running === true);
  const hasReminders = reminders?.enabled === true;
  const pushEnabled = backgroundHost?.preferences.pushEnabled === true;
  const pushBlock = preferenceBlock ?? (!pushEnabled && (pushStatus.status === "unsupported" || pushStatus.status === "checking")
    ? platformPushStatusLabel(pushStatus) : undefined);
  const pushLabel = pushBlock ?? (!pushEnabled ? "已关闭" : !backgroundHost?.preferences.reminders?.enabled ? "请开启并选择提醒类型"
    : pushStatus.hosts.get(hostId) === "unsupported" ? "这台电脑暂不支持独立推送"
    : pushStatus.hosts.get(hostId) === "syncing" ? "推送待同步"
    : pushStatus.status === "active" && pushStatus.hosts.get(hostId) !== "active" ? "推送待同步" : platformPushStatusLabel(pushStatus));
  const chosenSupported = REMINDERS.filter(({ kind }) => reminders?.kinds.includes(kind) && capabilities?.includes(kind));
  let reminderStatus = "已关闭";
  if (preferenceBlock) reminderStatus = preferenceBlock;
  else if (hasReminders) {
    if (!reminders.kinds.length) reminderStatus = "请选择提醒类型";
    else if (notifications?.notificationsEnabled === false) reminderStatus = "系统通知已关闭";
    else if (!online) reminderStatus = "等待电脑连接";
    else if (!capabilities) reminderStatus = "正在核对电脑支持的提醒类型";
    else if (!chosenSupported.length) reminderStatus = "电脑未提供已选的提醒类型";
    else if (notificationSettings?.channelsSupported && chosenSupported.every(({ channel }) => notifications?.channels?.[channel] === false)) {
      reminderStatus = "已选通知通道均已关闭";
    } else if (notifications?.notificationsEnabled !== true
      || (notificationSettings?.channelsSupported && chosenSupported.every(({ channel }) => notifications?.channels?.[channel] !== true))) {
      reminderStatus = "系统通知状态未知";
    } else reminderStatus = "可接收在线提醒";
  }

  const saveConnectionPreference = async (patch: PlatformHostPreferencePatch, askPermission = false) => {
    if (!background || !scope || pendingConnection.current) return;
    pendingConnection.current = true;
    setSavingConnection(true);
    try {
      if (!await background.updatePreferences(scope, patch).catch(() => false)) {
        if (mounted.current) showToast("未能保存此电脑的设置，请核对授权后重试。", "error");
        return;
      }
      if (askPermission && mounted.current && AppState.currentState === "active" && notifications?.notificationsEnabled === false
        && notifications.canAskAgain && notificationSettings?.requestPermission) {
        try { await notificationSettings.requestPermission(); }
        catch { if (mounted.current) showToast("无法请求系统通知权限", "error"); }
        finally { if (mounted.current) refreshNotifications(); }
      }
    } finally {
      pendingConnection.current = false;
      if (mounted.current) setSavingConnection(false);
    }
  };
  const openBackgroundSettings = async () => {
    if (notificationSettings?.openBackgroundSettings) {
      try { await notificationSettings.openBackgroundSettings(); return; }
      catch { /* The in-app settings still show the available system actions. */ }
    }
    if (mounted.current) navigate({ name: "settings_notifications" });
  };
  const openEditor = (kind: "name" | "icon") => {
    setName(displayNameOverride);
    setNotice("");
    setEditor(kind);
  };
  const closeEditor = () => { if (!busy) setEditor(null); };
  const save = async (patch: { displayNameOverride?: string; iconKey?: ComputerIconKey }) => {
    if (!editor || busy || editingUnavailable) return;
    setNotice("");
    setBusy(true);
    const saved = await directory.savePreference(hostId, patch, session.loginSessionId).catch(() => false);
    if (!mounted.current || account?.getAuthorizedSession()?.loginSessionId !== session.loginSessionId) return;
    setBusy(false);
    if (!directory.getSnapshot().rows?.some(item => item.hostId === hostId)) return;
    if (!saved) { setNotice("未能保存本机显示设置，请重试。"); return; }
    Keyboard.dismiss();
    setEditor(null);
    showToast(patch.iconKey ? "已保存电脑图标" : patch.displayNameOverride?.trim() ? "已保存本机显示名" : "已恢复电脑原名", "success");
  };

  const hostMuteKey = hostTargetKey(hostId);
  const muteScope = notifPrefs.scope;
  const hostMuteDisabled = !notificationPrefs || muteScope?.accountId !== session.accountId || muteScope.platformOrigin !== session.platformOrigin;
  const hostMuted = !hostMuteDisabled && notifPrefs.mutedTargets[hostMuteKey]?.muted === true;
  const trimmedName = name.trim();
  const nameValid = isValidComputerName(trimmedName);
  const nameCount = [...trimmedName].length;
  const narrow = width - left - right <= 355;
  const inset = narrow ? metrics.space.lg : metrics.space.xl;
  const sheetStyle = { paddingLeft: inset + left, paddingRight: inset + right, gap: metrics.space.md };
  const available = width - left - right - 2 * inset;
  const compactIcons = narrow || available < 4 * (3 * fonts.small * fontScale + 18) + 3 * metrics.space.sm;
  const stackActions = available < 2 * (5 * fonts.body * fontScale + 24) + metrics.space.md;
  const actionStyle = { flex: stackActions ? undefined : 1, minHeight: 48, borderRadius: 14, paddingHorizontal: metrics.space.md };

  const page = <ManagementPage plain title="电脑设置" onBack={back}>
    <ManagementHero title={title} subtitle={`${row.osVersion} · ${status}${displayNameOverride ? ` · 原名 ${originalName}` : ""}`}
      leading={<ManagementTile size={56}><ComputerIcon iconKey={iconKey} size={28} color={colors.replyActionInk} /></ManagementTile>} />
    {instances.failure && <Hint accessibilityLiveRegion="polite">显示上次核实的电脑资料。{sourceLabel(instances)}</Hint>}
    <ManagementGroup title="显示" hint={preference === null ? "暂时无法读取此电脑的本机显示设置。" : "仅影响这部手机上的显示。"}>
      <ManagementRow label="显示名" value={displayNameOverride || "使用电脑原名"} disabled={editingUnavailable}
        leading={<PencilIcon size={20} color={colors.text} />} accessibilityLabel={`编辑显示名，${displayNameOverride || "使用电脑原名"}`}
        onPress={() => openEditor("name")} />
      <ManagementRow label="图标" value={computerIcons[iconKey]} disabled={editingUnavailable}
        leading={<ComputerIcon iconKey={iconKey} size={20} color={colors.text} />} accessibilityLabel={`选择电脑图标，${computerIcons[iconKey]}`}
        onPress={() => openEditor("icon")} />
    </ManagementGroup>
    <ManagementGroup divider title="连接" hint={!backgroundEnabled && !backgroundBlock ? "开启后会在锁屏或切换 App 时尝试保持这台电脑在线，可能增加耗电。" : undefined}>
      <ManagementRow label="前台状态" value={connected ? <Text style={text(fonts.small, { color: colors.v2Green })}>当前连接</Text>
        : restriction ? "授权受限" : "未连接"} />
      <ManagementRow label="后台长连接" subtitle={backgroundBlock ?? backgroundStatus} checked={backgroundEnabled}
        disabled={savingConnection || !!backgroundBlock} onPress={() => void saveConnectionPreference({ backgroundEnabled: !backgroundEnabled })} />
      {canResume && background ? <ManagementRow label={service?.userStopped ? "恢复后台服务" : "重试启动后台服务"}
        onPress={() => void background.resume().then(ok => {
          if (!ok && mounted.current) showToast("无法恢复后台服务，请核对电脑授权后重试。", "error");
        })} /> : null}
      {backgroundEnabled && !preferenceBlock && backgroundRestricted ? <ManagementRow label="打开 Android 后台设置"
        onPress={() => void openBackgroundSettings()} /> : null}
    </ManagementGroup>
    <ManagementGroup divider title="通知">
      <ManagementRow label="本机静音" subtitle="静音期间仍累加未读灰点，不弹窗不响铃" checked={hostMuted} disabled={hostMuteDisabled}
        accessibilityLabel="电脑本机静音" onPress={() => {
          if (hostMuteDisabled || notificationPrefs.getSnapshot().scope !== muteScope) return;
          notificationPrefs.setTargetMuted(hostMuteKey, hostMuted ? null : { muted: true });
        }} />
      <ManagementRow label="提醒" subtitle={hasReminders && backgroundHost?.preferences.reminders === null
        ? `沿用旧版回合提醒 · ${reminderStatus}` : reminderStatus} checked={hasReminders} disabled={savingConnection || !!preferenceBlock}
        onPress={() => void saveConnectionPreference({ reminders: { enabled: !hasReminders, kinds: explicitKinds } }, !hasReminders)} />
      <ManagementRow label="独立推送" subtitle={pushLabel} checked={pushEnabled} disabled={savingConnection || !!pushBlock}
        onPress={() => void saveConnectionPreference({ pushEnabled: !pushEnabled,
          ...(!pushEnabled && backgroundHost?.preferences.reminders === null && { reminders: { enabled: true, kinds: explicitKinds } }),
        }, !pushEnabled)} />
      {(() => {
        const webhookSummary = webhookState.status === "ready"
          ? summarizeWebhooksForHost(webhookState.webhooks, hostId, webhookState.serverEnabled, Date.now())
          : null;
        const webhookValue = webhookState.status === "loading" ? "读取中…"
          : webhookState.status === "unsupported" ? "暂不支持"
          : webhookSummary ? webhookSummary.value : "管理";
        const webhookSubtitle = webhookState.status === "unsupported" ? "当前 Gateway 版本暂不支持 Webhook 离线提醒"
          : webhookSummary ? webhookSummary.subtitle : "配置飞书、企业微信、钉钉、Bark 等离线提醒通道";
        return (
          <ManagementRow
            label="Webhook 离线提醒"
            subtitle={webhookSubtitle}
            value={webhookValue}
            onPress={() => navigate({ name: "settings_webhooks", hostId })}
          />
        );
      })()}
    </ManagementGroup>
    {hasReminders && <ManagementGroup title="提醒类型">
      {REMINDERS.map(({ kind, label, channel }) => {
        const selected = reminders.kinds.includes(kind);
        const unsupported = capabilities !== undefined && !capabilities.includes(kind);
        const hint = preferenceBlock ?? (unsupported ? "电脑未提供此类在线提醒"
          : notifications?.channels?.[channel] === false ? "Android 通知通道已关闭" : undefined);
        return <ManagementRow key={kind} label={label} subtitle={hint} checked={selected} accessibilityLabel={`${label}提醒`}
          disabled={savingConnection || !!preferenceBlock || (unsupported && !selected && !pushEnabled)} onPress={() => {
            const kinds: readonly PlatformReminderKind[] = selected ? reminders.kinds.filter(item => item !== kind) : [...reminders.kinds, kind];
            void saveConnectionPreference({ reminders: { enabled: true, kinds } }, !selected);
          }} />;
      })}
      {(notifications?.notificationsEnabled === false
        || REMINDERS.some(({ kind, channel }) => reminders.kinds.includes(kind) && notifications?.channels?.[channel] === false))
        ? <ManagementRow label="管理系统通知" onPress={() => navigate({ name: "settings_notifications" })} /> : null}
    </ManagementGroup>}
  </ManagementPage>;
  return <>
    {page}
    <CodexSheet visible={editor === "name"} onClose={closeEditor} title="编辑显示名" bottomInset={12} avoidKeyboard>
      <View style={sheetStyle}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: metrics.space.xs }}>
          <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>本机显示名</Text>
          <Text accessibilityLabel={`已输入 ${nameCount} 个字符，最多 ${COMPUTER_NAME_LIMIT} 个`}
            style={text(fonts.small, { color: nameValid ? colors.textSecondary : colors.danger })}>{nameCount} / {COMPUTER_NAME_LIMIT}</Text>
        </View>
        <TextInput accessibilityLabel="本机显示名" value={name} placeholder={originalName} placeholderTextColor={colors.textTertiary}
          accessibilityHint={`最多 ${COMPUTER_NAME_LIMIT} 个字符，留空并保存可恢复原名`}
          onChangeText={value => { setName(value); setNotice(""); }} editable={!busy} maxLength={COMPUTER_NAME_LIMIT * 2}
          style={text(fonts.title, { color: colors.text, minHeight: 48, paddingHorizontal: metrics.space.md,
            paddingVertical: 10, borderRadius: 12, backgroundColor: colors.v2Soft })} />
        <Hint style={text(fonts.small, { color: colors.textSecondary })}>留空并保存即可恢复原名「{originalName}」。</Hint>
        {(!nameValid || !!notice) && <Hint accessibilityLiveRegion="polite" style={{ color: colors.danger }}>
          {notice || `请检查显示名，最多 ${COMPUTER_NAME_LIMIT} 个字符，不能含控制字符。`}
        </Hint>}
        <View style={{ flexDirection: stackActions ? "column" : "row", gap: metrics.space.md, marginTop: metrics.space.sm }}>
          <ActionButton label="恢复原名" disabled={busy} style={{ ...actionStyle, backgroundColor: colors.v2Soft }}
            onPress={() => void save({ displayNameOverride: "" })} />
          <ActionButton label={busy ? "正在保存…" : "保存"} variant="primary" disabled={busy || !nameValid}
            style={{ ...actionStyle, backgroundColor: colors.replyActionInk }} onPress={() => void save({ displayNameOverride: trimmedName })} />
        </View>
      </View>
    </CodexSheet>
    <CodexSheet visible={editor === "icon"} onClose={closeEditor} title="选择电脑图标" bottomInset={12}>
      <View style={sheetStyle}>
        <View accessibilityRole="radiogroup" accessibilityLabel="电脑图标" style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
          {(Object.keys(computerIcons) as ComputerIconKey[]).map(key => <Pressable key={key} accessibilityRole="radio"
            accessibilityLabel={computerIcons[key]} accessibilityHint="点选后立即保存在本机"
            accessibilityState={{ checked: key === iconKey, disabled: busy, busy }} disabled={busy}
            onPress={() => void save({ iconKey: key })} style={({ pressed }) => ({ flexBasis: compactIcons ? "45%" : "20%", flexGrow: 1,
              minHeight: compactIcons ? 66 : 84, alignItems: "center", justifyContent: "center", gap: compactIcons ? 6 : 10, padding: metrics.space.sm,
              borderWidth: 1, borderRadius: 14, borderColor: key === iconKey ? colors.replyActionInk : colors.border,
              backgroundColor: pressed || key === iconKey ? colors.v2Tint : colors.bgSheet })}>
            <ComputerIcon iconKey={key} size={26} color={key === iconKey ? colors.replyActionInk : colors.text} />
            <Text style={text(fonts.small, { color: key === iconKey ? colors.replyActionInk : colors.text,
              weight: key === iconKey ? "600" : "400", textAlign: "center" })}>{computerIcons[key]}</Text>
          </Pressable>)}
        </View>
        <Hint style={text(fonts.small, { color: colors.textSecondary })}>点选后立即保存，仅在这部手机上显示。</Hint>
        {!!notice && <Hint accessibilityLiveRegion="polite" style={{ color: colors.danger }}>{notice}</Hint>}
      </View>
    </CodexSheet>
  </>;
}
