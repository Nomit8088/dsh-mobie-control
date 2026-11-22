import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ComponentRef, type ReactNode, type RefObject } from "react";
import { AppState, Image, Keyboard, Pressable, ScrollView, StatusBar, StyleSheet, Text, View } from "react-native";
import type { PlatformInstance } from "@dsh-mobile/protocol";
import whaleMark from "../../assets/brand/whale-maid.png";
import type { PlatformAccountClient } from "../agent/platform-account.ts";
import type { PlatformOverlay } from "../agent/platform-overlay.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import type { PlatformBusinessState, PlatformBusinessStore, PlatformHostOverview } from "../store/platform-business.ts";
import { PlatformBusinessPanel } from "../ui/codex/PlatformBusinessPanel.tsx";
import { overlayLabels, useOverlayState } from "../ui/codex/PlatformAccountCard.tsx";
import { ActionButton, Hint, ListRow, text } from "../ui/codex/Primitives.tsx";
import { CodexSheet, Drawer, DrawerSectionLabel, SheetRow } from "../ui/codex/Sheet.tsx";
import { DotIcon, GearIcon, LaptopIcon, MenuIcon, PowerIcon, RefreshIcon, SearchIcon } from "../ui/codex/icons.tsx";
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
  const [overviewRequest, setOverviewRequest] = useState(0);
  const [overview, setOverview] = useState<ReadonlyMap<string, PlatformHostOverview | "loading" | "unavailable">>(new Map());
  const [overviewBusy, setOverviewBusy] = useState(false);
  const [overviewNotice, setOverviewNotice] = useState("");
  const autoConnectTried = useRef(false);
  const computerOffset = useRef(0);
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
        const connection = await business.connect({ hostId: instance.hostId, displayName: instance.displayName, registrationId: phone.registrationId, signal });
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

  useEffect(() => {
    setOverview(new Map());
    setOverviewNotice("");
    setOverviewBusy(false);
    const controller = new AbortController();
    const { signal } = controller;
    if (!overviewRequest || !computerPicker || !visible || !business || phase !== "ready" || !instances.rows || instances.failure) return;
    const hosts = instances.rows.filter((item) => instanceAvailability(item, accountId).connect);
    const stop = () => {
      controller.abort();
      setOverview(new Map());
      setOverviewRequest(0);
      setOverviewBusy(false);
    };
    const app = AppState.addEventListener("change", (next) => { if (next !== "active") stop(); });
    const expiry = setTimeout(stop, 90_000);
    setOverviewBusy(true);
    setOverview(new Map(hosts.map((item) => [item.hostId, "loading"] as const)));
    void (async () => {
      try {
        const result = await client.listRegistrations({ signal });
        if (signal.aborted) return;
        if (!result.ok) throw Error("registration-unavailable");
        const { phone, approved } = deviceActions({ rows: result.value, checkedAt: Date.now(), failure: null },
          accountId, client.getDeviceId(), client.getDeviceKeyFingerprint());
        if (!approved || !phone) throw Error("registration-unavailable");
        for (const item of hosts) {
          if (signal.aborted) break;
          const summary = await business.readHostOverview({ hostId: item.hostId, registrationId: phone.registrationId, signal })
            .catch(() => "unavailable" as const);
          if (!signal.aborted) setOverview((previous) => new Map(previous).set(item.hostId, summary));
        }
      } catch {
        if (!signal.aborted) {
          setOverview(new Map());
          setOverviewNotice("无法读取任务概览，请核对手机登记后重试");
        }
      } finally {
        if (!signal.aborted) setOverviewBusy(false);
      }
    })();
    return () => { controller.abort(); app.remove(); clearTimeout(expiry); };
  }, [accountId, active, business, client, computerPicker, instances, overviewRequest, phase, visible]);

  const closeComputerPicker = () => {
    setComputerPicker(false);
    setOverviewRequest(0);
  };
  const host = instances.rows?.find(instance => instance.hostId === currentHost);
  const usable = business && currentHost !== null && (phase === "ready" || phase === "retrying");
  const connected = Boolean(usable) && phase === "ready";
  const note = instances.failure ? failureLabel(instances.failure, "查询电脑") : notice;
  const canSwitch = !busy && !instances.failure && phase === "ready" && Boolean(business);
  const hostLabel = currentHost === null ? null : host?.displayName || business?.getSnapshot().hostLabel || currentHost;
  const activeStatus = connected ? "已连接" : phase === "retrying" ? "网络重试中" : "未连接";
  const activeColor = connected ? colors.online : phase === "retrying" ? colors.warn : colors.textTertiary;

  function header(onSearch?: () => void) {
    return <>
      <View style={styles.header}>
        <MenuButton label="打开菜单" onPress={() => { Keyboard.dismiss(); setDrawer(true); }}><MenuIcon color={colors.text} /></MenuButton>
        <Image source={whaleMark} accessibilityLabel="Cetus" style={{ width: 40, height: 40 }} resizeMode="contain" />
        {onSearch ? <MenuButton label="搜索会话" onPress={onSearch}><SearchIcon color={colors.text} /></MenuButton>
          : <MenuButton label="刷新电脑" disabled={busy} onPress={() => run(load)}><RefreshIcon color={colors.text} /></MenuButton>}
      </View>
      {(hostLabel || Boolean(instances.rows?.length)) && <View style={[styles.computerRail, { borderBottomColor: colors.hairline }]}>
        <ComputerRail offset={computerOffset}>
          {hostLabel && !host && <ComputerChip title={hostLabel} status={activeStatus} dotColor={activeColor} selected disabled={busy} />}
          {instances.rows?.map(instance => {
            const selected = currentHost === instance.hostId;
            const connecting = connectingId === instance.hostId;
            const available = instanceAvailability(instance, accountId);
            const status = connecting ? "正在连接" : selected ? activeStatus : available.connect ? "未连接，可尝试连接" : available.reason;
            return <ComputerChip key={instance.hostId} title={instance.displayName} status={status}
              dotColor={connecting ? colors.warn : selected ? activeColor : colors.textTertiary}
              selected={selected} disabled={busy || (!selected && (!canSwitch || !available.connect))}
              onPress={selected ? undefined : () => { Keyboard.dismiss(); connect(instance); }} />;
          })}
        </ComputerRail>
        <MenuButton label="电脑管理与任务概览" disabled={connectingId !== null}
          onPress={() => { Keyboard.dismiss(); setComputerPicker(true); }}>
          <View style={styles.moreIcon}>
            <DotIcon size={3} color={colors.textSecondary} /><DotIcon size={3} color={colors.textSecondary} /><DotIcon size={3} color={colors.textSecondary} />
          </View>
        </MenuButton>
      </View>}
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
    <CodexSheet visible={visible && computerPicker} title="选择电脑" bottomInset={12} onClose={closeComputerPicker}>
      {business && phase === "ready" && !instances.failure && instances.rows?.some((item) => instanceAvailability(item, accountId).connect) &&
        <ActionButton label={overviewBusy ? "正在读取任务概览…" : overviewRequest ? "刷新任务概览" : "查看各电脑任务"}
          style={{ marginHorizontal: metrics.space.xl }} disabled={busy || overviewBusy}
          onPress={() => setOverviewRequest((request) => request + 1)} />}
      {!!overviewNotice && <Hint style={styles.pickerHint}>{overviewNotice}</Hint>}
      {hostLabel && !host && <ComputerPickerRow title={hostLabel} status={activeStatus} selected connected={connected}
        onPress={closeComputerPicker} />}
      {instances.rows?.map(instance => {
        const available = instanceAvailability(instance, accountId);
        const selected = currentHost === instance.hostId;
        const connecting = connectingId === instance.hostId;
        const mode = instance.mode === "shared" ? "共享" : instance.mode === "exclusive" ? "独享" : "待配置";
        const status = connecting ? "正在连接…" : selected ? activeStatus : available.connect ? `未连接 · ${available.reason}` : available.reason;
        const onPress = selected ? closeComputerPicker : canSwitch && available.connect ? () => {
          closeComputerPicker();
          connect(instance);
        } : undefined;
        return <ComputerPickerRow key={instance.hostId} title={instance.displayName} mode={mode} status={status}
          summary={overviewLabel(overview.get(instance.hostId))} selected={selected} connected={selected && connected} onPress={onPress} />;
      })}
      {instances.rows === null && !instances.failure && <Hint style={styles.pickerHint}>正在查询电脑…</Hint>}
      {instances.rows?.length === 0 && !currentHost && <Hint style={styles.pickerHint}>暂无可用电脑</Hint>}
      {phase !== "ready" && <Hint style={styles.pickerHint}>{phase ? overlayLabels[phase] : "托管网络服务不可用"}</Hint>}
      {!!note && <Hint style={styles.pickerHint}>{note}</Hint>}
      {!busy && <SheetRow icon={<RefreshIcon />} title="刷新电脑" onPress={() => run(load)} />}
      {busy && instances.rows !== null && !connectingId && <Hint style={styles.pickerHint}>正在刷新电脑…</Hint>}
      {!busy && business && currentHost && <SheetRow title="断开当前电脑" icon={<PowerIcon />} danger onPress={() => {
        closeComputerPicker();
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
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.icon, { backgroundColor: pressed ? colors.bgRow : "transparent", opacity: disabled ? 0.45 : 1 }]}>
    {children}
  </Pressable>;
}

function ComputerRail({ offset, children }: { offset: RefObject<number>; children: ReactNode }) {
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const initialOffset = useRef({ x: offset.current, y: 0 }).current;
  const restored = useRef(false);
  return <ScrollView ref={scroll} horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
    style={styles.computerScroll} contentContainerStyle={styles.computerChips} contentOffset={initialOffset} scrollEventThrottle={32}
    onScroll={({ nativeEvent }) => { offset.current = nativeEvent.contentOffset.x; }}
    onContentSizeChange={() => {
      if (restored.current) return;
      restored.current = true;
      if (initialOffset.x > 0) scroll.current?.scrollTo({ x: initialOffset.x, animated: false });
    }}>
    {children}
  </ScrollView>;
}

function ComputerChip({ title, status, dotColor, selected, disabled, onPress }: {
  title: string;
  status: string;
  dotColor: string;
  selected: boolean;
  disabled: boolean;
  onPress?: (() => void) | undefined;
}) {
  const colors = useCodexColors();
  return <Pressable accessible accessibilityRole={onPress ? "button" : "text"} accessibilityLabel={`${title}，${status}`}
    accessibilityState={{ selected, disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.computerChip, {
      backgroundColor: selected ? colors.bgPill : colors.bgPillIdle,
      borderColor: selected ? colors.borderStrong : colors.border,
      opacity: pressed ? 0.7 : 1,
    }]}>
    <DotIcon color={dotColor} />
    <LaptopIcon size={15} color={colors.textSecondary} />
    <Text numberOfLines={1} style={text(metrics.font.body, { flexShrink: 1, color: disabled && !selected ? colors.textSecondary : colors.text,
      weight: selected ? "600" : "500" })}>{title}</Text>
  </Pressable>;
}

function overviewLabel(summary: PlatformHostOverview | "loading" | "unavailable" | undefined): string | undefined {
  if (summary === undefined) return undefined;
  if (summary === "loading") return "等待读取任务…";
  if (summary === "unavailable" || (summary.running === undefined && summary.pending === undefined)) return "任务状态未知";
  const at = new Date(summary.checkedAt).toLocaleTimeString();
  return [summary.running === undefined ? "运行状态未知" : `运行中 ${summary.running}`,
    summary.pending === undefined ? "待处理状态未知" : `待处理 ${summary.pending}`, `${at} 查询`].join(" · ");
}

function ComputerPickerRow({ title, mode, status, summary, selected, connected, onPress }: {
  title: string;
  mode?: string;
  status: string;
  summary?: string | undefined;
  selected: boolean;
  connected: boolean;
  onPress: (() => void) | undefined;
}) {
  const colors = useCodexColors();
  const detail = mode ? `${mode} · ${status}` : status;
  return <ListRow onPress={onPress} accessibilityLabel={[title, detail, summary].filter(Boolean).join("，")}
    style={[styles.pickerRow, { backgroundColor: selected ? colors.bgRow : "transparent" }]}>
    <View style={styles.pickerIcon}><LaptopIcon color={connected ? colors.online : colors.textSecondary} /></View>
    <View style={{ flex: 1, gap: 2 }}>
      <Text style={text(metrics.font.body, { weight: selected ? "600" : "500", color: colors.text })}>{title}</Text>
      <Text style={text(metrics.font.tiny, { color: colors.textSecondary })}>{detail}</Text>
      {summary && <Text style={text(metrics.font.tiny, { color: colors.textSecondary })}>{summary}</Text>}
    </View>
  </ListRow>;
}

const styles = StyleSheet.create({
  header: { minHeight: 56, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: metrics.space.lg },
  icon: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  computerRail: { flexDirection: "row", alignItems: "center", gap: metrics.space.sm, borderBottomWidth: StyleSheet.hairlineWidth,
    paddingLeft: metrics.space.lg, paddingRight: metrics.space.sm, paddingVertical: metrics.space.sm },
  computerScroll: { flexGrow: 0, flexShrink: 1 },
  computerChips: { gap: metrics.space.sm, alignItems: "center" },
  computerChip: { maxWidth: 195, minHeight: 44, paddingHorizontal: 14, paddingVertical: metrics.space.sm,
    flexDirection: "row", alignItems: "center", gap: metrics.space.sm, borderRadius: 22, borderWidth: 1 },
  moreIcon: { flexDirection: "row", alignItems: "center", gap: 3 },
  pickerHint: { paddingHorizontal: metrics.space.xl, paddingVertical: metrics.space.sm },
  pickerIcon: { width: 26, alignItems: "center" },
  pickerRow: { flexDirection: "row", alignItems: "center", gap: metrics.space.md, paddingVertical: metrics.space.md + 2 },
});
