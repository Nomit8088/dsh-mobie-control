import { randomUUID } from "expo-crypto";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Animated, Easing, Modal, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { WebView } from "react-native-webview";

import { encodeBase64, shouldStartPreviewNavigation } from "../../preview/model.ts";
import { buildViewerDocument, parseViewerMessage, viewerNeedsResourceDiscovery, type ViewerResource } from "../../preview/viewer/document.ts";
import type { ViewerMode } from "../../preview/viewer/model.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { screenEdges, useScreenInsets } from "../hooks/useScreenInsets.ts";
import { useModalOrientation } from "../hooks/useScreenOrientation.ts";
import { ActionButton, Card, text } from "./Primitives.tsx";
import { FileTypeBadge } from "./FileTypeBadge.tsx";
import { CloseIcon, DownloadIcon } from "./icons.tsx";
import { formatByteSize } from "./session-progress.ts";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";
import { takePreviewSource } from "./preview-origin.ts";
import { BusyIndicator, motion } from "./Motion.tsx";
import { TopBarBackButton } from "./TopBar.tsx";

export interface PreviewFile {
  mode: ViewerMode | "download";
  name: string;
  bytes: Uint8Array;
  byteLength?: number | undefined;
  tempFileUri?: string | undefined;
  missingFonts?: readonly string[] | undefined;
}

function initialViewerState(file: PreviewFile, allowResources: boolean) {
  return {
    file,
    allowResources,
    resources: !allowResources && file.mode === "markdown" ? {} as Record<string, ViewerResource> : undefined,
    interactive: file.mode === "html" && allowResources,
  };
}

