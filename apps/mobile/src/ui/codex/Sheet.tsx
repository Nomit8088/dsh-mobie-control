/**
 * Minimal Codex mobile sheets and drawer with plain list rows.
 */
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Modal, PanResponder, Pressable, ScrollView, Text, View } from "react-native";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { motion, useHaptics } from "./Motion.tsx";
import { captureSheetDrag, sheetAction, taskSheetAction } from "./sheet-gesture.ts";
import { KeyboardViewport } from "../hooks/KeyboardViewport.tsx";
import { useScreenInsets } from "../hooks/useScreenInsets.ts";

import { ChevronLeftIcon, CloseIcon } from "./icons.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export interface SheetProps {
  visible: boolean;
  onClose: () => void;
  /** Fires once when the native modal and its entrance transition are both ready. */
  onShown?: () => void;
  onBack?: (() => void) | undefined;
  headerAction?: ReactNode | undefined;
  title?: string;
  subtitle?: string;
  children: ReactNode;
  bottomInset: number;
  scroll?: boolean;
  avoidKeyboard?: boolean;
  fullScreen?: boolean;
  /** Place a sheet at the trailing edge when vertical space is limited. */
  placement?: "bottom" | "end";
  /** A fixed-height bottom sheet owns its scrolling and remembers its snap point across navigation. */
  snap?: {
    height: number;
    expandedHeight: number;
    expanded: boolean;
    onExpand: (expanded: boolean) => void;
    leftInset?: number;
    narrow?: boolean;
    menuOpen?: boolean;
  };
}

const SHEET_SLIDE_OFFSET = 260;
const DRAWER_SLIDE_OFFSET = -320;

export function CodexSheet(props: SheetProps) {
  return props.fullScreen ? <FullScreenPanel {...props} /> : <SlidingPanel {...props} />;
}

function FullScreenPanel({ visible, onClose, onBack, onShown, title, subtitle, headerAction, avoidKeyboard, bottomInset, scroll = true, children }: SheetProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const Viewport = avoidKeyboard ? KeyboardViewport : Fragment;
  const back = onBack ?? onClose;
  const side = Math.max(52, fonts.body * 4);
  return <Modal visible={visible} statusBarTranslucent onRequestClose={back} onShow={onShown} animationType="none">
    <Viewport>
      <View accessibilityViewIsModal style={{ flex: 1, backgroundColor: colors.bgSheet, paddingTop: insets.top,
        paddingBottom: Math.max(bottomInset, insets.bottom), paddingLeft: insets.left, paddingRight: insets.right }}>
        <View style={{ flexDirection: "row", alignItems: "center", minHeight: 52, paddingHorizontal: 8 }}>
          <View style={{ width: side }}>
            <Pressable accessibilityRole="button" accessibilityLabel="返回上一级" onPress={back}
              style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? colors.bgRow : "transparent" })}>
              <ChevronLeftIcon size={19} color={colors.text} />
            </Pressable>
          </View>
          <View style={{ flex: 1, paddingVertical: 6 }}>
            <Text accessibilityRole="header" numberOfLines={2} style={text(fonts.header, { color: colors.text, weight: "700", textAlign: "center" })}>{title}</Text>
            {!!subtitle && <Text style={text(fonts.tiny, { color: colors.textSecondary, textAlign: "center" })}>{subtitle}</Text>}
          </View>
          <View style={{ width: side, alignItems: "flex-end" }}>{headerAction}</View>
        </View>
        {scroll ? <ScrollView keyboardShouldPersistTaps="handled" style={{ flex: 1 }}>{children}</ScrollView> : children}
      </View>
    </Viewport>
  </Modal>;
}

