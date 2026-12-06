import { useState } from "react";
import { Linking, Pressable, Text, View } from "react-native";
import type { BotConnectorHint, BotTurnSource } from "@dsh-mobile/protocol";
import { ChevronDownIcon, ChevronRightIcon, FileIcon, GlobeIcon } from "./icons.tsx";
import { ActionButton, Hint, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

const sourceLabels: Record<BotTurnSource["kind"], string> = {
  web: "网页",
  attachment: "附件",
  github: "GitHub",
  google: "Google",
  feishu: "飞书",
  wecom: "企业微信",
  mail: "QQ 邮箱",
  mcp: "自定义 MCP",
};

export function BotReplySources({ sources, connectorHints, linksEnabled, onManageConnector, onLinkError }: {
  sources?: readonly BotTurnSource[];
  connectorHints?: readonly BotConnectorHint[];
  linksEnabled: boolean;
  onManageConnector?: (connector: BotConnectorHint) => void;
  onLinkError: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [expanded, setExpanded] = useState(false);
  if (!sources?.length && !connectorHints?.length) return null;
  return (
    <View style={{ gap: metrics.space.xs }}>
      {sources?.length ? (
        <>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
            onPress={() => setExpanded(value => !value)}
            style={{ alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: metrics.space.xs, minHeight: 44 }}>
            <GlobeIcon size={15} color={colors.textSecondary} />
            <Text style={text(fonts.small, { color: colors.textSecondary })}>参考来源 · {sources.length}</Text>
            {expanded ? <ChevronDownIcon color={colors.textSecondary} /> : <ChevronRightIcon color={colors.textSecondary} />}
          </Pressable>
          {expanded ? sources.map((source, index) => {
            const url = linksEnabled ? source.url : undefined;
            const Icon = source.kind === "attachment" ? FileIcon : GlobeIcon;
            const content = (
              <>
                <Icon size={15} color={colors.textSecondary} />
                <Text numberOfLines={2} style={text(fonts.small, { color: colors.text, flex: 1 })}>
                  {sourceLabels[source.kind]} · {source.label}
                </Text>
                {url ? <ChevronRightIcon color={colors.textSecondary} /> : null}
              </>
            );
            const row = { minHeight: 44, flexDirection: "row", alignItems: "center", gap: metrics.space.sm,
              paddingHorizontal: metrics.space.sm, borderRadius: metrics.radius.card, backgroundColor: colors.bgRow } as const;
            return url ? (
              <Pressable key={index} accessibilityRole="link" style={row}
                onPress={() => void Linking.openURL(url).catch(onLinkError)}>{content}</Pressable>
            ) : <View key={index} style={row}>{content}</View>;
          }) : null}
        </>
      ) : null}
      {connectorHints?.map(connector => (
        <View key={connector} style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: metrics.space.sm }}>
          <Hint>{`本轮无法访问 ${sourceLabels[connector]}。`}</Hint>
          {onManageConnector ? (
            <ActionButton label={`检查 ${sourceLabels[connector]} 连接`} size="sm"
              onPress={() => onManageConnector(connector)} />
          ) : null}
        </View>
      ))}
    </View>
  );
}
