/**
 * Slim floating Codex command capsule with quick actions and send control.
 *
 * The capsule is deliberately presentation-only: screens own the attachment
 * draft hook and pass the expanded dock (`attachmentPanel`) plus the selected
 * preview strip (`attachmentTray`) in as slots, so this component stays usable
 * on both the home and chat surfaces. When expanded, the dock renders *below*
 * the input capsule (DeepSeek-mobile order: input -> selected previews -> cards);
 * the tray alone still renders above the capsule when the dock is closed.
 *
 * The input is multi-line and grows with its content up to a cap
 * (`composer-layout.ts`), after which the TextInput scrolls its own text. It has
 * to stay multi-line: a single-line input turns a long instruction into one
 * horizontally-scrolling line the user cannot re-read or edit.
 *
 * Height contract with the screens: the wrapper below owns `onLayout` ->
 * `onHeightChange`, and both screens use that number as list clearance. The
 * growing TextInput is *inside* that wrapper, so every growth re-fires
 * `onLayout` and the clearance follows without touching either screen.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  Pressable,
  TextInput,
  useWindowDimensions,
  View,
  type TextInputProps,
} from "react-native";

import {
  COMPOSER_INPUT_PADDING_VERTICAL,
  COMPOSER_LINE_HEIGHT,
  COMPOSER_MIN_INPUT_HEIGHT,
  composerInputMaxHeight,
  composerInputOverflow,
  composerMeasurement,
  composerResolvedInputHeight,
  composerRowAlignment,
} from "./composer-layout.ts";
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

  const { height: windowHeight } = useWindowDimensions();
  const maxInputHeight = composerInputMaxHeight(windowHeight);
  /*
   * Measured text height. Kept as its own state (not derived from `value`) so
   * the height survives the re-renders the screens trigger while sending
   * (`sending` / `disabled` flip): the stored value is only replaced through
   * `composerMeasurement`, which ignores junk report and only lets an unchanged
   * draft grow. It is dropped when the text is cleared.
   */
  const [contentHeight, setContentHeight] = useState<number | null>(null);

  /* Height actually rendered: native measurement, raised by the newline floor. */
  const inputHeight = composerResolvedInputHeight(
    { contentHeight, maxHeight: maxInputHeight },
    { text: value, maxHeight: maxInputHeight },
  );
  const inputOverflow = composerInputOverflow({ contentHeight, maxHeight: maxInputHeight });
  const rowAlignment = composerRowAlignment(inputHeight);
  /*
   * The input is multi-line, so the hint has to say so: screen-reader users
   * cannot see that Enter no longer sends. Once the cap is reached the content
   * scrolls inside the box, and the hint says that too (the native multiline
   * EditText scrolls its own text; there is nothing to tap).
   */
  const inputHint = inputOverflow
    ? "多行输入，回车换行；内容已超过最大高度，可在输入框内上下拖动查看；发送请点右侧发送按钮"
    : "多行输入，回车换行；发送请点右侧发送按钮";

  /*
   * Android fires `onContentSizeChange` only from the native text watcher, which
   * is suppressed while the text is set from JS — a programmatic `setCommand`
   * (skill draft inserted by the chat screen, or the clear after a send) can
   * therefore leave a stale measurement behind. Dropping the measurement on
   * empty text collapses the capsule back to one line; non-empty programmatic
   * drafts are covered by the newline floor in `composerResolvedInputHeight`.
   */
  useEffect(() => {
    if (value.length === 0) setContentHeight(null);
  }, [value]);

  /*
   * The text the stored measurement describes. `onContentSizeChange` arrives
   * asynchronously, so comparing the current text against this tells the ratchet
   * whether a smaller report is a real deletion or just a re-render of the same
   * draft (e.g. `disabled` flipping to true while a send is in flight).
   */
  const measuredText = useRef(value);
  const handleContentSizeChange: NonNullable<TextInputProps["onContentSizeChange"]> = (event) => {
    const textChanged = measuredText.current !== value;
    measuredText.current = value;
    setContentHeight((previous) =>
      composerMeasurement({ previous, measured: event.nativeEvent.contentSize.height, textChanged }),
    );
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
        /*
         * Centre the buttons while the input is one line; drop them to the
         * bottom once it grows so they stay next to the caret instead of
         * floating in the middle of a tall capsule.
         */
        alignItems: rowAlignment,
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
        /*
         * Multi-line on purpose (see the module doc): Enter must insert a
         * newline instead of sending. `submitBehavior="newline"` is the prop
         * that actually decides this on both platforms — RN's Android
         * `shouldSubmitOnReturn()`/`shouldBlurOnReturn()` return false for it,
         * so the IME action falls through to the platform default (insert
         * newline) and `onSubmitEditing` must not be used as a send path.
         * `blurOnSubmit={false}` states the same intent for readers and keeps
         * the keyboard up while composing.
         */
        multiline
        submitBehavior="newline"
        blurOnSubmit={false}
        returnKeyType="default"
        textAlignVertical="top"
        onContentSizeChange={handleContentSizeChange}
        editable={!disabled}
        accessibilityHint={inputHint}
        style={{
          flex: 1,
          minWidth: 0,
          height: inputHeight,
          minHeight: COMPOSER_MIN_INPUT_HEIGHT,
          color: colors.text,
          fontSize: metrics.font.body,
          lineHeight: COMPOSER_LINE_HEIGHT,
          paddingHorizontal: metrics.space.md,
          paddingVertical: COMPOSER_INPUT_PADDING_VERTICAL,
        }}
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
