import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ComponentRef, type ReactNode, type RefObject } from "react";
import { AppState, Image, Keyboard, Pressable, ScrollView, StatusBar, StyleSheet, Text, View } from "react-native";
import type { PlatformInstance } from "@dsh-mobile/protocol";
import whaleMark from "../../assets/brand/whale-maid.png";
import type { PlatformAccountClient } from "../agent/platform-account.ts";
import type { PlatformOverlay } from "../agent/platform-overlay.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import type { PlatformBusinessConnectResult, PlatformBusinessStore, PlatformHostOverview } from "../store/platform-business.ts";
import type { NewSessionDraftTarget } from "../chat/new-session-draft.ts";
import type { PlatformRecentSessions } from "../store/platform-recent.ts";
import { PlatformBusinessPanel } from "../ui/codex/PlatformBusinessPanel.tsx";
import { overlayLabels, useOverlayState } from "../ui/codex/PlatformAccountCard.tsx";
import { ActionButton, Hint, ListRow, SectionHeader, text } from "../ui/codex/Primitives.tsx";
import { CodexSheet, Drawer, DrawerSectionLabel, SheetRow } from "../ui/codex/Sheet.tsx";
import { DotIcon, GearIcon, LaptopIcon, MenuIcon, PowerIcon, RefreshIcon, SearchIcon } from "../ui/codex/icons.tsx";
import { emptyList, failureLabel, instanceAvailability, refreshedList } from "../ui/codex/platform-account-view.ts";
import { metrics, useCodexColors } from "../ui/codex/tokens.ts";

export function PlatformHomeScreen({ visible, onNewSession }: {
  visible: boolean;
  onNewSession: (target: NewSessionDraftTarget) => void;
}) {
  const { platformAccount, platformBusiness, platformOverlay, platformRecent } = useAppStore(state => state.deps);
  const session = platformAccount?.getAuthorizedSession();
  const colors = useCodexColors();
  if (!platformAccount || !session) return <View style={{ flex: 1, backgroundColor: colors.bg, justifyContent: "center", padding: metrics.space.xl }}>
    <Hint>平台账号不可用</Hint>
  </View>;
  return <Home key={session.loginSessionId} visible={visible} client={platformAccount} accountId={session.accountId}
    loginSessionId={session.loginSessionId} business={platformBusiness} overlay={platformOverlay} recent={platformRecent}
    onNewSession={onNewSession} />;
}

type RecentSnapshot = ReturnType<PlatformRecentSessions["getSnapshot"]>;
type RecentHost = RecentSnapshot["hosts"][number];
type ConnectFailure = Exclude<PlatformBusinessConnectResult, { ok: true }>;
type Computer = { hostId: string; title: string; instance?: PlatformInstance; cached?: RecentHost };

const noSubscription = () => () => {};
const emptyRecent: RecentSnapshot = { preferredHostId: null, autoConnectSuppressed: false, hosts: [] };
const noRecent = () => emptyRecent;
const retryDelays = [1000, 3000, 8000] as const;

function allowsCachedHost(instance: PlatformInstance, accountId: string) {
  return instance.status === "enabled" && instance.approval === "approved"
    && (instance.mode !== "exclusive" || instance.exclusiveOwnerAccountId === accountId);
}

function deniedHost(failure: ConnectFailure) {
  return failure.stage !== "syncTime" && (failure.code === "permission/denied" || failure.code === "auth/binding-revoked"
    || failure.code === "device/not-approved");
}

function retryable(failure: ConnectFailure) {
  if (deniedHost(failure)) return false;
  if ("recoverable" in failure) return failure.recoverable || failure.code === "instance/mode-blocked";
  if (failure.error !== "connection-unavailable") return false;
  switch (failure.code) {
    case undefined: case "authority/unavailable": case "rate/limited": case "instance/mode-blocked": case "auth/expired":
    case "ERR_BRIDGE_UNAVAILABLE": case "ERR_TAILNET_NOT_READY": case "ERR_TRANSPORT":
    case "ERR_SOCKET_CLOSED": case "ERR_SOCKET_UNKNOWN": case "ERR_SOCKET_SEND_FAILED": return true;
    default: return false;
  }
}

