import { useState, type ReactNode } from "react";
import { Image, Pressable, ScrollView, Text, TextInput, View, type ViewStyle } from "react-native";
import { BOT_PERSONAL_MAX_NAME, type BotPersonalAvatar } from "@dsh-mobile/protocol";
import { AVATAR_PRESETS, botAvatarPreset } from "../../theme/appearance-identity.ts";
import { BOT_AVATAR_ACCESSORIES, type BotAppearance, type BotAvatarAccessory } from "../../theme/bot-appearance.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { ScalePressable, useHaptics } from "./Motion.tsx";
import { AvatarPortrait } from "../brand/AvatarPortrait.tsx";
import { requestAvatarMotion, type AvatarMotionRequest } from "../brand/avatar-motion.ts";
import { BOT_PICKER_ACCESSORY_IMAGES } from "../brand/bot-avatar-accessory-images.ts";
import { CircleCloseIcon } from "./icons.tsx";
import { Hint, text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

interface BotAppearancePickerProps {
  name: string;
  appearance: BotAppearance;
  onChange: (appearance: BotAppearance) => void;
  disabled: boolean;
  subtitle?: string | undefined;
  /** Small caption under the hero, used when there is no name field. */
  caption?: string | undefined;
  /** Optional field rendered between the hero and the appearance choices. */
  children?: ReactNode;
  /** Landscape create-bot: portrait on the left, fields and the pinned action on the right. */
  arrangement?: "stack" | "aside";
  leading?: ReactNode;
  footer?: ReactNode;
}

const APPEARANCE_TILE_SIZE = 44;
const PORTRAIT_COLUMNS = 5;
const PORTRAIT_COLUMN_GAP = metrics.space.lg;
const PORTRAIT_GRID: ViewStyle = {
  alignSelf: "center",
  width: "100%",
  maxWidth: PORTRAIT_COLUMNS * APPEARANCE_TILE_SIZE + (PORTRAIT_COLUMNS - 1) * PORTRAIT_COLUMN_GAP,
  justifyContent: "center",
  columnGap: PORTRAIT_COLUMN_GAP,
  rowGap: metrics.space.md,
};

/** A large preview, an optional name field, and separate role and accessory choices. */
export function BotAppearancePicker({
  name, appearance, onChange, disabled, subtitle, caption, children, arrangement = "stack", leading, footer,
}: BotAppearancePickerProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const haptic = useHaptics();
  const { reduceMotion } = useTheme();
  const presetId = botAvatarPreset(appearance.avatar);
  const selectedPreset = AVATAR_PRESETS.find(preset => preset.id === presetId) ?? AVATAR_PRESETS[0];
  const selectedAccessory = BOT_AVATAR_ACCESSORIES.find(option => option.id === appearance.accessory) ?? BOT_AVATAR_ACCESSORIES[0];
  const [picked, setPicked] = useState<{ appearance: BotAppearance; request: AvatarMotionRequest }>();
  const [intro, setIntro] = useState<AvatarMotionRequest>(() => requestAvatarMotion("greet"));
  const introMotion = { request: intro };
  const selectionMotion = !disabled && picked?.appearance.avatar === appearance.avatar &&
    picked.appearance.accessory === appearance.accessory ? { request: picked.request } : undefined;
  const heroMotion = selectionMotion ?? introMotion;

  function selectPortrait(avatar: BotPersonalAvatar) {
    haptic("selection");
    const next = { ...appearance, avatar };
    setPicked({ appearance: next, request: requestAvatarMotion("celebrate") });
    if (avatar !== appearance.avatar) onChange(next);
  }

  function selectAccessory(accessory: BotAvatarAccessory | null) {
    if (accessory === appearance.accessory) return;
    haptic("selection");
    const next = { ...appearance, accessory };
    setPicked({ appearance: next, request: requestAvatarMotion("celebrate") });
    onChange(next);
  }

  const hero = (
    <View style={{ alignItems: "center", gap: metrics.space.xs, paddingTop: metrics.space.xs }}>
      <Pressable accessibilityRole="button" accessible={!disabled && !reduceMotion} disabled={disabled || reduceMotion}
        accessibilityLabel={`让${name.trim() || selectedPreset.label}点头问好`}
        onPress={() => { haptic("light"); setPicked(undefined); setIntro(requestAvatarMotion("greet")); }}>
        <AvatarPortrait preset={selectedPreset.id} size={arrangement === "aside" ? 148 : 140}
          accessory={selectedAccessory.id} motion={heroMotion} />
      </Pressable>
      {caption || subtitle ? (
        <View style={{ alignItems: "center", gap: 2, paddingHorizontal: metrics.space.lg }}>
          {caption ? (
            <Text style={text(fonts.small, { color: colors.textSecondary, textAlign: "center" })}>
              {caption}
            </Text>
          ) : null}
          {subtitle ? (
            <Text style={text(fonts.tiny, { color: colors.textTertiary, textAlign: "center" })}>
              {subtitle}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
  const tracks = <>
      {children}

      <AppearanceTrack label="角色" optionsStyle={PORTRAIT_GRID}>
        {AVATAR_PRESETS.map(preset => {
          const selected = preset.id === selectedPreset.id;
          return (
            <AppearanceTile key={preset.id} label={preset.label} selected={selected} disabled={disabled}
              onPress={() => selectPortrait(preset.avatar)}>
              <AvatarPortrait
                preset={preset.id}
                size={38}
                accessory={selected ? selectedAccessory.id : undefined}
                motion={selected ? selectionMotion ?? introMotion : undefined}
              />
            </AppearanceTile>
          );
        })}
      </AppearanceTrack>

      <AppearanceTrack label="配件">
        {BOT_AVATAR_ACCESSORIES.map(({ id, label }) => (
          <AppearanceTile key={id ?? "none"} label={label} selected={id === selectedAccessory.id} disabled={disabled}
            onPress={() => selectAccessory(id)}>
            {id === null ? (
              <CircleCloseIcon size={20} color={colors.textSecondary} />
            ) : (
              <Image source={BOT_PICKER_ACCESSORY_IMAGES[id]} fadeDuration={0} resizeMode="contain"
                style={{ width: 30, height: 30 }} />
            )}
          </AppearanceTile>
        ))}
      </AppearanceTrack>
  </>;
  if (arrangement === "aside") {
    return (
      <View style={{ flex: 1, minHeight: 0, flexDirection: "row" }}>
        <View style={{ width: "38%", minWidth: 180, alignItems: "center", justifyContent: "center", padding: metrics.space.md }}>
          {hero}
        </View>
        <View style={{ flex: 1, minWidth: 0, borderLeftWidth: 1, borderLeftColor: colors.hairline }}>
          <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ padding: metrics.space.lg, gap: metrics.space.md }}>
            {leading}
            {tracks}
          </ScrollView>
          {footer ? <View style={{ paddingHorizontal: metrics.space.lg, paddingBottom: metrics.space.md }}>{footer}</View> : null}
        </View>
      </View>
    );
  }
  return (
    <View style={{ gap: metrics.space.md }}>
      {hero}
      {tracks}
    </View>
  );
}

function AppearanceTrack({ label, optionsStyle, children }: { label: string; optionsStyle?: ViewStyle; children: ReactNode }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <View style={{ gap: metrics.space.xs }}>
      <Text accessibilityRole="header" style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>{label}</Text>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={label}
        style={[{ flexDirection: "row", flexWrap: "wrap", gap: metrics.space.xs }, optionsStyle]}
      >
        {children}
      </View>
    </View>
  );
}

function AppearanceTile({ label, selected, disabled, onPress, children }: {
  label: string;
  selected: boolean;
  disabled: boolean;
  onPress: () => void;
  children: ReactNode;
}) {
  const colors = useCodexColors();
  return (
    <ScalePressable pressedScale={0.92}
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        width: APPEARANCE_TILE_SIZE,
        height: APPEARANCE_TILE_SIZE,
        borderRadius: APPEARANCE_TILE_SIZE / 2,
        borderWidth: 1.5,
        borderColor: selected ? colors.borderStrong : "transparent",
        backgroundColor: "transparent",
        alignItems: "center",
        justifyContent: "center",
        opacity: disabled ? 0.65 : pressed ? 0.72 : 1,
      })}
    >
      {children}
    </ScalePressable>
  );
}

