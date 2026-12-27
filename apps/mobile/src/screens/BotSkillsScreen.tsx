import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useTheme } from "../theme/ThemeProvider.tsx";
import { BusyIndicator } from "../ui/codex/Motion.tsx";
import {
  BOT_SKILL_MAX_CONTENT_BYTES,
  BOT_SKILL_MAX_DESCRIPTION,
  BOT_SKILL_MAX_NAME,
  BOT_SKILL_MAX_SLUG,
  utf8,
  type BotSkillDetail,
  type BotSkillListResponse,
  type BotSkillSource,
  type BotSkillSummary,
  type BotSkillUpsertArgs,
} from "@dsh-mobile/protocol";
import type { BotStore } from "../store/bot-store.ts";
import { CodexSwitch } from "../ui/codex/Controls.tsx";
import { ManagementPage } from "../ui/codex/ManagementPage.tsx";
import { MarkdownBlock } from "../ui/codex/MarkdownBlock.tsx";
import { ActionButton, Badge, Card, Hint, text } from "../ui/codex/Primitives.tsx";
import { CodexSheet } from "../ui/codex/Sheet.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { useScreenInsets } from "../ui/hooks/useScreenInsets.ts";

const SOURCE_BADGES: Readonly<Record<BotSkillSummary["source"], { label: string; tone: "online" | "idle" | "warn" }>> = {
  manual: { label: "私有手动", tone: "online" },
  obsidian: { label: "Obsidian 同步", tone: "warn" },
  public: { label: "节点公共", tone: "idle" },
};

/** Request surface shared by `BotStore` and the per-node account library. */
export interface BotSkillRequests {
  listSkills(includePublic: boolean, signal?: AbortSignal): Promise<Pick<BotSkillListResponse, "skills" | "maxPrivateSkills">>;
  getSkill(slug: string, source?: BotSkillSource, signal?: AbortSignal): Promise<BotSkillDetail>;
  upsertSkill(args: BotSkillUpsertArgs, signal?: AbortSignal): Promise<unknown>;
  deleteSkill(slug: string, signal?: AbortSignal): Promise<unknown>;
  /** Needed only for per-Bot enablement; absent callers must pass `canToggleForBot={false}`. */
  personalSettings?: BotStore["personalSettings"];
}

export interface BotSkillsScreenProps {
  readonly visible: boolean;
  /** `BotStore` satisfies this structurally. */
  readonly store: BotSkillRequests;
  readonly nodeId: string;
  readonly botId: string;
  readonly botName: string;
  readonly canMutate: boolean;
  /** True when this Bot supports `bot/personal/settings/{get,set}` with `bot/v1/agent-profile` (`disabledSkillIds`). */
  readonly canToggleForBot: boolean;
  readonly title?: string;
  readonly subtitle?: string;
  readonly managedSkills?: ReactNode;
  readonly onClose: () => void;
  readonly onToast: (message: string, tone?: "info" | "success" | "warn" | "error") => void;
}

/**
 * Declarative read-only Markdown Skill management screen (`/bot/v1/skills`).
 * Lists account-private (`manual` / `obsidian`) and node-public skills, supports
 * creating / pasting Markdown / editing / deleting `manual` skills, viewing read-only
 * skills, and toggling per-Bot enablement (`disabledSkillIds`).
 */
