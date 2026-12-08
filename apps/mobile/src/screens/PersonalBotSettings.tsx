import { useEffect, useRef, useState } from "react";
import { Keyboard, Pressable, Text, TextInput, View } from "react-native";
import {
  BOT_PERSONAL_MAX_INSTRUCTIONS,
  BOT_PERSONAL_MAX_NAME,
  type BotComputerExecPolicy,
  type BotComputerSettings,
  type BotPersonalItem,
  type BotPersonalMutation,
} from "@dsh-mobile/protocol";
import { botPrefKey, type BotHomePrefsStore } from "../store/bot-home-prefs.ts";
import type { BotStore } from "../store/bot-store.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { botAvatarPreset } from "../theme/appearance-identity.ts";
import type { BotAvatarAccessory } from "../theme/bot-appearance.ts";
import { BotIdentityFields } from "../ui/codex/BotAppearancePicker.tsx";
import { BotAvatar } from "../ui/codex/BotAvatar.tsx";
import {
  BOT_COMPUTER_EXEC_POLICY_OPTIONS,
  formatBotComputerExecPolicyLabel,
} from "../ui/codex/bot-ui-helpers.ts";
import { CodexSwitch } from "../ui/codex/Controls.tsx";
import { ActionButton, Hint, text } from "../ui/codex/Primitives.tsx";
import { CodexSheet, SheetRow } from "../ui/codex/Sheet.tsx";
import { personalBotError } from "../ui/codex/personal-bot-view.ts";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { useScreenInsets } from "../ui/hooks/useScreenInsets.ts";
import { AppConnectionsModal, BotConnectorSettingsRows, type BotConnectorRoute } from "./AppConnectionsScreen.tsx";

export type PersonalBotSettingsPage = "menu" | "identity" | "instructions" | "computer" | "delete";
type SettingsPage = PersonalBotSettingsPage | BotConnectorRoute;
type ProfileMutation = Exclude<BotPersonalMutation, { type: "create" }>;

export interface BotComputerSettingsOption {
  readonly enabled: boolean;
  readonly execPolicy: BotComputerExecPolicy;
}

export interface BotWorkbenchToggleOption {
  readonly enabled: boolean;
  readonly onToggle: () => void;
}

export interface BotDeliverablesMenuOption {
  readonly count: number;
  readonly latestName?: string;
  readonly onPress: () => void;
}

