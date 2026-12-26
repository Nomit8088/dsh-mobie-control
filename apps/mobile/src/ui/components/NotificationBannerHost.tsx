/**
 * Foreground top notification banner host (CET-19: D1, D2).
 *
 * Security & UX invariants:
 *  - Renders ONLY already-desensitized fields from `NotificationCenter`
 *    (`banner.title`, `banner.kindLabel`, `banner.count`). Never accepts or concatenates
 *    message bodies, command args, prompts, or diffs.
 *  - Positioned below the top safe area inset so it never covers the Android status bar
 *    or conflicts with the bottom `ToastHost`.
 *  - Respects `useTheme().reduceMotion`, folds repeat events via the center's `count`,
 *    auto-dismisses after 4s, and supports tap-to-open, close button, and swipe-up dismiss.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Animated, Easing, PanResponder, Pressable, StyleSheet, Text, View } from "react-native";

import { useAppStore } from "../../store/AppStoreProvider.tsx";
import type {
  NotificationBannerItem,
  NotificationCenter,
  NotificationCenterSnapshot,
} from "../../store/notification-center.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { CloseIcon } from "../codex/icons.tsx";
import { text } from "../codex/Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../codex/tokens.ts";
import { useScreenInsets } from "../hooks/useScreenInsets.ts";

export const NOTIFICATION_BANNER_AUTO_DISMISS_MS = 4_000;
const SWIPE_DISMISS_DY = -24;
const SWIPE_DISMISS_VY = -0.5;
const SWIPE_DISMISS_VELOCITY_MIN_DY = -10;

const noSubscription = () => () => {};
const EMPTY_SNAPSHOT: NotificationCenterSnapshot = Object.freeze({
  banners: [],
  activeSurface: { kind: "other" as const },
  appForeground: true,
});
const emptySnapshot = () => EMPTY_SNAPSHOT;

export function formatBannerKindMeta(banner: Pick<NotificationBannerItem, "kindLabel" | "count">): string {
  const label = banner.kindLabel || "新通知";
  return banner.count > 1 ? `${label} · ${banner.count} 条` : label;
}

export function formatBannerAccessibilityLabel(
  banner: Pick<NotificationBannerItem, "title" | "kindLabel" | "count">,
): string {
  return [banner.title, formatBannerKindMeta(banner)].filter(Boolean).join("，");
}

export function shouldDismissBannerOnSwipe(dy: number, vy: number): boolean {
  return dy <= SWIPE_DISMISS_DY || (vy <= SWIPE_DISMISS_VY && dy <= SWIPE_DISMISS_VELOCITY_MIN_DY);
}

export interface NotificationBannerHostProps {
  readonly notificationCenter?: NotificationCenter;
  readonly topOffset?: number;
  readonly autoDismissMs?: number;
  readonly onPress?: (banner: NotificationBannerItem) => void;
}

export function NotificationBannerHost({
  notificationCenter: propCenter,
  topOffset,
  autoDismissMs = NOTIFICATION_BANNER_AUTO_DISMISS_MS,
  onPress,
}: NotificationBannerHostProps) {
  const storeCenter = useAppStore((state) => state.deps.notificationCenter);
  const center = propCenter ?? storeCenter;
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const { reduceMotion } = useTheme();

  const snapshot = useSyncExternalStore(
    center?.subscribe ?? noSubscription,
    center?.getSnapshot ?? emptySnapshot,
  );
  const headBanner = snapshot.banners[0];

  const [shownBanner, setShownBanner] = useState<NotificationBannerItem | undefined>(headBanner);
  const progress = useRef(new Animated.Value(headBanner ? 1 : 0)).current;
  const dragY = useRef(new Animated.Value(0)).current;
  const animToken = useRef(0);
  const activeBannerRef = useRef<NotificationBannerItem | undefined>(headBanner);
  const centerRef = useRef<NotificationCenter | undefined>(center);
  const reduceMotionRef = useRef(reduceMotion);
  activeBannerRef.current = headBanner ?? shownBanner;
  centerRef.current = center;
  reduceMotionRef.current = reduceMotion;

  const dismissCurrent = useCallback((bannerId: string) => {
    centerRef.current?.dismissBanner(bannerId);
  }, []);

  useEffect(() => {
    if (!headBanner || !center) return undefined;
    const timer = setTimeout(() => {
      center.dismissBanner(headBanner.id);
    }, autoDismissMs);
    return () => clearTimeout(timer);
  }, [autoDismissMs, center, headBanner?.id, headBanner?.count, headBanner?.occurredAt]);

  useEffect(() => {
    const token = ++animToken.current;
    progress.stopAnimation();
    dragY.stopAnimation();
    dragY.setValue(0);

    if (headBanner !== undefined) {
      const wasSameId = shownBanner?.id === headBanner.id;
      setShownBanner(headBanner);
      if (reduceMotion || wasSameId) {
        progress.setValue(1);
        return;
      }
      progress.setValue(0);
      Animated.timing(progress, {
        toValue: 1,
        duration: 200,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
        isInteraction: false,
      }).start();
      return;
    }

    if (shownBanner === undefined) return;
    if (reduceMotion) {
      progress.setValue(0);
      setShownBanner(undefined);
      return;
    }
    Animated.timing(progress, {
      toValue: 0,
      duration: 160,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
      isInteraction: false,
    }).start(({ finished }) => {
      if (finished && animToken.current === token) setShownBanner(undefined);
    });
  }, [dragY, headBanner, progress, reduceMotion]);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_event, gesture) =>
          gesture.dy < -6 && Math.abs(gesture.dy) > Math.abs(gesture.dx),
        onPanResponderMove: (_event, gesture) => {
          const clamped = Math.min(0, gesture.dy);
          if (!reduceMotionRef.current) {
            dragY.setValue(clamped);
          }
        },
        onPanResponderRelease: (_event, gesture) => {
          const current = activeBannerRef.current;
          if (current && shouldDismissBannerOnSwipe(gesture.dy, gesture.vy)) {
            dismissCurrent(current.id);
            return;
          }
          if (reduceMotionRef.current) {
            dragY.setValue(0);
          } else {
            Animated.timing(dragY, {
              toValue: 0,
              duration: 140,
              easing: Easing.out(Easing.cubic),
              useNativeDriver: true,
              isInteraction: false,
            }).start();
          }
        },
        onPanResponderTerminate: () => {
          if (reduceMotionRef.current) {
            dragY.setValue(0);
          } else {
            Animated.timing(dragY, {
              toValue: 0,
              duration: 140,
              easing: Easing.out(Easing.cubic),
              useNativeDriver: true,
              isInteraction: false,
            }).start();
          }
        },
      }),
    [dismissCurrent, dragY],
  );

  if (shownBanner === undefined && headBanner === undefined) return null;
  const activeBanner = headBanner ?? shownBanner!;
  const resolvedTop = topOffset ?? insets.top + metrics.space.sm;

  const badgeBg = activeBanner.urgent
    ? colors.dangerSoft
    : activeBanner.domain === "dsh"
      ? colors.onlineSoft
      : colors.accentSoft;
  const dotColor = activeBanner.urgent
    ? colors.danger
    : activeBanner.domain === "dsh"
      ? colors.online
      : colors.accent;
  const kindColor = activeBanner.urgent ? colors.danger : colors.textSecondary;
  const metaText = formatBannerKindMeta(activeBanner);
  const a11yLabel = formatBannerAccessibilityLabel(activeBanner);

  const slideY = progress.interpolate({ inputRange: [0, 1], outputRange: [-20, 0] });
  const translateY = Animated.add(slideY, dragY);

  const handlePress = () => {
    onPress?.(activeBanner);
    // A private approval is acknowledged by the destination's visibility callback.
    if (activeBanner.kind !== "bot/confirm-request") dismissCurrent(activeBanner.id);
  };

  const handleDismiss = () => {
    dismissCurrent(activeBanner.id);
  };

  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.host,
        {
          top: resolvedTop,
          paddingLeft: Math.max(metrics.space.md, insets.left + metrics.space.sm),
          paddingRight: Math.max(metrics.space.md, insets.right + metrics.space.sm),
        },
      ]}
    >
      <Animated.View
        {...panResponder.panHandlers}
        style={[
          styles.card,
          {
            opacity: progress,
            transform: [{ translateY }],
            backgroundColor: colors.bgElevated,
            borderColor: activeBanner.urgent ? colors.danger : colors.borderStrong,
          },
        ]}
      >
        <Pressable
          accessibilityRole="alert"
          accessibilityLabel={a11yLabel}
          accessibilityHint="点击查看，上滑或点关闭按钮收起"
          onPress={handlePress}
          style={({ pressed }) => [
            styles.contentPressable,
            { opacity: pressed ? 0.78 : 1 },
          ]}
        >
          <View style={[styles.badge, { backgroundColor: badgeBg }]}>
            <View style={[styles.dot, { backgroundColor: dotColor }]} />
          </View>
          <View style={styles.textCol}>
            <Text
              numberOfLines={1}
              style={text(fonts.body, { color: colors.text, weight: "600" })}
            >
              {activeBanner.title}
            </Text>
            <Text
              numberOfLines={1}
              style={text(fonts.micro, { color: kindColor, weight: "500" })}
            >
              {metaText}
            </Text>
          </View>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭通知"
          hitSlop={8}
          onPress={handleDismiss}
          style={({ pressed }) => [
            styles.closeButton,
            { backgroundColor: pressed ? colors.bgRow : "transparent" },
          ]}
        >
          <CloseIcon size={13} color={colors.textSecondary} />
        </Pressable>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  host: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "center",
    zIndex: 100,
    elevation: 12,
  },
  card: {
    width: "100%",
    maxWidth: 480,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: metrics.radius.card,
    borderWidth: 1,
    paddingLeft: metrics.space.md,
    paddingRight: metrics.space.sm,
    paddingVertical: metrics.space.sm,
    gap: metrics.space.xs,
    shadowColor: "#000000",
    shadowOpacity: 0.16,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8,
  },
  contentPressable: {
    flex: 1,
    minWidth: 0,
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm + 2,
  },
  badge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  textCol: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  closeButton: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
});
