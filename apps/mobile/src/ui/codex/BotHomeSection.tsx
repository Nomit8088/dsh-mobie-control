import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { AppBotDirectoryItem, BotCapabilityPack, BotPersonalItem } from "@dsh-mobile/protocol";
import { canCreatePersonalBot, type BotStoreSnapshot } from "../../store/bot-store.ts";
import { BotAvatar } from "./BotAvatar.tsx";
import { personalBotError, personalBotStateLabel } from "./personal-bot-view.ts";
import type { CachedBotSummary } from "../../store/bot-cache.ts";
import { ActionButton, Badge, Card, Hint, text } from "./Primitives.tsx";
import { ChevronRightIcon, DotIcon, PlusIcon, RefreshIcon, SparkIcon } from "./icons.tsx";
import { failureLabel } from "./platform-account-view.ts";
import { metrics, useCodexColors, useCodexFonts } from "./tokens.ts";

export interface BotHomeSectionProps {
  snapshot: BotStoreSnapshot | null;
  compact?: boolean;
  onOpenLocalAssistant: () => void;
  onOpenBot: (nodeId: string, botId: string) => void;
  onCreateBot: () => void;
  onRefresh?: () => void;
}

interface DisplayBotRow {
  readonly key: string;
  readonly nodeId: string;
  readonly botId: string;
  readonly displayName: string;
  readonly nodeDisplayName: string;
  readonly description: string;
  readonly packs: readonly BotCapabilityPack[];
  readonly avatar: string | null;
  readonly personalState?: BotPersonalItem["state"];
  readonly status: "online" | "offline" | "unknown" | "cached";
  readonly hasCache: boolean;
}

function capabilityTags(packs: readonly BotCapabilityPack[]): string[] {
  const tags: string[] = [];
  if (packs.includes("search")) tags.push("检索");
  if (packs.includes("browser")) tags.push("浏览");
  if (packs.includes("media-openfilm")) tags.push("创作");
  return tags;
}

function mergeDisplayBots(
  live: readonly AppBotDirectoryItem[],
  cached: readonly CachedBotSummary[],
): DisplayBotRow[] {
  const cacheSet = new Set(cached.map(item => `${item.nodeId}:${item.botId}`));
  if (live.length > 0) {
    return live.map(item => {
      const key = `${item.nodeId}:${item.bot.botId}`;
      return {
        key,
        nodeId: item.nodeId,
        botId: item.bot.botId,
        displayName: item.bot.displayName,
        avatar: item.bot.avatar,
        nodeDisplayName: item.nodeDisplayName,
        description: item.bot.description ?? "",
        packs: item.bot.capabilityPacks,
        status: item.presence,
        hasCache: cacheSet.has(key),
      };
    });
  }
  return cached.map(bot => ({
    key: `${bot.nodeId}:${bot.botId}`,
    nodeId: bot.nodeId,
    botId: bot.botId,
    displayName: bot.displayName,
    avatar: bot.avatar,
    nodeDisplayName: bot.nodeDisplayName,
    description: bot.description,
    packs: bot.capabilityPacks,
    status: "cached",
    hasCache: true,
  }));
}

function statusMeta(
  row: DisplayBotRow,
  colors: ReturnType<typeof useCodexColors>,
): { label: string; dotColor: string; tone: "online" | "warn" | "muted" } {
  if (row.personalState && row.personalState !== "ready") {
    const failed = row.personalState === "failed";
    return { label: personalBotStateLabel[row.personalState], dotColor: failed ? colors.warn : colors.textTertiary, tone: failed ? "warn" : "muted" };
  }
  if (row.status === "online") {
    return { label: "在线", dotColor: colors.online, tone: "online" };
  }
  if (row.status === "offline") {
    return {
      label: row.hasCache ? "节点离线 · 可看缓存" : "节点离线",
      dotColor: colors.warn,
      tone: "warn",
    };
  }
  if (row.status === "cached") {
    return { label: "离线缓存 · 只读", dotColor: colors.textTertiary, tone: "muted" };
  }
  return {
    label: row.hasCache ? "状态未知 · 有缓存" : "状态未知",
    dotColor: colors.textTertiary,
    tone: "muted",
  };
}

