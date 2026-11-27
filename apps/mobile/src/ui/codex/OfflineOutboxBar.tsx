import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { OFFLINE_OUTBOX_LIMITS, type OfflineOutboxItem } from "../../store/platform-outbox.ts";
import { ActionButton, Badge, Card, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export function OfflineOutboxBar({
  mode,
  items,
  canSend = false,
  busy = false,
  sendingId = null,
  unknownIds,
  onConfirmSend,
  onEdit,
  onRemove,
}: {
  mode: "offline" | "confirm";
  items: readonly OfflineOutboxItem[];
  canSend?: boolean;
  busy?: boolean;
  sendingId?: string | null;
  unknownIds?: ReadonlySet<string> | undefined;
  onConfirmSend?: ((item: OfflineOutboxItem) => void) | undefined;
  onEdit: (itemId: string, nextText: string) => void;
  onRemove: (itemId: string) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [expanded, setExpanded] = useState(true);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);

  if (items.length === 0) return null;

  const headerTitle =
    mode === "offline"
      ? `离线待发（${items.length} 条）`
      : `离线待发消息（${items.length} 条）· 需确认发送`;
  const headerHint =
    mode === "offline"
      ? "仅保存在本机，联网恢复后需手动确认发送"
      : canSend
        ? "已恢复连接，请手动确认发送、编辑或移除（不会自动发送）"
        : "当前会话暂不可发送，您仍可编辑或移除本机暂存消息";

  return (
    <View style={{ paddingHorizontal: metrics.space.lg, paddingTop: metrics.space.xs, paddingBottom: metrics.space.xs }}>
      <Card style={{ gap: metrics.space.xs, borderColor: mode === "confirm" ? colors.warn : colors.border }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={expanded ? "收起离线待发列表" : "展开离线待发列表"}
          onPress={() => setExpanded((value) => !value)}
          style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: metrics.space.sm }}
        >
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>{headerTitle}</Text>
            <Text style={text(fonts.micro, { color: colors.textSecondary })}>{headerHint}</Text>
          </View>
          <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>
            {expanded ? "收起" : "展开"}
          </Text>
        </Pressable>

        {expanded && (
          <View style={{ gap: metrics.space.sm, marginTop: metrics.space.xs }}>
            {items.map((item) => {
              const isEditing = editing?.id === item.id;
              const isSending = sendingId === item.id;
              const isUnknown = unknownIds?.has(item.id) === true;
              const itemBusy = busy || sendingId !== null;
              return (
                <View
                  key={item.id}
                  style={{
                    borderTopWidth: 1,
                    borderTopColor: colors.hairline,
                    paddingTop: metrics.space.sm,
                    gap: metrics.space.xs,
                  }}
                >
                  {isUnknown && (
                    <View style={{ alignSelf: "flex-start" }}>
                      <Badge label="发送状态未知 · 请核对历史后再决定" tone="warn" />
                    </View>
                  )}
                  {isEditing ? (
                    <View style={{ gap: metrics.space.xs }}>
                      <TextInput
                        accessibilityLabel="编辑离线待发消息"
                        multiline
                        maxLength={OFFLINE_OUTBOX_LIMITS.maxTextChars}
                        editable={!itemBusy}
                        value={editing.text}
                        onChangeText={(value) => setEditing({ id: item.id, text: value })}
                        style={{
                          color: colors.text,
                          fontSize: fonts.small,
                          borderColor: colors.borderStrong,
                          borderWidth: 1,
                          borderRadius: 10,
                          backgroundColor: colors.bgRow,
                          padding: metrics.space.sm,
                          minHeight: 44,
                          maxHeight: 120,
                        }}
                      />
                      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: metrics.space.xs }}>
                        <ActionButton label="取消" size="sm" disabled={itemBusy} onPress={() => setEditing(null)} />
                        <ActionButton
                          label="保存"
                          size="sm"
                          variant="primary"
                          disabled={itemBusy || editing.text.trim().length === 0}
                          onPress={() => {
                            onEdit(item.id, editing.text);
                            setEditing(null);
                          }}
                        />
                      </View>
                    </View>
                  ) : (
                    <>
                      <Text numberOfLines={4} style={text(fonts.small, { color: colors.text })}>
                        {item.text}
                      </Text>
                      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: metrics.space.xs }}>
                        <Text style={text(fonts.micro, { color: colors.textTertiary })}>
                          {new Date(item.updatedAt).toLocaleTimeString()}
                        </Text>
                        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.xs }}>
                          {mode === "confirm" && canSend && onConfirmSend && (
                            <ActionButton
                              label={isSending ? "发送中…" : "确认发送"}
                              size="sm"
                              variant="primary"
                              disabled={itemBusy}
                              onPress={() => onConfirmSend(item)}
                            />
                          )}
                          <ActionButton
                            label="编辑"
                            size="sm"
                            disabled={itemBusy}
                            onPress={() => setEditing({ id: item.id, text: item.text })}
                          />
                          <ActionButton
                            label="移除"
                            size="sm"
                            variant="danger"
                            disabled={itemBusy}
                            onPress={() => onRemove(item.id)}
                          />
                        </View>
                      </View>
                    </>
                  )}
                </View>
              );
            })}
          </View>
        )}
      </Card>
    </View>
  );
}
