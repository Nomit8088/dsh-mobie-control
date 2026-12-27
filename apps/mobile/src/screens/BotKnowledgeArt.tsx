import { Image, Pressable, Text, View } from "react-native";
import type { BotKnowledgeLibraryView, BotKnowledgeProvider } from "@dsh-mobile/protocol";
import { KNOWLEDGE_STATE_LABELS, knowledgeProviderLabel, type KnowledgeCard } from "../ui/codex/bot-knowledge-view.ts";
import { formatLocalDateTime } from "../ui/codex/bot-ui-helpers.ts";
import { ConnectorIcon } from "../ui/codex/ConnectorIcon.tsx";
import { ChevronRightIcon, ClockIcon } from "../ui/codex/icons.tsx";
import { text } from "../ui/codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { useTheme } from "../theme/ThemeProvider.tsx";

export function KnowledgeBrand({ provider, size = 32 }: { provider: BotKnowledgeProvider; size?: number }) {
  return provider === "obsidian" ? <Image accessible={false} source={require("../../assets/knowledge/obsidian.png")}
    style={{ width: size, height: size }} resizeMode="contain" /> : <ConnectorIcon kind="notion" size={size} />;
}

export function KnowledgeCover({ card, view, variant, pending, onPress }: {
  card: KnowledgeCard; view?: BotKnowledgeLibraryView; variant: number; pending: boolean; onPress: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { resolvedScheme } = useTheme();
  const provider = card.item.provider;
  const cover = provider === "notion" ? require("../../assets/knowledge/apricot.png") : variant % 2 ?
    require("../../assets/knowledge/purple.png") : require("../../assets/knowledge/ocean.png");
  const state = view ? KNOWLEDGE_STATE_LABELS[view.state] : pending ? "正在核对授权…" : "待授权空间";
  const sub = view?.lastSyncedAt ? `${state} · ${formatLocalDateTime(view.lastSyncedAt)}`
    : view?.state === "ready" && view.roots ? `${view.roots.length} 个根页面` : state;
  return <Pressable accessibilityRole="button" accessibilityLabel={`${card.title}，${knowledgeProviderLabel(provider)}，${sub}`}
    onPress={onPress} style={({ pressed }) => ({ minHeight: 106, borderRadius: metrics.radius.card, overflow: "hidden",
      padding: metrics.space.lg, justifyContent: "center", backgroundColor: colors.bgElevated, opacity: pressed ? 0.78 : 1 })}>
    <Image accessible={false} source={cover} resizeMode="stretch" style={{ position: "absolute", left: 0, top: 0,
      width: "100%", height: "100%", opacity: resolvedScheme === "dark" ? 0.21 : 1 }} />
    <View style={{ width: "56%", gap: 5 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <KnowledgeBrand provider={provider} size={16} />
        <Text style={text(fonts.tiny, { color: colors.text, weight: "600" })}>{knowledgeProviderLabel(provider)}</Text>
      </View>
      <Text numberOfLines={2} ellipsizeMode="middle" style={text(fonts.large, { color: colors.text, weight: "700" })}>{card.title}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
        <ClockIcon size={13} color={view?.state === "ready" ? colors.online : colors.textSecondary} />
        <Text style={text(fonts.tiny, { color: colors.textSecondary, flexShrink: 1 })}>{sub}</Text>
      </View>
    </View>
  </Pressable>;
}

export function KnowledgeHeading({ title, link, onPress }: { title: string; link?: string; onPress?: () => void }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
    <Text accessibilityRole="header" style={text(fonts.header, { color: colors.text, weight: "700", flex: 1 })}>{title}</Text>
    {link && onPress ? <Pressable accessibilityRole="button" accessibilityLabel={link} onPress={onPress}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", minHeight: 44, minWidth: 44, gap: 4, opacity: pressed ? .6 : 1 })}>
      <Text style={text(fonts.small, { color: colors.replyActionInk, weight: "600" })}>{link}</Text>
      <ChevronRightIcon size={12} color={colors.replyActionInk} />
    </Pressable> : null}
  </View>;
}

export function KnowledgePrimary({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => ({ backgroundColor: colors.v2Action, borderRadius: 15, opacity: disabled ? .45 : pressed ? .75 : 1,
      minHeight: 50, padding: 10, alignItems: "center", justifyContent: "center" })}>
    <Text style={text(fonts.body, { color: colors.v2ActionInk, weight: "700" })}>{label}</Text>
  </Pressable>;
}
