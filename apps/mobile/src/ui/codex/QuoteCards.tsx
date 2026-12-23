import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { ChatQuote } from "../../chat/quote-cards.ts";
import { ChevronRightIcon, CloseIcon } from "./icons.tsx";
import { text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

interface Props {
  quotes: readonly ChatQuote[];
  onRemove?: ((index: number) => void) | undefined;
  onSheetChange?: (open: boolean) => void;
}

function source(quote: ChatQuote) {
  return `${quote.kind === "user" ? "我" : "助手"}${quote.truncated ? " · 已截断" : ""}`;
}

export function QuoteCards(props: Props) {
  return props.quotes.length ? <QuoteGroup {...props} /> : null;
}

function QuoteGroup({ quotes, onRemove, onSheetChange }: Props) {
  const [open, setOpen] = useState(false);
  const changeSheet = (next: boolean) => { setOpen(next); onSheetChange?.(next); };
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const last = quotes[quotes.length - 1]!;
  const title = quotes.length > 1 ? `已引用 ${quotes.length} 段` : `引用 · ${source(last)}`;
  const label = text(fonts.tiny, { color: colors.mentionInk, weight: "600" });
  const remove = (index: number) => onRemove && <Pressable accessibilityRole="button" accessibilityLabel={`删除第 ${index + 1} 段引用`}
    style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }} onPress={() => {
      if (open && quotes.length === 1 && onSheetChange) changeSheet(false);
      onRemove(index);
    }}>
    <CloseIcon color={colors.textSecondary} />
  </Pressable>;
  return <>
    <View style={{ flexDirection: "row", alignItems: "center", borderLeftWidth: 3, borderLeftColor: colors.mentionInk,
      borderRadius: metrics.radius.chip, backgroundColor: colors.bgRow }}>
      <Pressable accessibilityRole="button" accessibilityHint="展开查看引用全文" accessibilityState={{ expanded: open }}
        onPress={() => changeSheet(true)} style={{ flex: 1, flexDirection: "row", alignItems: "center", minHeight: 44, padding: metrics.space.sm }}>
        <View style={{ flex: 1 }}>
          <Text style={label}>{title}</Text>
          <Text numberOfLines={1} style={text(fonts.small, { color: colors.textSecondary })}>{last.text.trim()}</Text>
        </View>
        <ChevronRightIcon color={colors.textSecondary} />
      </Pressable>
      {quotes.length === 1 && remove(0)}
    </View>
    {open && <CodexSheet visible title={title} onClose={() => changeSheet(false)} bottomInset={0} avoidKeyboard>
      {quotes.map((quote, index) => <View key={index} style={{ paddingHorizontal: metrics.space.lg, paddingBottom: metrics.space.lg }}>
        <View style={{ flexDirection: "row", alignItems: "center", minHeight: 36 }}>
          <Text style={[label, { flex: 1 }]}>{index + 1} · {source(quote)}</Text>
          {remove(index)}
        </View>
        <Text selectable style={text(fonts.body, { color: colors.text })}>{quote.text}</Text>
      </View>)}
    </CodexSheet>}
  </>;
}
