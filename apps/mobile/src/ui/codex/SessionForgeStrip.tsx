/**
 * Session-level PR/MR top-bar icon button and management bottom sheet (CET-086 Phase 1).
 *
 * Replaces the redundant top-right timeline icon in PlatformChatScreen without
 * adding any extra banner above the conversation (zero conflict with Timeline
 * and Subagent/Job cards).
 *
 * - Pure frameless line icon (no circle/border) matching existing top-bar icons
 * - Icon color & corner badge synchronize with the highest-priority PR/MR status
 * - 1 bound PR/MR: tap opens PR/MR detail directly
 * - 0 or >=2 bound PR/MRs: tap opens SessionForgeSheet to pick, link, or unlink
 */
import { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import type { ForgeChangeRequestSummary, ForgeSessionBindingItem } from "@dsh-mobile/protocol";
import { classifyForgeStatus, isForgeUrlQuery, pickPrimaryForgeBinding } from "../../store/forge-review.ts";
import { useTheme } from "../../theme/ThemeProvider.tsx";
import { forgeSemanticTokens, forgeTheme } from "./forge-theme.ts";
import { ForgeStatusPrIcon, MonoPlatformIcon, SemanticGlowingDot } from "./ForgeIcons.tsx";
import { CloseIcon } from "./icons.tsx";
import { ActionButton, text } from "./Primitives.tsx";
import { CodexSheet } from "./Sheet.tsx";
import { useCodexFonts } from "./tokens.ts";

export interface SessionForgeTopBarButtonProps {
  readonly bindings: readonly ForgeSessionBindingItem[];
  readonly disabled?: boolean;
  readonly onPress: () => void;
}

export function SessionForgeTopBarButton({
  bindings,
  disabled = false,
  onPress,
}: SessionForgeTopBarButtonProps) {
  const { resolvedScheme } = useTheme();
  const t = forgeTheme(resolvedScheme);
  const count = bindings.length;
  const primary = pickPrimaryForgeBinding(bindings);
  const sem = primary ? forgeSemanticTokens(resolvedScheme, primary.status.kind) : null;
  const iconColor = sem ? sem.text : t.textSecondary;
  const countTextColor = resolvedScheme === "dark" ? "#111318" : "#FFFFFF";

  const label = count === 0
    ? "关联或查看 PR / MR"
    : count === 1 && primary
      ? `查看关联变更请求，${primary.item.shortRepo} ${primary.item.prefix}${primary.item.key.number}，${primary.status.label}`
      : `查看本会话已关联的 ${count} 个变更请求`;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.topBarBtn,
        { opacity: disabled ? 0.42 : pressed ? 0.6 : 1 },
      ]}
    >
      <View style={styles.topBarIconWrap}>
        <ForgeStatusPrIcon kind={primary?.status.kind} size={19} color={iconColor} />
        {count === 1 && sem ? (
          <View
            pointerEvents="none"
            style={[
              styles.cornerDot,
              { backgroundColor: sem.dot, borderColor: t.pageBg },
            ]}
          />
        ) : null}
        {count > 1 && sem ? (
          <View
            pointerEvents="none"
            style={[
              styles.cornerCount,
              { backgroundColor: sem.dot, borderColor: t.pageBg },
            ]}
          >
            <Text style={[styles.cornerCountText, { color: countTextColor }]}>
              {count > 9 ? "9+" : String(count)}
            </Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

export interface SessionForgeSheetProps {
  readonly visible: boolean;
  readonly sessionId: string;
  readonly bindings: readonly ForgeSessionBindingItem[];
  readonly availableItems: readonly ForgeChangeRequestSummary[];
  readonly bottomInset: number;
  readonly busy?: boolean;
  readonly onClose: () => void;
  readonly onOpenDetail: (url: string) => void;
  readonly onLink: (url: string) => Promise<void>;
  readonly onUnlink: (url: string) => Promise<void>;
}

export function SessionForgeSheet({
  visible,
  bindings,
  availableItems,
  bottomInset,
  busy = false,
  onClose,
  onOpenDetail,
  onLink,
  onUnlink,
}: SessionForgeSheetProps) {
  const { resolvedScheme } = useTheme();
  const t = forgeTheme(resolvedScheme);
  const fonts = useCodexFonts();
  const [urlInput, setUrlInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [sheetError, setSheetError] = useState("");

  const linkedUrlSet = useMemo(() => new Set(bindings.map((b) => b.key.url.toLowerCase())), [bindings]);

  const handleLink = async (url: string) => {
    if (submitting || busy) return;
    setSubmitting(true);
    setSheetError("");
    try {
      await onLink(url);
      setUrlInput("");
    } catch (error) {
      setSheetError(error instanceof Error && error.message ? error.message : "关联失败，请核对链接或连接状态");
    } finally {
      setSubmitting(false);
    }
  };

  const handleUnlink = async (url: string) => {
    if (submitting || busy) return;
    setSubmitting(true);
    setSheetError("");
    try {
      await onUnlink(url);
    } catch (error) {
      setSheetError(error instanceof Error && error.message ? error.message : "移除关联失败，请重试");
    } finally {
      setSubmitting(false);
    }
  };

  const title = bindings.length > 0 ? `变更请求 (${bindings.length})` : "关联 PR / MR 到本会话";

  return (
    <CodexSheet
      visible={visible}
      title={title}
      bottomInset={bottomInset}
      onClose={() => {
        if (!submitting) {
          setSheetError("");
          onClose();
        }
      }}
    >
      <View style={styles.sheetBody}>
        {/* Bound PR/MR list */}
        {bindings.length > 0 ? (
          <View style={styles.sectionBlock}>
            <Text style={text(fonts.tiny, { color: t.textSecondary, weight: "600" })}>已关联到本会话</Text>
            {bindings.map((item) => {
              const status = classifyForgeStatus(item);
              const sem = forgeSemanticTokens(resolvedScheme, status.kind);
              const itemTitle = item.title?.trim() || `${item.shortRepo} ${item.prefix}${item.key.number}`;
              return (
                <View
                  key={item.key.url}
                  style={[styles.boundRow, { borderColor: t.hairline, backgroundColor: t.cardBg }]}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${itemTitle}，${item.shortRepo} ${item.prefix}${item.key.number}，${status.label}`}
                    onPress={() => {
                      onClose();
                      onOpenDetail(item.key.url);
                    }}
                    style={({ pressed }) => [styles.boundMain, { opacity: pressed ? 0.68 : 1 }]}
                  >
                    <ForgeStatusPrIcon kind={status.kind} size={17} color={sem.text} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text numberOfLines={1} style={text(fonts.small, { color: t.text, weight: "600" })}>
                        {itemTitle}
                      </Text>
                      <View style={styles.itemMeta}>
                        <MonoPlatformIcon forge={item.key.forge} size={11.5} color={t.textSecondary} />
                        <Text
                          numberOfLines={1}
                          style={text(fonts.micro, { mono: true, color: t.textSecondary, fontVariant: ["tabular-nums"] })}
                        >
                          {`${item.shortRepo} ${item.prefix}${item.key.number}`}
                        </Text>
                        <Text style={text(fonts.micro, { color: t.textTertiary })}>·</Text>
                        <Text style={text(fonts.micro, { color: sem.text, weight: "600" })}>{status.label}</Text>
                      </View>
                    </View>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`移除关联 ${item.shortRepo} ${item.prefix}${item.key.number}`}
                    disabled={submitting || busy}
                    onPress={() => { void handleUnlink(item.key.url); }}
                    style={({ pressed }) => [styles.removeBtn, { opacity: pressed || submitting ? 0.5 : 1 }]}
                  >
                    <Text style={text(fonts.tiny, { color: t.textTertiary })}>移除</Text>
                  </Pressable>
                </View>
              );
            })}
          </View>
        ) : null}

        {/* Link by pasting URL */}
        <View style={styles.sectionBlock}>
          <Text style={text(fonts.tiny, { color: t.textSecondary, weight: "600" })}>
            {bindings.length > 0 ? "关联更多 PR / MR" : "粘贴 PR / MR 链接"}
          </Text>
          <View style={styles.urlRow}>
            <View style={[styles.urlField, { backgroundColor: t.softSurface, borderColor: t.hairline }]}>
              <TextInput
                accessibilityLabel="粘贴 GitHub PR 或 GitLab MR 链接"
                value={urlInput}
                onChangeText={(v) => { setUrlInput(v); setSheetError(""); }}
                placeholder="粘贴 GitHub PR 或 GitLab MR 链接"
                placeholderTextColor={t.textTertiary}
                autoCapitalize="none"
                autoCorrect={false}
                style={[text(fonts.small, { color: t.text }), { flex: 1, paddingVertical: 6 }]}
              />
              {urlInput ? (
                <Pressable accessibilityRole="button" accessibilityLabel="清空链接" onPress={() => setUrlInput("")} style={{ padding: 4 }}>
                  <CloseIcon size={14} color={t.textTertiary} />
                </Pressable>
              ) : null}
            </View>
            <ActionButton
              label={submitting ? "关联中…" : "关联"}
              size="sm"
              variant="primary"
              disabled={submitting || !isForgeUrlQuery(urlInput)}
              onPress={() => { void handleLink(urlInput.trim()); }}
            />
          </View>
          {sheetError ? (
            <Text style={text(fonts.tiny, { color: t.redText })}>{sheetError}</Text>
          ) : null}
        </View>

        {/* Pick from available PR/MRs */}
        {availableItems.length > 0 ? (
          <View style={styles.sectionBlock}>
            <Text style={text(fonts.tiny, { color: t.textSecondary, weight: "600" })}>从当前代码评审列表选择</Text>
            {availableItems.slice(0, 12).map((item) => {
              const already = linkedUrlSet.has(item.key.url.toLowerCase());
              const status = classifyForgeStatus(item);
              return (
                <Pressable
                  key={item.key.url}
                  accessibilityRole="button"
                  accessibilityLabel={`${already ? "已关联" : "关联"} ${item.title}`}
                  disabled={already || submitting}
                  onPress={() => { void handleLink(item.key.url); }}
                  style={({ pressed }) => [
                    styles.pickRow,
                    {
                      borderColor: already ? t.brandBorder : t.hairline,
                      backgroundColor: already ? t.brandSoft : t.cardBg,
                      opacity: submitting ? 0.5 : pressed ? 0.72 : 1,
                    },
                  ]}
                >
                  <SemanticGlowingDot kind={status.kind} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={text(fonts.small, { color: t.text, weight: "500" })}>
                      {item.title}
                    </Text>
                    <View style={styles.itemMeta}>
                      <MonoPlatformIcon forge={item.key.forge} size={11.5} color={t.textSecondary} />
                      <Text numberOfLines={1} style={text(fonts.micro, { mono: true, color: t.textSecondary, fontVariant: ["tabular-nums"] })}>
                        {`${item.shortRepo} ${item.prefix}${item.key.number}`}
                      </Text>
                    </View>
                  </View>
                  <Text style={text(fonts.micro, { color: already ? t.brand : t.textTertiary, weight: "600" })}>
                    {already ? "已关联" : "关联"}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}
      </View>
    </CodexSheet>
  );
}

const styles = StyleSheet.create({
  topBarBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  topBarIconWrap: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
  },
  cornerDot: {
    position: "absolute",
    top: 2,
    right: 1,
    width: 6.5,
    height: 6.5,
    borderRadius: 3.5,
    borderWidth: 1.5,
  },
  cornerCount: {
    position: "absolute",
    top: -1,
    right: -3,
    minWidth: 14,
    height: 14,
    paddingHorizontal: 3,
    borderRadius: 7,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  cornerCountText: {
    fontSize: 9.5,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
    lineHeight: 11,
  },
  sheetBody: {
    paddingHorizontal: 18,
    paddingBottom: 16,
    gap: 14,
  },
  sectionBlock: {
    gap: 8,
  },
  boundRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 11,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  boundMain: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  itemMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    marginTop: 2,
  },
  removeBtn: {
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  urlRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  urlField: {
    flex: 1,
    minHeight: 38,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  pickRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    paddingHorizontal: 11,
    paddingVertical: 9,
    borderRadius: 11,
    borderWidth: StyleSheet.hairlineWidth,
  },
});
