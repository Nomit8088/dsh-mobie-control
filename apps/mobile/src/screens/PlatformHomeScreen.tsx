import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ComponentRef, type ReactNode, type RefObject } from "react";
import { ActivityIndicator, AppState, FlatList, Image, Keyboard, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { PlatformInstance } from "@dsh-mobile/protocol";
import whaleMark from "../../assets/brand/whale-maid.png";
import type { PlatformAccountClient } from "../agent/platform-account.ts";
import type { PlatformOverlay } from "../agent/platform-overlay.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import type { PlatformBusinessConnectResult, PlatformBusinessStore, PlatformHostOverview } from "../store/platform-business.ts";
import type { NewSessionDraftTarget } from "../chat/new-session-draft.ts";
import type { PlatformRecentSessions } from "../store/platform-recent.ts";
import { computerPresence, computerPresentation, emptyComputers, hostAccessDenied, noComputersSubscription, type ComputerIconKey, type PlatformComputers } from "../store/platform-computers.ts";
import type { SessionRecoveryStatus } from "./PlatformCachedChatScreen.tsx";
import { ComputerIcon } from "../ui/codex/ComputerIcon.tsx";
import { PlatformBusinessPanel } from "../ui/codex/PlatformBusinessPanel.tsx";
import { overlayLabels, useOverlayState } from "../ui/codex/PlatformAccountControls.tsx";
import { ActionButton, Hint, ListRow, SectionHeader, text } from "../ui/codex/Primitives.tsx";
import { CodexSheet, Drawer, SheetRow } from "../ui/codex/Sheet.tsx";
import { DotIcon, GearIcon, LaptopIcon, MenuIcon, PowerIcon, RefreshIcon, SearchIcon, SparkIcon } from "../ui/codex/icons.tsx";
import { failureLabel, instanceAvailability } from "../ui/codex/platform-account-view.ts";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { useScreenInsets } from "../ui/hooks/useScreenInsets.ts";

interface HomeStateProps {
  visible: boolean;
  maintainConnection: boolean;
  recoveryHostId: string | null;
  retryRecovery: number;
  onConnectionStatus: (status: SessionRecoveryStatus) => void;
  onOpenCachedSession: (hostId: string, sessionId: string) => void;
  onNewSession: (target: NewSessionDraftTarget) => void;
}

export function PlatformHomeScreen(props: HomeStateProps) {
  const { platformAccount, platformBusiness, platformOverlay, platformRecent, platformComputers } = useAppStore(state => state.deps);
  const session = platformAccount?.getAuthorizedSession();
  const colors = useCodexColors();
  if (!platformAccount || !session) return <View style={{ flex: 1, backgroundColor: colors.bg, justifyContent: "center", padding: metrics.space.xl }}>
    <Hint>平台账号不可用</Hint>
  </View>;
  return <Home key={session.loginSessionId} {...props} client={platformAccount} accountId={session.accountId}
    loginSessionId={session.loginSessionId} business={platformBusiness} overlay={platformOverlay} recent={platformRecent} directory={platformComputers} />;
}

type RecentSnapshot = ReturnType<PlatformRecentSessions["getSnapshot"]>;
type RecentHost = RecentSnapshot["hosts"][number];
type ConnectFailure = Exclude<PlatformBusinessConnectResult, { ok: true }>;
type Computer = { hostId: string; title: string; iconKey: ComputerIconKey; instance?: PlatformInstance; cached?: RecentHost };

const noSubscription = () => () => {};
const emptyRecent: RecentSnapshot = { preferredHostId: null, autoConnectSuppressed: false, hosts: [] };
const noRecent = () => emptyRecent;
const retryDelays = [1000, 3000, 8000] as const;

function retryable(failure: ConnectFailure) {
  if (hostAccessDenied(failure)) return false;
  if ("recoverable" in failure) return failure.recoverable || failure.code === "instance/mode-blocked";
  if (failure.error !== "connection-unavailable") return false;
  switch (failure.code) {
    case undefined: case "authority/unavailable": case "rate/limited": case "instance/mode-blocked": case "auth/expired":
    case "ERR_BRIDGE_UNAVAILABLE": case "ERR_TAILNET_NOT_READY": case "ERR_TRANSPORT":
    case "ERR_SOCKET_CLOSED": case "ERR_SOCKET_UNKNOWN": case "ERR_SOCKET_SEND_FAILED": return true;
    default: return false;
  }
}

function Home({ visible, maintainConnection, recoveryHostId, retryRecovery, onConnectionStatus, onOpenCachedSession,
  client, accountId, loginSessionId, business, overlay, recent, directory, onNewSession }: HomeStateProps & {
  client: PlatformAccountClient;
  accountId: string;
  loginSessionId: string;
  business: PlatformBusinessStore | undefined;
  overlay: PlatformOverlay | undefined;
  recent: PlatformRecentSessions | undefined;
  directory: PlatformComputers | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const navigate = useAppStore(state => state.navigate);
  const showToast = useAppStore(state => state.showToast);
  const phase = useOverlayState(overlay);
  const connectedScope = useSyncExternalStore(business?.subscribe ?? noSubscription, () => business?.getSnapshot().active ?? null);
  const active = connectedScope?.accountId === accountId ? connectedScope : null;
  const { preferredHostId, autoConnectSuppressed, hosts } = useSyncExternalStore(recent?.subscribe ?? noSubscription, recent?.getSnapshot ?? noRecent);
  const [appState, setAppState] = useState(AppState.currentState);
  const foreground = maintainConnection && appState === "active";
  const keepConnected = useRef(maintainConnection);
  keepConnected.current = maintainConnection;
  const ready = phase === "ready";
  const displayName = useSyncExternalStore(client.subscribeAccountProfile, client.getAccountDisplayName);
  const instances = useSyncExternalStore(directory?.subscribe ?? noComputersSubscription, directory?.getSnapshot ?? emptyComputers);
  const listing = instances.refreshing;
  const [selection, setSelection] = useState<{ hostId: string; reconnect: boolean; retryDenied?: boolean } | null>(null);
  const [forcedHost, setForcedHost] = useState<string | null>(null);
  const [cachedWorkspace, setCachedWorkspace] = useState<{ hostId: string; id: string | null } | null>(null);
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const [retry, setRetry] = useState<{ hostId: string; attempts: number; nextAt: number | null } | null>(null);
  const [notice, setNotice] = useState("");
  const dial = useRef<{ hostId: string; controller: AbortController } | null>(null);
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
  const isCurrentHome = useCallback(() => keepConnected.current && AppState.currentState === "active"
    && client.getAuthorizedSession()?.loginSessionId === loginSessionId, [client, loginSessionId]);

  useEffect(() => {
    const app = AppState.addEventListener("change", (next) => {
      if (next !== "active") {
        cancelDial();
        setRetry(null);
      }
      setAppState(next);
    });
    return () => app.remove();
  }, [cancelDial]);

  const admissionBlocked = phase === "blocked" || phase === "unregistered" || phase === "pending";
  useEffect(() => {
    if (!foreground || admissionBlocked) cancelDial();
    if (!foreground) setRetry(null);
  }, [admissionBlocked, cancelDial, foreground]);
  useEffect(() => () => { dial.current?.controller.abort(); dial.current = null; }, []);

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
  const targetHostId = recoveryHostId ?? (selection ? (selection.reconnect ? selection.hostId : null)
    : preferredHostId ?? (autoConnectSuppressed ? null : migratedHostId ?? firstHostId ?? null));
  const targetInstance = instances.rows?.find(instance => instance.hostId === targetHostId);
  const targetCache = hosts.find(host => host.hostId === targetHostId);
  const targetCanConnect = targetInstance ? instanceAvailability(targetInstance, accountId).connect : instances.rows === null && Boolean(targetCache);
  const targetOriginalName = targetInstance?.displayName || targetCache?.displayName || targetHostId;
  const retryDenied = selection?.hostId === targetHostId && selection.retryDenied;
  const targetDenied = targetHostId !== null && instances.denied.has(targetHostId) && !retryDenied;
  const targetPresence = targetHostId ? computerPresence(instances, targetHostId) : "unknown";
  const forceDial = targetHostId !== null && forcedHost === targetHostId;
  const targetRetry = retry?.hostId === targetHostId ? retry : null;
  const lastPresence = useRef({ hostId: targetHostId, value: targetPresence });
  const handledRecovery = useRef(0);

  useEffect(() => {
    const previous = lastPresence.current;
    lastPresence.current = { hostId: targetHostId, value: targetPresence };
    if (targetPresence === "online" && previous.hostId === targetHostId && previous.value === "offline") setRetry(null);
  }, [targetHostId, targetPresence]);

  useEffect(() => {
    if (handledRecovery.current === retryRecovery) return;
    handledRecovery.current = retryRecovery;
    if (!retryRecovery || !recoveryHostId) return;
    setRetry(null);
    setNotice("");
    if (!dial.current && business?.getSnapshot().active?.hostId !== recoveryHostId) setForcedHost(recoveryHostId);
    if (!ready) overlay?.refresh({ recover: true });
    void directory?.refresh();
  }, [business, directory, overlay, ready, recoveryHostId, retryRecovery]);

  useEffect(() => {
    if (!recoveryHostId) return;
    if (active?.hostId === recoveryHostId || connectingId === recoveryHostId) onConnectionStatus("connecting");
    else if (targetPresence === "offline" && !forceDial) onConnectionStatus("offline");
    else if (!business || !overlay || admissionBlocked || targetDenied || !targetCanConnect || targetRetry?.nextAt === null) onConnectionStatus("failed");
    else onConnectionStatus("connecting");
  }, [active, admissionBlocked, business, connectingId, forceDial, onConnectionStatus, overlay, recoveryHostId,
    targetCanConnect, targetDenied, targetPresence, targetRetry]);

  useEffect(() => {
    if (!foreground || !ready || !business || !targetHostId || !targetOriginalName || !targetCanConnect
      || active || connectingId || targetDenied || (targetPresence === "offline" && !forceDial)) return;
    if (targetRetry?.nextAt === null) return;
    const attempts = targetRetry?.attempts ?? 0;
    const timer = setTimeout(() => {
      const registrationId = overlay?.getReadyRegistrationId();
      const current = directory?.getSnapshot();
      if (!registrationId || dial.current || business.getSnapshot().active || !isCurrentHome()) return;
      if (current?.denied.has(targetHostId) && !retryDenied) return;
      if (current?.rows && !current.rows.some(row => row.hostId === targetHostId && instanceAvailability(row, accountId).connect)) return;
      if (current && computerPresence(current, targetHostId) === "offline" && !forceDial) return;
      const controller = new AbortController();
      const { signal } = controller;
      dial.current = { hostId: targetHostId, controller };
      setConnectingId(targetHostId);
      if (forceDial) setForcedHost(null);
      setNotice("");
      // A successful socket that closes immediately also consumes a retry until it stays connected.
      const delay = retryDelays[attempts];
      void business.connect({ hostId: targetHostId, displayName: targetOriginalName, registrationId, signal })
        .catch(() => ({ ok: false, error: "connection-unavailable" } as const)).then((result: PlatformBusinessConnectResult) => {
          if (signal.aborted || !isCurrentHome() || dial.current?.controller !== controller) return;
          if (!result.ok) {
            if (hostAccessDenied(result)) setSelection(current => current?.hostId === targetHostId ? { ...current, retryDenied: false } : current);
            const label = computerPresentation(directory?.getSnapshot() ?? emptyComputers(), targetHostId, targetOriginalName).title;
            setNotice(failureLabel(result, `连接${label}`));
          }
          setRetry({ hostId: targetHostId, attempts: attempts + 1,
            nextAt: delay !== undefined && (result.ok || retryable(result)) ? Date.now() + delay : null });
        }).finally(() => {
          if (dial.current?.controller !== controller) return;
          dial.current = null;
          setConnectingId(null);
        });
    }, Math.max(0, (targetRetry?.nextAt ?? 0) - Date.now()));
    return () => clearTimeout(timer);
  }, [accountId, active, business, connectingId, directory, forceDial, foreground, isCurrentHome, overlay, ready, retryDenied,
    targetCanConnect, targetDenied, targetHostId, targetOriginalName, targetPresence, targetRetry]);

  useEffect(() => {
    setOverview(new Map());
    setOverviewBusy(false);
    const controller = new AbortController();
    const { signal } = controller;
    if (!overviewRequest || !computerPicker || !visible || !foreground || !business || !ready || !instances.rows || instances.failure || connectingId) return;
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
  }, [accountId, active, business, computerPicker, connectingId, foreground, isCurrentHome, instances.rows, instances.failure, overlay, overviewRequest, ready, visible]);

  const closeComputerPicker = () => {
    setComputerPicker(false);
    setOverviewRequest(0);
  };
  const computers = new Map<string, Computer>();
  for (const instance of instances.rows ?? []) {
    computers.set(instance.hostId, { hostId: instance.hostId, ...computerPresentation(instances, instance.hostId), instance });
  }
  for (const cached of hosts) {
    const listed = computers.get(cached.hostId);
    if (listed) listed.cached = cached;
    else computers.set(cached.hostId, { hostId: cached.hostId, ...computerPresentation(instances, cached.hostId, cached.displayName), cached });
  }
  if (active && !computers.has(active.hostId)) {
    computers.set(active.hostId, { hostId: active.hostId, ...computerPresentation(instances, active.hostId, business?.getSnapshot().hostLabel) });
  }
  const selectedComputer = (active ? computers.get(active.hostId) : undefined)
    ?? (selection ? computers.get(selection.hostId) : undefined)
    ?? (targetHostId ? computers.get(targetHostId) : undefined)
    ?? hosts.map(host => computers.get(host.hostId)).find(Boolean);
  const selectedId = selectedComputer?.hostId;
  const live = business && active;
  const connected = Boolean(live);
  const selectedPresence = selectedId === undefined ? "unknown" : computerPresence(instances, selectedId);
  const selectedOffline = !connected && selectedPresence === "offline";
  const waitingForConnection = Boolean(business && overlay) && selectedId === targetHostId && foreground && targetCanConnect && !targetDenied
    && !admissionBlocked && targetRetry?.nextAt !== null && (!selectedOffline || forceDial);
  const showConnecting = connectingId !== null || waitingForConnection;
  const offlineLabel = selectedOffline && selectedComputer ? `${selectedComputer.title} 离线` : null;
  const connectionLabel = showConnecting ? (connectingId || ready ? "正在连接电脑…" : "正在恢复手机网络…")
    : offlineLabel || (targetDenied ? "此手机未获电脑访问权限" : notice ? "暂时无法连接电脑"
      : selectedPresence === "online" ? "电脑在线 · 手机未连接" : "电脑未连接 · 状态未知");
  const listNotice = instances.failure && failureLabel(instances.failure, "查询电脑");
  const cachedSessions = selectedComputer?.cached && <CachedSessions key={selectedId} host={selectedComputer.cached} visible={visible}
    workspaceId={cachedWorkspace?.hostId === selectedId ? cachedWorkspace?.id ?? null : null}
    onSelectWorkspace={id => setCachedWorkspace({ hostId: selectedComputer.hostId, id })}
    onOpen={sessionId => onOpenCachedSession(selectedComputer.hostId, sessionId)} />;

  function refreshComputers() {
    if (!dial.current) {
      setRetry(null);
      if (targetPresence === "offline") setForcedHost(targetHostId);
    }
    void directory?.refresh();
    if (!ready) overlay?.refresh({ recover: true });
  }

  function chooseComputer(hostId: string) {
    Keyboard.dismiss();
    cancelDial();
    setRetry(null);
    setNotice("");
    setForcedHost(null);
    setSelection({ hostId, reconnect: true, retryDenied: true });
    setOverviewRequest(0);
    const current = business?.getSnapshot().active;
    if (current && current.hostId !== hostId) business?.disconnect();
    if (!ready) overlay?.refresh();
  }

  function computerStatus(computer: Computer) {
    if (connectingId === computer.hostId) return "正在连接";
    if (active?.hostId === computer.hostId) return "已连接";
    if (instances.denied.has(computer.hostId)) return "平台拒绝访问";
    const available = computer.instance && instanceAvailability(computer.instance, accountId);
    if (available && !available.connect) return available.reason;
    const presence = computerPresence(instances, computer.hostId);
    if (presence === "offline") return "电脑离线";
    if (presence === "online") return "电脑在线 · 手机未连接";
    return computer.cached ? "状态未知 · 有本机缓存" : "电脑状态未知";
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
      <View style={[styles.computerRail, { borderBottomColor: colors.hairline }]}>
        <ComputerRail offset={computerOffset}>
          {[...computers.values()].map(computer => {
            const selected = selectedId === computer.hostId;
            const pressable = active?.hostId !== computer.hostId && connectingId !== computer.hostId && canChoose(computer);
            return <ComputerChip key={computer.hostId} title={computer.title} iconKey={computer.iconKey} status={computerStatus(computer)}
              dotColor={connectingId === computer.hostId ? colors.warn : active?.hostId === computer.hostId ? colors.online : colors.textTertiary}
              selected={selected} disabled={!pressable} onPress={pressable ? () => chooseComputer(computer.hostId) : undefined} />;
          })}
        </ComputerRail>
        <MenuButton label="电脑管理与任务概览" onPress={() => { Keyboard.dismiss(); setComputerPicker(true); }}>
          <View style={styles.moreIcon}>
            <DotIcon size={3} color={colors.textSecondary} /><DotIcon size={3} color={colors.textSecondary} /><DotIcon size={3} color={colors.textSecondary} />
          </View>
        </MenuButton>
      </View>
      {!live && selectedComputer && <View style={styles.connectionStatus}>
        {showConnecting && <ActivityIndicator size="small" color={colors.warn} />}
        <Hint accessibilityLiveRegion="polite" style={{ flex: 1 }}>{connectionLabel}</Hint>
      </View>}
    </>;
  }
  return <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top }}>
    {live ? <PlatformBusinessPanel key={JSON.stringify(active)} business={business} visible={visible} computerTitle={selectedComputer?.title} renderHeader={header}
      initialSessionFallback={cachedSessions} preferredWorkspaceId={cachedWorkspace?.hostId === active.hostId ? cachedWorkspace.id : null}
      onWorkspaceChange={id => setCachedWorkspace({ hostId: active.hostId, id })} onNewSession={onNewSession} onToast={showToast} /> : <>
      {header()}
      {cachedSessions ?? <View style={{ flex: 1, justifyContent: "center", padding: metrics.space.xxl, gap: metrics.space.md }}>
        <LaptopIcon size={28} color={colors.textSecondary} />
        <Text accessibilityRole="header" style={text(fonts.header, { color: colors.text, weight: "600" })}>
          {selectedComputer ? selectedComputer.title : instances.rows === null && !instances.failure ? "正在查询电脑…"
            : computers.size ? "选择一台电脑" : instances.failure ? "暂时无法查询电脑" : "暂无可用电脑"}
        </Text>
        <Hint>{notice || (!business ? "电脑连接服务不可用" : !selectedComputer && !ready ? phase ? overlayLabels[phase] : "托管网络服务不可用"
          : instances.rows?.length === 0 ? "请联系平台管理员分配电脑。" : listNotice || null)}</Hint>
        {instances.failure && <ActionButton label="重新查询" style={{ alignSelf: "flex-start" }} onPress={refreshComputers} disabled={listing} />}
      </View>}
    </>}
    <CodexSheet visible={visible && computerPicker} title="选择电脑" bottomInset={insets.bottom} onClose={closeComputerPicker}>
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
        return <ComputerPickerRow key={computer.hostId} title={computer.title} iconKey={computer.iconKey} mode={mode} status={computerStatus(computer)}
          summary={overviewLabel(overview.get(computer.hostId))} selected={selectedId === computer.hostId} connected={connectedHere && connected}
          onPress={onPress} />;
      })}
      {computers.size === 0 && <Hint style={styles.pickerHint}>{listing ? "正在查询电脑…" : "暂无可用电脑"}</Hint>}
      {!ready && !selectedOffline && <Hint style={styles.pickerHint}>{phase ? overlayLabels[phase] : "托管网络服务不可用"}</Hint>}
      {!!notice && <Hint style={styles.pickerHint}>{notice}</Hint>}
      {!!listNotice && <Hint style={styles.pickerHint}>{listNotice}</Hint>}
      <SheetRow icon={<ComputerIcon />} title="电脑管理" onPress={() => { closeComputerPicker(); navigate({ name: "computers" }); }} />
      {!listing ? <SheetRow icon={<RefreshIcon />} title="刷新电脑" onPress={refreshComputers} />
        : <Hint style={styles.pickerHint}>正在刷新电脑…</Hint>}
      {business && selectedId && (active || connectingId || targetHostId === selectedId) &&
        <SheetRow title={active ? "断开当前前台连接" : "停止自动连接"} icon={<PowerIcon />} danger onPress={() => {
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
      brand={<Image source={whaleMark} style={{ width: 34, height: 34 }} resizeMode="contain" />}>
      <View style={[styles.accountEntry, { backgroundColor: colors.bgRow, borderColor: colors.border }]}>
        <SheetRow title={displayName} note="账号管理" accessibilityLabel={`${displayName}，账号管理`}
          icon={<Text style={text(fonts.body, { color: colors.text, weight: "600" })}>{[...displayName][0]}</Text>}
          onPress={() => { setDrawer(false); navigate({ name: "platform_account" }); }} />
      </View>
      <SheetRow title="本机助手" icon={<SparkIcon />} onPress={() => { setDrawer(false); navigate({ name: "local_assistant" }); }} />
      <SheetRow title="电脑管理" icon={<ComputerIcon />} onPress={() => { setDrawer(false); navigate({ name: "computers" }); }} />
      <SheetRow title="设置" icon={<GearIcon />} onPress={() => { setDrawer(false); navigate({ name: "settings" }); }} />
    </Drawer>
    <ToastHost bottomOffset={insets.bottom + 24} />
  </View>;
}

function CachedSessions({ host, visible, workspaceId, onSelectWorkspace, onOpen }: {
  host: RecentHost;
  visible: boolean;
  workspaceId: string | null;
  onSelectWorkspace: (id: string | null) => void;
  onOpen: (sessionId: string) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const [picker, setPicker] = useState(false);
  const workspace = host.workspaces?.find(row => row.workspaceId === workspaceId);
  const allRows = host.sessionList === null ? host.sessions : [
    ...host.sessionList,
    ...host.sessions.filter(session => !host.sessionList?.some(row => row.sessionId === session.sessionId)),
  ];
  const rows = workspace ? allRows.filter(session => session.workspaceId === workspace.workspaceId) : allRows;
  const select = (id: string | null) => { onSelectWorkspace(id); setPicker(false); };
  return <>
    {Boolean(host.workspaces?.length) && <ListRow onPress={() => setPicker(true)} accessibilityLabel={`选择工作区，${workspace?.title || "全部工作区"}`}>
      <Text style={text(fonts.body, { color: colors.text, weight: "600", flex: 1 })}>{workspace?.title || "全部工作区"}</Text>
      <Hint>{host.workspaces?.length} 个工作区</Hint>
    </ListRow>}
    <FlatList data={rows} keyExtractor={session => session.sessionId} style={{ flex: 1 }}
      contentContainerStyle={{ paddingBottom: metrics.space.xxl + insets.bottom }}
      ListHeaderComponent={<SectionHeader title={host.sessionList === null ? "最近打开的会话 · 本机缓存" : "会话 · 本机缓存"} />}
      ListEmptyComponent={<Hint style={styles.pickerHint}>这个工作区没有已缓存的会话</Hint>}
      ListFooterComponent={host.listPartial ? <Hint style={styles.pickerHint}>当前显示部分会话，连接后可查看完整列表。</Hint> : undefined}
      renderItem={({ item: session }) => {
        const title = session.title || session.sessionId;
        const updated = session.updatedAt === undefined ? null : new Date(session.updatedAt).toLocaleString();
        const workspaceTitle = !workspace && host.workspaces?.find(row => row.workspaceId === session.workspaceId)?.title;
        const context = [workspaceTitle, updated].filter(Boolean).join(" · ");
        return <ListRow onPress={() => onOpen(session.sessionId)} accessibilityLabel={[title, context].filter(Boolean).join("，")} style={styles.cachedRow}>
          <DotIcon size={7} color={colors.textTertiary} />
          <View style={{ flex: 1, gap: metrics.space.xs }}>
            <Text numberOfLines={2} style={text(fonts.body, { color: colors.text, weight: "600" })}>{title}</Text>
            {context ? <Hint>{context}</Hint> : null}
          </View>
        </ListRow>;
      }} />
    <CodexSheet visible={visible && picker} title="工作区" bottomInset={insets.bottom} onClose={() => setPicker(false)}>
      <SheetRow title="全部工作区" selected={!workspace} onPress={() => select(null)} />
      {host.workspaces?.map(row => <SheetRow key={row.workspaceId} title={row.title || row.workspaceId}
        note={`${row.sessionCount} 个会话`} selected={row.workspaceId === workspace?.workspaceId} onPress={() => select(row.workspaceId)} />)}
    </CodexSheet>
  </>;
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

function ComputerChip({ title, iconKey, status, dotColor, selected, disabled, onPress }: {
  title: string;
  iconKey: ComputerIconKey;
  status: string;
  dotColor: string;
  selected: boolean;
  disabled: boolean;
  onPress?: (() => void) | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <Pressable accessible accessibilityRole={onPress ? "button" : "text"} accessibilityLabel={`${title}，${status}`}
    accessibilityState={{ selected, disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.computerChip, {
      backgroundColor: selected ? colors.bgPill : colors.bgPillIdle,
      borderColor: selected ? colors.borderStrong : colors.border,
      opacity: pressed ? 0.7 : 1,
    }]}>
    <DotIcon color={dotColor} />
    <ComputerIcon iconKey={iconKey} size={15} color={colors.textSecondary} />
    <Text numberOfLines={1} style={text(fonts.body, { flexShrink: 1, color: disabled && !selected ? colors.textSecondary : colors.text,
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

function ComputerPickerRow({ title, iconKey, mode, status, summary, selected, connected, onPress }: {
  title: string;
  iconKey: ComputerIconKey;
  mode?: string;
  status: string;
  summary?: string | undefined;
  selected: boolean;
  connected: boolean;
  onPress: (() => void) | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const detail = mode ? `${mode} · ${status}` : status;
  return <ListRow onPress={onPress} accessibilityLabel={[title, detail, summary].filter(Boolean).join("，")}
    style={[styles.pickerRow, { backgroundColor: selected ? colors.bgRow : "transparent" }]}>
    <View style={styles.pickerIcon}><ComputerIcon iconKey={iconKey} color={connected ? colors.online : colors.textSecondary} /></View>
    <View style={{ flex: 1, gap: 2 }}>
      <Text style={text(fonts.body, { weight: selected ? "600" : "500", color: colors.text })}>{title}</Text>
      <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{detail}</Text>
      {summary && <Text style={text(fonts.tiny, { color: colors.textSecondary })}>{summary}</Text>}
    </View>
  </ListRow>;
}

const styles = StyleSheet.create({
  header: { minHeight: 56, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: metrics.space.lg },
  icon: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  computerRail: { flexDirection: "row", alignItems: "center", gap: metrics.space.sm, borderBottomWidth: StyleSheet.hairlineWidth,
    paddingLeft: metrics.space.lg, paddingRight: metrics.space.sm, paddingVertical: metrics.space.sm },
  computerScroll: { flex: 1 },
  accountEntry: { marginHorizontal: metrics.space.lg, marginBottom: metrics.space.md, borderRadius: 16, borderWidth: 1, overflow: "hidden" },
  computerChips: { gap: metrics.space.sm, alignItems: "center" },
  computerChip: { maxWidth: 195, minHeight: 44, paddingHorizontal: 14, paddingVertical: metrics.space.sm,
    flexDirection: "row", alignItems: "center", gap: metrics.space.sm, borderRadius: 22, borderWidth: 1 },
  moreIcon: { flexDirection: "row", alignItems: "center", gap: 3 },
  connectionStatus: { flexDirection: "row", alignItems: "center", gap: metrics.space.sm,
    paddingHorizontal: metrics.space.xl, paddingVertical: metrics.space.sm },
  cachedRow: { minHeight: 62, paddingHorizontal: metrics.space.xl, paddingVertical: metrics.space.md },
  pickerHint: { paddingHorizontal: metrics.space.xl, paddingVertical: metrics.space.sm },
  pickerIcon: { width: 26, alignItems: "center" },
  pickerRow: { flexDirection: "row", alignItems: "center", gap: metrics.space.md, paddingVertical: metrics.space.md + 2 },
});
