import { Component, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ErrorInfo, type ReactNode } from "react";
import { Animated, AppState, Easing, Platform, StyleSheet, Text, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import * as SplashScreen from "expo-splash-screen";

import { createAppDependencies } from "./src/bootstrap.ts";
import { PlatformSetupError, type ManagedSelection } from "./src/access/startup.ts";
import { Connections, AccessReload } from "./src/access/Connections.tsx";
import type { AccessId } from "./src/access/active.ts";
import { SwitchBlocked, type AccessLaunch } from "./src/access/manager.ts";
import { PersonalScreen } from "./src/personal/PersonalScreen.tsx";
import { AccessScreen, type PersonalLifecycle } from "./src/screens/AccessScreen.tsx";
import { PlatformAdmission, platformStartupProgress } from "./src/ui/PlatformAdmission.tsx";
import { PlatformLoginScreen } from "./src/screens/PlatformLoginScreen.tsx";
import type { PlatformAccountClient } from "./src/agent/platform-account.ts";
import type { AppDependencies } from "./src/store/deps.ts";
import { describeError } from "./src/store/logic.ts";
import { AppStoreProvider } from "./src/store/AppStoreProvider.tsx";
import { createAppStore } from "./src/store/store.ts";
import { AppNavigator } from "./src/screens/AppNavigator.tsx";
import { ThemeProvider, useTheme } from "./src/theme/ThemeProvider.tsx";
import { SplashAnimation } from "./src/ui/brand/SplashAnimation.tsx";
import { SPLASH_CONNECTION_WAIT_MS, SPLASH_EXIT_MS, SPLASH_MIN_VISIBLE_MS } from "./src/ui/brand/splash-timeline.ts";
import { CODEX_COLORS } from "./src/ui/codex/palette.ts";
import { createSecureStore } from "./src/storage/secure-store.ts";

const appearanceStore = createSecureStore("dsh-mobile/settings/v1/");

/** Product name, shown on the boot shell and wherever the app names itself. */
const APP_NAME = "Cetus";

const BOOT_BG = CODEX_COLORS.dark.bg;
const BOOT_TEXT = CODEX_COLORS.dark.text;

/** Hold the native window until a full-size JS overlay (or error shell) lays out. */
void SplashScreen.preventAutoHideAsync().catch(() => undefined);

function hideNativeSplash(): void {
  // Reloads and unsupported hosts may have no native splash left to dismiss.
  void SplashScreen.hideAsync().catch(() => undefined);
}

/** One visual surface for startup and the initial, bounded wait for platform admission. */
function BootSplash({ failed, initializing, connection }: { failed: boolean; initializing: boolean; connection: string | null }) {
  const { resolvedScheme, settingsLoaded, reduceMotion, motionReady, motionPaused } = useTheme();
  const colors = CODEX_COLORS[resolvedScheme];
  const fade = useRef(new Animated.Value(1)).current;
  const [laidOut, setLaidOut] = useState(false);
  const [minimumElapsed, setMinimumElapsed] = useState(false);
  const [connectionTimedOut, setConnectionTimedOut] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [removed, setRemoved] = useState(false);
  const visible = laidOut && settingsLoaded;
  const waitingForConnection = connection !== null && !connectionTimedOut;

  const handleLayout = useCallback(() => {
    setLaidOut(true);
  }, []);

  useEffect(() => {
    if (visible || (laidOut && failed)) hideNativeSplash();
  }, [visible, laidOut, failed]);

  useEffect(() => {
    if (!visible || dismissed) return;
    const timer = setTimeout(() => setMinimumElapsed(true), SPLASH_MIN_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [visible, dismissed]);

  useEffect(() => {
    if (!visible || !waitingForConnection || dismissed) return;
    const timer = setTimeout(() => setConnectionTimedOut(true), SPLASH_CONNECTION_WAIT_MS);
    return () => clearTimeout(timer);
  }, [visible, waitingForConnection, dismissed]);

  useEffect(() => {
    if (laidOut && (failed || (visible && (minimumElapsed || (motionReady && reduceMotion)) && !initializing && !waitingForConnection))) {
      setDismissed(true);
    }
  }, [laidOut, visible, failed, minimumElapsed, motionReady, reduceMotion, initializing, waitingForConnection]);

  useEffect(() => {
    if (!dismissed || removed) return;
    if (motionPaused || failed) {
      setRemoved(true);
      return;
    }
    const exit = Animated.timing(fade, {
      toValue: 0,
      duration: SPLASH_EXIT_MS,
      easing: Easing.out(Easing.quad),
      useNativeDriver: true,
    });
    exit.start(({ finished }) => {
      if (finished) setRemoved(true);
    });
    return () => exit.stop();
  }, [dismissed, failed, motionPaused, removed, fade]);

  if (removed) return null;
  const status = waitingForConnection ? connection : initializing && minimumElapsed ? "正在启动 Cetus…" : null;
  return (
    <Animated.View
      onLayout={handleLayout}
      pointerEvents={dismissed ? "none" : "auto"}
      style={[StyleSheet.absoluteFill, { backgroundColor: colors.bg, opacity: fade }]}
    >
      {visible && <SplashAnimation scheme={resolvedScheme} still={motionPaused} />}
      {visible && status !== null && !dismissed && (
        <Text accessibilityLiveRegion="polite" style={{ position: "absolute", top: "50%", marginTop: 80,
          left: 24, right: 24, color: colors.textSecondary, fontSize: 14, textAlign: "center" }}>
          {status}
        </Text>
      )}
    </Animated.View>
  );
}

/** Centered recovery UI for startup errors. */
function BootStage({ children }: { children: ReactNode }) {
  const { resolvedScheme } = useTheme();
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: CODEX_COLORS[resolvedScheme].bg, padding: 24, gap: 16 }}>
      {children}
    </View>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider settingsStore={appearanceStore}>
        <AppStatusBar />
        <BootApp />
      </ThemeProvider>
    </ErrorBoundary>
  );
}

