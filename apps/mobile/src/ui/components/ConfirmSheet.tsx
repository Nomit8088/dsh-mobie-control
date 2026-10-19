/** Confirm dialog used for destructive/irreversible actions (forget host etc.). */
import type { ReactNode } from "react";
import { Text, View } from "react-native";

import { textStyle } from "../../theme/neumorphism.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { NeuButton, NeuButtonRow } from "../neu/buttons.tsx";
import { NeuHintText } from "../neu/primitives.tsx";
import { NeuSheet } from "../neu/NeuSheet.tsx";

export interface ConfirmSheetProps {
  visible: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
  children?: ReactNode;
}

export function ConfirmSheet({
  visible,
  title,
  message,
  confirmLabel,
  cancelLabel = "取消",
  danger = false,
  onConfirm,
  onClose,
  children,
}: ConfirmSheetProps) {
  const { tokens } = useTheme();
  return (
    <NeuSheet visible={visible} onClose={onClose} title={title} scroll={false}>
      <View
        style={{
          borderRadius: tokens.radius.md,
          padding: tokens.space.x3,
          backgroundColor: tokens.colors.bgSecondary,
          borderWidth: 1,
          borderColor: tokens.colors.border,
        }}
      >
        <Text style={textStyle(tokens, "base", { lineHeight: Math.round(tokens.font.size.base * 1.5) })}>{message}</Text>
      </View>
      {children}
      {danger ? <NeuHintText tone="danger">此操作不可撤销。</NeuHintText> : null}
      <NeuButtonRow>
        <NeuButton variant="secondary" onPress={onClose} accessibilityLabel={cancelLabel}>
          {cancelLabel}
        </NeuButton>
        <NeuButton variant={danger ? "danger" : "primary"} onPress={onConfirm} accessibilityLabel={confirmLabel}>
          {confirmLabel}
        </NeuButton>
      </NeuButtonRow>
    </NeuSheet>
  );
}