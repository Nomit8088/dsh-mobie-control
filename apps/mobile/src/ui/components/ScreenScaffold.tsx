/**
 * ScreenScaffold: shared page frame for the secondary screens (settings,
 * pairing, pending centre). It follows the same flat ChatGPT-style chrome as
 * the home screen: black canvas, a hairline under the bar, a thin back chevron
 * and a 20sp semibold title. No shadows and no accent fills.
 *
 * Safe area: react-native-safe-area-context is intentionally NOT used in P2
 * (Windows 260-char build path limit breaks its codegen). The top inset is
 * approximated with `StatusBar.currentHeight`; true safe-area insets are a
 * P2+ follow-up. ⏳
 */
import type { ReactNode } from "react";
import { Pressable, ScrollView, StatusBar, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";

import { textStyle } from "../../theme/neumorphism.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { ChevronLeftIcon } from "../codex/icons.tsx";
import { ConnectionBanner } from "./ConnectionBanner.tsx";
import { ToastHost } from "./ToastHost.tsx";

export interface ScreenScaffoldProps {
  title: string;
  subtitle?: string;
  onBack?: () => void;
  backLabel?: string;
  right?: ReactNode;
  children: ReactNode;
  /** Wrap children in a vertical ScrollView (forms / settings). */
  scroll?: boolean;
  /** Show the connection phase banner right below the top bar. */
  showBanner?: boolean;
  footer?: ReactNode;
  contentContainerStyle?: StyleProp<ViewStyle>;
  /** Hides the top bar (used by the splash/loading shell). */
  hideTopBar?: boolean;
}

export function ScreenScaffold({
  title,
  subtitle,
  onBack,
  backLabel = "返回",
  right,
  children,
  scroll = false,
  showBanner = true,
  footer,
  contentContainerStyle,
  hideTopBar = false,
}: ScreenScaffoldProps) {
  const { tokens } = useTheme();
  // Approximation only; see the file header note.
  const topInset = StatusBar.currentHeight ?? 0;
  const body = (
    <View style={{ flex: 1, gap: tokens.space.x3 }}>
      {showBanner ? <ConnectionBanner /> : null}
      {scroll ? (
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={[{ gap: tokens.space.x4, paddingBottom: tokens.space.x8 }, contentContainerStyle]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {children}
        </ScrollView>
      ) : (
        <View style={[{ flex: 1, gap: tokens.space.x3 }, contentContainerStyle]}>{children}</View>
      )}
      {footer !== undefined ? <View>{footer}</View> : null}
    </View>
  );
  return (
    <View style={[styles.root, { backgroundColor: tokens.colors.bg, paddingTop: topInset }]}>
      {hideTopBar ? null : (
        <View
          style={[
            styles.topBar,
            {
              paddingHorizontal: tokens.space.x2,
              paddingVertical: tokens.space.x2,
              gap: tokens.space.x1,
              borderBottomWidth: StyleSheet.hairlineWidth,
              borderBottomColor: tokens.colors.border,
            },
          ]}
        >
          {onBack !== undefined ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={backLabel}
              onPress={onBack}
              hitSlop={10}
              style={({ pressed }) => [
                { width: 40, height: 40, alignItems: "center", justifyContent: "center", borderRadius: 20 },
                pressed ? { backgroundColor: tokens.colors.bgSecondary } : null,
              ]}
            >
              <ChevronLeftIcon size={18} color={tokens.colors.text} />
            </Pressable>
          ) : (
            <View style={{ width: tokens.space.x3 }} />
          )}
          <View style={{ flex: 1, paddingHorizontal: tokens.space.x2 }}>
            <Text
              accessibilityRole="header"
              numberOfLines={1}
              style={textStyle(tokens, "xl", { fontWeight: tokens.font.weightSemibold })}
            >
              {title}
            </Text>
            {subtitle !== undefined ? (
              <Text numberOfLines={1} style={textStyle(tokens, "xs", { color: tokens.colors.textMuted })}>
                {subtitle}
              </Text>
            ) : null}
          </View>
          {right !== undefined ? <View style={{ flexDirection: "row", gap: tokens.space.x1 }}>{right}</View> : null}
        </View>
      )}
      <View style={{ flex: 1, paddingHorizontal: tokens.space.x4 }}>{body}</View>
      <ToastHost />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  topBar: { flexDirection: "row", alignItems: "center" },
});