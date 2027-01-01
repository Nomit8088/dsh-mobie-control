/**
 * Crisp minimal SVG icons and 1A-2 Micro-Glow Floating Card primitives
 * strictly matching the finalized CET-086 prototype.
 */
import { useEffect, useRef, type ReactNode } from "react";
import { Animated, Easing, StyleSheet, useWindowDimensions, View } from "react-native";
import Svg, { Circle, Defs, LinearGradient, Path, Rect, Stop } from "react-native-svg";
import type { ForgeCiMicroState, ForgeSemanticKind } from "../../store/forge-review.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { forgeSemanticTokens, forgeTheme } from "./forge-theme.ts";

export function GitHubMonoIcon({ size = 13, color }: { size?: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill={color}>
      <Path d="M12 2C6.48 2 2 6.58 2 12.26c0 4.54 2.87 8.39 6.84 9.75.5.09.68-.22.68-.49 0-.24-.01-.88-.01-1.73-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.5-1.11-1.5-.91-.64.07-.63.07-.63 1 .07 1.53 1.06 1.53 1.06.9 1.57 2.35 1.12 2.92.86.09-.66.35-1.12.63-1.38-2.22-.26-4.56-1.14-4.56-5.07 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.71 0 0 .84-.27 2.75 1.05A9.35 9.35 0 0 1 12 6.84c.85 0 1.71.12 2.51.35 1.91-1.32 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.63 1.03 2.75 0 3.94-2.34 4.81-4.57 5.06.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.59.69.49A10.02 10.02 0 0 0 22 12.26C22 6.58 17.52 2 12 2z" />
    </Svg>
  );
}

export function GitLabMonoIcon({ size = 13, color }: { size?: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill={color}>
      <Path d="M22.65 14.39 12 22.13 1.35 14.39a.84.84 0 0 1-.3-.94l1.22-3.78 2.44-7.51a.42.42 0 0 1 .82 0l2.44 7.51h8.06l2.44-7.51a.42.42 0 0 1 .82 0l2.44 7.51 1.22 3.78a.84.84 0 0 1-.3.94z" />
    </Svg>
  );
}

export function MonoPlatformIcon({ forge, size = 12.5, color }: { forge: string; size?: number; color: string }) {
  return forge.toLowerCase() === "gitlab"
    ? <GitLabMonoIcon size={size} color={color} />
    : <GitHubMonoIcon size={size} color={color} />;
}

export function GitPrIcon({ size = 14, color }: { size?: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
      <Circle cx={6} cy={6} r={2.7} />
      <Circle cx={18} cy={18} r={2.7} />
      <Circle cx={6} cy={18} r={2.7} />
      <Path d="M6 8.7v6.6M18 15.3V9a3 3 0 0 0-3-3h-3" />
    </Svg>
  );
}

export function GitMergeIcon({ size = 14, color }: { size?: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
      <Circle cx={6} cy={6} r={2.7} />
      <Circle cx={18} cy={18} r={2.7} />
      <Circle cx={6} cy={18} r={2.7} />
      <Path d="M6 8.7v6.6M6 9a9 9 0 0 0 9.3 9" />
    </Svg>
  );
}

export function ForgeStatusPrIcon({
  kind,
  size = 17,
  color,
}: {
  kind?: ForgeSemanticKind | null | undefined;
  size?: number;
  color: string;
}) {
  return kind === "merged"
    ? <GitMergeIcon size={size} color={color} />
    : <GitPrIcon size={size} color={color} />;
}

export function BotMicroIcon({ size = 12, color }: { size?: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <Rect x={4} y={7} width={16} height={12} rx={3} />
      <Path d="M12 3v4M9 13h.01M15 13h.01" />
    </Svg>
  );
}

export function CheckCircleMicroIcon({ size = 13, color }: { size?: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.85} strokeLinecap="round" strokeLinejoin="round">
      <Circle cx={12} cy={12} r={9} />
      <Path d="m9 12 2 2 4-4" />
    </Svg>
  );
}

export function FailCircleMicroIcon({ size = 13, color }: { size?: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.85} strokeLinecap="round">
      <Circle cx={12} cy={12} r={9} />
      <Path d="m15 9-6 6M9 9l6 6" />
    </Svg>
  );
}

