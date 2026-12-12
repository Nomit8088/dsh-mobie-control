import { usePopover } from "./usePopover.ts";
import { useEffect, useState } from "react";
import { Animated, KeyboardAvoidingView, Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { folderNameErrorLabel, folderNameIssue, normalizeFolderName } from "../../store/bot-folders.ts";
import { ActionButton, text } from "./Primitives.tsx";
import { ChevronLeftIcon } from "./icons.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export interface BotFolderMenuTarget {
  readonly id: string;
  readonly name: string;
  readonly index: number;
  readonly total: number;
  readonly memberCount: number;
}

export function BotFolderMenu({
  visible,
  target: selection,
  folders,
  onClose,
  onRename,
  onMove,
  onDelete,
}: {
  visible: boolean;
  target: BotFolderMenuTarget | null;
  folders: readonly { readonly id: string; readonly name: string }[];
  onClose: () => void;
  onRename: (name: string) => void;
  onMove: (direction: -1 | 1) => void;
  onDelete: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { target, scale, opacity } = usePopover(visible ? selection : null);
  const [page, setPage] = useState<"actions" | "rename" | "delete">("actions");
  const [draft, setDraft] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);

  useEffect(() => {
    if (!target) {
      setPage("actions");
      setDraft("");
      setNameError(null);
    }
  }, [target?.id, visible]);

  if (!target) return null;
  const deleteCopy = target.memberCount > 0
    ? `删除分组「${target.name}」？其中 ${target.memberCount} 个 Bot 会回到未分组。分组只保存在这台手机。`
    : `删除分组「${target.name}」？分组只保存在这台手机。`;

  function submitRename() {
    if (!target) return;
    const issue = folderNameIssue(draft, folders, target.id);
    if (issue) {
      setNameError(folderNameErrorLabel(issue));
      return;
    }
    onRename(normalizeFolderName(draft));
  }

  return (
    <Modal visible transparent animationType="none" statusBarTranslucent onRequestClose={onClose}>
      <Animated.View pointerEvents={visible ? "auto" : "none"} importantForAccessibility={visible ? "auto" : "no-hide-descendants"}
        style={{ flex: 1, opacity }}>
      <KeyboardAvoidingView behavior="padding" style={[styles.backdrop, { backgroundColor: colors.overlay }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="关闭分组菜单" onPress={onClose} style={StyleSheet.absoluteFill} />
        <Animated.View style={[styles.popover, { transform: [{ scale }], backgroundColor: colors.bgSheet, borderColor: colors.borderStrong }]}>
          {page === "actions" ? (
            <>
              <Text numberOfLines={1} style={text(fonts.body, { color: colors.text, weight: "700", paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.sm })}>
                {target.name}
              </Text>
              <Row label="重命名" onPress={() => { setDraft(target.name); setNameError(null); setPage("rename"); }} />
              <Row label="上移" disabled={target.index === 0} onPress={() => onMove(-1)} />
              <Row label="下移" disabled={target.index >= target.total - 1} onPress={() => onMove(1)} />
              <View style={[styles.sep, { backgroundColor: colors.hairline }]} />
              <Row label="删除分组" danger onPress={() => setPage("delete")} />
            </>
          ) : null}
          {page === "rename" ? (
            <>
              <Pressable accessibilityRole="button" accessibilityLabel="返回" onPress={() => setPage("actions")} style={styles.back}>
                <ChevronLeftIcon size={14} color={colors.textSecondary} />
                <Text style={text(fonts.body, { color: colors.text, weight: "700" })}>重命名</Text>
              </Pressable>
              <TextInput
                accessibilityLabel="分组名称"
                placeholder="分组名称"
                placeholderTextColor={colors.textTertiary}
                value={draft}
                onChangeText={value => { setDraft(value); setNameError(null); }}
                autoFocus
                autoCorrect={false}
                returnKeyType="done"
                onSubmitEditing={submitRename}
                underlineColorAndroid="transparent"
                style={[styles.input, text(fonts.body, { color: colors.text }), { borderColor: colors.border, backgroundColor: colors.bgElevated }]}
              />
              {nameError ? <Text style={text(fonts.micro, { color: colors.danger, paddingHorizontal: metrics.space.md })}>{nameError}</Text> : null}
              <ActionButton label="完成" size="sm" variant="primary" onPress={submitRename} style={{ alignSelf: "stretch", marginHorizontal: metrics.space.md, marginTop: metrics.space.sm }} />
            </>
          ) : null}
          {page === "delete" ? (
            <View style={styles.deleteBlock}>
              <Text style={text(fonts.small, { color: colors.text })}>{deleteCopy}</Text>
              <View style={styles.deleteActions}>
                <ActionButton label="取消" size="sm" onPress={() => setPage("actions")} style={{ flex: 1 }} />
                <ActionButton label="删除" size="sm" variant="danger" onPress={onDelete} style={{ flex: 1 }} />
              </View>
            </View>
          ) : null}
        </Animated.View>
      </KeyboardAvoidingView>
      </Animated.View>
    </Modal>
  );
}

function Row({ label, danger = false, disabled = false, onPress }: {
  label: string;
  danger?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed && !disabled ? colors.bgRow : "transparent", opacity: disabled ? 0.4 : 1 }]}
    >
      <Text numberOfLines={1} style={text(fonts.body, { color: danger ? colors.danger : colors.text, weight: "500" })}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: "center", alignItems: "center", paddingHorizontal: metrics.space.xl },
  popover: {
    width: "100%",
    maxWidth: 276,
    borderRadius: 22,
    borderWidth: 1,
    padding: metrics.space.sm,
    elevation: 12,
  },
  row: {
    minHeight: 46,
    justifyContent: "center",
    paddingHorizontal: metrics.space.md,
    borderRadius: 14,
  },
  back: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
    paddingHorizontal: metrics.space.md,
  },
  input: {
    minHeight: 44,
    marginHorizontal: metrics.space.md,
    marginTop: metrics.space.xs,
    paddingHorizontal: metrics.space.md,
    borderWidth: 1,
    borderRadius: 14,
  },
  deleteBlock: { gap: metrics.space.md, padding: metrics.space.md },
  deleteActions: { flexDirection: "row", gap: metrics.space.sm },
  sep: { height: StyleSheet.hairlineWidth, marginVertical: metrics.space.xs, marginHorizontal: metrics.space.md },
});
