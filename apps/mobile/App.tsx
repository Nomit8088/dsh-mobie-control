/**
 * App entry (P2 UI owner scope).
 *
 * Responsibilities:
 * - load the real dependency container from the Lead-owned `src/bootstrap.ts`
 *   (`createAppDependencies()`), showing a loading/error shell until ready;
 * - install providers: safe-area, theme (dark mode / font size / simplified
 *   shadows, persisted through the injected settings store), zustand app store;
 * - forward AppState foreground/background to the injected AppClient
 *   (`setForeground`) as required by docs/archive/design/native-mobile-remote-design.md §5.3;
 * - handle `dshmobile://selftest?...` deep links (RN Linking, no extra
 *   dependency) and show the acceptance self-test results in Settings.
 *   Normal `dshmobile://pair/v1?...` QR links never trigger the self test.
 */
import { Component, useCallback, useEffect, useMemo, useRef, useState, type ErrorInfo, type ReactNode } from "react";
import { AccessibilityInfo, ActivityIndicator, Alert, Animated, AppState, Easing, Linking, StyleSheet, Text, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import * as SplashScreen from "expo-splash-screen";

import { createAppDependencies } from "./src/bootstrap.ts";
import { parseSelfTestDeepLink } from "./src/selftest.ts";
import type { AppDependencies, SelfTestOptions } from "./src/store/deps.ts";
import { describeError } from "./src/store/logic.ts";
import { AppStoreProvider, useAppStore, useAppStoreApi } from "./src/store/AppStoreProvider.tsx";
import { createAppStore, type AppStoreApi } from "./src/store/store.ts";
import { AppNavigator } from "./src/screens/AppNavigator.tsx";
import { ThemeProvider, useTheme } from "./src/theme/ThemeProvider.tsx";
import { SplashAnimation } from "./src/ui/brand/SplashAnimation.tsx";
import { SPLASH_MIN_VISIBLE_MS } from "./src/ui/brand/splash-timeline.ts";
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

/**
 * One bounded playback per boot attempt. App readiness never hides the native
 * splash or restarts this component: the JS stage must actually be visible while
 * its timeline runs. Slow initialization reveals the loading shell afterwards;
 * startup errors bypass the minimum so the retry controls remain reachable.
 */
function BootSplash({ failed }: { failed: boolean }) {
  const { resolvedScheme, settingsLoaded } = useTheme();
  const colors = CODEX_COLORS[resolvedScheme];
  const fade = useRef(new Animated.Value(1)).current;
  const [laidOut, setLaidOut] = useState(false);
  const [minimumElapsed, setMinimumElapsed] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [removed, setRemoved] = useState(false);
  // Start conservatively until the system preference arrives.
  const [reduceMotion, setReduceMotion] = useState(true);

  const handleLayout = useCallback(() => {
    setLaidOut(true);
  }, []);

  useEffect(() => {
    if (laidOut && (settingsLoaded || failed)) hideNativeSplash();
  }, [laidOut, settingsLoaded, failed]);

  useEffect(() => {
    if (removed) return;
    let active = true;
    let changed = false;
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", (enabled) => {
      changed = true;
      if (active) setReduceMotion(enabled);
    });
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (active && !changed) setReduceMotion(enabled);
    }).catch(() => undefined);
    return () => {
      active = false;
      subscription.remove();
    };
  }, [removed]);

  useEffect(() => {
    if (!laidOut || !settingsLoaded || removed) return;
    const timer = setTimeout(() => setMinimumElapsed(true), SPLASH_MIN_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [laidOut, settingsLoaded, removed]);

  useEffect(() => {
    if (!laidOut || (!failed && !minimumElapsed) || removed) return;
    setDismissed(true);
    if (reduceMotion || failed) {
      setRemoved(true);
      return;
    }
    const exit = Animated.timing(fade, {
      toValue: 0,
      duration: 260,
      easing: Easing.out(Easing.quad),
      useNativeDriver: true,
    });
    exit.start(({ finished }) => {
      if (finished) setRemoved(true);
    });
    return () => exit.stop();
  }, [laidOut, failed, minimumElapsed, reduceMotion, removed, fade]);

  if (removed) return null;
  return (
    <Animated.View
      onLayout={handleLayout}
      pointerEvents={dismissed ? "none" : "auto"}
      style={[StyleSheet.absoluteFill, { backgroundColor: colors.bg, opacity: fade }]}
    >
      <StatusBar style={resolvedScheme === "dark" ? "light" : "dark"} />
      <SplashAnimation scheme={resolvedScheme} still={reduceMotion || !laidOut || !settingsLoaded} />
    </Animated.View>
  );
}

/** Loading and retry UI revealed when the bounded startup overlay exits. */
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
        <BootApp />
      </ThemeProvider>
    </ErrorBoundary>
  );
}

