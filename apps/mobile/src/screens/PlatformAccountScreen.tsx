import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { AppState, BackHandler, Keyboard, Pressable, Text, TextInput, View, type TextInputProps } from "react-native";
import {
  isPlatformPassword, parsePlatformProfileNameRequest, PLATFORM_DISPLAY_NAME_MAX_LENGTH,
  PLATFORM_PASSWORD_MAX_BYTES, PLATFORM_PASSWORD_MIN_BYTES, type PlatformAvatar,
} from "@dsh-mobile/protocol";
import type { PlatformAccountClient, PlatformAccountFailure, PlatformPhoneView } from "../agent/platform-account.ts";
import type { PlatformOverlay, PlatformOverlayState } from "../agent/platform-overlay.ts";
import type { PlatformSessionRecord } from "../contracts/platform-session.ts";
import type { PluginClipboard } from "../contracts/plugin-interactions.ts";
import type { TailnetProbe } from "../contracts/tailnet.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { ConnectorsIcon, CopyIcon, DotIcon, GalleryIcon, InfoIcon, LockIcon, PencilIcon, PhoneIcon, PowerIcon, RefreshIcon, SuccessIcon } from "../ui/codex/icons.tsx";
import { ManagementGroup, ManagementHero, ManagementPage, ManagementRow } from "../ui/codex/ManagementPage.tsx";
import { PlatformSignOutSheet, useOverlayState } from "../ui/codex/PlatformAccountControls.tsx";
import { deviceActions, diagnosticLines, emptyList, failureLabel, refreshedList, sourceLabel } from "../ui/codex/platform-account-view.ts";
import { ActionButton, text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { usePlatformAction } from "../ui/codex/usePlatformAction.ts";
import { UserAvatar, useAccountAvatar } from "../ui/codex/UserAvatar.tsx";
import { AVATAR_PRESETS } from "../theme/appearance-identity.ts";
import { pickCustomAvatarImage } from "../theme/avatar-picker.ts";
import { AppConnectionsModal } from "./AppConnectionsScreen.tsx";

interface PlatformAccountScreenProps {
  client: PlatformAccountClient;
  overlay?: PlatformOverlay | undefined;
  clipboard?: PluginClipboard | undefined;
  onBack: () => void;
}

const registrationLabels = { enabled: "已登记", disabled: "已停用", revoked: "已撤销" };
const approvalLabels = { approved: "已通过", pending: "待审核", rejected: "未通过" };
const accountRoles = { admin: "管理员", user: "普通用户" };
const accountStates = { active: "已启用", disabled: "已停用", invited: "待激活" };
type EditAccount = "name" | "password" | "avatar";
const overlayStatusLabels: Record<PlatformOverlayState, { label: string; tone?: "online" | "warn" }> = {
  idle: { label: "正在检查" },
  unregistered: { label: "未接入" },
  pending: { label: "等待审核", tone: "warn" },
  blocked: { label: "接入受限", tone: "warn" },
  approved: { label: "已获批（未启用工作台网络）", tone: "online" },
  enrolling: { label: "正在连接" },
  reporting: { label: "正在确认" },
  ready: { label: "就绪", tone: "online" },
  retrying: { label: "正在重试", tone: "warn" },
};

export function PlatformAccountScreen(props: PlatformAccountScreenProps) {
  const session = useSyncExternalStore(props.client.subscribeSession, props.client.getAuthorizedSession);
  if (!session) return null;
  return <AccountScreen key={`${session.accountId}:${session.loginSessionId}`} {...props} session={session} />;
}

const noSubscription = () => () => {};
const noProbe = () => undefined;
const pathLabels = { direct: "直连", derp: "DERP 中继", "peer-relay": "对端中继" };

function TailnetPathRow({ label, overlay, probe }: { label: string; overlay: PlatformOverlay; probe: TailnetProbe }) {
  const sample = useSyncExternalStore(overlay.subscribePaths, () => overlay.getPath(probe));
  useEffect(() => { void overlay.probePath(probe); }, [overlay, probe]);
  const result = sample?.result;
  const busy = !!sample && !result;
  const value = result && result.path !== "unknown" ? `${pathLabels[result.path]} · ${result.latencyMs} ms` : busy ? "测量中…" : "未知";
  return <ManagementRow label={label} value={value} disabled={busy} chevron={false} leading={<RefreshIcon size={18} />}
    subtitle={result ? `${new Date(sample.at).toLocaleTimeString()} 测量，点按重测` : "Tailscale 路径与往返时延"}
    accessibilityLabel={`${label}，${value}，重新测量`} onPress={() => { void overlay.probePath(probe); }} />;
}

function TailnetDiagnostics({ overlay }: { overlay: PlatformOverlay }) {
  const { platformBusiness, botStore } = useAppStore(state => state.deps);
  const workbench = useSyncExternalStore(platformBusiness?.subscribe ?? noSubscription, platformBusiness?.getTailnetProbe ?? noProbe);
  const bot = useSyncExternalStore(botStore?.subscribeTailnetProbe ?? noSubscription, botStore?.getTailnetProbe ?? noProbe);
  return <ManagementGroup title="Tailscale 路径" hint={workbench || bot ? "仅显示本次探测的路径和往返时延，每 5 秒可重测。" : undefined}>
    {workbench && <TailnetPathRow label="工作台" overlay={overlay} probe={workbench} />}
    {bot && <TailnetPathRow label="Bot" overlay={overlay} probe={bot} />}
    {!workbench && !bot && <ManagementRow label="连接路径" value="未知" subtitle="当前没有可测量的托管网络连接" />}
  </ManagementGroup>;
}

function AccountScreen({ client, overlay, clipboard, onBack, session }: PlatformAccountScreenProps & { session: PlatformSessionRecord }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const showToast = useAppStore(state => state.showToast);
  const profile = useSyncExternalStore(client.subscribeAccountProfile, client.getAccountProfile);
  const phase = useOverlayState(overlay);
  const timeline = useSyncExternalStore(client.subscribeRequestTimeline, client.getRequestTimeline);
  const { busy, notice, run } = usePlatformAction(client);
  const [registrations, setRegistrations] = useState(emptyList<PlatformPhoneView>);
  const [diagnostics, setDiagnostics] = useState(false);
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const [edit, setEdit] = useState<EditAccount | null>(null);
  const [profileFailure, setProfileFailure] = useState<PlatformAccountFailure | null>(null);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [copied, setCopied] = useState<string>();
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(undefined), 2500);
    return () => clearTimeout(timer);
  }, [copied]);
  const { accountId, loginSessionId, deviceId, deviceKeyFingerprint } = session;
  const avatar = useAccountAvatar(client, accountId);
  const currentLogin = useCallback(() => {
    const current = client.getAuthorizedSession();
    return current?.loginSessionId === loginSessionId && current.accountId === accountId
      && current.deviceId === deviceId && current.deviceKeyFingerprint === deviceKeyFingerprint;
  }, [client, loginSessionId, accountId, deviceId, deviceKeyFingerprint]);
  const readRegistration = useCallback(async (signal: AbortSignal) => {
    const result = await client.listRegistrations({ signal });
    if (signal.aborted || !currentLogin()) return;
    setRegistrations(previous => refreshedList(!result.ok && (result.status === 401 || result.status === 403)
      ? emptyList<PlatformPhoneView>() : previous, result, Date.now()));
    return result;
  }, [client, currentLogin]);

  const readProfile = useCallback(async (signal: AbortSignal) => {
    const result = await client.getProfile({ signal, expectedLoginSessionId: loginSessionId });
    if (!signal.aborted && currentLogin()) setProfileFailure(result.ok ? null : result);
  }, [client, currentLogin, loginSessionId]);
  useEffect(() => { run(async signal => { await readRegistration(signal); }); }, [readRegistration, run]);
  useEffect(() => {
    const controller = new AbortController();
    void readProfile(controller.signal);
    return () => controller.abort();
  }, [readProfile]);
  useEffect(() => () => clipboard?.retire(), [clipboard]);
  useEffect(() => {
    if (!diagnostics) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => { setDiagnostics(false); return true; });
    return () => subscription.remove();
  }, [diagnostics]);

  const { phone, canRegister } = deviceActions(registrations, accountId, deviceId, deviceKeyFingerprint);
  const unknown = registrations.failure ? "未知" : "正在查询";
  const registrationLabel = phone ? registrationLabels[phone.status] : registrations.rows === null ? unknown : "未登记";
  const approvalLabel = phone ? approvalLabels[phone.approval] : registrations.rows === null ? unknown : "尚无审核";
  let networkPhase = phase;
  if (phase !== null) {
    if (registrations.failure?.status === 401 || registrations.failure?.status === 403) networkPhase = "blocked";
    else if (registrations.rows !== null && !registrations.failure) {
      const enrollment = phone && "overlayStatus" in phone ? phone.overlayStatus : undefined;
      if (!phone) networkPhase = "unregistered";
      else if (phone.status !== "enabled" || phone.approval === "rejected" || enrollment === "revoke_pending") networkPhase = "blocked";
      else if (phone.approval === "pending") networkPhase = "pending";
      else if (phase === "ready" && (enrollment === "revoked" || overlay?.getReadyRegistrationId() !== phone.registrationId)) networkPhase = "idle";
    }
  }
  const network = networkPhase === null ? { label: "服务不可用" } : overlayStatusLabels[networkPhase];
  const networkColor = network.tone ? colors[network.tone] : colors.textSecondary;
  const networkValue = <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
    <DotIcon size={7} color={networkColor} />
    <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: networkColor, flexShrink: 1 })}>{network.label}</Text>
  </View>;
  const profileUnavailable = profileFailure?.status === 404 || profileFailure?.code === "request/invalid";
  const accountIdLabel = `${accountId.slice(0, 8)}…${accountId.slice(-4)}`;
  const copy = (content: string, confirmation: string) => run(async signal => {
    if (!clipboard || !currentLogin()) return;
    setCopied(undefined);
    try { await clipboard.copy(content, Date.now() + 3000); }
    catch {
      if (!signal.aborted && currentLogin()) showToast("复制失败，请重试", "error");
      return;
    }
    if (!signal.aborted && currentLogin()) { setCopied(confirmation); showToast(confirmation, "success"); }
  });
  const copyIcon = (confirmation: string) => copied === confirmation ? <SuccessIcon size={18} color={colors.online} /> : <CopyIcon size={18} />;
  const feedback = notice ? <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.textSecondary })}>{notice}</Text> : null;

  if (edit === "avatar") return <AvatarEditScreen client={client} loginSessionId={loginSessionId}
    name={client.getAccountDisplayName()} current={avatar ?? null} onBack={() => setEdit(null)}
    onSaved={() => { setEdit(null); showToast("头像已保存", "success"); }} />;

  if (edit) return <AccountEditScreen mode={edit} client={client} loginSessionId={loginSessionId}
    displayName={profile?.displayName ?? ""} onBack={() => setEdit(null)} onSaved={() => {
      setProfileFailure(null);
      setEdit(null);
      showToast("显示名称已保存", "success");
    }} />;

  if (diagnostics) {
    const entries = diagnosticLines(timeline);
    return <ManagementPage key="diagnostics" title="平台诊断" onBack={() => setDiagnostics(false)}>
      <ManagementGroup title="请求状态">
        <ManagementRow label="账号登录" value="已登录" />
        <ManagementRow label="手机登记" value={registrationLabel} />
        <ManagementRow label="审核状态" value={approvalLabel} />
        <ManagementRow label="托管网络" value={networkValue} />
      </ManagementGroup>
      {networkPhase === "ready" && overlay && <TailnetDiagnostics overlay={overlay} />}
      <ManagementGroup title="最近平台请求">
        <Text selectable style={text(fonts.small, { color: colors.textSecondary, padding: metrics.space.md })}>
          {entries.join("\n") || "暂无平台请求记录"}
        </Text>
        <ManagementRow label={copied === "已复制诊断摘要" ? copied : "复制诊断摘要"} leading={copyIcon("已复制诊断摘要")} chevron={false} disabled={busy || !clipboard || entries.length === 0}
          onPress={() => copy(entries.join("\n"), "已复制诊断摘要")} />
      </ManagementGroup>
      {feedback}
    </ManagementPage>;
  }

  return <ManagementPage key="account" title="账号管理" onBack={onBack}>
    <ManagementHero title={client.getAccountDisplayName()} subtitle={profile ? `@${profile.username} · Cetus 平台` : "Cetus 平台"}
      leading={<UserAvatar avatar={avatar} name={client.getAccountDisplayName()} size={52} />} />
    <ManagementGroup title="账号资料" hint={profileUnavailable ? "当前 Gateway 版本暂不支持 App 内修改账号资料。" : undefined}>
      <ManagementRow label="头像" value={<UserAvatar avatar={avatar} name={client.getAccountDisplayName()} size={28} crown={false} />}
        accessibilityLabel="修改头像" onPress={() => setEdit("avatar")} />
      <ManagementRow label="显示名称" leading={<PencilIcon size={18} />} subtitle="群聊和 Bot 用这个名字称呼你" value={profile?.displayName ?? "未知"} disabled={profileUnavailable}
        onPress={() => setEdit("name")} />
      <ManagementRow label="用户名" value={profile?.username ?? "未知"} />
      <ManagementRow label="角色" value={profile?.role ? accountRoles[profile.role] : "未知"} />
      <ManagementRow label="账号状态" value={profile?.status ? accountStates[profile.status] : "未知"} />
      {profile?.createdAt !== undefined && <ManagementRow label="创建时间" value={new Date(profile.createdAt).toLocaleDateString()} />}
      <ManagementRow label="当前平台" value={client.getPlatformOrigin()} />
      <ManagementRow label={clipboard ? copied === "已复制账号 ID" ? copied : "复制账号 ID" : "账号 ID"} value={clipboard ? accountIdLabel : accountId}
        leading={clipboard ? copyIcon("已复制账号 ID") : undefined} chevron={false}
        accessibilityLabel={clipboard ? `复制账号 ID，${accountId}` : undefined}
        {...(clipboard ? { disabled: busy, onPress: () => copy(accountId, "已复制账号 ID") } : {})} />
      <ManagementRow label="修改密码" leading={<LockIcon size={18} color={colors.textSecondary} />}
        disabled={profileUnavailable} onPress={() => setEdit("password")} />
      {profileFailure && <ManagementRow label="刷新账号资料" chevron={false} leading={<RefreshIcon size={18} color={colors.textSecondary} />}
        disabled={busy} onPress={() => run(readProfile)} />}
    </ManagementGroup>
    <ManagementGroup title="本机接入" {...(registrations.failure ? { hint: sourceLabel(registrations) } : {})}>
      <ManagementRow label="手机登记" value={registrationLabel} />
      <ManagementRow label="审核状态" value={approvalLabel} />
      <ManagementRow label="托管网络" value={networkValue} />
      {canRegister && <ManagementRow label="登记此手机" chevron={false} leading={<PhoneIcon size={18} />} disabled={busy} onPress={() => run(async signal => {
        if (!currentLogin()) return;
        const result = await client.registerPhone({ signal });
        if (!result.ok) return failureLabel(result, "登记手机");
        if (signal.aborted || !currentLogin()) return;
        overlay?.refresh();
        await readRegistration(signal);
      })} />}
      <ManagementRow label="刷新接入状态" chevron={false} leading={<RefreshIcon size={18} color={colors.textSecondary} />}
        disabled={busy} onPress={() => run(async signal => {
          if (!currentLogin()) return;
          overlay?.refresh({ recover: true });
          const result = await readRegistration(signal);
          if (result?.ok) showToast("已刷新接入状态", "success");
        })} />
    </ManagementGroup>
    <ManagementGroup>
      <ManagementRow label="连接应用" leading={<ConnectorsIcon size={18} />} onPress={() => setConnectionsOpen(true)} />
      <ManagementRow label="平台诊断" leading={<InfoIcon size={18} color={colors.textSecondary} />} onPress={() => setDiagnostics(true)} />
      <ManagementRow label="退出登录" chevron={false} leading={<PowerIcon size={18} color={colors.danger} />} tone="danger"
        disabled={busy} onPress={() => setConfirmSignOut(true)} />
    </ManagementGroup>
    {feedback}
    {connectionsOpen && <AppConnectionsModal client={client} onClose={() => setConnectionsOpen(false)} />}
    {confirmSignOut && <PlatformSignOutSheet onClose={() => setConfirmSignOut(false)} onConfirm={() => {
      setConfirmSignOut(false);
      if (!currentLogin()) return;
      run(async signal => {
        const result = await client.logout({ signal, expectedLoginSessionId: loginSessionId });
        if (!result.ok) return failureLabel(result, "退出账号");
      });
    }} />}
  </ManagementPage>;
}