export function DeliverablePreview({ file, loadResources, fill = false, onSelect }: {
  file: PreviewFile;
  loadResources?: ((paths: string[]) => Promise<Record<string, ViewerResource>>) | undefined;
  onSelect?: ((text: string) => void) | undefined;
  fill?: boolean | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { resolvedScheme } = useTheme();
  const { height } = useWindowDimensions();
  const allowResources = loadResources !== undefined && (file.mode === "markdown" || file.mode === "html");
  const [viewer, setViewer] = useState(() => initialViewerState(file, allowResources));
  // Chat recreates file wrappers during save. Resource discovery still follows the original file scope.
  if (viewer.file.bytes !== file.bytes || viewer.file.name !== file.name || viewer.file.mode !== file.mode ||
    viewer.allowResources !== allowResources || (allowResources && viewer.file !== file)) {
    setViewer(initialViewerState(file, allowResources));
  }
  const { resources, interactive } = viewer;
  const [textOnly, setTextOnly] = useState(false);
  const nonce = useMemo(() => randomUUID(), [viewer.file, resources, interactive, resolvedScheme, textOnly]);
  const discovery = useRef<{ nonce: string; handled: boolean } | null>(null);
  useLayoutEffect(() => {
    // Scope native messages and async results to the currently mounted WebView.
    discovery.current = { nonce, handled: false };
    return () => { discovery.current = null; };
  }, [nonce]);
  const document = useMemo(() => {
    if (file.mode === "download") return { html: "", discovering: false, error: "此文件只能下载" };
    try {
      const textual = file.mode === "markdown" || file.mode === "html" || file.mode === "code";
      const input = {
        mode: file.mode, name: file.name, nonce, dark: resolvedScheme === "dark",
        ...(textual ? { content: new TextDecoder("utf-8", { fatal: true }).decode(file.bytes) } : { base64: encodeBase64(file.bytes) }),
        ...(resources !== undefined && (file.mode !== "html" || !textOnly) ? { resources } : {}),
        ...(file.mode === "html" ? { interactive: interactive && !textOnly, textOnly } : {}),
      };
      return { html: buildViewerDocument(input), discovering: viewerNeedsResourceDiscovery(input), error: null };
    } catch (error) {
      return { html: "", discovering: false, error: error instanceof Error ? error.message : "无法渲染此文件" };
    }
  }, [file.bytes, file.mode, file.name, nonce, interactive, resources, resolvedScheme, textOnly]);
  const source = useMemo(() => ({ html: document.html, baseUrl: "https://preview.invalid/" }), [document]);
  function updateResources(loaded: Record<string, ViewerResource>, keepInteractive: boolean) {
    setViewer(current => current === viewer ? { ...current, resources: loaded, interactive: keepInteractive } : current);
  }
  return <View style={{ ...(fill ? { flex: 1 } : { height: Math.min(480, height * 0.64) }), gap: metrics.space.xs }}>
    {onSelect && file.mode === "html" && <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <ActionButton size="sm" label={textOnly ? "返回网页" : "文字选段"} onPress={() => setTextOnly(!textOnly)} />
      {textOnly && <Text style={text(fonts.tiny, { flex: 1, color: colors.textSecondary })}>长按静态正文选择内容</Text>}
    </View>}
    {Boolean(file.missingFonts?.length) && <Text style={text(fonts.small, { color: colors.warn })}>
      缺少字体，排版可能不同 · {file.missingFonts?.join("、")}
    </Text>}
    {document.error ? <Text style={text(fonts.small, { color: colors.warn })}>{document.error}</Text> : <WebView
      key={nonce} source={source} style={{ flex: 1, backgroundColor: colors.bg }}
      originWhitelist={["*"]} javaScriptEnabled domStorageEnabled={false} allowFileAccess={false}
      allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false} sharedCookiesEnabled={false}
      thirdPartyCookiesEnabled={false} mixedContentMode="never" setSupportMultipleWindows={false}
      onShouldStartLoadWithRequest={shouldStartPreviewNavigation}
      {...(onSelect && !document.discovering && (file.mode !== "html" || textOnly) ? {
        menuItems: [{ key: "ask", label: "选段提问" }],
        onCustomMenuSelection: (event: { nativeEvent: { key: string; selectedText: string } }) => {
          if (discovery.current?.nonce === nonce && event.nativeEvent.key === "ask" && typeof event.nativeEvent.selectedText === "string") {
            onSelect(event.nativeEvent.selectedText);
          }
        },
      } : {})}
      {...(document.discovering && loadResources ? { onMessage: (event: { nativeEvent: { data: string } }) => {
        const request = discovery.current;
        if (request === null || request.nonce !== nonce || request.handled) return;
        const message = parseViewerMessage(event.nativeEvent.data, nonce);
        if (!message) return;
        request.handled = true;
        if (message.type === "error") { updateResources({}, false); return; }
        if (message.paths.length === 0) { updateResources({}, interactive); return; }
        void loadResources(message.paths).then(
          loaded => { if (discovery.current === request) updateResources(loaded, interactive); },
          () => { if (discovery.current === request) updateResources({}, false); },
        );
      } } : {})} />}
  </View>;
}

export interface DeliverablePreviewModalProps {
  visible: boolean;
  title: string;
  subtitle?: string | undefined;
  file?: PreviewFile | null | undefined;
  textPreview?: { name: string; text: string } | null | undefined;
  loading?: boolean | undefined;
  busy?: boolean | undefined;
  error?: { message: string; retry?: boolean; download?: boolean } | null | undefined;
  notice?: string | undefined;
  loadResources?: ((paths: string[]) => Promise<Record<string, ViewerResource>>) | undefined;
  onBack?: (() => void) | undefined;
  onClose: () => void;
  onRetry?: (() => void) | undefined;
  onSave?: { label: string; onPress: () => void } | undefined;
  onShare?: (() => void) | undefined;
  onDownloadOriginal?: (() => void) | undefined;
}

