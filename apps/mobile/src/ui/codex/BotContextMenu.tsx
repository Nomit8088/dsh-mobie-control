import { useEffect, useRef } from "react";
import { Animated, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import type { BotAppearance } from "../../theme/bot-appearance.ts";
import { BotAvatar } from "./BotAvatar.tsx";
import {
  ChevronRightIcon,
  FileIcon,
  GearIcon,
  LaptopIcon,
  PinIcon,
  RefreshIcon,
  TrashIcon,
} from "./icons.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export interface BotContextMenuTarget extends BotAppearance {
  readonly key: string;
  readonly nodeId: string;
  readonly botId: string;
  readonly displayName: string;
  readonly isPersonal: boolean;
  readonly canEditPersonal: boolean;
  readonly canDeletePersonal: boolean;
  readonly pinned: boolean;
  readonly shownInWorkbench: boolean;
}

export interface BotContextMenuProps {
  visible: boolean;
  target: BotContextMenuTarget | null;
  /** True only when the signed-in account has Workbench access. */
  allowWorkbenchToggle: boolean;
  onClose: () => void;
  onTogglePin: () => void;
  onToggleWorkbench?: (() => void) | undefined;
  onEditIdentity?: (() => void) | undefined;
  onEditAppearance?: (() => void) | undefined;
  onEditInstructions?: (() => void) | undefined;
  onRefresh?: (() => void) | undefined;
  onDelete?: (() => void) | undefined;
  onOpenMore?: (() => void) | undefined;
}

/**
 * Grok-inspired floating context popover launched by long-pressing any Bot
 * (either in the top pinned stage or the Bot list / Workbench Bots group).
 */
export function BotContextMenu({
  visible,
  target,
  allowWorkbenchToggle,
  onClose,
  onTogglePin,
  onToggleWorkbench,
  onEditIdentity,
  onEditAppearance,
  onEditInstructions,
  onRefresh,
  onDelete,
  onOpenMore,
}: BotContextMenuProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { reduceMotion } = useTheme();
  const scale = useRef(new Animated.Value(reduceMotion ? 1 : 0.92)).current;
  const opacity = useRef(new Animated.Value(reduceMotion ? 1 : 0)).current;

  useEffect(() => {
    if (!visible) return;
    if (reduceMotion) {
      scale.setValue(1);
      opacity.setValue(1);
      return;
    }
    scale.setValue(0.92);
    opacity.setValue(0);
    Animated.parallel([
      Animated.spring(scale, { toValue: 1, useNativeDriver: true, speed: 24, bounciness: 5 }),
      Animated.timing(opacity, { toValue: 1, duration: 150, useNativeDriver: true }),
    ]).start();
  }, [opacity, reduceMotion, scale, visible]);

  if (!target) return null;

  const subtitleParts = [target.isPersonal ? "个人 Bot" : "已授权 Bot"];
  if (allowWorkbenchToggle && target.shownInWorkbench) subtitleParts.push("已在工作台显示");

  return (
    <Modal visible={visible} transparent animationType="none" statusBarTranslucent onRequestClose={onClose}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="关闭 Bot 菜单"
        onPress={onClose}
        style={[styles.backdrop, { backgroundColor: colors.overlay }]}
      >
        <Animated.View
          style={[
            styles.popover,
            {
              backgroundColor: colors.bgSheet,
              borderColor: colors.borderStrong,
              opacity,
              transform: [{ scale }],
            },
          ]}
        >
          <Pressable onPress={() => undefined}>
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

            <MenuRow
              icon={<PinIcon size={16} color={colors.textSecondary} />}
              label={target.pinned ? "取消置顶" : "置顶"}
              onPress={onTogglePin}
            />

            {allowWorkbenchToggle && onToggleWorkbench && (
              <MenuRow
                icon={<LaptopIcon size={16} color={colors.textSecondary} />}
                label={target.shownInWorkbench ? "从工作台移除" : "在工作台显示"}
                onPress={onToggleWorkbench}
              />
            )}

            {target.canEditPersonal && onEditIdentity && (
              <MenuRow
                icon={<GearIcon size={16} color={colors.textSecondary} />}
                label="名称与头像"
                chevron
                onPress={onEditIdentity}
              />
            )}

            {onEditAppearance && (
              <MenuRow
                icon={<GearIcon size={16} color={colors.textSecondary} />}
                label="更换形象"
                chevron
                onPress={onEditAppearance}
              />
            )}

            {target.canEditPersonal && onEditInstructions && (
              <MenuRow
                icon={<FileIcon size={16} color={colors.textSecondary} />}
                label="使用说明"
                chevron
                onPress={onEditInstructions}
              />
            )}

            {onRefresh && (
              <MenuRow
                icon={<RefreshIcon size={15} color={colors.textSecondary} />}
                label="刷新状态"
                onPress={onRefresh}
              />
            )}

            {target.canDeletePersonal && onDelete && (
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

            {onOpenMore && (
              <>
                <View style={[styles.sep, { backgroundColor: colors.hairline }]} />
                <MenuRow
                  icon={<Text style={text(fonts.body, { color: colors.textSecondary, weight: "700" })}>⋯</Text>}
                  label="更多设置"
                  chevron
                  onPress={onOpenMore}
                />
              </>
            )}
          </Pressable>
        </Animated.View>
      </Pressable>
    </Modal>
  );
}

function MenuRow({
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
        { backgroundColor: pressed ? colors.bgRow : "transparent" },
      ]}
    >
      <View style={styles.rowIcon} importantForAccessibility="no-hide-descendants">
        {icon}
      </View>
      <Text numberOfLines={1} style={text(fonts.body, { color: danger ? colors.danger : colors.text, weight: "500", flex: 1 })}>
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
    maxWidth: 276,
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
    minHeight: 46,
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
});
