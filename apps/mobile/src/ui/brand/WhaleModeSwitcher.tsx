import { Image, StyleSheet, Text, View } from "react-native";
import whaleMark from "../../../assets/brand/whale-maid.png";
import type { DualHomeMode } from "../../store/bot-home-prefs.ts";
import { SparkIcon, SwapVerticalIcon, TerminalPromptIcon } from "../codex/icons.tsx";
import { ScalePressable } from "../codex/Motion.tsx";
import { text } from "../codex/Primitives.tsx";
import { metrics, useCodexColors } from "../codex/tokens.ts";
import { AvatarPortrait } from "./AvatarPortrait.tsx";
import type { AvatarMotionRequest } from "./avatar-motion.ts";

export interface WhaleModeSwitcherProps {
  mode: DualHomeMode;
  /** True only when the account has both DSH Workbench and Bot capabilities. */
  canSwitch: boolean;
  /** False for Pure-Workbench users so their header stays 100% identical to original Cetus. */
  showBadge: boolean;
  onToggle?: () => void;
  greeting?: AvatarMotionRequest | undefined;
}

export function WhaleModeSwitcher({ mode, canSwitch, showBadge, onToggle, greeting }: WhaleModeSwitcherProps) {
  const colors = useCodexColors();

  if (!showBadge && !canSwitch) {
    return (
      <Image source={whaleMark} accessibilityLabel="Cetus" style={styles.pureWhale} resizeMode="contain" />
    );
  }

  const isBots = mode === "bots";

  const lockup = (
    <>
      <AvatarPortrait preset="whale" size={34} motion={greeting ? { request: greeting } : undefined} />
      <View style={styles.badgeRow}>
        <View style={[styles.glyphBox, { backgroundColor: isBots ? colors.v2Tint : colors.v2Mint }]}>
          {isBots ? (
            <SparkIcon size={13} color={colors.replyActionInk} />
          ) : (
            <TerminalPromptIcon size={13} color={colors.online} />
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
    <ScalePressable pressedScale={0.95}
      accessibilityRole="button"
      accessibilityLabel={isBots ? "当前为 Bots 模式，双击切换至工作台" : "当前为工作台模式，双击切换至 Bots"}
      accessibilityHint={isBots ? "查看电脑和会话" : "查看 Bot 和群聊"}
      onPress={onToggle}
      style={({ pressed }) => [
        styles.lockupPressable,
        { backgroundColor: pressed ? colors.bgRow : "transparent" },
      ]}
    >
      {lockup}
    </ScalePressable>
  );
}

const styles = StyleSheet.create({
  pureWhale: {
    width: 40,
    height: 40,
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
