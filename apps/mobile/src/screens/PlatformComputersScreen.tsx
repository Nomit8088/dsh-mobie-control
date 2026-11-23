import { useEffect, useState, useSyncExternalStore } from "react";
import { AppState, Keyboard, Pressable, RefreshControl, Text, TextInput, View } from "react-native";
import type { PlatformInstance } from "@dsh-mobile/protocol";
import type { PlatformOverlayState } from "../agent/platform-overlay.ts";
import { useNotificationSettings } from "../native/notification-settings.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import type { PlatformBusinessState } from "../store/platform-business.ts";
import { COMPUTER_NAME_LIMIT, computerIcons, computerPresentation, emptyComputers, noComputersSubscription,
  type ComputerIconKey, type PlatformComputersSnapshot } from "../store/platform-computers.ts";
import { FONT_SCALE_FACTORS } from "../theme/neumorphism.ts";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { ComputerIcon } from "../ui/codex/ComputerIcon.tsx";
import { RefreshIcon } from "../ui/codex/icons.tsx";
import { ManagementGroup, ManagementHero, ManagementIconButton, ManagementPage, ManagementRow, ManagementTile } from "../ui/codex/ManagementPage.tsx";
import { overlayLabels, useOverlayState } from "../ui/codex/PlatformAccountControls.tsx";
import { failureLabel, instanceAvailability, sourceLabel } from "../ui/codex/platform-account-view.ts";
import { ActionButton, Hint, text } from "../ui/codex/Primitives.tsx";
import { CodexSheet } from "../ui/codex/Sheet.tsx";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";


function useComputers() {
  const { platformAccount: account, platformOverlay: overlay, platformBusiness: business, platformComputers: directory } = useAppStore(state => state.deps);
  const instances = useSyncExternalStore(directory?.subscribe ?? noComputersSubscription, directory?.getSnapshot ?? emptyComputers);
  const active = useSyncExternalStore(business?.subscribe ?? noComputersSubscription, () => business?.getSnapshot().active ?? null);
  const phase = useOverlayState(overlay);
  return { session: account?.getAuthorizedSession(), directory, instances, active, phase };
}

function connectionLabel(row: PlatformInstance, state: PlatformComputersSnapshot, active: PlatformBusinessState["active"],
  phase: PlatformOverlayState | null, accountId: string): string {
  const denied = state.denied.get(row.hostId);
  if (denied?.detail === "missing-phone-grant") return "本机未获此电脑授权";
  if (denied?.detail === "missing-member") return "账号已失去此电脑的成员资格";
  if (denied) return "电脑授权受限";
  const permission = instanceAvailability(row, accountId);
  if (!permission.connect) return permission.reason;
  if (active?.accountId === accountId && active.hostId === row.hostId && phase === "ready") return "当前连接";
  if (phase !== "ready") return phase ? overlayLabels[phase] : "托管网络服务不可用";
  return state.failure ? "未连接 · 平台状态待核实" : `未连接 · ${permission.reason}`;
}

