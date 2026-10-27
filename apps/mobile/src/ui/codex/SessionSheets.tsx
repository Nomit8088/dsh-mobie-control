/**
 * Session organisation sheets for the home screen
 * (docs/archive/handoff/2026-10-21-session-organization.md §4.3, §4.4).
 *
 * Three small dialogs sit behind the session list's trailing filter control and
 * the per-card grip: the archive filter, the card action menu, and the rename
 * form. They are plain `CodexSheet` compositions so they inherit the existing
 * row anatomy, hit targets and accessibility labels.
 */
import { useEffect, useState } from "react";
import { Text, TextInput, View } from "react-native";

import type { ArchivedFilter, SessionSummary } from "@dsh-mobile/protocol";

import { sessionTitle } from "../../store/logic.ts";
import { ArchiveIcon, ForkIcon, GripIcon, PinIcon } from "./icons.tsx";
import { ActionButton, text } from "./Primitives.tsx";
import { CodexSheet, SheetRow } from "./Sheet.tsx";
import { ARCHIVED_FILTER_OPTIONS } from "./session-organization.ts";
import { metrics, useCodexColors } from "./tokens.ts";

/**
 * 「筛选会话」 (reference screenshot 二).
 *
 * Rows behave like radios: the active mode carries a check mark. The header
 * control only shows a status dot while a non-default mode is active, so this
 * sheet is where the current mode is stated explicitly.
 */
export function ArchivedFilterSheet({
  visible,
  mode,
  onSelect,
  onClose,
  bottomInset,
}: {
  visible: boolean;
  mode: ArchivedFilter;
  onSelect: (mode: ArchivedFilter) => void;
  onClose: () => void;
  bottomInset: number;
}) {
  const colors = useCodexColors();
  return (
    <CodexSheet
      visible={visible}
      onClose={onClose}
      title="筛选会话"
      subtitle="归档只影响手机列表是否显示；会话本身仍保留在电脑上。"
      bottomInset={bottomInset}
      scroll={false}
    >
      {ARCHIVED_FILTER_OPTIONS.map((option) => (
        <SheetRow
          key={option.mode}
          title={option.title}
          selected={option.mode === mode}
          accessibilityLabel={option.mode === mode ? `${option.title}，当前选中` : option.title}
          onPress={() => onSelect(option.mode)}
          trailing={
            option.mode === mode ? <Text style={text(metrics.font.body, { color: colors.text })}>✓</Text> : undefined
          }
        />
      ))}
    </CodexSheet>
  );
}

/**
 * The card's action menu, opened by tapping the grip.
 *
 * Row order is frozen by §4.4: pin, rename, fork, archive. 「复制 Session ID」
 * is deliberately absent — RN 0.88 ships no Clipboard and adding a native module
 * was ruled out of scope.
 */
export function SessionActionSheet({
  session,
  visible,
  pinned,
  pinCapability,
  archiveCapability,
  onPin,
  onRename,
  onFork,
  onArchive,
  onClose,
  bottomInset,
}: {
  session: SessionSummary | null;
  visible: boolean;
  pinned: boolean;
  pinCapability: boolean;
  archiveCapability: boolean;
  onPin: () => void;
  onRename: () => void;
  onFork: () => void;
  onArchive: () => void;
  onClose: () => void;
  bottomInset: number;
}) {
  const colors = useCodexColors();
  if (session === null) return null;
  const archived = session.archived === true;
  const title = sessionTitle(session);
  return (
    <CodexSheet
      visible={visible}
      onClose={onClose}
      title={title}
      subtitle="排序、归档与分叉都在电脑端生效。"
      bottomInset={bottomInset}
    >
      {pinCapability ? (
        <SheetRow
          icon={<PinIcon size={17} color={pinned ? colors.text : colors.textSecondary} />}
          title={pinned ? "取消置顶" : "置顶会话"}
          note={pinned ? "从置顶集合移回常规顺序" : "置于列表顶部，可再次取消"}
          accessibilityLabel={pinned ? `取消置顶会话 ${title}` : `置顶会话 ${title}`}
          onPress={onPin}
        />
      ) : null}
      <SheetRow icon={<GripIcon size={16} />} title="重命名" accessibilityLabel={`重命名会话 ${title}`} onPress={onRename} />
      <SheetRow
        icon={<ForkIcon size={16} />}
        title="分叉会话"
        note="从当前进度复制出一个可继续的新会话"
        accessibilityLabel={`分叉会话 ${title}`}
        onPress={onFork}
      />
      {archiveCapability ? (
        <SheetRow
          icon={<ArchiveIcon size={17} color={archived ? colors.text : colors.textSecondary} />}
          title={archived ? "取消归档" : "归档会话"}
          note={archived ? "重新出现在已有列表里" : "从常规列表移入归档"}
          accessibilityLabel={archived ? `取消归档会话 ${title}` : `归档会话 ${title}`}
          onPress={onArchive}
        />
      ) : null}
    </CodexSheet>
  );
}

