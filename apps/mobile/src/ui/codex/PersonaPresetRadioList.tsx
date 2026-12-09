import { Pressable, Text, View } from "react-native";
import type { BotPersonaPreset } from "@dsh-mobile/protocol";
import { BOT_PERSONA_PRESET_OPTIONS } from "./bot-ui-helpers.ts";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

/**
 * Compact single-line persona preset radio list. Only the selected option expands
 * to show its description, keeping the instructions editor above the fold.
 */
export function PersonaPresetRadioList({
  value,
  disabled,
  onChange,
}: {
  value: BotPersonaPreset;
  disabled: boolean;
  onChange: (next: BotPersonaPreset) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <View
      accessibilityRole="radiogroup"
      style={{
        borderRadius: metrics.radius.card,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.bgElevated,
        overflow: "hidden",
        opacity: disabled ? 0.65 : 1,
      }}
    >
      {BOT_PERSONA_PRESET_OPTIONS.map((option, index) => {
        const selected = value === option.value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityHint={selected ? option.description : undefined}
            accessibilityState={{ selected, disabled }}
            disabled={disabled}
            onPress={() => onChange(option.value)}
            style={({ pressed }) => ({
              minHeight: 44,
              justifyContent: "center",
              paddingHorizontal: metrics.space.md,
              paddingVertical: metrics.space.sm,
              gap: 2,
              borderTopWidth: index === 0 ? 0 : 1,
              borderTopColor: colors.hairline,
              backgroundColor: pressed ? colors.bgRow : "transparent",
            })}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
              <View
                style={{
                  width: 18,
                  height: 18,
                  borderRadius: 9,
                  borderWidth: 2,
                  borderColor: selected ? colors.text : colors.borderStrong,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {selected ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.text }} /> : null}
              </View>
              <Text numberOfLines={1} style={text(fonts.body, { color: colors.text, weight: selected ? "600" : "400", flex: 1 })}>
                {option.label}
              </Text>
            </View>
            {selected ? (
              <Text style={text(fonts.micro, { color: colors.textSecondary, paddingLeft: 18 + metrics.space.sm })}>
                {option.description}
              </Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}
