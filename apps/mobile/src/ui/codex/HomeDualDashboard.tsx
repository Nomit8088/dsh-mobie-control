/**
 * CET-086 Layer 1 Workbench Home:
 * - Independent Pending Approvals section (lightened 28px soft rounded tiles, NO TaskNotice yellow banner)
 * - Horizontally swipeable 1A-2 Micro-Glow Floating Dual Dashboard:
 *   - Fixed 174px card height (3 × 58px equal rows), 16px border radius
 *   - Frameless 32px bottom bar (3 equal segments + 1px × 12px hairline vertical dividers)
 *   - Minimal bottom carousel dots (no top toggle capsule, no swipe hint text, no in-card computer switcher)
 *   - Left slide: 「正在执行」 with 24px fine progress ring (2.3px stroke) + tabular-nums right status
 *   - Right slide: 「代码评审」 with 8px semantic glowing dot + mono platform icon & repo #id · status + relative time
 *   - Hidden completely (along with carousel dots) when host lacks Forge capability or is shared
 */
import { type ComponentRef, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Easing, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import type { ForgeListFilter } from "@dsh-mobile/protocol";
import {
  classifyForgeStatus,
  formatForgeRelativeTime,
  type ForgeReviewState,
} from "../../store/forge-review.ts";
import { runningPreview, taskPercent, taskSourceLabel, type HomeTask, type HomeTaskSnapshot, type TaskBucket } from "../../store/home-tasks.ts";
import { BotAvatar } from "./BotAvatar.tsx";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { forgeSemanticTokens, forgeTheme } from "./forge-theme.ts";
import {
  CheckCircleMicroIcon,
  ClockMicroIcon,
  GitPrIcon,
  MicroGlowCard,
  MonoPlatformIcon,
  SemanticGlowingDot,
  TaskProgressRing24,
} from "./ForgeIcons.tsx";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FileIcon,
  MailIcon,
  MonitorIcon,
  OfflineIcon,
  PauseIcon,
  QuestionCircleIcon,
  RefreshIcon,
} from "./icons.tsx";
import { text } from "./Primitives.tsx";
import { useCodexFonts } from "./tokens.ts";

export interface HomeForgeDashboardProps {
  readonly eligible: boolean;
  readonly hostOnline: boolean;
  readonly hostTitle?: string | undefined;
  readonly state: ForgeReviewState;
  readonly onRefresh: () => void;
  readonly onOpenList: (tab: ForgeListFilter) => void;
  readonly onOpenDetail: (url: string) => void;
}

export interface HomeDualDashboardProps {
  readonly snapshot: HomeTaskSnapshot;
  readonly offline?: boolean;
  readonly visible?: boolean;
  readonly openingKey: string | null;
  readonly onOpenItem: (item: HomeTask, presentation?: "sheet" | "full") => void;
  readonly onOpenTaskList: (bucket: TaskBucket, itemKey?: string) => void;
  readonly forge: HomeForgeDashboardProps;
}

function SpinningRefreshIcon({ spinning, color, size = 15.5 }: { spinning: boolean; color: string; size?: number }) {
  const { motionPaused } = useTheme();
  const spin = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!spinning || motionPaused) {
      spin.stopAnimation();
      spin.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.timing(spin, { toValue: 1, duration: 850, easing: Easing.linear, useNativeDriver: true }),
    );
    loop.start();
    return () => loop.stop();
  }, [motionPaused, spin, spinning]);
  const rotate = spin.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });
  return (
    <Animated.View style={{ transform: [{ rotate }] }}>
      <RefreshIcon size={size} color={color} />
    </Animated.View>
  );
}

