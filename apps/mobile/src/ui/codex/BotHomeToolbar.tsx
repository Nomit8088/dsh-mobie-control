import type { ComponentRef, Ref } from "react";
import { Pressable, StyleSheet, Text, type TextInput, View } from "react-native";
import { useScreenInsets } from "../hooks/useScreenInsets.ts";
import { ConnectorsIcon } from "./icons.tsx";
import { SearchField } from "./SearchField.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export function BotHomeToolbar({ inputRef, query, onQueryChange, onOpenConnections }: {
  inputRef: Ref<ComponentRef<typeof TextInput>>;
  query: string;
  onQueryChange: (query: string) => void;
  onOpenConnections: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, paddingHorizontal: metrics.space.xl,
      borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.hairline,
      paddingTop: metrics.space.md, paddingBottom: Math.max(insets.bottom, metrics.space.sm), backgroundColor: colors.bg }}>
      <Pressable accessibilityRole="button" accessibilityLabel="连接应用" onPress={onOpenConnections}
        style={({ pressed }) => ({ paddingHorizontal: 12, minHeight: 44, borderRadius: 22, flexDirection: "row", gap: 5,
          backgroundColor: pressed ? colors.border : colors.v2Soft,
          alignItems: "center", justifyContent: "center" })}>
        <ConnectorsIcon color={colors.text} />
        <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>应用</Text>
      </Pressable>
      <View style={{ flex: 1, minWidth: 0 }}>
        <SearchField inputRef={inputRef} label="搜索 Bot 和群聊" value={query} onChangeText={onQueryChange} />
      </View>
    </View>
  );
}
