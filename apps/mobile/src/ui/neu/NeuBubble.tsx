/**
 * NeuBubble: chat message surface.
 * - assistant: raised bubble, same colour family as the page;
 * - user: accent fill + soft shadow (text contrast is why the accent is used);
 * - notice: centred muted line (transport/interaction status, never a message);
 * - unknown: inset placeholder so unsupported event types stay visible but are
 *   not mistaken for model output.
 */
import type { ReactNode } from "react";
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";

import { surfaceStyle, textStyle } from "../../theme/neumorphism.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { NeuBadge, NeuHintText } from "./primitives.tsx";

export type NeuBubbleVariant = "user" | "assistant" | "notice" | "unknown";

export interface NeuBubbleProps {
  variant?: NeuBubbleVariant;
  children: ReactNode;
  /** Clock/relative time displayed under the bubble. */
  meta?: string;
  /** Long-content marker: never render truncated content as complete. */
  truncated?: boolean;
  /** Assistant text currently streaming (shows a block cursor). */
  streaming?: boolean;
  footer?: ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function NeuBubble({
  variant = "assistant",
  children,
  meta,
  truncated = false,
  streaming = false,
  footer,
  style,
  testID,
}: NeuBubbleProps) {
  const { tokens } = useTheme();
  if (variant === "notice") {
    return (
      <View style={[{ alignItems: "center", paddingVertical: tokens.space.x2 }, style]} testID={testID}>
        {typeof children === "string" ? (
          <Text style={[textStyle(tokens, "xs", { color: tokens.colors.textMuted, textAlign: "center" }), styles.notice]}>
            {children}
          </Text>
        ) : (
          children
        )}
      </View>
    );
  }
  const isUser = variant === "user";
  const isUnknown = variant === "unknown";
  const shellStyle: ViewStyle = isUser
    ? {
        backgroundColor: tokens.colors.accent,
        borderRadius: tokens.radius.lg,
        borderBottomRightRadius: tokens.radius.sm,
        paddingHorizontal: tokens.space.x3 + 2,
        paddingVertical: tokens.space.x3,
        maxWidth: "86%",
        alignSelf: "flex-end",
      }
    : {
        backgroundColor: tokens.colors.bg,
        borderRadius: tokens.radius.lg,
        borderBottomLeftRadius: tokens.radius.sm,
        paddingHorizontal: tokens.space.x3 + 2,
        paddingVertical: tokens.space.x3,
        maxWidth: "92%",
        alignSelf: "flex-start",
        gap: tokens.space.x2,
      };
  const textColor = isUser ? tokens.colors.accentInk : isUnknown ? tokens.colors.textMuted : tokens.colors.text;
  return (
    <View
      testID={testID}
      style={[
        shellStyle,
        surfaceStyle(tokens, isUnknown ? "inset-sm" : isUser ? "raised-sm" : "raised-sm"),
        isUnknown ? { borderWidth: 0 } : null,
        style,
      ]}
    >
      {typeof children === "string" ? (
        <Text
          selectable
          style={textStyle(tokens, "base", {
            color: textColor,
            lineHeight: Math.round(tokens.font.size.base * 1.5),
          })}
        >
          {children}
          {streaming ? <Text style={{ color: isUser ? tokens.colors.accentInk : tokens.colors.accent }}> ▍</Text> : null}
        </Text>
      ) : (
        children
      )}
      {truncated ? (
        <View style={{ flexDirection: "row", marginTop: tokens.space.x2 }}>
          <NeuBadge tone="warn" accessibilityLabel="内容过长，已截断显示">
            内容过长 · 已截断
          </NeuBadge>
        </View>
      ) : null}
      {meta !== undefined ? (
        <Text
          style={textStyle(tokens, "xs", {
            color: isUser ? tokens.colors.accentInk : tokens.colors.textMuted,
            opacity: isUser ? 0.85 : 1,
            textAlign: isUser ? "right" : "left",
          })}
        >
          {meta}
        </Text>
      ) : null}
      {footer}
    </View>
  );
}

/** Assistant streaming placeholder row with stop affordance. */
export function NeuStreamingBubble({ text, footer }: { text: string; footer?: ReactNode }) {
  const { tokens } = useTheme();
  if (text.trim().length === 0) {
    return (
      <View
        style={[
          {
            alignSelf: "flex-start",
            backgroundColor: tokens.colors.bg,
            borderRadius: tokens.radius.lg,
            borderBottomLeftRadius: tokens.radius.sm,
            paddingHorizontal: tokens.space.x4,
            paddingVertical: tokens.space.x3,
            maxWidth: "92%",
            flexDirection: "row",
            alignItems: "center",
            gap: tokens.space.x2,
          },
          surfaceStyle(tokens, "raised-sm"),
        ]}
      >
        <NeuHintText>正在思考</NeuHintText>
        <Text style={{ color: tokens.colors.accent }}>▍</Text>
        {footer}
      </View>
    );
  }
  return (
    <NeuBubble variant="assistant" streaming footer={footer}>
      {text}
    </NeuBubble>
  );
}

const styles = StyleSheet.create({
  notice: { maxWidth: "92%", lineHeight: 18 },
});
