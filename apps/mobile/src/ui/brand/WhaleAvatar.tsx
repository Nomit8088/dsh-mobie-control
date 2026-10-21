/**
 * Whale-maid avatar: the app's assistant identity in the chat surface.
 *
 * The ChatGPT-style layout labels each assistant reply with a plain text name.
 * On this product that name is DeepSeek Harness, so the label becomes the whale
 * avatar plus the product's own mark, and the avatar carries the agent's live
 * state (see `avatar-state.ts`).
 *
 * Every mood renders the same artwork with different accent, badge and motion,
 * which keeps the bundle to one PNG instead of one per state.
 */
import { useEffect, useRef } from "react";
import { Animated, Easing, Image, View, type StyleProp, type ViewStyle } from "react-native";

import whaleMaid from "../../../assets/brand/whale-maid.png";
import { badgeLabel, motionPeriod, type AvatarState } from "./avatar-state.ts";
import { metrics, useCodexColors } from "../codex/tokens.ts";

export interface WhaleAvatarProps {
  state: AvatarState;
  /** Rendered diameter in points. */
  size?: number;
  /** Disable motion for screenshots, unit tests and accessibility settings. */
  still?: boolean;
  /**
   * `"plain"` is the bare artwork on a transparent background — the default for
   * the app bar, where the character *is* the product mark.
   * `"disc"` adds the accent ring and the state badge, for places that need to
   * show what the agent is doing (chat signature, session header).
   */
  variant?: "plain" | "disc";
  style?: StyleProp<ViewStyle>;
}

/**
 * The avatar.
 *
 * Motion is deliberately restrained: the desktop mascot lives in a notch and can
 * afford big gestures, while this appears dozens of times in a scrolling list.
 * A bounce stays under 6% of the diameter and a breathe under 4%.
 */
export function WhaleAvatar({
  state,
  size = 22,
  still = false,
  variant = "plain",
  style,
}: WhaleAvatarProps) {
  const colors = useCodexColors();
  const pulse = useRef(new Animated.Value(0)).current;
  const { motion } = state;
  const period = motionPeriod(state);

  useEffect(() => {
    if (still || period === undefined) {
      pulse.setValue(0);
      return;
    }
    // `pulse` runs 0 → 1 → 0 across the cycle. Easing is chosen per motion so
    // the character reads as animated rather than as a sliding rectangle:
    // a bounce lands with gravity, a shake snaps, a breathe is symmetric.
    const easing =
      motion.kind === "bounce"
        ? Easing.out(Easing.quad)
        : motion.kind === "pop"
          ? Easing.out(Easing.back(2.5))
          : Easing.inOut(Easing.quad);
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: period / 2,
          easing,
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0,
          duration: period / 2,
          easing: motion.kind === "shake" ? Easing.in(Easing.quad) : easing,
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => {
      loop.stop();
      pulse.setValue(0);
    };
  }, [period, pulse, still, motion.kind]);

  const amp = motion.amplitude;
  // `interpolate` only accepts numeric ranges, so `rotate` derives its string
  // outputs from its own input range instead of sharing a numeric helper.
  const transform: Animated.WithAnimatedValue<ViewStyle>["transform"] = (() => {
    const span = (outputRange: number[]) =>
      pulse.interpolate({ inputRange: [0, 1], outputRange });
    switch (motion.kind) {
      case "bounce":
        return [{ translateY: span([0, -size * amp]) }];
      case "scan":
        return [{ translateX: span([-size * amp, size * amp]) }];
      case "breathe":
        return [{ scale: span([1, 1 + amp]) }];
      case "tilt":
        return [
          {
            rotate: pulse.interpolate({
              inputRange: [0, 1],
              outputRange: [`${-amp}deg`, `${amp}deg`],
            }),
          },
        ];
      case "shake":
        // Three alternating passes inside one cycle, so it reads as a shudder.
        return [
          {
            translateX: pulse.interpolate({
              inputRange: [0, 0.25, 0.5, 0.75, 1],
              outputRange: [0, -size * amp, size * amp, -size * amp * 0.6, 0],
            }),
          },
        ];
      case "pop":
        return [
          {
            scale: pulse.interpolate({
              inputRange: [0, 0.4, 1],
              outputRange: [1, 1 + amp, 1],
            }),
          },
        ];
      case "none":
      default:
        return [];
    }
  })();

  const badge = variant === "disc" ? badgeLabel(state) : undefined;
  const ringWidth = Math.max(1.5, size * 0.08);

  return (
    <View
      accessible={false}
      style={[
        variant === "disc"
          ? {
              width: size,
              height: size,
              borderRadius: size / 2,
              overflow: "hidden",
              borderWidth: ringWidth,
              borderColor: state.accent,
              backgroundColor: colors.bgElevated,
              alignItems: "center",
              justifyContent: "center",
            }
          : { width: size, height: size },
        style,
      ]}
    >
      <Animated.View style={{ width: size, height: size, transform }}>
        <Image
          source={whaleMaid}
          style={{ width: size, height: size }}
          resizeMode="contain"
          accessibilityIgnoresInvertColors
        />
      </Animated.View>
      {badge === undefined ? null : (
        <View
          style={{
            position: "absolute",
            top: -ringWidth,
            right: -ringWidth,
            minWidth: Math.max(10, size * 0.46),
            height: Math.max(10, size * 0.46),
            borderRadius: Math.max(5, size * 0.23),
            paddingHorizontal: 2,
            backgroundColor: state.accent,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Animated.Text
            style={{
              color: colors.invert,
              fontSize: Math.max(7, size * 0.3),
              fontWeight: "700",
              lineHeight: Math.max(9, size * 0.38),
            }}
            numberOfLines={1}
          >
            {badge}
          </Animated.Text>
        </View>
      )}
    </View>
  );
}

export interface ReplySignatureProps {
  /** Product name shown next to the avatar. */
  name?: string;
  state: AvatarState;
  /** Optional trailing detail, e.g. the model label. */
  detail?: string;
  size?: number;
  still?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * The line above an assistant reply: whale avatar, product name, live state.
 * Replaces the bare "Codex" text label the ChatGPT layout uses.
 */
export function ReplySignature({
  name = "DeepSeek Harness",
  state,
  detail,
  size = 22,
  still = false,
  style,
}: ReplySignatureProps) {
  const colors = useCodexColors();
  return (
    <View
      accessible
      accessibilityRole="text"
      accessibilityLabel={
        detail === undefined ? `${name}，${state.label}` : `${name}，${state.label}，${detail}`
      }
      style={[
        { flexDirection: "row", alignItems: "center", gap: metrics.space.sm },
        style,
      ]}
    >
      <WhaleAvatar state={state} size={size} still={still} variant="disc" />
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}>
        <Animated.Text
          numberOfLines={1}
          style={{ color: colors.text, fontSize: metrics.font.tiny, fontWeight: "600" }}
        >
          {name}
        </Animated.Text>
        <Animated.Text
          numberOfLines={1}
          style={{ color: state.accent, fontSize: metrics.font.micro, fontWeight: "500" }}
        >
          {state.label}
        </Animated.Text>
        {detail === undefined ? null : (
          <Animated.Text
            numberOfLines={1}
            style={{ color: colors.textTertiary, fontSize: metrics.font.micro }}
          >
            · {detail}
          </Animated.Text>
        )}
      </View>
    </View>
  );
}
