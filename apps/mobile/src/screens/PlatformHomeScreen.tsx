import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Image, Keyboard, Pressable, StatusBar, StyleSheet, Text, View } from "react-native";
import type { PlatformInstance } from "@dsh-mobile/protocol";
import whaleMark from "../../assets/brand/whale-maid.png";
import type { PlatformAccountClient } from "../agent/platform-account.ts";
import type { PlatformOverlay } from "../agent/platform-overlay.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import type { PlatformBusinessState, PlatformBusinessStore } from "../store/platform-business.ts";
import { PlatformBusinessPanel } from "../ui/codex/PlatformBusinessPanel.tsx";
import { overlayLabels, useOverlayState } from "../ui/codex/PlatformAccountCard.tsx";
import { ActionButton, Hint, ListRow, Pill, text } from "../ui/codex/Primitives.tsx";
import { CodexSheet, Drawer, DrawerSectionLabel, SheetRow } from "../ui/codex/Sheet.tsx";
import { ChevronDownIcon, DotIcon, GearIcon, LaptopIcon, MenuIcon, PowerIcon, RefreshIcon, SearchIcon } from "../ui/codex/icons.tsx";
import { deviceActions, emptyList, failureLabel, instanceAvailability, refreshedList } from "../ui/codex/platform-account-view.ts";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";
import { usePlatformAction } from "../ui/codex/usePlatformAction.ts";

export function PlatformHomeScreen({ visible, onDraftOwnerChange }: {
  visible: boolean;
  onDraftOwnerChange: (owner: PlatformBusinessState["active"]) => void;
}) {
  const { platformAccount, platformBusiness, platformOverlay } = useAppStore(state => state.deps);
  const session = platformAccount?.getAuthorizedSession();
  const colors = useCodexColors();
  if (!platformAccount || !session) return <View style={{ flex: 1, backgroundColor: colors.bg, justifyContent: "center", padding: metrics.space.xl }}>
    <Hint>平台账号不可用</Hint>
  </View>;
  return <Home key={session.loginSessionId} visible={visible} client={platformAccount} accountId={session.accountId}
    business={platformBusiness} overlay={platformOverlay} onDraftOwnerChange={onDraftOwnerChange} />;
}

const noSubscription = () => () => {};

