/** Transient toast host (bottom of the screen); dismisses itself after 3.6s. */
import { useEffect } from "react";
import { Pressable, Text, View } from "react-native";

import { useAppStore } from "../../store/AppStoreProvider.tsx";
import { text } from "../codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../codex/tokens.ts";

export function ToastHost({ bottomOffset = 88 }: { bottomOffset?: number }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const toast = useAppStore((state) => state.toast);
  const dismissToast = useAppStore((state) => state.dismissToast);

  useEffect(() => {
    if (toast === undefined) return undefined;
    const timer = setTimeout(() => dismissToast(), 3600);
    return () => clearTimeout(timer);
  }, [toast, dismissToast]);

  if (toast === undefined) return null;
  const dotColor =
    toast.tone === "error"
      ? colors.danger
      : toast.tone === "warn"
        ? colors.warn
        : toast.tone === "success"
          ? colors.online
          : colors.accent;
  const textColor = toast.tone === "error" ? colors.danger : toast.tone === "warn" ? colors.warn : colors.text;
  return (
    <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, bottom: bottomOffset, alignItems: "center", paddingHorizontal: metrics.space.lg }}>
      <Pressable
        accessibilityRole="alert"
        accessibilityLabel={toast.text}
        onPress={dismissToast}
        style={{
          maxWidth: "96%",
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
        <Text style={text(fonts.small, { color: textColor, lineHeight: Math.round(fonts.small * 1.4), flexShrink: 1 })}>{toast.text}</Text>
      </Pressable>
    </View>
  );
}