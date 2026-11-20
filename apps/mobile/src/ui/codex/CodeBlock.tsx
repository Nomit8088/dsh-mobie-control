import { Pressable, Share, Text, View } from "react-native";

import { text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

/** Monospace fenced-code block with a share sheet so the text can be copied. */
export function CodeBlock({ language, code }: { language: string; code: string }) {
  const colors = useCodexColors();
  return <View style={{ backgroundColor: colors.bgRow, borderRadius: 8, padding: metrics.space.sm, gap: metrics.space.xs }}>
    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
      <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>{language || "代码"}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="复制代码" onPress={() => { void Share.share({ message: code }); }}>
        <Text style={text(metrics.font.tiny, { color: colors.text, weight: "600" })}>复制</Text>
      </Pressable>
    </View>
    <Text selectable style={text(metrics.font.small, { color: colors.text, mono: true })}>{code}</Text>
  </View>;
}