function BootApp() {
  const { resolvedScheme, settingsLoaded } = useTheme();
  const colors = CODEX_COLORS[resolvedScheme];
  const [deps, setDeps] = useState<AppDependencies | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [storeBootFailed, setStoreBootFailed] = useState(false);

  const store = useMemo(() => (deps === null ? null : createAppStore(deps)), [deps]);

  useEffect(() => {
    if (store === null) {
      setStoreBootFailed(false);
      return;
    }
    const sync = (): void => setStoreBootFailed(store.getState().bootError !== undefined);
    sync();
    return store.subscribe(sync);
  }, [store]);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setDeps(null);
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
        <BootShell error={error} onRetry={() => {
          setError(null);
          setAttempt((value) => value + 1);
        }} />
      ) : settingsLoaded ? (
        <AppShell store={store!} />
      ) : null}
      <BootSplash key={attempt} failed={error !== null || storeBootFailed} />
    </View>
  );
}

function BootShell({ error, onRetry }: { error: string | null; onRetry: () => void }) {
  const { resolvedScheme } = useTheme();
  const colors = CODEX_COLORS[resolvedScheme];
  return (
    <BootStage>
      <Text style={{ color: colors.text, fontSize: 18, fontWeight: "600" }}>{APP_NAME}</Text>
      {error === null ? (
        <>
          <ActivityIndicator color={colors.text} />
          <Text style={{ color: colors.textSecondary, fontSize: 14 }}>正在初始化安全存储与设备身份…</Text>
        </>
      ) : (
        <>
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
        </>
      )}
    </BootStage>
  );
}

function AppShell({ store }: { store: AppStoreApi }) {
  useEffect(() => {
    store.getState().setForeground(AppState.currentState === "active");
    const subscription = AppState.addEventListener("change", (next) => {
      store.getState().setForeground(next === "active");
    });
    return () => subscription.remove();
  }, [store]);
  return (
    <AppStoreProvider store={store}>
      <ThemedShell store={store} />
    </AppStoreProvider>
  );
}

function ThemedShell({ store }: { store: AppStoreApi }) {
  const { resolvedScheme } = useTheme();
  return (
    <>
      <StatusBar style={resolvedScheme === "dark" ? "light" : "dark"} />
      <DeepLinkSelfTest store={store} />
      <AppNavigator />
    </>
  );
}

/**
 * Build-time gate for the deep-link self test.
 *
 * The self test drives a REAL acceptance run against the paired host (creates a
 * session, sends a message, disconnects). That must never be reachable from a
 * release build: any app on the device — or any web page — can fire a custom
 * scheme intent without holding a permission. Development builds keep it for
 * the e2e/emulator flows.
 */
const SELFTEST_DEEPLINK_ENABLED = typeof __DEV__ !== "undefined" && __DEV__ === true;

/**
 * Deep-link self test: `dshmobile://selftest?mode=basic&marker=...`
 * (selftest.ts parses and validates the payload; a `cfg` carrying a pairing URI
 * is rejected there). Cold start URLs are queued until the store finished
 * loading host data.
 *
 * Two gates protect the run: the build flag above, and an explicit local
 * confirmation below (a link must never send text or pair on its own).
 */
function DeepLinkSelfTest({ store }: { store: AppStoreApi }) {
  const ready = useAppStore((state) => state.ready);
  const [queued, setQueued] = useState<SelfTestOptions | null>(null);

  useEffect(() => {
    let cancelled = false;
    const handle = (url: string | null | undefined): void => {
      if (url === null || url === undefined) return;
      if (url.startsWith("dshmobile://pair/v1")) {
        void store.getState().scanPairingPayload(url);
        store.getState().navigate({ name: "pair", mode: "scan" });
        return;
      }
      if (!SELFTEST_DEEPLINK_ENABLED) return;
      const options = parseSelfTestDeepLink(url);
      if (options === null) return;
      console.log(`[selftest] deeplink mode=${options.mode ?? "basic"}`);
      // Local authorization: the operator must confirm before anything is sent.
      Alert.alert(
        "执行自检测试？",
        "自检会在已配对电脑上创建会话并发送一条测试消息，结束时断开连接。仅在你本人发起时继续。",
        [
          { text: "取消", style: "cancel" },
          { text: "开始自检", style: "destructive", onPress: () => setQueued(options) },
        ],
      );
    };
    void Linking.getInitialURL()
      .then((url) => {
        if (!cancelled) handle(url);
      })
      .catch(() => undefined);
    const subscription = Linking.addEventListener("url", (event) => handle(event.url));
    return () => {
      cancelled = true;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    if (!ready || queued === null) return;
    const options = queued;
    setQueued(null);
    void store.getState().runSelftestSuite(options);
  }, [ready, queued, store]);

  return null;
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