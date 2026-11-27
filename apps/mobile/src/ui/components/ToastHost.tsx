/** Transient toast host (bottom of the screen); dismisses itself after 3.6s. */
import { useEffect, useRef, useState } from "react";
import { Animated, Easing, Pressable, Text, View } from "react-native";

import { useAppStore } from "../../store/AppStoreProvider.tsx";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { text } from "../codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../codex/tokens.ts";

export function ToastHost({ bottomOffset = 88 }: { bottomOffset?: number }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { reduceMotion } = useTheme();
  const toast = useAppStore((state) => state.toast);
  const dismissToast = useAppStore((state) => state.dismissToast);
  const [shownToast, setShownToast] = useState(toast);
  const progress = useRef(new Animated.Value(toast ? 1 : 0)).current;
  const animToken = useRef(0);

  useEffect(() => {
    if (toast === undefined) return undefined;
    const timer = setTimeout(() => dismissToast(), 3600);
    return () => clearTimeout(timer);
  }, [toast, dismissToast]);

  useEffect(() => {
    const token = ++animToken.current;
    progress.stopAnimation();
    if (toast !== undefined) {
      setShownToast(toast);
      if (reduceMotion) {
        progress.setValue(1);
        return;
      }
      progress.setValue(0);
      Animated.timing(progress, {
        toValue: 1,
        duration: 180,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
        isInteraction: false,
      }).start();
      return;
    }
    if (shownToast === undefined) return;
    if (reduceMotion) {
      progress.setValue(0);
      setShownToast(undefined);
      return;
    }
    Animated.timing(progress, {
      toValue: 0,
      duration: 160,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
      isInteraction: false,
    }).start(({ finished }) => {
      if (finished && animToken.current === token) setShownToast(undefined);
    });
  }, [progress, reduceMotion, shownToast, toast]);

  if (shownToast === undefined) return null;
  const activeToast = toast ?? shownToast;
  const dotColor =
    activeToast.tone === "error"
      ? colors.danger
      : activeToast.tone === "warn"
        ? colors.warn
        : activeToast.tone === "success"
          ? colors.online
          : colors.accent;
  const textColor = activeToast.tone === "error" ? colors.danger : activeToast.tone === "warn" ? colors.warn : colors.text;
  const translateY = progress.interpolate({ inputRange: [0, 1], outputRange: [14, 0] });
  return (
    <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, bottom: bottomOffset, alignItems: "center", paddingHorizontal: metrics.space.lg }}>
      <Animated.View style={{ opacity: progress, transform: [{ translateY }], maxWidth: "96%" }}>
        <Pressable
          accessibilityRole="alert"
          accessibilityLabel={activeToast.text}
          onPress={dismissToast}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: metrics.space.sm,
            backgroundColor: colors.bgElevated,
            borderRadius: metrics.radius.card,
            borderWidth: 1,
            borderColor: colors.borderStrong,
            paddingHorizontal: metrics.space.lg,
            paddingVertical: metrics.space.md,
          }}
        >
          <View style={{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: dotColor, flexShrink: 0 }} />
          <Text style={text(fonts.small, { color: textColor, lineHeight: Math.round(fonts.small * 1.4), flexShrink: 1 })}>{activeToast.text}</Text>
        </Pressable>
      </Animated.View>
    </View>
  );
}