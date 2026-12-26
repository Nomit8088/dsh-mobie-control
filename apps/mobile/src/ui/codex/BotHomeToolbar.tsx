import { Pressable, StyleSheet, View } from "react-native";
import { useScreenInsets } from "../hooks/useScreenInsets.ts";
import { ConnectorsIcon } from "./icons.tsx";
import { SearchField } from "./SearchField.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

export function BotHomeToolbar({ query, onQueryChange, onOpenConnections }: {
  query: string;
  onQueryChange: (query: string) => void;
  onOpenConnections: () => void;
}) {
  const colors = useCodexColors();
  const insets = useScreenInsets();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm, paddingHorizontal: metrics.space.xl,
      borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.hairline,
      paddingTop: metrics.space.md, paddingBottom: Math.max(insets.bottom, metrics.space.sm), backgroundColor: colors.bg }}>
      <Pressable accessibilityRole="button" accessibilityLabel="连接应用" onPress={onOpenConnections}
        style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22,
          backgroundColor: pressed ? colors.border : colors.v2Soft,
          alignItems: "center", justifyContent: "center" })}>
        <ConnectorsIcon color={colors.text} />
      </Pressable>
      <View style={{ flex: 1, minWidth: 0 }}>
        <SearchField label="搜索 Bot 和群聊" value={query} onChangeText={onQueryChange} />
      </View>
    </View>
  );
}
