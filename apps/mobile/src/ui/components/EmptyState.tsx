/** Empty-state card used by hosts/sessions/pending/chat lists. */
import type { ReactNode } from "react";
import { Text, View } from "react-native";

import { textStyle } from "../../theme/neumorphism.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { NeuButton } from "../neu/buttons.tsx";
import { NeuCard } from "../neu/primitives.tsx";

export interface EmptyStateProps {
  glyph?: string;
  title: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
  children?: ReactNode;
}

export function EmptyState({ glyph = "◇", title, description, actionLabel, onAction, children }: EmptyStateProps) {
  const { tokens } = useTheme();
  return (
    <NeuCard padded style={{ alignItems: "center", gap: tokens.space.x3, paddingVertical: tokens.space.x6 }}>
      <Text style={[textStyle(tokens, "h2", { color: tokens.colors.accent }), { textAlign: "center" }]}>{glyph}</Text>
      <Text style={textStyle(tokens, "lg", { fontWeight: tokens.font.weightSemibold, textAlign: "center" })}>{title}</Text>
      {description !== undefined ? (
        <Text style={textStyle(tokens, "sm", { color: tokens.colors.textMuted, textAlign: "center" })}>{description}</Text>
      ) : null}
      {actionLabel !== undefined && onAction !== undefined ? (
        <NeuButton variant="primary" onPress={onAction} accessibilityLabel={actionLabel}>
          {actionLabel}
        </NeuButton>
      ) : null}
      {children}
    </NeuCard>
  );
}

/** Inline section heading for lists/settings groups. */
export function SectionLabel({ children }: { children: string }) {
  const { tokens } = useTheme();
  return (
    <View style={{ marginTop: tokens.space.x2, marginBottom: -tokens.space.x1 }}>
      <Text
        accessibilityRole="header"
        style={textStyle(tokens, "xs", {
          color: tokens.colors.textMuted,
          fontWeight: tokens.font.weightSemibold,
          letterSpacing: 0.8,
        })}
      >
        {children}
      </Text>
    </View>
  );
}