export function PlatformComputersScreen() {
  const colors = useCodexColors();
  const back = useAppStore(state => state.back);
  const navigate = useAppStore(state => state.navigate);
  const { session, directory, instances, active, phase } = useComputers();
  const refresh = () => { void directory?.refresh(); };
  const { rows, refreshing, failure } = instances;
  return <ManagementPage title="电脑管理" onBack={back} trailing={
    <ManagementIconButton label="刷新电脑" onPress={refresh} disabled={!directory || refreshing}><RefreshIcon /></ManagementIconButton>
  } scrollProps={{ refreshControl: <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.text} colors={[colors.text]} /> }}>
    {failure && <Hint accessibilityLiveRegion="polite">{rows === null ? "暂时无法查询电脑。" : "刷新失败，显示上次核实的电脑列表。"}{"\n"}{failureLabel(failure, "查询电脑")}</Hint>}
    {directory && session && rows?.length ? <ManagementGroup title="当前账号的电脑" hint={sourceLabel(instances)}>
      {rows.map(row => {
        const { title, iconKey } = computerPresentation(instances, row.hostId, row.displayName);
        const status = connectionLabel(row, instances, active, phase, session.accountId);
        return <ManagementRow key={row.hostId} label={title} subtitle={`${row.osVersion} · ${status}`}
          leading={<ManagementTile><ComputerIcon iconKey={iconKey} /></ManagementTile>}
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
  const colors = useCodexColors();
  const { settings } = useTheme();
  const fontScale = FONT_SCALE_FACTORS[settings.fontScale];
  const back = useAppStore(state => state.back);
  const business = useAppStore(state => state.deps.platformBusiness);
  const notificationSettings = useAppStore(state => state.deps.notificationSettings);
  const { snapshot: notifications } = useNotificationSettings(notificationSettings);
  const onlineReminders = useSyncExternalStore(business?.subscribe ?? noComputersSubscription,
    () => business?.getSnapshot().onlineReminders ?? false);
  const { session, directory, instances, active, phase } = useComputers();
  const overlay = useAppStore(state => state.deps.platformOverlay);
  const registrationId = overlay?.getReadyRegistrationId();
  const [editor, setEditor] = useState<"name" | "icon" | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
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

  if (!session || !directory || !row) return <ManagementPage title="电脑设置" onBack={back}>
    <Hint>{instances.rows === null ? "尚未核实此电脑的权限" : "平台当前未返回这台电脑，请核对账号的电脑授权。"}</Hint>
  </ManagementPage>;

  const status = connectionLabel(row, instances, active, phase, session.accountId);
  const connected = active?.accountId === session.accountId && active.hostId === hostId && phase === "ready";
  const restriction = instances.denied.has(hostId) || !instanceAvailability(row, session.accountId).connect;
  const resultChannel = notifications?.channels?.["cetus-session-results"];
  let reminderStatus = "当前未订阅";
  if (restriction) reminderStatus = "授权受限";
  else if (notifications?.notificationsEnabled === false) reminderStatus = "系统通知已关闭";
  else if (!connected) reminderStatus = "需连接电脑";
  else if (resultChannel === false) reminderStatus = "回合结果通道已关闭";
  else if (onlineReminders) reminderStatus = notifications?.notificationsEnabled === true
    && (!notificationSettings?.channelsSupported || resultChannel === true) ? "已订阅" : "已订阅 · 系统状态未知";
  const closeEditor = () => { if (!busy) setEditor(null); };
  const save = async (patch: { displayNameOverride?: string; iconKey?: ComputerIconKey }) => {
    setNotice("");
    setBusy(true);
    const saved = await directory.savePreference(hostId, patch, session.loginSessionId);
    setBusy(false);
    if (!saved) { setNotice("未能保存本机显示设置，请重试。"); return; }
    Keyboard.dismiss();
    setEditor(null);
  };

  return <ManagementPage title="电脑设置" onBack={back}>
    <ManagementHero title={title} subtitle={`${row.osVersion} · ${status}`}
      leading={<ManagementTile size={52}><ComputerIcon iconKey={iconKey} size={24} /></ManagementTile>} />
    {instances.failure && <Hint accessibilityLiveRegion="polite">显示上次核实的电脑资料。{sourceLabel(instances)}</Hint>}
    <ManagementGroup title="显示" hint={preference === null ? "暂时无法读取此电脑的本机显示设置。" : "仅影响这部手机上的显示。"}>
      <ManagementRow label="显示名" value={displayNameOverride || "使用电脑原名"} disabled={editingUnavailable}
        onPress={() => { setName(displayNameOverride); setNotice(""); setEditor("name"); }} />
      <ManagementRow label="图标" value={computerIcons[iconKey]} disabled={editingUnavailable}
        leading={<ComputerIcon iconKey={iconKey} />} onPress={() => { setNotice(""); setEditor("icon"); }} />
    </ManagementGroup>
    <ManagementGroup title="连接" hint={restriction ? status : "当前版本支持首页的前台连接。按电脑启用后台连接尚未开放。"}>
      <ManagementRow label="前台状态" value={connected ? "当前连接" : restriction ? "授权受限" : "未连接"} />
      <ManagementRow label="后台长连接" value="尚未开放" />
    </ManagementGroup>
    <ManagementGroup title="通知" hint="独立推送和逐台提醒设置尚未开放。可在「通知与后台」查看 Android 通知权限。">
      <ManagementRow label="在线回合提醒" value={reminderStatus} />
      <ManagementRow label="消息提醒设置" value="尚未开放" />
    </ManagementGroup>
    <CodexSheet visible={editor === "name"} onClose={closeEditor} title="编辑显示名" bottomInset={12} avoidKeyboard>
      <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
        <Text style={text(metrics.font.body * fontScale, { color: colors.text, weight: "600" })}>本机显示名</Text>
        <TextInput accessibilityLabel="本机显示名" value={name} placeholder={originalName} placeholderTextColor={colors.textTertiary}
          onChangeText={value => setName([...value].slice(0, COMPUTER_NAME_LIMIT).join(""))} editable={!busy} maxLength={COMPUTER_NAME_LIMIT * 2}
          style={text(metrics.font.body * fontScale, { color: colors.text, minHeight: 48, paddingHorizontal: metrics.space.md,
            borderWidth: 1, borderColor: colors.borderStrong, borderRadius: 12, backgroundColor: colors.bgRow })} />
        <Hint>留空可恢复电脑原名，最多 {COMPUTER_NAME_LIMIT} 个字符。</Hint>
        {!!notice && <Hint accessibilityLiveRegion="polite">{notice}</Hint>}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm, justifyContent: "flex-end" }}>
          <ActionButton label="恢复原名" disabled={busy} onPress={() => void save({ displayNameOverride: "" })} />
          <ActionButton label={busy ? "正在保存…" : "保存"} variant="primary" disabled={busy} onPress={() => void save({ displayNameOverride: name })} />
        </View>
      </View>
    </CodexSheet>
    <CodexSheet visible={editor === "icon"} onClose={closeEditor} title="选择电脑图标" bottomInset={12}>
      <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
        <View accessibilityRole="radiogroup" accessibilityLabel="电脑图标" style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
          {(Object.keys(computerIcons) as ComputerIconKey[]).map(key => <Pressable key={key} accessibilityRole="radio"
            accessibilityLabel={computerIcons[key]} accessibilityState={{ checked: key === iconKey, disabled: busy }} disabled={busy}
            onPress={() => void save({ iconKey: key })} style={({ pressed }) => ({ width: "30%", minWidth: 72,
              minHeight: 72, alignItems: "center", justifyContent: "center", gap: metrics.space.sm, padding: metrics.space.sm,
              borderWidth: 1, borderRadius: 12, borderColor: key === iconKey ? colors.textSecondary : colors.border,
              backgroundColor: pressed || key === iconKey ? colors.bgPill : colors.bgElevated })}>
            <ComputerIcon iconKey={key} size={24} />
            <Text style={text(metrics.font.small * fontScale, { color: colors.text, textAlign: "center" })}>{computerIcons[key]}</Text>
          </Pressable>)}
        </View>
        {!!notice && <Hint accessibilityLiveRegion="polite">{notice}</Hint>}
      </View>
    </CodexSheet>
  </ManagementPage>;
}
