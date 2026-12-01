import { useEffect, useRef, useState } from "react";
import { Animated, Image, Pressable, StyleSheet, Text, View } from "react-native";
import whaleMark from "../../../assets/brand/whale-maid.png";
import whaleBlink from "../../../assets/brand/whale-maid-blink.png";
import type { DualHomeMode } from "../../store/bot-home-prefs.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { SparkIcon, SwapVerticalIcon, TerminalPromptIcon } from "../codex/icons.tsx";
import { text } from "../codex/Primitives.tsx";
import { metrics, useCodexColors } from "../codex/tokens.ts";

export interface WhaleModeSwitcherProps {
  mode: DualHomeMode;
  /** True only when the account has both DSH Workbench and Bot capabilities. */
  canSwitch: boolean;
  /** False for Pure-Workbench users so their header stays 100% identical to original Cetus. */
  showBadge: boolean;
  onToggle?: () => void;
}

/**
 * Borderless Cetus brand lockup in the top bar:
 *  - Pure-Workbench: static whale mark only (zero regression).
 *  - Pure-Bot: whale mark + subtle stylized `✦ BOTS` badge.
 *  - Dual-Mode: tappable borderless lockup with `✦ BOTS` / `>_ DSH` badge + `↕`
 *    swap icon, playing a playful spring tilt + blink transition (honoring reduceMotion).
 */
export function WhaleModeSwitcher({ mode, canSwitch, showBadge, onToggle }: WhaleModeSwitcherProps) {
  const colors = useCodexColors();
  const { resolvedScheme, reduceMotion } = useTheme();
  const [blinking, setBlinking] = useState(false);
  const blinkTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const anim = useRef(new Animated.Value(0)).current;

  useEffect(() => () => {
    if (blinkTimer.current) clearTimeout(blinkTimer.current);
  }, []);

  if (!showBadge && !canSwitch) {
    return (
      <Image source={whaleMark} accessibilityLabel="Cetus" style={styles.pureWhale} resizeMode="contain" />
    );
  }

  const isBots = mode === "bots";
  const botTint = resolvedScheme === "dark" ? "#8C8EFF" : "#4749C1";
  const botBg = resolvedScheme === "dark" ? "rgba(140, 142, 255, 0.16)" : "rgba(71, 73, 193, 0.12)";
  const workBg = resolvedScheme === "dark" ? "rgba(74, 222, 128, 0.14)" : "rgba(21, 128, 61, 0.12)";

  const rotate = anim.interpolate({
    inputRange: [0, 0.3, 0.7, 1],
    outputRange: ["0deg", "-14deg", "7deg", "0deg"],
  });
  const scale = anim.interpolate({
    inputRange: [0, 0.3, 0.7, 1],
    outputRange: [1, 0.88, 1.08, 1],
  });

  const handlePress = () => {
    if (!canSwitch || !onToggle) return;
    if (!reduceMotion) {
      if (blinkTimer.current) clearTimeout(blinkTimer.current);
      setBlinking(true);
      blinkTimer.current = setTimeout(() => setBlinking(false), 180);
      anim.setValue(0);
      Animated.timing(anim, {
        toValue: 1,
        duration: 380,
        useNativeDriver: true,
        isInteraction: false,
      }).start();
    }
    onToggle();
  };

  const lockup = (
    <>
      <Animated.View style={{ transform: [{ scale }, { rotate }] }}>
        <Image
          source={blinking ? whaleBlink : whaleMark}
          accessibilityIgnoresInvertColors
          style={styles.whale}
          resizeMode="contain"
        />
      </Animated.View>
      <View style={styles.badgeRow}>
        <View style={[styles.glyphBox, { backgroundColor: isBots ? botBg : workBg }]}>
          {isBots ? (
            <SparkIcon size={11} color={botTint} />
          ) : (
            <TerminalPromptIcon size={11} color={colors.online} />
          )}
        </View>
        <Text
          allowFontScaling={false}
          style={text(11, {
            color: colors.text,
            weight: "800",
            mono: true,
            letterSpacing: 1.2,
          })}
        >
          {isBots ? "BOTS" : "DSH"}
        </Text>
      </View>
      {canSwitch ? <SwapVerticalIcon size={12} color={colors.textTertiary} /> : null}
    </>
  );

  if (!canSwitch) {
    return (
      <View accessible accessibilityLabel="Cetus Bots" style={styles.lockupStatic}>
        {lockup}
      </View>
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={isBots ? "当前为 Bots 模式，双击切换至工作台" : "当前为工作台模式，双击切换至 Bots"}
      onPress={handlePress}
      style={({ pressed }) => [
        styles.lockupPressable,
        { backgroundColor: pressed ? colors.bgRow : "transparent" },
      ]}
    >
      {lockup}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pureWhale: {
    width: 40,
    height: 40,
  },
  whale: {
    width: 34,
    height: 34,
  },
  lockupStatic: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: metrics.space.sm,
  },
  lockupPressable: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingLeft: 6,
    paddingRight: 10,
    borderRadius: 14,
  },
  badgeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  glyphBox: {
    width: 20,
    height: 20,
    borderRadius: 7,
    alignItems: "center",
    justifyContent: "center",
  },
});
