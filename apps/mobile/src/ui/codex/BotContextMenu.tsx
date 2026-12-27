import { usePopover } from "./usePopover.ts";
import { useEffect, useState } from "react";
import { Animated, KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { BotPersonalItem } from "@dsh-mobile/protocol";
import { folderNameErrorLabel, folderNameIssue, normalizeFolderName } from "../../store/bot-folders.ts";
import type { BotAppearance } from "../../theme/bot-appearance.ts";
import type { BotFolderMoveAction } from "./bot-folder-actions.ts";
import { BotAvatar } from "./BotAvatar.tsx";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FolderIcon,
  FolderPlusIcon,
  GearIcon,
  LaptopIcon,
  PencilIcon,
  StarIcon,
  TrashIcon,
} from "./icons.tsx";
import { ActionButton, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export interface BotContextMenuTarget extends BotAppearance {
  readonly key: string;
  readonly nodeId: string;
  readonly botId: string;
  readonly displayName: string;
  readonly nodeDisplayName: string;
  readonly personalState?: BotPersonalItem["state"];
  readonly pinned: boolean;
  readonly shownInWorkbench: boolean;
}

export interface BotContextMenuProps {
  visible: boolean;
  target: BotContextMenuTarget | null;
  onClose: () => void;
  onTogglePin?: (() => void) | undefined;
  onToggleWorkbench?: (() => void) | undefined;
  onOpenSettings?: (() => void) | undefined;
  onEditIdentity?: (() => void) | undefined;
  onDelete?: (() => void) | undefined;
  /** Present when this account can save a local folder choice. */
  folderMove?: BotFolderMoveAction | undefined;
}

/** Long-press actions for Bot rows, pins and Workbench shortcuts. */
export function BotContextMenu({
  visible,
  target: selection,
  onClose,
  onTogglePin,
  onToggleWorkbench,
  onOpenSettings,
  onEditIdentity,
  onDelete,
  folderMove,
}: BotContextMenuProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { target, scale, opacity } = usePopover(visible ? selection : null);
  const [page, setPage] = useState<"root" | "move" | "create">("root");
  const [draft, setDraft] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);

  useEffect(() => {
    if (!target) {
      setPage("root");
      setDraft("");
      setNameError(null);
    }
  }, [target?.key, visible]);

  if (!target) return null;

  function submitCreate() {
    if (!folderMove) return;
    const issue = folderNameIssue(draft, folderMove.folders);
    if (issue) {
      setNameError(folderNameErrorLabel(issue));
      return;
    }
    folderMove.onCreate(normalizeFolderName(draft));
  }

  const subtitleParts = [target.personalState ? "我的 Bot" : "已授权 Bot"];
  if (target.nodeDisplayName && target.nodeDisplayName !== subtitleParts[0]) subtitleParts.push(target.nodeDisplayName);
  if (onToggleWorkbench && target.shownInWorkbench) subtitleParts.push("已在工作台显示");

  return (
    <Modal visible transparent animationType="none" statusBarTranslucent onRequestClose={page === "root" ? onClose : () => setPage(page === "create" ? "move" : "root")}>
      <Animated.View pointerEvents={visible ? "auto" : "none"} importantForAccessibility={visible ? "auto" : "no-hide-descendants"}
        style={{ flex: 1, opacity }}>
      <KeyboardAvoidingView behavior="padding" style={[styles.backdrop, { backgroundColor: colors.overlay }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭 Bot 菜单"
          onPress={onClose}
          style={StyleSheet.absoluteFill}
        />
        <Animated.View
          style={[
            styles.popover,
            {
              backgroundColor: colors.bgSheet,
              borderColor: colors.borderStrong,
              transform: [{ scale }],
            },
          ]}
        >
          <ScrollView keyboardShouldPersistTaps="handled">
          {page === "root" ? <>
            <View style={[styles.header, { borderBottomColor: colors.hairline }]}>
              <BotAvatar avatar={target.avatar} accessory={target.accessory} name={target.displayName} size={32} />
              <View style={styles.headerBody}>
                <Text numberOfLines={1} style={text(fonts.body, { color: colors.text, weight: "700" })}>
                  {target.displayName}
                </Text>
                <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textTertiary })}>
                  {subtitleParts.join(" · ")}
                </Text>
              </View>
            </View>

            {onTogglePin && <MenuRow
              icon={<StarIcon size={18} color={target.pinned ? colors.v2Amber : colors.textSecondary} />}
              label={target.pinned ? "取消置顶" : "置顶"}
              onPress={onTogglePin}
            />}

            {folderMove ? (
              <MenuRow
                icon={<FolderIcon size={16} color={colors.textSecondary} />}
                label="移动到"
                chevron
                onPress={() => { setDraft(""); setNameError(null); setPage("move"); }}
              />
            ) : null}

            {onToggleWorkbench && (
              <MenuRow
                icon={<LaptopIcon size={16} color={colors.textSecondary} />}
                label={target.shownInWorkbench ? "从工作台移除" : "添加到工作台"}
                onPress={onToggleWorkbench}
              />
            )}

            {onOpenSettings && (
              <MenuRow
                icon={<GearIcon size={16} color={colors.textSecondary} />}
                label="Bot 设置"
                chevron
                onPress={onOpenSettings}
              />
            )}

            {onEditIdentity && (
              <MenuRow
                icon={<PencilIcon size={16} color={colors.textSecondary} />}
                label="名称与头像"
                chevron
                onPress={onEditIdentity}
              />
            )}

            {onDelete && (
              <>
                <View style={[styles.sep, { backgroundColor: colors.hairline }]} />
                <MenuRow
                  icon={<TrashIcon size={16} color={colors.danger} />}
                  label="删除 Bot"
                  danger
                  onPress={onDelete}
                />
              </>
            )}
          </> : null}
          {page === "move" && folderMove ? (
            <>
              <Pressable accessibilityRole="button" accessibilityLabel="返回" onPress={() => setPage("root")} style={styles.back}>
                <ChevronLeftIcon size={14} color={colors.textSecondary} />
                <Text style={text(fonts.body, { color: colors.text, weight: "700" })}>移动到</Text>
              </Pressable>
              <View accessibilityRole="radiogroup" accessibilityLabel="移动到">
                {folderMove.folders.map(folder => (
                  <MoveChoice
                    key={folder.id}
                    label={folder.name}
                    selected={folder.id === folderMove.currentFolderId}
                    icon={folder.id === folderMove.currentFolderId
                      ? <CheckIcon size={16} color={colors.text} />
                      : <FolderIcon size={16} color={colors.textSecondary} />}
                    onPress={() => folderMove.onMove(folder.id)}
                  />
                ))}
                <MoveChoice
                  label="未分组"
                  selected={folderMove.currentFolderId === null}
                  icon={folderMove.currentFolderId === null
                    ? <CheckIcon size={16} color={colors.text} />
                    : <View style={styles.iconSpacer} />}
                  onPress={() => folderMove.onMove(null)}
                />
              </View>
              {folderMove.limitReached ? (
                <Text style={text(fonts.micro, { color: colors.textTertiary, paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.sm })}>分组已满</Text>
              ) : (
                <MenuRow
                  icon={<FolderPlusIcon size={16} color={colors.textSecondary} />}
                  label="新建分组"
                  onPress={() => { setDraft(""); setNameError(null); setPage("create"); }}
                />
              )}
            </>
          ) : null}
          {page === "create" && folderMove ? (
            <>
              <Pressable accessibilityRole="button" accessibilityLabel="返回" onPress={() => setPage("move")} style={styles.back}>
                <ChevronLeftIcon size={14} color={colors.textSecondary} />
                <Text style={text(fonts.body, { color: colors.text, weight: "700" })}>新建分组</Text>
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
                onSubmitEditing={submitCreate}
                underlineColorAndroid="transparent"
                style={[styles.input, text(fonts.body, { color: colors.text }), { borderColor: colors.border, backgroundColor: colors.v2Soft }]}
              />
              {nameError ? <Text style={text(fonts.micro, { color: colors.danger, paddingHorizontal: metrics.space.md })}>{nameError}</Text> : null}
              <ActionButton label="完成" size="sm" variant="primary" onPress={submitCreate} style={{ alignSelf: "stretch", marginHorizontal: metrics.space.md, marginTop: metrics.space.sm }} />
            </>
          ) : null}
          </ScrollView>
        </Animated.View>
      </KeyboardAvoidingView>
      </Animated.View>
    </Modal>
  );
}