interface BotIdentityFieldsProps extends Omit<BotAppearancePickerProps, "onChange" | "children" | "caption"> {
  onName: (name: string) => void;
  onAppearance: (appearance: BotAppearance) => void;
  onSubmit?: (() => void) | undefined;
}

export function BotIdentityFields({ name, appearance, onName, onAppearance, disabled, onSubmit, subtitle, arrangement, leading, footer }: BotIdentityFieldsProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const [focused, setFocused] = useState(false);
  const charCount = [...name.trim()].length;
  const overLimit = charCount > BOT_PERSONAL_MAX_NAME;

  return (
    <BotAppearancePicker name={name} appearance={appearance} onChange={onAppearance} disabled={disabled} subtitle={subtitle}
      arrangement={arrangement} leading={leading} footer={footer}>
      <View style={{ gap: metrics.space.xs }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", columnGap: metrics.space.sm }}>
          <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>名称</Text>
          <Text style={text(fonts.small, { color: overLimit ? colors.danger : colors.textTertiary })}>
            {`${charCount} / ${BOT_PERSONAL_MAX_NAME}`}
          </Text>
        </View>
        <TextInput
          accessibilityLabel="Bot 名称"
          placeholder="为 Bot 取个名字"
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholderTextColor={colors.textTertiary}
          value={name}
          onChangeText={onName}
          editable={!disabled}
          returnKeyType="done"
          autoCorrect={false}
          {...(onSubmit === undefined ? {} : { onSubmitEditing: onSubmit })}
          maxLength={BOT_PERSONAL_MAX_NAME * 2}
          style={text(fonts.large, {
            color: colors.text,
            textAlign: "center",
            minHeight: 56,
            borderRadius: 28,
            borderWidth: 1,
            borderColor: overLimit ? colors.danger : focused ? colors.text : colors.borderStrong,
            backgroundColor: colors.bgElevated,
            paddingHorizontal: metrics.space.lg,
            paddingVertical: metrics.space.sm,
          })}
        />
        {overLimit ? <Hint accessibilityLiveRegion="polite">名称最多 {BOT_PERSONAL_MAX_NAME} 个字符。</Hint> : null}
      </View>
    </BotAppearancePicker>
  );
}
