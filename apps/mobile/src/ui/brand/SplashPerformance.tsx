/** A quiet singing idle: native-driver motion, two persistent speech layers. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, StyleSheet, Text, View } from "react-native";
import {
  MASCOT_INPUT, MASCOT_TILT, MASCOT_Y, SONG_COLORS, SONG_DELAY_MS,
  SONG_INPUT, SONG_VERSES, SONG_OPACITY, SONG_PERIOD_MS, SONG_TRANSITION_MS, SONG_Y,
} from "./splash-timeline.ts";

export function SplashPerformance({ still, size, children }: { still: boolean; size: number; children: ReactNode }) {
  const [songLines] = useState(() => SONG_VERSES[Math.floor(Math.random() * SONG_VERSES.length)]!);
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
      <Animated.View style={[styles.lyrics, { width: size * 0.76 }, {
        opacity: reveal,
        transform: [{ translateY: reveal.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) }],
      }]}>
        {songLines.map((line, index) => (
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
  lyrics: { position: "absolute", bottom: "90%", left: "52%", maxWidth: 156, height: 76, zIndex: 1 },
  bubbleSlot: { ...StyleSheet.absoluteFill, alignItems: "flex-start", justifyContent: "flex-end", paddingBottom: 8 },
  bubble: { maxWidth: "100%", backgroundColor: SONG_COLORS.bubble, borderColor: SONG_COLORS.border, borderWidth: 1, borderRadius: 14, paddingHorizontal: 11, paddingVertical: 8 },
  lyric: { color: SONG_COLORS.text, fontSize: 13, lineHeight: 18, fontWeight: "500" },
  tail: { position: "absolute", bottom: -4, left: 14, width: 7, height: 7, backgroundColor: SONG_COLORS.bubble, borderRightWidth: 1, borderBottomWidth: 1, borderColor: SONG_COLORS.border, transform: [{ rotate: "45deg" }] },
});
