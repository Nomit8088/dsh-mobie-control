import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Share, Text, View } from "react-native";

import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

const lineBatch = 100;

/** Monospace fenced-code block with clipboard/share copy action. */
export function CodeBlock({ language, code, onCopy, privateReply = false }: {
  language: string;
  code: string;
  privateReply?: boolean;
  onCopy?: ((code: string) => void | Promise<unknown>) | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [limit, setLimit] = useState(lineBatch);
  const visible = useMemo(() => {
    if (!privateReply) return code;
    // 只扫描当前行窗，保留原始换行，复制和分享始终使用全文。
    let count = 0;
    for (const end of code.matchAll(/\r\n?|\n/g)) {
      if (++count === limit) return code.slice(0, end.index);
    }
    return code;
  }, [code, privateReply, limit]);
  const [copiedCode, setCopiedCode] = useState<string>();
  const copied = copiedCode === code;
  const request = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current !== undefined) clearTimeout(timer.current);
    };
  }, []);

  const shareOnly = !onCopy;
  const handleAction = async () => {
    const id = ++request.current;
    setCopiedCode(undefined);
    try {
      if (!onCopy) {
        await Share.share({ message: code });
        return;
      }
      await onCopy(code);
    } catch {
      // 写入被拒绝不能转为分享，分享失败也不重试。
      return;
    }
    if (!mounted.current || id !== request.current) return;
    setCopiedCode(code);
    if (timer.current !== undefined) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (mounted.current) setCopiedCode(undefined);
    }, 1600);
  };

  return <View style={{ maxWidth: "100%", minWidth: 0, borderRadius: metrics.radius.card / 2, borderWidth: 1,
    borderColor: colors.border, backgroundColor: colors.bgElevated, overflow: "hidden" }}>
    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", backgroundColor: colors.bgRow,
      paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.xs, borderBottomWidth: 1, borderBottomColor: colors.border }}>
      <Text style={text(fonts.tiny, { color: colors.textTertiary, flexShrink: 1 })}>{language || "代码"}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={shareOnly ? "分享代码" : copied ? "已复制代码" : "复制代码"}
        hitSlop={{ top: 8, bottom: 8, left: 12, right: 12 }} onPress={handleAction}
        style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}>
        <Text style={text(fonts.tiny, { color: copied && !shareOnly ? colors.online : colors.text, weight: "600" })}>
          {shareOnly ? "分享代码" : copied ? "已复制" : "复制"}
        </Text>
      </Pressable>
    </View>
    <ScrollView nestedScrollEnabled style={{ maxHeight: 220 }}>
      <ScrollView horizontal nestedScrollEnabled contentContainerStyle={{ padding: metrics.space.md }}>
        <Text selectable style={text(fonts.small, { color: colors.text, mono: true, lineHeight: Math.round(fonts.small * 1.5), flexShrink: 0 })}>
          {visible || " "}
        </Text>
      </ScrollView>
    </ScrollView>
    {visible.length < code.length && <Pressable accessibilityRole="button" onPress={() => setLimit(n => n + lineBatch)}
      style={{ minHeight: 48, alignItems: "center", justifyContent: "center" }}>
      <Text style={text(fonts.small, { color: colors.accent })}>展开更多代码（已显示 {limit} 行）</Text>
    </Pressable>}
  </View>;
}