export function BotHomeSection({
  snapshot,
  compact = false,
  onOpenLocalAssistant,
  onOpenBot,
  onCreateBot,
  onRefresh,
}: BotHomeSectionProps) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const status = snapshot?.directoryStatus ?? "idle";
  const personal = snapshot?.personal;
  const refreshing = snapshot?.refreshingDirectory === true || personal?.refreshing === true;
  const unsupported = status === "unsupported";
  const keysetUpgrade = status === "keyset-upgrade-required";
  const managed = unsupported ? [] : mergeDisplayBots(snapshot?.bots ?? [], snapshot?.cachedBots ?? []);
  const personalBots = personal?.directory?.bots ?? [];
  const managedByKey = new Map(managed.map(row => [row.key, row]));
  const rows = personalBots.flatMap((item): DisplayBotRow[] => {
    const key = `${item.nodeId}:${item.botId}`;
    const match = managedByKey.get(key);
    managedByKey.delete(key);
    if (item.state === "deleted") return [];
    return [{ key, nodeId: item.nodeId, botId: item.botId, displayName: item.displayName, avatar: item.avatar,
      nodeDisplayName: "个人 Bot", description: "", packs: match?.packs ?? [], status: match?.status ?? "unknown",
      hasCache: match?.hasCache ?? false, personalState: item.state }];
  }).concat([...managedByKey.values()]);
  const createLabel = personal?.createIntent ? "继续创建" : personal && canCreatePersonalBot(personal) && !keysetUpgrade ? "创建 Bot" : null;
  const createAction = createLabel && <Pressable accessibilityRole="button" accessibilityLabel={createLabel} onPress={onCreateBot}
    style={({ pressed }) => [styles.createButton, { backgroundColor: pressed ? colors.bgPill : colors.bgElevated, borderColor: colors.border }]}>
    <PlusIcon size={15} color={colors.text} />
    <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>{createLabel}</Text>
  </Pressable>;
  const emptyTitle = createLabel === "创建 Bot" ? "还没有个人 Bot" : "暂无已授权的远端 Bot";
  const emptyDetail = createLabel === "创建 Bot" ? "创建后可在这里打开你的个人 Bot。"
    : personal?.directory?.creation && !personal.directory.creation.available ? "当前没有可用的个人 Bot 名额。"
      : unsupported ? "当前服务支持使用本机助手。" : "请联系平台管理员为你分配远端 Bot 权限，或先使用上方的本机助手。";
  const showEmpty = rows.length === 0 && !createLabel?.startsWith("继续") && !personal?.error && !keysetUpgrade
    && (status === "ready" || unsupported) && !personal?.refreshing;
  const personalNotice = personal?.journalError ? "暂时无法读取本机的个人 Bot 创建记录。"
    : personal?.error ? personalBotError(personal.error) : null;
  const errorText =
    status === "error" && snapshot?.directoryError
      ? failureLabel(snapshot.directoryError, "读取 Bot 目录")
      : null;

  if (compact) {
    return (
      <View style={[styles.compactWrap, { borderBottomColor: colors.hairline }]}>
        <View style={styles.sectionHeaderRow}>
          <Text accessibilityRole="header" style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>
            Bots
          </Text>
          <View style={styles.headerRight}>
            {createAction}
            {refreshing && <ActivityIndicator size="small" color={colors.textSecondary} />}
            {(!unsupported || personalNotice) && onRefresh && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="刷新 Bot 列表"
                disabled={refreshing}
                onPress={onRefresh}
                style={({ pressed }) => [
                  styles.smallIconBtn,
                  { backgroundColor: pressed ? colors.bgRow : "transparent", opacity: refreshing ? 0.45 : 1 },
                ]}
              >
                <RefreshIcon size={14} color={colors.textSecondary} />
              </Pressable>
            )}
          </View>
        </View>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.compactRow}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="本机助手，手机本地技能与对话"
            onPress={onOpenLocalAssistant}
            style={({ pressed }) => [
              styles.compactCard,
              {
                backgroundColor: pressed ? colors.bgRow : colors.bgPillIdle,
                borderColor: colors.border,
              },
            ]}
          >
            <View style={[styles.compactAvatar, { backgroundColor: colors.accentSoft, borderColor: colors.border }]}>
              <SparkIcon size={15} color={colors.accent} />
            </View>
            <View style={styles.compactBody}>
              <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "600" })}>
                本机助手
              </Text>
              <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textSecondary })}>
                手机本地
              </Text>
            </View>
          </Pressable>
          {rows.map(row => {
            const meta = statusMeta(row, colors);
            return (
              <Pressable
                key={row.key}
                accessibilityRole="button"
                accessibilityLabel={`${row.displayName}，${row.nodeDisplayName}，${meta.label}`}
                onPress={() => onOpenBot(row.nodeId, row.botId)}
                style={({ pressed }) => [
                  styles.compactCard,
                  {
                    backgroundColor: pressed ? colors.bgRow : colors.bgPillIdle,
                    borderColor: colors.border,
                  },
                ]}
              >
                <BotAvatar avatar={row.avatar} name={row.displayName} size={32} />
                <View style={styles.compactBody}>
                  <View style={styles.compactTitleLine}>
                    <DotIcon size={6} color={meta.dotColor} />
                    <Text numberOfLines={1} style={text(fonts.small, { color: colors.text, weight: "600", flexShrink: 1 })}>
                      {row.displayName}
                    </Text>
                  </View>
                  <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textSecondary })}>
                    {row.status === "online" ? row.nodeDisplayName : meta.label}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </ScrollView>
        {keysetUpgrade && (
          <Hint style={styles.compactNotice}>当前安装包未启用新版远端 Bot 签名校验，请更新 App。</Hint>
        )}
        {personalNotice && <Hint style={styles.compactNotice} accessibilityLiveRegion="polite">{personalNotice}</Hint>}
        {errorText && rows.length === 0 && <Hint style={styles.compactNotice}>{errorText}</Hint>}
        {showEmpty && <Hint style={styles.compactNotice}>{emptyTitle} · {emptyDetail}</Hint>}
      </View>
    );
  }

  return (
    <View style={styles.fullWrap}>
      <View style={styles.fullHeader}>
        <Text accessibilityRole="header" style={text(fonts.header, { color: colors.text, weight: "600" })}>
          Bots
        </Text>
        <View style={styles.headerRight}>
          {refreshing && <ActivityIndicator size="small" color={colors.textSecondary} />}
          {createAction}
        </View>
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="本机助手，手机本地离线技能与云端对话"
        onPress={onOpenLocalAssistant}
        style={({ pressed }) => [
          styles.botCard,
          {
            backgroundColor: pressed ? colors.bgRow : colors.bgElevated,
            borderColor: colors.border,
          },
        ]}
      >
        <View style={[styles.fullAvatar, { backgroundColor: colors.accentSoft, borderColor: colors.border }]}>
          <SparkIcon size={20} color={colors.accent} />
        </View>
        <View style={styles.cardBody}>
          <View style={styles.cardTitleRow}>
            <Text numberOfLines={1} style={text(fonts.body, { color: colors.text, weight: "600", flex: 1 })}>
              本机助手
            </Text>
            <Badge label="本机" tone="muted" />
          </View>
          <Text numberOfLines={2} style={text(fonts.small, { color: colors.textSecondary })}>
            无需连接电脑，随时调用手机本地技能与对话
          </Text>
        </View>
        <ChevronRightIcon size={12} color={colors.textTertiary} />
      </Pressable>

      {personalNotice && <Card style={{ gap: metrics.space.sm }}>
        <Hint accessibilityLiveRegion="polite">{personalNotice}</Hint>
        {onRefresh && <ActionButton label="刷新个人 Bot" disabled={refreshing} onPress={onRefresh} style={{ minHeight: 44, alignSelf: "flex-start" }} />}
      </Card>}

      {keysetUpgrade && (
        <Card style={{ gap: metrics.space.xs }}>
          <Text style={text(fonts.small, { color: colors.text, weight: "600" })}>远端 Bot 需要新版安装包</Text>
          <Hint>当前服务要求支持新版 Bot 密钥集，请更新 Cetus 安装包后再访问远端 Bot。</Hint>
        </Card>
      )}

      {!unsupported && !keysetUpgrade && status === "loading" && rows.length === 0 && (
        <Card style={styles.loadingCard}>
          <ActivityIndicator size="small" color={colors.textSecondary} />
          <Hint>正在加载已授权的远端 Bot…</Hint>
        </Card>
      )}

      {!unsupported && !keysetUpgrade && errorText && (
        <Card style={{ gap: metrics.space.sm }}>
          <Text style={text(fonts.small, { color: colors.warn, weight: "600" })}>{errorText}</Text>
          {rows.length > 0 && <Hint>当前展示本机加密缓存的 Bot 列表，可点击查看离线历史。</Hint>}
          {onRefresh && (
            <ActionButton
              label={refreshing ? "正在刷新…" : "重新加载"}
              size="sm"
              disabled={refreshing}
              onPress={onRefresh}
              style={{ alignSelf: "flex-start" }}
            />
          )}
        </Card>
      )}

      {rows.map(row => {
        const meta = statusMeta(row, colors);
        const tags = capabilityTags(row.packs);
        return (
          <Pressable
            key={row.key}
            accessibilityRole="button"
            accessibilityLabel={`${row.displayName}，${row.nodeDisplayName}，${meta.label}`}
            onPress={() => onOpenBot(row.nodeId, row.botId)}
            style={({ pressed }) => [
              styles.botCard,
              {
                backgroundColor: pressed ? colors.bgRow : colors.bgElevated,
                borderColor: colors.border,
              },
            ]}
          >
            <BotAvatar avatar={row.avatar} name={row.displayName} />
            <View style={styles.cardBody}>
              <View style={styles.cardTitleRow}>
                <Text numberOfLines={1} style={text(fonts.body, { color: colors.text, weight: "600", flex: 1 })}>
                  {row.displayName}
                </Text>
                <Badge label={meta.label} tone={meta.tone} />
              </View>
              {row.description ? (
                <Text numberOfLines={2} style={text(fonts.small, { color: colors.textSecondary })}>
                  {row.description}
                </Text>
              ) : null}
              <View style={styles.metaRow}>
                <DotIcon size={6} color={meta.dotColor} />
                <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textTertiary, flexShrink: 1 })}>
                  {row.nodeDisplayName}
                </Text>
                {tags.map(tag => (
                  <View
                    key={tag}
                    style={[styles.capChip, { backgroundColor: colors.bgPillIdle, borderColor: colors.hairline }]}
                  >
                    <Text style={text(fonts.micro, { color: colors.textSecondary })}>{tag}</Text>
                  </View>
                ))}
              </View>
            </View>
            <ChevronRightIcon size={12} color={colors.textTertiary} />
          </Pressable>
        );
      })}

      {showEmpty && <Card style={{ gap: metrics.space.xs }}>
        <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>{emptyTitle}</Text>
        <Hint>{emptyDetail}</Hint>
      </Card>}
    </View>
  );
}

