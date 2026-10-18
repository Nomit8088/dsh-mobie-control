/**
 * Neumorphic form controls: NeuSwitch (settings toggles) and NeuSegmented
 * (mutually exclusive choice, e.g. dark mode / font size).
 *
 * The selected segment raises out of an inset track, matching the style pack.
 * Motion is intentionally omitted (no slide animation) so the reduced-motion
 * setting never needs a special case.
 */
import { Pressable, Text, View, type StyleProp, type ViewStyle } from "react-native";

import { MIN_TAP_TARGET, surfaceStyle, textStyle } from "../../theme/neumorphism.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";

export interface NeuSwitchProps {
  value: boolean;
  onValueChange: (value: boolean) => void;
  accessibilityLabel: string;
  accessibilityHint?: string;
  disabled?: boolean;
}

export function NeuSwitch({ value, onValueChange, accessibilityLabel, accessibilityHint, disabled = false }: NeuSwitchProps) {
  const { tokens } = useTheme();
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
        style={[
          {
            width: 52,
            height: 30,
            borderRadius: 15,
            padding: 4,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: value ? "flex-end" : "flex-start",
          },
          surfaceStyle(tokens, "inset-sm"),
        ]}
      >
        <View
          style={[
            { width: 22, height: 22, borderRadius: 11, backgroundColor: value ? tokens.colors.accent : tokens.colors.bg },
            surfaceStyle(tokens, "raised-sm"),
          ]}
        />
      </View>
    </Pressable>
  );
}

export interface NeuSegmentedOption<T extends string> {
  value: T;
  label: string;
  accessibilityLabel?: string;
}

export interface NeuSegmentedProps<T extends string> {
  options: ReadonlyArray<NeuSegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  accessibilityLabel?: string;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}

export function NeuSegmented<T extends string>({
  options,
  value,
  onChange,
  accessibilityLabel,
  disabled = false,
  style,
}: NeuSegmentedProps<T>) {
  const { tokens } = useTheme();
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={accessibilityLabel}
      style={[
        {
          flexDirection: "row",
          alignSelf: "stretch",
          borderRadius: tokens.radius.pill,
          padding: 4,
          gap: tokens.space.x1,
        },
        surfaceStyle(tokens, "inset-md"),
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
            accessibilityState={{ selected, disabled }}
            disabled={disabled}
            onPress={() => onChange(option.value)}
            style={[
              {
                flex: 1,
                minHeight: MIN_TAP_TARGET - 8,
                borderRadius: tokens.radius.pill,
                alignItems: "center",
                justifyContent: "center",
                paddingHorizontal: tokens.space.x2,
              },
              selected
                ? [{ backgroundColor: tokens.colors.bg }, surfaceStyle(tokens, "raised-sm")]
                : { backgroundColor: "transparent" },
            ]}
          >
            <Text
              numberOfLines={1}
              style={textStyle(tokens, "sm", {
                color: selected ? tokens.colors.text : tokens.colors.textMuted,
                fontWeight: selected ? tokens.font.weightSemibold : tokens.font.weightRegular,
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

/** Inset progress rail with a raised accent fill (used by self-test). */
export function NeuProgress({ ratio }: { ratio: number }) {
  const { tokens } = useTheme();
  const clamped = Math.max(0, Math.min(1, ratio));
  return (
    <View style={[{ height: 10, borderRadius: 5, overflow: "hidden" }, surfaceStyle(tokens, "inset-sm")]}>
      <View
        style={{
          width: `${Math.round(clamped * 100)}%`,
          height: "100%",
          borderRadius: 5,
          backgroundColor: tokens.colors.accent,
        }}
      />
    </View>
  );
}
