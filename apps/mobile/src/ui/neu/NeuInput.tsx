/**
 * NeuInput: inset (pressed-in) text field. When the platform cannot render
 * `inset` box shadows, the simplified-shadows fallback uses a darker filled
 * surface + 1px neutral rule, so the field still reads as recessed and keeps
 * WCAG contrast. No floating label magic: labels are explicit for a11y.
 */
import { forwardRef, useState, type ReactNode } from "react";
import {
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputInstance,
  type TextInputProps,
  type ViewStyle,
} from "react-native";

import { surfaceStyle, textStyle } from "../../theme/neumorphism.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { NeuHintText } from "./primitives.tsx";

export interface NeuInputProps extends Omit<TextInputProps, "style"> {
  label?: string;
  hint?: string;
  error?: string;
  containerStyle?: StyleProp<ViewStyle>;
  /** Rendered to the right inside the field shell (e.g. a unit or counter). */
  right?: ReactNode;
  /** Min height; text areas pass a larger value. */
  minHeight?: number;
}

export const NeuInput = forwardRef<TextInputInstance, NeuInputProps>(function NeuInput(
  { label, hint, error, containerStyle, right, minHeight = 48, onFocus, onBlur, editable = true, ...rest },
  ref,
) {
  const { tokens } = useTheme();
  const [focused, setFocused] = useState(false);
  const border = error !== undefined ? tokens.colors.danger : focused ? tokens.colors.accent : tokens.colors.border;
  return (
    <View style={[{ gap: tokens.space.x2 }, containerStyle]}>
      {label !== undefined ? (
        <Text style={textStyle(tokens, "sm", { fontWeight: tokens.font.weightMedium })}>{label}</Text>
      ) : null}
      <View
        style={[
          {
            flexDirection: "row",
            alignItems: "center",
            borderRadius: tokens.radius.sm,
            paddingHorizontal: tokens.space.x3,
            minHeight,
            borderWidth: focused ? 1 : 0,
            borderColor: border,
          },
          surfaceStyle(tokens, "inset-md"),
        ]}
      >
        <TextInput
          ref={ref}
          {...rest}
          editable={editable}
          onFocus={(event) => {
            setFocused(true);
            onFocus?.(event);
          }}
          onBlur={(event) => {
            setFocused(false);
            onBlur?.(event);
          }}
          placeholderTextColor={tokens.colors.textMuted}
          selectionColor={tokens.colors.accent}
          style={[
            textStyle(tokens, "base", { flex: 1, paddingVertical: tokens.space.x3 }),
            rest.multiline === true ? { textAlignVertical: "top", minHeight: minHeight - 24 } : {},
          ]}
          accessibilityLabel={rest.accessibilityLabel ?? label}
        />
        {right !== undefined ? <View style={{ marginLeft: tokens.space.x2 }}>{right}</View> : null}
      </View>
      {error !== undefined ? <NeuHintText tone="danger">{error}</NeuHintText> : hint !== undefined ? <NeuHintText>{hint}</NeuHintText> : null}
    </View>
  );
});

/** Inset "code" display used by pairing confirmation (read-only, monospace). */
export function NeuCodeBlock({ text, style }: { text: string; style?: StyleProp<ViewStyle> }) {
  const { tokens } = useTheme();
  return (
    <View
      style={[
        { borderRadius: tokens.radius.sm, padding: tokens.space.x3 },
        surfaceStyle(tokens, "inset-md"),
        style,
      ]}
    >
      <Text
        selectable
        style={textStyle(tokens, "sm", {
          fontFamily: tokens.font.mono,
          lineHeight: Math.round(tokens.font.size.sm * 1.5),
        })}
      >
        {text}
      </Text>
    </View>
  );
}

export const inputStyles = StyleSheet.create({
  full: { alignSelf: "stretch" },
});
