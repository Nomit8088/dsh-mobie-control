import type { ComponentRef, Ref } from "react";
import { Pressable, StyleSheet, Text, type TextInput, useWindowDimensions, View } from "react-native";
import { ConnectorsIcon } from "./icons.tsx";
import { SearchField } from "./SearchField.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export function BotHomeToolbar({ bottomInset, inputRef, query, onQueryChange, onOpenConnections, organizing, onOrganize }: {
  bottomInset: number;
  inputRef: Ref<ComponentRef<typeof TextInput>>;
  query: string;
  onQueryChange: (query: string) => void;
  onOpenConnections: () => void;
  organizing: boolean;
  onOrganize: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const narrow = useWindowDimensions().width <= 360;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, paddingHorizontal: narrow ? metrics.space.lg : metrics.space.xl,
      borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.hairline,
      paddingTop: metrics.space.md, paddingBottom: Math.max(bottomInset, metrics.space.sm), backgroundColor: colors.bg }}>
      <Pressable accessibilityRole="button" accessibilityLabel="连接应用" onPress={onOpenConnections}
        style={({ pressed }) => ({ paddingHorizontal: narrow ? metrics.space.sm : metrics.space.md, minWidth: 44, minHeight: 44,
          borderRadius: metrics.radius.capsule, flexDirection: "row", gap: 5, backgroundColor: pressed ? colors.border : colors.v2Soft,
          alignItems: "center", justifyContent: "center" })}>
        <ConnectorsIcon color={colors.text} />
        <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>应用</Text>
      </Pressable>
      <View style={{ flex: 1, minWidth: 0 }}>
        <SearchField inputRef={inputRef} label="搜索 Bot 和群聊" value={query} onChangeText={onQueryChange} />
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={organizing ? "完成整理" : "整理"}
        accessibilityState={{ selected: organizing }} onPress={onOrganize}
        style={({ pressed }) => ({ minWidth: 44, minHeight: 44, justifyContent: "center", alignItems: "center", opacity: pressed ? 0.65 : 1 })}>
        <Text style={text(fonts.body, { color: colors.replyActionInk, weight: "600" })}>{organizing ? "完成" : "整理"}</Text>
      </Pressable>
    </View>
  );
}
