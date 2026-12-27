import { Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { BusyIndicator } from "./Motion.tsx";

import { CloseIcon } from "./icons.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export type SuggestionSource = "commands" | "skills";
export interface ComposerSuggestion {
  key: string;
  name: string;
  description: string;
  disabled?: boolean | undefined;
  onPick: () => void;
}

export function ComposerSuggestions({ source, onSource, items, loading, message, onClose, action }: {
  source: SuggestionSource | "references";
  onSource: (source: SuggestionSource) => void;
  items: readonly ComposerSuggestion[];
  loading?: boolean | undefined;
  message?: string | undefined;
  onClose: () => void;
  action?: { label: string; onPress: () => void } | undefined;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { height } = useWindowDimensions();
  const muted = text(fonts.small, { color: colors.textSecondary });
  return <View style={{ flexShrink: 1, minHeight: 0, borderWidth: 1, borderColor: colors.border, borderRadius: metrics.radius.card,
    backgroundColor: colors.bgElevated, paddingHorizontal: metrics.space.sm, paddingBottom: metrics.space.xs }}>
    <View style={{ flexDirection: "row", alignItems: "center", borderBottomWidth: 1, borderBottomColor: colors.hairline }}>
      {source === "references" ? <Text accessibilityRole="header" style={text(fonts.small, { flex: 1, paddingLeft: metrics.space.sm, color: colors.text, weight: "600" })}>引用</Text> :
        <View accessibilityRole="tablist" style={{ flex: 1, flexDirection: "row", gap: metrics.space.xs }}>
          {(["commands", "skills"] as const).map((tab) => <Pressable key={tab} accessibilityRole="tab" accessibilityState={{ selected: source === tab }}
            onPress={() => onSource(tab)} style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: metrics.space.md }}>
            <Text style={text(fonts.small, { color: source === tab ? colors.text : colors.textSecondary, weight: source === tab ? "600" : "400" })}>
              {tab === "commands" ? "命令" : "技能"}
            </Text>
          </Pressable>)}
        </View>}
      <Pressable accessibilityRole="button" accessibilityLabel="关闭候选" onPress={onClose}
        style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}><CloseIcon color={colors.textSecondary} /></Pressable>
    </View>
    <ScrollView keyboardShouldPersistTaps="always" nestedScrollEnabled style={{ flexShrink: 1, maxHeight: Math.min(220, height * 0.28) }}>
      {loading && <View style={{ padding: metrics.space.sm, flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
        <BusyIndicator size="small" color={colors.textSecondary} /><Text accessibilityLiveRegion="polite" style={muted}>正在读取候选…</Text>
      </View>}
      {message && <Text accessibilityLiveRegion="polite" style={[muted, { padding: metrics.space.sm }]}>{message}</Text>}
      {action && <Pressable accessibilityRole="button" onPress={action.onPress} style={{ justifyContent: "center", minHeight: 44, paddingHorizontal: metrics.space.sm }}>
        <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>{action.label}</Text>
      </Pressable>}
      {items.map((item) => <Pressable key={item.key} accessibilityRole="button" accessibilityState={{ disabled: item.disabled === true }}
        disabled={item.disabled} onPress={item.onPick} style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", minHeight: 44,
          gap: metrics.space.sm, padding: metrics.space.sm, opacity: item.disabled ? 0.6 : 1, borderRadius: metrics.radius.chip,
          backgroundColor: pressed ? colors.bgRow : "transparent" })}>
        <Text accessible={false} importantForAccessibility="no" style={muted}>{source === "references" ? "@" : source === "skills" ? "◇" : "›_"}</Text>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>{item.name}</Text>
          {item.description !== "" && <Text numberOfLines={2} style={muted}>{item.description}</Text>}
        </View>
      </Pressable>)}
    </ScrollView>
  </View>;
}