/**
 * Rename form, matching ChatScreen's rename sheet so both surfaces behave alike.
 *
 * The draft is seeded from the current title and reset whenever the sheet opens,
 * so cancelling never leaks a half-typed name into the next session.
 */
export function RenameSessionSheet({
  session,
  visible,
  onSubmit,
  onClose,
  bottomInset,
}: {
  session: SessionSummary | null;
  visible: boolean;
  onSubmit: (title: string) => void;
  onClose: () => void;
  bottomInset: number;
}) {
  const colors = useCodexColors();
  const [draft, setDraft] = useState("");
  useEffect(() => {
    if (visible && session !== null) setDraft(sessionTitle(session));
  }, [visible, session]);
  const trimmed = draft.trim();
  return (
    <CodexSheet
      visible={visible}
      onClose={onClose}
      title="重命名会话"
      subtitle="只改手机上看到的标题；电脑端会同步"
      bottomInset={bottomInset}
      scroll={false}
    >
      <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
        <View
          style={{
            borderRadius: 10,
            backgroundColor: colors.bgRow,
            borderWidth: 1,
            borderColor: colors.borderStrong,
            paddingHorizontal: metrics.space.md,
            height: 48,
            justifyContent: "center",
          }}
        >
          <TextInput
            value={draft}
            onChangeText={setDraft}
            accessibilityLabel="会话名称"
            placeholder="会话名称"
            placeholderTextColor={colors.textTertiary}
            maxLength={80}
            autoCorrect={false}
            style={{ color: colors.text, fontSize: metrics.font.body }}
          />
        </View>
        <View style={{ flexDirection: "row", gap: metrics.space.sm }}>
          <ActionButton
            label="保存"
            variant="primary"
            disabled={trimmed.length === 0 || session === null}
            accessibilityLabel="保存会话名称"
            onPress={() => {
              if (trimmed.length === 0) return;
              onSubmit(trimmed);
            }}
          />
          <ActionButton label="取消" variant="secondary" accessibilityLabel="取消重命名" onPress={onClose} />
        </View>
      </View>
    </CodexSheet>
  );
}

/**
 * Confirmation shown before archiving a *running* session.
 *
 * Archiving with `stopActivity` stops the in-flight turn and its background
 * jobs, which is destructive enough to deserve an explicit second step.
 */
export function ArchiveRunningConfirmSheet({
  session,
  visible,
  busy,
  onConfirm,
  onClose,
  bottomInset,
}: {
  session: SessionSummary | null;
  visible: boolean;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
  bottomInset: number;
}) {
  const colors = useCodexColors();
  return (
    <CodexSheet
      visible={visible}
      onClose={onClose}
      title="归档运行中的会话"
      subtitle={session === null ? undefined : sessionTitle(session)}
      bottomInset={bottomInset}
      scroll={false}
    >
      <View style={{ paddingHorizontal: metrics.space.xl, gap: metrics.space.md }}>
        <Text style={text(metrics.font.body, { color: colors.textSecondary, lineHeight: 23 })}>
          这个会话正在运行。继续归档会先停止当前回合与它启动的后台任务，然后把它移入归档。
        </Text>
        <Text style={text(metrics.font.small, { color: colors.textTertiary, lineHeight: 21 })}>
          归档不会删除会话记录；之后可以在「仅显示已归档」里找到并取消归档。
        </Text>
        <View style={{ flexDirection: "row", gap: metrics.space.sm }}>
          <ActionButton
            label={busy ? "归档中…" : "停止并归档"}
            variant="primary"
            disabled={busy || session === null}
            accessibilityLabel="停止运行并归档会话"
            onPress={onConfirm}
          />
          <ActionButton label="取消" variant="secondary" accessibilityLabel="取消归档" onPress={onClose} />
        </View>
      </View>
    </CodexSheet>
  );
}
