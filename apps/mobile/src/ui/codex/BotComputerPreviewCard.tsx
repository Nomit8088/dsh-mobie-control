/**
 * Inline 16:10 Mac desktop thumbnail preview card inside `BotChatScreen` turns.
 *
 * Lifecycle:
 *  - `live_operating`: Bot is actively operating the Mac in the current turn. Shows
 *    periodically synced 480px JPEG thumbnails (memory-only, when Tailnet is already ready)
 *    or a crisp live step viewport when Tailnet is idle. Tapping opens fullscreen `BotComputerModal`.
 *  - `live_completed`: Current turn finished and no next user turn has been sent yet.
 *    Stops background thumbnail polling, keeps the last frozen frame in volatile RAM,
 *    and stays clickable to inspect or take over the Mac.
 *  - `expired_locked`: Next turn started (or disconnected). Scrolls up with history as a
 *    grayed-out, locked, non-clickable 16:10 card with zero image bytes retained.
 */
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import type { BotComputerDisplay, BotComputerStateMode } from "@dsh-mobile/protocol";
import { ChevronRightIcon, ControlIcon, EmergencyStopIcon, EyeIcon, HandIcon, LockIcon, MonitorIcon, PauseIcon } from "./icons.tsx";
import { PulseView } from "./Motion.tsx";
import { text } from "./Primitives.tsx";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export type BotComputerPreviewMode = "live_operating" | "live_completed" | "expired_locked";

export interface BotComputerPreviewCardProps {
  mode: BotComputerPreviewMode;
  compact?: boolean;
  stateMode?: BotComputerStateMode | null;
  display?: BotComputerDisplay | null;
  /** Volatile in-memory data URI (`data:image/jpeg;base64,...`); ignored when expired_locked. */
  thumbnailUri?: string | null;
  /** True when native thumbnail stream is actively syncing frames over Tailnet. */
  syncingLive?: boolean;
  /** Short Chinese summary of the latest computer step or turn outcome. */
  summary: string;
  /** Optional hint shown when pure-Bot Tailnet is not yet active. */
  tailnetHint?: string | null;
  onPress?: () => void;
}

