/**
 * Slim floating Codex command capsule with quick actions and send control.
 */
import type { ReactNode } from "react";
import { Pressable, TextInput, View } from "react-native";

import { ArrowUpIcon, MicIcon, PlusIcon } from "./icons.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

export function CodexComposer({
  value,
  onChange,
  onSend,
  onPlus,
  onMic,
  placeholder,
  sending,
  disabled,
  bottomInset,
  accessory,
  onHeightChange,
}: {
  value: string;
  onChange: (next: string) => void;
  onSend: () => void;
  onPlus: () => void;
  onMic: () => void;
  placeholder: string;
  sending?: boolean;
  disabled?: boolean;
  bottomInset: number;
  accessory?: ReactNode;
  onHeightChange?: (height: number) => void;
}) {
  const colors = useCodexColors();
  const hasText = value.trim().length > 0;
  return (
    <View
      pointerEvents="box-none"
      onLayout={(event) => onHeightChange?.(event.nativeEvent.layout.height + metrics.space.lg)}
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
        paddingHorizontal: metrics.space.lg,
        paddingBottom: bottomInset + metrics.space.md,
        paddingTop: metrics.space.sm,
      }}
    >
      {accessory === undefined ? null : <View style={{ marginHorizontal: -metrics.space.lg, paddingBottom: metrics.space.sm, backgroundColor: colors.bg }}>{accessory}</View>}
      <View
        style={{
          minHeight: 56,
          borderRadius: metrics.radius.capsule,
          backgroundColor: colors.capsule,
          borderWidth: 1,
          borderColor: colors.capsuleBorder,
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: metrics.space.sm + 2,
          paddingVertical: metrics.space.xs,
          gap: 2,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="快捷操作"
          onPress={onPlus}
          hitSlop={6}
          style={({ pressed }) => [
            { minWidth: 44, minHeight: 44, borderRadius: 22, backgroundColor: colors.bgPill, alignItems: "center", justifyContent: "center" },
            pressed ? { opacity: 0.65 } : null,
          ]}
        >
          <PlusIcon size={17} color={colors.text} />
        </Pressable>

        <TextInput
          accessibilityLabel="向电脑发送控制指令"
          placeholder={placeholder}
          placeholderTextColor={colors.textTertiary}
          value={value}
          onChangeText={onChange}
          onSubmitEditing={onSend}
          returnKeyType="send"
          editable={!disabled}
          multiline={false}
          style={{ flex: 1, minWidth: 0, minHeight: 44, color: colors.text, fontSize: metrics.font.body, paddingHorizontal: metrics.space.md, paddingVertical: metrics.space.sm }}
        />

        {hasText ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="发送指令"
            accessibilityState={{ busy: sending === true, disabled: disabled === true }}
            onPress={onSend}
            disabled={sending === true || disabled === true}
            hitSlop={6}
            style={({ pressed }) => [
              {
                minWidth: 44,
                minHeight: 44,
                borderRadius: 22,
                backgroundColor: colors.text,
                alignItems: "center",
                justifyContent: "center",
                opacity: sending === true || disabled === true ? 0.5 : 1,
              },
              pressed ? { opacity: 0.8 } : null,
            ]}
          >
            <ArrowUpIcon size={17} color={colors.invert} />
          </Pressable>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="语音与快捷指令"
            onPress={onMic}
            hitSlop={6}
            style={({ pressed }) => [
              { minWidth: 44, minHeight: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
              pressed ? { opacity: 0.6 } : null,
            ]}
          >
            <MicIcon color={colors.text} />
          </Pressable>
        )}
      </View>
    </View>
  );
}
