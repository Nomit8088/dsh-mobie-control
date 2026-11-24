import { randomUUID } from "expo-crypto";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Text, View, useWindowDimensions } from "react-native";
import { WebView } from "react-native-webview";

import { encodeBase64, shouldStartPreviewNavigation } from "../../preview/model.ts";
import { buildViewerDocument, parseViewerMessage, viewerNeedsResourceDiscovery, type ViewerResource } from "../../preview/viewer/document.ts";
import type { ViewerMode } from "../../preview/viewer/model.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

interface PreviewFile {
  mode: ViewerMode | "download";
  name: string;
  bytes: Uint8Array;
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

export function DeliverablePreview({ file, loadResources }: {
  file: PreviewFile;
  loadResources?: ((paths: string[]) => Promise<Record<string, ViewerResource>>) | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { tokens } = useTheme();
  const { height } = useWindowDimensions();
  const allowResources = loadResources !== undefined && (file.mode === "markdown" || file.mode === "html");
  const [viewer, setViewer] = useState(() => initialViewerState(file, allowResources));
  if (viewer.file !== file || viewer.allowResources !== allowResources) {
    setViewer(initialViewerState(file, allowResources));
  }
  const { resources, interactive } = viewer;
  const nonce = useMemo(() => randomUUID(), [file, resources, interactive, tokens.scheme]);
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
        mode: file.mode, name: file.name, nonce, dark: tokens.scheme === "dark",
        ...(textual ? { content: new TextDecoder("utf-8", { fatal: true }).decode(file.bytes) } : { base64: encodeBase64(file.bytes) }),
        ...(resources !== undefined ? { resources } : {}),
        ...(file.mode === "html" ? { interactive } : {}),
      };
      return { html: buildViewerDocument(input), discovering: viewerNeedsResourceDiscovery(input), error: null };
    } catch (error) {
      return { html: "", discovering: false, error: error instanceof Error ? error.message : "无法渲染此文件" };
    }
  }, [file, nonce, interactive, resources, tokens.scheme]);
  function updateResources(loaded: Record<string, ViewerResource>, keepInteractive: boolean) {
    setViewer(current => current === viewer ? { ...current, resources: loaded, interactive: keepInteractive } : current);
  }
  return <View style={{ height: Math.min(480, height * 0.64), gap: metrics.space.xs }}>
    {Boolean(file.missingFonts?.length) && <Text style={text(fonts.small, { color: colors.warn })}>
      缺少字体，排版可能不同 · {file.missingFonts?.join("、")}
    </Text>}
    {document.error ? <Text style={text(fonts.small, { color: colors.warn })}>{document.error}</Text> : <WebView
      key={nonce} source={{ html: document.html, baseUrl: "https://preview.invalid/" }} style={{ flex: 1, backgroundColor: colors.bg }}
      originWhitelist={["*"]} javaScriptEnabled domStorageEnabled={false} allowFileAccess={false}
      allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false} sharedCookiesEnabled={false}
      thirdPartyCookiesEnabled={false} mixedContentMode="never" setSupportMultipleWindows={false}
      onShouldStartLoadWithRequest={shouldStartPreviewNavigation}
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
