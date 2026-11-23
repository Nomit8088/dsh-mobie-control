import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { BackHandler, Image, Linking, Text, View } from "react-native";
import whaleMark from "../../assets/brand/whale-maid.png";
import type { PlatformAccountClient, PlatformPhoneView } from "../agent/platform-account.ts";
import type { PlatformOverlay, PlatformOverlayState } from "../agent/platform-overlay.ts";
import type { PlatformSessionRecord } from "../contracts/platform-session.ts";
import type { PluginClipboard } from "../contracts/plugin-interactions.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { FONT_SCALE_FACTORS } from "../theme/neumorphism.ts";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { DotIcon, InfoIcon, PermissionReadOnlyIcon, PowerIcon, RefreshIcon } from "../ui/codex/icons.tsx";
import { ManagementGroup, ManagementHero, ManagementPage, ManagementRow, ManagementTile } from "../ui/codex/ManagementPage.tsx";
import { PlatformSignOutSheet, useOverlayState } from "../ui/codex/PlatformAccountControls.tsx";
import { deviceActions, diagnosticLines, emptyList, failureLabel, refreshedList, sourceLabel } from "../ui/codex/platform-account-view.ts";
import { text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";
import { usePlatformAction } from "../ui/codex/usePlatformAction.ts";

interface PlatformAccountScreenProps {
  client: PlatformAccountClient;
  overlay?: PlatformOverlay | undefined;
  clipboard?: PluginClipboard | undefined;
  onBack: () => void;
}

const registrationLabels = { enabled: "已登记", disabled: "已停用", revoked: "已撤销" };
const approvalLabels = { approved: "已通过", pending: "待审核", rejected: "未通过" };
const overlayStatusLabels: Record<PlatformOverlayState, { label: string; tone?: "online" | "warn" }> = {
  idle: { label: "正在检查" },
  unregistered: { label: "未接入" },
  pending: { label: "等待审核", tone: "warn" },
  blocked: { label: "接入受限", tone: "warn" },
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

function AccountScreen({ client, overlay, clipboard, onBack, session }: PlatformAccountScreenProps & { session: PlatformSessionRecord }) {
  const colors = useCodexColors();
  const fontScale = FONT_SCALE_FACTORS[useTheme().settings.fontScale];
  const showToast = useAppStore(state => state.showToast);
  const profile = useSyncExternalStore(client.subscribeAccountProfile, client.getAccountProfile);
  const phase = useOverlayState(overlay);
  const timeline = useSyncExternalStore(client.subscribeRequestTimeline, client.getRequestTimeline);
  const { busy, notice, run } = usePlatformAction(client);
  const [registrations, setRegistrations] = useState(emptyList<PlatformPhoneView>);
  const [diagnostics, setDiagnostics] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const { accountId, loginSessionId, deviceId, deviceKeyFingerprint } = session;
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

  useEffect(() => { run(async signal => { await readRegistration(signal); }); }, [readRegistration, run]);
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
    <Text accessibilityLiveRegion="polite" style={text(metrics.font.small * fontScale, { color: networkColor, flexShrink: 1 })}>{network.label}</Text>
  </View>;
  const centerUrl = client.getAccountCenterUrl();
  const accountIdLabel = `${accountId.slice(0, 8)}…${accountId.slice(-4)}`;
  const copy = (content: string, confirmation: string) => run(async signal => {
    if (!clipboard || !currentLogin()) return;
    await clipboard.copy(content, Date.now() + 3000);
    if (!signal.aborted && currentLogin()) showToast(confirmation, "success");
  });
  const feedback = notice ? <Text accessibilityLiveRegion="polite" style={text(metrics.font.small * fontScale, { color: colors.textSecondary })}>{notice}</Text> : null;

  if (diagnostics) {
    const entries = diagnosticLines(timeline);
    return <ManagementPage key="diagnostics" title="平台诊断" onBack={() => setDiagnostics(false)}>
      <ManagementGroup title="请求状态">
        <ManagementRow label="账号登录" value="已登录" />
        <ManagementRow label="手机登记" value={registrationLabel} />
        <ManagementRow label="审核状态" value={approvalLabel} />
        <ManagementRow label="托管网络" value={networkValue} />
      </ManagementGroup>
      <ManagementGroup title="最近平台请求">
        <Text selectable style={text(metrics.font.small * fontScale, { color: colors.textSecondary, padding: metrics.space.md })}>
          {entries.join("\n") || "暂无平台请求记录"}
        </Text>
        <ManagementRow label="复制诊断摘要" disabled={busy || !clipboard || entries.length === 0}
          onPress={() => copy(entries.join("\n"), "已复制诊断摘要")} />
      </ManagementGroup>
      {feedback}
    </ManagementPage>;
  }

  return <ManagementPage key="account" title="账号管理" onBack={onBack}>
    <ManagementHero title={client.getAccountDisplayName()} subtitle={profile ? `@${profile.username} · Cetus 平台` : "Cetus 平台"}
      leading={<ManagementTile size={52}>{profile
        ? <Text style={text(metrics.font.header, { color: colors.text, weight: "600" })}>{Array.from(profile.displayName)[0]}</Text>
        : <Image source={whaleMark} accessible={false} resizeMode="contain" style={{ width: 34, height: 34 }} />}
      </ManagementTile>} />
    <ManagementGroup title="账号资料">
      <ManagementRow label="当前平台" value={client.getPlatformOrigin()} />
      <ManagementRow label="账号 ID" value={clipboard ? accountIdLabel : accountId}
        accessibilityLabel={clipboard ? `复制账号 ID，${accountId}` : undefined}
        {...(clipboard ? { disabled: busy, onPress: () => copy(accountId, "已复制账号 ID") } : {})} />
      <ManagementRow label="修改密码" leading={<PermissionReadOnlyIcon size={18} color={colors.textSecondary} />}
        disabled={busy || centerUrl === null} onPress={() => run(async () => {
          if (centerUrl && currentLogin()) await Linking.openURL(centerUrl);
        })} />
    </ManagementGroup>
    <ManagementGroup title="本机接入" {...(registrations.failure ? { hint: sourceLabel(registrations) } : {})}>
      <ManagementRow label="手机登记" value={registrationLabel} />
      <ManagementRow label="审核状态" value={approvalLabel} />
      <ManagementRow label="托管网络" value={networkValue} />
      {canRegister && <ManagementRow label="登记此手机" disabled={busy} onPress={() => run(async signal => {
        if (!currentLogin()) return;
        const result = await client.registerPhone({ signal });
        if (!result.ok) return failureLabel(result, "登记手机");
        if (signal.aborted || !currentLogin()) return;
        overlay?.refresh();
        await readRegistration(signal);
      })} />}
      <ManagementRow label="刷新接入状态" leading={<RefreshIcon size={18} color={colors.textSecondary} />}
        disabled={busy} onPress={() => run(async signal => {
          if (!currentLogin()) return;
          overlay?.refresh({ recover: true });
          const result = await readRegistration(signal);
          if (result?.ok) showToast("已刷新接入状态", "success");
        })} />
    </ManagementGroup>
    <ManagementGroup>
      <ManagementRow label="平台诊断" leading={<InfoIcon size={18} color={colors.textSecondary} />} onPress={() => setDiagnostics(true)} />
      <ManagementRow label="退出登录" leading={<PowerIcon size={18} color={colors.danger} />} tone="danger"
        disabled={busy} onPress={() => setConfirmSignOut(true)} />
    </ManagementGroup>
    {feedback}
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
