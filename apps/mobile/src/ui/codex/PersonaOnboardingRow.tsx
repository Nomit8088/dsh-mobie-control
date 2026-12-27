import { Text, View } from "react-native";
import { BusyIndicator } from "./Motion.tsx";
import type { BotPersonaPreset } from "@dsh-mobile/protocol";
import { PERSONA_ONBOARDING_OPTIONS } from "./personal-settings-view.ts";
import { Pill, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

/** First-chat persona quick picks shown in the empty personal Bot transcript. */
export function PersonaOnboardingRow({
  saving,
  onSelect,
}: {
  /** Preset being saved, or `null` when idle. */
  saving: BotPersonaPreset | null;
  onSelect: (preset: BotPersonaPreset) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <View style={{ alignSelf: "stretch", alignItems: "center", gap: metrics.space.xs }}>
      <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600", textAlign: "center" })}>
        选个回复风格
      </Text>
      <View style={{ flexDirection: "row", justifyContent: "center", flexWrap: "wrap", gap: metrics.space.xs }}>
        {PERSONA_ONBOARDING_OPTIONS.map(option => (
          <Pill
            key={option.value}
            tone={saving === option.value ? "active" : "idle"}
            accessibilityLabel={`回复风格：${option.label}`}
            onPress={saving === null ? () => onSelect(option.value) : undefined}
          >
            {saving === option.value ? <BusyIndicator size="small" color={colors.textSecondary} /> : null}
            <Text style={text(fonts.tiny, { color: colors.text, weight: "500" })}>{option.label}</Text>
          </Pill>
        ))}
      </View>
      <Text style={text(fonts.micro, { color: colors.textTertiary, textAlign: "center" })}>
        当前为默认自然，之后可在 Bot 设置中修改
      </Text>
    </View>
  );
}
