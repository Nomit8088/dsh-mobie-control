/**
 * Neutral form controls for the unified Codex mobile surface.
 * Motion is intentionally omitted so reduced-motion needs no special case.
 */
import { Pressable, Text, View, type StyleProp, type ViewStyle } from "react-native";

import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

const MIN_TAP_TARGET = 44;

export interface CodexSwitchProps {
  value: boolean;
  onValueChange: (value: boolean) => void;
  accessibilityLabel: string;
  accessibilityHint?: string;
  disabled?: boolean;
}

export function CodexSwitch({ value, onValueChange, accessibilityLabel, accessibilityHint, disabled = false }: CodexSwitchProps) {
  const colors = useCodexColors();
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      onPress={() => onValueChange(!value)}
      hitSlop={6}
      style={{ minHeight: MIN_TAP_TARGET, minWidth: MIN_TAP_TARGET, justifyContent: "center", opacity: disabled ? 0.5 : 1 }}
    >
      <View
        style={{
          width: 44,
          height: 26,
          borderRadius: 13,
          padding: 3,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: value ? "flex-end" : "flex-start",
          backgroundColor: value ? colors.v2Action : colors.textTertiary,
        }}
      >
        <View
          style={{
            width: 20,
            height: 20,
            borderRadius: 10,
            backgroundColor: value ? colors.v2ActionInk : colors.invert,
          }}
        />
      </View>
    </Pressable>
  );
}

export interface CodexSegmentedOption<T extends string> {
  value: T;
  label: string;
  accessibilityLabel?: string;
}

export interface CodexSegmentedProps<T extends string> {
  options: ReadonlyArray<CodexSegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  accessibilityLabel?: string;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}

export function CodexSegmented<T extends string>({
  options,
  value,
  onChange,
  accessibilityLabel,
  disabled = false,
  style,
}: CodexSegmentedProps<T>) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={accessibilityLabel}
      style={[
        {
          flexDirection: "row",
          alignSelf: "stretch",
          borderRadius: 14,
          padding: 3,
          gap: metrics.space.xs,
          backgroundColor: colors.v2Soft,
        },
        style,
      ]}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityLabel={option.accessibilityLabel ?? option.label}
            accessibilityState={{ checked: selected, selected, disabled }}
            disabled={disabled}
            onPress={() => onChange(option.value)}
            style={[
              {
                flex: 1,
                minHeight: MIN_TAP_TARGET,
                borderRadius: 11,
                alignItems: "center",
                justifyContent: "center",
                paddingHorizontal: metrics.space.sm,
              },
              selected
                ? { backgroundColor: colors.bg, elevation: 2 }
                : { backgroundColor: "transparent" },
            ]}
          >
            <Text
              numberOfLines={2}
              style={text(fonts.small, {
                color: selected ? colors.text : colors.textSecondary,
                textAlign: "center",
                weight: selected ? "600" : "400",
              })}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