export function ClockMicroIcon({ size = 13, color }: { size?: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.85} strokeLinecap="round">
      <Circle cx={12} cy={12} r={9} />
      <Path d="M12 7v5l3 2" />
    </Svg>
  );
}

export function ExternalLinkIcon({ size = 15, color }: { size?: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    </Svg>
  );
}

export function CiMicroBadgeIcon({ ci, size = 13 }: { ci: ForgeCiMicroState; size?: number }) {
  const { resolvedScheme } = useTheme();
  const t = forgeTheme(resolvedScheme);
  if (ci === "passed") return <CheckCircleMicroIcon size={size} color={t.greenText} />;
  if (ci === "failed") return <FailCircleMicroIcon size={size} color={t.redText} />;
  if (ci === "running") return <ClockMicroIcon size={size} color={t.amberText} />;
  return <ClockMicroIcon size={size} color={t.textTertiary} />;
}

/** 8px Semantic Glowing Dot (exact spec: 8px solid dot + 3px soft matching glow halo). */
export function SemanticGlowingDot({ kind }: { kind: ForgeSemanticKind }) {
  const { resolvedScheme } = useTheme();
  const sem = forgeSemanticTokens(resolvedScheme, kind);
  return (
    <View style={[styles.dotHalo, { backgroundColor: sem.glow }]}>
      <View style={[styles.dotCore, { backgroundColor: sem.dot }]} />
    </View>
  );
}

/**
 * 24px Crisp Progress Ring (exact spec: 24px diameter, 2.3px stroke, center dot;
 * indeterminate running tasks use spinning micro-arc + gentle breathing dot).
 */
export function TaskProgressRing24({
  percent,
  color,
  active = true,
}: {
  percent?: number | undefined;
  color: string;
  active?: boolean;
}) {
  const { resolvedScheme, motionPaused } = useTheme();
  const t = forgeTheme(resolvedScheme);
  const spin = useRef(new Animated.Value(0)).current;
  const breathe = useRef(new Animated.Value(1)).current;
  const r = 10;
  const circ = 2 * Math.PI * r;
  const indeterminate = percent === undefined;

  useEffect(() => {
    if (!indeterminate || !active || motionPaused) {
      spin.stopAnimation();
      breathe.stopAnimation();
      spin.setValue(0);
      breathe.setValue(1);
      return;
    }
    const spinLoop = Animated.loop(
      Animated.timing(spin, { toValue: 1, duration: 1350, easing: Easing.linear, useNativeDriver: true }),
    );
    const breatheLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(breathe, { toValue: 0.42, duration: 800, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        Animated.timing(breathe, { toValue: 1, duration: 800, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      ]),
    );
    spinLoop.start();
    breatheLoop.start();
    return () => {
      spinLoop.stop();
      breatheLoop.stop();
    };
  }, [active, breathe, indeterminate, motionPaused, spin]);

  if (indeterminate) {
    const rotate = spin.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });
    return (
      <View style={styles.ringBox} importantForAccessibility="no-hide-descendants">
        <Svg width={24} height={24} viewBox="0 0 24 24" style={StyleSheet.absoluteFill}>
          <Circle cx={12} cy={12} r={r} fill="none" stroke={t.ringTrack} strokeWidth={2.3} />
        </Svg>
        <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ rotate }] }]}>
          <Svg width={24} height={24} viewBox="0 0 24 24">
            <Circle
              cx={12}
              cy={12}
              r={r}
              fill="none"
              stroke={color}
              strokeWidth={2.3}
              strokeLinecap="round"
              strokeDasharray={`${(circ * 0.34).toFixed(2)} ${circ.toFixed(2)}`}
              transform="rotate(-90 12 12)"
            />
          </Svg>
        </Animated.View>
        <Animated.View style={{ width: 4.6, height: 4.6, borderRadius: 2.3, backgroundColor: color, opacity: breathe }} />
      </View>
    );
  }

  const clamped = Math.max(0, Math.min(100, percent));
  const dash = (clamped / 100) * circ;
  return (
    <View style={styles.ringBox} importantForAccessibility="no-hide-descendants">
      <Svg width={24} height={24} viewBox="0 0 24 24">
        <Circle cx={12} cy={12} r={r} fill="none" stroke={t.ringTrack} strokeWidth={2.3} />
        {clamped > 0 && (
          <Circle
            cx={12}
            cy={12}
            r={r}
            fill="none"
            stroke={color}
            strokeWidth={2.3}
            strokeLinecap="round"
            strokeDasharray={`${dash.toFixed(2)} ${circ.toFixed(2)}`}
            transform="rotate(-90 12 12)"
          />
        )}
      </Svg>
    </View>
  );
}

