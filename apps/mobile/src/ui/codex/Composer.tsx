import { useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, Text, useWindowDimensions, View } from "react-native";
import type { InputSelection } from "../../chat/input-trigger.ts";
import { ArrowUpIcon, ChatBubbleIcon, ChevronDownIcon, MicIcon, PlusIcon, SlidersIcon, StopIcon } from "./icons.tsx";
import { ChatReveal, ComposerInput, useComposerHeight } from "./ChatEffects.tsx";
import { ScalePressable, useHaptics } from "./Motion.tsx";
import { text } from "./Primitives.tsx";
import { PermissionPresetIcon } from "./SessionPermissionPicker.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

const INPUT_MIN_HEIGHT = 44;
const CAPSULE_INSET = 5;

function compactModelLabel(label: string): string {
  return label.replace(/\s+·\s+routing group$/i, "").replace(/^DeepSeek[\s-]+V4\.1[\s-]+(?=(?:Flash|Pro)\b)/i, "");
}

export function ComposerIconButton({ label, hint, children, onPress, onLongPress, disabled = false, busy = false, filled = false, width = 44 }: {
  label: string;
  hint?: string | undefined;
  width?: number;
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
    style={({ pressed }) => ({ width, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center",
      opacity: disabled ? 0.42 : pressed ? 0.76 : 1, backgroundColor: filled ? colors.text : pressed ? colors.bgPill : "transparent" })}>
    {children}
  </ScalePressable>;
}

/** The capsule is a fixed sibling of the transcript inside the keyboard viewport. */
export function CodexComposer({ value, onChange, selection, onSelectionChange, onFocusChange, onSend, onStop, stopLabel = "停止生成", stopDisabled = false, onSendOptions, onAttachments, modelControl,
  threadControl, permissionControl, onVoice, inputLabel = "平台会话消息", sendLabel, voiceLabel = "语音输入", voiceBusy = false, voiceDisabled = false,
  placeholder, disabled, canSend, sending, bottomInset, accessory, suggestions, dock, expanded = false, maxLength = 4000, privateLayout, compactWhenEmpty }: {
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
  onAttachments?: (() => void) | undefined;
  modelControl?: { label: string; effort?: string | undefined; onPress: () => void };
  /**
   * Bot topic capsule beside the model capsule. `iconOnly` hides the title (e.g. only the main thread exists);
   * narrow toolbars collapse it to an icon with the same rule as the model capsule.
   */
  threadControl?: { label: string; accessibilityLabel: string; iconOnly?: boolean | undefined; disabled?: boolean | undefined; onPress: () => void } | undefined;
  permissionControl?: { id?: string | undefined; label: string; highRisk?: boolean | undefined; onPress: () => void } | undefined;
  onVoice?: (() => void) | undefined;
  inputLabel?: string;
  sendLabel: string;
  voiceLabel?: string;
  voiceBusy?: boolean;
  voiceDisabled?: boolean;
  expanded?: boolean;
  /** Workbench keeps the toolbar open for a rich draft or high-risk permission. */
  compactWhenEmpty?: boolean;
  /** Private Bot only. Keep this TextInput mounted across focus, quote and turn changes. */
  privateLayout?: { hasExtras: boolean; viewportHeight: number; attachmentDisabled: boolean };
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
  const lineHeight = Math.round(fonts.title * 1.5);
  const [focused, setFocused] = useState(false);
  const haptic = useHaptics();
  const { width, height, fontScale } = useWindowDimensions();
  const [composerWidth, setComposerWidth] = useState(0);
  const [measuredHeight, setMeasuredHeight] = useState(INPUT_MIN_HEIGHT);
  const landscape = width > height;
  const collapsed = (privateLayout ? !privateLayout.hasExtras : compactWhenEmpty) && !expanded && !focused
    && !value && !voiceBusy && !canSend && !sending && !permissionControl?.highRisk;
  const hasToolbar = !collapsed && Boolean(privateLayout || expanded || modelControl || threadControl || permissionControl);
  const focusBorder = privateLayout || compactWhenEmpty !== undefined ? colors.replyActionInk : colors.borderStrong;
  const toolCount = 1 + [onAttachments, onSendOptions, permissionControl, onVoice].filter(Boolean).length;
  const capsuleCount = Number(modelControl !== undefined) + Number(threadControl !== undefined);
  const minimumToolbarWidth = (toolCount + capsuleCount) * 44;
  // The session list, details, and safe insets can make this column narrower than the window.
  const availableWidth = Math.min(composerWidth || width, width);
  const gutter = Math.min(availableWidth <= 355 ? 10 : 14, Math.max(0, Math.floor((availableWidth - minimumToolbarWidth) / 2) - CAPSULE_INSET - 1));
  const innerWidth = availableWidth - 2 * (gutter + CAPSULE_INSET + 1);
  const minInputWidth = Math.max(144, Math.ceil(lineHeight * fontScale * 5));
  const inlineToolbar = landscape && hasToolbar && !expanded && innerWidth >= minimumToolbarWidth + minInputWidth;
  const stacked = hasToolbar && !inlineToolbar;
  // Android reports the wrapped text with both insets already included. Keep them on the first and last lines even when capped.
  const scaledLine = Math.ceil(lineHeight * fontScale);
  const verticalPadding = Math.max(4, Math.floor((INPUT_MIN_HEIGHT - scaledLine) / 2));
  const minHeight = Math.max(INPUT_MIN_HEIGHT, scaledLine + verticalPadding * 2);
  const lineLimit = privateLayout ? (privateLayout.viewportHeight <= 475 ? 3 : 5) : (landscape ? 2 : 6);
  const viewportLimit = privateLayout ? privateLayout.viewportHeight * 0.36 : height * 0.28;
  const contentLimit = Math.max(minHeight, Math.min(scaledLine * lineLimit + verticalPadding * 2, Math.floor(viewportLimit)));
  const lineFloor = value.split("\n").length * scaledLine + verticalPadding * 2;
  const inputHeight = value ? Math.min(contentLimit, Math.max(minHeight, lineFloor, measuredHeight)) : minHeight;
  // Model and topic capsules share the space left by the 44dp tools; each collapses to an icon below 70dp.
  const capsuleSpace = inlineToolbar
    ? Math.min(160 * Math.max(1, capsuleCount), innerWidth - toolCount * 44 - minInputWidth)
    : innerWidth - toolCount * 44;
  const iconThreshold = 70 * (fonts.small / metrics.font.small) * fontScale;
  const modeWidth = Math.max(44, Math.ceil(sendLabel.length * fonts.small * fontScale) + 24);
  const showMode = onSendOptions && !inlineToolbar && capsuleSpace + 44 >= modeWidth + iconThreshold;
  const threadIconOnly = threadControl !== undefined
    && (threadControl.iconOnly === true || capsuleSpace / Math.max(1, capsuleCount) < iconThreshold);
  const threadWidth = threadControl === undefined ? 0
    : threadIconOnly ? 44 : Math.floor(modelControl ? capsuleSpace / 2 : capsuleSpace);
  const modelWidth = capsuleSpace - threadWidth;
  const modelIconOnly = modelWidth < iconThreshold;
  const splitEffort = privateLayout && modelControl?.effort && availableWidth > 370 && modelWidth >= 2.4 * iconThreshold;
  const model = modelControl && <Pressable accessibilityRole="button"
    accessibilityLabel={`${privateLayout ? "对话模型" : "模型设置"}，${modelControl.label}${modelControl.effort && !splitEffort ? `，思考强度 ${modelControl.effort}` : ""}`}
    onPress={modelControl.onPress}
    style={({ pressed }) => ({ minHeight: 44, minWidth: 44, flex: 1, flexDirection: "row", alignItems: "center",
      paddingHorizontal: modelIconOnly ? 0 : metrics.space.xs, gap: metrics.space.xs, borderRadius: metrics.radius.chip,
      backgroundColor: pressed ? colors.bgPill : "transparent" })}>
    {modelIconOnly ? <View style={{ width: 44, alignItems: "center" }}><SlidersIcon size={17} color={colors.textSecondary} /></View> : <>
      <Text numberOfLines={1} style={text(fonts.small, { color: colors.textSecondary, flexShrink: 1, minWidth: 0 })}>
        {compactModelLabel(modelControl.label)}
      </Text>
      {modelControl.effort && !splitEffort && <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textSecondary, flexShrink: 1 })}>· {modelControl.effort}</Text>}
      <ChevronDownIcon size={12} color={colors.textSecondary} />
    </>}
  </Pressable>;
  const modelButtons = splitEffort && modelControl ? <>
    {model}
    <Pressable accessibilityRole="button" accessibilityLabel={`对话思考强度，${modelControl.effort}`} onPress={modelControl.onPress}
      style={({ pressed }) => ({ minHeight: 44, minWidth: 44, maxWidth: "48%", flexDirection: "row", alignItems: "center",
        paddingHorizontal: metrics.space.sm, borderRadius: metrics.radius.chip, gap: metrics.space.xs,
        backgroundColor: pressed ? colors.bgPill : "transparent" })}>
      <Text numberOfLines={1} style={text(fonts.small, { color: colors.textSecondary, flexShrink: 1 })}>思考 · {modelControl.effort}</Text>
      <ChevronDownIcon size={12} color={colors.textSecondary} />
    </Pressable>
  </> : model;
  const thread = threadControl && <Pressable accessibilityRole="button" accessibilityLabel={threadControl.accessibilityLabel}
    accessibilityState={{ disabled: threadControl.disabled === true }} disabled={threadControl.disabled}
    onPress={threadControl.onPress}
    style={({ pressed }) => ({ minHeight: 44, minWidth: 44, ...(threadIconOnly ? { width: 44 } : { flex: 1 }), flexDirection: "row",
      alignItems: "center", justifyContent: threadIconOnly ? "center" : "flex-start", paddingHorizontal: threadIconOnly ? 0 : metrics.space.xs,
      gap: metrics.space.xs, borderRadius: metrics.radius.chip, opacity: threadControl.disabled ? 0.42 : 1,
      backgroundColor: pressed ? colors.bgPill : "transparent" })}>
    <ChatBubbleIcon size={16} color={colors.textSecondary} />
    {threadIconOnly ? null : <>
      <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, flexShrink: 1, minWidth: 0, weight: "600" })}>
        {threadControl.label}
      </Text>
      <ChevronDownIcon size={12} color={colors.textSecondary} />
    </>}
  </Pressable>;
  const permission = permissionControl && <ComposerIconButton label={`权限预设，${permissionControl.label}`} onPress={permissionControl.onPress}>
    <PermissionPresetIcon id={permissionControl.id} size={17} color={permissionControl.highRisk ? colors.danger : colors.textSecondary} />
  </ComposerIconButton>;
  const animatedHeight = useComposerHeight(inputHeight, expanded);
  const input = <ComposerInput key="editor" accessibilityLabel={inputLabel} accessibilityHint="回车换行，使用发送按钮提交"
    placeholder={placeholder} placeholderTextColor={colors.textTertiary} value={value} onChangeText={onChange}
    editable={!disabled} multiline disableFullscreenUI={landscape} submitBehavior="newline" textAlignVertical="top" underlineColorAndroid="transparent"
    {...(typeof maxLength === "number" ? { maxLength } : {})}
    selection={selection} onSelectionChange={onSelectionChange && ((event) => onSelectionChange(event.nativeEvent.selection))}
    onFocus={() => { setFocused(true); onFocusChange?.(true); }} onBlur={() => { setFocused(false); onFocusChange?.(false); }}
    onContentSizeChange={({ nativeEvent }) => {
      const measured = Math.ceil(nativeEvent.contentSize.height);
      if (Number.isFinite(measured) && measured > 0) setMeasuredHeight(measured);
    }}
    style={{ ...(expanded ? { flex: 1, minHeight } : { ...(stacked ? {} : { flex: 1 }), height: animatedHeight }), minWidth: 0, color: colors.text,
      fontSize: fonts.title, lineHeight, includeFontPadding: false, paddingLeft: 14, paddingRight: stacked ? 14 : 4, paddingVertical: verticalPadding }} />;
  const attachment = onAttachments && <ComposerIconButton label="添加附件" disabled={privateLayout?.attachmentDisabled} onPress={() => { haptic("selection"); onAttachments(); }}>
    <PlusIcon size={21} color={colors.text} />
  </ComposerIconButton>;
  const voice = onVoice && <ComposerIconButton label={voiceLabel} disabled={voiceDisabled} busy={voiceBusy} onPress={onVoice}>
    <ChatReveal signal={voiceBusy}><MicIcon size={20} color={voiceBusy ? colors.online : colors.text} /></ChatReveal>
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
      <ChatReveal enter><StopIcon size={14} color={colors.danger} /></ChatReveal>
    </ScalePressable>
  ) : (
    <ComposerIconButton label={sending ? "正在发送" : sendLabel} disabled={disabled || !canSend} busy={sending} filled onPress={() => { haptic("light"); onSend(); }}>
      <ChatReveal enter signal={sending ? "sending" : canSend ? "ready" : "idle"}>
        {sending ? <ActivityIndicator size="small" color={colors.invert} /> : <ArrowUpIcon size={18} color={colors.invert} />}
      </ChatReveal>
    </ComposerIconButton>
  );
  return <View onLayout={({ nativeEvent }) => setComposerWidth(nativeEvent.layout.width)}
    style={{ backgroundColor: colors.bg, paddingHorizontal: gutter, paddingTop: metrics.space.xs,
    paddingBottom: bottomInset, gap: metrics.space.xs, ...(expanded && { flex: 1 }) }}>
    {accessory}
    {suggestions}
    <View style={expanded ? { flex: 1 } : undefined}>
      {dock}
      <View style={{ minHeight: 56, borderRadius: stacked ? 22 : metrics.radius.capsule,
        borderWidth: 1, borderColor: focused ? focusBorder : colors.capsuleBorder,
        backgroundColor: focused ? colors.bg : colors.v2Soft, paddingHorizontal: CAPSULE_INSET,
        paddingVertical: metrics.space.xs, ...(expanded && { flex: 1 }),
        ...(stacked ? {} : { flexDirection: "row", alignItems: inlineToolbar ? "flex-end" : "center" }) }}>
        {input}
        {hasToolbar ? (
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end",
            flexWrap: innerWidth < minimumToolbarWidth ? "wrap" : "nowrap" }}>
            {attachment}
            {inlineToolbar && model ? <View style={{ width: modelIconOnly ? 44 : modelWidth, flexDirection: "row" }}>{modelButtons}</View> : modelButtons}
            {inlineToolbar && thread ? <View style={{ width: threadWidth, flexDirection: "row" }}>{thread}</View> : thread}
            {!inlineToolbar && !model && (!thread || threadIconOnly) && <View style={{ flex: 1 }} />}
            {permission}
            {voice}
            {onSendOptions ? <ComposerIconButton label="发送选项" disabled={disabled || !canSend} onPress={onSendOptions} width={showMode ? modeWidth : 44}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
                {showMode && <Text numberOfLines={1} style={text(fonts.small, { color: colors.replyActionInk })}>{sendLabel}</Text>}
                <ChevronDownIcon size={13} color={colors.replyActionInk} />
              </View>
            </ComposerIconButton> : null}
            {send}
          </View>
        ) : <>{attachment}{voice}{(!collapsed || onStop) && send}</>}
      </View>
    </View>
  </View>;
}