function Home({ visible, client, accountId, loginSessionId, business, overlay, recent, onNewSession }: {
  visible: boolean;
  client: PlatformAccountClient;
  accountId: string;
  loginSessionId: string;
  business: PlatformBusinessStore | undefined;
  overlay: PlatformOverlay | undefined;
  recent: PlatformRecentSessions | undefined;
  onNewSession: (target: NewSessionDraftTarget) => void;
}) {
  const colors = useCodexColors();
  const navigate = useAppStore(state => state.navigate);
  const phase = useOverlayState(overlay);
  const connectedScope = useSyncExternalStore(business?.subscribe ?? noSubscription, () => business?.getSnapshot().active ?? null);
  const active = connectedScope?.accountId === accountId ? connectedScope : null;
  const { preferredHostId, autoConnectSuppressed, hosts } = useSyncExternalStore(recent?.subscribe ?? noSubscription, recent?.getSnapshot ?? noRecent);
  const [appState, setAppState] = useState(AppState.currentState);
  const foreground = visible && appState === "active";
  const homeVisible = useRef(visible);
  homeVisible.current = visible;
  const ready = phase === "ready";
  const [instances, setInstances] = useState(emptyList<PlatformInstance>);
  const [listing, setListing] = useState(false);
  const [refreshRequest, setRefreshRequest] = useState(0);
  const [selection, setSelection] = useState<{ hostId: string; reconnect: boolean } | null>(null);
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const [retry, setRetry] = useState<{ hostId: string; attempts: number; nextAt: number | null } | null>(null);
  const [notice, setNotice] = useState("");
  const dial = useRef<{ hostId: string; controller: AbortController } | null>(null);
  const discover = useRef<AbortController | null>(null);
  const denied = useRef(new Set<string>());
  const [drawer, setDrawer] = useState(false);
  const [computerPicker, setComputerPicker] = useState(false);
  const [overviewRequest, setOverviewRequest] = useState(0);
  const [overview, setOverview] = useState<ReadonlyMap<string, PlatformHostOverview | "loading" | "unavailable">>(new Map());
  const [overviewBusy, setOverviewBusy] = useState(false);
  const computerOffset = useRef(0);

  const cancelDial = useCallback(() => {
    dial.current?.controller.abort();
    dial.current = null;
    setConnectingId(null);
  }, []);
  const isCurrentHome = useCallback(() => homeVisible.current && AppState.currentState === "active"
    && client.getAuthorizedSession()?.loginSessionId === loginSessionId, [client, loginSessionId]);

  useEffect(() => {
    const app = AppState.addEventListener("change", (next) => {
      if (next !== "active") {
        cancelDial();
        discover.current?.abort();
        setRetry(null);
      } else {
        setRefreshRequest(request => request + 1);
      }
      setAppState(next);
    });
    return () => app.remove();
  }, [cancelDial]);

  useEffect(() => {
    if (!foreground || !ready) cancelDial();
    if (!foreground) setRetry(null);
  }, [cancelDial, foreground, ready]);
  useEffect(() => () => { dial.current?.controller.abort(); dial.current = null; }, []);

  useEffect(() => {
    if (!foreground) { setListing(false); return; }
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function load(attempt: number) {
      if (signal.aborted || !isCurrentHome()) return;
      discover.current = controller;
      setListing(true);
      const result = await client.listInstances({ signal }).catch(() => ({ ok: false, error: "network", recoverable: true } as const));
      if (signal.aborted || !isCurrentHome()) return;
      discover.current = null;
      setListing(false);
      if (result.ok) {
        // The Gateway lists membership rows, including disabled members. Absence and restrictive
        // host state are authoritative here; binding/activation verifies the phone grant separately.
        const allowed = result.value.filter(instance => allowsCachedHost(instance, accountId)).map(instance => instance.hostId);
        if (dial.current && !allowed.includes(dial.current.hostId)) cancelDial();
        const connected = business?.getSnapshot().active;
        const scope = client.getScope();
        if (scope?.accountId === accountId && !allowed.includes(scope.hostId)) business?.noteDraftHostDenied(scope.hostId);
        if (connected?.accountId === accountId && !allowed.includes(connected.hostId)) business?.disconnect();
        recent?.reconcileHosts(allowed);
      }
      setInstances(previous => refreshedList(previous, result, Date.now()));
      const delay = retryDelays[attempt];
      const recheck = result.ok ? result.value.some(instance => instance.pendingModeOperationId !== null) : result.recoverable;
      if (recheck && delay !== undefined) timer = setTimeout(() => void load(attempt + 1), delay);
    }

    void load(0);
    return () => {
      controller.abort();
      clearTimeout(timer);
      if (discover.current === controller) discover.current = null;
    };
  }, [accountId, business, cancelDial, client, foreground, isCurrentHome, ready, recent, refreshRequest]);

  useEffect(() => {
    if (active === null) return;
    setSelection({ hostId: active.hostId, reconnect: true });
    const timer = setTimeout(() => {
      if (business?.getSnapshot().active === active) setRetry(previous => previous?.hostId === active.hostId ? null : previous);
    }, 30_000);
    return () => clearTimeout(timer);
  }, [active, business]);

  const available = instances.rows?.filter(instance => instanceAvailability(instance, accountId).connect);
  const firstHostId = !instances.failure && available?.length === 1 ? available[0]?.hostId : undefined;
  const previousHostId = !instances.failure && hosts.length === 0 ? client.getScope()?.hostId : undefined;
  const migratedHostId = available?.find(instance => instance.hostId === previousHostId)?.hostId;
  const targetHostId = selection ? (selection.reconnect ? selection.hostId : null)
    : preferredHostId ?? (autoConnectSuppressed ? null : migratedHostId ?? firstHostId ?? null);
  const targetInstance = instances.rows?.find(instance => instance.hostId === targetHostId);
  const targetCache = hosts.find(host => host.hostId === targetHostId);
  const targetCanConnect = targetInstance ? instanceAvailability(targetInstance, accountId).connect : instances.rows === null && Boolean(targetCache);
  const targetLabel = targetInstance?.displayName || targetCache?.displayName || targetHostId;

  useEffect(() => {
    if (!foreground || !ready || !business || !targetHostId || !targetLabel || !targetCanConnect
      || active || listing || connectingId || denied.current.has(targetHostId)) return;
    const previous = retry?.hostId === targetHostId ? retry : null;
    if (previous?.nextAt === null) return;
    const attempts = previous?.attempts ?? 0;
    const timer = setTimeout(() => {
      const registrationId = overlay?.getReadyRegistrationId();
      if (!registrationId || discover.current || dial.current || business.getSnapshot().active || !isCurrentHome()) return;
      const controller = new AbortController();
      const { signal } = controller;
      dial.current = { hostId: targetHostId, controller };
      setConnectingId(targetHostId);
      setNotice("");
      // A successful socket that closes immediately also consumes a retry until it stays connected.
      const delay = retryDelays[attempts];
      void business.connect({ hostId: targetHostId, displayName: targetLabel, registrationId, signal })
        .catch(() => ({ ok: false, error: "connection-unavailable" } as const)).then((result: PlatformBusinessConnectResult) => {
          if (signal.aborted || !isCurrentHome() || dial.current?.controller !== controller) return;
          if (!result.ok) {
            if (deniedHost(result)) denied.current.add(targetHostId);
            setNotice(failureLabel(result, `连接${targetLabel}`));
          }
          setRetry({ hostId: targetHostId, attempts: attempts + 1,
            nextAt: delay !== undefined && (result.ok || retryable(result)) ? Date.now() + delay : null });
        }).finally(() => {
          if (dial.current?.controller !== controller) return;
          dial.current = null;
          setConnectingId(null);
        });
    }, Math.max(0, (previous?.nextAt ?? 0) - Date.now()));
    return () => clearTimeout(timer);
  }, [active, business, connectingId, foreground, instances, isCurrentHome, listing, overlay, ready, retry,
    targetCanConnect, targetHostId, targetLabel]);

  useEffect(() => {
    setOverview(new Map());
    setOverviewBusy(false);
    const controller = new AbortController();
    const { signal } = controller;
    if (!overviewRequest || !computerPicker || !foreground || !business || !ready || !instances.rows || instances.failure || connectingId) return;
    const registrationId = overlay?.getReadyRegistrationId();
    if (!registrationId) return;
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
      for (const item of hosts) {
        if (signal.aborted || !isCurrentHome() || overlay?.getReadyRegistrationId() !== registrationId) break;
        const summary = await business.readHostOverview({ hostId: item.hostId, registrationId, signal })
          .catch(() => "unavailable" as const);
        if (!signal.aborted && isCurrentHome() && overlay?.getReadyRegistrationId() === registrationId) {
          setOverview((previous) => new Map(previous).set(item.hostId, summary));
        }
      }
      if (!signal.aborted) setOverviewBusy(false);
    })();
    return () => { controller.abort(); app.remove(); clearTimeout(expiry); };
  }, [accountId, active, business, computerPicker, connectingId, foreground, isCurrentHome, instances, overlay, overviewRequest, ready]);

  const closeComputerPicker = () => {
    setComputerPicker(false);
    setOverviewRequest(0);
  };
  const computers = new Map<string, Computer>();
  for (const instance of instances.rows ?? []) computers.set(instance.hostId, { hostId: instance.hostId, title: instance.displayName, instance });
  for (const cached of hosts) {
    const listed = computers.get(cached.hostId);
    if (listed) listed.cached = cached;
    else computers.set(cached.hostId, { hostId: cached.hostId, title: cached.displayName, cached });
  }
  if (active && !computers.has(active.hostId)) {
    computers.set(active.hostId, { hostId: active.hostId, title: business?.getSnapshot().hostLabel || active.hostId });
  }
  const selectedComputer = (active ? computers.get(active.hostId) : undefined)
    ?? (selection ? computers.get(selection.hostId) : undefined)
    ?? (targetHostId ? computers.get(targetHostId) : undefined)
    ?? hosts.map(host => computers.get(host.hostId)).find(Boolean);
  const selectedId = selectedComputer?.hostId;
  const cachedSessions = selectedComputer?.cached && <CachedSessions host={selectedComputer.cached} />;
  const live = business && active && (ready || phase === "retrying");
  const connected = Boolean(live) && ready;
  const activeStatus = connected ? "已连接" : phase === "retrying" ? "网络重试中" : "未连接";
  const activeColor = connected ? colors.online : phase === "retrying" ? colors.warn : colors.textTertiary;
  const listNotice = instances.failure && failureLabel(instances.failure, "查询电脑");

  function refreshComputers() {
    if (!dial.current) setRetry(null);
    setRefreshRequest(request => request + 1);
    if (!ready) overlay?.refresh({ recover: true });
  }

  function chooseComputer(hostId: string) {
    Keyboard.dismiss();
    cancelDial();
    denied.current.delete(hostId);
    setRetry(null);
    setNotice("");
    setSelection({ hostId, reconnect: true });
    setOverviewRequest(0);
    const current = business?.getSnapshot().active;
    if (current && current.hostId !== hostId) business?.disconnect();
    if (!ready) overlay?.refresh();
  }

  function computerStatus(computer: Computer) {
    if (connectingId === computer.hostId) return "正在连接";
    if (active?.hostId === computer.hostId) return activeStatus;
    if (denied.current.has(computer.hostId)) return "平台拒绝访问";
    const available = computer.instance && instanceAvailability(computer.instance, accountId);
    if (available && !available.connect) return available.reason;
    return computer.cached ? "未连接 · 有本机缓存" : available?.reason ?? "未连接";
  }

  function canChoose(computer: Computer) {
    return Boolean(computer.cached || (business && computer.instance && instanceAvailability(computer.instance, accountId).connect));
  }

  function header(onSearch?: () => void) {
    return <>
      <View style={styles.header}>
        <MenuButton label="打开菜单" onPress={() => { Keyboard.dismiss(); setDrawer(true); }}><MenuIcon color={colors.text} /></MenuButton>
        <Image source={whaleMark} accessibilityLabel="Cetus" style={{ width: 40, height: 40 }} resizeMode="contain" />
        {onSearch ? <MenuButton label="搜索会话" onPress={onSearch}><SearchIcon color={colors.text} /></MenuButton>
          : <MenuButton label="刷新电脑" disabled={listing} onPress={refreshComputers}><RefreshIcon color={colors.text} /></MenuButton>}
      </View>
      {computers.size > 0 && <View style={[styles.computerRail, { borderBottomColor: colors.hairline }]}>
        <ComputerRail offset={computerOffset}>
          {[...computers.values()].map(computer => {
            const selected = selectedId === computer.hostId;
            const pressable = active?.hostId !== computer.hostId && connectingId !== computer.hostId && canChoose(computer);
            return <ComputerChip key={computer.hostId} title={computer.title} status={computerStatus(computer)}
              dotColor={connectingId === computer.hostId ? colors.warn : active?.hostId === computer.hostId ? activeColor : colors.textTertiary}
              selected={selected} disabled={!pressable} onPress={pressable ? () => chooseComputer(computer.hostId) : undefined} />;
          })}
        </ComputerRail>
        <MenuButton label="电脑管理与任务概览" onPress={() => { Keyboard.dismiss(); setComputerPicker(true); }}>
          <View style={styles.moreIcon}>
            <DotIcon size={3} color={colors.textSecondary} /><DotIcon size={3} color={colors.textSecondary} /><DotIcon size={3} color={colors.textSecondary} />
          </View>
        </MenuButton>
      </View>}
      {cachedSessions && !live && <Hint style={styles.pickerHint}>
        {connectingId ? "正在连接电脑…" : notice ? "暂时无法连接电脑" : ready ? "电脑未连接" : phase ? overlayLabels[phase] : "托管网络服务不可用"}
      </Hint>}
      {live && !ready && <Hint style={styles.pickerHint}>{overlayLabels.retrying}</Hint>}
    </>;
  }
  return <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: StatusBar.currentHeight ?? 24 }}>
    {live ? <PlatformBusinessPanel key={JSON.stringify(active)} business={business} visible={visible} renderHeader={header}
      initialSessionFallback={cachedSessions} onNewSession={onNewSession} /> : <>
      {header()}
      {cachedSessions ?? <View style={{ flex: 1, justifyContent: "center", padding: metrics.space.xxl, gap: metrics.space.md }}>
        <LaptopIcon size={28} color={colors.textSecondary} />
        <Text accessibilityRole="header" style={text(metrics.font.header, { color: colors.text, weight: "600" })}>
          {connectingId ? "正在连接电脑…" : instances.rows === null && !instances.failure ? "正在查询电脑…"
            : selectedComputer ? "电脑未连接" : computers.size ? "选择一台电脑" : instances.failure ? "暂时无法查询电脑" : "暂无可用电脑"}
        </Text>
        <Hint>{notice || (!business ? "电脑连接服务不可用" : !ready ? phase ? overlayLabels[phase] : "托管网络服务不可用"
          : instances.rows?.length === 0 ? "请联系平台管理员分配电脑。" : listNotice || null)}</Hint>
        {instances.failure && <ActionButton label="重新查询" style={{ alignSelf: "flex-start" }} onPress={refreshComputers} disabled={listing} />}
      </View>}
    </>}
    <CodexSheet visible={visible && computerPicker} title="选择电脑" bottomInset={12} onClose={closeComputerPicker}>
      {business && ready && !instances.failure && Boolean(available?.length) &&
        <ActionButton label={overviewBusy ? "正在读取任务概览…" : overviewRequest ? "刷新任务概览" : "查看各电脑任务"}
          style={{ marginHorizontal: metrics.space.xl }} disabled={overviewBusy || connectingId !== null}
          onPress={() => setOverviewRequest((request) => request + 1)} />}
      {[...computers.values()].map(computer => {
        const mode = computer.instance?.mode === "shared" ? "共享" : computer.instance?.mode === "exclusive" ? "独享" : undefined;
        const connectedHere = active?.hostId === computer.hostId;
        const onPress = connectedHere ? closeComputerPicker : connectingId !== computer.hostId && canChoose(computer) ? () => {
          closeComputerPicker();
          chooseComputer(computer.hostId);
        } : undefined;
        return <ComputerPickerRow key={computer.hostId} title={computer.title} mode={mode} status={computerStatus(computer)}
          summary={overviewLabel(overview.get(computer.hostId))} selected={selectedId === computer.hostId} connected={connectedHere && connected}
          onPress={onPress} />;
      })}
      {computers.size === 0 && <Hint style={styles.pickerHint}>{listing ? "正在查询电脑…" : "暂无可用电脑"}</Hint>}
      {!ready && <Hint style={styles.pickerHint}>{phase ? overlayLabels[phase] : "托管网络服务不可用"}</Hint>}
      {!!notice && <Hint style={styles.pickerHint}>{notice}</Hint>}
      {!!listNotice && <Hint style={styles.pickerHint}>{listNotice}</Hint>}
      {!listing ? <SheetRow icon={<RefreshIcon />} title="刷新电脑" onPress={refreshComputers} />
        : <Hint style={styles.pickerHint}>正在刷新电脑…</Hint>}
      {business && selectedId && (active || connectingId || targetHostId === selectedId) &&
        <SheetRow title={active ? "断开当前电脑" : "停止自动连接"} icon={<PowerIcon />} danger onPress={() => {
          closeComputerPicker();
          cancelDial();
          setSelection({ hostId: selectedId, reconnect: false });
          setRetry(null);
          setNotice("");
          recent?.setPreferred(null);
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

function CachedSessions({ host }: { host: RecentHost }) {
  const colors = useCodexColors();
  return <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: metrics.space.xxl }}>
    <SectionHeader title="最近打开的会话" />
    <Hint style={styles.pickerHint}>本机缓存 · 仅供查看</Hint>
    {host.sessions.length === 0 && <Hint style={styles.pickerHint}>此电脑暂无已打开的会话</Hint>}
    {host.sessions.map(session => {
      const opened = `打开于 ${new Date(session.openedAt).toLocaleString()}`;
      const updated = session.updatedAt === undefined ? null : `更新于 ${new Date(session.updatedAt).toLocaleString()}`;
      return <View key={session.sessionId} style={[styles.cachedRow, { borderBottomColor: colors.hairline }]}>
        <DotIcon size={7} color={colors.textTertiary} />
        <View style={{ flex: 1, gap: metrics.space.xs }}>
          <Text numberOfLines={2} style={text(metrics.font.body, { color: colors.text, weight: "600" })}>{session.title || session.sessionId}</Text>
          <Text style={text(metrics.font.small, { color: colors.textSecondary })}>{updated ? `${updated} · ${opened}` : opened}</Text>
        </View>
      </View>;
    })}
  </ScrollView>;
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
  cachedRow: { flexDirection: "row", alignItems: "center", gap: metrics.space.md, minHeight: 62,
    paddingHorizontal: metrics.space.xl, paddingVertical: metrics.space.md, borderBottomWidth: StyleSheet.hairlineWidth },
  pickerHint: { paddingHorizontal: metrics.space.xl, paddingVertical: metrics.space.sm },
  pickerIcon: { width: 26, alignItems: "center" },
  pickerRow: { flexDirection: "row", alignItems: "center", gap: metrics.space.md, paddingVertical: metrics.space.md + 2 },
});