function Home({ visible, client, accountId, business, overlay, onDraftOwnerChange }: {
  visible: boolean;
  client: PlatformAccountClient;
  accountId: string;
  business: PlatformBusinessStore | undefined;
  overlay: PlatformOverlay | undefined;
  onDraftOwnerChange: (owner: PlatformBusinessState["active"]) => void;
}) {
  const colors = useCodexColors();
  const navigate = useAppStore(state => state.navigate);
  const phase = useOverlayState(overlay);
  const active = useSyncExternalStore(business?.subscribe ?? noSubscription, () => business?.getSnapshot().active ?? null);
  const [instances, setInstances] = useState(emptyList<PlatformInstance>);
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [computerPicker, setComputerPicker] = useState(false);
  const autoConnectTried = useRef(false);
  const { busy, notice, run } = usePlatformAction(client);
  const load = useCallback(async (signal: AbortSignal) => {
    const result = await client.listInstances({ signal }).catch(() => ({ ok: false, error: "network", recoverable: true } as const));
    if (!signal.aborted) setInstances(previous => refreshedList(previous, result, Date.now()));
  }, [client]);
  useEffect(() => { run(load); }, [load, run]);

  const currentHost = active?.accountId === accountId ? active.hostId : null;
  const connect = useCallback((instance: PlatformInstance) => {
    if (!business || overlay?.getSnapshot() !== "ready" || !instanceAvailability(instance, accountId).connect) return;
    autoConnectTried.current = true;
    run(async signal => {
      setConnectingId(instance.hostId);
      try {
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
      } finally {
        if (!signal.aborted) setConnectingId(null);
      }
    });
  }, [accountId, business, client, overlay, run]);

  useEffect(() => {
    if (currentHost !== null) autoConnectTried.current = true;
    if (!visible || autoConnectTried.current || busy || phase !== "ready" || instances.failure || !business) return;
    const available = instances.rows?.filter(instance => instanceAvailability(instance, accountId).connect);
    if (available?.length === 1) connect(available[0]!);
  }, [accountId, business, busy, connect, currentHost, instances, phase, visible]);

  const host = instances.rows?.find(instance => instance.hostId === currentHost);
  const connectingHost = instances.rows?.find(instance => instance.hostId === connectingId);
  const usable = business && currentHost !== null && (phase === "ready" || phase === "retrying");
  const connected = Boolean(usable) && phase === "ready";
  const note = instances.failure ? failureLabel(instances.failure, "查询电脑") : notice;
  const canSwitch = !busy && !instances.failure && phase === "ready" && Boolean(business);
  const activeStatus = connected ? "已连接" : phase === "retrying" ? "网络重试中" : "未连接";
  const pickerTitle = connectingHost?.displayName || connectingId || host?.displayName || currentHost || "选择电脑";
  const pickerStatus = connectingId ? "正在连接…" : currentHost ? activeStatus : "未连接";
  const pickerColor = connectingId || pickerStatus === "网络重试中" ? colors.warn : connected ? colors.online : colors.textSecondary;

  function header(onSearch?: () => void) {
    return <>
      <View style={styles.header}>
        <MenuButton label="打开菜单" onPress={() => { Keyboard.dismiss(); setDrawer(true); }}><MenuIcon color={colors.text} /></MenuButton>
        <Image source={whaleMark} accessibilityLabel="Cetus" style={{ width: 40, height: 40 }} resizeMode="contain" />
        {onSearch ? <MenuButton label="搜索会话" onPress={onSearch}><SearchIcon color={colors.text} /></MenuButton> : <View style={styles.icon} />}
      </View>
      <View style={{ borderBottomWidth: 1, borderBottomColor: colors.hairline, paddingHorizontal: metrics.space.lg, paddingVertical: metrics.space.sm }}>
        <Pill accessibilityLabel={`选择电脑，${pickerTitle === "选择电脑" ? pickerStatus : `${pickerTitle}，${pickerStatus}`}`} 
          onPress={() => { Keyboard.dismiss(); setComputerPicker(true); }} style={{ alignSelf: "flex-start", maxWidth: "100%", minHeight: 44 }}>
          <LaptopIcon size={15} color={colors.textSecondary} />
          <Text numberOfLines={1} style={text(metrics.font.small, { flexShrink: 1, color: colors.text, weight: "600" })}>{pickerTitle}</Text>
          <DotIcon color={pickerColor} />
          <Text style={text(metrics.font.small, { color: pickerColor })}>{pickerStatus}</Text>
          <ChevronDownIcon color={colors.textSecondary} />
        </Pill>
      </View>
      {usable && note !== "" && <Hint style={{ paddingHorizontal: metrics.space.xl, paddingVertical: metrics.space.sm }}>{note}</Hint>}
    </>;
  }
  return <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: StatusBar.currentHeight ?? 24 }}>
    {usable ? <PlatformBusinessPanel key={JSON.stringify(active)} business={business} visible={visible} renderHeader={header}
      onDraftOwnerChange={onDraftOwnerChange} /> : <>
      {header()}
      <View style={{ flex: 1, justifyContent: "center", padding: metrics.space.xxl, gap: metrics.space.md }}>
        <LaptopIcon size={28} color={colors.textSecondary} />
        <Text accessibilityRole="header" style={text(metrics.font.header, { color: colors.text, weight: "600" })}>
          {connectingId ? "正在连接电脑…" : instances.rows === null && !instances.failure ? "正在查询电脑…"
            : instances.rows?.length ? "选择一台电脑" : instances.failure ? "暂时无法查询电脑" : "暂无可用电脑"}
        </Text>
        <Hint>{!business ? "电脑连接服务不可用" : phase !== "ready" ? phase ? overlayLabels[phase] : "托管网络服务不可用"
          : instances.rows?.length === 0 ? "请联系平台管理员分配电脑。" : note || null}</Hint>
        {instances.failure && <ActionButton label="重新查询" style={{ alignSelf: "flex-start" }} onPress={() => run(load)} disabled={busy} />}
      </View>
    </>}
    <CodexSheet visible={visible && computerPicker} title="选择电脑" bottomInset={12} onClose={() => setComputerPicker(false)}>
      {currentHost && !host && <ComputerPickerRow title={currentHost} status={activeStatus} selected connected={connected}
        onPress={() => setComputerPicker(false)} />}
      {instances.rows?.map(instance => {
        const available = instanceAvailability(instance, accountId);
        const selected = currentHost === instance.hostId;
        const connecting = connectingId === instance.hostId;
        const mode = instance.mode === "shared" ? "共享" : instance.mode === "exclusive" ? "独享" : "待配置";
        const status = connecting ? "正在连接…" : selected ? activeStatus : available.connect ? `未连接 · ${available.reason}` : available.reason;
        const onPress = selected ? () => setComputerPicker(false) : canSwitch && available.connect ? () => {
          setComputerPicker(false);
          connect(instance);
        } : undefined;
        return <ComputerPickerRow key={instance.hostId} title={instance.displayName} mode={mode} status={status}
          selected={selected} connected={selected && connected} onPress={onPress} />;
      })}
      {instances.rows === null && !instances.failure && <Hint style={styles.pickerHint}>正在查询电脑…</Hint>}
      {instances.rows?.length === 0 && !currentHost && <Hint style={styles.pickerHint}>暂无可用电脑</Hint>}
      {phase !== "ready" && <Hint style={styles.pickerHint}>{phase ? overlayLabels[phase] : "托管网络服务不可用"}</Hint>}
      {!!note && <Hint style={styles.pickerHint}>{note}</Hint>}
      <SheetRow icon={<RefreshIcon />} title="刷新电脑" onPress={() => run(load)} />
      {business && currentHost && <SheetRow title="断开当前电脑" icon={<PowerIcon />} danger onPress={() => {
        setComputerPicker(false);
        business.disconnect();
      }} />}
    </CodexSheet>
    <Drawer visible={visible && drawer} onClose={() => setDrawer(false)} title="Cetus"
      brand={<Image source={whaleMark} style={{ width: 44, height: 44 }} resizeMode="contain" />}>
      <DrawerSectionLabel>应用</DrawerSectionLabel>
      <SheetRow title="本地助手" onPress={() => { setDrawer(false); navigate({ name: "local_assistant" }); }} />
      <SheetRow title="设置" icon={<GearIcon />} onPress={() => { setDrawer(false); navigate({ name: "settings" }); }} />
    </Drawer>
  </View>;
}