function MoveChoice({ icon, label, selected, onPress }: {
  icon: React.ReactNode;
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.v2Soft : selected ? colors.v2Tint : "transparent" }]}
    >
      <View style={styles.rowIcon} importantForAccessibility="no-hide-descendants">{icon}</View>
      <Text style={text(fonts.body, { color: selected ? colors.replyActionInk : colors.text, weight: selected ? "700" : "500", flex: 1 })}>{label}</Text>
    </Pressable>
  );
}

export function MenuRow({
  icon,
  label,
  danger = false,
  chevron = false,
  onPress,
}: {
  icon: React.ReactNode;
  label: string;
  danger?: boolean;
  chevron?: boolean;
  onPress: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        { backgroundColor: pressed ? colors.v2Soft : "transparent" },
      ]}
    >
      <View style={styles.rowIcon} importantForAccessibility="no-hide-descendants">
        {icon}
      </View>
      <Text style={text(fonts.body, { color: danger ? colors.danger : colors.text, weight: "500", flex: 1 })}>
        {label}
      </Text>
      {chevron ? <ChevronRightIcon size={12} color={colors.textTertiary} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: metrics.space.xl,
  },
  popover: {
    width: "100%",
    maxWidth: 322,
    maxHeight: "92%",
    borderRadius: 22,
    borderWidth: 1,
    padding: metrics.space.sm,
    elevation: 12,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm + 2,
    paddingHorizontal: metrics.space.md,
    paddingTop: metrics.space.sm,
    paddingBottom: metrics.space.md,
    marginBottom: metrics.space.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  row: {
    minHeight: 50,
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.md,
    paddingHorizontal: metrics.space.md,
    borderRadius: 14,
  },
  rowIcon: {
    width: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  sep: {
    height: StyleSheet.hairlineWidth,
    marginVertical: metrics.space.xs,
    marginHorizontal: metrics.space.md,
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
  iconSpacer: { width: 16, height: 16 },
});
