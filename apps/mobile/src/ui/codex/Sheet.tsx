/**
 * Bottom sheet + slide-in drawer for the ChatGPT-style control surface.
 *
 * Both are plain RN Modals with a scrim: rows are flat, divided by hairlines,
 * and the sheet uses a grabber bar and a 24dp top radius.
 */
import type { ReactNode } from "react";
import { Modal, Pressable, ScrollView, Text, View } from "react-native";

import { CloseIcon } from "./icons.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

export interface SheetProps {
  visible: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  children: ReactNode;
  bottomInset: number;
  scroll?: boolean;
}

export function CodexSheet({ visible, onClose, title, subtitle, children, bottomInset, scroll = true }: SheetProps) {
  const colors = useCodexColors();
  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent onRequestClose={onClose}>
      <View style={{ flex: 1, justifyContent: "flex-end" }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭面板"
          onPress={onClose}
          style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: colors.overlay }}
        />
        <View
          style={{
            backgroundColor: colors.bgSheet,
            borderTopLeftRadius: metrics.radius.sheet,
            borderTopRightRadius: metrics.radius.sheet,
            borderTopWidth: 1,
            borderColor: colors.border,
            paddingTop: metrics.space.sm,
            paddingBottom: bottomInset + metrics.space.lg,
            maxHeight: "86%",
          }}
        >
          <View style={{ alignItems: "center", paddingBottom: metrics.space.sm }}>
            <View style={{ width: 36, height: 4, borderRadius: 2, backgroundColor: colors.borderStrong }} />
          </View>
          {title === undefined ? null : (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                paddingHorizontal: metrics.space.xl,
                paddingBottom: metrics.space.md,
                gap: metrics.space.md,
              }}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={text(metrics.font.header, { weight: "600", color: colors.text })}>{title}</Text>
                {subtitle === undefined ? null : (
                  <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>{subtitle}</Text>
                )}
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="关闭"
                onPress={onClose}
                hitSlop={8}
                style={{ padding: metrics.space.sm }}
              >
                <CloseIcon size={16} color={colors.textSecondary} />
              </Pressable>
            </View>
          )}
          {scroll ? (
            <ScrollView
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              contentContainerStyle={{ paddingBottom: metrics.space.sm }}
            >
              {children}
            </ScrollView>
          ) : (
            children
          )}
        </View>
      </View>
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
}: {
  icon?: ReactNode;
  title: string;
  note?: string;
  onPress: () => void;
  selected?: boolean;
  danger?: boolean;
  trailing?: ReactNode;
}) {
  const colors = useCodexColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => [
        {
          flexDirection: "row",
          alignItems: "center",
          gap: metrics.space.md,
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
        <Text style={text(metrics.font.body, { weight: "500", color: danger ? colors.danger : colors.text })}>{title}</Text>
        {note === undefined ? null : <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>{note}</Text>}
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
  children,
  footer,
}: {
  visible: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const colors = useCodexColors();
  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent onRequestClose={onClose}>
      <View style={{ flex: 1, flexDirection: "row", backgroundColor: colors.overlay }}>
        <View
          style={{
            width: "84%",
            backgroundColor: colors.bgElevated,
            borderRightWidth: 1,
            borderRightColor: colors.border,
            paddingTop: 56,
            paddingBottom: metrics.space.xl,
          }}
        >
          <View style={{ paddingHorizontal: metrics.space.xl, paddingBottom: metrics.space.lg, gap: 2 }}>
            <Text style={text(metrics.font.large, { weight: "700", color: colors.text })}>{title}</Text>
            {subtitle === undefined ? null : (
              <Text style={text(metrics.font.tiny, { color: colors.textTertiary })}>{subtitle}</Text>
            )}
          </View>
          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: metrics.space.lg }}>
            {children}
          </ScrollView>
          {footer === undefined ? null : (
            <View style={{ paddingHorizontal: metrics.space.xl, paddingTop: metrics.space.md }}>{footer}</View>
          )}
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="关闭菜单" onPress={onClose} style={{ flex: 1 }} />
      </View>
    </Modal>
  );
}

export function DrawerSectionLabel({ children }: { children: string }) {
  const colors = useCodexColors();
  return (
    <Text
      style={[
        text(metrics.font.micro, { color: colors.textTertiary, weight: "700", letterSpacing: 0.8 }),
        { paddingHorizontal: metrics.space.xl, paddingTop: metrics.space.lg, paddingBottom: metrics.space.sm },
      ]}
    >
      {children.toUpperCase()}
    </Text>
  );
}
