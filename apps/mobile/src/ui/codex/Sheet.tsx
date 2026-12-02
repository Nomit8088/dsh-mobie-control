/**
 * Minimal Codex mobile sheets and drawer with plain list rows.
 */
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Modal, Pressable, ScrollView, Text, View } from "react-native";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { KeyboardViewport } from "../hooks/KeyboardViewport.tsx";
import { useScreenInsets } from "../hooks/useScreenInsets.ts";

import { ChevronLeftIcon, CloseIcon } from "./icons.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export interface SheetProps {
  visible: boolean;
  onClose: () => void;
  onBack?: (() => void) | undefined;
  headerAction?: ReactNode | undefined;
  title?: string;
  subtitle?: string;
  children: ReactNode;
  bottomInset: number;
  scroll?: boolean;
  avoidKeyboard?: boolean;
  /** Landscape computer picker uses the trailing edge. Everything else stays a bottom sheet. */
  placement?: "bottom" | "end";
}

const SHEET_SLIDE_OFFSET = 260;
const DRAWER_SLIDE_OFFSET = -320;

export function CodexSheet({ visible, onClose, onBack, headerAction, title, subtitle, children, bottomInset, scroll = true, avoidKeyboard = false, placement = "bottom" }: SheetProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { reduceMotion } = useTheme();
  const insets = useScreenInsets();
  const resolvedBottom = Math.max(bottomInset, insets.bottom);
  const Viewport = avoidKeyboard ? KeyboardViewport : Fragment;
  const [rendered, setRendered] = useState(visible);
  const renderedRef = useRef(rendered);
  renderedRef.current = rendered;
  const progress = useRef(new Animated.Value(visible ? 1 : 0)).current;
  const animToken = useRef(0);

  useEffect(() => {
    const token = ++animToken.current;
    progress.stopAnimation();
    if (visible) {
      setRendered(true);
      if (reduceMotion) {
        progress.setValue(1);
        return;
      }
      progress.setValue(0);
      Animated.timing(progress, {
        toValue: 1,
        duration: 240,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
        isInteraction: false,
      }).start();
      return;
    }
    if (!renderedRef.current) return;
    if (reduceMotion) {
      progress.setValue(0);
      setRendered(false);
      return;
    }
    Animated.timing(progress, {
      toValue: 0,
      duration: 180,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
      isInteraction: false,
    }).start(({ finished }) => {
      if (finished && animToken.current === token) setRendered(false);
    });
  }, [progress, reduceMotion, visible]);

  const translateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [SHEET_SLIDE_OFFSET, 0],
  });
  const translateX = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [320, 0],
  });
  const end = placement === "end";

  return (
    <Modal visible={rendered} transparent animationType="none" statusBarTranslucent onRequestClose={onBack ?? onClose}>
      <Viewport>
      <View style={end ? { flex: 1, flexDirection: "row", justifyContent: "flex-end" } : { flex: 1, justifyContent: "flex-end" }}>
        <Animated.View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, opacity: progress }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭面板"
            onPress={onClose}
            style={{ flex: 1, backgroundColor: colors.overlay }}
          />
        </Animated.View>
        <Animated.View
          style={end ? {
            width: "84%",
            maxWidth: 320,
            alignSelf: "stretch",
            backgroundColor: colors.bgSheet,
            borderTopLeftRadius: metrics.radius.sheet,
            borderBottomLeftRadius: metrics.radius.sheet,
            borderLeftWidth: 1,
            borderColor: colors.border,
            paddingTop: insets.top + metrics.space.sm,
            paddingBottom: resolvedBottom,
            paddingRight: insets.right,
            transform: [{ translateX }],
          } : {
            backgroundColor: colors.bgSheet,
            borderTopLeftRadius: metrics.radius.sheet,
            borderTopRightRadius: metrics.radius.sheet,
            borderTopWidth: 1,
            borderColor: colors.border,
            paddingTop: metrics.space.sm,
            paddingBottom: resolvedBottom + metrics.space.lg,
            maxHeight: "86%",
            transform: [{ translateY }],
          }}
        >
          {end ? null : <View style={{ alignItems: "center", paddingBottom: metrics.space.sm }}>
            <View style={{ width: 36, height: 4, borderRadius: 2, backgroundColor: colors.borderStrong }} />
          </View>}
          {title === undefined ? null : (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                paddingHorizontal: metrics.space.xl,
                paddingTop: metrics.space.sm,
                paddingBottom: metrics.space.lg,
                gap: metrics.space.sm,
              }}
            >
              {onBack ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="返回上一级"
                  onPress={onBack}
                  hitSlop={8}
                  style={({ pressed }) => ({
                    minWidth: 44,
                    minHeight: 44,
                    marginLeft: -metrics.space.sm,
                    borderRadius: 22,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: pressed ? colors.bgRow : "transparent",
                  })}
                >
                  <ChevronLeftIcon size={18} color={colors.text} />
                </Pressable>
              ) : null}
              <View style={{ flex: 1, gap: 5 }}>
                <Text accessibilityRole="header" style={text(fonts.header, { weight: "600", color: colors.text })}>{title}</Text>
                {subtitle === undefined ? null : (
                  <Text style={text(fonts.tiny, { color: colors.textSecondary, lineHeight: Math.round(fonts.tiny * 1.55) })}>{subtitle}</Text>
                )}
              </View>
              {headerAction}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="关闭"
                onPress={onClose}
                hitSlop={8}
                style={({ pressed }) => ({ minWidth: 44, minHeight: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? colors.bgRow : "transparent" })}
              >
                <CloseIcon size={16} color={colors.textSecondary} />
              </Pressable>
            </View>
          )}
          {scroll ? (
            <ScrollView
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              style={end ? { flex: 1 } : undefined}
              contentContainerStyle={{ paddingBottom: metrics.space.sm }}
            >
              {children}
            </ScrollView>
          ) : (
            children
          )}
        </Animated.View>
      </View>
      </Viewport>
    </Modal>
  );
}

