/**
 * CET-086 Layer 3 · PR / MR Detail Screen (Clean DSH Web-aligned layout).
 *
 * - Editorial header: repo + #id + host (non-github.com), title, status badge + author + time + +/- stats, head → base branch pills
 * - Sticky 3-tab bar: 概要 / 变更 N / 对话 N + right circular CI status button (opens bottom Status Sheet)
 * - 概要: clickable status summary row → description → activity timeline
 * - 变更: file summary + 隐藏测试 pill toggle → file list → tapping opens full-screen TurnDiffModal
 * - 对话: linked existing DSH sessions (tap opens original discussion, 移除 unlinks, + 关联已有会话 opens session picker)
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Linking, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import type {
  ForgeChangeRequestDetail,
  ForgeDiffFileEntry,
  ForgeDiffFilesValue,
  TurnDiffFile,
  TurnDiffSummary,
} from "@dsh-mobile/protocol";
import {
  classifyForgeStatus,
  formatForgeDuration,
  formatForgeRelativeTime,
} from "../store/forge-review.ts";
import type { PlatformBusinessStore } from "../store/platform-business.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { copyOrShareText } from "../ui/codex/copy-text.ts";
import { forgeSemanticTokens, forgeTheme } from "../ui/codex/forge-theme.ts";
import {
  CiMicroBadgeIcon,
  ExternalLinkIcon,
  MonoPlatformIcon,
} from "../ui/codex/ForgeIcons.tsx";
import { ChatBubbleIcon, ChevronLeftIcon, ChevronRightIcon, CopyIcon, PlusIcon } from "../ui/codex/icons.tsx";
import { BusyIndicator } from "../ui/codex/Motion.tsx";
import { ActionButton, text } from "../ui/codex/Primitives.tsx";
import { CodexSheet } from "../ui/codex/Sheet.tsx";
import { metrics, useCodexFonts } from "../ui/codex/tokens.ts";
import { TurnDiffModal } from "../ui/codex/TurnDiffModal.tsx";
import { ToastHost } from "../ui/components/ToastHost.tsx";
import { screenEdges, useScreenInsets } from "../ui/hooks/useScreenInsets.ts";

export type ForgeDetailTab = "overview" | "changes" | "chat";

function reviewerLabel(verdict: string | null, requested: boolean): { text: string; tone: "green" | "red" | "amber" | "muted" } {
  if (verdict === "approved") return { text: "已批准", tone: "green" };
  if (verdict === "changes-requested") return { text: "要求修改", tone: "red" };
  if (verdict === "commented") return { text: "已评论", tone: "muted" };
  if (requested) return { text: "待评审", tone: "amber" };
  return { text: "已参与", tone: "muted" };
}

function diffStatusLetter(status: ForgeDiffFileEntry["status"]): string {
  switch (status) {
    case "added": return "A";
    case "deleted": return "D";
    case "renamed": return "R";
    default: return "M";
  }
}

export function ForgeDetailScreen({
  business,
  url,
  returnTo = "home",
  initialTab = "overview",
  onBack,
  onOpenSession,
}: {
  business: PlatformBusinessStore;
  url: string;
  returnTo?: "home" | "forge_list" | "session";
  initialTab?: ForgeDetailTab;
  onBack: () => void;
  onOpenSession: (sessionId: string) => void;
}) {
  const { resolvedScheme } = useTheme();
  const t = forgeTheme(resolvedScheme);
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const showToast = useAppStore((s) => s.showToast);
  const clipboard = useAppStore((s) => s.deps.pluginClipboard);
  const businessState = useSyncExternalStore(business.subscribe, business.getSnapshot);

  const [tab, setTab] = useState<ForgeDetailTab>(initialTab);
  const [detail, setDetail] = useState<ForgeChangeRequestDetail | null>(null);
  const [diffFiles, setDiffFiles] = useState<ForgeDiffFilesValue | null>(null);
  const [loading, setLoading] = useState(true);
  const [diffLoading, setDiffLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusSheetOpen, setStatusSheetOpen] = useState(false);
  const [linkSheetOpen, setLinkSheetOpen] = useState(false);
  const [hideTests, setHideTests] = useState(false);
  const [diffModalIndex, setDiffModalIndex] = useState<number | null>(null);
  const [mutating, setMutating] = useState(false);

  const loadDetail = useCallback(async (refresh = false) => {
    setLoading(true);
    setError(null);
    try {
      const next = await business.getForgeChangeRequestDetail(url, { refresh });
      setDetail(next);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "暂时无法加载变更请求详情");
    } finally {
      setLoading(false);
    }
  }, [business, url]);

  const loadDiffFiles = useCallback(async (headSha?: string) => {
    setDiffLoading(true);
    try {
      const res = await business.listForgeDiffFiles(url, headSha);
      setDiffFiles(res);
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : "暂时无法读取变更文件列表", "warn");
    } finally {
      setDiffLoading(false);
    }
  }, [business, showToast, url]);

  useEffect(() => {
    void loadDetail(false);
  }, [loadDetail]);

  useEffect(() => {
    if (tab === "changes" && !diffFiles && !diffLoading && detail) {
      void loadDiffFiles(detail.headSha);
    }
  }, [detail, diffFiles, diffLoading, loadDiffFiles, tab]);

  const visibleFiles = useMemo(() => {
    const list = diffFiles?.files ?? [];
    return hideTests ? list.filter((f) => !f.isTest) : list;
  }, [diffFiles?.files, hideTests]);

  const turnDiffSummary = useMemo<TurnDiffSummary | null>(() => {
    if (!diffFiles || diffFiles.files.length === 0) return null;
    return {
      files: diffFiles.files,
      total: diffFiles.total,
      added: diffFiles.added,
      deleted: diffFiles.deleted,
      limited: diffFiles.limited,
    };
  }, [diffFiles]);

  const loadPatchForModal = useCallback(async (file: TurnDiffFile, signal: AbortSignal) => {
    const res = await business.readForgeDiffPatch(url, file.path, diffFiles?.headSha ?? detail?.headSha, signal);
    return res.patch;
  }, [business, detail?.headSha, diffFiles?.headSha, url]);

  const handleLinkSession = async (sessionId: string) => {
    if (mutating) return;
    setMutating(true);
    try {
      const res = await business.forgeReview.linkSession(sessionId, detail?.key.url ?? url);
      setDetail((prev) => (prev ? { ...prev, linkedSessions: res.linkedSessions } : prev));
      setLinkSheetOpen(false);
      showToast("已关联已有会话（电脑端同步）", "success");
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : "关联会话失败", "warn");
    } finally {
      setMutating(false);
    }
  };

  const handleUnlinkSession = async (sessionId: string) => {
    if (mutating) return;
    setMutating(true);
    try {
      const res = await business.forgeReview.unlinkSession(sessionId, detail?.key.url ?? url);
      setDetail((prev) => (prev ? { ...prev, linkedSessions: res.linkedSessions } : prev));
      showToast("已移除关联", "info");
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : "移除关联失败", "warn");
    } finally {
      setMutating(false);
    }
  };

  const backLabel = returnTo === "home" ? "工作台" : returnTo === "session" ? "会话" : "代码评审";
  const status = detail ? classifyForgeStatus(detail) : null;
  const sem = status ? forgeSemanticTokens(resolvedScheme, status.kind) : null;
  const passedChecks = detail?.checks.filter((c) => c.state === "success").length ?? 0;
  const approvedCount = detail?.reviewers.filter((r) => r.verdict === "approved").length ?? 0;
  const approvalsLabel = detail ? `${approvedCount}/${Math.max(detail.reviewers.length, detail.reviewDecision === "approved" ? 1 : 0)}` : "0/0";
  const linkedSessionIdSet = useMemo(() => new Set((detail?.linkedSessions ?? []).map((s) => s.sessionId)), [detail?.linkedSessions]);
  const ownerSessions = useMemo(
    () => (businessState.sessions ?? []).filter((s) => !s.archived),
    [businessState.sessions],
  );
  const workspaceTitleMap = useMemo(
    () => new Map((businessState.workspaces ?? []).map((w) => [w.workspaceId, w.title])),
    [businessState.workspaces],
  );

  return (
    <View style={{ flex: 1, backgroundColor: t.pageBg, ...screenEdges(insets) }}>
      {/* Top Bar */}
      <View style={styles.topBar}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`返回${backLabel}`}
          onPress={onBack}
          style={({ pressed }) => [styles.backBtn, { opacity: pressed ? 0.65 : 1 }]}
        >
          <ChevronLeftIcon size={18} color={t.text} />
          <Text style={text(fonts.body - 1, { color: t.text, weight: "500" })}>{backLabel}</Text>
        </Pressable>
        <Text
          numberOfLines={1}
          style={text(fonts.tiny + 0.5, { mono: true, color: t.textSecondary, weight: "600", flex: 1, textAlign: "center", fontVariant: ["tabular-nums"] })}
        >
          {detail ? `${detail.shortRepo} ${detail.prefix}${detail.key.number}` : "代码评审详情"}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="复制链接"
          onPress={() => {
            void copyOrShareText(detail?.key.url ?? url, { clipboard }).then(() => showToast("已复制到剪贴板", "info"));
          }}
          style={styles.iconBtn}
        >
          <CopyIcon size={15} color={t.textSecondary} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="在浏览器打开"
          onPress={() => {
            void Linking.openURL(detail?.key.url ?? url).catch(() => showToast("无法打开外部浏览器", "warn"));
          }}
          style={styles.iconBtn}
        >
          <ExternalLinkIcon size={15} color={t.textSecondary} />
        </Pressable>
      </View>

      {loading && !detail ? (
        <View style={styles.centerState}>
          <BusyIndicator color={t.brand} />
          <Text style={text(fonts.small, { color: t.textSecondary, marginTop: 10 })}>正在加载变更请求详情…</Text>
        </View>
      ) : !detail ? (
        <View style={styles.centerState}>
          <Text style={text(fonts.small, { color: t.textSecondary, textAlign: "center" })}>
            {error || "暂时无法加载变更请求详情"}
          </Text>
          <ActionButton label="重新加载" size="sm" onPress={() => { void loadDetail(true); }} />
        </View>
      ) : (
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ paddingBottom: 36 + insets.bottom }}
          stickyHeaderIndices={[1]}
          refreshControl={
            <RefreshControl
              refreshing={loading}
              onRefresh={() => {
                void loadDetail(true);
                if (tab === "changes") void loadDiffFiles(detail.headSha);
              }}
              colors={[t.brand]}
              tintColor={t.brand}
            />
          }
        >
          {/* Editorial Header */}
          <View style={styles.headerBlock}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <MonoPlatformIcon forge={detail.key.forge} size={13} color={t.textSecondary} />
              <Text style={text(fonts.tiny, { mono: true, color: t.textSecondary, fontVariant: ["tabular-nums"] })}>
                {`${detail.key.repository} ${detail.prefix}${detail.key.number}`}
              </Text>
              {detail.key.host !== "github.com" ? (
                <Text style={text(fonts.tiny, { mono: true, color: t.textTertiary })}>
                  {`· ${detail.key.host}`}
                </Text>
              ) : null}
            </View>

            <Text selectable style={text(fonts.header + 0.5, { color: t.text, weight: "700", lineHeight: 25 })}>
              {detail.title}
            </Text>

            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              {status && sem ? (
                <View style={[styles.statusBadge, { backgroundColor: sem.bg, borderColor: sem.border }]}>
                  <Text style={text(fonts.micro, { color: sem.text, weight: "600" })}>{status.label}</Text>
                </View>
              ) : null}
              {detail.author ? (
                <Text style={text(fonts.tiny, { color: t.text, weight: "600" })}>{detail.author}</Text>
              ) : null}
              <Text style={text(fonts.tiny, { color: t.textSecondary, fontVariant: ["tabular-nums"] })}>
                {`· ${formatForgeRelativeTime(detail.updatedAt)}`}
              </Text>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Text style={text(fonts.micro + 0.5, { mono: true, color: t.greenText, fontVariant: ["tabular-nums"] })}>
                  {`+${detail.additions}`}
                </Text>
                <Text style={text(fonts.micro + 0.5, { mono: true, color: t.redText, fontVariant: ["tabular-nums"] })}>
                  {`-${detail.deletions}`}
                </Text>
              </View>
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <View style={[styles.branchPill, { backgroundColor: t.softSurface }]}>
                <Text numberOfLines={1} style={text(fonts.micro, { mono: true, color: t.text })}>
                  {detail.headBranch || "head"}
                </Text>
              </View>
              <Text style={text(fonts.tiny, { color: t.textTertiary })}>→</Text>
              <View style={[styles.branchPill, { backgroundColor: t.softSurface }]}>
                <Text numberOfLines={1} style={text(fonts.micro, { mono: true, color: t.text })}>
                  {detail.baseBranch || "base"}
                </Text>
              </View>
            </View>
          </View>

          {/* Sticky 3-Tab Bar + Status Ring Button */}
          <View style={[styles.tabBar, { backgroundColor: t.pageBg, borderTopColor: t.hairline, borderBottomColor: t.hairline }]}>
            <View style={{ flex: 1, flexDirection: "row", gap: 20 }}>
              {([
                ["overview", "概要"],
                ["changes", diffFiles ? `变更 ${diffFiles.total}` : "变更"],
                ["chat", detail.linkedSessions.length > 0 ? `对话 ${detail.linkedSessions.length}` : "对话"],
              ] as const).map(([key, label]) => {
                const active = tab === key;
                return (
                  <Pressable
                    key={key}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: active }}
                    onPress={() => setTab(key)}
                    style={[styles.detailTabBtn, { borderBottomColor: active ? t.brand : "transparent" }]}
                  >
                    <Text style={text(fonts.small + 0.5, { color: active ? t.text : t.textSecondary, weight: active ? "600" : "500", fontVariant: ["tabular-nums"] })}>
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="查看检查与评审状态"
              onPress={() => setStatusSheetOpen(true)}
              style={[styles.statusRingBtn, { backgroundColor: t.softSurface }]}
            >
              <CiMicroBadgeIcon ci={status?.ci ?? "none"} size={14} />
            </Pressable>
          </View>

          {/* Tab 1: Overview */}
          {tab === "overview" ? (
            <View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="打开检查与评审状态明细"
                onPress={() => setStatusSheetOpen(true)}
                style={({ pressed }) => [
                  styles.statusSummaryRow,
                  { borderBottomColor: t.hairline },
                  pressed ? { backgroundColor: t.pressRow } : null,
                ]}
              >
                <CiMicroBadgeIcon ci={status?.ci ?? "none"} size={13.5} />
                <Text numberOfLines={1} style={text(fonts.tiny + 0.5, { color: t.text, flex: 1, fontVariant: ["tabular-nums"] })}>
                  {`检查 ${passedChecks}/${detail.checks.length} · 审批 ${approvalsLabel}${detail.unresolvedThreads > 0 ? ` · ${detail.unresolvedThreads} 未解决讨论` : ""}`}
                </Text>
                <ChevronRightIcon size={13} color={t.textTertiary} />
              </Pressable>

              <View style={styles.descBox}>
                <Text selectable style={text(fonts.body - 0.5, { color: detail.description.trim() ? t.text : t.textTertiary, lineHeight: 23 })}>
                  {detail.description.trim() || "作者未填写说明"}
                </Text>
              </View>

              <View style={[styles.activityWrap, { borderTopColor: t.hairline }]}>
                {detail.activity.length === 0 ? (
                  <Text style={text(fonts.small, { color: t.textTertiary })}>暂无动态</Text>
                ) : (
                  detail.activity.map((act, idx) => {
                    if (act.kind === "commit") {
                      return (
                        <Pressable
                          key={`commit-${idx}`}
                          onPress={() => setTab("changes")}
                          style={styles.commitRow}
                        >
                          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: t.textTertiary }} />
                          <Text numberOfLines={1} style={text(fonts.tiny + 0.5, { color: t.textSecondary, flex: 1 })}>
                            {`${act.sha.slice(0, 7)} · ${act.title}`}
                          </Text>
                          <Text style={text(fonts.micro + 0.5, { color: t.textTertiary, fontVariant: ["tabular-nums"] })}>
                            {formatForgeRelativeTime(act.at)}
                          </Text>
                        </Pressable>
                      );
                    }
                    if (act.kind === "event") {
                      return (
                        <View key={`evt-${idx}`} style={styles.commitRow}>
                          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: t.textTertiary }} />
                          <Text numberOfLines={1} style={text(fonts.tiny + 0.5, { color: t.textSecondary, flex: 1 })}>
                            {[act.actor, act.summary].filter(Boolean).join(" ")}
                          </Text>
                          <Text style={text(fonts.micro + 0.5, { color: t.textTertiary, fontVariant: ["tabular-nums"] })}>
                            {formatForgeRelativeTime(act.at)}
                          </Text>
                        </View>
                      );
                    }
                    const authorName = act.actor ?? "unknown";
                    const verdictColor = act.kind === "review"
                      ? (act.verdict === "approved" ? t.greenText : act.verdict === "changes-requested" ? t.redText : t.textSecondary)
                      : t.textSecondary;
                    const verdictText = act.kind === "review"
                      ? (act.verdict === "approved" ? "已批准" : act.verdict === "changes-requested" ? "要求修改" : "已评论")
                      : "";
                    return (
                      <View key={`act-${idx}`} style={[styles.commentRow, { borderBottomColor: t.hairline }]}>
                        <View style={[styles.avatarCircle, { backgroundColor: t.softSurface }]}>
                          <Text style={text(fonts.micro, { color: t.text, weight: "700" })}>
                            {authorName.slice(0, 1).toUpperCase()}
                          </Text>
                        </View>
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 3 }}>
                            <Text style={text(fonts.small, { color: t.text, weight: "600" })}>{authorName}</Text>
                            {verdictText ? (
                              <Text style={text(fonts.micro, { color: verdictColor, weight: "600" })}>{verdictText}</Text>
                            ) : null}
                            <Text style={text(fonts.micro, { color: t.textTertiary, marginLeft: "auto", fontVariant: ["tabular-nums"] })}>
                              {formatForgeRelativeTime(act.at)}
                            </Text>
                          </View>
                          {act.body.trim() ? (
                            <Text selectable style={text(fonts.small + 0.5, { color: t.text, lineHeight: 20 })}>
                              {act.body}
                            </Text>
                          ) : null}
                        </View>
                      </View>
                    );
                  })
                )}
              </View>
            </View>
          ) : null}

          {/* Tab 2: Changes */}
          {tab === "changes" ? (
            <View>
              <View style={[styles.changesBar, { backgroundColor: t.filterStripBg, borderBottomColor: t.hairline }]}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <Text style={text(fonts.tiny, { mono: true, color: t.textSecondary, fontVariant: ["tabular-nums"] })}>
                    {`${visibleFiles.length} 个文件 ·`}
                  </Text>
                  <Text style={text(fonts.tiny, { mono: true, color: t.greenText, fontVariant: ["tabular-nums"] })}>
                    {`+${diffFiles?.added ?? detail.additions}`}
                  </Text>
                  <Text style={text(fonts.tiny, { mono: true, color: t.redText, fontVariant: ["tabular-nums"] })}>
                    {`-${diffFiles?.deleted ?? detail.deletions}`}
                  </Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: hideTests }}
                  onPress={() => setHideTests((v) => !v)}
                  style={[
                    styles.hideTestPill,
                    {
                      borderColor: hideTests ? t.brandBorder : t.pillBorder,
                      backgroundColor: hideTests ? t.brandSoft : t.pillBg,
                    },
                  ]}
                >
                  <Text style={text(fonts.micro, { color: hideTests ? t.brand : t.textSecondary, weight: "500" })}>
                    隐藏测试
                  </Text>
                </Pressable>
              </View>

              {diffLoading && !diffFiles ? (
                <View style={styles.centerState}>
                  <BusyIndicator color={t.brand} />
                  <Text style={text(fonts.tiny, { color: t.textSecondary, marginTop: 8 })}>正在拉取变更文件…</Text>
                </View>
              ) : visibleFiles.length === 0 ? (
                <View style={styles.centerState}>
                  <Text style={text(fonts.small, { color: t.textTertiary })}>暂无可展示文件</Text>
                </View>
              ) : (
                visibleFiles.map((file) => {
                  const letter = diffStatusLetter(file.status);
                  const letterColor = file.status === "added" ? t.greenText : file.status === "deleted" ? t.redText : t.brand;
                  const slash = file.path.lastIndexOf("/");
                  const name = slash >= 0 ? file.path.slice(slash + 1) : file.path;
                  const dir = slash >= 0 ? file.path.slice(0, slash) : "";
                  return (
                    <Pressable
                      key={file.path}
                      accessibilityRole="button"
                      accessibilityLabel={`${file.path}，新增 ${file.added} 行，删除 ${file.deleted} 行`}
                      onPress={() => setDiffModalIndex(file.index)}
                      style={({ pressed }) => [
                        styles.fileRow,
                        { borderBottomColor: t.hairline },
                        pressed ? { backgroundColor: t.pressRow } : null,
                      ]}
                    >
                      <Text style={text(fonts.tiny, { mono: true, color: letterColor, weight: "700", width: 18, textAlign: "center" })}>
                        {letter}
                      </Text>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text numberOfLines={1} style={text(fonts.small + 0.5, { color: t.text, weight: "500" })}>
                          {name}
                        </Text>
                        {dir ? (
                          <Text numberOfLines={1} style={text(fonts.micro, { mono: true, color: t.textTertiary, marginTop: 1 })}>
                            {dir}
                          </Text>
                        ) : null}
                      </View>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                        <Text style={text(fonts.micro + 0.5, { mono: true, color: t.greenText, fontVariant: ["tabular-nums"] })}>
                          {`+${file.added}`}
                        </Text>
                        <Text style={text(fonts.micro + 0.5, { mono: true, color: t.redText, fontVariant: ["tabular-nums"] })}>
                          {`-${file.deleted}`}
                        </Text>
                      </View>
                    </Pressable>
                  );
                })
              )}
            </View>
          ) : null}

          {/* Tab 3: Linked Conversations */}
          {tab === "chat" ? (
            <View>
              {detail.linkedSessions.length === 0 ? (
                <View style={styles.emptyChatBox}>
                  <Text style={text(fonts.body - 1, { color: t.text, weight: "600" })}>暂无关联的 DSH 会话</Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="关联已有会话"
                    onPress={() => setLinkSheetOpen(true)}
                    style={({ pressed }) => [
                      styles.linkEmptyBtn,
                      { backgroundColor: t.softSurface, borderColor: t.hairline, opacity: pressed ? 0.72 : 1 },
                    ]}
                  >
                    <Text style={text(fonts.small, { color: t.text, weight: "600" })}>关联已有会话</Text>
                  </Pressable>
                </View>
              ) : (
                <>
                  {detail.linkedSessions.map((ls) => (
                    <View key={ls.sessionId} style={[styles.linkedRow, { borderBottomColor: t.hairline }]}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`进入会话 ${ls.title || ls.sessionId}`}
                        onPress={() => onOpenSession(ls.sessionId)}
                        style={({ pressed }) => [styles.linkedMain, { opacity: pressed ? 0.7 : 1 }]}
                      >
                        <ChatBubbleIcon size={16} color={t.textSecondary} />
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text numberOfLines={1} style={text(fonts.body - 1, { color: t.text, weight: "600" })}>
                            {ls.title || ls.sessionId}
                          </Text>
                          <Text numberOfLines={1} style={text(fonts.tiny, { color: t.textSecondary, marginTop: 2 })}>
                            {[ls.workspaceTitle, ls.updatedAt ? formatForgeRelativeTime(ls.updatedAt) : null].filter(Boolean).join(" · ") || ls.sessionId}
                          </Text>
                        </View>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`移除会话 ${ls.title || ls.sessionId}`}
                        disabled={mutating}
                        onPress={() => { void handleUnlinkSession(ls.sessionId); }}
                        style={({ pressed }) => [{ paddingHorizontal: 8, paddingVertical: 6, opacity: pressed || mutating ? 0.5 : 1 }]}
                      >
                        <Text style={text(fonts.tiny, { color: t.textTertiary })}>移除</Text>
                      </Pressable>
                    </View>
                  ))}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="关联其他已有会话"
                    onPress={() => setLinkSheetOpen(true)}
                    style={({ pressed }) => [styles.addMoreLinkBtn, { opacity: pressed ? 0.65 : 1 }]}
                  >
                    <PlusIcon size={14} color={t.brand} />
                    <Text style={text(fonts.small, { color: t.brand, weight: "600" })}>关联其他已有会话</Text>
                  </Pressable>
                </>
              )}
            </View>
          ) : null}
        </ScrollView>
      )}

      {/* Status Sheet: Checks + Reviewers */}
      <CodexSheet
        visible={statusSheetOpen && detail !== null}
        title={status?.label ?? "状态明细"}
        bottomInset={insets.bottom}
        onClose={() => setStatusSheetOpen(false)}
      >
        {detail ? (
          <View style={{ paddingHorizontal: metrics.space.xl, paddingBottom: metrics.space.lg, gap: 16 }}>
            <View>
              <Text style={text(fonts.tiny, { color: t.textSecondary, weight: "600", marginBottom: 6 })}>检查项</Text>
              {detail.checks.length === 0 ? (
                <Text style={text(fonts.small, { color: t.textTertiary })}>暂无 CI 检查记录</Text>
              ) : (
                detail.checks.map((ch, idx) => {
                  const ciState = ch.state === "success" ? "passed" : ch.state === "failure" || ch.state === "cancelled" ? "failed" : ch.state === "pending" ? "running" : "none";
                  return (
                    <View key={`${ch.name}-${idx}`} style={[styles.sheetLine, { borderBottomColor: t.hairline }]}>
                      <CiMicroBadgeIcon ci={ciState} size={13.5} />
                      <Text numberOfLines={2} style={text(fonts.small, { color: t.text, flex: 1 })}>{ch.name}</Text>
                      <Text style={text(fonts.tiny, { color: t.textTertiary, fontVariant: ["tabular-nums"] })}>
                        {formatForgeDuration(ch.startedAt, ch.completedAt, ch.state)}
                      </Text>
                    </View>
                  );
                })
              )}
            </View>
            {detail.reviewers.length > 0 ? (
              <View>
                <Text style={text(fonts.tiny, { color: t.textSecondary, weight: "600", marginBottom: 6 })}>评审人</Text>
                {detail.reviewers.map((r) => {
                  const info = reviewerLabel(r.verdict, r.requested);
                  const toneColor = info.tone === "green" ? t.greenText : info.tone === "red" ? t.redText : info.tone === "amber" ? t.amberText : t.textSecondary;
                  return (
                    <View key={`${r.kind}-${r.login}`} style={[styles.sheetLine, { borderBottomColor: t.hairline, justifyContent: "space-between" }]}>
                      <Text style={text(fonts.small, { color: t.text })}>{r.login}</Text>
                      <Text style={text(fonts.small, { color: toneColor, weight: "600" })}>{info.text}</Text>
                    </View>
                  );
                })}
              </View>
            ) : null}
          </View>
        ) : null}
      </CodexSheet>

      {/* Link Existing DSH Session Sheet */}
      <CodexSheet
        visible={linkSheetOpen && detail !== null}
        title="选择已有 DSH 会话"
        bottomInset={insets.bottom}
        onClose={() => setLinkSheetOpen(false)}
      >
        <View style={{ paddingHorizontal: metrics.space.xl, paddingBottom: metrics.space.lg }}>
          {ownerSessions.length === 0 ? (
            <Text style={text(fonts.small, { color: t.textSecondary, paddingVertical: 12 })}>
              当前电脑暂无可关联的已有会话
            </Text>
          ) : (
            ownerSessions.map((s) => {
              const linked = linkedSessionIdSet.has(s.sessionId);
              const wsTitle = s.workspaceId ? workspaceTitleMap.get(s.workspaceId) : undefined;
              return (
                <Pressable
                  key={s.sessionId}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: linked || mutating }}
                  disabled={linked || mutating}
                  onPress={() => { void handleLinkSession(s.sessionId); }}
                  style={({ pressed }) => [
                    styles.sheetSessionRow,
                    { borderBottomColor: t.hairline, opacity: linked ? 0.5 : pressed ? 0.7 : 1 },
                  ]}
                >
                  <ChatBubbleIcon size={16} color={t.textSecondary} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={text(fonts.small + 0.5, { color: t.text, weight: "600" })}>
                      {s.title || s.sessionId}
                    </Text>
                    <Text numberOfLines={1} style={text(fonts.micro + 0.5, { color: t.textSecondary, marginTop: 2 })}>
                      {[wsTitle, s.updatedAt ? formatForgeRelativeTime(s.updatedAt) : null].filter(Boolean).join(" · ") || s.sessionId}
                    </Text>
                  </View>
                  <Text style={text(fonts.tiny, { color: linked ? t.greenText : t.brand, weight: "600" })}>
                    {linked ? "已关联" : "关联"}
                  </Text>
                </Pressable>
              );
            })
          )}
        </View>
      </CodexSheet>

      {/* Full-Screen Syntax-Highlighted Diff Modal reusing TurnDiffModal */}
      {turnDiffSummary && diffModalIndex !== null ? (
        <TurnDiffModal
          visible
          business={business}
          sessionId={detail?.key.url ?? url}
          eventSeq={0}
          summary={turnDiffSummary}
          initialIndex={diffModalIndex}
          headerSubtitle={detail ? `${detail.shortRepo} ${detail.prefix}${detail.key.number}` : undefined}
          loadPatch={loadPatchForModal}
          onClose={() => setDiffModalIndex(null)}
        />
      ) : null}
      <ToastHost />
    </View>
  );
}