export function BotSkillsScreen({
  visible,
  store,
  nodeId,
  botId,
  botName,
  canMutate,
  canToggleForBot,
  title = "我的 Skills",
  subtitle,
  managedSkills,
  onClose,
  onToast,
}: BotSkillsScreenProps) {
  const { reduceMotion } = useTheme();
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();

  const [skills, setSkills] = useState<readonly BotSkillSummary[]>([]);
  const [maxPrivateSkills, setMaxPrivateSkills] = useState(64);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [togglingSlug, setTogglingSlug] = useState<string | null>(null);
  const [confirmDeleteSlug, setConfirmDeleteSlug] = useState<string | null>(null);
  const [deletingSlug, setDeletingSlug] = useState<string | null>(null);

  // Viewer modal/sheet
  const [viewing, setViewing] = useState<BotSkillDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Create / Edit sheet
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingSkill, setEditingSkill] = useState<BotSkillDetail | null>(null);
  const [draftSlug, setDraftSlug] = useState("");
  const [draftName, setDraftName] = useState("");
  const [draftDescription, setDraftDescription] = useState("");
  const [draftTags, setDraftTags] = useState("");
  const [draftContent, setDraftContent] = useState("");
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const loadSkills = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const res = await store.listSkills(true, controller.signal);
      if (controller.signal.aborted) return;
      setSkills(res.skills);
      setMaxPrivateSkills(res.maxPrivateSkills);
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : "读取 Skills 失败，请重试");
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [store]);

  useEffect(() => {
    if (!visible) return;
    setConfirmDeleteSlug(null);
    void loadSkills();
    return () => abortRef.current?.abort();
  }, [loadSkills, visible]);

  const openCreateEditor = () => {
    setEditingSkill(null);
    setDraftSlug("");
    setDraftName("");
    setDraftDescription("");
    setDraftTags("");
    setDraftContent("---\nslug: my-skill\nname: 我的工作流指南\ndescription: 描述何时使用这篇只读指南\ntags: [workflow]\n---\n\n# 步骤说明\n\n1. 先确认目标与背景\n2. 给出结构化结论\n");
    setDraftError(null);
    setEditorOpen(true);
  };

  const openSkillDetail = async (skill: BotSkillSummary, forEdit: boolean) => {
    setLoadingDetail(true);
    try {
      const detail = await store.getSkill(skill.slug, skill.source);
      if (forEdit && detail.editable) {
        setEditingSkill(detail);
        setDraftSlug(detail.slug);
        setDraftName(detail.name);
        setDraftDescription(detail.description);
        setDraftTags(detail.tags.join(", "));
        setDraftContent(detail.content);
        setDraftError(null);
        setEditorOpen(true);
      } else {
        setViewing(detail);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : "读取 Skill 内容失败", "error");
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleSaveSkill = async () => {
    if (savingDraft) return;
    const content = draftContent.trim();
    if (!content) {
      setDraftError("请输入 Markdown 内容");
      return;
    }
    const contentBytes = utf8(content).length;
    if (contentBytes > BOT_SKILL_MAX_CONTENT_BYTES) {
      setDraftError(`内容超出 16 KiB 上限（当前 ${Math.ceil(contentBytes / 1024)} KiB）`);
      return;
    }
    const slugTrimmed = draftSlug.trim().toLowerCase();
    const nameTrimmed = draftName.trim();
    const descTrimmed = draftDescription.trim();
    const tags = Array.from(
      new Set(
        draftTags
          .split(/[,，、\s]+/)
          .map(s => s.trim())
          .filter(Boolean)
          .slice(0, 12),
      ),
    );

    setSavingDraft(true);
    setDraftError(null);
    try {
      await store.upsertSkill({
        ...(slugTrimmed ? { slug: slugTrimmed } : {}),
        ...(nameTrimmed ? { name: nameTrimmed } : {}),
        ...(descTrimmed ? { description: descTrimmed } : {}),
        ...(tags.length > 0 ? { tags } : {}),
        content,
        ...(editingSkill ? { expectedRevision: editingSkill.revision } : {}),
      });
      setEditorOpen(false);
      onToast(editingSkill ? "已更新 Skill" : "已保存私有 Skill", "success");
      await loadSkills();
    } catch (err) {
      setDraftError(err instanceof Error ? err.message : "保存 Skill 失败，请检查 frontmatter 与内容格式");
    } finally {
      setSavingDraft(false);
    }
  };

  const handleDeleteSkill = async (skill: BotSkillSummary) => {
    if (!canMutate || !skill.editable || deletingSlug !== null) return;
    if (confirmDeleteSlug !== skill.slug) {
      setConfirmDeleteSlug(skill.slug);
      return;
    }
    setDeletingSlug(skill.slug);
    try {
      await store.deleteSkill(skill.slug);
      setConfirmDeleteSlug(null);
      onToast(`已删除 Skill「${skill.name}」`, "success");
      await loadSkills();
    } catch (err) {
      onToast(err instanceof Error ? err.message : "删除 Skill 失败", "error");
    } finally {
      setDeletingSlug(null);
    }
  };

  const handleToggleSkillForBot = async (skill: BotSkillSummary, enable: boolean) => {
    const personalSettings = store.personalSettings;
    if (!canMutate || !canToggleForBot || !personalSettings || togglingSlug !== null) return;
    setTogglingSlug(skill.slug);
    try {
      const current = await personalSettings.call(store, nodeId, botId);
      const prevDisabled = new Set(current.disabledSkillIds ?? []);
      if (enable) prevDisabled.delete(skill.slug);
      else prevDisabled.add(skill.slug);
      await personalSettings.call(store, nodeId, botId, {
        expectedRevision: current.revision,
        instructions: current.instructions,
        ...(current.personaPreset ? { personaPreset: current.personaPreset } : {}),
        ...(current.memoryEnabled !== undefined ? { memoryEnabled: current.memoryEnabled } : {}),
        ...(current.inheritAccountMemory !== undefined ? { inheritAccountMemory: current.inheritAccountMemory } : {}),
        disabledSkillIds: Array.from(prevDisabled),
      });
      await loadSkills();
    } catch (err) {
      onToast(err instanceof Error ? err.message : "更新 Skill 开关失败", "error");
    } finally {
      setTogglingSlug(null);
    }
  };

  const privateSkills = skills.filter(s => s.source !== "public");
  const publicSkills = skills.filter(s => s.source === "public");
  const draftBytes = utf8(draftContent).length;

  const renderSkillCard = (skill: BotSkillSummary) => {
    const sourceBadge = SOURCE_BADGES[skill.source];
    const enabledForBot = !skill.disabledForBot;
    const isConfirmDelete = confirmDeleteSlug === skill.slug;
    const isBusy = togglingSlug === skill.slug || deletingSlug === skill.slug || loadingDetail;
    return (
      <Card key={`${skill.source}:${skill.slug}`} style={{ padding: metrics.space.md, gap: metrics.space.sm }}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: metrics.space.sm }}>
          <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.xs, flexWrap: "wrap" }}>
              <Text style={text(fonts.body, { color: colors.text, weight: "700" })}>{skill.name}</Text>
              <Badge label={sourceBadge.label} tone={sourceBadge.tone} />
              {skill.overriddenByPrivate ? <Badge label="已被私有覆盖" tone="muted" /> : null}
            </View>
            <Text style={text(fonts.micro, { color: colors.textTertiary, mono: true })}>
              {skill.slug}{skill.version ? ` · v${skill.version}` : ""}
            </Text>
            {skill.description ? (
              <Text style={text(fonts.small, { color: colors.textSecondary })}>{skill.description}</Text>
            ) : null}
            {skill.tags.length > 0 || skill.requiredConnectors.length > 0 ? (
              <Text style={text(fonts.micro, { color: colors.textTertiary })}>
                {[
                  skill.tags.length > 0 ? skill.tags.map(t => `#${t}`).join(" ") : "",
                  skill.requiredConnectors.length > 0 ? `需连接器：${skill.requiredConnectors.join("、")}` : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
            ) : null}
          </View>
          {canToggleForBot && store.personalSettings && !skill.overriddenByPrivate ? (
            <CodexSwitch
              accessibilityLabel={`为 ${botName} 启用 ${skill.name}`}
              value={enabledForBot}
              disabled={!canMutate || isBusy}
              onValueChange={next => void handleToggleSkillForBot(skill, next)}
            />
          ) : null}
        </View>

        <View style={styles.actionRow}>
          <Pressable
            accessibilityRole="button"
            disabled={isBusy}
            onPress={() => void openSkillDetail(skill, false)}
            hitSlop={6}
          >
            <Text style={text(fonts.tiny, { color: colors.text, weight: "600" })}>查看正文</Text>
          </Pressable>
          {canMutate && skill.editable ? (
            <>
              <Pressable
                accessibilityRole="button"
                disabled={isBusy}
                onPress={() => void openSkillDetail(skill, true)}
                hitSlop={6}
              >
                <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>编辑</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={isBusy}
                onPress={() => void handleDeleteSkill(skill)}
                hitSlop={6}
              >
                <Text style={text(fonts.tiny, { color: colors.danger, weight: "600" })}>
                  {isConfirmDelete ? "确认删除" : "删除"}
                </Text>
              </Pressable>
            </>
          ) : null}
        </View>
      </Card>
    );
  };

  return (
    <Modal visible={visible} animationType={reduceMotion ? "none" : "slide"} onRequestClose={onClose}>
      <ManagementPage
        title={title}
        close
        columns={false}
        onBack={onClose}
        trailing={
          canMutate ? (
            <ActionButton label="新建 / 导入" variant="primary" size="sm" onPress={openCreateEditor} />
          ) : undefined
        }
      >
        {visible ? managedSkills : null}
        {subtitle ? <Hint>{subtitle}</Hint> : null}
        <Hint>
          Skill 为只读声明式 Markdown 指南（≤ 16 KiB，禁止脚本执行）。模型在对话中只看目录摘要，需要时再按需读取正文。同名 slug 下你的私有 Skill 优先于节点公共 Skill。
        </Hint>

        {error ? (
          <Card>
            <Text style={text(fonts.small, { color: colors.danger })}>{error}</Text>
            <ActionButton label="重试" size="sm" onPress={() => void loadSkills()} />
          </Card>
        ) : null}

        {loading && skills.length === 0 ? (
          <View style={{ paddingVertical: metrics.space.xxl, alignItems: "center" }}>
            <BusyIndicator color={colors.textSecondary} />
          </View>
        ) : (
          <>
            <View style={{ gap: metrics.space.sm }}>
              <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>
                {`我的私有 Skills（${privateSkills.length} / ${maxPrivateSkills}）`}
              </Text>
              {privateSkills.length === 0 ? (
                <Card>
                  <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>尚未创建私有 Skill</Text>
                  <Hint>你可以粘贴带 YAML frontmatter 的 Markdown 指南，让旗下所有个人 Bot 按需调用你的专属工作流。</Hint>
                  {canMutate ? (
                    <ActionButton label="新建或粘贴 Markdown 导入" variant="primary" size="sm" onPress={openCreateEditor} />
                  ) : null}
                </Card>
              ) : (
                privateSkills.map(renderSkillCard)
              )}
            </View>

            <View style={{ gap: metrics.space.sm }}>
              <Text style={text(fonts.tiny, { color: colors.textSecondary, weight: "600" })}>
                {`节点公共 Skills（${publicSkills.length}）`}
              </Text>
              {publicSkills.length === 0 ? (
                <Hint>当前节点未配置公共 Skill，或已按账号权限过滤。</Hint>
              ) : (
                publicSkills.map(renderSkillCard)
              )}
            </View>
          </>
        )}
      </ManagementPage>

      {/* Read-only Skill Viewer Sheet */}
      <CodexSheet
        visible={viewing !== null}
        title={viewing?.name ?? "Skill 正文"}
        bottomInset={insets.bottom}
        onClose={() => setViewing(null)}
      >
        {viewing ? (
          <ScrollView
            nestedScrollEnabled
            style={{ maxHeight: 440 }}
            contentContainerStyle={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md, paddingBottom: metrics.space.md }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.xs, flexWrap: "wrap" }}>
              <Badge label={SOURCE_BADGES[viewing.source].label} tone={SOURCE_BADGES[viewing.source].tone} />
              <Text style={text(fonts.micro, { color: colors.textTertiary, mono: true })}>{viewing.slug}</Text>
            </View>
            {viewing.description ? <Hint>{viewing.description}</Hint> : null}
            {!viewing.editable ? (
              <Text style={text(fonts.micro, { color: colors.textTertiary })}>
                {viewing.source === "obsidian"
                  ? "此 Skill 由 Obsidian 自动同步，为只读副本。"
                  : "此 Skill 为节点公共模板，如需定制可创建同名私有 Skill 覆盖。"}
              </Text>
            ) : null}
            <Card style={{ padding: metrics.space.md }}>
              <MarkdownBlock source={viewing.content} linksEnabled={false} />
            </Card>
          </ScrollView>
        ) : null}
      </CodexSheet>

      {/* Create / Edit Manual Skill Sheet */}
      <CodexSheet
        visible={editorOpen}
        title={editingSkill ? `编辑 Skill · ${editingSkill.slug}` : "新建 / 导入私有 Skill"}
        bottomInset={insets.bottom}
        avoidKeyboard
        onClose={() => {
          if (!savingDraft) setEditorOpen(false);
        }}
      >
        <ScrollView
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
          style={{ maxHeight: 480 }}
          contentContainerStyle={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md, paddingBottom: metrics.space.md }}
        >
          <Hint>支持直接粘贴完整 Markdown（含 `---` frontmatter），或在下方填写 slug 与名称覆盖。</Hint>

          <View style={{ gap: 4 }}>
            <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>标识 slug（小写字母/数字/短横线）</Text>
            <TextInput
              accessibilityLabel="Skill slug"
              value={draftSlug}
              onChangeText={setDraftSlug}
              maxLength={BOT_SKILL_MAX_SLUG}
              autoCapitalize="none"
              autoCorrect={false}
              editable={!savingDraft && !editingSkill}
              placeholder="留空则从 frontmatter 的 slug 读取"
              placeholderTextColor={colors.textTertiary}
              style={text(fonts.small, {
                color: editingSkill ? colors.textTertiary : colors.text,
                backgroundColor: colors.bgElevated,
                borderRadius: metrics.radius.card,
                borderWidth: 1,
                borderColor: colors.border,
                paddingHorizontal: metrics.space.md,
                paddingVertical: metrics.space.sm,
                mono: true,
              })}
            />
          </View>

          <View style={{ gap: 4 }}>
            <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>名称（可选，优先覆盖 frontmatter）</Text>
            <TextInput
              accessibilityLabel="Skill 名称"
              value={draftName}
              onChangeText={setDraftName}
              maxLength={BOT_SKILL_MAX_NAME}
              editable={!savingDraft}
              placeholder="例如：周报整理模板"
              placeholderTextColor={colors.textTertiary}
              style={text(fonts.small, {
                color: colors.text,
                backgroundColor: colors.bgElevated,
                borderRadius: metrics.radius.card,
                borderWidth: 1,
                borderColor: colors.border,
                paddingHorizontal: metrics.space.md,
                paddingVertical: metrics.space.sm,
              })}
            />
          </View>

          <View style={{ gap: 4 }}>
            <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>一句话简介（展示在模型目录索引中）</Text>
            <TextInput
              accessibilityLabel="Skill 简介"
              value={draftDescription}
              onChangeText={setDraftDescription}
              maxLength={BOT_SKILL_MAX_DESCRIPTION}
              editable={!savingDraft}
              placeholder="说明什么场景下应调用此 Skill"
              placeholderTextColor={colors.textTertiary}
              style={text(fonts.small, {
                color: colors.text,
                backgroundColor: colors.bgElevated,
                borderRadius: metrics.radius.card,
                borderWidth: 1,
                borderColor: colors.border,
                paddingHorizontal: metrics.space.md,
                paddingVertical: metrics.space.sm,
              })}
            />
          </View>

          <View style={{ gap: 4 }}>
            <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>标签（可选，逗号分隔）</Text>
            <TextInput
              accessibilityLabel="Skill 标签"
              value={draftTags}
              onChangeText={setDraftTags}
              editable={!savingDraft}
              placeholder="例如：writing, summary"
              placeholderTextColor={colors.textTertiary}
              style={text(fonts.small, {
                color: colors.text,
                backgroundColor: colors.bgElevated,
                borderRadius: metrics.radius.card,
                borderWidth: 1,
                borderColor: colors.border,
                paddingHorizontal: metrics.space.md,
                paddingVertical: metrics.space.sm,
              })}
            />
          </View>

          <View style={{ gap: 4 }}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
              <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>Markdown 正文</Text>
              <Text
                style={text(fonts.micro, {
                  color: draftBytes > BOT_SKILL_MAX_CONTENT_BYTES ? colors.danger : colors.textTertiary,
                })}
              >
                {`${(draftBytes / 1024).toFixed(1)} / 16.0 KiB`}
              </Text>
            </View>
            <TextInput
              accessibilityLabel="Skill Markdown 正文"
              value={draftContent}
              onChangeText={setDraftContent}
              multiline
              editable={!savingDraft}
              placeholder="粘贴只读声明式 Markdown 内容（严禁脚本/代码执行）"
              placeholderTextColor={colors.textTertiary}
              style={text(fonts.small, {
                color: colors.text,
                backgroundColor: colors.bgElevated,
                borderRadius: metrics.radius.card,
                borderWidth: 1,
                borderColor: colors.border,
                minHeight: 160,
                padding: metrics.space.md,
                textAlignVertical: "top",
                mono: true,
              })}
            />
          </View>

          {draftError ? (
            <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>
              {draftError}
            </Text>
          ) : null}

          <ActionButton
            label={savingDraft ? "正在保存…" : "保存 Skill"}
            variant="primary"
            disabled={savingDraft || !draftContent.trim() || draftBytes > BOT_SKILL_MAX_CONTENT_BYTES}
            onPress={() => void handleSaveSkill()}
          />
        </ScrollView>
      </CodexSheet>
    </Modal>
  );
}

const styles = StyleSheet.create({
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: metrics.space.md,
    paddingTop: 2,
  },
});
