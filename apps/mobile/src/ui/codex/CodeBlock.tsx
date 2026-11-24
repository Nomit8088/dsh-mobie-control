import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, Share, Text, View } from "react-native";

import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

/** Monospace fenced-code block with clipboard/share copy action. */
export function CodeBlock({ language, code, onCopy }: {
  language: string;
  code: string;
  onCopy?: ((code: string) => void | Promise<unknown>) | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current !== undefined) clearTimeout(timer.current);
    };
  }, []);

  const handleCopy = () => {
    if (onCopy) {
      void Promise.resolve(onCopy(code)).then(() => {
        if (!mounted.current) return;
        setCopied(true);
        if (timer.current !== undefined) clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          if (mounted.current) setCopied(false);
        }, 1600);
      }).catch(() => undefined);
      return;
    }
    void Share.share({ message: code });
  };

  return <View style={{ maxWidth: "100%", minWidth: 0, borderRadius: metrics.radius.card / 2, borderWidth: 1,
    borderColor: colors.border, backgroundColor: colors.bgElevated, overflow: "hidden" }}>
    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", backgroundColor: colors.bgRow,
      paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.xs, borderBottomWidth: 1, borderBottomColor: colors.border }}>
      <Text style={text(fonts.tiny, { color: colors.textTertiary })}>{language || "代码"}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={copied ? "已复制代码" : "复制代码"}
        hitSlop={{ top: 8, bottom: 8, left: 12, right: 12 }} onPress={handleCopy}
        style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}>
        <Text style={text(fonts.tiny, { color: copied ? colors.online : colors.text, weight: "600" })}>{copied ? "已复制" : "复制"}</Text>
      </Pressable>
    </View>
    <ScrollView nestedScrollEnabled style={{ maxHeight: 220 }}>
      <ScrollView horizontal nestedScrollEnabled contentContainerStyle={{ padding: metrics.space.md }}>
        <Text selectable style={text(fonts.small, { color: colors.text, mono: true, lineHeight: Math.round(fonts.small * 1.5), flexShrink: 0 })}>
          {code || " "}
        </Text>
      </ScrollView>
    </ScrollView>
  </View>;
}
