import { useState } from "react";
import { Keyboard, Pressable, ScrollView, Text, TextInput, View } from "react-native";

import type { QueuedMessageView } from "../../chat/queue.ts";
import { decodeQuotes, encodeQuotes, quotePreview } from "../../chat/quote-cards.ts";
import { QuoteCards } from "./QuoteCards.tsx";
import { ChevronRightIcon, InterveneIcon, QueueIcon } from "./icons.tsx";
import { RotatingChevron } from "./Motion.tsx";
import { ActionButton, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

const MAX_MESSAGE_LENGTH = 4000;
const TARGET_HINT: Record<QueuedMessageView["target"], string> = {
  "next-turn": "当前回合结束后发送",
  "next-step": "当前步骤结束后发送",
};

export function SessionQueueDock({ items, busy, canUpdate, canSteer, onSave, onDelete, onSendNow, attached = true, running = canSteer, keyboardOpen, short }: {
  items: readonly QueuedMessageView[];
  attached?: boolean;
  busy: boolean;
  canUpdate: boolean;
  canSteer: boolean;
  running?: boolean;
  keyboardOpen?: boolean;
  short?: boolean;
  onSave: (id: string, value: string, done: () => void) => void;
  onDelete: (item: QueuedMessageView) => void;
  onSendNow: (id: string) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [showList, setShowList] = useState(items.length === 1);
  const expanded = showList && !keyboardOpen;
  const [openId, setOpenId] = useState<string | null>(null);
  const [edit, setEdit] = useState<({ original: string; prefix: string } & ReturnType<typeof decodeQuotes>) | null>(null);
  const beginEdit = (original: string) => {
    const { text, quotes } = decodeQuotes(original);
    const prefix = quotes.length && original.startsWith("/") ? original.slice(0, original.indexOf("\n") + 1) : "";
    setEdit({ original, prefix, text: text.slice(prefix.length), quotes });
  };
  // The card follows the live queue: once the host sends or removes the message it closes by itself.
  const opened = items.find((item) => item.id === openId) ?? null;
  const editing = opened !== null && canUpdate && edit ? edit.prefix + encodeQuotes(edit.text, edit.quotes) : null;
  const shown = decodeQuotes(opened?.text ?? "");
  const changed = opened?.text !== edit?.original || !opened?.textOnly;
  const multiple = items.length > 1;
  const label = `${running ? "排队中" : "待发送"} · ${items.length}`;
  const closeCard = () => { setOpenId(null); setEdit(null); };
  const canSendNow = (item: QueuedMessageView) => canUpdate && item.target === "next-turn" && canSteer;
  const canEdit = (item: QueuedMessageView) => canUpdate && item.textOnly === true;

  return <View style={{ backgroundColor: colors.bg, borderColor: colors.border, borderWidth: 1, borderRadius: metrics.radius.card,
    overflow: "hidden", marginBottom: attached ? metrics.space.sm : 0 }}>
    <Pressable accessibilityRole="button" accessibilityLabel={`电脑发送队列，${label}`} accessibilityState={{ expanded }}
      onPress={() => { if (keyboardOpen) Keyboard.dismiss(); setShowList(!expanded); }} style={({ pressed }) => ({
        minHeight: 44, flexDirection: "row", alignItems: "center", paddingHorizontal: metrics.space.md, gap: metrics.space.sm,
        backgroundColor: pressed ? colors.bgPill : "transparent" })}>
      <QueueIcon size={17} color={colors.textSecondary} />
      <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.text, flex: 1, weight: "600" })}>{label}</Text>
      {multiple && <Text style={text(fonts.tiny, { color: colors.textSecondary })}>按电脑顺序</Text>}
      <RotatingChevron expanded={expanded} collapsedDeg={0} expandedDeg={180} color={colors.textSecondary} />
    </Pressable>
    {expanded && <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ maxHeight: !attached ? 320 : short ? 56 : 144 }}>
      {items.map((item, index) => {
        const preview = quotePreview(item.text);
        const openItem = (edit: boolean) => { if (edit) beginEdit(item.text); else setEdit(null); setOpenId(item.id); };
        const editable = canEdit(item) && !busy;
        const removable = canUpdate && !busy;
        return <View key={item.id} style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: metrics.space.md,
          borderTopWidth: index > 0 ? 1 : 0, borderTopColor: colors.hairline }}>
          <Pressable accessibilityRole="button" accessibilityLabel={`第 ${index + 1} 条，${TARGET_HINT[item.target]}，${preview}`}
            accessibilityHint={canUpdate ? "查看完整内容并管理消息" : "查看完整内容"}
            accessibilityActions={[...(editable ? [{ name: "edit", label: "编辑待发送消息" }] : []),
              ...(removable ? [{ name: "delete", label: "删除待发送消息" }] : [])]}
            onAccessibilityAction={({ nativeEvent: { actionName } }) => {
              if (actionName === "edit" && editable) openItem(true);
              if (actionName === "delete" && removable) onDelete(item);
            }} onPress={() => openItem(false)}
            style={({ pressed }) => ({ flex: 1, minWidth: 0, minHeight: 44, flexDirection: "row", alignItems: "center", gap: metrics.space.sm,
              paddingVertical: metrics.space.xs, opacity: pressed ? 0.7 : 1 })}>
            {multiple && <Text style={text(fonts.tiny, { color: colors.textTertiary, weight: "600" })}>{index + 1}</Text>}
            <Text numberOfLines={2} style={text(fonts.small, { color: colors.text, flex: 1, lineHeight: Math.round(fonts.small * 1.45) })}>{preview}</Text>
            {item.target === "next-step" && <Text style={text(fonts.tiny, { color: colors.replyActionInk })}>下一步</Text>}
            {!canSendNow(item) && <ChevronRightIcon size={13} color={colors.textSecondary} />}
          </Pressable>
          {canSendNow(item) && <Pressable accessibilityRole="button" accessibilityLabel={`立即介入，第 ${index + 1} 条`}
            accessibilityHint="把这条消息交给正在运行的回合" accessibilityState={{ disabled: busy }} disabled={busy} onPress={() => onSendNow(item.id)}
            style={({ pressed }) => ({ minHeight: 44, maxWidth: "55%", paddingLeft: metrics.space.sm, gap: metrics.space.xs,
              alignItems: "center", flexDirection: "row", opacity: busy ? 0.42 : pressed ? 0.7 : 1 })}>
            <InterveneIcon size={17} color={colors.replyActionInk} />
            <Text style={text(fonts.small, { color: colors.replyActionInk, weight: "600", flexShrink: 1 })}>立即介入</Text>
          </Pressable>}
        </View>;
      })}
    </ScrollView>}

    <CodexSheet visible={opened !== null} onClose={closeCard} title="待发送消息" subtitle={opened ? TARGET_HINT[opened.target] : undefined}
      bottomInset={0} avoidKeyboard>
      {opened && <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
        {editing === null || !edit ? <>
          <View style={{ backgroundColor: colors.bgRow, borderRadius: metrics.radius.card, borderWidth: 1, borderColor: colors.border,
            padding: metrics.space.md }}>
            {shown.quotes.length > 0 && <QuoteCards quotes={shown.quotes} />}
            {!!shown.text && <Text selectable style={text(fonts.body, { color: colors.text, lineHeight: Math.round(fonts.body * 1.5) })}>{shown.text}</Text>}
          </View>
          {canUpdate && opened.textOnly !== true && <Text style={text(fonts.small, { color: colors.textSecondary })}>
            此消息含非文本内容，无法在手机上编辑。
          </Text>}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
            {canUpdate && <ActionButton label="删除" variant="danger" disabled={busy} onPress={() => onDelete(opened)} />}
            {canEdit(opened) && <ActionButton label="编辑" disabled={busy} onPress={() => beginEdit(opened.text)} />}
            {canSendNow(opened) && <ActionButton label="立即介入" variant="primary" disabled={busy}
              onPress={() => { closeCard(); onSendNow(opened.id); }} />}
          </View>
        </> : <>
          {!!edit.prefix && <Text style={text(fonts.small, { color: colors.textSecondary })}>{edit.prefix.trim()}</Text>}
          {edit.quotes.length > 0 && <QuoteCards quotes={edit.quotes} onRemove={index => {
            if (!busy) setEdit({ ...edit, quotes: edit.quotes.filter((_, i) => i !== index) });
          }} />}
          <TextInput accessibilityLabel="编辑待发送消息" value={edit.text} editable={!busy} multiline autoFocus
            maxLength={MAX_MESSAGE_LENGTH} onChangeText={value => setEdit({ ...edit, text: value })} textAlignVertical="top"
            style={{ color: colors.text, fontSize: fonts.body, minHeight: 140, maxHeight: 280, borderWidth: 1, borderColor: colors.border,
              borderRadius: metrics.radius.card, backgroundColor: colors.bgRow, padding: metrics.space.md }} />
          <Text style={text(fonts.tiny, { color: editing.length >= MAX_MESSAGE_LENGTH ? colors.warn : colors.textSecondary, textAlign: "right" })}>
            {editing.length}/{MAX_MESSAGE_LENGTH}
          </Text>
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: metrics.space.sm }}>
            <ActionButton label="取消" disabled={busy} onPress={() => setEdit(null)} />
            <ActionButton label="保存" variant="primary" disabled={busy || changed || !editing.trim() || editing.length > MAX_MESSAGE_LENGTH}
              onPress={() => onSave(opened.id, editing, closeCard)} />
          </View>
          {changed && <Text style={text(fonts.small, { color: colors.textSecondary })}>消息已在其他端更新，取消编辑后可查看新内容。</Text>}
        </>}
      </View>}
    </CodexSheet>
  </View>;
}
