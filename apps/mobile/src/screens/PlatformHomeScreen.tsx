import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { ScrollView, StatusBar, Text, View } from "react-native";
import type { PlatformInstance } from "@dsh-mobile/protocol";
import type { PlatformAccountClient } from "../agent/platform-account.ts";
import type { PlatformOverlay } from "../agent/platform-overlay.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import type { PlatformBusinessStore } from "../store/platform-business.ts";
import { PlatformBusinessPanel } from "../ui/codex/PlatformBusinessPanel.tsx";
import { overlayLabels, useOverlayState } from "../ui/codex/PlatformAccountCard.tsx";
import { ActionButton, Card, text } from "../ui/codex/Primitives.tsx";
import { deviceActions, emptyList, failureLabel, instanceAvailability, refreshedList, sourceLabel } from "../ui/codex/platform-account-view.ts";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";
import { usePlatformAction } from "../ui/codex/usePlatformAction.ts";

export function PlatformHomeScreen() {
  const colors = useCodexColors();
  const navigate = useAppStore(state => state.navigate);
  const { platformAccount, platformBusiness, platformOverlay } = useAppStore(state => state.deps);
  const session = platformAccount?.getAuthorizedSession();
  return <ScrollView style={{ flex: 1, backgroundColor: colors.bg }} keyboardShouldPersistTaps="handled"
    contentContainerStyle={{ padding: metrics.space.lg, paddingTop: (StatusBar.currentHeight ?? 24) + metrics.space.md, gap: metrics.space.lg }}>
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: metrics.space.sm }}>
      <Text accessibilityRole="header" style={[text(metrics.font.large, { color: colors.text, weight: "600" }), { flexGrow: 1 }]}>托管实例</Text>
      <ActionButton size="sm" label="本地助手" onPress={() => navigate({ name: "local_assistant" })} />
      <ActionButton size="sm" label="设置" onPress={() => navigate({ name: "settings" })} />
    </View>
    {platformAccount && session ? <InstanceList key={session.loginSessionId} client={platformAccount} accountId={session.accountId}
      business={platformBusiness} overlay={platformOverlay} /> : <Text style={{ color: colors.textSecondary }}>平台账号不可用</Text>}
  </ScrollView>;
}

const noSubscription = () => () => {};
function InstanceList({ client, accountId, business, overlay }: { client: PlatformAccountClient; accountId: string;
  business: PlatformBusinessStore | undefined; overlay: PlatformOverlay | undefined }) {
  const colors = useCodexColors();
  const phase = useOverlayState(overlay);
  const active = useSyncExternalStore(business?.subscribe ?? noSubscription, () => business?.getSnapshot().active ?? null);
  const [instances, setInstances] = useState(emptyList<PlatformInstance>);
  const { busy, notice, run } = usePlatformAction(client);
  const load = useCallback(async (signal: AbortSignal) => {
    const result = await client.listInstances({ signal }).catch(() => ({ ok: false, error: "network", recoverable: true } as const));
    if (!signal.aborted) setInstances(previous => refreshedList(previous, result, Date.now()));
  }, [client]);
  useEffect(() => { run(load); }, [load, run]);
  function connect(instance: PlatformInstance) {
    if (!business || overlay?.getSnapshot() !== "ready") return;
    run(async signal => {
      const result = await client.listRegistrations({ signal });
      if (signal.aborted) return;
      if (!result.ok) return failureLabel(result, "查询登记");
      const registrations = { rows: result.value, checkedAt: Date.now(), failure: null };
      const { phone, approved } = deviceActions(registrations, accountId, client.getDeviceId(), client.getDeviceKeyFingerprint());
      if (!approved || !phone || overlay.getSnapshot() !== "ready") {
        overlay.refresh();
        return "请在设置中核对手机登记与托管网络状态";
      }
      const connection = await business.connect({ hostId: instance.hostId, registrationId: phone.registrationId, signal });
      if (!connection.ok) return failureLabel(connection, `连接${instance.displayName}`);
    });
  }
  const muted = text(metrics.font.small, { color: colors.textSecondary });
  const currentHost = active?.accountId === accountId ? active.hostId : null;
  return <>
    <View style={{ gap: metrics.space.sm }}>
      <Text style={muted}>{sourceLabel(instances)}</Text>
      {phase !== "ready" && <Text accessibilityLiveRegion="polite" style={muted}>{phase ? overlayLabels[phase] : "托管网络服务不可用"} · 请在设置中查看</Text>}
      {!business && <Text style={muted}>实例连接服务不可用</Text>}
      <ActionButton size="sm" label="刷新实例" onPress={() => run(load)} disabled={busy} />
    </View>
    {instances.failure && <Text style={muted}>{failureLabel(instances.failure, "查询实例")}</Text>}
    {instances.rows?.length === 0 && <Text style={muted}>此账号暂无托管实例，请联系管理员分配实例。</Text>}
    {instances.rows?.map(instance => {
      const available = instanceAvailability(instance, accountId);
      const selected = currentHost === instance.hostId;
      return <Card key={instance.hostId} style={{ gap: metrics.space.sm }}>
        <Text style={text(metrics.font.title, { color: colors.text, weight: "600" })}>{instance.displayName}</Text>
        <Text style={muted}>{instance.mode === "exclusive" ? "独享" : instance.mode === "shared" ? "共享" : "未设置模式"} · {selected ? "已连接" : available.reason}</Text>
        {!selected && available.connect && <ActionButton label="连接实例" accessibilityLabel={`连接${instance.displayName}`} variant="secondary"
          disabled={busy || !!instances.failure || phase !== "ready" || !business} onPress={() => connect(instance)} />}
      </Card>;
    })}
    {!!notice && <Text accessibilityLiveRegion="polite" style={muted}>{notice}</Text>}
    {business && currentHost && (phase === "ready" || phase === "retrying") && <Card style={{ gap: metrics.space.md }}>
      <Text accessibilityRole="header" style={text(metrics.font.title, { color: colors.text, weight: "600" })}>
        {instances.rows?.find(instance => instance.hostId === currentHost)?.displayName ?? "当前实例"} · 平台会话
      </Text>
      <PlatformBusinessPanel business={business} />
    </Card>}
  </>;
}
