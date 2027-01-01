/**
 * CET-086 Layer 2 · Code Review Full-Bleed Minimal Stream (Linear Style).
 *
 * - Top bar: ‹ 工作台 | 代码评审 | collapsible 🔍 search (keywords + paste PR/MR URL) | ↻ refresh
 * - Primary underline tabs: 全部 / 待合入 / 我发起的 / 与我有关 (+ tabular counts)
 * - Single-row light filter strip: 可合入 / CI 失败 | GitHub / GitLab
 * - Full-bleed 1px hairline 3-line stream (Decision / Location / Signal + right monospace +add -del)
 */
import { type ComponentRef, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { ForgeChangeRequestSummary, ForgeListFilter } from "@dsh-mobile/protocol";
import {
  classifyForgeStatus,
  filterForgeItems,
  formatForgeApprovals,
  formatForgeRelativeTime,
  isForgeUrlQuery,
  type ForgeQuickPlatformFilter,
  type ForgeQuickStatusFilter,
} from "../store/forge-review.ts";
import type { PlatformBusinessStore } from "../store/platform-business.ts";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { forgeSemanticTokens, forgeTheme } from "../ui/codex/forge-theme.ts";
import { CiMicroBadgeIcon, MonoPlatformIcon, SemanticGlowingDot } from "../ui/codex/ForgeIcons.tsx";
import { ChatBubbleIcon, CheckIcon, ChevronLeftIcon, CloseIcon, RefreshIcon, SearchIcon } from "../ui/codex/icons.tsx";
import { ActionButton, text } from "../ui/codex/Primitives.tsx";
import { useCodexFonts } from "../ui/codex/tokens.ts";
import { screenEdges, useScreenInsets } from "../ui/hooks/useScreenInsets.ts";

const TABS: readonly { key: ForgeListFilter; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "mergeable", label: "待合入" },
  { key: "authored", label: "我发起的" },
  { key: "involved", label: "与我有关" },
];

