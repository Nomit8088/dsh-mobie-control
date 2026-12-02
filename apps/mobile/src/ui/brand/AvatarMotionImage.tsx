import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { Animated, AppState, Easing, Image, StyleSheet, View, type ImageSourcePropType } from "react-native";

import { useTheme } from "../../theme/ThemeProvider.tsx";
import { AVATAR_MOTION_CLIPS, type AvatarExpression, type AvatarMotionProps, type AvatarMotionRequest } from "./avatar-motion.ts";

export type AvatarExpressions = Readonly<Record<AvatarExpression, ImageSourcePropType>>;

function subscribeToAppState(listener: () => void) {
  const subscription = AppState.addEventListener("change", listener);
  return () => subscription.remove();
}

function isAppVisible() {
  return AppState.currentState === "active";
}

export function AvatarMotionImage({ source, expressions, accessorySource, size, idle, request }: AvatarMotionProps & {
  source: ImageSourcePropType;
  expressions: AvatarExpressions;
  accessorySource?: ImageSourcePropType | undefined;
  size: number;
}) {
  const { reduceMotion } = useTheme();
  const foreground = useSyncExternalStore(subscribeToAppState, isAppVisible);
  const enabled = !reduceMotion && foreground;
  const [progress] = useState(() => new Animated.Value(0));
  const [finishedRequest, setFinishedRequest] = useState<AvatarMotionRequest>();
  const shot = request !== finishedRequest ? request : undefined;
  const action = enabled ? shot?.action ?? (idle ? "idle" : undefined) : undefined;
  const clip = action === undefined ? undefined : AVATAR_MOTION_CLIPS[action];

  useLayoutEffect(() => {
    const elapsed = shot ? Math.max(0, Date.now() - shot.at) : 0;
    if (!clip || elapsed >= clip.duration) {
      if (shot) setFinishedRequest(shot);
      return;
    }
    progress.setValue(elapsed);
    const timing = Animated.timing(progress, {
      toValue: clip.duration,
      duration: clip.duration - elapsed,
      easing: Easing.linear,
      useNativeDriver: true,
      isInteraction: false,
    });
    const playback = action === "idle" ? Animated.loop(timing) : timing;
    playback.start(({ finished }) => {
      if (finished && shot) setFinishedRequest(shot);
    });
    return () => playback.stop();
  }, [action, clip, progress, shot]);

  const imageStyle = { width: size, height: size };
  if (!clip && accessorySource === undefined) {
    return <Image source={source} resizeMode="contain" style={imageStyle} />;
  }

  const baseImage = <Image source={source} fadeDuration={0} resizeMode="contain" style={imageStyle} />;
  const accessoryImage = accessorySource === undefined ? null : (
    <Image source={accessorySource} fadeDuration={0} resizeMode="contain" style={[StyleSheet.absoluteFill, imageStyle]} />
  );
  if (!clip) {
    return <View style={imageStyle}>{baseImage}{accessoryImage}</View>;
  }

  const inputRange = clip.poses.map(pose => pose[0]);
  const translateX = progress.interpolate({ inputRange, outputRange: clip.poses.map(pose => pose[1] * size / 256), extrapolate: "clamp" });
  const translateY = progress.interpolate({ inputRange, outputRange: clip.poses.map(pose => pose[2] * size / 256), extrapolate: "clamp" });
  const rotate = progress.interpolate({ inputRange, outputRange: clip.poses.map(pose => `${pose[3]}deg`), extrapolate: "clamp" });
  const scaleX = progress.interpolate({ inputRange, outputRange: clip.poses.map(pose => pose[4]), extrapolate: "clamp" });
  const scaleY = progress.interpolate({ inputRange, outputRange: clip.poses.map(pose => pose[5]), extrapolate: "clamp" });

  return (
    <Animated.View style={[imageStyle, { transform: [{ translateX }, { translateY }, { rotate }, { scaleX }, { scaleY }] }]}>
      {baseImage}
      {(Object.keys(clip.expressions) as AvatarExpression[]).map(expression => {
        const frames = clip.expressions[expression]!;
        const opacity = progress.interpolate({ inputRange: frames.map(frame => frame[0]), outputRange: frames.map(frame => frame[1]), extrapolate: "clamp" });
        return <Animated.Image key={expression} source={expressions[expression]} fadeDuration={0} resizeMode="contain"
          style={[StyleSheet.absoluteFill, imageStyle, { opacity }]} />;
      })}
      {accessoryImage}
    </Animated.View>
  );
}