function MenuButton({ label, children, onPress, disabled = false }: {
  label: string;
  children: ReactNode;
  onPress: () => void;
  disabled?: boolean;
}) {
  const colors = useCodexColors();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled}
    onPress={onPress} style={({ pressed }) => [styles.icon, { opacity: disabled ? 0.45 : 1, backgroundColor: pressed ? colors.bgRow : "transparent" }]}>
    {children}
  </Pressable>;
}

function ComputerRail({ rows, currentHost, connectingId, canSwitch, accountId, onSelect, onManage }: {
  accountId: string;
  rows: readonly PlatformInstance[] | null;
  currentHost: string | null;
  connectingId: string | null;
  canSwitch: boolean;
  onSelect: (instance: PlatformInstance) => void;
  onManage: () => void;
}) {
  const colors = useCodexColors();
  return <View style={{ borderBottomWidth: 1, borderBottomColor: colors.hairline, paddingVertical: metrics.space.sm }}>
    <ScrollView horizontal showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ alignItems: "center", paddingHorizontal: metrics.space.lg, gap: metrics.space.sm }}>
      {rows?.map(instance => {
        const selected = currentHost === instance.hostId;
        const connecting = connectingId === instance.hostId;
        const status = selected ? "已连接" : connecting ? "正在连接" : "切换电脑";
        return <Pill key={instance.hostId} tone={selected ? "active" : "idle"} style={{ minHeight: 44 }}
          accessibilityLabel={`${instance.displayName}，${status}`} onPress={() => {
            if (selected || !canSwitch || !instanceAvailability(instance, accountId).connect) onManage();
            else onSelect(instance);
          }}>
          <View style={[styles.dot, { backgroundColor: selected ? colors.online : connecting ? colors.warn : colors.textTertiary }]} />
          <LaptopIcon size={15} color={colors.textSecondary} />
          <Text numberOfLines={1} style={text(metrics.font.small, { maxWidth: 180, color: selected ? colors.text : colors.textSecondary, weight: selected ? "600" : "500" })}>{instance.displayName}</Text>
        </Pill>;
      })}
      <Pill style={{ minHeight: 44 }} onPress={onManage} accessibilityLabel="管理电脑">
        <Text style={text(metrics.font.small, { color: colors.textSecondary })}>电脑管理</Text>
      </Pill>
    </ScrollView>
  </View>;
}

const styles = StyleSheet.create({
  header: { minHeight: 56, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: metrics.space.lg },
  icon: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  dot: { width: 6, height: 6, borderRadius: 3 },
});