function SlidingPanel({ visible, onClose, onShown, onBack, headerAction, title, subtitle, children, bottomInset, scroll = true, avoidKeyboard = false, placement = "bottom", snap }: SheetProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const theme = useTheme();
  const reduceMotion = snap ? theme.motionPaused : theme.reduceMotion;
  const insets = useScreenInsets();
  const resolvedBottom = Math.max(bottomInset, insets.bottom);
  const Viewport = avoidKeyboard ? KeyboardViewport : Fragment;
  const [rendered, setRendered] = useState(visible);
  const renderedRef = useRef(rendered);
  renderedRef.current = rendered;
  const progress = useRef(new Animated.Value(visible ? 1 : 0)).current;
  const animToken = useRef(0);
  const haptic = useHaptics();
  const [localExpanded, setLocalExpanded] = useState(false);
  const expanded = snap?.expanded ?? localExpanded;
  const setExpanded = snap?.onExpand ?? setLocalExpanded;
  const snapHeight = snap && (expanded ? snap.expandedHeight : snap.height);
  const drag = useRef(new Animated.Value(0)).current;
  const horizontal = useRef(new Animated.Value(0)).current;
  const scrollY = useRef(0);
  const height = useRef(SHEET_SLIDE_OFFSET);
  const callbacks = useRef({ onClose, haptic, visible, onShown });
  callbacks.current = { onClose, haptic, visible, onShown };
  const shown = useRef({ native: false, entered: false, reported: false });
  if (!rendered) shown.current.native = false;
  if (!visible) shown.current.entered = shown.current.reported = false;
  const ready = (stage: "native" | "entered") => {
    const state = shown.current;
    state[stage] = true;
    if (state.native && state.entered && callbacks.current.visible && !state.reported) {
      state.reported = true;
      callbacks.current.onShown?.();
    }
  };
  const previousLevel = useRef(Boolean(onBack));
  const nested = Boolean(onBack);
  useLayoutEffect(() => {
    const changed = nested !== previousLevel.current;
    previousLevel.current = nested;
    if (!visible || !changed || reduceMotion) { horizontal.setValue(0); return; }
    horizontal.setValue(nested ? 24 : -24);
    const slide = Animated.timing(horizontal, { toValue: 0, duration: motion.normal, easing: Easing.out(Easing.cubic), useNativeDriver: true });
    slide.start();
    return () => slide.stop();
  }, [nested, horizontal, reduceMotion, visible]);
  useLayoutEffect(() => {
    if (!visible) return;
    drag.setValue(0);
    scrollY.current = 0;
    setLocalExpanded(false);
  }, [visible, drag, placement]);
  const snapped = !!snap;
  const menuOpen = snap?.menuOpen;
  const handlers = useMemo(() => {
    const restore = () => {
      if (reduceMotion) drag.setValue(0);
      else Animated.spring(drag, { toValue: 0, speed: 22, bounciness: 0, useNativeDriver: true }).start();
    };
    const responder = (header: boolean) => PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_, { dx, dy, numberActiveTouches }) =>
        visible && !menuOpen && numberActiveTouches === 1 && captureSheetDrag(dx, dy, header, scrollY.current),
      onPanResponderGrant: () => drag.stopAnimation(),
      onPanResponderMove: (_, { dy }) => {
        if (!reduceMotion) drag.setValue(Math.max(snapped ? dy * 0.18 : 0, dy));
      },
      onPanResponderRelease: (_, { dy, vy }) => {
        const action = snapped ? taskSheetAction(dy, height.current) : sheetAction(dy, vy, height.current, expanded);
        if (action === "close") {
          callbacks.current.onClose();
          // A busy parent may veto dismissal. Restore only if it stayed open.
          requestAnimationFrame(() => { if (callbacks.current.visible) restore(); });
          return;
        } else if (action !== "restore" && expanded !== (action === "expand")) {
          callbacks.current.haptic("selection");
          setExpanded(action === "expand");
        }
        restore();
      },
      onPanResponderTerminate: restore,
    }).panHandlers;
    return { header: responder(true), body: responder(false) };
  }, [visible, drag, reduceMotion, expanded, setExpanded, snapped, menuOpen]);

  const Handle = snapped ? View : Fragment;
  useEffect(() => {
    const token = ++animToken.current;
    progress.stopAnimation();
    if (visible) {
      setRendered(true);
      if (reduceMotion) {
        progress.setValue(1);
        ready("entered");
        return;
      }
      progress.setValue(0);
      Animated.timing(progress, {
        toValue: 1,
        duration: snapped ? 300 : motion.page,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
        isInteraction: false,
      }).start(({ finished }) => { if (finished && animToken.current === token) ready("entered"); });
      return;
    }
    if (!renderedRef.current) return;
    if (reduceMotion) {
      progress.setValue(0);
      setRendered(false);
      return;
    }
    Animated.timing(progress, {
      toValue: 0,
      duration: snapped ? 190 : motion.normal,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
      isInteraction: false,
    }).start(({ finished }) => {
      if (finished && animToken.current === token) setRendered(false);
    });
  }, [progress, reduceMotion, visible, snapped]);

  const translateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [snapHeight ?? height.current, 0],
  });
  const translateX = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [320, 0],
  });
  const end = placement === "end";
  const shade = end ? progress : Animated.multiply(progress, drag.interpolate({
    inputRange: [0, Math.max(height.current, 1)], outputRange: [1, 0], extrapolate: "clamp",
  }));

  return (
    <Modal visible={rendered} transparent animationType="none" statusBarTranslucent onRequestClose={menuOpen ? onClose : onBack ?? onClose}
      onShow={onShown ? () => ready("native") : undefined}>
      <Viewport>
      <View accessibilityViewIsModal={snapped || undefined} style={end ? { flex: 1, flexDirection: "row", justifyContent: "flex-end" } : { flex: 1, justifyContent: "flex-end" }}>
        <Animated.View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, opacity: shade }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={menuOpen ? "取消筛选" : "关闭面板"}
            onPress={onClose}
            style={{ flex: 1, backgroundColor: colors.overlay }}
          />
        </Animated.View>
        <Animated.View
          onLayout={event => { height.current = Math.max(1, event.nativeEvent.layout.height); }}
          style={end ? {
            width: "84%",
            maxWidth: 320,
            alignSelf: "stretch",
            backgroundColor: colors.bgSheet,
            borderTopLeftRadius: metrics.radius.sheet,
            borderBottomLeftRadius: metrics.radius.sheet,
            borderLeftWidth: 1,
            borderColor: colors.border,
            paddingTop: insets.top + metrics.space.sm,
            paddingBottom: resolvedBottom,
            paddingRight: insets.right,
            transform: [{ translateX }],
          } : {
            backgroundColor: colors.bgSheet,
            borderTopLeftRadius: snap?.narrow ? 22 : metrics.radius.sheet,
            borderTopRightRadius: snap?.narrow ? 22 : metrics.radius.sheet,
            borderTopWidth: 1,
            borderColor: colors.border,
            paddingTop: snapped ? 0 : metrics.space.sm,
            paddingBottom: resolvedBottom + (snapped ? 0 : metrics.space.lg),
            paddingLeft: snapped ? 0 : insets.left,
            paddingRight: insets.right,
            ...(snap ? { height: snapHeight, maxHeight: "100%" as const, marginLeft: Math.max(insets.left, snap.leftInset ?? 0) }
              : expanded ? { flex: 1, marginTop: insets.top + 8 } : { maxHeight: "86%" as const }),
            transform: [{ translateY: Animated.add(translateY, drag) }],
          }}
        >
          <View {...(end || snapped ? {} : handlers.header)}>
          {end ? null : <Handle {...(snapped ? handlers.header : {})}>
            <Pressable accessibilityRole="button" accessibilityLabel={menuOpen ? "取消筛选" : snapped ? "收起任务中心" : expanded ? "收起面板" : "展开面板"}
              accessibilityHint={snapped && !expanded && !menuOpen ? "上拖或长按展开任务中心" : undefined}
              onLongPress={snapped && !expanded && !menuOpen ? () => setExpanded(true) : undefined}
              hitSlop={snapped ? 0 : 6} onPress={snapped ? onClose : () => { haptic("selection"); setExpanded(!expanded); }}
              style={{ alignItems: "center", justifyContent: "center", height: snapped ? 44 : 24, marginBottom: snapped ? -14 : 0, paddingBottom: snapped ? 14 : 0 }}>
              <View style={{ width: snapped ? 40 : 36, height: 4, borderRadius: 2, backgroundColor: colors.borderStrong }} />
            </Pressable>
          </Handle>}
          {title === undefined ? null : (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                paddingHorizontal: metrics.space.xl,
                paddingTop: snapped ? 0 : metrics.space.sm,
                paddingBottom: snapped ? 4 : metrics.space.lg,
                gap: metrics.space.sm,
              }}
            >
              {onBack ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="返回上一级"
                  onPress={menuOpen ? onClose : onBack}
                  hitSlop={8}
                  style={({ pressed }) => ({
                    minWidth: 44,
                    minHeight: 44,
                    marginLeft: -metrics.space.sm,
                    borderRadius: 22,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: pressed ? colors.bgRow : "transparent",
                  })}
                >
                  <ChevronLeftIcon size={18} color={colors.text} />
                </Pressable>
              ) : null}
              <View {...(snapped ? handlers.header : {})} style={{ flex: 1, gap: 5, ...(snapped && { minHeight: 44, justifyContent: "center" as const }) }}>
                <Text accessibilityRole="header" style={text(fonts.header, { weight: snapped ? "700" : "600", color: colors.text })}>{title}</Text>
                {subtitle === undefined ? null : (
                  <Text style={text(fonts.tiny, { color: colors.textSecondary, lineHeight: Math.round(fonts.tiny * 1.55) })}>{subtitle}</Text>
                )}
              </View>
              {headerAction}
              {!snapped && <Pressable
                accessibilityRole="button"
                accessibilityLabel="关闭"
                onPress={onClose}
                hitSlop={8}
                style={({ pressed }) => ({ minWidth: 44, minHeight: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? colors.bgRow : "transparent" })}
              >
                <CloseIcon size={16} color={colors.textSecondary} />
              </Pressable>}
            </View>
          )}
          </View>
          <Animated.View {...(!end && scroll && !snapped ? handlers.body : {})}
            style={[end || expanded || snapped ? { flex: 1 } : { flexShrink: 1 }, { transform: [{ translateX: horizontal }] }]}>
          {scroll ? (
            <ScrollView
              onScroll={event => { scrollY.current = event.nativeEvent.contentOffset.y; }}
              scrollEventThrottle={16}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              style={end ? { flex: 1 } : undefined}
              contentContainerStyle={{ paddingBottom: metrics.space.sm }}
            >
              {children}
            </ScrollView>
          ) : (
            children
          )}
          </Animated.View>
        </Animated.View>
      </View>
      </Viewport>
    </Modal>
  );
}