export function PersonalBotSettings({
  visible,
  item,
  scope,
  store,
  prefsStore,
  savedAccessory,
  instructionsAvailable,
  computerSettingsOption,
  initialPage = "menu",
  summarySubtitle,
  webCapabilitySummary,
  onReconnect,
  workbenchToggle,
  deliverablesOption,
  onDeleted,
  onClose,
}: {
  visible: boolean;
  item: BotPersonalItem;
  scope: number;
  store: BotStore;
  prefsStore: BotHomePrefsStore | null;
  savedAccessory: BotAvatarAccessory | null;
  instructionsAvailable: boolean;
  computerSettingsOption?: BotComputerSettingsOption | undefined;
  initialPage?: PersonalBotSettingsPage;
  summarySubtitle?: string;
  webCapabilitySummary?: string | undefined;
  onReconnect?: (() => void) | undefined;
  workbenchToggle?: BotWorkbenchToggleOption | undefined;
  deliverablesOption?: BotDeliverablesMenuOption | undefined;
  onDeleted?: (() => void) | undefined;
  onClose: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const insets = useScreenInsets();
  const platformAccount = useAppStore(state => state.deps.platformAccount);
  const [page, setPage] = useState<SettingsPage>(initialPage);
  const [name, setName] = useState(item.displayName);
  const [avatar, setAvatar] = useState(item.avatar);
  const [accessoryDraft, setAccessoryDraft] = useState<BotAvatarAccessory | null>();
  const pendingAccessory = useRef<BotAvatarAccessory | null | undefined>(undefined);
  const accessory = accessoryDraft === undefined ? savedAccessory : accessoryDraft;
  const sameShape = botAvatarPreset(avatar) === botAvatarPreset(item.avatar);
  const sameProfile = sameShape && name.trim() === item.displayName;
  const [expectedRevision, setExpectedRevision] = useState(item.revision);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [pending, setPending] = useState<ProfileMutation | null>(null);
  const [instructions, setInstructions] = useState("");
  const [instructionsRevision, setInstructionsRevision] = useState<number | null>(null);
  const [savedInstructions, setSavedInstructions] = useState("");
  const [instructionsAttempt, setInstructionsAttempt] = useState(0);
  const [computerSettings, setComputerSettings] = useState<BotComputerSettings | null>(null);
  const [computerLoading, setComputerLoading] = useState(false);
  const settingsAbort = useRef<AbortController | null>(null);
  const computerAbort = useRef<AbortController | null>(null);
  const wasVisible = useRef(false);

  // Reset subpage cleanly whenever the sheet opens with an explicit initialPage.
  useEffect(() => {
    if (visible && !wasVisible.current) {
      setError(null);
      setConflict(false);
      setExpectedRevision(pending?.expectedRevision ?? item.revision);
      setName(pending?.type === "update" ? pending.displayName : item.displayName);
      setAvatar(pending?.type === "update" ? pending.avatar : item.avatar);
      setAccessoryDraft(pending?.type === "update" ? pendingAccessory.current : undefined);
      setInstructionsAttempt(0);
      setInstructionsRevision(null);
      setPage(initialPage);
    }
    wasVisible.current = visible;
  }, [initialPage, item.avatar, item.displayName, item.revision, pending, visible]);

  useEffect(() => {
    if (typeof page !== "string" && item.state !== "ready") setPage("menu");
  }, [item.state, page]);

  useEffect(() => {
    if (!visible || page !== "instructions" || !instructionsAvailable) return;
    const controller = new AbortController();
    settingsAbort.current = controller;
    setError(null);
    setInstructionsRevision(null);
    void store.personalSettings(item.nodeId, item.botId, undefined, controller.signal).then(
      settings => {
        if (controller.signal.aborted) return;
        setSavedInstructions(settings.instructions);
        if (instructionsAttempt === 0) setInstructions(settings.instructions);
        setInstructionsRevision(settings.revision);
      },
      () => {
        if (!controller.signal.aborted) setError("暂时无法读取使用说明，请重试。");
      },
    );
    return () => controller.abort();
  }, [instructionsAvailable, instructionsAttempt, item.botId, item.nodeId, page, store, visible]);

  useEffect(() => {
    if (!visible || page !== "computer" || !computerSettingsOption) return;
    const controller = new AbortController();
    computerAbort.current = controller;
    setError(null);
    setComputerLoading(true);
    void store.getComputerSettings(controller.signal).then(
      loaded => {
        if (controller.signal.aborted) return;
        setComputerSettings(loaded);
        setComputerLoading(false);
      },
      err => {
        if (controller.signal.aborted) return;
        setComputerLoading(false);
        setError(err instanceof Error ? err.message : "暂时无法读取 Mac 电脑控制设置，请重试。");
      },
    );
    return () => controller.abort();
  }, [computerSettingsOption, page, store, visible]);

  async function updateComputerSettings(patch: { enabled?: boolean; execPolicy?: BotComputerExecPolicy }) {
    if (busyRef.current || !computerSettingsOption) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const updated = await store.setComputerSettings(patch, computerAbort.current?.signal);
      if (!computerAbort.current?.signal.aborted) {
        setComputerSettings(updated);
      }
    } catch (err) {
      if (!computerAbort.current?.signal.aborted) {
        setError(err instanceof Error ? err.message : "保存 Mac 电脑控制设置失败，请重试。");
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function choose(next: SettingsPage) {
    setError(null);
    setConflict(false);
    if (next === "identity" || next === "delete") setExpectedRevision(pending?.expectedRevision ?? item.revision);
    if (next === "identity") {
      setName(pending?.type === "update" ? pending.displayName : item.displayName);
      setAvatar(pending?.type === "update" ? pending.avatar : item.avatar);
      setAccessoryDraft(pending?.type === "update" ? pendingAccessory.current : undefined);
    }
    if (next === "instructions") {
      setInstructionsAttempt(0);
      setInstructionsRevision(null);
    }
    setPage(next);
  }

  function close() {
    if (busyRef.current) return;
    Keyboard.dismiss();
    choose("menu");
    onClose();
  }

  async function mutate(type: ProfileMutation["type"]) {
    if (busyRef.current || conflict || (pending && pending.type !== type)) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    Keyboard.dismiss();
    try {
      if (store.getSnapshot().personal.scope !== scope) return;
      if (!pending && type === "update" && sameProfile) {
        if (!prefsStore || accessory === savedAccessory) return;
        await prefsStore.setAppearance(botPrefKey(item.nodeId, item.botId), { avatar: null, accessory });
        if (store.getSnapshot().personal.scope === scope) onClose();
        return;
      }
      if (!pending) pendingAccessory.current = type === "update" && accessory !== savedAccessory ? accessory : undefined;
      const target = { nodeId: item.nodeId, botId: item.botId, expectedRevision };
      const operationId = pending?.operationId ?? (await store.newPersonalOperationId());
      const body: ProfileMutation =
        pending ??
        (type === "update"
          ? { type, operationId, ...target, displayName: name.trim(), avatar: sameShape ? item.avatar : avatar }
          : { type, operationId, ...target });
      setPending(body);
      const result = await store.mutatePersonalBot(scope, body, pendingAccessory.current);
      if (store.getSnapshot().personal.scope !== scope) return;
      if (result.ok) {
        setPending(null);
        choose("menu");
        if (type === "delete") onDeleted?.();
        onClose();
      } else {
        if (result.status !== undefined && result.status < 500) setPending(null);
        setError(personalBotError(result));
        setConflict(result.code === "revision/conflict");
      }
    } catch {
      setError("暂时无法保存设置，请重试。");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function saveInstructions() {
    const controller = settingsAbort.current;
    if (!controller || controller.signal.aborted || busyRef.current || instructionsRevision === null) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    Keyboard.dismiss();
    try {
      const result = await store.personalSettings(
        item.nodeId,
        item.botId,
        { expectedRevision: instructionsRevision, instructions },
        controller.signal,
      );
      if (!controller.signal.aborted) {
        setInstructions(result.instructions);
        setSavedInstructions(result.instructions);
        setInstructionsRevision(result.revision);
        choose("menu");
      }
    } catch {
      if (!controller.signal.aborted) {
        setError("无法确认使用说明已保存。请读取最新版本后再提交，当前编辑会保留。");
        setInstructionsRevision(null);
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  if (typeof page !== "string") {
    return visible && platformAccount && item.state === "ready"
      ? <AppConnectionsModal {...page} client={platformAccount} target={item} onClose={() => choose("menu")} />
      : null;
  }

  const validName = name.trim().length > 0 && [...name.trim()].length <= BOT_PERSONAL_MAX_NAME;
  const title = {
    menu: "Bot 设置与详情",
    identity: "名称与头像",
    instructions: "使用说明",
    computer: "Mac 电脑控制",
    delete: "删除个人 Bot",
  }[page];
  const activeComputerEnabled = computerSettings?.enabled ?? computerSettingsOption?.enabled ?? true;
  const activeComputerPolicy = computerSettings?.execPolicy ?? computerSettingsOption?.execPolicy ?? "smart";

  return (
    <CodexSheet
      visible={visible}
      title={title}
      bottomInset={insets.bottom}
      avoidKeyboard
      onClose={close}
      onBack={
        page === "menu"
          ? undefined
          : () => {
              if (!busyRef.current) {
                Keyboard.dismiss();
                choose("menu");
              }
            }
      }
    >
      {page === "menu" ? (
        <View style={{ gap: metrics.space.sm }}>
          {/* Compact Identity Summary + Reconnect */}
          <View
            style={{
              marginHorizontal: metrics.space.xl,
              marginBottom: metrics.space.xs,
              padding: metrics.space.md,
              borderRadius: metrics.radius.card,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.bgElevated,
              flexDirection: "row",
              alignItems: "center",
              gap: metrics.space.md,
            }}
          >
            <BotAvatar avatar={item.avatar} accessory={savedAccessory} name={item.displayName} size={46} />
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text numberOfLines={1} style={text(fonts.body, { color: colors.text, weight: "700" })}>
                {item.displayName}
              </Text>
              <Text numberOfLines={1} style={text(fonts.micro, { color: colors.textSecondary })}>
                {summarySubtitle || "个人 Bot"}
              </Text>
            </View>
            {onReconnect ? (
              <ActionButton
                label="重连"
                size="sm"
                onPress={() => {
                  close();
                  onReconnect();
                }}
              />
            ) : null}
          </View>

          {webCapabilitySummary ? <Hint style={{ marginHorizontal: metrics.space.xl }}>{webCapabilitySummary}</Hint> : null}

          {/* Dual-mode Orca Workbench visibility toggle (ONLY when account has Workbench access) */}
          {workbenchToggle ? (
            <Pressable
              accessibilityRole="switch"
              accessibilityLabel="在工作台显示"
              accessibilityState={{ checked: workbenchToggle.enabled }}
              onPress={workbenchToggle.onToggle}
              style={({ pressed }) => ({
                marginHorizontal: metrics.space.xl,
                paddingHorizontal: metrics.space.md,
                paddingVertical: metrics.space.md,
                borderRadius: metrics.radius.card,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: pressed ? colors.bgRow : colors.bgElevated,
                flexDirection: "row",
                alignItems: "center",
                gap: metrics.space.md,
              })}
            >
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>在工作台显示</Text>
                <Text style={text(fonts.micro, { color: colors.textSecondary })}>
                  开启后在工作台顶部 Bots 折叠区快速进入
                </Text>
              </View>
              <CodexSwitch
                accessibilityLabel="在工作台显示"
                value={workbenchToggle.enabled}
                onValueChange={() => workbenchToggle.onToggle()}
              />
            </Pressable>
          ) : null}

          {item.state === "ready" ? (
            <SheetRow title="名称与头像" note={item.displayName} onPress={() => choose("identity")} />
          ) : null}
          {item.state === "ready" ? (
            instructionsAvailable ? (
              <SheetRow title="使用说明" note="可选 · 指导 Bot 如何回复" onPress={() => choose("instructions")} />
            ) : (
              <Hint style={{ marginHorizontal: metrics.space.xl }}>使用说明需在 Bot 在线对话中编辑。</Hint>
            )
          ) : null}
          {item.state === "ready" && computerSettingsOption ? (
            <SheetRow
              title="Mac 电脑控制"
              note={
                activeComputerEnabled
                  ? `已开启 · ${formatBotComputerExecPolicyLabel(activeComputerPolicy)}`
                  : "已关闭"
              }
              onPress={() => choose("computer")}
            />
          ) : null}
          {item.state === "ready" && platformAccount?.getAuthorizedSession() ? (
            <BotConnectorSettingsRows onOpen={choose} />
          ) : null}
          {deliverablesOption && deliverablesOption.count > 0 ? (
            <SheetRow
              title={`本会话交付物（${deliverablesOption.count}）`}
              note={deliverablesOption.latestName}
              onPress={() => {
                close();
                deliverablesOption.onPress();
              }}
            />
          ) : null}
          {item.state !== "preparing" && item.state !== "deleting" ? (
            <SheetRow title="删除 Bot" danger onPress={() => choose("delete")} />
          ) : null}
          {pending ? (
            <Hint style={{ marginHorizontal: metrics.space.xl }}>上次更新尚待确认，请打开原操作继续核对。</Hint>
          ) : null}
        </View>
      ) : (
        <View style={{ gap: metrics.space.md, paddingHorizontal: metrics.space.xl }}>
          {page === "identity" ? (
            <>
              <BotIdentityFields
                name={name}
                appearance={{ avatar, accessory }}
                onName={setName}
                onAppearance={next => {
                  setAvatar(next.avatar);
                  setAccessoryDraft(next.accessory);
                }}
                disabled={busy || !!pending}
                onSubmit={validName ? () => void mutate("update") : undefined}
              />
              <ActionButton
                label={busy ? "正在保存…" : pending?.type === "update" ? "重试原请求" : "保存"}
                variant="primary"
                disabled={
                  busy ||
                  conflict ||
                  !validName ||
                  pending?.type === "delete" ||
                  (!pending && sameProfile && accessory === savedAccessory)
                }
                onPress={() => void mutate("update")}
              />
            </>
          ) : null}

          {page === "instructions" ? (
            <>
              <Hint>设置后，Bot 会在后续对话中参考这些说明。留空可清除。</Hint>
              <TextInput
                accessibilityLabel="Bot 使用说明"
                value={instructions}
                onChangeText={setInstructions}
                multiline
                maxLength={BOT_PERSONAL_MAX_INSTRUCTIONS}
                placeholder="例如：先给简要结论，再说明依据"
                placeholderTextColor={colors.textTertiary}
                editable={!busy && instructionsAvailable && instructionsRevision !== null}
                style={text(fonts.body, {
                  color: colors.text,
                  backgroundColor: colors.bgElevated,
                  textAlignVertical: "top",
                  borderRadius: metrics.radius.card,
                  borderWidth: 1,
                  borderColor: colors.border,
                  minHeight: 120,
                  padding: metrics.space.md,
                })}
              />
              {instructionsAvailable && instructionsRevision === null && error ? (
                <ActionButton label="读取最新说明" onPress={() => setInstructionsAttempt(attempt => attempt + 1)} />
              ) : null}
              {!instructionsAvailable ? (
                <Hint accessibilityLiveRegion="polite">请先打开该 Bot 并保持在线后再编辑使用说明。</Hint>
              ) : null}
              <ActionButton
                label={busy ? "正在保存…" : "保存说明"}
                variant="primary"
                disabled={busy || !instructionsAvailable || instructionsRevision === null || instructions === savedInstructions}
                onPress={() => void saveInstructions()}
              />
            </>
          ) : null}

          {page === "computer" && computerSettingsOption ? (
            <>
              <Pressable
                accessibilityRole="switch"
                accessibilityLabel="允许此 Bot 控制我的 Mac"
                accessibilityState={{ checked: activeComputerEnabled }}
                disabled={busy || computerLoading}
                onPress={() => void updateComputerSettings({ enabled: !activeComputerEnabled })}
                style={({ pressed }) => ({
                  paddingHorizontal: metrics.space.md,
                  paddingVertical: metrics.space.md,
                  borderRadius: metrics.radius.card,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: pressed ? colors.bgRow : colors.bgElevated,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: metrics.space.md,
                  opacity: busy || computerLoading ? 0.65 : 1,
                })}
              >
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>
                    允许此 Bot 控制我的 Mac
                  </Text>
                  <Text style={text(fonts.micro, { color: colors.textSecondary })}>
                    关闭后此 Bot 不挂载 Mac 桌面与命令工具，顶部屏幕入口也会隐藏
                  </Text>
                </View>
                <CodexSwitch
                  accessibilityLabel="允许此 Bot 控制我的 Mac"
                  value={activeComputerEnabled}
                  disabled={busy || computerLoading}
                  onValueChange={next => void updateComputerSettings({ enabled: next })}
                />
              </Pressable>

              {activeComputerEnabled ? (
                <View style={{ gap: metrics.space.sm }}>
                  <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>
                    本机命令授权模式
                  </Text>
                  {BOT_COMPUTER_EXEC_POLICY_OPTIONS.map(option => {
                    const selected = activeComputerPolicy === option.value;
                    return (
                      <Pressable
                        key={option.value}
                        accessibilityRole="radio"
                        accessibilityLabel={option.label}
                        accessibilityState={{ selected }}
                        disabled={busy || computerLoading}
                        onPress={() => {
                          if (!selected) void updateComputerSettings({ execPolicy: option.value });
                        }}
                        style={({ pressed }) => ({
                          paddingHorizontal: metrics.space.md,
                          paddingVertical: metrics.space.md,
                          borderRadius: metrics.radius.card,
                          borderWidth: 1,
                          borderColor: selected ? colors.text : colors.border,
                          backgroundColor: pressed ? colors.bgRow : colors.bgElevated,
                          gap: 4,
                          opacity: busy || computerLoading ? 0.65 : 1,
                        })}
                      >
                        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: metrics.space.sm }}>
                          <Text style={text(fonts.body, { color: colors.text, weight: "600", flex: 1 })}>
                            {option.label}
                          </Text>
                          <Text style={text(fonts.tiny, { color: selected ? colors.online : colors.textTertiary, weight: "600" })}>
                            {selected ? "当前" : ""}
                          </Text>
                        </View>
                        <Text style={text(fonts.micro, { color: colors.textSecondary, lineHeight: Math.round(fonts.micro * 1.45) })}>
                          {option.description}
                        </Text>
                      </Pressable>
                    );
                  })}
                  <Hint>L0 硬禁红线（sudo、钥匙串/私钥路径、破坏性系统命令）在任何模式下都永不放行。</Hint>
                </View>
              ) : (
                <Hint>已关闭此 Bot 的 Mac 电脑控制权限。如需恢复，随时重新打开上方开关即可。</Hint>
              )}
            </>
          ) : null}

          {page === "delete" ? (
            <>
              <View
                style={{
                  padding: metrics.space.md,
                  borderRadius: metrics.radius.card,
                  borderWidth: 1,
                  borderColor: colors.danger,
                  backgroundColor: colors.dangerSoft,
                }}
              >
                <Text style={text(fonts.body, { color: colors.danger, lineHeight: Math.round(fonts.body * 1.48) })}>
                  删除后将立即失去对「{item.displayName}」的访问权限，其对话历史、附件、交付物与定时任务将清除，无法恢复。
                </Text>
              </View>
              <ActionButton
                label={busy ? "正在提交…" : pending?.type === "delete" ? "重试原请求" : "确认删除"}
                variant="danger"
                disabled={busy || conflict || pending?.type === "update"}
                onPress={() => void mutate("delete")}
              />
              <ActionButton label="暂不删除" disabled={busy} onPress={() => choose("menu")} />
            </>
          ) : null}

          {error ? (
            <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: colors.danger })}>
              {error}
            </Text>
          ) : null}
          {conflict ? (
            <ActionButton
              label="读取最新设置"
              disabled={busy}
              onPress={() => {
                void store.refreshPersonalDirectory().then(() => {
                  const latest = store.findPersonalBot(item.nodeId, item.botId);
                  if (!latest || store.getSnapshot().personal.error) return;
                  setExpectedRevision(latest.revision);
                  setConflict(false);
                  setError(null);
                });
              }}
            />
          ) : null}
        </View>
      )}
    </CodexSheet>
  );
}
