import { useMemo, useState } from "react";
import { FlatList, Share, Text, View } from "react-native";
import { planReply } from "../../chat/bot-reply-plan.ts";
import { replyRows } from "../../chat/bot-reply-view.ts";
import type { PluginClipboard } from "../../contracts/plugin-interactions.ts";
import type { BotChatMessage } from "../../store/bot-store.ts";
import { MarkdownBlock } from "./MarkdownBlock.tsx";
import { ParagraphActions } from "./ParagraphActions.tsx";
import { text } from "./Primitives.tsx";
import { CodexSheet, SheetRow } from "./Sheet.tsx";
import { useCodexColors, useCodexFonts } from "./tokens.ts";

export function PrivateReplyMenu({ message, scope, onClose, onQuote, clipboard, notify, linksEnabled }: {
  message: BotChatMessage;
  scope: string;
  onClose: () => void;
  onQuote: ((value: string, start: number) => void) | undefined;
  clipboard: PluginClipboard | undefined | null;
  notify: (message: string, tone: "success" | "warn") => void;
  linksEnabled: boolean;
}) {
  const [reading, setReading] = useState(false);
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { text: value, messageId, truncated } = message;
  const rows = useMemo(() => !reading ? [] : replyRows({ key: messageId, kind: "message" },
    planReply({ messageId, text: value, sourceRevision: value, scope })).reverse(), [reading, value, messageId, scope]);
  const copy = !clipboard || clipboard.available === false ? undefined : (content: string) => {
    const result = clipboard.copy(content, Date.now() + 3000);
    void result.then(() => notify(truncated ? "已复制 · 仅限已加载部分" : "已复制到剪贴板", "success"), () => notify("复制失败", "warn"));
    return result;
  };
  const quote = onQuote && ((content: string, start: number) => { onQuote(content, start); onClose(); });
  return <CodexSheet visible bottomInset={0} onClose={onClose} title={reading ? "单独阅读" : "回复操作"} scroll={!reading}>
    {truncated && <Text style={text(fonts.small, { paddingHorizontal: 16, color: colors.warn })}>回复已截断，仅包含已加载部分</Text>}
    {reading ? <FlatList data={rows} keyExtractor={row => row.key} style={{ flexShrink: 1 }}
      contentContainerStyle={{ padding: 16, maxWidth: 660, width: "100%", alignSelf: "center", gap: 10 }}
      renderItem={({ item }) => <View style={{ gap: 10 }}>{item.section?.parts.map(part =>
        <ParagraphActions key={part.key} text={value.slice(part.start, part.end)} sourceOffsets onCopy={copy}
          onQuote={quote && ((content, start = 0) => quote(content, part.start + start))}>
          <MarkdownBlock nodes={part.nodes} linksEnabled={linksEnabled} selectable={false} onCopyCode={copy} />
        </ParagraphActions>)}</View>} /> : <>
      <SheetRow title="单独阅读" onPress={() => setReading(true)} />
      {copy ? <SheetRow title="复制回复" onPress={() => { void copy(value); onClose(); }} />
        : <SheetRow title="分享回复" onPress={() => { void Share.share({ message: value }).catch(() => notify("无法分享回复", "warn")); }} />}
      {quote && <SheetRow title="引用回复" onPress={() => quote(value, 0)} />}
    </>}
  </CodexSheet>;
}