function ShimmerBar({ width, height, radius = 5 }: { width: number | `${number}%`; height: number; radius?: number }) {
  const { resolvedScheme, motionPaused } = useTheme();
  const t = forgeTheme(resolvedScheme);
  const pulse = useRef(new Animated.Value(0.55)).current;
  useEffect(() => {
    if (motionPaused) {
      pulse.stopAnimation();
      pulse.setValue(0.7);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 680, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.45, duration: 680, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [motionPaused, pulse]);
  return (
    <Animated.View
      style={{
        width,
        height,
        borderRadius: radius,
        backgroundColor: t.skelHighlight,
        opacity: pulse,
      }}
    />
  );
}

function summarizeTasks(snapshot: HomeTaskSnapshot, offline: boolean) {
  const readable = new Set(
    snapshot.sources
      .filter((s) => !offline && (s.status === "complete" || s.status === "partial"))
      .map((s) => s.key),
  );
  const full = !offline && snapshot.sources.length > 0 && snapshot.sources.every((s) => s.status === "complete");
  const groups: Record<TaskBucket, HomeTask[]> = { todo: [], running: [], waiting: [], paused: [], done: [] };
  for (const item of snapshot.items) {
    if (!readable.has(item.sourceKey)) continue;
    groups[item.bucket].push(item);
  }
  const formatCount = (n: number) => (full ? String(n) : n > 0 ? `${n}+` : "—");
  return { groups, full, formatCount };
}

export function HomeDualDashboard({
  snapshot,
  offline = false,
  visible = true,
  openingKey,
  onOpenItem,
  onOpenTaskList,
  forge,
}: HomeDualDashboardProps) {
  const { resolvedScheme, motionPaused } = useTheme();
  const t = forgeTheme(resolvedScheme);
  const fonts = useCodexFonts();
  const { width: windowWidth } = useWindowDimensions();
  const [pagerWidth, setPagerWidth] = useState(windowWidth);
  const [allPending, setAllPending] = useState(false);
  const [activeSlide, setActiveSlide] = useState<0 | 1>(0);
  const pagerRef = useRef<ComponentRef<typeof ScrollView>>(null);

  const summary = useMemo(() => summarizeTasks(snapshot, offline), [snapshot, offline]);
  const { todo, running, waiting, paused, done } = summary.groups;
  const pendingItems = todo;
  const visiblePending = allPending ? pendingItems : pendingItems.slice(0, 1);

  const showForgeSlide = forge.eligible;
  const slideWidth = Math.max(240, pagerWidth);
  const sidePad = slideWidth <= 360 ? 14 : 20;

  useEffect(() => {
    if (!showForgeSlide && activeSlide !== 0) {
      setActiveSlide(0);
      pagerRef.current?.scrollTo({ x: 0, animated: false });
    }
  }, [activeSlide, showForgeSlide]);

  useEffect(() => {
    if (showForgeSlide) pagerRef.current?.scrollTo({ x: activeSlide * slideWidth, animated: false });
  }, [slideWidth, showForgeSlide]);

  const jumpToSlide = (idx: 0 | 1) => {
    if (!showForgeSlide && idx === 1) return;
    setActiveSlide(idx);
    pagerRef.current?.scrollTo({ x: idx * slideWidth, animated: !motionPaused });
  };

  // ==================== Left Slide: 「正在执行」 1A-2 Floating Card ====================
  const runningTop3 = runningPreview(running);
  const renderRunningSlide = () => (
    <View style={{ width: showForgeSlide ? slideWidth : undefined, paddingHorizontal: sidePad, paddingTop: 2 }}>
      <View style={styles.cardHeader}>
        <View style={styles.cardHeaderLeft}>
          <Text accessibilityRole="header" style={text(fonts.title - 0.5, { color: t.text, weight: "700" })}>
            正在执行
          </Text>
          <Text style={text(fonts.small + 0.5, { color: t.textSecondary, weight: "500", fontVariant: ["tabular-nums"] })}>
            {summary.formatCount(running.length)}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="全部任务"
          onPress={() => onOpenTaskList("running")}
          style={({ pressed }) => [styles.headerActionBtn, { opacity: pressed ? 0.65 : 1 }]}
        >
          <Text style={text(fonts.small, { color: t.brand, weight: "600" })}>全部任务</Text>
          <ChevronRightIcon size={13} color={t.brand} />
        </Pressable>
      </View>

      <MicroGlowCard>
        {runningTop3.length === 0 ? (
          <View style={styles.cardEmpty}>
            <Text style={text(fonts.small, { color: t.textSecondary, weight: "500" })}>
              {offline ? "当前离线，恢复后自动同步执行状态" : !summary.full ? "当前仅能核实部分来源" : "当前没有正在执行的任务"}
            </Text>
            <Text style={text(fonts.tiny, { color: t.textTertiary, marginTop: 3 })}>
              点右上角「全部任务」查看等待、暂停与已完成记录
            </Text>
          </View>
        ) : (
          <View style={{ flex: 1 }}>
            {[0, 1, 2].map((slotIdx) => {
              const task = runningTop3[slotIdx];
              if (!task) {
                return (
                  <View
                    key={`empty-task-${slotIdx}`}
                    style={[
                      styles.cardRow,
                      slotIdx < 2 ? { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.rowDivider } : null,
                    ]}
                  />
                );
              }
              const percent = taskPercent(task);
              const isBot = task.origin.kind === "bot";
              const ringColor = isBot ? t.purple : percent === undefined ? t.greenText : t.brand;
              const stageText = task.targetHost ? taskSourceLabel(task) : [task.source, task.step].filter(Boolean).join(" · ");
              const rightLabel = percent !== undefined ? `${percent}%` : task.reply ? task.state : "运行中";
              return (
                <Pressable
                  key={task.key}
                  accessibilityRole="button"
                  accessibilityLabel={`${task.title}，${stageText}，${rightLabel}`}
                  onPress={() => task.reply || task.planKey ? onOpenItem(task, "full") : onOpenTaskList("running", task.key)}
                  style={({ pressed }) => [
                    styles.cardRow,
                    slideWidth <= 360 && { paddingHorizontal: 11, gap: 8 },
                    slotIdx < 2 ? { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.rowDivider } : null,
                    pressed ? { backgroundColor: t.pressRow } : null,
                  ]}
                >
                  <TaskProgressRing24 percent={percent} color={ringColor} active={visible && activeSlide === 0} />
                  <View style={styles.rowCenter}>
                    <Text numberOfLines={1} style={text(fonts.small, { color: t.text, weight: "500" })}>
                      {task.title}
                    </Text>
                    <View style={styles.rowSub}>
                      {isBot
                        ? <BotAvatar size={16} avatar={task.avatar} name={task.source} />
                        : <MonitorIcon size={12} color={t.textSecondary} />}
                      <Text numberOfLines={1} style={text(fonts.tiny, { color: t.textSecondary, flexShrink: 1 })}>
                        {stageText}
                      </Text>
                    </View>
                  </View>
                  <Text
                    numberOfLines={1}
                    style={text(fonts.tiny + 0.5, {
                      color: ringColor,
                      weight: "600",
                      fontVariant: ["tabular-nums"],
                      marginLeft: 4,
                    })}
                  >
                    {rightLabel}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}
      </MicroGlowCard>

      {/* Frameless 32px bottom bar: 3 equal segments + 1px × 12px hairline vertical dividers */}
      <View style={styles.bottomBar}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`等待 ${summary.formatCount(waiting.length)}`}
          onPress={() => onOpenTaskList("waiting")}
          style={({ pressed }) => [styles.bottomSegment, pressed ? { backgroundColor: t.pressFoot } : null]}
        >
          <ClockMicroIcon size={13.5} color={t.textSecondary} />
          <Text style={text(fonts.tiny + 0.5, { color: t.textSecondary })}>等待</Text>
          <Text style={text(fonts.tiny + 0.5, { color: t.text, weight: "600", fontVariant: ["tabular-nums"] })}>
            {summary.formatCount(waiting.length)}
          </Text>
        </Pressable>
        <View style={[styles.vDivider, { backgroundColor: t.vDivider }]} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`暂停 ${summary.formatCount(paused.length)}`}
          onPress={() => onOpenTaskList("paused")}
          style={({ pressed }) => [styles.bottomSegment, pressed ? { backgroundColor: t.pressFoot } : null]}
        >
          <PauseIcon size={13} color={t.textSecondary} />
          <Text style={text(fonts.tiny + 0.5, { color: t.textSecondary })}>暂停</Text>
          <Text style={text(fonts.tiny + 0.5, { color: t.text, weight: "600", fontVariant: ["tabular-nums"] })}>
            {summary.formatCount(paused.length)}
          </Text>
        </Pressable>
        <View style={[styles.vDivider, { backgroundColor: t.vDivider }]} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`已完成 ${summary.formatCount(done.length)}`}
          onPress={() => onOpenTaskList("done")}
          style={({ pressed }) => [styles.bottomSegment, pressed ? { backgroundColor: t.pressFoot } : null]}
        >
          <CheckCircleMicroIcon size={13} color={t.textSecondary} />
          <Text style={text(fonts.tiny + 0.5, { color: t.textSecondary })}>已完成</Text>
          <Text style={text(fonts.tiny + 0.5, { color: t.text, weight: "600", fontVariant: ["tabular-nums"] })}>
            {summary.formatCount(done.length)}
          </Text>
        </Pressable>
      </View>
    </View>
  );

  // ==================== Right Slide: 「代码评审」 1A-2 Isomorphic Floating Card ====================
  const renderForgeSlide = () => {
    const rawState = forge.state.loadState;
    const effectiveState = !forge.hostOnline || offline
      ? "error"
      : rawState === "idle"
        ? "loading"
        : rawState;
    const showSweep = effectiveState === "loading" || effectiveState === "refreshing";
    const unknown = effectiveState === "loading" || effectiveState === "error";
    const { counts, items } = forge.state;
    const top3 = items.slice(0, 3);

    return (
      <View style={{ width: slideWidth, paddingHorizontal: sidePad, paddingTop: 2 }}>
        <View style={styles.cardHeader}>
          <View style={styles.cardHeaderLeft}>
            <Text accessibilityRole="header" style={text(fonts.title - 0.5, { color: t.text, weight: "700" })}>
              代码评审
            </Text>
            <Text style={text(fonts.small + 0.5, { color: t.textSecondary, weight: "500", fontVariant: ["tabular-nums"] })}>
              {unknown ? "—" : String(counts.all)}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="刷新代码评审"
            disabled={showSweep}
            onPress={forge.onRefresh}
            style={({ pressed }) => [styles.refreshIconBtn, { opacity: pressed ? 0.6 : 1 }]}
          >
            <SpinningRefreshIcon spinning={showSweep} color={showSweep ? t.brand : t.textSecondary} size={15.5} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="全部评审"
            onPress={() => forge.onOpenList("all")}
            style={({ pressed }) => [styles.headerActionBtn, { opacity: pressed ? 0.65 : 1 }]}
          >
            <Text style={text(fonts.small, { color: t.brand, weight: "600" })}>全部评审</Text>
            <ChevronRightIcon size={13} color={t.brand} />
          </Pressable>
        </View>

        <MicroGlowCard sweepActive={showSweep}>
          {effectiveState === "loading" ? (
            <View style={{ flex: 1 }}>
              {[0, 1, 2].map((idx) => (
                <View
                  key={`skel-${idx}`}
                  style={[
                    styles.cardRow,
                    idx < 2 ? { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.rowDivider } : null,
                  ]}
                >
                  <ShimmerBar width={10} height={10} radius={5} />
                  <View style={{ flex: 1, gap: 7 }}>
                    <ShimmerBar width={idx === 1 ? "68%" : "82%"} height={12} radius={5} />
                    <ShimmerBar width={idx === 0 ? "54%" : "46%"} height={10} radius={4} />
                  </View>
                  <ShimmerBar width={24} height={10} radius={4} />
                </View>
              ))}
            </View>
          ) : effectiveState === "error" ? (
            <View style={styles.cardEmpty}>
              <OfflineIcon size={20} color={t.amberText} />
              <Text style={text(fonts.small + 0.5, { color: t.text, weight: "600", marginTop: 6 })}>
                {!forge.hostOnline || offline
                  ? `${forge.hostTitle || "当前电脑"} 当前离线`
                  : "暂时无法拉取代码评审"}
              </Text>
              <Text style={text(fonts.tiny, { color: t.textSecondary, marginTop: 2, textAlign: "center" })}>
                {!forge.hostOnline || offline
                  ? "恢复连接后自动同步 GitHub 与 GitLab"
                  : forge.state.error || "连接超时或宿主繁忙，请重新加载"}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="重新加载代码评审"
                onPress={forge.onRefresh}
                style={({ pressed }) => [
                  styles.retryChip,
                  {
                    backgroundColor: t.softSurface,
                    borderColor: t.hairline,
                    opacity: pressed ? 0.72 : 1,
                  },
                ]}
              >
                <RefreshIcon size={13} color={t.text} />
                <Text style={text(fonts.tiny, { color: t.text, weight: "600" })}>重新加载</Text>
              </Pressable>
            </View>
          ) : top3.length === 0 ? (
            <View style={styles.cardEmpty}>
              <Text style={text(fonts.small, { color: t.textSecondary, weight: "500" })}>暂无待处理的代码评审</Text>
              <Text style={text(fonts.tiny, { color: t.textTertiary, marginTop: 3 })}>
                点右上角「全部评审」可按链接直接查看 PR / MR
              </Text>
            </View>
          ) : (
            <View style={{ flex: 1, opacity: effectiveState === "refreshing" ? 0.68 : 1 }}>
              {[0, 1, 2].map((slotIdx) => {
                const cr = top3[slotIdx];
                if (!cr) {
                  return (
                    <View
                      key={`empty-cr-${slotIdx}`}
                      style={[
                        styles.cardRow,
                        slotIdx < 2 ? { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.rowDivider } : null,
                      ]}
                    />
                  );
                }
                const status = classifyForgeStatus(cr);
                const sem = forgeSemanticTokens(resolvedScheme, status.kind);
                const relTime = formatForgeRelativeTime(cr.updatedAt);
                return (
                  <Pressable
                    key={cr.key.url}
                    accessibilityRole="button"
                    accessibilityLabel={`${cr.title}，${cr.shortRepo} ${cr.prefix}${cr.key.number}，${status.label}`}
                    onPress={() => forge.onOpenDetail(cr.key.url)}
                    style={({ pressed }) => [
                      styles.cardRow,
                      slotIdx < 2 ? { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.rowDivider } : null,
                      pressed ? { backgroundColor: t.pressRow } : null,
                    ]}
                  >
                    <SemanticGlowingDot kind={status.kind} />
                    <View style={styles.rowCenter}>
                      <Text numberOfLines={1} style={text(fonts.small, { color: t.text, weight: "500" })}>
                        {cr.title}
                      </Text>
                      <View style={styles.rowSub}>
                        <MonoPlatformIcon forge={cr.key.forge} size={12.5} color={t.textSecondary} />
                        <Text
                          numberOfLines={1}
                          style={text(fonts.tiny, { mono: true, color: t.textSecondary, flexShrink: 1 })}
                        >
                          {`${cr.shortRepo} ${cr.prefix}${cr.key.number}`}
                        </Text>
                        <Text style={text(fonts.tiny, { color: t.textTertiary })}>·</Text>
                        <Text numberOfLines={1} style={text(fonts.tiny, { color: sem.text, weight: "500" })}>
                          {status.label}
                        </Text>
                      </View>
                    </View>
                    <Text
                      numberOfLines={1}
                      style={text(fonts.tiny, { color: t.textTertiary, fontVariant: ["tabular-nums"], marginLeft: 4 })}
                    >
                      {relTime}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}
        </MicroGlowCard>

        {/* Frameless 32px bottom bar: pixel-identical mirror of Left Slide */}
        <View style={styles.bottomBar}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`待合入 ${unknown ? "待核实" : counts.mergeable}`}
            disabled={unknown}
            onPress={() => forge.onOpenList("mergeable")}
            style={({ pressed }) => [
              styles.bottomSegment,
              { opacity: unknown ? 0.55 : 1 },
              pressed && !unknown ? { backgroundColor: t.pressFoot } : null,
            ]}
          >
            <GitPrIcon size={13.5} color={t.greenText} />
            <Text style={text(fonts.tiny + 0.5, { color: t.textSecondary })}>待合入</Text>
            <Text style={text(fonts.tiny + 0.5, { color: t.text, weight: "600", fontVariant: ["tabular-nums"] })}>
              {unknown ? "—" : String(counts.mergeable)}
            </Text>
          </Pressable>
          <View style={[styles.vDivider, { backgroundColor: t.vDivider }]} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`我发起的 ${unknown ? "待核实" : counts.authored}`}
            disabled={unknown}
            onPress={() => forge.onOpenList("authored")}
            style={({ pressed }) => [
              styles.bottomSegment,
              { opacity: unknown ? 0.55 : 1 },
              pressed && !unknown ? { backgroundColor: t.pressFoot } : null,
            ]}
          >
            <FileIcon size={13.5} color={t.textSecondary} />
            <Text style={text(fonts.tiny + 0.5, { color: t.textSecondary })}>我发起的</Text>
            <Text style={text(fonts.tiny + 0.5, { color: t.text, weight: "600", fontVariant: ["tabular-nums"] })}>
              {unknown ? "—" : String(counts.authored)}
            </Text>
          </Pressable>
          <View style={[styles.vDivider, { backgroundColor: t.vDivider }]} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`与我有关 ${unknown ? "待核实" : counts.involved}`}
            disabled={unknown}
            onPress={() => forge.onOpenList("involved")}
            style={({ pressed }) => [
              styles.bottomSegment,
              { opacity: unknown ? 0.55 : 1 },
              pressed && !unknown ? { backgroundColor: t.pressFoot } : null,
            ]}
          >
            <ClockMicroIcon size={13.5} color={t.textSecondary} />
            <Text style={text(fonts.tiny + 0.5, { color: t.textSecondary })}>与我有关</Text>
            <Text style={text(fonts.tiny + 0.5, { color: t.text, weight: "600", fontVariant: ["tabular-nums"] })}>
              {unknown ? "—" : String(counts.involved)}
            </Text>
          </Pressable>
        </View>
      </View>
    );
  };

  return (
    <View
      onLayout={(event) => {
        const next = Math.round(event.nativeEvent.layout.width);
        if (next > 0 && Math.abs(next - pagerWidth) > 1) setPagerWidth(next);
      }}
      style={{ backgroundColor: t.pageBg, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.hairline }}
    >
      {/* Independent Pending Approvals Section (above carousel, NO yellow TaskNotice box) */}
      {pendingItems.length > 0 ? (
        <View style={{ paddingHorizontal: sidePad, paddingTop: 4, paddingBottom: 2 }}>
          {visiblePending.map((item, idx) => {
            const isHostDoc = item.todoKind === "approval" && item.origin.kind === "host";
            const isQuestion = item.todoKind === "question";
            const tileBg = isHostDoc ? t.amberBg : t.brandSoft;
            const iconColor = isHostDoc ? t.amberText : t.brand;
            const opening = openingKey === item.key;
            const sub = [item.source, item.step || item.state].filter(Boolean).join(" · ");
            return (
              <Pressable
                key={item.key}
                accessibilityRole="button"
                accessibilityLabel={`${item.title}，${sub}`}
                accessibilityState={{ busy: opening, disabled: opening }}
                disabled={opening}
                onPress={() => onOpenItem(item)}
                style={({ pressed }) => [
                  styles.approvalRow,
                  idx < visiblePending.length - 1 ? { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.rowDivider } : null,
                  pressed ? { backgroundColor: t.pressRow } : null,
                ]}
              >
                <View style={[styles.approvalTile28, { backgroundColor: tileBg }]}>
                  {isHostDoc
                    ? <FileIcon size={15} color={iconColor} />
                    : isQuestion
                      ? <QuestionCircleIcon size={15} color={iconColor} />
                      : <MailIcon size={15} color={iconColor} />}
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={text(fonts.body - 1, { color: t.text, weight: "600" })}>
                    {item.title}
                  </Text>
                  <Text numberOfLines={1} style={text(fonts.tiny, { color: t.textSecondary, marginTop: 2 })}>
                    {sub}
                  </Text>
                </View>
                <ChevronRightIcon size={13} color={t.textTertiary} />
              </Pressable>
            );
          })}

          {pendingItems.length > 1 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={allPending ? "收起审批" : `再看 ${pendingItems.length - 1} 项待办`}
              accessibilityState={{ expanded: allPending }}
              onPress={() => setAllPending((v) => !v)}
              style={({ pressed }) => [styles.approvalToggle, { opacity: pressed ? 0.65 : 1 }]}
            >
              <Text style={text(fonts.tiny, { color: t.amberText, weight: "500" })}>
                {allPending ? "收起审批" : `再看 ${pendingItems.length - 1} 项待办`}
              </Text>
              <View style={{ transform: [{ rotate: allPending ? "180deg" : "0deg" }] }}>
                <ChevronDownIcon size={11} color={t.amberText} />
              </View>
            </Pressable>
          ) : null}

          <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: t.hairline, marginTop: 2, marginBottom: 6 }} />
        </View>
      ) : null}

      {/* Middle Swipeable Dual-Card Area */}
      {showForgeSlide ? (
        <View>
          <ScrollView
            ref={pagerRef}
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            scrollEventThrottle={16}
            onMomentumScrollEnd={(event) => {
              const x = event.nativeEvent.contentOffset.x;
              const next: 0 | 1 = x >= slideWidth * 0.5 ? 1 : 0;
              if (next !== activeSlide) setActiveSlide(next);
            }}
          >
            {renderRunningSlide()}
            {renderForgeSlide()}
          </ScrollView>

          {/* Minimal Bottom Carousel Dots */}
          <View style={styles.dotsRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="正在执行看板"
              accessibilityState={{ selected: activeSlide === 0 }}
              onPress={() => jumpToSlide(0)}
              hitSlop={8}
              style={styles.dotHit}
            >
              <View style={[styles.dotPill, { width: activeSlide === 0 ? 16 : 6, backgroundColor: activeSlide === 0 ? t.brand : t.vDivider }]} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="代码评审看板"
              accessibilityState={{ selected: activeSlide === 1 }}
              onPress={() => jumpToSlide(1)}
              hitSlop={8}
              style={styles.dotHit}
            >
              <View style={[styles.dotPill, { width: activeSlide === 1 ? 16 : 6, backgroundColor: activeSlide === 1 ? t.brand : t.vDivider }]} />
            </Pressable>
          </View>
        </View>
      ) : (
        <View style={{ paddingBottom: 12 }}>
          {renderRunningSlide()}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  approvalRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    paddingVertical: 8,
  },
  approvalTile28: {
    width: 28,
    height: 28,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  approvalToggle: {
    height: 30,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
  },
  cardHeader: {
    minHeight: 38,
    flexDirection: "row",
    alignItems: "center",
  },
  cardHeaderLeft: {
    flex: 1,
    flexDirection: "row",
    alignItems: "baseline",
    gap: 7,
  },
  refreshIconBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 2,
  },
  headerActionBtn: {
    height: 36,
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  cardRow: {
    flex: 1,
    height: 58,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
  },
  rowCenter: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  rowSub: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    minWidth: 0,
  },
  cardEmpty: {
    flex: 1,
    paddingHorizontal: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  retryChip: {
    marginTop: 8,
    height: 30,
    paddingHorizontal: 13,
    borderRadius: 9,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  bottomBar: {
    height: 32,
    marginTop: 10,
    flexDirection: "row",
    alignItems: "center",
  },
  bottomSegment: {
    flex: 1,
    height: 32,
    borderRadius: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  vDivider: {
    width: 1,
    height: 12,
    flexShrink: 0,
  },
  dotsRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingTop: 6,
    paddingBottom: 12,
  },
  dotHit: {
    padding: 3,
  },
  dotPill: {
    height: 5,
    borderRadius: 3,
  },
});
