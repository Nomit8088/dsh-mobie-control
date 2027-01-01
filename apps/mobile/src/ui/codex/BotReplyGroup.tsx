import { useCallback, useMemo, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

import { planReply } from "../../chat/bot-reply-plan.ts";
import type { BotTranscriptRow } from "./bot-transcript.ts";
import type { PluginClipboard } from "../../contracts/plugin-interactions.ts";
import { ChatReveal } from "./ChatEffects.tsx";
import { MoreIcon } from "./icons.tsx";
import { BubbleAction } from "./ChatRows.tsx";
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
  detailed?: boolean;
  taskCard?: boolean;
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

export function BotReplyGroup({ scope, spaceKey, messageId, content, truncated, name, renderAvatar,
  section, streaming, detailed, taskCard, enter, linksEnabled, clipboard: adapter, notify, onQuote, onMore, onSelectionChange, steps, actions, children }: Props) {
  const clipboard = adapter?.available === false ? null : adapter;
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const parts = useMemo(() => section?.parts ?? planReply({ scope: JSON.stringify([scope.key, spaceKey]), messageId,
    text: content, sourceRevision: content }).parts, [scope, spaceKey, messageId, content, section]);
  const head = section?.first ?? true;
  const tail = section?.last ?? true;
  const wide = detailed || taskCard || content.length > 43 || parts.some(part => part.layout === "wide" || part.kind !== "text");
  const tools = wide && !taskCard;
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
  return <View accessibilityLiveRegion="none" style={{ width: "100%", maxWidth: 660, alignSelf: "center", marginTop: (head ? 16 : 8) - metrics.space.md }}>
    <ChatReveal enter={head && enter}>
      <View style={{ gap: wide ? 8 : 6 }}>
        {head && (wide || !parts.length) && <View style={{ flexDirection: "row", alignItems: "center", gap: 4, marginLeft: -2, marginBottom: -2 }}>
          <View importantForAccessibility="no-hide-descendants">{renderAvatar(28)}</View>
          <Text accessibilityActions={onMore ? [{ name: "longpress", label: "回复操作" }] : undefined}
            onAccessibilityAction={event => { if (event.nativeEvent.actionName === "longpress") onMore?.(); }}
            style={text(fonts.small, { color: colors.text, weight: "600", flexShrink: 1 })}>{name}</Text>
        </View>}
        {head && steps}
        {head && streaming && !parts.length && <Text style={text(fonts.small, { color: colors.textSecondary })}>正在组织回答…</Text>}
        {parts.map((part, index) => {
          const first = head && !index;
          const stretch = wide || part.nodes.some(node => node.type !== "paragraph");
          return <View key={part.key} style={{ flexDirection: "row", alignItems: "flex-start", gap: 7 }}>
            {!wide && <View accessible={first} accessibilityLabel={first ? name : undefined} style={{ width: 34 }}
              accessibilityActions={first && onMore ? [{ name: "longpress", label: "回复操作" }] : undefined}
              onAccessibilityAction={event => { if (event.nativeEvent.actionName === "longpress") onMore?.(); }}>
              {first ? renderAvatar(34) : null}
            </View>}
            <View style={{ flex: 1, minWidth: 0, marginRight: wide ? 0 : 7 }}>
              <View style={{ alignSelf: stretch ? "stretch" : "flex-start", maxWidth: "100%", minWidth: 0,
                  ...(!wide && { backgroundColor: colors.bubblePeer, borderRadius: 17, borderTopLeftRadius: first ? 6 : 17,
                    paddingHorizontal: 14, paddingVertical: 10 }) }}>
                <ParagraphActions sourceOffsets text={content.slice(part.start, part.end)} onCopy={clipboard ? copy : undefined}
                  onMenu={streaming ? undefined : onMore}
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
    {parts.length > 0 && tail && !streaming && <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center",
      paddingLeft: wide ? 0 : 41 }}>
      {actions}
      {tools && clipboard && <BubbleAction compact kind="copy" accessibilityLabel={truncated ? "复制本轮已加载部分" : "复制本轮完整回答"} onPress={() => copy()}
        accessibilityActions={[{ name: "copy", label: "复制整组" },
          ...parts.map((_, i) => ({ name: `part-${i}`, label: `复制第 ${i + 1} 段` }))]}
        onAccessibilityAction={({ nativeEvent: { actionName } }) => {
          if (actionName === "copy") copy();
          else {
            const part = parts.find((_, i) => actionName === `part-${i}`);
            if (part) copy(content.slice(part.start, part.end));
          }
        }} />}
      {tools && onQuote && <BubbleAction compact kind="quote" accessibilityLabel={truncated ? "引用本轮已加载部分" : "引用本轮回答"} onPress={() => onQuote(content, 0)} />}
      {tools && onMore && <Pressable accessibilityRole="button" accessibilityLabel="回复更多操作" onPress={onMore} hitSlop={5}
        style={({ pressed }) => ({ width: 34, height: 34, justifyContent: "center", alignItems: "center", borderRadius: 8,
          backgroundColor: pressed ? colors.bgRow : "transparent" })}>
        <MoreIcon size={17} color={colors.textSecondary} />
      </Pressable>}
    </View>}
  </View>;
}
