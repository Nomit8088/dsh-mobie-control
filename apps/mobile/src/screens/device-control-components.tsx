import type { ReactNode } from "react";
import { FlatList, Pressable, Text, TextInput, View } from "react-native";
import { useEffect, useRef } from "react";
import { ChevronRightIcon, ShieldIcon } from "../ui/codex/icons.tsx";
import { text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { CodexSwitch } from "../ui/codex/Controls.tsx";

export function ControlBody({ children, muted = false }: { children: ReactNode; muted?: boolean }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <Text style={text(fonts.small, { color: muted ? colors.textSecondary : colors.text, lineHeight: Math.round(fonts.small * 1.55) })}>{children}</Text>;
}
export function ControlSection({ title, children }: { title?: string; children: ReactNode }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <View style={{ gap: 8 }}>
    {title ? <Text accessibilityRole="header" style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>{title}</Text> : null}
    <View style={{ borderRadius: 16, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bgElevated, overflow: "hidden" }}>{children}</View>
  </View>;
}
export function ControlNote({ children }: { children: ReactNode }) {
  return <View style={{ padding: 16, gap: 8 }}><ControlBody muted>{children}</ControlBody></View>;
}
/** Compact setting rows, with a full 44dp+ target and readable secondary text. */
export function ControlRow({ title, subtitle, value, onPress, disabled = false }: { title: string; subtitle?: string; value?: string; onPress?: () => void; disabled?: boolean }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const contents = <>
    <View style={{ flex: 1, gap: 4 }}><Text style={text(fonts.body, { color: disabled ? colors.textTertiary : colors.text, lineHeight: Math.round(fonts.body * 1.53) })}>{title}</Text>{subtitle ? <ControlBody muted>{subtitle}</ControlBody> : null}</View>
    {value ? <Text style={text(fonts.tiny, { color: colors.textSecondary, maxWidth: "40%", textAlign: "right", lineHeight: Math.round(fonts.tiny * 1.55) })}>{value}</Text> : null}
    {onPress ? <ChevronRightIcon size={16} color={colors.textTertiary} /> : null}
  </>;
  const style = { minHeight: 56, paddingHorizontal: 16, paddingVertical: 12, gap: 12, flexDirection: "row" as const, alignItems: "center" as const, borderBottomWidth: 1, borderBottomColor: colors.hairline };
  return onPress ? <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityValue={{ text: [value, subtitle].filter(Boolean).join("，") }} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={({ pressed }) => [style, pressed && !disabled ? { backgroundColor: colors.bgRow } : null]}>{contents}</Pressable> : <View style={style}>{contents}</View>;
}
export function ControlToggle({ label, detail, value, disabled = false, draft = false, onChange }: { label: string; detail?: string; value: boolean; disabled?: boolean; draft?: boolean; onChange: (value: boolean) => void }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <Pressable accessibilityRole="switch" accessibilityLabel={label} accessibilityHint={draft ? [detail, "保存或确认撤销后生效"].filter(Boolean).join("，") : detail}
    accessibilityState={{ checked: value, disabled }} disabled={disabled} onPress={() => onChange(!value)} style={({ pressed }) => ({ minHeight: 56, paddingHorizontal: 16, paddingVertical: 8, flexDirection: "row", alignItems: "center", gap: 16, backgroundColor: pressed ? colors.bgPill : undefined })}>
    <View style={{ flex: 1, gap: 4 }}><Text style={text(fonts.body, { color: colors.text, weight: "500" })}>{label}</Text>{detail ? <ControlBody muted>{detail}</ControlBody> : null}</View>
    <View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={{ minHeight: 44, justifyContent: "center" }}><CodexSwitch value={value} disabled={disabled} onValueChange={onChange} accessibilityLabel={label} /></View>
  </Pressable>;
}
export function GrantSummary({ title, detail }: { title: string; detail: string }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", padding: 16, gap: 12, borderRadius: 16, backgroundColor: colors.bgElevated }}>
    <View importantForAccessibility="no-hide-descendants" style={{ padding: 8, borderRadius: 12, backgroundColor: colors.v2Tint }}>
      <ShieldIcon size={22} color={colors.replyActionInk} />
    </View>
    <View style={{ flex: 1, gap: 4 }}><Text style={text(fonts.body, { color: colors.text, weight: "600" })}>{title}</Text><ControlBody muted>{detail}</ControlBody></View>
  </View>;
}
export function ControlSearch({ query, onChange, label }: { query: string; onChange: (value: string) => void; label: string }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <TextInput accessibilityLabel={label} placeholder={label} placeholderTextColor={colors.textTertiary} value={query} onChangeText={onChange} autoCorrect={false} autoCapitalize="none" clearButtonMode="while-editing"
    style={[text(fonts.body, { color: colors.text }), { minHeight: 44, borderRadius: 12, backgroundColor: colors.bgPill, marginHorizontal: 16, marginVertical: 12, paddingHorizontal: 14, paddingVertical: 10 }]} />;
}
/** Each stack entry owns query/offset. Re-entering a detail's parent restores both. */
export function ControlList<T>({ data, itemKey, renderItem, header, empty, offset = 0, onScroll, resetKey }: {
  data: readonly T[]; itemKey: (item: T) => string; renderItem: (item: T) => ReactNode;
  header?: ReactNode; empty: string; offset?: number; onScroll?: (offset: number) => void; resetKey?: string;
}) {
  const list = useRef<FlatList<T>>(null);
  const restored = useRef(false);
  const previousReset = useRef(resetKey);
  useEffect(() => { if (previousReset.current !== resetKey) { previousReset.current = resetKey; list.current?.scrollToOffset({ offset: 0, animated: false }); } }, [resetKey]);
  return <FlatList ref={list} style={{ flex: 1 }} data={data} keyExtractor={itemKey} renderItem={({ item }) => <>{renderItem(item)}</>}
    keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" initialNumToRender={12} maxToRenderPerBatch={12} windowSize={7}
    ListHeaderComponent={<>{header}</>} ListEmptyComponent={<ControlNote>{empty}</ControlNote>}
    contentContainerStyle={{ paddingBottom: 32 }} contentOffset={{ x: 0, y: offset }} scrollEventThrottle={100}
    onScroll={(event) => onScroll?.(event.nativeEvent.contentOffset.y)}
    onContentSizeChange={() => { if (!restored.current) { restored.current = true; if (offset > 0) list.current?.scrollToOffset({ offset, animated: false }); } }} />;
}
