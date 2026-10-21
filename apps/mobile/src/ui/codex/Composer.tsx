/**
 * Slim floating Codex command capsule with quick actions and send control.
 *
 * The capsule is deliberately presentation-only: screens own the attachment
 * draft hook and pass the expanded dock (`attachmentPanel`) plus the selected
 * preview strip (`attachmentTray`) in as slots, so this component stays usable
 * on both the home and chat surfaces. When expanded, the dock renders *below*
 * the input capsule (DeepSeek-mobile order: input -> selected previews -> cards);
 * the tray alone still renders above the capsule when the dock is closed.
 */
import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, TextInput, View } from "react-native";

import { ArrowUpIcon, CircleCloseIcon, MicIcon, PlusIcon } from "./icons.tsx";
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
  plusExpanded = false,
  attachmentPanel,
  attachmentTray,
  hasAttachments = false,
  canSend,
  onSendLongPress,
  attachmentsBusy = false,
}: {
  value: string;
  onChange: (next: string) => void;
  onSend: () => void;
  /** Toggles the inline attachment dock (the trailing `+` / circled ×). */
  onPlus: () => void;
  onMic: () => void;
  placeholder: string;
  sending?: boolean;
  disabled?: boolean;
  bottomInset: number;
  accessory?: ReactNode;
  onHeightChange?: (height: number) => void;
  /** Attachment dock is expanded: the left button becomes a circled ×. */
  plusExpanded?: boolean;
  /** Expanded dock content, rendered below the capsule. */
  attachmentPanel?: ReactNode;
  /** Selected-attachment preview strip, rendered above the capsule. */
  attachmentTray?: ReactNode;
  /** At least one draft is selected; keeps the send control visible without text. */
  hasAttachments?: boolean;
  /** Explicit send availability; defaults to "text or attachments". */
  canSend?: boolean;
  /** Long-press on send (chat screen: open the existing send-mode sheet). */
  onSendLongPress?: () => void;
  /** A picker or upload is in flight; send shows a spinner and is disabled. */
  attachmentsBusy?: boolean;
}) {
  const colors = useCodexColors();
  const hasText = value.trim().length > 0;
  const canSendNow = canSend ?? (hasText || hasAttachments);
  const sendBusy = sending === true || attachmentsBusy === true;
  const sendDisabled = sendBusy || disabled === true;
  const blockStyle = {
    marginHorizontal: -metrics.space.lg,
    paddingBottom: metrics.space.sm,
    backgroundColor: colors.bg,
  };

  const capsule = (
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
        accessibilityLabel={plusExpanded ? "收起附件菜单" : "添加附件"}
        accessibilityState={{ expanded: plusExpanded }}
        onPress={onPlus}
        hitSlop={6}
        style={({ pressed }) => [
          { minWidth: 44, minHeight: 44, borderRadius: 22, backgroundColor: colors.bgPill, alignItems: "center", justifyContent: "center" },
          pressed ? { opacity: 0.65 } : null,
        ]}
      >
        {plusExpanded ? <CircleCloseIcon size={18} color={colors.text} /> : <PlusIcon size={17} color={colors.text} />}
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

      {canSendNow ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={sendBusy ? "正在发送" : "发送指令"}
          accessibilityHint={onSendLongPress === undefined ? undefined : "长按选择发送模式"}
          accessibilityState={{ busy: sendBusy, disabled: sendDisabled }}
          onPress={onSend}
          onLongPress={onSendLongPress}
          delayLongPress={350}
          disabled={sendDisabled}
          hitSlop={6}
          style={({ pressed }) => [
            {
              minWidth: 44,
              minHeight: 44,
              borderRadius: 22,
              backgroundColor: colors.text,
              alignItems: "center",
              justifyContent: "center",
              opacity: sendDisabled ? 0.5 : 1,
            },
            pressed && !sendDisabled ? { opacity: 0.8 } : null,
          ]}
        >
          {sendBusy ? <ActivityIndicator size="small" color={colors.invert} /> : <ArrowUpIcon size={17} color={colors.invert} />}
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
  );

  return (
    <View
      pointerEvents="box-none"
      onLayout={(event) => onHeightChange?.(event.nativeEvent.layout.height + metrics.space.lg)}
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
        /*
         * Opaque: the capsule floats over the message list, so without a fill the
         * conversation scrolls visibly through the gaps around it (between the
         * accessory chips and the capsule) and reads as a reply escaping the chat
         * window. The fill is the canvas colour, so it looks like the list simply
         * ends above the composer.
         */
        backgroundColor: colors.bg,
        paddingHorizontal: metrics.space.lg,
        paddingBottom: bottomInset + metrics.space.md,
        paddingTop: metrics.space.sm,
      }}
    >
      {plusExpanded && attachmentPanel !== undefined ? (
        <>
          {capsule}
          {hasAttachments && attachmentTray !== undefined ? <View style={blockStyle}>{attachmentTray}</View> : null}
          <View style={blockStyle}>{attachmentPanel}</View>
        </>
      ) : (
        <>
          {accessory === undefined ? null : <View style={blockStyle}>{accessory}</View>}
          {hasAttachments && attachmentTray !== undefined ? <View style={blockStyle}>{attachmentTray}</View> : null}
          {capsule}
        </>
      )}
    </View>
  );
}
