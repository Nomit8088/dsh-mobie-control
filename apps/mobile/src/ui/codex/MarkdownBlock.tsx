import { Text, View } from "react-native";

import { CodeBlock } from "./CodeBlock.tsx";
import { parseMarkdown } from "./markdown.ts";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

/** Renders the markdown subset produced by {@link parseMarkdown}. */
export function MarkdownBlock({ source }: { source: string }) {
  const colors = useCodexColors();
  const blocks = parseMarkdown(source);
  if (blocks.length === 0) return null;
  return <View style={{ gap: metrics.space.xs }}>
    {blocks.map((block, index) => {
      if (block.type === "code") return <CodeBlock key={index} language={block.language} code={block.text} />;
      if (block.type === "heading") {
        return <Text key={index} selectable style={text(metrics.font.title, { color: colors.text, weight: "700" })}>{block.text}</Text>;
      }
      return <Text key={index} selectable style={text(metrics.font.body, { color: colors.text })}>{block.text}</Text>;
    })}
  </View>;
}