/**
 * 1A-2 Micro-Glow Floating Card: 174dp at normal font scale, 16dp border radius,
 * subtle top blue micro-glow gradient, crisp 1px border (+ 1px top glass highlight in dark mode),
 * soft diffuse elevation shadow.
 */
export function MicroGlowCard({
  children,
  sweepActive = false,
}: {
  children: ReactNode;
  sweepActive?: boolean;
}) {
  const { resolvedScheme } = useTheme();
  const t = forgeTheme(resolvedScheme);
  const { fontScale } = useWindowDimensions();

  return (
    <View
      style={[
        styles.floatingOuter,
        fontScale > 1.2 && { height: Math.ceil(3 * (14 + 37 * fontScale)) },
        {
          shadowColor: t.cardShadowColor,
          shadowOpacity: t.cardShadowOpacity,
        },
      ]}
    >
      <View
        style={[
          styles.floatingCard,
          {
            backgroundColor: t.cardBg,
            borderColor: t.cardBorder,
          },
        ]}
      >
        <Svg pointerEvents="none" width="100%" height="100%" style={StyleSheet.absoluteFill} preserveAspectRatio="none">
          <Defs>
            <LinearGradient id="cet086Glow" x1="0" y1="0" x2="0" y2="1">
              {/* Android SVG gradients use stopOpacity in place of the color's alpha channel. */}
              <Stop offset="0" stopColor={t.cardGlowTop} stopOpacity={t.cardGlowOpacity} />
              <Stop offset="0.45" stopColor={t.cardGlowTop} stopOpacity={0} />
            </LinearGradient>
          </Defs>
          <Rect x="0" y="0" width="100%" height="100%" fill="url(#cet086Glow)" />
        </Svg>
        {t.cardTopHighlight ? (
          <View pointerEvents="none" style={[styles.topGlassHighlight, { backgroundColor: t.cardTopHighlight }]} />
        ) : null}
        {sweepActive ? <TopSweepLine color={t.brand} /> : null}
        {children}
      </View>
    </View>
  );
}

function TopSweepLine({ color }: { color: string }) {
  const { motionPaused } = useTheme();
  const progress = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (motionPaused) {
      progress.stopAnimation();
      progress.setValue(0.35);
      return;
    }
    const loop = Animated.loop(
      Animated.timing(progress, { toValue: 1, duration: 1200, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
    );
    loop.start();
    return () => loop.stop();
  }, [motionPaused, progress]);
  const translateX = progress.interpolate({ inputRange: [0, 1], outputRange: [-160, 380] });
  return (
    <View pointerEvents="none" style={styles.sweepTrack}>
      <Animated.View style={[styles.sweepBar, { backgroundColor: color, transform: [{ translateX }] }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  dotHalo: {
    width: 14,
    height: 14,
    borderRadius: 7,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  dotCore: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  ringBox: {
    width: 24,
    height: 24,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  floatingOuter: {
    height: 174,
    borderRadius: 16,
    shadowOffset: { width: 0, height: 8 },
    shadowRadius: 18,
    elevation: 4,
  },
  floatingCard: {
    flex: 1,
    borderRadius: 16,
    borderWidth: 1,
    overflow: "hidden",
  },
  topGlassHighlight: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: 1,
    zIndex: 2,
  },
  sweepTrack: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: 2,
    overflow: "hidden",
    zIndex: 3,
  },
  sweepBar: {
    width: 140,
    height: 2,
    borderRadius: 1,
  },
});