/** One tappable row inside a sheet: leading icon slot, title, optional note. */
export function SheetRow({
  icon,
  title,
  note,
  onPress,
  selected = false,
  danger = false,
  trailing,
  accessibilityLabel,
}: {
  icon?: ReactNode;
  title: string;
  note?: string;
  onPress: () => void;
  selected?: boolean;
  danger?: boolean;
  trailing?: ReactNode;
  /**
   * Read-screen label. Defaults to `title`, which is right for a plain menu row;
   * rows whose visible text is ambiguous out of context (or whose title is also
   * a note elsewhere) should pass the fuller phrasing.
   */
  accessibilityLabel?: string;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => [
        {
          flexDirection: "row",
          alignItems: "center",
          gap: metrics.space.md,
          minHeight: 44,
          paddingHorizontal: metrics.space.xl,
          paddingVertical: metrics.space.md + 2,
          borderBottomWidth: 1,
          borderBottomColor: colors.hairline,
          backgroundColor: selected ? colors.bgRow : "transparent",
        },
        pressed ? { backgroundColor: colors.bgRow } : null,
      ]}
    >
      {icon === undefined ? null : <View style={{ width: 26, alignItems: "center" }}>{icon}</View>}
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={text(fonts.body, { weight: selected ? "600" : "500", color: danger ? colors.danger : colors.text })}>{title}</Text>
        {note === undefined ? null : <Text style={text(fonts.tiny, { color: colors.textTertiary })}>{note}</Text>}
      </View>
      {trailing}
    </Pressable>
  );
}

export function Drawer({
  visible,
  onClose,
  title,
  subtitle,
  brand,
  children,
  footer,
}: {
  visible: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  /** Optional mark rendered above the title, e.g. the product lockup. */
  brand?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { reduceMotion } = useTheme();
  const insets = useScreenInsets();
  const [rendered, setRendered] = useState(visible);
  const renderedRef = useRef(rendered);
  renderedRef.current = rendered;
  const progress = useRef(new Animated.Value(visible ? 1 : 0)).current;
  const animToken = useRef(0);

  useEffect(() => {
    const token = ++animToken.current;
    progress.stopAnimation();
    if (visible) {
      setRendered(true);
      if (reduceMotion) {
        progress.setValue(1);
        return;
      }
      progress.setValue(0);
      Animated.timing(progress, {
        toValue: 1,
        duration: 240,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
        isInteraction: false,
      }).start();
      return;
    }
    if (!renderedRef.current) return;
    if (reduceMotion) {
      progress.setValue(0);
      setRendered(false);
      return;
    }
    Animated.timing(progress, {
      toValue: 0,
      duration: 180,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
      isInteraction: false,
    }).start(({ finished }) => {
      if (finished && animToken.current === token) setRendered(false);
    });
  }, [progress, reduceMotion, visible]);

  const translateX = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [DRAWER_SLIDE_OFFSET, 0],
  });

  return (
    <Modal visible={rendered} transparent animationType="none" statusBarTranslucent onRequestClose={onClose}>
      <View style={{ flex: 1, flexDirection: "row" }}>
        <Animated.View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, opacity: progress, backgroundColor: colors.overlay }} />
        <Animated.View
          style={{
            width: "84%",
            backgroundColor: colors.bgElevated,
            borderRightWidth: 1,
            borderRightColor: colors.border,
            paddingTop: metrics.space.lg + insets.top,
            paddingBottom: insets.bottom + metrics.space.sm,
            paddingLeft: insets.left,
            transform: [{ translateX }],
          }}
        >
          <View style={{ paddingHorizontal: metrics.space.lg, paddingBottom: metrics.space.sm }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md, minHeight: 44 }}>
              {brand}
              <Text accessibilityRole="header" style={text(fonts.large, { flex: 1, weight: "700", color: colors.text })}>{title}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="关闭菜单" onPress={onClose}
                style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center",
                  backgroundColor: pressed ? colors.bgRow : "transparent" })}>
                <CloseIcon color={colors.textSecondary} />
              </Pressable>
            </View>
            {subtitle === undefined ? null : (
              <Text style={text(fonts.tiny, { color: colors.textTertiary })}>{subtitle}</Text>
            )}
          </View>
          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: metrics.space.lg }}>
            {children}
          </ScrollView>
          {footer === undefined ? null : (
            <View style={{ paddingHorizontal: metrics.space.xl, paddingTop: metrics.space.md }}>{footer}</View>
          )}
        </Animated.View>
        <Pressable accessible={false} importantForAccessibility="no" onPress={onClose} style={{ flex: 1 }} />
      </View>
    </Modal>
  );
}
