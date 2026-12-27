import { useCallback, useMemo, type ReactNode } from "react";
import { Pressable, Text, useWindowDimensions, View } from "react-native";

import { planReply } from "../../chat/bot-reply-plan.ts";
import type { BotTranscriptRow } from "./bot-transcript.ts";
import type { PluginClipboard } from "../../contracts/plugin-interactions.ts";
import { ChatReveal } from "./ChatEffects.tsx";
import { MoreIcon } from "./icons.tsx";
import { BubbleAction, MessageTime } from "./ChatRows.tsx";
import { ParagraphActions } from "./ParagraphActions.tsx";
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
  onQuote?: ((value: string, start: number) => void) | undefined;
  onMore?: (() => void) | undefined;
  onSelectionChange?: ((open: boolean) => void) | undefined;
  steps?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}

export function BotReplyGroup({ scope, spaceKey, messageId, content, time, truncated, name, renderAvatar,
  section, streaming, enter, linksEnabled, clipboard: adapter, notify, onQuote, onMore, onSelectionChange, steps, actions, children }: Props) {
  const clipboard = adapter?.available === false ? null : adapter;
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const narrow = useWindowDimensions().width <= 370;
  const avatarSize = narrow ? 32 : 34;
  const gutter = narrow ? 8 : 9;
  const parts = useMemo(() => section?.parts ?? planReply({ scope: JSON.stringify([scope.key, spaceKey]), messageId,
    text: content, sourceRevision: content }).parts, [scope, spaceKey, messageId, content, section]);
  const head = section?.first ?? true;
  const tail = section?.last ?? true;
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
  const copy = (value = content) => {
    void write(value).then(
      () => notify(truncated ? "已复制到剪贴板 · 仅复制已加载部分" : "已复制到剪贴板", "success"),
      () => undefined,
    );
  };
  // The list owns the insets. A wide section releases the full avatar column.
  return <View accessibilityLiveRegion="none" style={{ width: "100%", maxWidth: 660, alignSelf: "center", gap: 5, marginTop: (head ? 16 : 5) - metrics.space.md }}>
    <ChatReveal enter={head && enter}>
      <View style={{ gap: 5 }}>
        {head && (!first || first.layout === "wide") && <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View importantForAccessibility="no-hide-descendants">{renderAvatar(29)}</View>
          <Text style={text(fonts.small + 1, { color: colors.text, weight: "600", flexShrink: 1 })}>{name}</Text>
        </View>}
        {head && steps}
        {head && streaming && !first && <Text style={text(fonts.small, { color: colors.textSecondary })}>正在组织回答…</Text>}
        {parts.map(part => {
          const beside = part.layout === "bubble";
          const wide = part.layout === "wide";
          const stretch = wide || part.nodes.some(node => node.type !== "paragraph");
          return <View key={part.key} style={{ flexDirection: "row", alignItems: "flex-start", gap: gutter }}>
            {beside && <View accessible={part === first} accessibilityLabel={part === first ? name : undefined} style={{ width: avatarSize }}>
              {part === first ? renderAvatar(avatarSize) : null}
            </View>}
            <View style={{ flex: 1, minWidth: 0 }}>
              <View style={{ alignSelf: stretch ? "stretch" : "flex-start", maxWidth: "100%", minWidth: 0,
                  ...(!wide && { backgroundColor: colors.bubblePeer, borderRadius: 16, borderTopLeftRadius: part === first ? 5 : 16,
                    paddingHorizontal: 13, paddingVertical: 9 }) }}>
                <ParagraphActions sourceOffsets text={content.slice(part.start, part.end)} onCopy={clipboard ? copy : undefined}
                  onSelectionChange={onSelectionChange}
                  onQuote={onQuote && ((value, offset = 0) => onQuote(value, part.start + offset))}>
                  <MarkdownBlock nodes={part.nodes} linksEnabled={linksEnabled} selectable={false} onCopyCode={clipboard ? write : undefined} />
                </ParagraphActions>
              </View>
            </View>
          </View>;
        })}
        {tail && truncated && <Text style={text(fonts.tiny, { color: colors.warn })}>内容过长 · 已截断 · 仅复制已加载部分</Text>}
      </View>
    </ChatReveal>
    {tail && children}
    {!parts.length && tail && !streaming && actions}
    {parts.length > 0 && <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center",
      paddingLeft: parts.at(-1)?.layout === "bubble" ? avatarSize + gutter : 0 }}>
      {tail && !streaming && actions}
      {clipboard && tail && !streaming && <BubbleAction kind="copy" accessibilityLabel={truncated ? "复制本轮已加载部分" : "复制本轮完整回答"} onPress={() => copy()} />}
      {onQuote && tail && !streaming && <BubbleAction kind="quote" accessibilityLabel={truncated ? "引用本轮已加载部分" : "引用本轮回答"} onPress={() => onQuote(content, 0)} />}
      {onMore && tail && !streaming && <Pressable accessibilityRole="button" accessibilityLabel="回复更多操作" onPress={onMore}
        style={({ pressed }) => ({ width: 44, height: 44, justifyContent: "center", alignItems: "center", borderRadius: 8,
          backgroundColor: pressed ? colors.bgRow : "transparent" })}>
        <MoreIcon size={20} color={colors.textSecondary} />
      </Pressable>}
      {/* 操作挂在组尾，正文、链接和代码按钮保留独立的读屏焦点。 */}
      <Pressable accessible={!!clipboard} style={{ marginLeft: "auto", justifyContent: "center", minHeight: tail && !streaming ? 44 : 1 }}
        accessibilityLabel={!tail || streaming ? "本节复制操作" : undefined}
        accessibilityActions={clipboard ? [{ name: "copy", label: "复制整组" },
          ...parts.map((_, i) => ({ name: `part-${i}`, label: `复制第 ${i + 1} 段` }))] : undefined}
        onAccessibilityAction={clipboard ? ({ nativeEvent: { actionName } }) => {
          if (actionName === "copy") copy();
          else {
            const part = parts.find((_, i) => actionName === `part-${i}`);
            if (part) copy(content.slice(part.start, part.end));
          }
        } : undefined}>
        {tail && !streaming && <MessageTime time={time} />}
      </Pressable>
    </View>}
  </View>;
}