const styles = StyleSheet.create({
  topBar: {
    height: 48,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 6,
  },
  backBtn: {
    height: 38,
    paddingHorizontal: 6,
    borderRadius: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  iconBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
  },
  headerBlock: {
    paddingHorizontal: 18,
    paddingTop: 4,
    paddingBottom: 14,
    gap: 8,
  },
  statusBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
  },
  branchPill: {
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
    maxWidth: 190,
  },
  tabBar: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 18,
    paddingRight: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  detailTabBtn: {
    height: 40,
    paddingHorizontal: 2,
    borderBottomWidth: 2,
    justifyContent: "center",
  },
  statusRingBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
  },
  statusSummaryRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  descBox: {
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 18,
  },
  activityWrap: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 18,
    paddingTop: 14,
    gap: 14,
  },
  commitRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 3,
  },
  commentRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    paddingBottom: 13,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  avatarCircle: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  changesBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 18,
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  hideTestPill: {
    height: 24,
    paddingHorizontal: 9,
    borderRadius: 999,
    borderWidth: 1,
    justifyContent: "center",
  },
  fileRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  emptyChatBox: {
    paddingHorizontal: 24,
    paddingVertical: 44,
    alignItems: "center",
    gap: 10,
  },
  linkEmptyBtn: {
    height: 34,
    paddingHorizontal: 15,
    borderRadius: 10,
    borderWidth: 1,
    justifyContent: "center",
  },
  linkedRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  linkedMain: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  addMoreLinkBtn: {
    height: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  centerState: {
    flex: 1,
    paddingHorizontal: 24,
    paddingVertical: 48,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
  },
  sheetLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sheetSessionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
