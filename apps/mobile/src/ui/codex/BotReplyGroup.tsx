import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

import { planReply, type ReplyPart } from "../../chat/bot-reply-plan.ts";
import type { BotTranscriptRow } from "./bot-transcript.ts";
import type { PluginClipboard } from "../../contracts/plugin-interactions.ts";
import { ChatReveal } from "./ChatEffects.tsx";
import { MessageTime } from "./ChatRows.tsx";
import { MarkdownBlock } from "./MarkdownBlock.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

interface Props {
  scope: { key: string };
  spaceKey: string;
  messageId: string;
  section?: BotTranscriptRow["section"];
  streaming?: boolean;
  content: string;
  time: number;
  truncated: boolean | undefined;
  name: string;
  renderAvatar: (size: number) => ReactNode;
  enter: boolean;
  linksEnabled: boolean;
  clipboard: PluginClipboard | null | undefined;
  notify: (message: string, tone: "success" | "warn") => void;
  children: ReactNode;
}

export function BotReplyGroup({ scope, spaceKey, messageId, content, time, truncated, name, renderAvatar,
  section, streaming, enter, linksEnabled, clipboard: adapter, notify, children }: Props) {
  const clipboard = adapter?.available === false ? null : adapter;
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const parts = useMemo(() => section?.parts ?? planReply({ scope: JSON.stringify([scope.key, spaceKey]), messageId,
    text: content, sourceRevision: content }).parts, [scope, spaceKey, messageId, content, section]);
  const head = section?.first ?? true;
  const tail = section?.last ?? true;
  const [selection, setSelection] = useState<ReplyPart | null>(null);
  const selected = selection && (parts.includes(selection) ? selection :
    streaming ? parts.find(part => part.key === selection.key) : null);
  const first = head ? parts[0] : undefined;
  const write = useCallback(async (value: string) => {
    try {
      if (!clipboard) throw new Error("剪贴板不可用");
      await clipboard.copy(value, Date.now() + 3_000);
    } catch (error) {
      notify("复制失败", "warn");
      throw error; // 让 CodeBlock 等到写入成功再显示已复制。
    }
  }, [clipboard, notify]);
  const copy = (part?: ReplyPart) => {
    setSelection(null);
    void write(part ? content.slice(part.start, part.end) : content).then(
      () => notify(truncated ? "已复制到剪贴板 · 仅复制已加载部分" : "已复制到剪贴板", "success"),
      () => undefined,
    );
  };
  const toggle = (part: ReplyPart) => setSelection(selected === part ? null : part);
  // screenEdges 和列表已留安全区及左右 16dp。只限制阅读列上限，补足列表的组间距。
  return <View accessibilityLiveRegion="none" style={{ width: "100%", maxWidth: 720, alignSelf: "center", gap: 5, marginTop: (head ? 16 : 5) - metrics.space.md }}>
    <ChatReveal enter={head && enter}>
      <View style={{ gap: 5 }}>
        {first?.layout === "wide" && <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View importantForAccessibility="no-hide-descendants">{renderAvatar(26)}</View>
          <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600", flexShrink: 1 })}>{name}</Text>
        </View>}
        {parts.map(part => {
          const beside = part.layout === "bubble";
          const wide = part.layout === "wide";
          const stretch = wide || part.nodes.some(node => node.type !== "paragraph");
          return <View key={part.key} style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
            {beside && <View accessible={part === first} accessibilityLabel={part === first ? name : undefined} style={{ width: 34 }}>
              {part === first ? renderAvatar(34) : null}
            </View>}
            <View style={{ flex: 1, minWidth: 0 }}>
              <Pressable accessible={false} onLongPress={clipboard ? () => toggle(part) : undefined} delayLongPress={320}
                style={{ alignSelf: stretch ? "stretch" : "flex-start", maxWidth: "100%", minWidth: 0,
                  ...(!wide && { backgroundColor: colors.bubblePeer, borderRadius: 16, borderTopLeftRadius: part === first ? 5 : 16,
                    paddingHorizontal: 13, paddingVertical: 9 }) }}>
                <MarkdownBlock nodes={part.nodes} linksEnabled={linksEnabled} selectable={false} onCopyCode={clipboard ? write : undefined} />
              </Pressable>
            </View>
          </View>;
        })}
        {tail && truncated && <Text style={text(fonts.tiny, { color: colors.warn })}>内容过长 · 已截断 · 仅复制已加载部分</Text>}
      </View>
    </ChatReveal>
    {tail && children}
    {parts.length > 0 && <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
      {clipboard && selected && [undefined, selected].map(part => <Pressable key={part ? "part" : "all"}
        accessibilityRole="button" onPress={() => copy(part)} style={{ minHeight: 44, justifyContent: "center" }}>
        <Text style={text(fonts.small, { color: colors.accent })}>{part ? "复制此段" : "复制整组"}</Text>
      </Pressable>)}
      {/* 操作挂在组尾，正文、链接和代码按钮保留独立的读屏焦点。 */}
      <Pressable accessible={!!clipboard} onLongPress={clipboard ? () => toggle(parts[0]!) : undefined} hitSlop={8}
        style={clipboard && (!tail || streaming) ? { width: "100%", minHeight: 1 } : undefined}
        accessibilityLabel={!tail || streaming ? "本节复制操作" : undefined}
        accessibilityActions={clipboard ? [{ name: "copy", label: "复制整组" },
          ...parts.map((_, i) => ({ name: `part-${i}`, label: `复制第 ${i + 1} 段` }))] : undefined}
        onAccessibilityAction={clipboard ? ({ nativeEvent: { actionName } }) => {
          if (actionName === "copy") copy();
          else {
            const part = parts.find((_, i) => actionName === `part-${i}`);
            if (part) copy(part);
          }
        } : undefined}>
        {tail && !streaming && <MessageTime time={time} />}
      </Pressable>
    </View>}
  </View>;
}
