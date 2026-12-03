import { Component, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ErrorInfo, type ReactNode } from "react";
import { AccessibilityInfo, Animated, AppState, Easing, Platform, StyleSheet, Text, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import * as SplashScreen from "expo-splash-screen";

import { createAppDependencies } from "./src/bootstrap.ts";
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
  const { resolvedScheme, settingsLoaded } = useTheme();
  const colors = CODEX_COLORS[resolvedScheme];
  const fade = useRef(new Animated.Value(1)).current;
  const [laidOut, setLaidOut] = useState(false);
  const [minimumElapsed, setMinimumElapsed] = useState(false);
  const [connectionTimedOut, setConnectionTimedOut] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [removed, setRemoved] = useState(false);
  const [reduceMotion, setReduceMotion] = useState<boolean | null>(null);
  const visible = laidOut && settingsLoaded;
  const waitingForConnection = connection !== null && !connectionTimedOut;

  const handleLayout = useCallback(() => {
    setLaidOut(true);
  }, []);

  useEffect(() => {
    if (visible || (laidOut && failed)) hideNativeSplash();
  }, [visible, laidOut, failed]);

  useEffect(() => {
    if (removed) return;
    let active = true;
    let changed = false;
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", (enabled) => {
      changed = true;
      if (active) setReduceMotion(enabled);
    });
    const setInitialMotion = (enabled: boolean) => {
      if (active && !changed) setReduceMotion(enabled);
    };
    void AccessibilityInfo.isReduceMotionEnabled().then(setInitialMotion, () => setInitialMotion(true));
    return () => {
      active = false;
      subscription.remove();
    };
  }, [removed]);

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
    if (laidOut && (failed || (visible && (minimumElapsed || reduceMotion === true) && !initializing && !waitingForConnection))) {
      setDismissed(true);
    }
  }, [laidOut, visible, failed, minimumElapsed, reduceMotion, initializing, waitingForConnection]);

  useEffect(() => {
    if (!dismissed || removed) return;
    if (reduceMotion !== false || failed) {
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
  }, [dismissed, failed, reduceMotion, removed, fade]);

  if (removed) return null;
  const status = waitingForConnection ? connection : initializing && minimumElapsed ? "正在启动 Cetus…" : null;
  return (
    <Animated.View
      onLayout={handleLayout}
      pointerEvents={dismissed ? "none" : "auto"}
      style={[StyleSheet.absoluteFill, { backgroundColor: colors.bg, opacity: fade }]}
    >
      {visible && reduceMotion !== null && <SplashAnimation scheme={resolvedScheme} still={reduceMotion} />}
      {visible && status !== null && !dismissed && (
        <Text accessibilityLiveRegion="polite" style={{ position: "absolute", top: "50%", marginTop: 60,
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

function BootApp() {
  const { resolvedScheme, settingsLoaded } = useTheme();
  const colors = CODEX_COLORS[resolvedScheme];
  const [deps, setDeps] = useState<AppDependencies | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [storeBootFailed, setStoreBootFailed] = useState(false);
  const account = deps?.platformAccount;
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

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setDeps(null);
    setStoreBootFailed(false);
    createAppDependencies()
      .then((created) => {
        if (!cancelled) setDeps(created);
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(describeError(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      {deps === null ? (
        error !== null && <BootShell error={error} onRetry={() => {
          setError(null);
          setAttempt((value) => value + 1);
        }} />
      ) : settingsLoaded ? (
        deps.platformAccount ? <AccountGate deps={deps} client={deps.platformAccount} onBootError={setStoreBootFailed} />
          : <BootShell error="平台配置或安全存储不可用，请核对安装包配置后重试" onRetry={() => setAttempt(value => value + 1)} />
      ) : null}
      <BootSplash key={attempt} failed={error !== null || storeBootFailed || (deps !== null && !account)}
        initializing={deps === null} connection={connection} />
    </View>
  );
}

function BootShell({ error, onRetry }: { error: string; onRetry: () => void }) {
  const { resolvedScheme } = useTheme();
  const colors = CODEX_COLORS[resolvedScheme];
  return (
    <BootStage>
      <Text style={{ color: colors.text, fontSize: 18, fontWeight: "600" }}>{APP_NAME}</Text>
      <Text style={{ color: "#f87171", fontSize: 15, textAlign: "center" }}>初始化失败：{error}</Text>
      <Text
        accessibilityRole="button"
        accessibilityLabel="重试初始化"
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
        重试
      </Text>
    </BootStage>
  );
}

function AccountGate({ deps, client, onBootError }: { deps: AppDependencies; client: PlatformAccountClient; onBootError: (failed: boolean) => void }) {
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
  if (!session) return <PlatformLoginScreen client={client} />;
  return <ManagedSession key={session.loginSessionId} deps={deps} client={client} onBootError={onBootError} />;
}

function ManagedSession({ deps, client, onBootError }: { deps: AppDependencies; client: PlatformAccountClient; onBootError: (failed: boolean) => void }) {
  const overlay = deps.platformOverlay;
  useEffect(() => {
    overlay?.setForeground(AppState.currentState === "active");
    const subscription = AppState.addEventListener("change", next => overlay?.setForeground(next === "active"));
    return () => { subscription.remove(); overlay?.setForeground(false); };
  }, [overlay]);
  if (!overlay) return <BootStage><Text>托管网络组件不可用，请更新安装包</Text></BootStage>;
  return <PlatformAdmission client={client} overlay={overlay} recent={deps.platformRecent} botCache={deps.botCache}>
    <AuthorizedShell deps={deps} onBootError={onBootError} />
  </PlatformAdmission>;
}

function AuthorizedShell({ deps, onBootError }: { deps: AppDependencies; onBootError: (failed: boolean) => void }) {
  const store = useMemo(() => createAppStore(deps), [deps]);
  useEffect(() => {
    const sync = () => onBootError(store.getState().bootError !== undefined);
    sync();
    const unsubscribe = store.subscribe(sync);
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
      unsubscribe();
      subscription.remove();
      foreground(false);
      deps.platformBusiness?.disconnect();
      deps.botStore?.closeBot();
    };
  }, [store, deps, onBootError]);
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