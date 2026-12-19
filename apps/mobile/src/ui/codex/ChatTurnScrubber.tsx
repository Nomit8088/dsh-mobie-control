import { useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { Animated, Easing, PanResponder, Text, View } from "react-native";
import { messageDate } from "../../chat/transcript.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";
import { useHaptics } from "./Motion.tsx";
import { scrubberTickMetrics, timelineMarks, type TurnAnchor } from "./turn-scrubber-model.ts";

const MAX_VISUAL_TICKS = 28;
const POPOVER_HEIGHT_ESTIMATE = 142;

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
  hidden,
  onSelectTurn,
}: {
  anchors: readonly TurnAnchor[];
  activeIndex: number;
  hasMore: boolean;
  hidden?: boolean;
  onSelectTurn: (anchor: TurnAnchor) => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const { reduceMotion } = useTheme();

  const haptic = useHaptics();
  const feedback = useRef(haptic);
  feedback.current = haptic;
  const [saved, setSaved] = useState<ReadonlySet<string>>(() => new Set());
  const tickCount = Math.min(MAX_VISUAL_TICKS, anchors.length);
  const marks = useMemo(() => timelineMarks(anchors, tickCount, saved), [anchors, tickCount, saved]);
  const toggleSaved = (key: string) => {
    feedback.current("light");
    setSaved(previous => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const [idle, setIdle] = useState(false);
  const [scrubIndex, setScrubIndex] = useState<number | null>(null);
  useEffect(() => {
    setIdle(false);
    if (scrubIndex !== null) return;
    const timer = setTimeout(() => setIdle(true), 2600);
    return () => clearTimeout(timer);
  }, [activeIndex, scrubIndex]);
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
      onStartShouldSetPanResponder: event => event.nativeEvent.touches.length === 1,
      onMoveShouldSetPanResponder: (_event, gesture) =>
        gesture.numberActiveTouches === 1 && Math.abs(gesture.dy) > 3 && Math.abs(gesture.dy) >= Math.abs(gesture.dx),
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
          } else if (gesture.dx > 22 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.5) {
            cancelledRef.current = true;
            scrubIndexRef.current = null;
            setScrubIndex(null);
            hidePreview();
            return;
          }
        }
        if (gesture.dx < -48) return;
        const next = indexFromPageY(event.nativeEvent.pageY);
        if (next !== scrubIndexRef.current) {
          feedback.current("selection");
          scrubIndexRef.current = next;
          setScrubIndex(next);
        }
      },
      onPanResponderRelease: (_, gesture) => {
        const chosenIndex = scrubIndexRef.current;
        const wasCancelled = cancelledRef.current;
        scrubIndexRef.current = null;
        verticalLockedRef.current = false;
        cancelledRef.current = false;
        setScrubIndex(null);
        hidePreview();
        if (!wasCancelled && chosenIndex !== null) {
          const anchor = anchorsRef.current[chosenIndex];
          if (anchor && gesture.dx < -48) toggleSaved(anchor.rowKey);
          else if (anchor) onSelectRef.current(anchor);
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
    if (hidden || anchors.length < 3) {
      scrubIndexRef.current = null;
      setScrubIndex(null);
      setPopoverVisible(false);
    }
  }, [anchors.length, hidden]);

  if (hidden || anchors.length < 3) return null;

  const fallbackActive = clamp(activeIndex >= 0 ? activeIndex : anchors.length - 1, 0, anchors.length - 1);
  const displayIndex = clamp(scrubIndex ?? fallbackActive, 0, anchors.length - 1);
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
        right: 0,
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
          <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textSecondary })}>
            {[previewAnchor.pending && "待处理", previewAnchor.hasError && "操作出错",
              previewAnchor.fileCount && `${previewAnchor.fileCount} 个文件`,
              saved.has(previewAnchor.rowKey) ? "已标记 · 左滑取消" : "选中后左滑标记"].filter(Boolean).join(" · ")}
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
        pointerEvents="box-none"
        onLayout={() => measureBounds()}
        style={{ position: "absolute", top: 0, bottom: 0, right: 0, width: metrics.space.lg, justifyContent: "center" }}
      >
        <View
          ref={ticksRef}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={`记录转轮，共 ${anchors.length} 轮，当前第 ${displayIndex + 1} 轮`}
          accessibilityValue={{ min: 1, max: anchors.length, now: displayIndex + 1, text: `第 ${displayIndex + 1} 轮${previewAnchor && saved.has(previewAnchor.rowKey) ? "，已标记" : ""}` }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }, { name: "toggle", label: "标记或取消标记" }]}
          onAccessibilityAction={({ nativeEvent: { actionName } }) => {
            if (actionName === "toggle" && previewAnchor) { toggleSaved(previewAnchor.rowKey); return; }
            const next = anchors[displayIndex + (actionName === "increment" ? 1 : -1)];
            if (next) { haptic("selection"); onSelectTurn(next); }
          }}
          onLayout={() => measureBounds()}
          {...panResponder.panHandlers}
          style={{ paddingVertical: 10, paddingRight: 2, gap: tickCount > 20 ? 5 : 7, alignItems: "flex-end" }}
        >
          {Array.from({ length: tickCount }, (_, tickIndex) => {
            const tick = scrubberTickMetrics(tickIndex, displayTick);
            const mark = marks[tickIndex];
            const color = mark?.pending ? colors.warn : mark?.error ? colors.danger : mark?.saved ? colors.online : undefined;
            return (
              <View
                key={tickIndex}
                pointerEvents="none"
                style={{
                  width: Math.min(scrubbing ? 23 : metrics.space.lg - 2, tick.width + (mark?.files ? 5 : 0)),
                  height: tick.active ? 2.5 : 2,
                  borderRadius: 2,
                  backgroundColor: color ?? (tick.active ? colors.text : colors.textTertiary),
                  opacity: color ? 0.94 : scrubbing ? Math.min(1, tick.opacity + 0.15) : tick.opacity * (idle ? 0.48 : 0.78),
                }}
              />
            );
          })}
        </View>
      </View>
    </View>
  );
}