export function ForgeListScreen({
  business,
  initialTab = "all",
  onBack,
  onOpenDetail,
}: {
  business: PlatformBusinessStore;
  initialTab?: ForgeListFilter;
  onBack: () => void;
  onOpenDetail: (url: string) => void;
}) {
  const { resolvedScheme } = useTheme();
  const t = forgeTheme(resolvedScheme);
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const forgeState = useSyncExternalStore(business.forgeReview.subscribe, business.forgeReview.getSnapshot);

  const [tab, setTab] = useState<ForgeListFilter>(initialTab);
  const [quickStatus, setQuickStatus] = useState<ForgeQuickStatusFilter>(null);
  const [quickPlatform, setQuickPlatform] = useState<ForgeQuickPlatformFilter>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    business.forgeReview.ensureLoaded();
  }, [business]);

  const filtered = useMemo(
    () => filterForgeItems(forgeState.items, { tab, quickStatus, quickPlatform, query }),
    [forgeState.items, query, quickPlatform, quickStatus, tab],
  );

  const refreshing = forgeState.loadState === "loading" || forgeState.loadState === "refreshing";
  const urlDetected = isForgeUrlQuery(query);

  const handleSubmitQuery = () => {
    const trimmed = query.trim();
    if (isForgeUrlQuery(trimmed)) {
      setQuery("");
      setSearchOpen(false);
      onOpenDetail(trimmed);
    }
  };

  const renderPill = (label: string, active: boolean, onPress: () => void) => (
    <Pressable
      key={label}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.filterPill,
        {
          borderColor: active ? t.brandBorder : t.pillBorder,
          backgroundColor: active ? t.brandSoft : t.pillBg,
          opacity: pressed ? 0.72 : 1,
        },
      ]}
    >
      <Text style={text(fonts.tiny, { color: active ? t.brand : t.textSecondary, weight: "500" })}>
        {label}
      </Text>
    </Pressable>
  );

  const renderRow = ({ item: cr }: { item: ForgeChangeRequestSummary }) => {
    const status = classifyForgeStatus(cr);
    const sem = forgeSemanticTokens(resolvedScheme, status.kind);
    const relTime = formatForgeRelativeTime(cr.updatedAt);
    const approvals = formatForgeApprovals(cr);
    const branchText = cr.headBranch && cr.baseBranch ? `${cr.headBranch} → ${cr.baseBranch}` : null;

    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${cr.title}，${cr.shortRepo} ${cr.prefix}${cr.key.number}，${status.label}`}
        onPress={() => onOpenDetail(cr.key.url)}
        style={({ pressed }) => [
          styles.row,
          { borderBottomColor: t.hairline },
          pressed ? { backgroundColor: t.pressRow } : null,
        ]}
      >
        {/* Line 1 (Decision Layer): 8px glowing dot + full title (max 2 lines) + relative time */}
        <View style={styles.line1}>
          <View style={{ paddingTop: 3 }}>
            <SemanticGlowingDot kind={status.kind} />
          </View>
          <Text numberOfLines={2} style={text(fonts.body - 0.5, { color: t.text, weight: "600", flex: 1, lineHeight: 20 })}>
            {cr.title}
          </Text>
          <Text style={text(fonts.tiny, { color: t.textTertiary, fontVariant: ["tabular-nums"], paddingTop: 2 })}>
            {relTime}
          </Text>
        </View>

        {/* Line 2 (Location Layer): platform icon + repo #id · branch · author */}
        <View style={styles.line2}>
          <MonoPlatformIcon forge={cr.key.forge} size={12.5} color={t.textSecondary} />
          <Text style={text(fonts.tiny, { mono: true, color: t.textSecondary, fontVariant: ["tabular-nums"] })}>
            {`${cr.shortRepo} ${cr.prefix}${cr.key.number}`}
          </Text>
          {branchText ? (
            <>
              <Text style={text(fonts.tiny, { color: t.textTertiary })}>·</Text>
              <Text numberOfLines={1} style={text(fonts.tiny, { mono: true, color: t.textSecondary, flexShrink: 1 })}>
                {branchText}
              </Text>
            </>
          ) : null}
          {cr.author ? (
            <>
              <Text style={text(fonts.tiny, { color: t.textTertiary })}>·</Text>
              <Text numberOfLines={1} style={text(fonts.tiny, { color: t.textSecondary })}>
                {cr.author}
              </Text>
            </>
          ) : null}
        </View>

        {/* Line 3 (Signal Layer): single semantic badge + CI + approvals + comments | right +add -del */}
        <View style={styles.line3}>
          <View style={[styles.statusBadge, { backgroundColor: sem.bg, borderColor: sem.border }]}>
            <Text style={text(fonts.micro, { color: sem.text, weight: "600" })}>{status.label}</Text>
          </View>
          <CiMicroBadgeIcon ci={status.ci} size={13} />
          <View style={styles.signalItem}>
            <CheckIcon size={12} color={t.textSecondary} />
            <Text style={text(fonts.tiny, { color: t.textSecondary, fontVariant: ["tabular-nums"] })}>
              {approvals}
            </Text>
          </View>
          {cr.commentsCount !== undefined || cr.unresolvedThreads !== undefined ? (
            <View style={styles.signalItem}>
              <ChatBubbleIcon size={12} color={t.textSecondary} />
              <Text style={text(fonts.tiny, { color: t.textSecondary, fontVariant: ["tabular-nums"] })}>
                {String(cr.commentsCount ?? cr.unresolvedThreads ?? 0)}
              </Text>
            </View>
          ) : null}
          {cr.additions !== undefined || cr.deletions !== undefined ? (
            <View style={styles.diffStats}>
              <Text style={text(fonts.tiny, { mono: true, color: t.greenText, weight: "500", fontVariant: ["tabular-nums"] })}>
                {`+${cr.additions ?? 0}`}
              </Text>
              <Text style={text(fonts.tiny, { mono: true, color: t.redText, weight: "500", fontVariant: ["tabular-nums"], marginLeft: 4 })}>
                {`-${cr.deletions ?? 0}`}
              </Text>
            </View>
          ) : null}
        </View>
      </Pressable>
    );
  };

  return (
    <View style={{ flex: 1, backgroundColor: t.pageBg, ...screenEdges(insets) }}>
      {/* Top Bar */}
      <View style={styles.topBar}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="返回工作台"
          onPress={onBack}
          style={({ pressed }) => [styles.backBtn, { opacity: pressed ? 0.65 : 1 }]}
        >
          <ChevronLeftIcon size={18} color={t.text} />
          <Text style={text(fonts.body - 1, { color: t.text, weight: "500" })}>工作台</Text>
        </Pressable>
        <Text accessibilityRole="header" style={text(fonts.title - 0.5, { color: t.text, weight: "700", flex: 1, textAlign: "center", paddingRight: 10 })}>
          代码评审
        </Text>
        <View style={styles.topActions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={searchOpen ? "收起搜索" : "搜索代码评审"}
            accessibilityState={{ expanded: searchOpen }}
            onPress={() => {
              setSearchOpen((prev) => {
                const next = !prev;
                if (next) setTimeout(() => inputRef.current?.focus(), 40);
                return next;
              });
            }}
            style={[styles.iconBtn, searchOpen ? { backgroundColor: t.brandSoft } : null]}
          >
            <SearchIcon size={17} color={searchOpen ? t.brand : t.text} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="刷新代码评审"
            disabled={refreshing}
            onPress={() => { void business.forgeReview.refresh(); }}
            style={({ pressed }) => [styles.iconBtn, { opacity: pressed || refreshing ? 0.55 : 1 }]}
          >
            <RefreshIcon size={16} color={t.text} />
          </Pressable>
        </View>
      </View>

      {/* Collapsible Search Bar */}
      {searchOpen ? (
        <View style={styles.searchWrap}>
          <View style={[styles.searchField, { backgroundColor: t.softSurface, borderColor: t.hairline }]}>
            <SearchIcon size={15} color={t.textTertiary} />
            <TextInput
              ref={inputRef}
              accessibilityLabel="搜索标题、仓库、编号、分支、作者或粘贴链接"
              value={query}
              onChangeText={setQuery}
              placeholder="搜标题、仓库、#编号、分支、作者或粘贴链接"
              placeholderTextColor={t.textTertiary}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType={urlDetected ? "go" : "search"}
              onSubmitEditing={handleSubmitQuery}
              style={[text(fonts.small, { color: t.text }), { flex: 1, paddingVertical: 6 }]}
            />
            {query ? (
              <Pressable accessibilityRole="button" accessibilityLabel="清空搜索" onPress={() => setQuery("")} style={{ padding: 4 }}>
                <CloseIcon size={14} color={t.textTertiary} />
              </Pressable>
            ) : null}
          </View>
          {urlDetected ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="打开粘贴的 PR 或 MR 链接"
              onPress={handleSubmitQuery}
              style={[styles.openUrlBanner, { backgroundColor: t.brandSoft, borderColor: t.brandBorder }]}
            >
              <Text style={text(fonts.tiny, { color: t.brand, weight: "600" })}>按粘贴的链接直接打开 PR / MR 详情 →</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {/* Primary Underline Tabs */}
      <View style={[styles.tabsRow, { borderBottomColor: t.hairline }]}>
        {TABS.map(({ key, label }) => {
          const active = tab === key;
          const count = forgeState.counts[key];
          return (
            <Pressable
              key={key}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              onPress={() => setTab(key)}
              style={[styles.tabBtn, { borderBottomColor: active ? t.brand : "transparent" }]}
            >
              <Text numberOfLines={1} style={text(fonts.small + 0.5, { color: active ? t.text : t.textSecondary, weight: active ? "600" : "500" })}>
                {label}
              </Text>
              <Text style={text(fonts.micro + 0.5, { color: active ? t.brand : t.textTertiary, weight: "600", fontVariant: ["tabular-nums"] })}>
                {String(count)}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {/* Secondary Ultra-Light Horizontal Filter Strip */}
      <View style={{ backgroundColor: t.filterStripBg, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.hairline }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterStrip}>
          {renderPill("可合入", quickStatus === "mergeable", () => setQuickStatus((prev) => (prev === "mergeable" ? null : "mergeable")))}
          {renderPill("CI 失败", quickStatus === "failed", () => setQuickStatus((prev) => (prev === "failed" ? null : "failed")))}
          <View style={[styles.stripDivider, { backgroundColor: t.vDivider }]} />
          {renderPill("GitHub", quickPlatform === "github", () => setQuickPlatform((prev) => (prev === "github" ? null : "github")))}
          {renderPill("GitLab", quickPlatform === "gitlab", () => setQuickPlatform((prev) => (prev === "gitlab" ? null : "gitlab")))}
        </ScrollView>
      </View>

      {/* Full-Bleed Minimal Stream */}
      {!forgeState.eligible ? (
        <View style={styles.emptyWrap}>
          <Text style={text(fonts.small, { color: t.textSecondary, textAlign: "center" })}>
            当前电脑未开启代码评审或当前为共享连接
          </Text>
        </View>
      ) : (
        <FlatList<ForgeChangeRequestSummary>
          data={filtered}
          keyExtractor={(item) => item.key.url}
          renderItem={renderRow}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingBottom: 32 + insets.bottom }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => { void business.forgeReview.refresh(); }}
              colors={[t.brand]}
              tintColor={t.brand}
            />
          }
          ListEmptyComponent={
            <View style={styles.emptyWrap}>
              <Text style={text(fonts.small, { color: t.textSecondary, textAlign: "center" })}>
                {forgeState.loadState === "loading"
                  ? "正在同步 GitHub 与 GitLab 变更请求…"
                  : forgeState.loadState === "error"
                    ? forgeState.error || "暂时无法拉取代码评审"
                    : "当前筛选下暂无代码评审"}
              </Text>
              {forgeState.loadState === "error" ? (
                <ActionButton label="重新加载" size="sm" onPress={() => { void business.forgeReview.refresh(); }} />
              ) : null}
            </View>
          }
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  topBar: {
    height: 50,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
  },
  backBtn: {
    height: 38,
    paddingHorizontal: 6,
    borderRadius: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  topActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  searchWrap: {
    paddingHorizontal: 16,
    paddingBottom: 10,
    gap: 6,
  },
  searchField: {
    height: 36,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 11,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  openUrlBanner: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 9,
    borderWidth: 1,
  },
  tabsRow: {
    flexDirection: "row",
    paddingHorizontal: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  tabBtn: {
    flex: 1,
    height: 40,
    borderBottomWidth: 2,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
  },
  filterStrip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  filterPill: {
    height: 26,
    paddingHorizontal: 10,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  stripDivider: {
    width: 1,
    height: 14,
    marginHorizontal: 2,
  },
  row: {
    paddingHorizontal: 16,
    paddingVertical: 13,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 6,
  },
  line1: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  },
  line2: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingLeft: 24,
  },
  line3: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    paddingLeft: 24,
    marginTop: 1,
  },
  statusBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
  },
  signalItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
  },
  diffStats: {
    marginLeft: "auto",
    flexDirection: "row",
    alignItems: "center",
  },
  emptyWrap: {
    paddingHorizontal: 20,
    paddingVertical: 52,
    alignItems: "center",
    gap: 12,
  },
});
