import { TextInput, View } from "react-native";
import { SearchIcon } from "./icons.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export function SearchField({ label, value, onChangeText }: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <View style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: metrics.space.sm,
      paddingHorizontal: metrics.space.md, borderRadius: metrics.radius.capsule,
      backgroundColor: colors.bgElevated, borderWidth: 1, borderColor: colors.border }}>
      <SearchIcon size={16} color={colors.textSecondary} />
      <TextInput accessibilityLabel={label} placeholder={label} placeholderTextColor={colors.textTertiary}
        value={value} onChangeText={onChangeText} autoCorrect={false} autoCapitalize="none" returnKeyType="search"
        underlineColorAndroid="transparent" style={text(fonts.body, { color: colors.text, flex: 1, minHeight: 44 })} />
    </View>
  );
}
