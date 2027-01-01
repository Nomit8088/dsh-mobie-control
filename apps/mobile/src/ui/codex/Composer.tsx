import { useState, type ComponentRef, type ReactNode, type Ref } from "react";
import { Pressable, Text, type TextInput, useWindowDimensions, View } from "react-native";
import type { InputSelection } from "../../chat/input-trigger.ts";
import type { SpeechPhase } from "../../contracts/speech.ts";
import { ArrowUpIcon, ChatBubbleIcon, CheckIcon, ChevronDownIcon, CloseIcon, DraftIcon, InterveneIcon, MicIcon, PlusIcon, QueueIcon, SlidersIcon, SparkIcon, StopIcon, WaveIcon } from "./icons.tsx";
import { ChatReveal, ComposerInput, useComposerHeight } from "./ChatEffects.tsx";
import { BusyIndicator, ScalePressable, useHaptics } from "./Motion.tsx";
import { text } from "./Primitives.tsx";
import { PermissionPresetIcon } from "./SessionPermissionPicker.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

const INPUT_MIN_HEIGHT = 44;
const CAPSULE_INSET = 5;
const workbenchActions = {
  send: { icon: ArrowUpIcon, title: "发送", hint: "将消息发送到当前会话" },
  queue: { icon: QueueIcon, title: "排队", hint: "本轮结束后处理，不打断当前任务" },
  draft: { icon: DraftIcon, title: "加入待发", hint: "只保存在本机，连接恢复后仍需确认发送" },
  compact: { icon: SparkIcon, title: "压缩", hint: "压缩会话上下文" },
};

function compactModelLabel(label: string): string {
  return label.replace(/\s+·\s+routing group$/i, "").replace(/^DeepSeek[\s-]+V4\.1[\s-]+(?=(?:Flash|Pro)\b)/i, "");
}

export function ComposerIconButton({ label, hint, children, onPress, onLongPress, disabled = false, disabledOpacity = 0.42, busy = false, filled = false, width = 44, height = 44 }: {
  label: string;
  hint?: string | undefined;
  width?: number;
  height?: number;
  children: ReactNode;
  onPress: () => void;
  onLongPress?: (() => void) | undefined;
  disabled?: boolean;
  disabledOpacity?: number;
  busy?: boolean;
  filled?: boolean | "accent";
}) {
  const colors = useCodexColors();
  return <ScalePressable pressedScale={0.94} accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint} accessibilityState={{ disabled, busy }}
    disabled={disabled} onPress={onPress} onLongPress={onLongPress} delayLongPress={350}
    hitSlop={Math.max(0, (44 - Math.min(width, height)) / 2)}
    style={({ pressed }) => ({ width, height, borderRadius: 22, alignItems: "center", justifyContent: "center",
      opacity: disabled ? disabledOpacity : pressed ? 0.76 : 1, backgroundColor: filled === "accent" ? colors.v2Action : filled ? colors.text : pressed ? colors.bgPill : "transparent" })}>
    {children}
  </ScalePressable>;
}

