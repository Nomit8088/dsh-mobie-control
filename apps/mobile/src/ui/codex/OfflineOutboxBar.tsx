import { useRef, useState } from "react";
import { Keyboard, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { OFFLINE_OUTBOX_LIMITS, type OfflineOutboxItem } from "../../store/platform-outbox.ts";
import { ChevronRightIcon, DraftIcon, GripIcon } from "./icons.tsx";
import { RotatingChevron, useHaptics } from "./Motion.tsx";
import { ActionButton, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export function OfflineOutboxBar({ mode, items, canSend = false, busy = false, sendingId = null, unknownIds,
  onConfirmSend, onEdit, onRemove, onMove, running = false, keyboardOpen, short }: {
  mode: "offline" | "confirm";
  items: readonly OfflineOutboxItem[];
  canSend?: boolean;
  busy?: boolean;
  running?: boolean;
  keyboardOpen?: boolean;
  short?: boolean;
  sendingId?: string | null;
  unknownIds?: ReadonlySet<string> | undefined;
  onConfirmSend?: ((item: OfflineOutboxItem) => void) | undefined;
  onEdit: (itemId: string, nextText: string) => boolean;
  onRemove: (itemId: string) => void;
  onMove: (itemId: string, targetId: string) => boolean;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const haptic = useHaptics();
  const [showList, setShowList] = useState(true);
  const expanded = showList && !keyboardOpen;
  const [opened, setOpened] = useState<OfflineOutboxItem | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  const frames = useRef(new Map<string, { y: number; height: number }>());
  const drag = useRef<{ id: string; pageY: number; list: typeof items } | null>(null);
  if (!items.length) return null;

  const locked = busy || sendingId !== null;
  const canConfirm = mode === "confirm" && canSend && !!onConfirmSend;
  const hint = mode === "offline" ? "恢复后需确认" : canConfirm ? "请逐条确认" : "暂不可发送";
  const title = `本机待发 · ${items.length}`;
  const index = opened ? items.findIndex(item => item.id === opened.id) : -1;
  const current = items[index];
  const changed = current !== opened;
  const unknown = current && unknownIds?.has(current.id);
  const close = () => { setOpened(null); setEditing(null); };
  const move = (item: OfflineOutboxItem, to: number) => {
    const destination = items[to];
    if (!locked && destination && onMove(item.id, destination.id)) haptic("selection");
  };
  const dragIndex = (pageY: number) => {
    const start = drag.current;
    if (!start || start.list !== items) return -1;
    const frame = frames.current.get(start.id);
    if (!frame) return -1;
    const y = frame.y + frame.height / 2 + pageY - start.pageY;
    const hit = items.findIndex(item => {
      const row = frames.current.get(item.id);
      return row && y < row.y + row.height;
    });
    return hit < 0 ? items.length - 1 : hit;
  };
  const cancelDrag = () => { drag.current = null; setTarget(null); };
  return <View style={{ marginHorizontal: metrics.space.md, marginVertical: metrics.space.xs,
    borderWidth: 1, borderColor: colors.border, borderRadius: metrics.radius.card, overflow: "hidden", backgroundColor: colors.bg }}>
    <Pressable accessibilityRole="button" accessibilityLabel={`${title}，${hint}`} accessibilityState={{ expanded }}
      onPress={() => { if (keyboardOpen) Keyboard.dismiss(); setShowList(!expanded); }}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", minHeight: 44, gap: metrics.space.sm,
        paddingHorizontal: metrics.space.md, backgroundColor: pressed ? colors.bgRow : colors.bg })}>
      <DraftIcon size={17} color={colors.textSecondary} />
      <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>{title}</Text>
      <Text style={text(fonts.tiny, { color: colors.textSecondary, flex: 1 })}>{hint}</Text>
      <RotatingChevron expanded={expanded} collapsedDeg={0} expandedDeg={180} color={colors.textSecondary} />
    </Pressable>
    {expanded && <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" scrollEnabled={target === null} style={{ maxHeight: short ? 56 : 144 }}>
      {items.map((item, i) => {
        const isUnknown = unknownIds?.has(item.id);
        const action = sendingId === item.id ? "发送中…" : isUnknown ? "待核实" : canConfirm ? "确认发送" : "查看";
        return <View key={item.id} onLayout={({ nativeEvent }) => { frames.current.set(item.id, nativeEvent.layout); }}
          style={{ flexDirection: "row", alignItems: "center", paddingRight: metrics.space.md, paddingLeft: items.length === 1 ? metrics.space.md : 0,
            minHeight: 48, backgroundColor: target === item.id ? colors.v2Tint : colors.bg,
            borderTopWidth: i === 0 ? 0 : 1, borderTopColor: colors.hairline }}>
          {items.length > 1 && <View accessible accessibilityRole="adjustable" accessibilityLabel={`移动第 ${i + 1} 条待发消息，${item.text.slice(0, 32)}`}
            accessibilityValue={{ min: 1, max: items.length, now: i + 1 }} accessibilityState={{ disabled: locked }}
            accessibilityActions={[...(i > 0 ? [{ name: "decrement", label: "向上移动" }] : []),
              ...(i < items.length - 1 ? [{ name: "increment", label: "向下移动" }] : [])]}
            onAccessibilityAction={({ nativeEvent: { actionName } }) => {
              if (actionName === "decrement") move(item, i - 1);
              if (actionName === "increment") move(item, i + 1);
            }}
            onStartShouldSetResponder={() => !locked}
            onResponderGrant={event => { drag.current = { id: item.id, pageY: event.nativeEvent.pageY, list: items }; setTarget(item.id); }}
            onResponderMove={event => setTarget(items[dragIndex(event.nativeEvent.pageY)]?.id ?? null)}
            onResponderRelease={event => { move(item, dragIndex(event.nativeEvent.pageY)); cancelDrag(); }}
            onResponderTerminationRequest={() => false} onResponderTerminate={cancelDrag}
            style={{ width: 44, minHeight: 48, alignItems: "center", justifyContent: "center", opacity: locked ? 0.42 : 1 }}>
            <GripIcon size={16} color={colors.textSecondary} />
          </View>}
          <Pressable accessibilityRole="button" accessibilityLabel={`第 ${i + 1} 条，${item.text}，${action}`} accessibilityHint="查看完整内容和操作"
            onPress={() => { setOpened(item); setEditing(null); }}
            style={({ pressed }) => ({ flex: 1, minWidth: 0, minHeight: 48, flexDirection: "row", alignItems: "center", gap: metrics.space.xs,
              paddingVertical: metrics.space.xs, opacity: pressed ? 0.7 : 1 })}>
            <Text numberOfLines={2} style={text(fonts.small, { color: colors.text, flex: 1 })}>{item.text}</Text>
            <Text style={text(fonts.small, { color: isUnknown ? colors.warn : colors.replyActionInk, weight: "600", maxWidth: "50%" })}>{action}</Text>
            <ChevronRightIcon size={12} color={colors.textSecondary} />
          </Pressable>
        </View>;
      })}
    </ScrollView>}
    <CodexSheet visible={!!current} onClose={close} title="本机待发" subtitle={`第 ${index + 1} 条 · ${hint}`} bottomInset={0} avoidKeyboard>
      {current && <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
        {unknown && <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.warn })}>上次发送结果未知。请先核对会话记录，再决定是否重发。</Text>}
        {changed && <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.warn })}>这条消息已更改，请关闭后重新查看。</Text>}
        {editing !== null ? <>
          <TextInput accessibilityLabel="编辑离线待发消息" multiline autoFocus maxLength={OFFLINE_OUTBOX_LIMITS.maxTextChars}
            editable={!locked && !changed} value={editing} onChangeText={setEditing} textAlignVertical="top"
            style={{ color: colors.text, fontSize: fonts.body, borderColor: colors.borderStrong, borderWidth: 1, borderRadius: 12,
              backgroundColor: colors.bgRow, padding: metrics.space.md, minHeight: 112, maxHeight: 240 }} />
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: metrics.space.sm }}>
            <ActionButton label="取消" disabled={locked} onPress={() => setEditing(null)} />
            <ActionButton label="保存" variant="primary" disabled={locked || changed || !editing.trim()}
              onPress={() => { if (onEdit(current.id, editing)) close(); }} />
          </View>
        </> : <>
          <Text selectable style={text(fonts.body, { color: colors.text, backgroundColor: colors.bgRow, borderRadius: 12, padding: metrics.space.md })}>{current.text}</Text>
          <Text style={text(fonts.small, { color: colors.textSecondary })}>{canConfirm ? running ? "确认后将排队，等本轮结束再处理。" : "只发送这一条，其他草稿保留在本机。" : "仅保存在本机，恢复后仍需确认发送。"}</Text>
          {items.length > 1 && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
            <ActionButton label="上移" disabled={locked || index <= 0} onPress={() => move(current, index - 1)} />
            <ActionButton label="下移" disabled={locked || index >= items.length - 1} onPress={() => move(current, index + 1)} />
          </View>}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.sm }}>
            <ActionButton label="移除" variant="danger" disabled={locked || changed} onPress={() => { onRemove(current.id); close(); }} />
            <ActionButton label="编辑" disabled={locked || changed} onPress={() => setEditing(current.text)} />
            {canConfirm && <ActionButton label={unknown ? "已核对，确认重发" : running ? "确认排队" : "确认发送"} variant="primary" disabled={locked || changed}
              onPress={() => { onConfirmSend(current); close(); }} />}
          </View>
        </>}
      </View>}
    </CodexSheet>
  </View>;
}
