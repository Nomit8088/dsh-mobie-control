import { useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, Text, TextInput, useWindowDimensions, View } from "react-native";
import type { InputSelection } from "../../chat/input-trigger.ts";
import { ArrowUpIcon, ChevronDownIcon, MicIcon, PlusIcon, SlidersIcon, StopIcon } from "./icons.tsx";
import { ScalePressable } from "./Motion.tsx";
import { text } from "./Primitives.tsx";
import { PermissionPresetIcon } from "./SessionPermissionPicker.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

const INPUT_MIN_HEIGHT = 44;

function compactModelLabel(label: string): string {
  return label.replace(/\s+·\s+routing group$/i, "").replace(/^DeepSeek[\s-]+V4\.1[\s-]+(?=(?:Flash|Pro)\b)/i, "");
}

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
  return <ScalePressable pressedScale={0.94} accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint} accessibilityState={{ disabled, busy }}
    disabled={disabled} onPress={onPress} onLongPress={onLongPress} delayLongPress={350}
    style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center",
      opacity: disabled ? 0.42 : pressed ? 0.76 : 1, backgroundColor: filled ? colors.text : pressed ? colors.bgPill : "transparent" })}>
    {children}
  </ScalePressable>;
}

/** The capsule is a fixed sibling of the transcript inside the keyboard viewport. */
export function CodexComposer({ value, onChange, selection, onSelectionChange, onFocusChange, onSend, onStop, stopLabel = "停止生成", stopDisabled = false, onSendOptions, onAttachments, modelControl,
  permissionControl, onVoice, reserveSendOptions = false, inputLabel = "平台会话消息", sendLabel, voiceLabel = "语音输入", voiceBusy = false, voiceDisabled = false,
  placeholder, disabled, canSend, sending, bottomInset, accessory, suggestions, dock, expanded = false, maxLength = 4000 }: {
  value: string;
  onChange: (next: string) => void;
  selection?: InputSelection | undefined;
  onSelectionChange?: ((selection: InputSelection) => void) | undefined;
  onFocusChange?: ((focused: boolean) => void) | undefined;
  onSend: () => void;
  /** When set, replaces the send circle in place with a 44dp red stop button. */
  onStop?: (() => void) | undefined;
  stopLabel?: string;
  stopDisabled?: boolean;
  onSendOptions?: (() => void) | undefined;
  reserveSendOptions?: boolean;
  onAttachments?: (() => void) | undefined;
  modelControl?: { label: string; effort?: string | undefined; onPress: () => void };
  permissionControl?: { id?: string | undefined; label: string; highRisk?: boolean | undefined; onPress: () => void } | undefined;
  onVoice?: (() => void) | undefined;
  inputLabel?: string;
  sendLabel: string;
  voiceLabel?: string;
  voiceBusy?: boolean;
  voiceDisabled?: boolean;
  expanded?: boolean;
  maxLength?: number | null | undefined;
  placeholder: string;
  disabled: boolean;
  canSend: boolean;
  sending: boolean;
  bottomInset: number;
  accessory?: ReactNode;
  suggestions?: ReactNode;
  dock?: ReactNode;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const lineHeight = Math.round(fonts.body * 1.4);
  const verticalPadding = Math.max(4, Math.floor((INPUT_MIN_HEIGHT - lineHeight) / 2));
  const { width, height, fontScale } = useWindowDimensions();
  const [measurement, setMeasurement] = useState({ text: "", height: INPUT_MIN_HEIGHT });
  const contentLimit = Math.max(INPUT_MIN_HEIGHT, Math.min(lineHeight * 6 + verticalPadding * 2, Math.floor(height * 0.28)));
  const lineFloor = value.split("\n").length * lineHeight + verticalPadding * 2;
  const inputHeight = value ? Math.min(contentLimit, Math.max(INPUT_MIN_HEIGHT, lineFloor, measurement.height)) : INPUT_MIN_HEIGHT;
  const stacked = expanded || modelControl !== undefined || permissionControl !== undefined;
  const hasSendOptionsSlot = onSendOptions !== undefined || reserveSendOptions;
  const toolCount = 1 + [onAttachments, hasSendOptionsSlot, permissionControl, onVoice].filter(Boolean).length;
  const minimumToolbarWidth = (toolCount + Number(modelControl !== undefined)) * 44;
  const gutter = Math.min(metrics.space.lg, Math.max(0, Math.floor((width - minimumToolbarWidth) / 2) - metrics.space.sm - 1));
  const modelWidth = width - 2 * (gutter + metrics.space.sm + 1) - toolCount * 44;
  const modelIconOnly = modelWidth < 70 * (fonts.small / metrics.font.small) * fontScale;
  const model = modelControl && <Pressable accessibilityRole="button"
    accessibilityLabel={`模型设置，${modelControl.label}${modelControl.effort ? `，思考强度 ${modelControl.effort}` : ""}`}
    onPress={modelControl.onPress}
    style={({ pressed }) => ({ minHeight: 44, minWidth: 44, flex: 1, flexDirection: "row", alignItems: "center",
      paddingHorizontal: modelIconOnly ? 0 : metrics.space.xs, gap: metrics.space.xs, borderRadius: metrics.radius.chip,
      backgroundColor: pressed ? colors.bgPill : "transparent" })}>
    {modelIconOnly ? <View style={{ width: 44, alignItems: "center" }}><SlidersIcon size={17} color={colors.textSecondary} /></View> : <>
      <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, flexShrink: 1, minWidth: 0, weight: "600" })}>
        {compactModelLabel(modelControl.label)}
      </Text>
      {modelControl.effort && <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textSecondary, flexShrink: 1 })}>· {modelControl.effort}</Text>}
      <ChevronDownIcon size={12} color={colors.textSecondary} />
    </>}
  </Pressable>;
  const permission = permissionControl && <ComposerIconButton label={`权限预设，${permissionControl.label}`} onPress={permissionControl.onPress}>
    <PermissionPresetIcon id={permissionControl.id} size={17} color={permissionControl.highRisk ? colors.danger : colors.textSecondary} />
  </ComposerIconButton>;
  const input = <TextInput accessibilityLabel={inputLabel} accessibilityHint="回车换行，使用发送按钮提交"
    placeholder={placeholder} placeholderTextColor={colors.textTertiary} value={value} onChangeText={onChange}
    editable={!disabled} multiline submitBehavior="newline" textAlignVertical="top"
    {...(typeof maxLength === "number" ? { maxLength } : {})}
    selection={selection} onSelectionChange={onSelectionChange && ((event) => onSelectionChange(event.nativeEvent.selection))}
    onFocus={onFocusChange && (() => onFocusChange(true))} onBlur={onFocusChange && (() => onFocusChange(false))}
    onContentSizeChange={({ nativeEvent }) => {
      const measured = Math.round(nativeEvent.contentSize.height);
      if (!Number.isFinite(measured) || measured <= 0) return;
      setMeasurement((previous) => {
        const nextHeight = previous.text === value ? Math.max(previous.height, measured) : measured;
        return previous.text === value && previous.height === nextHeight ? previous : { text: value, height: nextHeight };
      });
    }}
    style={{ ...(expanded ? { flex: 1, minHeight: INPUT_MIN_HEIGHT } : { ...(stacked ? {} : { flex: 1 }), height: inputHeight }), minWidth: 0, color: colors.text,
      fontSize: fonts.body, lineHeight, paddingHorizontal: stacked ? metrics.space.md : metrics.space.sm,
      paddingVertical: verticalPadding }} />;
  const attachment = onAttachments && <ComposerIconButton label="添加附件" onPress={onAttachments}>
    <PlusIcon size={18} color={colors.text} />
  </ComposerIconButton>;
  const voice = onVoice && <ComposerIconButton label={voiceLabel} disabled={voiceDisabled} busy={voiceBusy} onPress={onVoice}>
    <MicIcon size={17} color={voiceBusy ? colors.online : colors.textSecondary} />
  </ComposerIconButton>;
  const send = onStop ? (
    <ScalePressable
      pressedScale={0.94}
      accessibilityRole="button"
      accessibilityLabel={stopLabel}
      accessibilityState={{ disabled: stopDisabled }}
      disabled={stopDisabled}
      onPress={onStop}
      style={({ pressed }) => ({
        width: 44,
        height: 44,
        borderRadius: 22,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: colors.dangerSoft,
        opacity: stopDisabled ? 0.42 : pressed ? 0.76 : 1,
      })}
    >
      <StopIcon size={14} color={colors.danger} />
    </ScalePressable>
  ) : (
    <ComposerIconButton label={sending ? "正在发送" : sendLabel} disabled={disabled || !canSend} busy={sending} filled onPress={onSend}>
      {sending ? <ActivityIndicator size="small" color={colors.invert} /> : <ArrowUpIcon size={18} color={colors.invert} />}
    </ComposerIconButton>
  );
  return <View style={{ backgroundColor: colors.bg, paddingHorizontal: gutter, paddingTop: metrics.space.xs,
    paddingBottom: bottomInset, gap: metrics.space.xs, ...(expanded && { flex: 1 }) }}>
    {accessory}
    {suggestions}
    <View style={expanded ? { flex: 1 } : undefined}>
      {dock}
      <View style={{ minHeight: 56, borderRadius: stacked ? metrics.radius.sheet : metrics.radius.capsule,
        borderWidth: 1, borderColor: colors.capsuleBorder, backgroundColor: colors.capsule, paddingHorizontal: metrics.space.sm,
        paddingVertical: metrics.space.xs, ...(expanded && { flex: 1 }), ...(stacked ? {} : { flexDirection: "row", alignItems: "center" }) }}>
        {stacked ? <>
          {input}
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            {attachment}
            {model ?? <View style={{ flex: 1 }} />}
            {permission}
            {voice}
            {send}
            {onSendOptions ? <ComposerIconButton label="发送选项" disabled={disabled || !canSend} onPress={onSendOptions}>
              <ChevronDownIcon color={colors.textSecondary} />
            </ComposerIconButton> : hasSendOptionsSlot ? <View style={{ width: 44 }} /> : null}
          </View>
        </> : <>{attachment}{input}{voice}{send}</>}
      </View>
    </View>
  </View>;
}
