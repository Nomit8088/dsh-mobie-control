import { useEffect, useRef } from "react";
import { Animated, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { MenuRow } from "./BotContextMenu.tsx";
import { GroupAvatarStack } from "./BotGroupHomeSection.tsx";
import type { HomeGroupEntry } from "./bot-home-view.ts";
import { PinIcon } from "./icons.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

/** Long-press popover for a group row or pinned group tile, styled like `BotContextMenu`. */
export function BotGroupContextMenu({ target, pinned, onClose, onTogglePin }: {
  target: HomeGroupEntry | null;
  pinned: boolean;
  onClose: () => void;
  onTogglePin: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { reduceMotion } = useTheme();
  const scale = useRef(new Animated.Value(reduceMotion ? 1 : 0.92)).current;
  const opacity = useRef(new Animated.Value(reduceMotion ? 1 : 0)).current;
  const visible = target !== null;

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
  const subtitle = [target.kind === "shared" ? "协作群" : "个人群", pinned ? "已置顶" : null].filter(Boolean).join(" · ");

  return (
    <Modal visible transparent animationType="none" statusBarTranslucent onRequestClose={onClose}>
      <View style={[styles.backdrop, { backgroundColor: colors.overlay }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="关闭群聊菜单" onPress={onClose} style={StyleSheet.absoluteFill} />
        <Animated.View style={[styles.popover, { backgroundColor: colors.bgSheet, borderColor: colors.borderStrong, opacity, transform: [{ scale }] }]}>
          <View style={[styles.header, { borderBottomColor: colors.hairline }]}>
            <GroupAvatarStack members={target.members} size={26} />
            <View style={styles.headerBody}>
              <Text numberOfLines={1} style={text(fonts.body, { color: colors.text, weight: "700" })}>{target.title}</Text>
              <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textTertiary })}>{subtitle}</Text>
            </View>
          </View>
          <MenuRow icon={<PinIcon size={16} color={colors.textSecondary} />} label={pinned ? "取消置顶" : "置顶"} onPress={onTogglePin} />
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: "center", alignItems: "center", paddingHorizontal: metrics.space.xl },
  popover: { width: "100%", maxWidth: 276, borderRadius: 22, borderWidth: 1, padding: metrics.space.sm, elevation: 12 },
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
  headerBody: { flex: 1, minWidth: 0, gap: 2 },
});