/** One tappable row inside a sheet: leading icon slot, title, optional note. */
export function SheetRow({
  icon,
  title,
  note,
  onPress,
  selected = false,
  disabled = false,
  danger = false,
  trailing,
  accessibilityLabel,
}: {
  icon?: ReactNode;
  title: string;
  note?: string;
  onPress: () => void;
  selected?: boolean;
  disabled?: boolean;
  danger?: boolean;
  trailing?: ReactNode;
  /**
   * Read-screen label. Defaults to `title`, which is right for a plain menu row;
   * rows whose visible text is ambiguous out of context (or whose title is also
   * a note elsewhere) should pass the fuller phrasing.
   */
  accessibilityLabel?: string;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        {
          flexDirection: "row",
          alignItems: "center",
          gap: metrics.space.md,
          minHeight: 44,
          paddingHorizontal: metrics.space.xl,
          paddingVertical: metrics.space.md + 2,
          borderBottomWidth: 1,
          borderBottomColor: colors.hairline,
          backgroundColor: selected ? colors.bgRow : "transparent",
        },
        pressed ? { backgroundColor: colors.bgRow } : null,
      ]}
    >
      {icon === undefined ? null : <View style={{ width: 26, alignItems: "center" }}>{icon}</View>}
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={text(fonts.body, { weight: selected ? "600" : "500", color: disabled ? colors.textSecondary : danger ? colors.danger : colors.text })}>{title}</Text>
        {note === undefined ? null : <Text style={text(fonts.tiny, { color: colors.textTertiary })}>{note}</Text>}
      </View>
      {trailing}
    </Pressable>
  );
}