function AppStatusBar() {
  const { resolvedScheme } = useTheme();
  const style = resolvedScheme === "dark" ? "light" : "dark";
  useEffect(() => {
    // React Native's declarative StatusBar defaults to showing the bar on mount.
    // Android's activity handles visibility separately for landscape and modal windows.
    if (Platform.OS === "android") StatusBar.setStyle(style);
  }, [style]);
  return Platform.OS === "android" ? null : <StatusBar style={style} />;
}

const noSubscription = () => () => {};
const noSession = () => null;
const idleOverlay = () => "idle" as const;

type AppBootState =
  | { kind: "loading" }
  | AccessLaunch
  | { kind: "switching" }
  | { kind: "ready"; deps: AppDependencies; account: PlatformAccountClient }
  | { kind: "failed"; message: string };

function BootApp() {
  const { resolvedScheme, settingsLoaded } = useTheme();
  const colors = CODEX_COLORS[resolvedScheme];
  const [boot, setBoot] = useState<AppBootState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [showConnections, setShowConnections] = useState(false);
  const personal = useRef<PersonalLifecycle | null>(null);
  const switching = useRef(false);
  const onLifecycle = useCallback((controls: PersonalLifecycle | null) => { personal.current = controls; }, []);
  const openConnections = () => setShowConnections(true);
  const deps = boot.kind === "ready" ? boot.deps : null;
  const access = boot.kind === "choose" || boot.kind === "personal" ? boot.access : deps?.access;
  const account = boot.kind === "ready" ? boot.account : undefined;
  const overlay = deps?.platformOverlay;
  const recent = deps?.platformRecent;
  const botCache = deps?.botCache;
  const session = useSyncExternalStore(account?.subscribeSession ?? noSubscription, account?.getAuthorizedSession ?? noSession);
  const phase = useSyncExternalStore(overlay?.subscribe ?? noSubscription, overlay?.getSnapshot ?? idleOverlay);
  const approvedRegistration = useSyncExternalStore(overlay?.subscribe ?? noSubscription, overlay?.getApprovedRegistration ?? noSession);
  const cached = useSyncExternalStore(recent?.subscribe ?? noSubscription, () => Boolean(recent?.getSnapshot().hosts.length));
  const cachedBots = useSyncExternalStore(botCache?.subscribe ?? noSubscription, () => Boolean(botCache?.getSnapshot().bots.length));
  const connection = session && overlay
    ? platformStartupProgress(phase, cached || cachedBots || account?.getScope() != null, approvedRegistration !== null)
    : null;

  function publish(created: AppDependencies | AccessLaunch) {
    if (switching.current) return;
    if ("kind" in created) return setBoot(created);
    const client = created.platformAccount;
    setBoot(client ? { kind: "ready", deps: { ...created, openConnections }, account: client }
      : { kind: "failed", message: "平台配置或安全存储不可用，请核对安装包配置后重试" });
  }

  async function switchTo(id: AccessId) {
    if (!access || switching.current) return;
    if (access.current === id) return;
    switching.current = true;
    const close = personal.current?.close;
    try {
      await access.switchTo(id, close, () => {
        setShowConnections(false);
        setBoot({ kind: "switching" });
      });
      setBoot({ kind: "reload" });
    } catch (error) {
      if (error instanceof SwitchBlocked) {
        switching.current = false;
        throw error;
      }
      setBoot({ kind: "reload", failed: true });
    }
  }

  async function chooseManaged(selection: ManagedSelection) {
    try {
      publish(await createAppDependencies(selection));
    } catch (cause) {
      if (cause instanceof PlatformSetupError) throw cause;
      setBoot({ kind: "failed", message: describeError(cause) });
    }
  }

  useEffect(() => {
    let cancelled = false;
    createAppDependencies().then(created => {
      if (!cancelled) publish(created);
    }).catch((cause: unknown) => {
      if (!cancelled) setBoot({ kind: "failed", message: describeError(cause) });
    });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      {boot.kind === "failed" && <BootShell error={boot.message} onRetry={() => {
        setBoot({ kind: "loading" });
        setAttempt(value => value + 1);
      }} />}
      {boot.kind === "choose" && settingsLoaded ? <AccessScreen hasPreset={boot.hasPreset} hasManaged={boot.hasManaged}
        onManaged={chooseManaged} onResume={() => switchTo("managed")} personalScreen={PersonalScreen}
        onSelect={(keyRef, kind) => switchTo(`${kind}:${keyRef}`)} onLifecycle={onLifecycle} />
        : boot.kind === "ready" && settingsLoaded && <AccountGate deps={boot.deps} client={boot.account} />}
      {boot.kind === "switching" && <BootStage><Text style={{ color: colors.text }}>正在关闭原连接…</Text></BootStage>}
      {boot.kind === "reload" && <AccessReload failed={!!boot.failed} />}
      {boot.kind === "personal" && settingsLoaded && (boot.unavailable ? <BootShell
        error="无法验证已选择的设备。请打开连接与设备，选择其他连接或返回接入方式选择页。" onRetry={openConnections} action="连接与设备" />
        : <PersonalScreen kind={boot.personalKind} initialKeyRef={boot.keyRef} onBack={openConnections} onLifecycle={onLifecycle}
          onRemoved={async keyRef => {
            if (keyRef !== boot.keyRef || boot.access.current !== `${boot.personalKind}:${keyRef}`) throw new SwitchBlocked();
            await switchTo(null);
          }} />)}
      {access && showConnections && <Connections access={access} personal={personal.current}
        onCancel={() => setShowConnections(false)} onSwitch={switchTo} />}
      <BootSplash key={attempt} failed={boot.kind === "failed"} initializing={boot.kind === "loading"} connection={connection} />
    </View>
  );
}

function BootShell({ error, onRetry, action }: { error: string; onRetry: () => void; action?: string }) {
  const { resolvedScheme } = useTheme();
  const colors = CODEX_COLORS[resolvedScheme];
  return (
    <BootStage>
      <Text style={{ color: colors.text, fontSize: 18, fontWeight: "600" }}>{APP_NAME}</Text>
      <Text style={{ color: "#f87171", fontSize: 15, textAlign: "center" }}>初始化失败：{error}</Text>
      <Text
        accessibilityRole="button"
        accessibilityLabel={action ?? "重试初始化"}
        onPress={onRetry}
        style={{
          color: "#000000",
          backgroundColor: CODEX_COLORS.dark.accent,
          paddingHorizontal: 20,
          paddingVertical: 12,
          borderRadius: 999,
          fontSize: 16,
          overflow: "hidden",
        }}
      >
        {action ?? "重试"}
      </Text>
    </BootStage>
  );
}

function AccountGate({ deps, client }: { deps: AppDependencies; client: PlatformAccountClient }) {
  const session = useSyncExternalStore(client.subscribeSession, client.getAuthorizedSession);
  const [, recheck] = useState(0);
  const expiresAt = session?.absoluteExpiresAt;
  useEffect(() => {
    // Android may suspend timers. Re-evaluate immediately on foreground as well as at expiry.
    const wake = () => recheck(value => value + 1);
    const subscription = AppState.addEventListener("change", state => { if (state === "active") wake(); });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      if (expiresAt === undefined) return;
      const remaining = expiresAt - Date.now();
      if (remaining <= 0) wake();
      else timer = setTimeout(check, Math.min(remaining, 2_147_483_647));
    };
    check();
    return () => { subscription.remove(); clearTimeout(timer); };
  }, [expiresAt]);
  if (!session) return <PlatformLoginScreen client={client} openConnections={deps.openConnections} />;
  return <ManagedSession key={session.loginSessionId} deps={deps} client={client} />;
}

