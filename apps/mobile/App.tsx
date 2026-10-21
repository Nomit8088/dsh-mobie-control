/**
 * App entry (P2 UI owner scope).
 *
 * Responsibilities:
 * - load the real dependency container from the Lead-owned `src/bootstrap.ts`
 *   (`createAppDependencies()`), showing a loading/error shell until ready;
 * - install providers: safe-area, theme (dark mode / font size / simplified
 *   shadows, persisted through the injected settings store), zustand app store;
 * - forward AppState foreground/background to the injected AppClient
 *   (`setForeground`) as required by docs/native-mobile-remote-design.md §5.3;
 * - handle `dshmobile://selftest?...` deep links (RN Linking, no extra
 *   dependency) and show the acceptance self-test results in Settings.
 *   Normal `dshmobile://pair/v1?...` QR links never trigger the self test.
 */
import { Component, useEffect, useMemo, useState, type ErrorInfo, type ReactNode } from "react";
import { ActivityIndicator, Alert, AppState, Linking, Text, View } from "react-native";
import { StatusBar } from "expo-status-bar";

import { createAppDependencies } from "./src/bootstrap.ts";
import { parseSelfTestDeepLink } from "./src/selftest.ts";
import type { AppDependencies, SelfTestOptions } from "./src/store/deps.ts";
import { describeError } from "./src/store/logic.ts";
import { AppStoreProvider, useAppStore, useAppStoreApi } from "./src/store/AppStoreProvider.tsx";
import { createAppStore, type AppStoreApi } from "./src/store/store.ts";
import { AppNavigator } from "./src/screens/AppNavigator.tsx";
import { ThemeProvider, useTheme } from "./src/theme/ThemeProvider.tsx";
import { CODEX_COLORS } from "./src/ui/codex/palette.ts";

const BOOT_BG = CODEX_COLORS.dark.bg;
const BOOT_TEXT = CODEX_COLORS.dark.text;

export default function App() {
  const [deps, setDeps] = useState<AppDependencies | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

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

  if (deps === null) {
    return <BootShell error={error} onRetry={() => setAttempt((value) => value + 1)} />;
  }
  return (
    <ErrorBoundary>
      {/* P2: react-native-safe-area-context was removed because the Windows
          260-char build path limit breaks its C++ codegen objects. Top insets
          are approximated with StatusBar.currentHeight; real safe-area insets
          are a P2+ follow-up. ⏳ */}
      <View style={{ flex: 1 }}>
        <ThemeProvider settingsStore={deps.settingsStore}>
          <AppShell deps={deps} />
        </ThemeProvider>
      </View>
    </ErrorBoundary>
  );
}

function BootShell({ error, onRetry }: { error: string | null; onRetry: () => void }) {
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: BOOT_BG, padding: 24, gap: 16 }}>
      <Text style={{ color: BOOT_TEXT, fontSize: 18, fontWeight: "600" }}>DSH Mobile</Text>
      {error === null ? (
        <>
          <ActivityIndicator color="#ffffff" />
          <Text style={{ color: "#a1a1aa", fontSize: 14 }}>正在初始化安全存储与设备身份…</Text>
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
    </View>
  );
}

function AppShell({ deps }: { deps: AppDependencies }) {
  const store = useMemo(() => createAppStore(deps), [deps]);
  useEffect(() => {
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
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: BOOT_BG, padding: 24, gap: 12 }}>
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