export function Drawer({
  visible,
  onClose,
  title,
  subtitle,
  brand,
  children,
  footer,
}: {
  visible: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  /** Optional mark rendered above the title, e.g. the product lockup. */
  brand?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { reduceMotion } = useTheme();
  const insets = useScreenInsets();
  const [rendered, setRendered] = useState(visible);
  const renderedRef = useRef(rendered);
  renderedRef.current = rendered;
  const progress = useRef(new Animated.Value(visible ? 1 : 0)).current;
  const animToken = useRef(0);

  useEffect(() => {
    const token = ++animToken.current;
    progress.stopAnimation();
    if (visible) {
      setRendered(true);
      if (reduceMotion) {
        progress.setValue(1);
        return;
      }
      progress.setValue(0);
      Animated.timing(progress, {
        toValue: 1,
        duration: motion.page,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
        isInteraction: false,
      }).start();
      return;
    }
    if (!renderedRef.current) return;
    if (reduceMotion) {
      progress.setValue(0);
      setRendered(false);
      return;
    }
    Animated.timing(progress, {
      toValue: 0,
      duration: motion.normal,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
      isInteraction: false,
    }).start(({ finished }) => {
      if (finished && animToken.current === token) setRendered(false);
    });
  }, [progress, reduceMotion, visible]);

  const translateX = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [DRAWER_SLIDE_OFFSET, 0],
  });

  return (
    <Modal visible={rendered} transparent animationType="none" statusBarTranslucent onRequestClose={onClose}>
      <View style={{ flex: 1, flexDirection: "row" }}>
        <Animated.View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, opacity: progress, backgroundColor: colors.overlay }} />
        <Animated.View
          style={{
            width: "84%",
            backgroundColor: colors.bgElevated,
            borderRightWidth: 1,
            borderRightColor: colors.border,
            paddingTop: metrics.space.lg + insets.top,
            paddingBottom: insets.bottom + metrics.space.sm,
            paddingLeft: insets.left,
            transform: [{ translateX }],
          }}
        >
          <View style={{ paddingHorizontal: metrics.space.lg, paddingBottom: metrics.space.sm }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md, minHeight: 44 }}>
              {brand}
              <Text accessibilityRole="header" style={text(fonts.large, { flex: 1, weight: "700", color: colors.text })}>{title}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="关闭菜单" onPress={onClose}
                style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center",
                  backgroundColor: pressed ? colors.bgRow : "transparent" })}>
                <CloseIcon color={colors.textSecondary} />
              </Pressable>
            </View>
            {subtitle === undefined ? null : (
              <Text style={text(fonts.tiny, { color: colors.textTertiary })}>{subtitle}</Text>
            )}
          </View>
          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: metrics.space.lg }}>
            {children}
          </ScrollView>
          {footer === undefined ? null : (
            <View style={{ paddingHorizontal: metrics.space.xl, paddingTop: metrics.space.md }}>{footer}</View>
          )}
        </Animated.View>
        <Pressable accessible={false} importantForAccessibility="no" onPress={onClose} style={{ flex: 1 }} />
      </View>
    </Modal>
  );
}
