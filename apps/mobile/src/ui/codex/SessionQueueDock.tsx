import { useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";

import type { QueuedMessageView } from "../../chat/queue.ts";
import { ComposerIconButton } from "./Composer.tsx";
import { ArrowUpIcon } from "./icons.tsx";
import { RotatingChevron } from "./Motion.tsx";
import { ActionButton, text } from "./Primitives.tsx";
import { SessionActionIcon } from "./SessionActionIcon.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

const MAX_MESSAGE_LENGTH = 4000;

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
  const [edit, setEdit] = useState<{ id: string; text: string } | null>(null);
  const editing = canUpdate && items.some((item) => item.id === edit?.id) ? edit : null;
  const multiple = items.length > 1;
  const open = !multiple || expanded || editing !== null;
  const label = `${items.length} 条待发送`;
  return <View style={{ backgroundColor: colors.bgSection, borderColor: colors.capsuleBorder, borderWidth: 1, borderRadius: 12,
    ...(attached && { marginHorizontal: metrics.space.xs, borderBottomWidth: 0, borderBottomLeftRadius: 0, borderBottomRightRadius: 0 }) }}>
    {multiple && <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: open, disabled: editing !== null }}
      disabled={editing !== null} onPress={() => setExpanded(!expanded)} style={({ pressed }) => ({
        minHeight: 44, flexDirection: "row", alignItems: "center", paddingHorizontal: metrics.space.md, gap: metrics.space.sm,
        backgroundColor: pressed ? colors.bgPill : "transparent" })}>
      <SessionActionIcon kind="queue" />
      <Text style={text(fonts.small, { color: colors.text, flex: 1 })}>{label}</Text>
      <RotatingChevron expanded={open} collapsedDeg={0} expandedDeg={180} color={colors.textSecondary} />
    </Pressable>}
    {open && <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled style={{ maxHeight: 184 }}>
      {items.map((item, index) => <View key={item.id} style={{ minHeight: 44, flexDirection: "row", alignItems: "center",
        paddingLeft: metrics.space.sm, gap: metrics.space.xs, borderTopWidth: multiple || index > 0 ? 1 : 0, borderTopColor: colors.hairline }}>
        {!multiple && <SessionActionIcon kind="queue" />}
        {editing?.id === item.id ? <View style={{ flex: 1, minWidth: 0, padding: metrics.space.xs }}>
          <TextInput accessibilityLabel="编辑待发送消息" value={editing.text} editable={!busy} multiline
            maxLength={MAX_MESSAGE_LENGTH} onChangeText={(value) => setEdit({ id: item.id, text: value })}
            style={{ color: colors.text, fontSize: fonts.body, minHeight: 44, maxHeight: 92, borderWidth: 1,
              borderColor: colors.border, borderRadius: 8, paddingHorizontal: metrics.space.sm }} />
          <View style={{ flexDirection: "row", justifyContent: "flex-end", flexWrap: "wrap", gap: metrics.space.xs }}>
            <ActionButton label="取消" size="sm" disabled={busy} onPress={() => setEdit(null)} />
            <ActionButton label="保存" size="sm" variant="primary" disabled={busy || !editing.text.trim() || editing.text.length > MAX_MESSAGE_LENGTH}
              onPress={() => onSave(item.id, editing.text, () => setEdit(null))} />
          </View>
        </View> : <>
          <Text accessibilityLabel={`待发送消息，${item.text}`} numberOfLines={1} ellipsizeMode="tail"
            style={text(fonts.small, { color: colors.text, flex: 1 })}>{item.text}</Text>
          {canUpdate && <>
            {item.textOnly === true && <ComposerIconButton label="编辑待发送消息" disabled={busy || editing !== null}
              onPress={() => setEdit({ id: item.id, text: item.text })}><SessionActionIcon kind="edit" /></ComposerIconButton>}
            <ComposerIconButton label="删除待发送消息" disabled={busy || editing !== null} onPress={() => onDelete(item)}>
              <SessionActionIcon kind="delete" />
            </ComposerIconButton>
            {item.target === "next-turn" && canSteer && <ComposerIconButton label="立即发送" hint="将消息介入当前回合"
              disabled={busy || editing !== null} onPress={() => onSendNow(item.id)}><ArrowUpIcon size={16} color={colors.online} /></ComposerIconButton>}
          </>}
        </>}
      </View>)}
    </ScrollView>}
  </View>;
}
