import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { BotMemoryChangeEvent, BotMemoryScope } from "@dsh-mobile/protocol";
import { ChevronDownIcon, ChevronRightIcon } from "./icons.tsx";
import { ActionButton, Badge, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

const ACTION_LABELS: Readonly<Record<BotMemoryChangeEvent["action"], string>> = {
  created: "新增",
  updated: "更新",
  deleted: "移除",
};

const SCOPE_LABELS: Readonly<Record<BotMemoryScope, string>> = {
  account: "我的记忆",
  bot: "本 Bot",
};

export interface BotMemoryCapsuleProps {
  readonly events: readonly BotMemoryChangeEvent[];
  readonly undoneEventIds: readonly string[];
  readonly canMutate: boolean;
  readonly onInspect: (scope: BotMemoryScope) => void;
  readonly onUndo: (event: BotMemoryChangeEvent) => Promise<void>;
}

/**
 * Lightweight capsule rendered under an assistant reply when the turn updated
 * L1/L2 memory, allowing one-tap inspect or undo without cluttering the chat bubble.
 */
export function BotMemoryCapsule({
  events,
  undoneEventIds,
  canMutate,
  onInspect,
  onUndo,
}: BotMemoryCapsuleProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [expanded, setExpanded] = useState(false);
  const [undoingId, setUndoingId] = useState<string | null>(null);

  if (events.length === 0) return null;

  const first = events[0]!;
  const single = events.length === 1;
  const firstUndone = undoneEventIds.includes(first.eventId);

  const handleUndo = async (event: BotMemoryChangeEvent) => {
    if (!canMutate || undoingId !== null || undoneEventIds.includes(event.eventId)) return;
    setUndoingId(event.eventId);
    try {
      await onUndo(event);
    } finally {
      setUndoingId(null);
    }
  };

  if (single && !expanded) {
    return (
      <View
        style={[
          styles.singleCapsule,
          {
            backgroundColor: colors.bgElevated,
            borderColor: colors.border,
          },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`已更新记忆：${first.summary}`}
          onPress={() => onInspect(first.scope)}
          style={styles.singleSummaryPress}
        >
          <View style={[styles.dot, { backgroundColor: firstUndone ? colors.textTertiary : colors.online }]} />
          <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textSecondary, flex: 1 })}>
            {firstUndone
              ? `已撤销记忆变更 · ${first.summary}`
              : `已${ACTION_LABELS[first.action]}记忆（${SCOPE_LABELS[first.scope]}）· ${first.summary}`}
          </Text>
        </Pressable>
        <View style={styles.singleActions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="查看记忆"
            onPress={() => onInspect(first.scope)}
            hitSlop={6}
            style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1, paddingHorizontal: 4, paddingVertical: 4 })}
          >
            <Text style={text(fonts.tiny, { color: colors.text, weight: "600" })}>查看</Text>
          </Pressable>
          {canMutate && !firstUndone ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="撤销该条记忆变更"
              disabled={undoingId !== null}
              onPress={() => void handleUndo(first)}
              hitSlop={6}
              style={({ pressed }) => ({
                opacity: pressed || undoingId !== null ? 0.5 : 1,
                paddingHorizontal: 4,
                paddingVertical: 4,
              })}
            >
              <Text style={text(fonts.tiny, { color: colors.warn, weight: "600" })}>
                {undoingId === first.eventId ? "撤销中…" : "撤销"}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    );
  }

  const remainingCount = events.filter(e => !undoneEventIds.includes(e.eventId)).length;

  return (
    <View style={{ gap: metrics.space.xs, alignSelf: "flex-start", maxWidth: "94%" }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(v => !v)}
        style={({ pressed }) => [
          styles.multiHeader,
          {
            backgroundColor: pressed ? colors.bgRow : colors.bgElevated,
            borderColor: colors.border,
          },
        ]}
      >
        <View style={[styles.dot, { backgroundColor: remainingCount > 0 ? colors.online : colors.textTertiary }]} />
        <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>
          {remainingCount > 0 ? `已更新 ${events.length} 条记忆` : `已撤销本轮 ${events.length} 条记忆变更`}
        </Text>
        {expanded ? <ChevronDownIcon size={11} color={colors.textSecondary} /> : <ChevronRightIcon size={11} color={colors.textSecondary} />}
      </Pressable>

      {expanded ? (
        <View
          style={[
            styles.expandedList,
            {
              backgroundColor: colors.bgElevated,
              borderColor: colors.border,
            },
          ]}
        >
          {events.map(event => {
            const isUndone = undoneEventIds.includes(event.eventId);
            return (
              <View key={event.eventId} style={styles.eventRow}>
                <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.xs, flexWrap: "wrap" }}>
                    <Badge label={SCOPE_LABELS[event.scope]} tone="idle" />
                    <Badge
                      label={isUndone ? "已撤销" : ACTION_LABELS[event.action]}
                      tone={isUndone ? "muted" : event.action === "deleted" ? "warn" : "online"}
                    />
                  </View>
                  <Text style={text(fonts.small, { color: isUndone ? colors.textTertiary : colors.text })}>
                    {event.summary}
                  </Text>
                </View>
                {canMutate && !isUndone ? (
                  <ActionButton
                    label={undoingId === event.eventId ? "…" : "撤销"}
                    size="sm"
                    disabled={undoingId !== null}
                    onPress={() => void handleUndo(event)}
                  />
                ) : null}
              </View>
            );
          })}
          <View style={styles.footerRow}>
            <ActionButton
              label="查看记忆管理"
              size="sm"
              onPress={() => onInspect(first.scope)}
            />
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  singleCapsule: {
    alignSelf: "flex-start",
    maxWidth: "94%",
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
    paddingHorizontal: metrics.space.sm + 2,
    paddingVertical: 6,
    borderRadius: metrics.radius.chip,
    borderWidth: 1,
  },
  singleSummaryPress: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 1,
    minWidth: 0,
  },
  singleActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.xs,
    flexShrink: 0,
  },
  multiHeader: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: metrics.space.sm + 2,
    paddingVertical: 7,
    borderRadius: metrics.radius.chip,
    borderWidth: 1,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    flexShrink: 0,
  },
  expandedList: {
    borderRadius: metrics.radius.card,
    borderWidth: 1,
    padding: metrics.space.md,
    gap: metrics.space.sm,
  },
  eventRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
  },
  footerRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    paddingTop: metrics.space.xs,
  },
});