export function DeliverablePreviewModal({
  visible,
  title,
  subtitle,
  file,
  textPreview,
  loading = false,
  busy = false,
  error,
  notice,
  loadResources,
  onBack,
  onClose,
  onRetry,
  onSave,
  onShare,
  onDownloadOriginal,
}: DeliverablePreviewModalProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const orientation = useModalOrientation(visible);
  const showDownloadOriginal = Boolean(onDownloadOriginal && !error && file && file.mode !== "download");
  const imageNotice = file?.mode === "image" && notice;
  const showFooter = Boolean(notice && !imageNotice) || showDownloadOriginal;
  const { reduceMotion } = useTheme();
  const { width, height } = useWindowDimensions();
  const [source, setSource] = useState<ReturnType<typeof takePreviewSource>>();
  const progress = useRef(new Animated.Value(reduceMotion ? 1 : 0)).current;
  const closing = useRef(false);
  const closeAction = useRef(onBack ?? onClose);
  closeAction.current = onBack ?? onClose;
  useLayoutEffect(() => {
    closing.current = false;
    if (!visible) return;
    setSource(takePreviewSource());
    if (reduceMotion) { progress.setValue(1); return; }
    progress.setValue(0);
    Animated.timing(progress, { toValue: 1, duration: motion.page, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
    return () => progress.stopAnimation();
  }, [progress, visible, reduceMotion]);
  const dismiss = () => {
    if (closing.current) return;
    if (reduceMotion) { closeAction.current(); return; }
    closing.current = true;
    Animated.timing(progress, { toValue: 0, duration: motion.release, easing: Easing.in(Easing.cubic), useNativeDriver: true })
      .start(({ finished }) => { if (finished && closing.current) closeAction.current(); });
  };
  const from = (start: number, end: number) => progress.interpolate({ inputRange: [0, 1], outputRange: [start, end] });

  return (
    <Modal visible={visible} transparent animationType="none" statusBarTranslucent onRequestClose={dismiss}>
      <Animated.View style={{ flex: 1, backgroundColor: colors.bg, ...screenEdges(insets), opacity: progress,
        transform: [
          { translateX: from(source ? source.x + source.width / 2 - width / 2 : 0, 0) },
          { translateY: from(source ? source.y + source.height / 2 - height / 2 : 24, 0) },
          { scale: from(source ? Math.min(1, Math.max(0.22, source.width / width, source.height / height)) : 0.96, 1) },
        ] }}>
        <View
          style={{
            minHeight: 56,
            flexDirection: "row",
            alignItems: "center",
            paddingHorizontal: metrics.space.sm,
            paddingVertical: metrics.space.xs,
            gap: metrics.space.xs,
            backgroundColor: colors.bg,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: colors.border,
          }}
        >
          <TopBarBackButton close={!onBack} label={onBack ? "返回交付文件" : "关闭预览"} onPress={dismiss} />
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text accessibilityRole="header" numberOfLines={1} style={text(fonts.header, { color: colors.text, weight: "600" })}>
              {title}
            </Text>
            {imageNotice || subtitle ? (
              <Text accessibilityLiveRegion="polite" numberOfLines={1} style={text(fonts.micro, { color: colors.textSecondary })}>
                {imageNotice || subtitle}
              </Text>
            ) : null}
          </View>
          {orientation.supported ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={orientation.isLandscape ? "切换为竖屏" : "切换为横屏"}
              onPress={orientation.toggleLandscape}
              style={({ pressed }) => ({
                minHeight: 44,
                minWidth: 44,
                paddingHorizontal: metrics.space.sm + 2,
                borderRadius: metrics.radius.chip,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: pressed ? colors.bgRow : colors.bgPillIdle,
                alignItems: "center",
                justifyContent: "center",
              })}
            >
              <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>
                {orientation.isLandscape ? "竖屏" : "横屏"}
              </Text>
            </Pressable>
          ) : null}
          {onShare ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="分享"
              accessibilityState={{ disabled: busy }}
              disabled={busy}
              onPress={onShare}
              style={({ pressed }) => ({
                minHeight: 44,
                minWidth: 44,
                paddingHorizontal: metrics.space.md,
                borderRadius: metrics.radius.chip,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: pressed ? colors.bgRow : colors.bgPillIdle,
                alignItems: "center",
                justifyContent: "center",
                opacity: busy ? 0.45 : 1,
              })}
            >
              <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>分享</Text>
            </Pressable>
          ) : null}
          {onSave ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={onSave.label}
              accessibilityState={{ disabled: busy, busy }}
              disabled={busy}
              onPress={onSave.onPress}
              style={({ pressed }) => ({
                minHeight: 44,
                minWidth: 44,
                paddingHorizontal: metrics.space.sm,
                borderRadius: metrics.radius.chip,
                borderWidth: 1,
                borderColor: colors.borderStrong,
                backgroundColor: pressed ? colors.bgRow : colors.bgPill,
                alignItems: "center",
                justifyContent: "center",
                opacity: busy ? 0.45 : 1,
              })}
            >
              {busy ? <BusyIndicator size="small" color={colors.text} /> : file?.mode === "image" || (width < 420 && file?.mode !== "pdf")
                ? <DownloadIcon size={20} color={colors.text} />
                : <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>{onSave.label}</Text>}
            </Pressable>
          ) : null}
          {onBack ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭预览"
              onPress={onClose}
              style={({ pressed }) => ({
                width: 44,
                height: 44,
                borderRadius: 22,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: pressed ? colors.bgRow : "transparent",
              })}
            >
              <CloseIcon size={16} color={colors.textSecondary} />
            </Pressable>
          ) : null}
        </View>
        <View style={{ flex: 1, paddingHorizontal: metrics.space.md, paddingTop: metrics.space.sm, paddingBottom: showFooter ? metrics.space.sm : insets.bottom + metrics.space.md, gap: metrics.space.sm }}>
          {loading ? (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: metrics.space.md }}>
              <BusyIndicator size="small" color={colors.text} />
              <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.textSecondary })}>正在读取文件…</Text>
            </View>
          ) : error ? (
            <View style={{ padding: metrics.space.md }}>
              <Card>
                <Text style={text(fonts.body, { color: colors.warn, lineHeight: Math.round(fonts.body * 1.45) })}>{error.message}</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
                  {error.retry && onRetry ? (
                    <ActionButton label="重新读取" size="sm" disabled={busy} onPress={onRetry} />
                  ) : null}
                  {error.download && onDownloadOriginal ? (
                    <ActionButton label="下载原文件" size="sm" variant="primary" disabled={busy} onPress={onDownloadOriginal} />
                  ) : null}
                </View>
              </Card>
            </View>
          ) : file && file.mode !== "download" ? (
            <DeliverablePreview file={file} fill loadResources={loadResources} />
          ) : file && file.mode === "download" ? (
            <View style={{ flex: 1, justifyContent: "center", paddingHorizontal: metrics.space.lg }}>
              <Card accent>
                <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md }}>
                  <FileTypeBadge name={file.name} size={42} />
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text selectable style={text(fonts.body, { color: colors.text, weight: "600" })}>{file.name}</Text>
                    <Text style={text(fonts.tiny, { color: colors.textSecondary })}>
                      {`${formatByteSize(file.byteLength ?? file.bytes.byteLength)} · 此格式暂不支持内嵌预览`}
                    </Text>
                  </View>
                </View>
                {onSave ? (
                  <ActionButton label={onSave.label} variant="primary" disabled={busy} onPress={onSave.onPress} />
                ) : null}
              </Card>
            </View>
          ) : textPreview ? (
            <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: metrics.space.sm, gap: metrics.space.sm }}>
              <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>{textPreview.name}</Text>
              <Text selectable style={text(fonts.body, { color: colors.text, lineHeight: Math.round(fonts.body * 1.5) })}>{textPreview.text}</Text>
            </ScrollView>
          ) : null}
        </View>
        {showFooter ? (
          <View
            style={{
              paddingHorizontal: metrics.space.lg,
              paddingTop: metrics.space.sm,
              paddingBottom: insets.bottom + metrics.space.md,
              borderTopWidth: 1,
              borderTopColor: colors.hairline,
              backgroundColor: colors.bgHeader,
              gap: metrics.space.sm,
            }}
          >
            {notice ? (
              <Text accessibilityLiveRegion="polite" style={text(fonts.tiny, { color: colors.textSecondary })}>
                {notice}
              </Text>
            ) : null}
            {showDownloadOriginal && onDownloadOriginal ? (
              <ActionButton label="下载原文件" size="sm" variant="secondary" disabled={busy} onPress={onDownloadOriginal} />
            ) : null}
          </View>
        ) : null}
      </Animated.View>
    </Modal>
  );
}
