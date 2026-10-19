/**
 * NeuSheet: bottom sheet built on RN Modal. Used for host management, switch
 * confirmations and approval detail. The panel is a flat surface with a 1px
 * border, a 24dp top radius and a grabber bar (ChatGPT mobile sheet).
 *
 * P2 uses a fixed bottom inset (12dp) instead of safe-area-context because that
 * dependency breaks the Windows path-length-limited build. ⏳ P2+ follow-up.
 */
import type { ReactNode } from "react";
import { Modal, Pressable, ScrollView, Text, View, type StyleProp, type ViewStyle } from "react-native";

import { textStyle } from "../../theme/neumorphism.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { NeuIconButton } from "./buttons.tsx";

/** Approximate gesture/nav-bar clearance without safe-area-context. */
const BOTTOM_INSET = 12;

export interface NeuSheetProps {
  visible: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  children?: ReactNode;
  footer?: ReactNode;
  /** Set false for short content that must not scroll. */
  scroll?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function NeuSheet({ visible, onClose, title, subtitle, children, footer, scroll = true, style, testID }: NeuSheetProps) {
  const { tokens, reduceMotion } = useTheme();
  const content = (
    <View style={{ gap: tokens.space.x3 }}>
      {title !== undefined ? (
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: tokens.space.x3 }}>
          <View style={{ flex: 1, gap: tokens.space.x1 }}>
            <Text style={textStyle(tokens, "lg", { fontWeight: tokens.font.weightSemibold })}>{title}</Text>
            {subtitle !== undefined ? (
              <Text style={textStyle(tokens, "sm", { color: tokens.colors.textMuted })}>{subtitle}</Text>
            ) : null}
          </View>
          <NeuIconButton glyph="✕" accessibilityLabel="关闭" variant="ghost" onPress={onClose} />
        </View>
      ) : null}
      {children}
      {footer !== undefined ? <View style={{ marginTop: tokens.space.x2 }}>{footer}</View> : null}
    </View>
  );
  return (
    <Modal
      visible={visible}
      transparent
      animationType={reduceMotion ? "none" : "slide"}
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={{ flex: 1, justifyContent: "flex-end" }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭面板"
          onPress={onClose}
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: tokens.colors.overlay }}
        />
        <View
          testID={testID}
          style={[
            {
              backgroundColor: tokens.colors.bgSoft,
              borderTopLeftRadius: tokens.radius.lg,
              borderTopRightRadius: tokens.radius.lg,
              borderTopWidth: 1,
              borderColor: tokens.colors.border,
              paddingTop: tokens.space.x4,
              paddingHorizontal: tokens.space.x4,
              paddingBottom: BOTTOM_INSET + tokens.space.x3,
              maxHeight: "88%",
            },
            style,
          ]}
        >
          <View style={{ alignItems: "center", paddingBottom: tokens.space.x3 }}>
            <View style={{ width: 36, height: 4, borderRadius: 2, backgroundColor: tokens.colors.border }} />
          </View>
          {scroll ? (
            <ScrollView
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              contentContainerStyle={{ gap: tokens.space.x3 }}
            >
              {content}
            </ScrollView>
          ) : (
            content
          )}
        </View>
      </View>
    </Modal>
  );
}