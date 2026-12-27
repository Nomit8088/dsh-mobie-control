import { randomUUID } from "expo-crypto";
import { useMemo, useRef } from "react";
import { Modal, Pressable, Text, View } from "react-native";
import { WebView } from "react-native-webview";
import { diagramDocument } from "../../preview/viewer/diagram.ts";
import { screenEdges, useScreenInsets } from "../hooks/useScreenInsets.ts";
import { FitIcon } from "./icons.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

export function DiagramPreview({ code, close, copy, shareOnly }: {
  code: string; close: () => void; copy: () => void; shareOnly: boolean;
}) {
  const colors = useCodexColors();
  const insets = useScreenInsets();
  const viewer = useRef<{ injectJavaScript(script: string): void } | null>(null);
  const source = useMemo(() => ({ html: diagramDocument(code, randomUUID()), baseUrl: "https://diagram.invalid/" }), [code]);
  const button = (title: string, onPress: () => void) => <Pressable accessibilityRole="button" onPress={onPress}
    style={{ minHeight: 44, minWidth: 44, flexDirection: "row", alignItems: "center", gap: 5, justifyContent: "center", paddingHorizontal: 10 }}>
    {title === "适应宽度" && <FitIcon size={18} color={colors.mentionInk} />}
    <Text style={text(metrics.font.body, { color: colors.mentionInk })}>{title}</Text>
  </Pressable>;
  return <Modal visible statusBarTranslucent onRequestClose={close}>
    <View style={{ flex: 1, ...screenEdges(insets), paddingBottom: insets.bottom, backgroundColor: colors.bg }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", flexWrap: "wrap" }}>
        {button("返回", close)}{button("适应宽度", () => viewer.current?.injectJavaScript("window.fitDiagram?.();true;"))}{button(shareOnly ? "分享源码" : "复制源码", copy)}
      </View>
      <WebView ref={node => { viewer.current = node; }} source={source} originWhitelist={["*"]} allowFileAccess={false} domStorageEnabled={false}
        onShouldStartLoadWithRequest={({ url }) => url === source.baseUrl || url === "about:blank"}
        allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false} mixedContentMode="never"
        setBuiltInZoomControls={false} displayZoomControls={false} />
    </View>
  </Modal>;
}