function ManagedSession({ deps, client }: { deps: AppDependencies; client: PlatformAccountClient }) {
  const overlay = deps.platformOverlay;
  useEffect(() => {
    overlay?.setForeground(AppState.currentState === "active");
    const subscription = AppState.addEventListener("change", next => overlay?.setForeground(next === "active"));
    return () => { subscription.remove(); overlay?.setForeground(false); };
  }, [overlay]);
  if (!overlay) return <BootStage><Text>托管网络组件不可用，请更新安装包</Text></BootStage>;
  return <PlatformAdmission client={client} overlay={overlay} recent={deps.platformRecent} botCache={deps.botCache} openConnections={deps.openConnections}>
    <AuthorizedShell deps={deps} />
  </PlatformAdmission>;
}

function AuthorizedShell({ deps }: { deps: AppDependencies }) {
  const store = useMemo(() => createAppStore(deps), [deps]);
  useEffect(() => {
    const foreground = (active: boolean) => {
      store.getState().setForeground(active);
      deps.platformComputers?.setForeground(active);
      deps.platformBusiness?.setForeground(active);
      deps.platformBackground?.setForeground(active);
      deps.platformPush?.setForeground(active);
      deps.botStore?.setForeground(active);
    };
    foreground(AppState.currentState === "active");
    const subscription = AppState.addEventListener("change", next => foreground(next === "active"));
    return () => {
      subscription.remove();
      foreground(false);
      deps.platformBusiness?.disconnect();
      deps.botStore?.closeBot();
    };
  }, [store, deps]);
  return <AppStoreProvider store={store}>
    <AppNavigator />
  </AppStoreProvider>;
}

interface ErrorBoundaryState {
  message: string | null;
}

class ErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { message: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { message: error instanceof Error ? error.message : String(error) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.log("[ui] render error: " + describeError(error) + " " + info.componentStack?.slice(0, 500));
  }

  render(): ReactNode {
    if (this.state.message === null) return this.props.children;
    return (
      <View onLayout={hideNativeSplash} style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: BOOT_BG, padding: 24, gap: 12 }}>
        <Text style={{ color: BOOT_TEXT, fontSize: 18, fontWeight: "600" }}>界面渲染出错</Text>
        <Text style={{ color: "#a1a1aa", fontSize: 14, textAlign: "center" }}>{this.state.message}</Text>
        <Text
          accessibilityRole="button"
          accessibilityLabel="重启界面"
          onPress={() => this.setState({ message: null })}
          style={{
            color: "#000000",
            backgroundColor: CODEX_COLORS.dark.accent,
            paddingHorizontal: 20,
            paddingVertical: 12,
            borderRadius: 999,
            fontSize: 16,
            overflow: "hidden",
          }}
        >
          重试
        </Text>
      </View>
    );
  }
}
