/** Transient toast host (bottom of the screen); dismisses itself after 3.6s. */
import { useEffect } from "react";
import { Pressable, Text, View } from "react-native";

import { useAppStore } from "../../store/AppStoreProvider.tsx";
import { textStyle } from "../../theme/neumorphism.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";

export function ToastHost() {
  const { tokens } = useTheme();
  const toast = useAppStore((state) => state.toast);
  const dismissToast = useAppStore((state) => state.dismissToast);

  useEffect(() => {
    if (toast === undefined) return undefined;
    const timer = setTimeout(() => dismissToast(), 3600);
    return () => clearTimeout(timer);
  }, [toast, dismissToast]);

  if (toast === undefined) return null;
  const color =
    toast.tone === "error"
      ? tokens.colors.danger
      : toast.tone === "warn"
        ? tokens.colors.warn
        : toast.tone === "success"
          ? tokens.colors.success
          : tokens.colors.text;
  return (
    <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, bottom: 88, alignItems: "center" }}>
      <Pressable
        accessibilityRole="alert"
        accessibilityLabel={toast.text}
        onPress={dismissToast}
        style={[
          {
            maxWidth: "92%",
            backgroundColor: tokens.colors.bgSoft,
            borderRadius: tokens.radius.md,
            borderWidth: 1,
            borderColor: tokens.colors.border,
            paddingHorizontal: tokens.space.x4,
            paddingVertical: tokens.space.x3,
          },
        ]}
      >
        <Text style={textStyle(tokens, "sm", { color, textAlign: "center" })}>{toast.text}</Text>
      </Pressable>
    </View>
  );
}