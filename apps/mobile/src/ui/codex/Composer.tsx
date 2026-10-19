/**
 * Floating bottom composer: the ChatGPT-style capsule with "+", the input
 * ("问问 Codex"), and the send arrow / microphone action.
 */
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
}) {
  const colors = useCodexColors();
  const hasText = value.trim().length > 0;
  return (
    <View
      pointerEvents="box-none"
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
      <View
        style={{
          height: 54,
          borderRadius: metrics.radius.capsule,
          backgroundColor: colors.capsule,
          borderWidth: 1,
          borderColor: colors.capsuleBorder,
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: metrics.space.sm + 2,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="快捷操作"
          onPress={onPlus}
          hitSlop={6}
          style={({ pressed }) => [
            { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.bgPill, alignItems: "center", justifyContent: "center" },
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
          style={{ flex: 1, height: 44, color: colors.text, fontSize: metrics.font.body, paddingHorizontal: metrics.space.md }}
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
                width: 36,
                height: 36,
                borderRadius: 18,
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
              { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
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
