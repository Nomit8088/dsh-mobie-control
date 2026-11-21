import { Pressable, ScrollView, Share, Text, View } from "react-native";

import { text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

/** Monospace fenced-code block with a share sheet so the text can be copied. */
export function CodeBlock({ language, code }: { language: string; code: string }) {
  const colors = useCodexColors();
  return <View style={{ maxWidth: "100%", minWidth: 0, borderRadius: metrics.radius.card / 2, borderWidth: 1,
    borderColor: colors.border, backgroundColor: colors.bgElevated, overflow: "hidden" }}>
    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", backgroundColor: colors.bgRow,
      paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.xs, borderBottomWidth: 1, borderBottomColor: colors.border }}>
      <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>{language || "代码"}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="复制代码" onPress={() => { void Share.share({ message: code }); }}>
        <Text style={text(metrics.font.tiny, { color: colors.text, weight: "600" })}>复制</Text>
      </Pressable>
    </View>
    <ScrollView nestedScrollEnabled style={{ maxHeight: 220 }}>
      <ScrollView horizontal nestedScrollEnabled contentContainerStyle={{ padding: metrics.space.md }}>
        <Text selectable style={text(metrics.font.small, { color: colors.text, mono: true, lineHeight: 20, flexShrink: 0 })}>
          {code || " "}
        </Text>
      </ScrollView>
    </ScrollView>
  </View>;
}