function AccountEditScreen({ mode, client, loginSessionId, displayName, onBack, onSaved }: {
  mode: EditAccount;
  client: PlatformAccountClient;
  loginSessionId: string;
  displayName: string;
  onBack: () => void;
  onSaved: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [name, setName] = useState(displayName);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const { busy, notice, run } = usePlatformAction(client);
  const passwordMode = mode === "password";
  const passwordRule = `新密码需为 ${PLATFORM_PASSWORD_MIN_BYTES} 至 ${PLATFORM_PASSWORD_MAX_BYTES} 个 UTF-8 字节。`;
  const clearPasswords = useCallback(() => {
    setCurrentPassword("");
    setNewPassword("");
    setConfirmation("");
  }, []);

  useEffect(() => {
    const back = BackHandler.addEventListener("hardwareBackPress", () => { onBack(); return true; });
    return () => back.remove();
  }, [onBack]);
  useEffect(() => {
    if (!passwordMode) return;
    const state = AppState.addEventListener("change", next => { if (next === "background") clearPasswords(); });
    return () => state.remove();
  }, [passwordMode, clearPasswords]);

  const field = (label: string, options: TextInputProps) => <View style={{ gap: metrics.space.sm }}>
    <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>{label}</Text>
    <TextInput {...options} accessibilityLabel={label} editable={!busy} autoCorrect={false} underlineColorAndroid="transparent"
      style={text(fonts.body, { color: colors.text, minHeight: 52, borderRadius: metrics.radius.card, borderWidth: 1,
        borderColor: colors.border, backgroundColor: colors.bgElevated, paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.sm })} />
  </View>;
  const passwordInput = { secureTextEntry: true, autoCapitalize: "none", maxLength: PLATFORM_PASSWORD_MAX_BYTES } as const;
  const submit = () => run(async signal => {
    if (!passwordMode) {
      const input = parsePlatformProfileNameRequest({ displayName: name });
      if (!input) return `请输入 1 至 ${PLATFORM_DISPLAY_NAME_MAX_LENGTH} 个字符的单行显示名称。`;
      Keyboard.dismiss();
      const result = await client.updateDisplayName(input.displayName, { signal, expectedLoginSessionId: loginSessionId });
      if (!result.ok) return failureLabel(result, "保存显示名称");
      if (!signal.aborted) onSaved();
      return;
    }
    if (!isPlatformPassword(currentPassword)) return "请输入有效的当前密码。";
    if (!isPlatformPassword(newPassword)) return passwordRule;
    if (newPassword !== confirmation) return "两次输入的新密码不一致。";
    Keyboard.dismiss();
    clearPasswords();
    const result = await client.changePassword({ currentPassword, newPassword, confirmation, signal, expectedLoginSessionId: loginSessionId });
    if (result.ok) return;
    if (result.status === 403 && result.code === "auth/invalid") return "当前密码有误，请核对后重试。";
    return failureLabel(result, "修改密码");
  });

  return <ManagementPage title={passwordMode ? "修改密码" : "修改显示名称"} onBack={onBack}>
    {passwordMode ? <>
      {field("当前密码", { ...passwordInput, value: currentPassword, onChangeText: setCurrentPassword, autoComplete: "current-password" })}
      {field("新密码", { ...passwordInput, value: newPassword, onChangeText: setNewPassword, autoComplete: "new-password" })}
      {field("确认新密码", { ...passwordInput, value: confirmation, onChangeText: setConfirmation, autoComplete: "off" })}
      <Text style={text(fonts.small, { color: colors.textSecondary })}>{passwordRule}修改后，所有浏览器和 App 登录会失效。</Text>
    </> : field("显示名称", { value: name, onChangeText: setName, autoComplete: "off", maxLength: 2 * PLATFORM_DISPLAY_NAME_MAX_LENGTH })}
    {notice && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>{notice}</Text>}
    <ActionButton label={busy ? "正在保存…" : passwordMode ? "修改密码" : "保存显示名称"} variant="primary" disabled={busy} onPress={submit} />
  </ManagementPage>;
}

/** Pick a built-in Bot portrait or an album picture. People keep a crown badge in chats either way. */
function AvatarEditScreen({ client, loginSessionId, name, current, onBack, onSaved }: {
  client: PlatformAccountClient;
  loginSessionId: string;
  name: string;
  current: PlatformAvatar | null;
  onBack: () => void;
  onSaved: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [choice, setChoice] = useState<PlatformAvatar | null>(current);
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  const { busy, notice, run } = usePlatformAction(client);
  useEffect(() => {
    const back = BackHandler.addEventListener("hardwareBackPress", () => { onBack(); return true; });
    return () => back.remove();
  }, [onBack]);
  const pick = () => {
    setPicking(true);
    setPickError(null);
    void pickCustomAvatarImage().then(result => {
      if (result.ok) setChoice({ kind: "image", dataUri: result.dataUri });
      else if (result.error) setPickError(result.error);
    }).finally(() => setPicking(false));
  };
  const save = () => run(async signal => {
    const result = await client.updateAvatar(choice, { signal, expectedLoginSessionId: loginSessionId });
    if (!result.ok) return result.status === 404 ? "当前 Gateway 版本暂不支持头像，请升级 Gateway。" : failureLabel(result, "保存头像");
    if (!signal.aborted) onSaved();
  });
  const tile = (key: string, selected: boolean, label: string, onPress: () => void, child: ReactNode) =>
    <Pressable key={key} accessibilityRole="radio" accessibilityState={{ selected }} accessibilityLabel={label} onPress={onPress}
      disabled={busy} style={({ pressed }) => ({ alignItems: "center", gap: metrics.space.xs, width: 76, paddingVertical: metrics.space.sm,
        borderRadius: metrics.radius.card, borderWidth: selected ? 2 : 1, borderColor: selected ? colors.text : colors.border,
        backgroundColor: colors.bgElevated, opacity: pressed ? 0.8 : 1 })}>
      {child}
      <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textSecondary })}>{label}</Text>
    </Pressable>;
  const sameChoice = JSON.stringify(choice) === JSON.stringify(current);
  return <ManagementPage title="修改头像" onBack={onBack}>
    <View style={{ alignItems: "center", gap: metrics.space.sm, paddingVertical: metrics.space.md }}>
      <UserAvatar avatar={choice} name={name} size={88} />
      <Text style={text(fonts.small, { color: colors.textSecondary, textAlign: "center" })}>头像右上角的小王冠表示真人，用来和 Bot 区分。</Text>
    </View>
    <ManagementGroup title="自己的图片">
      <ManagementRow label={picking ? "正在读取…" : "从相册选择"} leading={<GalleryIcon size={18} />} disabled={busy || picking} onPress={pick} />
      <ManagementRow label="使用名字首字" chevron={false} value={choice === null ? "已选" : undefined} disabled={busy} onPress={() => setChoice(null)} />
    </ManagementGroup>
    <ManagementGroup title="Bot 形象">
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm, padding: metrics.space.md }}>
        {AVATAR_PRESETS.map(preset => tile(preset.id, choice?.kind === "preset" && choice.preset === preset.avatar, preset.label.split(" ")[0] ?? preset.label,
          () => setChoice({ kind: "preset", preset: preset.avatar }),
          <UserAvatar avatar={{ kind: "preset", preset: preset.avatar }} name={name} size={44} crown={false} />))}
      </View>
    </ManagementGroup>
    {pickError || notice ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>
      {pickError ?? notice}
    </Text> : null}
    <ActionButton label={busy ? "正在保存…" : "保存头像"} variant="primary" disabled={busy || picking || sameChoice} onPress={save} />
  </ManagementPage>;
}
