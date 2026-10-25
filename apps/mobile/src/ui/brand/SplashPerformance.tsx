/** A quiet singing idle: native-driver motion, two persistent speech layers. */
import { useEffect, useRef, type ReactNode } from "react";
import { Animated, Easing, StyleSheet, Text, View } from "react-native";
import {
  MASCOT_INPUT, MASCOT_TILT, MASCOT_Y, SONG_COLORS, SONG_DELAY_MS,
  SONG_INPUT, SONG_LINES, SONG_OPACITY, SONG_PERIOD_MS, SONG_TRANSITION_MS, SONG_Y,
} from "./splash-timeline.ts";

export function SplashPerformance({ still, size, children }: { still: boolean; size: number; children: ReactNode }) {
  const clock = useRef(new Animated.Value(0)).current;
  const reveal = useRef(new Animated.Value(still ? 1 : 0)).current;
  useEffect(() => {
    clock.setValue(0);
    reveal.setValue(still ? 1 : 0);
    if (still) return;
    const appear = Animated.sequence([
      Animated.delay(SONG_DELAY_MS),
      Animated.timing(reveal, { toValue: 1, duration: SONG_TRANSITION_MS, easing: Easing.out(Easing.cubic), useNativeDriver: true, isInteraction: false }),
    ]);
    const sing = Animated.sequence([
      Animated.delay(SONG_DELAY_MS),
      Animated.loop(Animated.timing(clock, { toValue: 1, duration: SONG_PERIOD_MS, easing: Easing.linear, useNativeDriver: true, isInteraction: false })),
    ]);
    appear.start();
    sing.start();
    return () => { appear.stop(); sing.stop(); };
  }, [still, clock, reveal]);

  return (
    <View style={{ width: size, height: size }}>
      <Animated.View style={[styles.lyrics, {
        opacity: reveal,
        transform: [{ translateY: reveal.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) }],
      }]}>
        {SONG_LINES.map((line, index) => (
          <Animated.View key={line} style={[styles.bubbleSlot, {
            opacity: clock.interpolate({ inputRange: SONG_INPUT, outputRange: SONG_OPACITY[index]! }),
            transform: [{ translateY: clock.interpolate({ inputRange: SONG_INPUT, outputRange: SONG_Y[index]! }) }],
          }]}>
            <View style={styles.bubble}>
              <Text maxFontSizeMultiplier={1.4} style={styles.lyric}>{line}</Text>
              <View style={styles.tail} />
            </View>
          </Animated.View>
        ))}
      </Animated.View>
      <Animated.View style={[StyleSheet.absoluteFill, {
        transform: [
          { translateY: clock.interpolate({ inputRange: MASCOT_INPUT, outputRange: MASCOT_Y }) },
          { rotate: clock.interpolate({ inputRange: MASCOT_INPUT, outputRange: MASCOT_TILT.map((angle) => `${angle}deg`) }) },
        ],
      }]}>{children}</Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  lyrics: { position: "absolute", bottom: "100%", left: -24, right: -24, height: 80, marginBottom: 12 },
  bubbleSlot: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "flex-end", paddingBottom: 10 },
  bubble: { backgroundColor: SONG_COLORS.bubble, borderColor: SONG_COLORS.border, borderWidth: 1, borderRadius: 22, paddingHorizontal: 22, paddingVertical: 13 },
  lyric: { color: SONG_COLORS.text, fontSize: 18, lineHeight: 26, fontWeight: "500", letterSpacing: 0.2 },
  tail: { position: "absolute", bottom: -6, alignSelf: "center", width: 10, height: 10, backgroundColor: SONG_COLORS.bubble, borderRightWidth: 1, borderBottomWidth: 1, borderColor: SONG_COLORS.border, transform: [{ rotate: "45deg" }] },
});
