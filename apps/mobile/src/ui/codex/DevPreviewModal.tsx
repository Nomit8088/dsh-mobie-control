import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, BackHandler, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { WebView, type WebViewNavigation } from "react-native-webview";

import {
  captureNativeDevPreviewScreenshot,
  getNativeDevPreviewSupport,
  stopNativeDevPreview,
  type NativeDevPreviewScreenshotResult,
} from "../../dev-preview/native.ts";
import { extractPreviewDisplayPath, isAllowedDevPreviewNavigation } from "../../dev-preview/policy.ts";
import type { PlatformBusinessStore } from "../../store/platform-business.ts";
import { screenEdges, useScreenInsets } from "../hooks/useScreenInsets.ts";
import { useModalOrientation } from "../hooks/useScreenOrientation.ts";
import { ChevronLeftIcon, ChevronRightIcon, CloseIcon, MonitorIcon, PhoneIcon, RefreshIcon } from "./icons.tsx";
import { BusyIndicator } from "./Motion.tsx";
import { ActionButton, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export interface ActiveDevPreviewSession {
  previewId: string;
  port: number;
  initialPath: string;
  renewAfterMs: number;
  localSessionId: string;
  localOrigin: string;
  bootstrapUrl: string;
}

export interface DevPreviewModalProps {
  session: ActiveDevPreviewSession;
  business: PlatformBusinessStore;
  canAttachScreenshot: boolean;
  onClose: () => void;
  onScreenshotCaptured: (
    captured: NativeDevPreviewScreenshotResult,
    context: { port: number; path: string },
  ) => Promise<void> | void;
}

const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

const DESKTOP_VIEWPORT_SCRIPT = `
(function() {
  var meta = document.querySelector('meta[name="viewport"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'viewport';
    document.head && document.head.appendChild(meta);
  }
  if (meta) meta.setAttribute('content', 'width=1280, initial-scale=0.5, user-scalable=yes');
})();
true;
`;

export function DevPreviewModal({
  session,
  business,
  canAttachScreenshot,
  onClose,
  onScreenshotCaptured,
}: DevPreviewModalProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const orientation = useModalOrientation(true);
  const narrow = useWindowDimensions().width - insets.left - insets.right < 460;
  const [support] = useState(() => getNativeDevPreviewSupport());
  const webViewRef = useRef<{ goBack(): void; goForward(): void; reload(): void } | null>(null);
  const closedRef = useRef(false);
  const [displayPath, setDisplayPath] = useState(session.initialPath);
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);
  const [loading, setLoading] = useState(true);
  const [desktopMode, setDesktopMode] = useState(false);
  const ViewportIcon = desktopMode ? PhoneIcon : MonitorIcon;
  const [capturing, setCapturing] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [webViewKey, setWebViewKey] = useState(0);

  const teardown = useCallback(() => {
    if (closedRef.current) return;
    closedRef.current = true;
    void stopNativeDevPreview(session.localSessionId);
    void business.closeDevPreview(session.previewId).catch(() => undefined);
  }, [business, session.localSessionId, session.previewId]);

  const handleClose = useCallback(() => {
    teardown();
    onClose();
  }, [onClose, teardown]);

  // Destroy local loopback proxy & Bridge preview token on unmount.
  useEffect(() => () => teardown(), [teardown]);

  // Hardware back button closes or navigates back inside WebView.
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (canGoBack && webViewRef.current) {
        webViewRef.current.goBack();
        return true;
      }
      handleClose();
      return true;
    });
    return () => sub.remove();
  }, [canGoBack, handleClose]);

  // Renew preview session TTL periodically while foregrounded.
  useEffect(() => {
    const intervalMs = Math.max(30_000, Math.min(session.renewAfterMs, 5 * 60_000));
    const timer = setInterval(() => {
      if (closedRef.current || AppState.currentState !== "active") return;
      void business.renewDevPreview(session.previewId).catch(() => {
        if (!closedRef.current) {
          setBanner("预览会话已过期或连接已断开，请关闭后重新打开");
        }
      });
    }, intervalMs);
    return () => clearInterval(timer);
  }, [business, session.previewId, session.renewAfterMs]);

  const onShouldStartLoad = useCallback(
    (request: { url: string }) => {
      const allowed = isAllowedDevPreviewNavigation(request.url, session.localOrigin);
      if (!allowed) {
        setBanner("已拦截非当前预览域的外部/本地文件跳转");
      }
      return allowed;
    },
    [session.localOrigin],
  );

  const onNavigationStateChange = useCallback(
    (nav: WebViewNavigation) => {
      setCanGoBack(nav.canGoBack);
      setCanGoForward(nav.canGoForward);
      if (nav.url && isAllowedDevPreviewNavigation(nav.url, session.localOrigin)) {
        setDisplayPath(extractPreviewDisplayPath(nav.url, session.localOrigin));
      }
    },
    [session.localOrigin],
  );

  const toggleViewport = () => {
    setDesktopMode((prev) => !prev);
    setLoadError(null);
    setBanner(null);
    setWebViewKey((k) => k + 1);
  };

  const handleCapture = async () => {
    if (capturing) return;
    if (!canAttachScreenshot) {
      setBanner("当前会话暂不支持图片附件或只读状态");
      return;
    }
    if (!support.screenshotSupported) {
      setBanner("当前安装包不支持自动截屏，请使用系统截屏后从相册添加");
      return;
    }
    setCapturing(true);
    setBanner(null);
    try {
      const shot = await captureNativeDevPreviewScreenshot();
      await onScreenshotCaptured(shot, { port: session.port, path: displayPath });
      teardown();
      onClose();
    } catch (error) {
      const detail = error instanceof Error ? error.message : "截屏失败";
      setBanner(`${detail}，也可使用系统截屏后从相册添加`);
    } finally {
      setCapturing(false);
    }
  };

  return (
    <View
      style={[
        StyleSheet.absoluteFill,
        {
          zIndex: 100,
          elevation: 100,
          backgroundColor: colors.bg,
          ...screenEdges(insets),
        },
      ]}
    >
      {/* Top navigation bar */}
      <View
        style={{
          minHeight: 54,
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          paddingHorizontal: metrics.space.xs,
          paddingVertical: metrics.space.xs,
          gap: metrics.space.xs,
          backgroundColor: colors.bg,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: colors.border,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭预览"
          onPress={handleClose}
          style={({ pressed }) => ({
            width: 44,
            height: 44,
            borderRadius: 20,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: pressed ? colors.bgRow : "transparent",
          })}
        >
          <CloseIcon size={16} color={colors.text} />
        </Pressable>

        <View
          style={{
            flex: 1,
            minWidth: 0,
            paddingHorizontal: metrics.space.sm,
            paddingVertical: 6,
            borderRadius: metrics.radius.chip,
            backgroundColor: colors.bgRow,
            borderWidth: 1,
            borderColor: colors.hairline,
          }}
        >
          <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.text, weight: "600" })}>
            {`localhost:${session.port}${displayPath}`}
          </Text>
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="后退"
          accessibilityState={{ disabled: !canGoBack }}
          disabled={!canGoBack}
          onPress={() => webViewRef.current?.goBack()}
          style={({ pressed }) => ({
            width: 44,
            height: 44,
            borderRadius: 8,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: pressed ? colors.bgRow : "transparent",
            opacity: canGoBack ? 1 : 0.35,
          })}
        >
          <ChevronLeftIcon size={16} color={colors.text} />
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="前进"
          accessibilityState={{ disabled: !canGoForward }}
          disabled={!canGoForward}
          onPress={() => webViewRef.current?.goForward()}
          style={({ pressed }) => ({
            width: 44,
            height: 44,
            borderRadius: 8,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: pressed ? colors.bgRow : "transparent",
            opacity: canGoForward ? 1 : 0.35,
          })}
        >
          <ChevronRightIcon size={16} color={colors.text} />
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="刷新页面"
          onPress={() => {
            setLoadError(null);
            setBanner(null);
            webViewRef.current?.reload();
          }}
          style={({ pressed }) => ({
            width: 44,
            height: 44,
            borderRadius: 8,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: pressed ? colors.bgRow : "transparent",
          })}
        >
          <RefreshIcon size={16} color={colors.text} />
        </Pressable>

        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: metrics.space.xs,
          ...(narrow && { width: "100%" }) }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={desktopMode ? "切换为手机视口" : "切换为桌面视口"}
          onPress={toggleViewport}
          style={({ pressed }) => ({
            minHeight: 44,
            minWidth: 44,
            flexDirection: "row",
            gap: 5,
            paddingHorizontal: metrics.space.sm,
            borderRadius: metrics.radius.chip,
            borderWidth: 1,
            borderColor: desktopMode ? colors.borderStrong : colors.border,
            backgroundColor: pressed ? colors.bgRow : desktopMode ? colors.bgPill : colors.bgPillIdle,
            alignItems: "center",
            justifyContent: "center",
          })}
        >
          <ViewportIcon size={17} color={colors.text} />
          {narrow && <Text style={text(fonts.micro, { color: colors.text, weight: "600" })}>
            {desktopMode ? "切换为手机视口" : "切换为桌面视口"}
          </Text>}
        </Pressable>

        {orientation.supported ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={orientation.isLandscape ? "切换为竖屏" : "切换为横屏"}
            onPress={orientation.toggleLandscape}
            style={({ pressed }) => ({
              minHeight: 44,
              minWidth: 44,
              paddingHorizontal: metrics.space.sm,
              borderRadius: metrics.radius.chip,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: pressed ? colors.bgRow : colors.bgPillIdle,
              alignItems: "center",
              justifyContent: "center",
            })}
          >
            <Text style={text(fonts.micro, { color: colors.text, weight: "600" })}>
              {orientation.isLandscape ? "竖屏" : "横屏"}
            </Text>
          </Pressable>
        ) : null}
        </View>
      </View>

      {banner ? (
        <View
          style={{
            paddingHorizontal: metrics.space.md,
            paddingVertical: metrics.space.xs,
            backgroundColor: colors.bgRow,
            borderBottomWidth: 1,
            borderBottomColor: colors.hairline,
          }}
        >
          <Text accessibilityLiveRegion="polite" style={text(fonts.tiny, { color: colors.warn })}>
            {banner}
          </Text>
        </View>
      ) : null}

      {/* Main WebView viewport */}
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <WebView
          key={webViewKey}
          ref={(node) => {
            webViewRef.current = node;
          }}
          source={{
            uri: webViewKey === 0 ? session.bootstrapUrl : `${session.localOrigin}${displayPath}`,
          }}
          style={{ flex: 1, backgroundColor: colors.bg }}
          originWhitelist={[session.localOrigin]}
          javaScriptEnabled
          domStorageEnabled
          allowFileAccess={false}
          allowFileAccessFromFileURLs={false}
          allowUniversalAccessFromFileURLs={false}
          thirdPartyCookiesEnabled={false}
          mixedContentMode="never"
          setSupportMultipleWindows={false}
          {...(desktopMode ? { userAgent: DESKTOP_USER_AGENT, injectedJavaScript: DESKTOP_VIEWPORT_SCRIPT } : {})}
          onShouldStartLoadWithRequest={onShouldStartLoad}
          onNavigationStateChange={onNavigationStateChange}
          onLoadStart={() => {
            setLoading(true);
            setLoadError(null);
          }}
          onLoadEnd={() => setLoading(false)}
          onError={(event: { nativeEvent: { description?: string } }) => {
            setLoading(false);
            setLoadError(event.nativeEvent.description || "页面加载失败，请确认宿主机服务仍在运行");
          }}
        />

        {loading ? (
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              top: metrics.space.sm,
              right: metrics.space.sm,
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderRadius: 14,
              backgroundColor: colors.bgHeader,
              borderWidth: 1,
              borderColor: colors.border,
            }}
          >
            <BusyIndicator size="small" color={colors.text} />
            <Text accessibilityLiveRegion="polite" style={text(fonts.micro, { color: colors.textSecondary })}>加载中</Text>
          </View>
        ) : null}

        {loadError ? (
          <View
            style={{
              position: "absolute",
              left: metrics.space.md,
              right: metrics.space.md,
              bottom: metrics.space.md,
              padding: metrics.space.md,
              borderRadius: 12,
              backgroundColor: colors.bgHeader,
              borderWidth: 1,
              borderColor: colors.border,
              gap: metrics.space.sm,
            }}
          >
            <Text style={text(fonts.small, { color: colors.warn })}>{loadError}</Text>
            <ActionButton
              label="重试加载"
              size="sm"
              onPress={() => {
                setLoadError(null);
                webViewRef.current?.reload();
              }}
            />
          </View>
        ) : null}
      </View>

      {/* Bottom toolbar: Screenshot-to-Chat */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: metrics.space.sm,
          paddingHorizontal: metrics.space.md,
          paddingTop: metrics.space.sm,
          paddingBottom: Math.max(insets.bottom, metrics.space.sm) + metrics.space.xs,
          backgroundColor: colors.bgHeader,
          borderTopWidth: 1,
          borderTopColor: colors.border,
        }}
      >
        <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textSecondary, flex: 1 })}>
          经 Tailnet + SPKI 加密直连宿主机回环服务
        </Text>
        <ActionButton
          label={capturing ? "截屏中…" : "截屏发给 Agent"}
          size="sm"
          variant="primary"
          disabled={capturing || !canAttachScreenshot}
          onPress={() => void handleCapture()}
        />
      </View>
    </View>
  );
}
