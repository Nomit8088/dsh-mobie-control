/** Floating multiline composer; screen-owned slots supply attachments and configuration. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, TextInput, useWindowDimensions, View, type TextInputProps } from "react-native";
import {
  COMPOSER_INPUT_PADDING_VERTICAL, COMPOSER_LINE_HEIGHT, COMPOSER_MIN_INPUT_HEIGHT,
  composerInputMaxHeight, composerInputOverflow, composerMeasurement,
  composerResolvedInputHeight, composerRowAlignment,
} from "./composer-layout.ts";
import { ArrowUpIcon, CircleCloseIcon, PlusIcon, SlidersIcon, SlashIcon, StopIcon } from "./icons.tsx";
import { metrics, useCodexColors } from "./tokens.ts";

export function CodexComposer({
  value, onChange, onSend, onPlus, onAction, placeholder, sending, disabled, bottomInset,
  accessory, onHeightChange, plusExpanded = false, attachmentPanel, attachmentTray,
  hasAttachments = false, canSend, onSendLongPress, attachmentsBusy = false,
  actionKind = "controls", actionLabel = "快捷控制", actionDisabled = false,
  actionBusy = false, showSendOptions = false, sendLabel = "发送指令",
}: {
  value: string;
  onChange: (next: string) => void;
  onSend: () => void;
  onPlus: () => void;
  onAction: () => void;
  placeholder: string;
  sending?: boolean;
  disabled?: boolean;
  bottomInset: number;
  accessory?: ReactNode;
  onHeightChange?: (height: number) => void;
  plusExpanded?: boolean;
  attachmentPanel?: ReactNode;
  attachmentTray?: ReactNode;
  hasAttachments?: boolean;
  canSend?: boolean;
  onSendLongPress?: () => void;
  attachmentsBusy?: boolean;
  actionKind?: "controls" | "stop" | "commands";
  actionLabel?: string;
  actionDisabled?: boolean;
  actionBusy?: boolean;
  showSendOptions?: boolean;
  sendLabel?: string;
}) {
  const colors = useCodexColors();
  const canSendNow = (value.trim().length > 0 || hasAttachments) && canSend !== false;
  const sendBusy = sending === true || attachmentsBusy;
  const sendDisabled = !canSendNow || sendBusy || disabled === true;
  const blockStyle = { marginHorizontal: -metrics.space.lg, backgroundColor: colors.bg };
  const { height: windowHeight } = useWindowDimensions();
  const maxInputHeight = composerInputMaxHeight(windowHeight);
  // Retain the native measurement while sending; clearing text resets its height.
  const [contentHeight, setContentHeight] = useState<number | null>(null);
  const inputHeight = composerResolvedInputHeight(
    { contentHeight, maxHeight: maxInputHeight }, { text: value, maxHeight: maxInputHeight },
  );
  const inputOverflow = composerInputOverflow({ contentHeight, maxHeight: maxInputHeight });
  const inputHint = inputOverflow
    ? "多行输入，回车换行；内容已超过最大高度，可在输入框内上下拖动查看；发送请点右侧发送按钮"
    : "多行输入，回车换行；发送请点右侧发送按钮";
  useEffect(() => { if (value.length === 0) setContentHeight(null); }, [value]);
  const measuredText = useRef(value);
  const handleContentSizeChange: NonNullable<TextInputProps["onContentSizeChange"]> = (event) => {
    const textChanged = measuredText.current !== value;
    measuredText.current = value;
    setContentHeight((previous) => composerMeasurement({ previous, measured: event.nativeEvent.contentSize.height, textChanged }));
  };
  const capsule = <View style={{
    minHeight: 56, borderRadius: metrics.radius.capsule, backgroundColor: colors.capsule,
    borderWidth: 1, borderColor: colors.capsuleBorder, flexDirection: "row",
    alignItems: composerRowAlignment(inputHeight), paddingHorizontal: metrics.space.sm + 2,
    paddingVertical: metrics.space.xs, gap: 2,
  }}>
    <Pressable accessibilityRole="button" accessibilityLabel={plusExpanded ? "收起附件菜单" : "添加附件"}
      accessibilityState={{ expanded: plusExpanded }} onPress={onPlus} hitSlop={6}
      style={({ pressed }) => ({ minWidth: 44, minHeight: 44, borderRadius: 22,
        backgroundColor: colors.bgPill, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.65 : 1 })}>
      {plusExpanded ? <CircleCloseIcon size={18} color={colors.text} /> : <PlusIcon size={17} color={colors.text} />}
    </Pressable>
    <TextInput accessibilityLabel="向电脑发送控制指令" placeholder={placeholder} placeholderTextColor={colors.textTertiary}
      value={value} onChangeText={onChange}
      // Native multiline Enter inserts a newline; only the send button submits.
      multiline submitBehavior="newline" blurOnSubmit={false} returnKeyType="default" textAlignVertical="top"
      onContentSizeChange={handleContentSizeChange} editable={!disabled} accessibilityHint={inputHint}
      style={{ flex: 1, minWidth: 0, height: inputHeight, minHeight: COMPOSER_MIN_INPUT_HEIGHT,
        color: colors.text, fontSize: metrics.font.body, lineHeight: COMPOSER_LINE_HEIGHT,
        paddingHorizontal: metrics.space.md, paddingVertical: COMPOSER_INPUT_PADDING_VERTICAL }} />
    {canSendNow && showSendOptions && onSendLongPress ? <Pressable
      accessibilityRole="button" accessibilityLabel="选择发送模式" accessibilityState={{ disabled: sendDisabled }}
      disabled={sendDisabled} onPress={onSendLongPress}
      style={({ pressed }) => ({ minWidth: 44, minHeight: 44, borderRadius: 22,
        alignItems: "center", justifyContent: "center", opacity: sendDisabled ? 0.45 : pressed ? 0.65 : 1 })}>
      <SlidersIcon size={16} color={colors.textSecondary} />
    </Pressable> : null}
    {!canSendNow ? <Pressable accessibilityRole="button" accessibilityLabel={actionLabel}
      accessibilityState={{ disabled: actionDisabled, busy: actionBusy }} disabled={actionDisabled} onPress={onAction}
      style={({ pressed }) => ({ minWidth: 44, minHeight: 44, borderRadius: 22,
        alignItems: "center", justifyContent: "center", opacity: actionDisabled ? 0.45 : pressed ? 0.6 : 1 })}>
      {actionBusy ? <ActivityIndicator size="small" color={colors.textSecondary} /> : actionKind === "stop"
        ? <StopIcon size={16} color={colors.text} /> : actionKind === "commands"
          ? <SlashIcon color={colors.text} /> : <SlidersIcon color={colors.text} />}
    </Pressable> : null}
    <Pressable accessibilityRole="button" accessibilityLabel={sendBusy ? "正在发送" : sendLabel}
      accessibilityHint={!canSendNow ? "输入消息或添加附件后即可发送" : onSendLongPress ? "长按选择发送模式" : undefined}
      accessibilityState={{ busy: sendBusy, disabled: sendDisabled }} onPress={sendDisabled ? undefined : onSend} onLongPress={sendDisabled ? undefined : onSendLongPress}
      delayLongPress={350} disabled={sendDisabled}
      style={({ pressed }) => ({ minWidth: 44, minHeight: 44, borderRadius: 22,
        backgroundColor: colors.text, alignItems: "center", justifyContent: "center",
        opacity: sendDisabled ? 0.5 : pressed ? 0.8 : 1 })}>
      {sendBusy ? <ActivityIndicator size="small" color={colors.invert} /> : <ArrowUpIcon size={17} color={colors.invert} />}
    </Pressable>
  </View>;
  return <View pointerEvents="box-none" onLayout={(event) => onHeightChange?.(event.nativeEvent.layout.height + metrics.space.lg)}
    style={{ position: "absolute", left: 0, right: 0, bottom: 0,
      // Opaque backing prevents messages showing through the accessory gaps.
      backgroundColor: colors.bg, paddingHorizontal: metrics.space.lg,
      paddingBottom: bottomInset + metrics.space.sm, paddingTop: 0 }}>
    {plusExpanded && attachmentPanel !== undefined ? <>
      {capsule}
      {hasAttachments && attachmentTray !== undefined ? <View style={blockStyle}>{attachmentTray}</View> : null}
      <View style={blockStyle}>{attachmentPanel}</View>
    </> : <>
      {accessory === undefined ? null : <View style={blockStyle}>{accessory}</View>}
      {hasAttachments && attachmentTray !== undefined ? <View style={blockStyle}>{attachmentTray}</View> : null}
      {capsule}
    </>}
  </View>;
}
