import type { ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

import { useScreenInsets } from "../hooks/useScreenInsets.ts";
import { LAYOUT } from "../hooks/layout-frame.ts";
import { ChevronLeftIcon, CloseIcon } from "./icons.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export function ChatDetailPanel({ title, onClose, onBack, headerAction, children }: {
  title: string;
  onClose: () => void;
  onBack?: (() => void) | undefined;
  headerAction?: ReactNode | undefined;
  children: ReactNode;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  return (
    <View style={{
      width: LAYOUT.detailWidth,
      borderLeftWidth: 1,
      borderLeftColor: colors.hairline,
      backgroundColor: colors.bgSheet,
      paddingBottom: insets.bottom,
    }}>
      <View style={{
        minHeight: 48,
        flexDirection: "row",
        alignItems: "center",
        gap: metrics.space.xs,
        paddingLeft: metrics.space.md,
        paddingRight: metrics.space.xs,
        borderBottomWidth: 1,
        borderBottomColor: colors.hairline,
      }}>
        {onBack ? (
          <Pressable accessibilityRole="button" accessibilityLabel="返回上一级" onPress={onBack}
            style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center",
              backgroundColor: pressed ? colors.bgRow : "transparent" })}>
            <ChevronLeftIcon size={18} color={colors.text} />
          </Pressable>
        ) : null}
        <Text accessibilityRole="header" numberOfLines={1} style={text(fonts.header, { color: colors.text, weight: "600", flex: 1 })}>{title}</Text>
        {headerAction}
        <Pressable accessibilityRole="button" accessibilityLabel="关闭" onPress={onClose}
          style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center",
            backgroundColor: pressed ? colors.bgRow : "transparent" })}>
          <CloseIcon size={16} color={colors.textSecondary} />
        </Pressable>
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1 }}
        contentContainerStyle={{ paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.md, gap: metrics.space.sm }}>
        {children}
      </ScrollView>
    </View>
  );
}
