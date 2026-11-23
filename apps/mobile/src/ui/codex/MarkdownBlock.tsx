/** Native Markdown for assistant replies. */
import { memo, useMemo, type ReactNode } from "react";
import { Linking, ScrollView, Text, View } from "react-native";

import { CodeBlock } from "./CodeBlock.tsx";
import { text } from "./Primitives.tsx";
import { parseMarkdown, safeMarkdownUrl, type MarkdownInline, type MarkdownNode } from "./markdown.ts";
import { metrics, useCodexColors, type CodexColors } from "./tokens.ts";

const TABLE_COLUMN_WIDTH = 168;

/** Accept only safe destinations even when called independently of the parser. */
function openLink(destination: string): void {
  const url = safeMarkdownUrl(destination);
  if (url) void Linking.openURL(url).catch(() => { /* A missing native handler must not crash the reply. */ });
}

function inlineContent(nodes: MarkdownInline[], colors: CodexColors, linksEnabled: boolean): ReactNode[] {
  return nodes.map((node, index) => {
    const key = String(index);
    if (node.type === "text") return node.content;
    if (node.type === "code") {
      return <Text key={key} style={text(metrics.font.small, { color: colors.text, mono: true, backgroundColor: colors.bgPill })}>{node.content}</Text>;
    }
    if (node.type === "link") {
      const url = linksEnabled ? safeMarkdownUrl(node.destination) : undefined;
      return (
        <Text
          key={key}
          accessibilityRole={url ? "link" : undefined}
          accessibilityHint={url}
          onPress={url ? () => openLink(url) : undefined}
          style={{ color: url ? colors.accent : colors.text, ...(url ? { textDecorationLine: "underline" } : {}) }}
        >
          {inlineContent(node.children, colors, false)}
        </Text>
      );
    }
    return (
      <Text
        key={key}
        style={{
          color: colors.text,
          ...(node.type === "strong" ? { fontWeight: "700" } : {}),
          ...(node.type === "emphasis" ? { fontStyle: "italic" } : {}),
          ...(node.type === "delete" ? { textDecorationLine: "line-through" } : {}),
        }}
      >
        {inlineContent(node.children, colors, linksEnabled)}
      </Text>
    );
  });
}

function blockContent(nodes: MarkdownNode[], colors: CodexColors, linksEnabled: boolean): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${node.type}:${String(index)}`;
    if (node.type === "paragraph" || node.type === "heading") {
      const heading = node.type === "heading";
      const size = heading ? [26, 23, 20, 18, 16, 15][node.level - 1] ?? metrics.font.body : metrics.font.body;
      return (
        <Text
          key={key}
          selectable
          accessibilityRole={heading ? "header" : undefined}
          style={text(size, { color: colors.text, weight: heading ? "700" : "400", lineHeight: Math.round(size * 1.5) })}
        >
          {inlineContent(node.children, colors, linksEnabled)}
        </Text>
      );
    }
    if (node.type === "code") {
      return <CodeBlock key={key} language={node.language ?? ""} code={node.content} />;
    }
    if (node.type === "quote") {
      return <View key={key} style={{ borderLeftWidth: 3, borderLeftColor: colors.borderStrong, paddingLeft: metrics.space.md, gap: metrics.space.sm, minWidth: 0 }}>{blockContent(node.children, colors, linksEnabled)}</View>;
    }
    if (node.type === "rule") return <View key={key} style={{ height: 1, backgroundColor: colors.border, marginVertical: metrics.space.xs }} />;
    if (node.type === "list") {
      return (
        <View key={key} style={{ gap: metrics.space.sm, minWidth: 0 }}>
          {node.items.map((item, itemIndex) => (
            <View key={String(itemIndex)} style={{ flexDirection: "row", alignItems: "flex-start", gap: metrics.space.sm, minWidth: 0 }}>
              <Text style={text(metrics.font.body, { color: colors.textSecondary, lineHeight: 23, minWidth: node.ordered ? 28 : 18, textAlign: "right" })}>
                {item.checked !== undefined ? item.checked ? "☑" : "☐" : node.ordered ? `${String(node.start + itemIndex)}.` : "•"}
              </Text>
              <View style={{ flex: 1, minWidth: 0, gap: metrics.space.sm }}>{blockContent(item.children, colors, linksEnabled)}</View>
            </View>
          ))}
        </View>
      );
    }
    return (
      <ScrollView key={key} horizontal nestedScrollEnabled style={{ maxWidth: "100%" }}>
        <View accessibilityLabel="表格" style={{ borderWidth: 1, borderColor: colors.border, borderRadius: metrics.radius.card / 2, overflow: "hidden" }}>
          {[node.header, ...node.rows].map((row, rowIndex) => (
            <View key={String(rowIndex)} style={{ flexDirection: "row", backgroundColor: rowIndex === 0 ? colors.bgRow : colors.bgElevated }}>
              {row.map((cell, column) => (
                <View key={String(column)} style={{ width: TABLE_COLUMN_WIDTH, padding: metrics.space.sm, borderTopWidth: rowIndex === 0 ? 0 : 1, borderTopColor: colors.border, borderLeftWidth: column === 0 ? 0 : 1, borderLeftColor: colors.border }}>
                  <Text selectable style={text(metrics.font.small, { color: colors.text, weight: rowIndex === 0 ? "600" : "400", lineHeight: 20, textAlign: node.alignments[column] ?? "left" })}>{inlineContent(cell, colors, linksEnabled)}</Text>
                </View>
              ))}
            </View>
          ))}
        </View>
      </ScrollView>
    );
  });
}

export const MarkdownBlock = memo(function MarkdownBlock({ source, linksEnabled = true }: { source: string; linksEnabled?: boolean }) {
  const colors = useCodexColors();
  const blocks = useMemo(() => parseMarkdown(source), [source]);
  return <View style={{ alignSelf: "stretch", maxWidth: "100%", minWidth: 0, gap: metrics.space.md }}>{blockContent(blocks, colors, linksEnabled)}</View>;
});
