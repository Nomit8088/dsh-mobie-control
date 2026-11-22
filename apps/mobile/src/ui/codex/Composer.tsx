import { useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, TextInput, useWindowDimensions, View } from "react-native";
import { ArrowUpIcon, MicIcon, PlusIcon, StopIcon } from "./icons.tsx";
import { ActionButton } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

const INPUT_MIN_HEIGHT = 44;
const LINE_HEIGHT = Math.round(metrics.font.body * 1.4);
const VERTICAL_PADDING = Math.floor((INPUT_MIN_HEIGHT - LINE_HEIGHT) / 2);

export function ComposerIconButton({ label, hint, children, onPress, onLongPress, disabled = false, busy = false, filled = false }: {
  label: string;
  hint?: string | undefined;
  children: ReactNode;
  onPress: () => void;
  onLongPress?: (() => void) | undefined;
  disabled?: boolean;
  busy?: boolean;
  filled?: boolean;
}) {
  const colors = useCodexColors();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint} accessibilityState={{ disabled, busy }}
    disabled={disabled} onPress={onPress} onLongPress={onLongPress} delayLongPress={350}
    style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center",
      opacity: disabled ? 0.42 : pressed ? 0.68 : 1, backgroundColor: filled ? colors.text : pressed ? colors.bgPill : "transparent" })}>
    {children}
  </Pressable>;
}

/** The capsule is a fixed sibling of the transcript inside the keyboard viewport. */
export function CodexComposer({ value, onChange, onSend, onSteer, onAttachments, onVoice, onStop,
  inputLabel = "平台会话消息", sendLabel, showSendChoices = false, voiceLabel, voiceBusy, voiceDisabled, placeholder, disabled, canSend, sending, bottomInset, accessory }: {
  value: string;
  onChange: (next: string) => void;
  onSend: () => void;
  onSteer?: (() => void) | undefined;
  onAttachments?: (() => void) | undefined;
  onVoice?: (() => void) | undefined;
  onStop?: (() => void) | undefined;
  inputLabel?: string;
  sendLabel: string;
  showSendChoices?: boolean;
  voiceLabel: string;
  voiceBusy: boolean;
  voiceDisabled: boolean;
  placeholder: string;
  disabled: boolean;
  canSend: boolean;
  sending: boolean;
  bottomInset: number;
  accessory?: ReactNode;
}) {
  const colors = useCodexColors();
  const { height } = useWindowDimensions();
  const [measurement, setMeasurement] = useState({ text: "", height: INPUT_MIN_HEIGHT });
  const contentLimit = Math.max(INPUT_MIN_HEIGHT, Math.min(LINE_HEIGHT * 6 + VERTICAL_PADDING * 2, Math.floor(height * 0.28)));
  // Native may omit measurements after a programmatic text insertion.
  const lineFloor = value.split("\n").length * LINE_HEIGHT + VERTICAL_PADDING * 2;
  const inputHeight = value ? Math.min(contentLimit, Math.max(INPUT_MIN_HEIGHT, lineFloor, measurement.height)) : INPUT_MIN_HEIGHT;
  return <View style={{ backgroundColor: colors.bg, paddingHorizontal: metrics.space.lg, paddingTop: metrics.space.xs,
    paddingBottom: bottomInset, gap: metrics.space.xs }}>
    {accessory}
    <View style={{ minHeight: 56, borderRadius: metrics.radius.capsule, borderWidth: 1, borderColor: colors.capsuleBorder,
      backgroundColor: colors.capsule, flexDirection: "row", paddingHorizontal: metrics.space.sm,
      paddingVertical: metrics.space.xs, alignItems: inputHeight > INPUT_MIN_HEIGHT ? "flex-end" : "center" }}>
      {onAttachments && <ComposerIconButton label="添加附件" disabled={disabled} onPress={onAttachments}>
        <PlusIcon size={18} color={colors.text} />
      </ComposerIconButton>}
      <TextInput accessibilityLabel={inputLabel} accessibilityHint="回车换行，使用发送按钮提交"
        placeholder={placeholder} placeholderTextColor={colors.textTertiary} value={value} onChangeText={onChange}
        editable={!disabled} multiline submitBehavior="newline" textAlignVertical="top" maxLength={4000}
        onContentSizeChange={({ nativeEvent }) => {
          const measured = Math.round(nativeEvent.contentSize.height);
          if (!Number.isFinite(measured) || measured <= 0) return;
          setMeasurement((previous) => {
            const nextHeight = previous.text === value ? Math.max(previous.height, measured) : measured;
            return previous.text === value && previous.height === nextHeight ? previous : { text: value, height: nextHeight };
          });
        }}
        style={{ flex: 1, minWidth: 0, height: inputHeight, color: colors.text, fontSize: metrics.font.body, lineHeight: LINE_HEIGHT,
          paddingHorizontal: metrics.space.sm, paddingVertical: VERTICAL_PADDING }} />
      {onStop && <ComposerIconButton label="停止当前会话运行" disabled={disabled} onPress={onStop}>
        <StopIcon color={colors.text} />
      </ComposerIconButton>}
      {onVoice && <ComposerIconButton label={voiceLabel} disabled={voiceDisabled} busy={voiceBusy} onPress={onVoice}>
        <MicIcon size={17} color={voiceBusy ? colors.online : colors.textSecondary} />
      </ComposerIconButton>}
      {!showSendChoices && <ComposerIconButton label={sending ? "正在发送" : sendLabel} disabled={disabled || !canSend} busy={sending} filled onPress={onSend}>
        {sending ? <ActivityIndicator size="small" color={colors.invert} /> : <ArrowUpIcon size={18} color={colors.invert} />}
      </ComposerIconButton>}
    </View>
    {showSendChoices && <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center", gap: metrics.space.sm }}>
      {onSteer && <ActionButton label="现在介入" disabled={disabled || !canSend} onPress={onSteer} />}
      <ActionButton label={sending ? "正在发送…" : sendLabel} variant="primary" disabled={disabled || !canSend} onPress={onSend} />
    </View>}
  </View>;
}