const styles = StyleSheet.create({
  compactWrap: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingBottom: metrics.space.sm,
    gap: metrics.space.xs,
  },
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: metrics.space.lg,
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.xs,
  },
  createButton: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.xs,
    paddingHorizontal: metrics.space.md,
    borderWidth: 1,
    borderRadius: 14,
  },
  smallIconBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  compactRow: {
    paddingHorizontal: metrics.space.lg,
    gap: metrics.space.sm,
    alignItems: "center",
  },
  compactCard: {
    minHeight: 54,
    maxWidth: 204,
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
    paddingHorizontal: metrics.space.md,
    paddingVertical: metrics.space.xs,
    borderRadius: metrics.radius.card,
    borderWidth: 1,
  },
  compactAvatar: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  compactBody: {
    flexShrink: 1,
    gap: 2,
  },
  compactTitleLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  compactNotice: {
    paddingHorizontal: metrics.space.lg,
  },
  fullWrap: {
    paddingHorizontal: metrics.space.lg,
    paddingVertical: metrics.space.md,
    gap: metrics.space.md,
  },
  fullHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  loadingCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
  },
  botCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.md,
    padding: metrics.space.md,
    borderRadius: metrics.radius.card,
    borderWidth: 1,
  },
  fullAvatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  cardBody: {
    flex: 1,
    minWidth: 0,
    gap: metrics.space.xs,
  },
  cardTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.sm,
  },
  metaRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: metrics.space.xs,
  },
  capChip: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
  },
});
