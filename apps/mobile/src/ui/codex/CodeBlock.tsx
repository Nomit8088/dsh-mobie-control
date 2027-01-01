import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Share, Text, View } from "react-native";

import { text } from "./Primitives.tsx";
import { useMarkdownScroll } from "./MarkdownScroll.tsx";
import { DiagramPreview } from "./DiagramPreview.tsx";
import { CopyIcon } from "./icons.tsx";
import { fencedCodeLanguage, MAX_HIGHLIGHT_LINE_LENGTH, tokenizeCodeLine } from "./diff-highlight.ts";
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
  const [clipped, setClipped] = useState(false);
  const [diagram, setDiagram] = useState<string>();
  const scroll = useMarkdownScroll(clipped);
  const visible = useMemo(() => {
    if (!privateReply) return code;
    // 只扫描当前行窗，保留原始换行，复制和分享始终使用全文。
    let count = 0;
    for (const end of code.matchAll(/\r\n?|\n/g)) {
      if (++count === limit) return code.slice(0, end.index);
    }
    return code;
  }, [code, privateReply, limit]);
  const formatted = useMemo(() => {
    if (!privateReply || !language || !visible || visible.length > MAX_HIGHLIGHT_LINE_LENGTH) return visible;
    const grammar = fencedCodeLanguage(language);
    if (!grammar) return visible;
    try {
      const tokens = tokenizeCodeLine(visible, grammar);
      if (tokens.length > 300) return visible;
      return tokens.map(({ kind, text }, i) => {
        const cssValue = grammar === "css" && kind === "plain" && tokens[i - 1]?.text === ":";
        const color = kind === "keyword" ? colors.replyActionInk : kind === "string" || kind === "number" || cssValue ? colors.v2Green
          : kind === "comment" ? colors.textSecondary : undefined;
        return color ? <Text key={i} style={{ color, ...(cssValue && { fontStyle: "italic" }) }}>{text}</Text> : text;
      });
    } catch { return visible; }
  }, [privateReply, language, visible, colors]);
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
  const handleAction = async (value = code) => {
    const id = ++request.current;
    setCopiedCode(undefined);
    try {
      if (!onCopy) {
        await Share.share({ message: value });
        return;
      }
      // Workbench reports a handled failure with false. Bot writers reject.
      if (await onCopy(value) === false) return;
    } catch {
      // 写入被拒绝不能转为分享，分享失败也不重试。
      return;
    }
    if (!mounted.current || id !== request.current) return;
    setCopiedCode(value);
    if (timer.current !== undefined) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (mounted.current) setCopiedCode(undefined);
    }, 1600);
  };

  return <View style={{ maxWidth: "100%", minWidth: 0, borderRadius: privateReply ? 14 : metrics.radius.card / 2, borderWidth: privateReply ? 0 : 1,
    borderColor: colors.border, backgroundColor: privateReply ? colors.bgSection : colors.bgElevated, overflow: "hidden" }}>
    <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", backgroundColor: colors.bgRow,
      paddingHorizontal: privateReply ? 13 : metrics.space.md, paddingVertical: privateReply ? 0 : metrics.space.xs,
      borderBottomWidth: 1, borderBottomColor: privateReply ? colors.hairline : colors.border }}>
      <Text style={text(fonts.tiny, { color: privateReply ? colors.textSecondary : colors.textTertiary, flexShrink: 1,
        textTransform: privateReply && language.length <= 4 ? "uppercase" : "none" })}>{language || "代码"}</Text>
      {language.toLowerCase() === "mermaid" && code.length <= 16000 && /^\s*(?:graph|flowchart|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|xychart(?:-beta)?)\b/i.test(code) &&
        <Pressable accessibilityRole="button" onPress={() => setDiagram(code)} style={{ justifyContent: "center", minHeight: 44 }}>
          <Text style={text(fonts.small, { color: colors.accent })}>全屏看图</Text>
        </Pressable>}
      <Pressable accessibilityRole="button" accessibilityLabel={shareOnly ? "分享代码" : copied ? "已复制代码" : "复制代码"}
        onPress={() => handleAction()}
        hitSlop={privateReply ? 4 : 0} style={({ pressed }) => ({ minWidth: 44, minHeight: privateReply ? 37 : 44,
          flexDirection: "row", gap: 4, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.65 : 1 })}>
        {privateReply && !shareOnly && <CopyIcon size={15} color={colors.textSecondary} />}
        <Text style={text(fonts.tiny, { color: copied && !shareOnly ? colors.online : privateReply ? colors.textSecondary : colors.text, weight: privateReply ? "400" : "600" })}>
          {shareOnly ? "分享代码" : copied ? "已复制" : "复制"}
        </Text>
      </Pressable>
    </View>
    {diagram && <DiagramPreview code={diagram} close={() => setDiagram(undefined)} shareOnly={shareOnly} copy={() => handleAction(diagram)} />}
    <View {...scroll.handlers} collapsable={false} onLayout={({ nativeEvent: { layout } }) => scroll.viewport(layout.width, layout.height)}>
      <ScrollView ref={scroll.vertical} scrollEnabled={false} style={{ maxHeight: 220 }}>
        <ScrollView ref={scroll.horizontal} horizontal scrollEnabled={!clipped} contentContainerStyle={{ paddingVertical: metrics.space.md, paddingHorizontal: privateReply ? 15 : metrics.space.md }}
          onContentSizeChange={(width, height) => { scroll.content(width, height); setClipped(height > 220); }}>
          <Text selectable style={text(fonts.small, { color: colors.text, mono: true, lineHeight: Math.round(fonts.small * (privateReply ? 1.6 : 1.5)), flexShrink: 0 })}>
            {formatted || " "}
          </Text>
        </ScrollView>
      </ScrollView>
    </View>
    {visible.length < code.length && <Pressable accessibilityRole="button" onPress={() => setLimit(n => n + lineBatch)}
      style={{ minHeight: 48, alignItems: "center", justifyContent: "center" }}>
      <Text style={text(fonts.small, { color: colors.accent })}>展开更多代码（已显示 {limit} 行）</Text>
    </Pressable>}
  </View>;
}
