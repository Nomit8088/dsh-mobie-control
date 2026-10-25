/** Native Markdown for assistant replies; all colours follow the active palette. */
import { useMemo, type ReactNode } from "react";
import { Linking, ScrollView, Text, View } from "react-native";

import { text } from "./Primitives.tsx";
import { parseMarkdown, safeMarkdownUrl, type MarkdownInline, type MarkdownNode } from "./markdown.ts";
import { metrics, useCodexColors, type CodexColors } from "./tokens.ts";

const CODE_MAX_HEIGHT = 220;
const TABLE_COLUMN_WIDTH = 168;

/** Accept only safe destinations even when called independently of the parser. */
function openLink(destination: string): void {
  const url = safeMarkdownUrl(destination);
  if (url) void Linking.openURL(url).catch(() => { /* A missing native handler must not crash the reply. */ });
}

function inlineContent(nodes: MarkdownInline[], colors: CodexColors, insideLink = false): ReactNode[] {
  return nodes.map((node, index) => {
    const key = String(index);
    if (node.type === "text") return node.content;
    if (node.type === "code") {
      return <Text key={key} style={text(metrics.font.small, { color: colors.text, mono: true, backgroundColor: colors.bgPill })}>{node.content}</Text>;
    }
    if (node.type === "link") {
      const url = insideLink ? undefined : safeMarkdownUrl(node.destination);
      return (
        <Text
          key={key}
          accessibilityRole={url ? "link" : undefined}
          accessibilityHint={url}
          onPress={url ? () => openLink(url) : undefined}
          style={{ color: url ? colors.accent : colors.text, ...(url ? { textDecorationLine: "underline" } : {}) }}
        >
          {inlineContent(node.children, colors, insideLink || !!url)}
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
        {inlineContent(node.children, colors, insideLink)}
      </Text>
    );
  });
}

function blockContent(nodes: MarkdownNode[], colors: CodexColors): ReactNode[] {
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
          {inlineContent(node.children, colors)}
        </Text>
      );
    }
    if (node.type === "code") {
      return (
        <View key={key} style={{ maxWidth: "100%", minWidth: 0, borderRadius: metrics.radius.card / 2, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bgElevated, overflow: "hidden" }}>
          <View style={{ backgroundColor: colors.bgRow, paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.xs, borderBottomWidth: 1, borderBottomColor: colors.border }}>
            <Text style={text(metrics.font.micro, { color: colors.textSecondary, mono: true, weight: "600" })}>{node.language || "CODE"}</Text>
          </View>
          <ScrollView nestedScrollEnabled style={{ maxHeight: CODE_MAX_HEIGHT }}>
            <ScrollView horizontal nestedScrollEnabled contentContainerStyle={{ padding: metrics.space.md }}>
              <Text selectable style={text(metrics.font.small, { color: colors.text, mono: true, lineHeight: 20, flexShrink: 0 })}>{node.content || " "}</Text>
            </ScrollView>
          </ScrollView>
        </View>
      );
    }
    if (node.type === "quote") {
      return <View key={key} style={{ borderLeftWidth: 3, borderLeftColor: colors.borderStrong, paddingLeft: metrics.space.md, gap: metrics.space.sm, minWidth: 0 }}>{blockContent(node.children, colors)}</View>;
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
              <View style={{ flex: 1, minWidth: 0, gap: metrics.space.sm }}>{blockContent(item.children, colors)}</View>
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
                  <Text selectable style={text(metrics.font.small, { color: colors.text, weight: rowIndex === 0 ? "600" : "400", lineHeight: 20, textAlign: node.alignments[column] ?? "left" })}>{inlineContent(cell, colors)}</Text>
                </View>
              ))}
            </View>
          ))}
        </View>
      </ScrollView>
    );
  });
}

/** Drop into a View (not a Text); reparses when streamed content changes. */
export function MarkdownContent({ content }: { content: string }) {
  const colors = useCodexColors();
  const blocks = useMemo(() => parseMarkdown(content), [content]);
  return <View style={{ alignSelf: "stretch", maxWidth: "100%", minWidth: 0, gap: metrics.space.md }}>{blockContent(blocks, colors)}</View>;
}
