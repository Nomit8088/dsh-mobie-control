import { useState, type ReactNode } from "react";
import { Pressable, Text, TextInput, View } from "react-native";

import type { QueuedMessageView } from "../../chat/queue.ts";
import { decodeQuotes, encodeQuotes, quotePreview } from "../../chat/quote-cards.ts";
import { QuoteCards } from "./QuoteCards.tsx";
import { ArrowUpIcon, PencilIcon, TrashIcon } from "./icons.tsx";
import { RotatingChevron } from "./Motion.tsx";
import { ActionButton, text } from "./Primitives.tsx";
import { SessionActionIcon } from "./SessionActionIcon.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

const MAX_MESSAGE_LENGTH = 4000;
const TARGET_HINT: Record<QueuedMessageView["target"], string> = {
  "next-turn": "当前回合结束后发送",
  "next-step": "当前步骤结束后发送",
};

/** A 44dp touch target around a round control, so the row can stay compact. */
function RowButton({ label, hint, disabled, onPress, filled = false, children }: {
  label: string;
  hint?: string;
  disabled: boolean;
  onPress: () => void;
  filled?: boolean;
  children: ReactNode;
}) {
  const colors = useCodexColors();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint}
    accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} hitSlop={2}
    style={({ pressed }) => ({ width: 44, height: 44, alignItems: "center", justifyContent: "center", opacity: disabled ? 0.42 : pressed ? 0.7 : 1 })}>
    <View style={{ width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center",
      backgroundColor: filled ? colors.text : "transparent" }}>{children}</View>
  </Pressable>;
}

export function SessionQueueDock({ items, busy, canUpdate, canSteer, onSave, onDelete, onSendNow, attached = true }: {
  items: readonly QueuedMessageView[];
  attached?: boolean;
  busy: boolean;
  canUpdate: boolean;
  canSteer: boolean;
  onSave: (id: string, value: string, done: () => void) => void;
  onDelete: (item: QueuedMessageView) => void;
  onSendNow: (id: string) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [expanded, setExpanded] = useState(false);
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
  const open = !multiple || expanded;
  const label = `${items.length} 条待发送`;
  const closeCard = () => { setOpenId(null); setEdit(null); };
  const canSendNow = (item: QueuedMessageView) => canUpdate && item.target === "next-turn" && canSteer;
  const canEdit = (item: QueuedMessageView) => canUpdate && item.textOnly === true;

  return <View style={{ backgroundColor: colors.capsule, borderColor: colors.capsuleBorder, borderWidth: 1, borderRadius: metrics.radius.card,
    overflow: "hidden",
    ...(attached && { marginHorizontal: metrics.space.md, borderBottomWidth: 0, borderBottomLeftRadius: 0, borderBottomRightRadius: 0 }) }}>
    {multiple && <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: open }}
      onPress={() => setExpanded(!expanded)} style={({ pressed }) => ({
        minHeight: 44, flexDirection: "row", alignItems: "center", paddingHorizontal: metrics.space.md, gap: metrics.space.sm,
        backgroundColor: pressed ? colors.bgPill : "transparent" })}>
      <SessionActionIcon kind="queue" />
      <Text style={text(fonts.small, { color: colors.text, flex: 1, weight: "600" })}>{label}</Text>
      <RotatingChevron expanded={open} collapsedDeg={0} expandedDeg={180} color={colors.textSecondary} />
    </Pressable>}
    {open && items.map((item, index) => <View key={item.id} style={{ minHeight: 52, flexDirection: "row", alignItems: "center",
      paddingLeft: metrics.space.xs, borderTopWidth: multiple || index > 0 ? 1 : 0, borderTopColor: colors.border }}>
      <Pressable accessibilityRole="button" accessibilityLabel={`待发送消息，${quotePreview(item.text)}`} accessibilityHint="查看完整内容"
        onPress={() => { setEdit(null); setOpenId(item.id); }}
        style={({ pressed }) => ({ flex: 1, minWidth: 0, minHeight: 52, flexDirection: "row", alignItems: "center", gap: metrics.space.sm,
          paddingLeft: metrics.space.sm, paddingVertical: metrics.space.sm, opacity: pressed ? 0.7 : 1 })}>
        {!multiple && <SessionActionIcon kind="queue" />}
        <Text numberOfLines={2} ellipsizeMode="tail"
          style={text(fonts.small, { color: colors.text, flex: 1, lineHeight: Math.round(fonts.small * 1.4) })}>{quotePreview(item.text)}</Text>
      </Pressable>
      {canEdit(item) && <RowButton label="编辑待发送消息" disabled={busy} onPress={() => { beginEdit(item.text); setOpenId(item.id); }}>
        <PencilIcon size={16} color={colors.textSecondary} />
      </RowButton>}
      {canUpdate && <RowButton label="删除待发送消息" disabled={busy} onPress={() => onDelete(item)}>
        <TrashIcon size={16} color={colors.danger} />
      </RowButton>}
      {canSendNow(item) && <RowButton label="立即发送" hint="将消息介入当前回合" disabled={busy} filled onPress={() => onSendNow(item.id)}>
        <ArrowUpIcon size={15} color={colors.invert} />
      </RowButton>}
    </View>)}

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
            {canSendNow(opened) && <ActionButton label="立即发送" variant="primary" disabled={busy}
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
