import type { ComponentRef, Ref } from "react";
import { Pressable, TextInput, View } from "react-native";
import { CircleCloseIcon, SearchIcon } from "./icons.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export function SearchField({ label, value, onChangeText, inputRef }: {
  label: string;
  inputRef?: Ref<ComponentRef<typeof TextInput>>;
  value: string;
  onChangeText: (value: string) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <View style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: metrics.space.sm,
      paddingHorizontal: metrics.space.md, borderRadius: metrics.radius.capsule,
      backgroundColor: colors.v2Soft }}>
      <SearchIcon size={16} color={colors.textSecondary} />
      <TextInput ref={inputRef} accessibilityLabel={label} placeholder={label} placeholderTextColor={colors.textTertiary}
        value={value} onChangeText={onChangeText} autoCorrect={false} autoCapitalize="none" returnKeyType="search"
        underlineColorAndroid="transparent" style={text(fonts.body, { color: colors.text, flex: 1, minHeight: 44 })} />
      {value.length > 0 && <Pressable accessibilityLabel="清空搜索" accessibilityRole="button" onPress={() => onChangeText("")}
        style={({ pressed }) => ({ width: 44, height: 44, marginRight: -metrics.space.md, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.65 : 1 })}>
        <CircleCloseIcon size={18} color={colors.textSecondary} />
      </Pressable>}
    </View>
  );
}