export function BotComputerPreviewCard({
  mode,
  compact,
  stateMode,
  display,
  thumbnailUri,
  syncingLive = false,
  summary,
  tailnetHint,
  onPress,
}: BotComputerPreviewCardProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const resolution = display ? `${display.width}×${display.height}` : null;

  if (compact) {
    if (!onPress || mode === "expired_locked") return null;
    const label = stateMode === "human_takeover" ? "你正在控制" : stateMode === "estop" ? "已急停" : "查看电脑画面";
    return <Pressable accessibilityRole="button" accessibilityLabel={`${label}，全屏查看`} onPress={onPress}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", minHeight: 40, paddingHorizontal: 12,
        gap: 8, backgroundColor: colors.v2Tint, borderRadius: 12, opacity: pressed ? 0.65 : 1 })}>
      <MonitorIcon size={16} color={colors.replyActionInk} />
      <Text style={text(fonts.small, { color: colors.replyActionInk, flex: 1 })}>{label}</Text>
      <ChevronRightIcon size={13} color={colors.replyActionInk} />
    </Pressable>;
  }

  if (mode === "expired_locked") {
    return (
      <View
        accessible
        accessibilityLabel={`Mac 电脑实时窗口已失效，不可点击。${summary}`}
        style={[
          styles.lockedCard,
          {
            backgroundColor: colors.bgRow,
            borderColor: colors.border,
          },
        ]}
      >
        <View style={[styles.lockedViewport, { backgroundColor: colors.bgElevated, borderBottomColor: colors.hairline }]}>
          <View style={[styles.lockedPill, { backgroundColor: colors.bgPill, borderColor: colors.border }]}>
            <LockIcon size={13} color={colors.textTertiary} />
            <Text style={text(fonts.tiny, { color: colors.textTertiary, weight: "600" })}>
              实时窗口已失效
            </Text>
          </View>
          <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textFaint })}>
            当前无法打开此画面
          </Text>
        </View>
        <View style={styles.lockedFooter}>
          <MonitorIcon size={14} color={colors.textTertiary} />
          <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textTertiary, flex: 1 })}>
            {summary}
          </Text>
        </View>
      </View>
    );
  }

  const isOperating = mode === "live_operating" && stateMode === "bot_active";
  const isTakeover = stateMode === "human_takeover";
  const isYielding = stateMode === "yielding";
  const stopped = stateMode === "estop";
  const StateIcon = isTakeover ? HandIcon : isYielding ? PauseIcon : stopped ? EmergencyStopIcon : isOperating ? ControlIcon : EyeIcon;
  const badgeFg = isTakeover ? colors.mentionInk : isYielding ? colors.warn : stopped ? colors.danger : isOperating ? colors.online : colors.textSecondary;
  const badgeBg = isTakeover ? colors.v2Tint : isYielding ? colors.v2Sand : stopped ? colors.dangerSoft : isOperating ? colors.onlineSoft : colors.bgHeader;
  const accentColor = isTakeover || isYielding || stopped || isOperating ? badgeFg : colors.borderStrong;
  const statusLabel = isTakeover ? "你正在控制" : isYielding ? "已礼让本机用户" : stopped ? "已急停" : isOperating
    ? syncingLive ? "Bot 正在操作 · 定期同步" : "Bot 正在操作"
    : mode === "live_completed" ? "本轮已结束" : "只读观看";
  const ctaLabel = isTakeover ? "回到接管" : isOperating ? "查看实时操作" : "查看屏幕";
  const detail = isTakeover ? "Bot 已暂停键鼠操作" : isYielding ? "本机正在操作" : stopped ? "电脑已确认急停" : summary;
  const hasImage = Boolean(thumbnailUri);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${statusLabel}，${detail}，${ctaLabel}`}
      accessibilityState={{ disabled: !onPress }}
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => [
        styles.liveCard,
        {
          backgroundColor: colors.bgElevated,
          borderColor: accentColor,
          opacity: pressed ? 0.88 : 1,
        },
      ]}
    >
      {/* 16:10 Preview Viewport */}
      <View style={styles.viewport}>
        {hasImage ? (
          <Image
            source={{ uri: thumbnailUri! }}
            resizeMode="cover"
            fadeDuration={0}
            style={[styles.thumbImage, !isOperating ? styles.frozenImage : null]}
          />
        ) : (
          <View style={[styles.placeholderSurface, { backgroundColor: colors.bgRow }]}>
            <View style={[styles.placeholderIconBox, { backgroundColor: colors.bgPill, borderColor: colors.borderStrong }]}>
              <StateIcon size={22} color={badgeFg} />
            </View>
            <Text numberOfLines={2} style={text(fonts.tiny, { color: colors.text, weight: "600", textAlign: "center" })}>
              {detail}
            </Text>
            <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textTertiary, textAlign: "center" })}>
              {isTakeover || isYielding || stopped ? ctaLabel : tailnetHint || "点按查看电脑屏幕"}
            </Text>
          </View>
        )}

        {/* Top overlay pills */}
        <View style={styles.overlayTop}>
          <View style={[styles.statusBadge, { backgroundColor: badgeBg, borderColor: accentColor }]}>
            <PulseView active={isOperating} minOpacity={0.55} duration={850}>
              <StateIcon size={15} color={badgeFg} />
            </PulseView>
            <Text numberOfLines={1} style={text(fonts.micro, { color: badgeFg, weight: "600", flexShrink: 1 })}>
              {statusLabel}
            </Text>
          </View>
          {resolution && <View style={[styles.resBadge, { backgroundColor: colors.bgHeader, borderColor: colors.border }]}>
            <Text style={text(fonts.micro, { color: colors.textSecondary, mono: true })}>
              {resolution}
            </Text>
          </View>}
        </View>
      </View>

      {/* Bottom info & click-through strip */}
      <View style={[styles.liveFooter, { backgroundColor: colors.bgHeader, borderTopColor: colors.border }]}>
        <Text numberOfLines={1} style={text(fonts.tiny, { color: colors.text, weight: "500", flex: 1 })}>
          {detail}
        </Text>
        <View style={styles.ctaCluster}>
          <Text style={text(fonts.tiny, { color: colors.mentionInk, weight: "600" })}>
            {ctaLabel}
          </Text>
          <ChevronRightIcon size={13} color={colors.mentionInk} />
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  liveCard: {
    borderRadius: 14,
    borderWidth: 1,
    overflow: "hidden",
    width: "100%",
    maxWidth: 320,
  },
  viewport: {
    width: "100%",
    aspectRatio: 16 / 10,
    backgroundColor: "#09090B",
    position: "relative",
    overflow: "hidden",
  },
  thumbImage: {
    width: "100%",
    height: "100%",
  },
  frozenImage: {
    opacity: 0.86,
  },
  placeholderSurface: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: metrics.space.lg,
    paddingTop: 28,
    paddingBottom: metrics.space.md,
    gap: 6,
  },
  placeholderIconBox: {
    width: 40,
    height: 40,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 2,
  },
  overlayTop: {
    position: "absolute",
    top: 8,
    left: 8,
    right: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
  },
  statusBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
    flexShrink: 1,
  },
  resBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2.5,
    borderRadius: 8,
    borderWidth: 1,
  },
  liveFooter: {
    minHeight: 38,
    paddingHorizontal: metrics.space.md,
    paddingVertical: 7,
    borderTopWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
  },
  ctaCluster: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    flexShrink: 0,
  },
  lockedCard: {
    borderRadius: 14,
    borderWidth: 1,
    overflow: "hidden",
    width: "100%",
    maxWidth: 248,
    opacity: 0.78,
  },
  lockedViewport: {
    width: "100%",
    aspectRatio: 16 / 10,
    borderBottomWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: metrics.space.md,
    gap: 6,
  },
  lockedPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
  },
  lockedFooter: {
    minHeight: 32,
    paddingHorizontal: metrics.space.sm + 2,
    paddingVertical: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
});