/** The capsule is a fixed sibling of the transcript inside the keyboard viewport. */
export function CodexComposer({ value, onChange, selection, onSelectionChange, onFocusChange, onSend, onStop, stopLabel = "停止生成", stopDisabled = false, onSendOptions, onAttachments, modelControl,
  threadControl, permissionControl, onVoice, inputLabel = "平台会话消息", sendLabel, sendKind, voiceLabel = "语音输入", voicePhase, voiceBusy = false, voiceDisabled = false,
  placeholder, disabled, canSend, sending, bottomInset, accessory, suggestions, dock, expanded = false, inputRef, maxLength = 4000, privateLayout, compactWhenEmpty }: {
  value: string;
  onChange: (next: string) => void;
  selection?: InputSelection | undefined;
  onSelectionChange?: ((selection: InputSelection) => void) | undefined;
  onFocusChange?: ((focused: boolean) => void) | undefined;
  onSend: () => void;
  /** Workbench can still queue a message while running. Other chats replace send with stop. */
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
  sendKind?: keyof typeof workbenchActions | "editing";
  voiceLabel?: string;
  voicePhase?: SpeechPhase;
  voiceBusy?: boolean;
  voiceDisabled?: boolean;
  expanded?: boolean;
  inputRef?: Ref<ComponentRef<typeof TextInput>>;
  /** Workbench keeps the toolbar open for a rich draft or high-risk permission. */
  compactWhenEmpty?: boolean;
  /** Private Bot only. Keep this TextInput mounted across focus, quote and turn changes. */
  privateLayout?: { viewportHeight: number; attachmentDisabled: boolean };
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
  const lineHeight = Math.round(fonts.title * (privateLayout ? 22 / 16 : 1.5));
  const [focused, setFocused] = useState(false);
  const haptic = useHaptics();
  const { width, height, fontScale } = useWindowDimensions();
  const [composerWidth, setComposerWidth] = useState(0);
  const [measuredHeight, setMeasuredHeight] = useState(INPUT_MIN_HEIGHT);
  const [wrapped, setWrapped] = useState(false);
  const landscape = width > height;
  const action = sendKind && sendKind !== "editing" ? workbenchActions[sendKind] : undefined;
  const collapsed = privateLayout ? !(value && (wrapped || value.includes("\n"))) : compactWhenEmpty && !(action && onStop) && !expanded && !focused
    && !value && !voiceBusy && !canSend && !sending && !permissionControl?.highRisk;
  const hasToolbar = !collapsed && Boolean(privateLayout || expanded || modelControl || threadControl || permissionControl || action);
  const focusBorder = !privateLayout && (expanded || compactWhenEmpty !== undefined) ? colors.replyActionInk : colors.borderStrong;
  const sendWidth = action ? 46 + Math.ceil(action.title.length * fonts.small * fontScale) : privateLayout ? 42 : 44;
  const showPermissionLabel = !!permissionControl && !!sendKind && (permissionControl.highRisk || width >= 320);
  const permissionWidth = showPermissionLabel ? 44 + Math.ceil(Math.min(permissionControl.label.length, 5) * fonts.small * fontScale) : 44;
  const stopGap = action && onStop ? 6 : 0;
  const toolsWidth = sendWidth + stopGap + (permissionControl ? permissionWidth : 0) + [onAttachments, onSendOptions, onVoice, action && onStop].filter(Boolean).length * 44;
  const capsuleCount = Number(modelControl !== undefined) + Number(threadControl !== undefined);
  const allToolsWidth = toolsWidth + capsuleCount * 44;
  // The session list, details, and safe insets can make this column narrower than the window.
  const availableWidth = Math.min(composerWidth || width, width);
  const narrow = availableWidth <= 354;
  const short = privateLayout && height <= 470;
  const iconWidth = privateLayout ? narrow ? 36 : 40 : 44;
  const iconHeight = privateLayout ? 40 : 44;
  const inputTools = Number(!!onVoice) + Number(!!onAttachments);
  // When the large-font toolbar still won't fit, keep permission text visible
  // and move the whole set of turn actions together, including stop.
  const separateActions = !!action && allToolsWidth - inputTools * 44 > availableWidth - 12;
  const actionWidth = sendWidth + stopGap + (Number(!!onSendOptions) + Number(!!onStop)) * 44;
  // On narrow phones let the input line carry the mic and, if needed, the attachment button.
  const toolRowWidth = allToolsWidth - (separateActions ? actionWidth : 0);
  const moveVoice = !!(action && onVoice && toolRowWidth > availableWidth - 32);
  const moveAttachment = !!(action && onAttachments && toolRowWidth - (moveVoice ? 44 : 0) > availableWidth - 12);
  const movedWidth = Number(moveVoice) * 44 + Number(moveAttachment) * 44;
  const minimumToolbarWidth = toolRowWidth - movedWidth;
  const gutter = privateLayout ? narrow ? 8 : 12 : Math.min(availableWidth <= 355 ? 10 : 14, Math.max(0, Math.floor((availableWidth - minimumToolbarWidth) / 2) - CAPSULE_INSET - 1));
  const innerWidth = availableWidth - 2 * (gutter + CAPSULE_INSET + 1);
  const minInputWidth = Math.max(144, Math.ceil(lineHeight * fontScale * 5));
  const inlineToolbar = !privateLayout && landscape && hasToolbar && !expanded && innerWidth >= allToolsWidth + minInputWidth;
  const stacked = hasToolbar && !inlineToolbar;
  // Android reports the wrapped text with both insets already included. Keep them on the first and last lines even when capped.
  const scaledLine = Math.ceil(lineHeight * fontScale);
  const verticalPadding = short && stacked ? 5 : Math.max(4, Math.floor((INPUT_MIN_HEIGHT - scaledLine) / 2));
  const minHeight = Math.max(INPUT_MIN_HEIGHT, scaledLine + verticalPadding * 2);
  const viewportLimit = privateLayout ? short ? Math.max(54, 2 * scaledLine + 2 * verticalPadding)
    : Math.min(138, privateLayout.viewportHeight * 0.22) : height * 0.28;
  const contentLimit = Math.max(minHeight, Math.min(scaledLine * (landscape ? 2 : 6) + verticalPadding * 2, Math.floor(viewportLimit)));
  const lineFloor = value.split("\n").length * scaledLine + verticalPadding * 2;
  const inputHeight = value ? Math.min(contentLimit, Math.max(minHeight, lineFloor, measuredHeight)) : minHeight;
  // Model and topic capsules share the space left by the 44dp tools; each collapses to an icon below 70dp.
  const capsuleSpace = inlineToolbar
    ? Math.min(160 * Math.max(1, capsuleCount), innerWidth - toolsWidth - minInputWidth)
    : innerWidth - toolsWidth + movedWidth + (separateActions ? actionWidth : 0);
  const iconThreshold = 70 * (fonts.small / metrics.font.small) * fontScale;
  const threadIconOnly = threadControl !== undefined
    && (threadControl.iconOnly === true || capsuleSpace / Math.max(1, capsuleCount) < iconThreshold);
  const threadWidth = threadControl === undefined ? 0
    : threadIconOnly ? 44 : Math.floor(modelControl ? capsuleSpace / 2 : capsuleSpace);
  const modelWidth = capsuleSpace - threadWidth;
  const modelIconOnly = !privateLayout && modelWidth < iconThreshold;
  const splitEffort = modelControl?.effort && (expanded || privateLayout);
  // Leave the model enough room for a readable name before adding the optional suffix.
  const effort = modelControl?.effort;
  const showEffort = effort && !splitEffort && modelWidth >= iconThreshold + (effort.length + 1) * fonts.tiny * fontScale + metrics.space.xs;
  const model = modelControl && <Pressable accessibilityRole="button"
    accessibilityLabel={`${privateLayout ? "对话模型" : "模型设置"}，${modelControl.label}${modelControl.effort && !splitEffort ? `，思考强度 ${modelControl.effort}` : ""}`}
    disabled={expanded && disabled} onPress={modelControl.onPress}
    style={({ pressed }) => ({ minHeight: 44, minWidth: 44, flex: 1, flexDirection: "row", alignItems: "center",
      paddingHorizontal: modelIconOnly || privateLayout ? 0 : metrics.space.xs, gap: metrics.space.xs, borderRadius: metrics.radius.chip,
      ...(privateLayout && { maxWidth: narrow ? "26%" : "34%", marginRight: "auto" as const, minHeight: 40 }),
      backgroundColor: pressed ? colors.bgPill : "transparent" })}>
    {modelIconOnly ? <View style={{ width: 44, alignItems: "center" }}><SlidersIcon size={17} color={colors.textSecondary} /></View> : <>
      <Text numberOfLines={1} style={text(expanded ? fonts.body : privateLayout ? fonts.tiny : fonts.small, { color: expanded ? colors.text : colors.textSecondary,
        weight: expanded ? "600" : "400", flexShrink: 1, minWidth: 0 })}>
        {compactModelLabel(modelControl.label)}
      </Text>
      {showEffort && <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.textSecondary })}>· {effort}</Text>}
      <ChevronDownIcon size={12} color={colors.textSecondary} />
    </>}
  </Pressable>;
  const modelButtons = splitEffort && modelControl ? <>
    {model}
    <Pressable accessibilityRole="button" accessibilityLabel={`对话思考强度，${modelControl.effort}`} disabled={expanded && disabled} onPress={modelControl.onPress}
      style={({ pressed }) => ({ minHeight: privateLayout ? 40 : 44, minWidth: 44, maxWidth: "34%", flexDirection: "row", alignItems: "center",
        paddingHorizontal: privateLayout ? 0 : metrics.space.xs, borderRadius: metrics.radius.chip, gap: metrics.space.xs,
        ...(privateLayout && { marginRight: narrow ? 2 : 6, flexShrink: 1 }),
        backgroundColor: pressed ? colors.bgPill : "transparent" })}>
      <Text numberOfLines={1} style={text(privateLayout ? narrow ? fonts.micro : fonts.tiny : fonts.small, { color: colors.textSecondary, flexShrink: 1 })}>{expanded ? modelControl.effort : `思考 · ${modelControl.effort}`}</Text>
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
  const permissionInk = permissionControl?.highRisk ? colors.danger : colors.textSecondary;
  const permission = permissionControl && <ComposerIconButton label={`权限预设，${permissionControl.label}`} onPress={permissionControl.onPress} width={permissionWidth}>
    <View style={{ flexDirection: "row", gap: 3, alignItems: "center" }}>
      <PermissionPresetIcon id={permissionControl.id} size={17} color={permissionInk} />
      {showPermissionLabel && <>
        <Text numberOfLines={1} style={text(fonts.small, { color: permissionInk, flexShrink: 1, weight: permissionControl.highRisk ? "600" : "400" })}>{permissionControl.label}</Text>
        <ChevronDownIcon size={11} color={permissionInk} />
      </>}
    </View>
  </ComposerIconButton>;
  const animatedHeight = useComposerHeight(inputHeight, expanded);
  const input = <ComposerInput key="editor" ref={inputRef} accessibilityLabel={inputLabel} accessibilityHint={action?.hint ?? (sendKind === "editing" ? "可编辑草稿，恢复后再发送" : "回车换行，使用发送按钮提交")}
    placeholder={placeholder} placeholderTextColor={colors.textTertiary} value={value} onChangeText={privateLayout ? text => {
      if (!text) { setWrapped(false); setMeasuredHeight(INPUT_MIN_HEIGHT); }
      onChange(text);
    } : onChange}
    editable={!disabled} multiline scrollEnabled disableFullscreenUI={expanded || landscape} submitBehavior="newline" textAlignVertical="top" underlineColorAndroid="transparent"
    {...(typeof maxLength === "number" ? { maxLength } : {})}
    selection={selection} onSelectionChange={onSelectionChange && ((event) => onSelectionChange(event.nativeEvent.selection))}
    onFocus={() => { setFocused(true); onFocusChange?.(true); }} onBlur={() => { setFocused(false); onFocusChange?.(false); }}
    onContentSizeChange={expanded ? undefined : ({ nativeEvent }) => {
      const measured = Math.ceil(nativeEvent.contentSize.height);
      if (Number.isFinite(measured) && measured > 0) setMeasuredHeight(measured);
    }}
    style={{ ...(expanded ? { flex: 1, minHeight: 0 } : { ...(stacked && !sendKind ? {} : { flex: 1 }), height: animatedHeight }), minWidth: 0, color: colors.text,
      fontSize: fonts.title, lineHeight, includeFontPadding: false, paddingLeft: privateLayout ? stacked ? 13 : 3 : 14,
      paddingRight: privateLayout ? stacked ? 13 : 3 : stacked ? 14 : 4, paddingVertical: verticalPadding }} />;
  const attachment = onAttachments && <ComposerIconButton label="添加附件" width={iconWidth} height={iconHeight} disabled={expanded ? disabled : privateLayout?.attachmentDisabled} onPress={() => { haptic("selection"); onAttachments(); }}>
    <PlusIcon size={21} color={colors.text} />
  </ComposerIconButton>;
  const VoiceIcon = voicePhase === "listening" ? CheckIcon : voicePhase === "transcribing" ? WaveIcon : voicePhase === "starting" ? CloseIcon : MicIcon;
  const voice = onVoice && <ComposerIconButton label={voiceLabel} width={iconWidth} height={iconHeight} disabled={voiceDisabled} busy={voiceBusy} onPress={onVoice}>
    <ChatReveal signal={voicePhase ?? voiceBusy}><VoiceIcon size={20} color={voiceBusy ? colors.replyActionInk : colors.text} /></ChatReveal>
  </ComposerIconButton>;
  const stop = onStop && (
    <ScalePressable
      pressedScale={0.94}
      accessibilityRole="button"
      accessibilityLabel={stopLabel}
      accessibilityState={{ disabled: stopDisabled }}
      containerStyle={stopGap ? { marginRight: stopGap } : undefined}
      disabled={stopDisabled}
      onPress={onStop}
      style={({ pressed }) => ({
        width: privateLayout ? 42 : 44,
        height: privateLayout ? 42 : 44,
        borderRadius: 22,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: colors.dangerSoft,
        opacity: stopDisabled ? 0.42 : pressed ? 0.76 : 1,
      })}
    >
      <ChatReveal enter><StopIcon size={14} color={colors.danger} /></ChatReveal>
    </ScalePressable>
  );
  const SendIcon = action?.icon ?? ArrowUpIcon;
  const sendInk = expanded ? colors.v2ActionInk : colors.invert;
  const options = onSendOptions && <ComposerIconButton label="发送选项" width={44} hint="选择排队或立即介入当前回合" disabled={disabled || !canSend || sending} onPress={onSendOptions}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
      <InterveneIcon size={18} color={colors.replyActionInk} />
      <ChevronDownIcon size={10} color={colors.replyActionInk} />
    </View>
  </ComposerIconButton>;
  const send = sendKind === "editing" ? null : !action && stop ? stop : (
    <ComposerIconButton label={sending ? "正在发送" : sendLabel} hint={action?.hint} disabled={disabled || !canSend || sending} disabledOpacity={privateLayout ? 0.24 : undefined}
      busy={sending} filled={expanded ? "accent" : true} width={sendWidth} height={privateLayout ? 42 : 44} onPress={() => { haptic("light"); onSend(); }}>
      <ChatReveal enter signal={sending ? "sending" : canSend ? "ready" : "idle"}>
        <View style={{ flexDirection: "row", gap: metrics.space.xs, alignItems: "center" }}>
          {sending ? <BusyIndicator size="small" color={sendInk} /> : <SendIcon size={expanded ? 22 : 18} color={sendInk} />}
          {action && <Text style={text(fonts.small, { color: colors.invert, weight: "600" })}>{action.title}</Text>}
        </View>
      </ChatReveal>
    </ComposerIconButton>
  );
  return <View onLayout={({ nativeEvent }) => setComposerWidth(nativeEvent.layout.width)}
    style={{ backgroundColor: colors.bg, paddingHorizontal: gutter, paddingTop: privateLayout ? short ? 1 : 5 : metrics.space.xs,
    paddingBottom: bottomInset, gap: metrics.space.xs, ...(expanded && { flex: 1 }) }}>
    {accessory}
    {suggestions}
    <View style={expanded ? { flex: 1 } : undefined}>
      {!expanded && dock}
      <View style={{ minHeight: short ? 46 : 56, borderRadius: stacked ? 22 : metrics.radius.capsule,
        borderWidth: 1, borderColor: focused ? focusBorder : expanded ? colors.borderStrong : colors.capsuleBorder,
        backgroundColor: expanded || focused ? colors.bg : colors.v2Soft, paddingHorizontal: short ? 4 : CAPSULE_INSET,
        paddingVertical: privateLayout ? short ? 1 : CAPSULE_INSET : metrics.space.xs, ...(expanded && { flex: 1 }),
        ...(privateLayout && { gap: 1 }),
        ...(stacked ? {} : { flexDirection: "row", alignItems: inlineToolbar ? "flex-end" : "center" }) }}>
        {/* Measure against the compact width even after expansion. Measuring only the widened editor would toggle both layouts forever. */}
        {privateLayout && !!value && !value.includes("\n") && <Text accessible={false} importantForAccessibility="no-hide-descendants"
          pointerEvents="none" numberOfLines={2} onTextLayout={event => setWrapped(event.nativeEvent.lines.length > 1)}
          style={{ position: "absolute", opacity: 0, color: colors.text, fontSize: fonts.title, lineHeight, includeFontPadding: false,
            width: Math.max(1, innerWidth + (short ? 2 : 0) - inputTools * (iconWidth + 1) - sendWidth - 7) }}>{value.slice(0, 1024)}</Text>}
        {privateLayout && !stacked && attachment}
        {sendKind ? <View style={{ flexDirection: "row", alignItems: "center", ...(!stacked && { flex: 1 }) }}>
          {input}{moveAttachment && attachment}{moveVoice && voice}
        </View> : input}
        {expanded && dock}
        {hasToolbar ? (
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", ...(privateLayout && { gap: 1 }),
            ...(expanded && { borderTopWidth: 1, borderTopColor: colors.hairline, paddingTop: metrics.space.xs }),
            flexWrap: !expanded && innerWidth < minimumToolbarWidth ? "wrap" : "nowrap" }}>
            {!moveAttachment && attachment}
            {inlineToolbar && model ? <View style={{ width: modelIconOnly ? 44 : modelWidth, flexDirection: "row" }}>{modelButtons}</View> : modelButtons}
            {inlineToolbar && thread ? <View style={{ width: threadWidth, flexDirection: "row" }}>{thread}</View> : thread}
            {!inlineToolbar && !model && (!thread || threadIconOnly) && <View style={{ flex: 1 }} />}
            {permission}
            {!moveVoice && voice}
            {!separateActions && options}
            {!separateActions && action && stop}
            {!separateActions && send}
          </View>
        ) : <>{!privateLayout && !moveAttachment && attachment}{!moveVoice && voice}{(privateLayout || !collapsed || onStop) && send}</>}
        {hasToolbar && separateActions && <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: stopGap, justifyContent: "flex-end", alignItems: "center", marginTop: metrics.space.xs }}>
          {options}{stop}{send}
        </View>}
      </View>
    </View>
  </View>;
}
