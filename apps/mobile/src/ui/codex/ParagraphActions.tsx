import { randomUUID } from "expo-crypto";
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Modal, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { WebView } from "react-native-webview";

import { useScreenInsets } from "../hooks/useScreenInsets.ts";
import { CloseIcon, CopyIcon, FileIcon, QuoteIcon } from "./icons.tsx";
import { CodexSheet, SheetRow } from "./Sheet.tsx";
import { selectedFragment, selectionDocument, selectionText, sourceSelection } from "./paragraph-selection.ts";
import { text } from "./Primitives.tsx";
import { useCodexColors, useCodexFonts } from "./tokens.ts";

interface Actions {
  onMenu?: (() => void) | undefined;
  onCopy?: ((value: string) => void) | undefined;
  onQuote?: ((value: string, start?: number) => void) | undefined;
  sourceOffsets?: boolean | undefined;
  onSelectionChange?: ((open: boolean) => void) | undefined;
  plain?: boolean | undefined;
}

interface Snapshot { x: number; y: number; value: string }

export function ParagraphActions({ text: value, children, ...actions }: Actions & { text: string; children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const multiTouch = useRef(false);
  if (!value || (!actions.onCopy && !actions.onQuote && !actions.sourceOffsets && !actions.onMenu)) return children;
  const privateUser = actions.plain && actions.sourceOffsets;
  const open = (x: number, y: number) => {
    if (actions.onMenu) actions.onMenu();
    else setSnapshot({ x, y, value });
  };
  return <>
    <Pressable accessible={!!privateUser} delayLongPress={400} style={{ maxWidth: "100%" }}
      accessibilityActions={privateUser ? [{ name: "longpress", label: "回复操作" }] : undefined}
      onAccessibilityAction={event => { if (event.nativeEvent.actionName === "longpress") open(0, 0); }}
      onTouchStart={event => { multiTouch.current = event.nativeEvent.touches.length > 1; }}
      onLongPress={({ nativeEvent }) => {
        if (!multiTouch.current) open(nativeEvent.pageX, nativeEvent.pageY);
      }}>
      {children}
    </Pressable>
    {snapshot && <ActionMenu {...actions} snapshot={snapshot} close={() => setSnapshot(undefined)} />}
  </>;
}

function ActionMenu({ snapshot, onCopy, onQuote, plain, sourceOffsets, onSelectionChange, close }: Actions & { snapshot: Snapshot; close: () => void }) {
  useLayoutEffect(() => {
    if (!onSelectionChange) return;
    onSelectionChange(true);
    return () => onSelectionChange(false);
  }, [onSelectionChange]);
  const { width, height } = useWindowDimensions();
  const insets = useScreenInsets();
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [selecting, setSelecting] = useState(false);
  const [reading, setReading] = useState(false);
  const [selection, setSelection] = useState<{ value: string; start?: number } | null>(null);
  const fragment = selection?.value ?? "";
  const content = useMemo(() => selecting ? selectionText(snapshot.value, sourceOffsets || plain) : snapshot.value, [selecting, snapshot, plain, sourceOffsets]);
  const source = useMemo(() => selecting ? {
    html: selectionDocument(content, randomUUID(), fonts.body, colors.text), baseUrl: "https://selection.invalid/",
  } : null, [selecting, content, fonts.body, colors.text]);
  const value = selecting ? fragment : snapshot.value;
  if (plain && sourceOffsets && !selecting) return <CodexSheet visible bottomInset={0} onClose={close} title={reading ? "单独阅读" : "回复操作"}>
    {reading ? <Pressable accessible={false} onLongPress={() => setSelecting(true)} style={{ padding: 16 }}>
      <Text style={text(fonts.body, { color: colors.text })}>{value}</Text>
    </Pressable> : <>
      <SheetRow title="单独阅读" icon={<FileIcon color={colors.textSecondary} />} onPress={() => setReading(true)} />
      {onCopy && <SheetRow title="复制回复" icon={<CopyIcon color={colors.textSecondary} />} onPress={() => { close(); onCopy(value); }} />}
      {onQuote && <SheetRow title="引用回复" icon={<QuoteIcon color={colors.textSecondary} />} onPress={() => { close(); onQuote(value, 0); }} />}
    </>}
  </CodexSheet>;
  const button = (label: string, icon: ReactNode, action: () => void, disabled = false) =>
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled}
      onPress={action} style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 12, alignItems: "center",
        justifyContent: "center", opacity: disabled ? 0.35 : 1, backgroundColor: pressed ? colors.bgRow : "transparent" })}>
      {icon}
    </Pressable>;
  const actions = <>
    {onCopy && button(selecting ? "复制所选文字" : "复制整段", <CopyIcon size={19} color={colors.text} />,
      () => { close(); onCopy(value); }, !value)}
    {onQuote && button(selecting ? "引用所选文字" : "引用整段", <QuoteIcon size={19} color={colors.text} />,
      () => { close(); if (sourceOffsets) onQuote(value, selection?.start ?? 0); else onQuote(value); }, !value.trim())}
  </>;
  const menuWidth = 10 + 44 * (onCopy && onQuote ? 3 : 2);
  const left = Math.max(insets.left + 8, Math.min(width - insets.right - menuWidth - 8, snapshot.x - menuWidth / 2));
  const top = Math.min(height - insets.bottom - 62, Math.max(insets.top + 8,
    snapshot.y > insets.top + 80 ? snapshot.y - 74 : snapshot.y + 20));
  return <Modal transparent visible statusBarTranslucent onRequestClose={close}>
    <View style={{ flex: 1, justifyContent: "center", alignItems: "center", paddingTop: insets.top, paddingBottom: insets.bottom,
      paddingHorizontal: Math.max(insets.left, insets.right) + 14 }}>
      <Pressable accessible={false} onPress={close} style={[StyleSheet.absoluteFill, { backgroundColor: source ? colors.overlay : "transparent" }]} />
      {source ? <View style={{ width: "100%", maxWidth: 620, height: "80%", borderRadius: 18, overflow: "hidden", backgroundColor: colors.bg }}>
        <View style={{ flexDirection: "row", alignItems: "center", padding: 6, borderBottomWidth: 1, borderColor: colors.border }}>
          {button("关闭选词", <CloseIcon color={colors.text} />, close)}
          <Text style={text(fonts.small, { flex: 1, color: colors.textSecondary })}>{fragment ? "拖动调整选区" : "长按文字选择"}</Text>
          {actions}
        </View>
        <WebView source={source} style={{ flex: 1, backgroundColor: colors.bg }} menuItems={[]}
          originWhitelist={["*"]} onShouldStartLoadWithRequest={({ url }) => url === source.baseUrl || url === "about:blank"}
          domStorageEnabled={false} allowFileAccess={false} allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false}
          mixedContentMode="never" thirdPartyCookiesEnabled={false} setSupportMultipleWindows={false}
          onMessage={({ nativeEvent }) => setSelection(sourceOffsets ? sourceSelection(snapshot.value, nativeEvent.data)
            : { value: selectedFragment(content, nativeEvent.data) })} />
      </View> : <View style={{ position: "absolute", top, left, flexDirection: "row", padding: 4, borderRadius: 18,
        borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bg, elevation: 8 }}>
        {actions}
        {button("选择文字", <View style={{ width: 18, height: 16, borderWidth: 1.5, borderStyle: "dashed", borderRadius: 3,
          borderColor: colors.text, alignItems: "center", justifyContent: "center" }}>
          <View style={{ width: 2, height: 10, backgroundColor: colors.text }} />
        </View>, () => setSelecting(true))}
      </View>}
    </View>
  </Modal>;
}
