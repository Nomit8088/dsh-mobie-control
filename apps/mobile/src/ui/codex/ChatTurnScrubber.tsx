import { useEffect, useRef, useState, type ComponentRef } from "react";
import { Animated, Easing, PanResponder, Text, View } from "react-native";
import { messageDate } from "../../chat/transcript.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";
import { scrubberTickMetrics, type TurnAnchor } from "./turn-scrubber-model.ts";

const MAX_VISUAL_TICKS = 28;
const POPOVER_HEIGHT_ESTIMATE = 98;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function formatClock(time: number): string {
  const date = messageDate(time);
  if (!date) return "";
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export function ChatTurnScrubber({
  anchors,
  activeIndex,
  hasMore,
  onSelectTurn,
}: {
  anchors: readonly TurnAnchor[];
  activeIndex: number;
  hasMore: boolean;
  onSelectTurn: (anchor: TurnAnchor) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { reduceMotion } = useTheme();

  const [scrubIndex, setScrubIndex] = useState<number | null>(null);
  const [popoverVisible, setPopoverVisible] = useState(false);

  const anchorsRef = useRef(anchors);
  anchorsRef.current = anchors;
  const onSelectRef = useRef(onSelectTurn);
  onSelectRef.current = onSelectTurn;
  const reduceMotionRef = useRef(reduceMotion);
  reduceMotionRef.current = reduceMotion;

  const railRef = useRef<ComponentRef<typeof View>>(null);
  const ticksRef = useRef<ComponentRef<typeof View>>(null);
  const railBounds = useRef({ pageY: 0, height: 0 });
  const ticksBounds = useRef({ pageY: 0, height: 0 });
  const [railHeight, setRailHeight] = useState(0);

  const scrubIndexRef = useRef<number | null>(null);
  const verticalLockedRef = useRef(false);
  const cancelledRef = useRef(false);
  const previewAnim = useRef(new Animated.Value(0)).current;
  const animToken = useRef(0);

  const showPreview = () => {
    const token = ++animToken.current;
    previewAnim.stopAnimation();
    setPopoverVisible(true);
    if (reduceMotionRef.current) {
      previewAnim.setValue(1);
      return;
    }
    Animated.timing(previewAnim, {
      toValue: 1,
      duration: 120,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
      isInteraction: false,
    }).start(({ finished }) => {
      if (finished && animToken.current === token) previewAnim.setValue(1);
    });
  };

  const hidePreview = () => {
    const token = ++animToken.current;
    previewAnim.stopAnimation();
    if (reduceMotionRef.current) {
      previewAnim.setValue(0);
      setPopoverVisible(false);
      return;
    }
    Animated.timing(previewAnim, {
      toValue: 0,
      duration: 140,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
      isInteraction: false,
    }).start(({ finished }) => {
      if (finished && animToken.current === token) setPopoverVisible(false);
    });
  };

  const measureBounds = () => {
    railRef.current?.measureInWindow((_x, y, _w, h) => {
      if (Number.isFinite(y) && h > 0) {
        railBounds.current = { pageY: y, height: h };
        setRailHeight(h);
      }
    });
    ticksRef.current?.measureInWindow((_x, y, _w, h) => {
      if (Number.isFinite(y) && h > 0) {
        ticksBounds.current = { pageY: y, height: h };
      }
    });
  };

  const indexFromPageY = (pageY: number): number => {
    const list = anchorsRef.current;
    if (list.length <= 1) return 0;
    const { pageY: ticksTop, height: ticksH } = ticksBounds.current;
    const { pageY: railTop, height: railH } = railBounds.current;
    const baseTop = ticksH > 0 ? ticksTop : railTop;
    const baseHeight = ticksH > 0 ? ticksH : Math.max(1, railH);
    const ratio = clamp((pageY - baseTop) / Math.max(1, baseHeight), 0, 1);
    return Math.round(ratio * (list.length - 1));
  };

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_event, gesture) =>
        Math.abs(gesture.dy) > 3 && Math.abs(gesture.dy) >= Math.abs(gesture.dx),
      onPanResponderTerminationRequest: () => !verticalLockedRef.current,
      onPanResponderGrant: (event) => {
        measureBounds();
        verticalLockedRef.current = false;
        cancelledRef.current = false;
        const next = indexFromPageY(event.nativeEvent.pageY);
        scrubIndexRef.current = next;
        setScrubIndex(next);
        showPreview();
      },
      onPanResponderMove: (event, gesture) => {
        if (cancelledRef.current) return;
        if (!verticalLockedRef.current) {
          if (Math.abs(gesture.dy) > 8) {
            verticalLockedRef.current = true;
          } else if (Math.abs(gesture.dx) > 22 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.5) {
            cancelledRef.current = true;
            scrubIndexRef.current = null;
            setScrubIndex(null);
            hidePreview();
            return;
          }
        }
        const next = indexFromPageY(event.nativeEvent.pageY);
        if (next !== scrubIndexRef.current) {
          scrubIndexRef.current = next;
          setScrubIndex(next);
        }
      },
      onPanResponderRelease: () => {
        const chosenIndex = scrubIndexRef.current;
        const wasCancelled = cancelledRef.current;
        scrubIndexRef.current = null;
        verticalLockedRef.current = false;
        cancelledRef.current = false;
        setScrubIndex(null);
        hidePreview();
        if (!wasCancelled && chosenIndex !== null) {
          const anchor = anchorsRef.current[chosenIndex];
          if (anchor) onSelectRef.current(anchor);
        }
      },
      onPanResponderTerminate: () => {
        scrubIndexRef.current = null;
        verticalLockedRef.current = false;
        cancelledRef.current = false;
        setScrubIndex(null);
        hidePreview();
      },
    }),
  ).current;

  useEffect(() => {
    if (anchors.length < 3) {
      scrubIndexRef.current = null;
      setScrubIndex(null);
      setPopoverVisible(false);
    }
  }, [anchors.length]);

  if (anchors.length < 3) return null;

  const fallbackActive = clamp(activeIndex >= 0 ? activeIndex : anchors.length - 1, 0, anchors.length - 1);
  const displayIndex = clamp(scrubIndex ?? fallbackActive, 0, anchors.length - 1);
  const tickCount = Math.min(MAX_VISUAL_TICKS, anchors.length);
  const displayTick =
    anchors.length <= MAX_VISUAL_TICKS
      ? displayIndex
      : Math.round((displayIndex / Math.max(1, anchors.length - 1)) * (tickCount - 1));
  const scrubbing = scrubIndex !== null;
  const previewAnchor = anchors[displayIndex];
  const clock = previewAnchor ? formatClock(previewAnchor.time) : "";

  const ratio = displayIndex / Math.max(1, anchors.length - 1);
  const ticksTopInRail =
    ticksBounds.current.height > 0 && railBounds.current.height > 0
      ? ticksBounds.current.pageY - railBounds.current.pageY
      : Math.max(0, (railHeight - tickCount * 9) / 2);
  const ticksH = ticksBounds.current.height > 0 ? ticksBounds.current.height : tickCount * 9;
  const anchorCenterY = ticksTopInRail + ratio * ticksH;
  const popoverTop = clamp(
    anchorCenterY - POPOVER_HEIGHT_ESTIMATE / 2,
    8,
    Math.max(8, (railHeight || 320) - POPOVER_HEIGHT_ESTIMATE - 8),
  );
  const popoverScale = previewAnim.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1] });

  return (
    <View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        top: 16,
        bottom: 68,
        left: 0,
        right: 4,
      }}
    >
      {popoverVisible && previewAnchor && (
        <Animated.View
          pointerEvents="none"
          style={{
            position: "absolute",
            right: 38,
            top: popoverTop,
            width: 248,
            maxWidth: "74%",
            backgroundColor: colors.bgSheet,
            borderRadius: 14,
            borderWidth: 1,
            borderColor: colors.borderStrong,
            paddingHorizontal: 14,
            paddingVertical: 11,
            gap: 4,
            opacity: previewAnim,
            transform: [{ scale: popoverScale }],
            shadowColor: "#000000",
            shadowOpacity: 0.25,
            shadowRadius: 12,
            shadowOffset: { width: 0, height: 4 },
            elevation: 8,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: metrics.space.sm }}>
            <Text style={text(fonts.micro, { color: colors.textTertiary, weight: "600" })}>
              {`第 ${previewAnchor.turnNumber} / ${anchors.length} 轮${hasMore ? " · 已加载" : ""}`}
            </Text>
            {clock ? <Text style={text(fonts.micro, { color: colors.textTertiary })}>{clock}</Text> : null}
          </View>
          <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "600" })}>
            {previewAnchor.userText}
          </Text>
          {previewAnchor.assistantPreview ? (
            <Text
              numberOfLines={3}
              style={text(fonts.tiny, {
                color: colors.textSecondary,
                lineHeight: Math.round(fonts.tiny * 1.42),
              })}
            >
              {previewAnchor.assistantPreview}
            </Text>
          ) : null}
        </Animated.View>
      )}
      <View
        ref={railRef}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={`记录转轮，共 ${anchors.length} 轮，当前第 ${displayIndex + 1} 轮`}
        onLayout={() => measureBounds()}
        {...panResponder.panHandlers}
        style={{
          position: "absolute",
          top: 0,
          bottom: 0,
          right: 0,
          width: 32,
          paddingRight: 4,
          justifyContent: "center",
          alignItems: "flex-end",
        }}
      >
        <View
          ref={ticksRef}
          onLayout={() => measureBounds()}
          style={{
            paddingVertical: 10,
            gap: tickCount > 20 ? 5 : 7,
            alignItems: "flex-end",
          }}
        >
          {Array.from({ length: tickCount }, (_, tickIndex) => {
            const tick = scrubberTickMetrics(tickIndex, displayTick);
            return (
              <View
                key={tickIndex}
                style={{
                  width: tick.width,
                  height: tick.active ? 2.5 : 2,
                  borderRadius: 2,
                  backgroundColor: tick.active ? colors.text : colors.textTertiary,
                  opacity: scrubbing ? Math.min(1, tick.opacity + 0.15) : tick.opacity * 0.72,
                }}
              />
            );
          })}
        </View>
      </View>
    </View>
  );
}
