import { type ReactNode, useEffect, useRef, useState } from "react";
import { Keyboard, Pressable, Text, TextInput, View } from "react-native";
import {
  BOT_PERSONAL_LEGACY_MAX_INSTRUCTIONS,
  BOT_PERSONAL_MAX_INSTRUCTIONS,
  BOT_PERSONAL_MAX_NAME,
  type BotComputerExecPolicy,
  type BotComputerSettings,
  type BotMemoryScope,
  type BotPersonalItem,
  type BotPersonalMutation,
  type BotPersonalSettings,
  type BotPersonaPreset,
} from "@dsh-mobile/protocol";
import { botPrefKey, type BotHomePrefsStore } from "../store/bot-home-prefs.ts";
import type { BotStore } from "../store/bot-store.ts";
import { useAppStore } from "../store/AppStoreProvider.tsx";
import { botAvatarPreset } from "../theme/appearance-identity.ts";
import type { BotAvatarAccessory } from "../theme/bot-appearance.ts";
import { BotIdentityFields } from "../ui/codex/BotAppearancePicker.tsx";
import { BotAvatar } from "../ui/codex/BotAvatar.tsx";
import { BotTaskPushSettings } from "../ui/codex/BotTaskPushSettings.tsx";
import { BotPushSettings } from "../ui/codex/BotPushSettings.tsx";
import {
  BOT_COMPUTER_EXEC_POLICY_OPTIONS,
  formatBotComputerExecPolicyLabel,
} from "../ui/codex/bot-ui-helpers.ts";
import {
  instructionsSavePayload,
  memoryMenuNote,
  memorySavePayload,
  personaMenuNote,
  type PersonalSettingsSummaryStatus,
} from "../ui/codex/personal-settings-view.ts";
import { CodexSwitch } from "../ui/codex/Controls.tsx";
import { ActionButton, Hint, text } from "../ui/codex/Primitives.tsx";
import { SheetRow } from "../ui/codex/Sheet.tsx";
import { PersonaPresetRadioList } from "../ui/codex/PersonaPresetRadioList.tsx";
import { personalBotError } from "../ui/codex/personal-bot-view.ts";
import { metrics, useCodexColors, useCodexFonts } from "../ui/codex/tokens.ts";
import { ChevronRightIcon, ConnectorsIcon, FolderIcon, GearIcon, LaptopIcon, PencilIcon, SparkIcon, ThinkIcon, ChatBubbleIcon } from "../ui/codex/icons.tsx";
import { ConnectorPage } from "./connector-ui.tsx";
import { AppConnectionsModal, BotConnectorSettingsRows, type BotConnectorRoute } from "./AppConnectionsScreen.tsx";
import { BotSpacePolicyPanel } from "./BotSpacePolicyPanel.tsx";

type PersonalBotSettingsPage = "menu" | "identity" | "instructions" | "memory" | "computer" | "spaces" | "resources" | "devices" | "more" | "delete";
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

export interface BotTasksMenuOption {
  readonly subtitle: string;
  readonly onPress: () => void;
}

export function PersonalBotSettings({
  visible,
  taskCenterOpen = false,
  item,
  scope,
  store,
  prefsStore,
  savedAccessory,
  instructionsAvailable,
  agentProfileAvailable = false,
  onOpenMemory,
  onOpenSpaces,
  legacyMemoryNote,
  onOpenSkills,
  skillsSubtitle,
  computerSettingsOption,
  dshAuthorized = false,
  initialPage = "menu",
  summarySubtitle,
  webCapabilitySummary,
  onReconnect,
  showReconnect = false,
  workbenchToggle,
  tasksOption,
  deliverablesOption,
  onDeleted,
  onSettingsLoaded,
  onClose,
}: {
  visible: boolean;
  taskCenterOpen?: boolean;
  item: BotPersonalItem;
  scope: number;
  store: BotStore;
  prefsStore: BotHomePrefsStore | null;
  savedAccessory: BotAvatarAccessory | null;
  instructionsAvailable: boolean;
  agentProfileAvailable?: boolean;
  onOpenMemory?: ((scope: BotMemoryScope) => void) | undefined;
  /** P7: opens the space, memory and knowledge manager of the connected Bot (only when spaces are negotiated). */
  onOpenSpaces?: (() => void) | undefined;
  /** P7: replaces the L1/L2 notes when spaces are negotiated (legacy memory is unclassified and never injected). */
  legacyMemoryNote?: string | undefined;
  onOpenSkills?: (() => void) | undefined;
  skillsSubtitle?: string | undefined;
  computerSettingsOption?: BotComputerSettingsOption | undefined;
  dshAuthorized?: boolean;
  initialPage?: PersonalBotSettingsPage | undefined;
  summarySubtitle?: string;
  webCapabilitySummary?: string | undefined;
  showReconnect?: boolean;
  onReconnect?: (() => void) | undefined;
  workbenchToggle?: BotWorkbenchToggleOption | undefined;
  tasksOption?: BotTasksMenuOption | undefined;
  deliverablesOption?: BotDeliverablesMenuOption | undefined;
  onDeleted?: (() => void) | undefined;
  /** Called with every successfully read or saved profile, e.g. to refresh the chat persona row. */
  onSettingsLoaded?: ((settings: BotPersonalSettings) => void) | undefined;
  onClose: () => void;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const ready = item.state === "ready";
  const memoryEditable = ready && instructionsAvailable && agentProfileAvailable;
  const canDelete = item.state !== "preparing" && item.state !== "deleting" && item.state !== "deleted";
  const platformAccount = useAppStore(state => state.deps.platformAccount);
  const connectors = ready && !!platformAccount?.getAuthorizedSession();
  const policies = connectors && store.spacePolicies.available;
  const resources = ready && (onOpenSpaces || policies);
  const devices = connectors || (ready && computerSettingsOption) || webCapabilitySummary;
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
  const [personaPreset, setPersonaPreset] = useState<BotPersonaPreset>("default");
  const [savedPersonaPreset, setSavedPersonaPreset] = useState<BotPersonaPreset>("default");
  const [memoryEnabled, setMemoryEnabled] = useState(true);
  const [savedMemoryEnabled, setSavedMemoryEnabled] = useState(true);
  const [inheritAccountMemory, setInheritAccountMemory] = useState(true);
  const [savedInheritAccountMemory, setSavedInheritAccountMemory] = useState(true);
  // Menu subtitles only show saved* values after a successful read (summary or editor).
  const [summaryStatus, setSummaryStatus] = useState<PersonalSettingsSummaryStatus>("loading");
  const preserveDraft = useRef(false);
  const [instructionsAttempt, setInstructionsAttempt] = useState(0);
  const [computerSettings, setComputerSettings] = useState<BotComputerSettings | null>(null);
  const [computerLoading, setComputerLoading] = useState(false);
  const settingsAbort = useRef<AbortController | null>(null);
  const computerAbort = useRef<AbortController | null>(null);
  // Highest settings revision applied to saved*; a late summary read never overwrites newer values.
  const latestSettingsRevision = useRef(0);
  const onSettingsLoadedRef = useRef(onSettingsLoaded);
  onSettingsLoadedRef.current = onSettingsLoaded;
  const wasVisible = useRef(false);

  function applySavedSettings(settings: BotPersonalSettings, fallback?: {
    personaPreset: BotPersonaPreset;
    memoryEnabled: boolean;
    inheritAccountMemory: boolean;
  }) {
    const loaded = {
      personaPreset: settings.personaPreset ?? fallback?.personaPreset ?? "default",
      memoryEnabled: settings.memoryEnabled ?? fallback?.memoryEnabled ?? true,
      inheritAccountMemory: settings.inheritAccountMemory ?? fallback?.inheritAccountMemory ?? true,
    };
    latestSettingsRevision.current = Math.max(latestSettingsRevision.current, settings.revision);
    setSavedInstructions(settings.instructions);
    setSavedPersonaPreset(loaded.personaPreset);
    setSavedMemoryEnabled(loaded.memoryEnabled);
    setSavedInheritAccountMemory(loaded.inheritAccountMemory);
    setSummaryStatus("ready");
    onSettingsLoadedRef.current?.({ ...settings, ...loaded });
    return loaded;
  }

  // Reset subpage cleanly whenever settings open with an explicit initialPage.
  useEffect(() => {
    if (visible && !wasVisible.current) {
      setError(null);
      setConflict(false);
      setExpectedRevision(pending?.expectedRevision ?? item.revision);
      setName(pending?.type === "update" ? pending.displayName : item.displayName);
      setAvatar(pending?.type === "update" ? pending.avatar : item.avatar);
      setAccessoryDraft(pending?.type === "update" ? pendingAccessory.current : undefined);
      preserveDraft.current = false;
      setInstructionsAttempt(0);
      setInstructionsRevision(null);
      setPage(initialPage);
    }
    wasVisible.current = visible;
  }, [initialPage, item.avatar, item.displayName, item.revision, pending, visible]);

  useEffect(() => {
    if (typeof page !== "string" && (!connectors || (page.initialConnectorId === "dsh" && !dshAuthorized))) setPage("devices");
    if ((page === "spaces" && !policies) || (page === "resources" && !resources)
      || (page === "devices" && !devices) || (page === "computer" && (!ready || !computerSettingsOption))
      || (page === "identity" && !ready) || (page === "delete" && !canDelete)) setPage("menu");
  }, [canDelete, computerSettingsOption, connectors, devices, dshAuthorized, page, policies, ready, resources]);

  useEffect(() => {
    latestSettingsRevision.current = 0;
    setSummaryStatus("loading");
  }, [item.botId, item.nodeId]);

  // Menu summary: read once per open (any page) so the menu subtitles reflect stored values.
  // Uses its own controller; the editor read below owns settingsAbort, which saving depends on.
  useEffect(() => {
    if (!visible || !memoryEditable) return;
    const controller = new AbortController();
    setSummaryStatus(status => (status === "ready" ? status : "loading"));
    void store.personalSettings(item.nodeId, item.botId, undefined, controller.signal).then(
      settings => {
        if (controller.signal.aborted || settings.revision < latestSettingsRevision.current) return;
        applySavedSettings(settings);
      },
      () => {
        if (!controller.signal.aborted) setSummaryStatus(status => (status === "ready" ? status : "failed"));
      },
    );
    return () => controller.abort();
  }, [memoryEditable, item.botId, item.nodeId, store, visible]);

  // Editor read for the persona/instructions page and the memory settings page.
  useEffect(() => {
    if (!visible || !ready || !instructionsAvailable || (page !== "instructions" && !(page === "memory" && memoryEditable))) return;
    const controller = new AbortController();
    settingsAbort.current = controller;
    setError(null);
    setInstructionsRevision(null);
    void store.personalSettings(item.nodeId, item.botId, undefined, controller.signal).then(
      settings => {
        if (controller.signal.aborted) return;
        const loaded = applySavedSettings(settings);
        if (!preserveDraft.current) {
          setInstructions(settings.instructions);
          setPersonaPreset(loaded.personaPreset);
          setMemoryEnabled(loaded.memoryEnabled);
          setInheritAccountMemory(loaded.inheritAccountMemory);
        }
        setInstructionsRevision(settings.revision);
      },
      () => {
        if (!controller.signal.aborted) {
          setError(page === "memory" ? "暂时无法读取记忆设置，请重试。" : "暂时无法读取使用说明，请重试。");
        }
      },
    );
    return () => controller.abort();
  }, [ready, memoryEditable, instructionsAvailable, instructionsAttempt, item.botId, item.nodeId, page, store, visible]);

  useEffect(() => {
    if (!visible || !ready || page !== "computer" || !computerSettingsOption) return;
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
  }, [!!computerSettingsOption, ready, page, store, visible]);

  async function updateComputerSettings(patch: { enabled?: boolean; execPolicy?: BotComputerExecPolicy }) {
    if (!ready || busyRef.current || !computerSettingsOption) return;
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
    if (next === "instructions" || next === "memory") {
      preserveDraft.current = false;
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
    if ((type === "delete" ? !canDelete : !ready) || busyRef.current || conflict || (pending && pending.type !== type)) return;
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

  // Each page submits only its own fields; disabledSkillIds stays owned by the Skills page.
  async function saveSettings(kind: "instructions" | "memory") {
    const controller = settingsAbort.current;
    if (!controller || controller.signal.aborted || busyRef.current || instructionsRevision === null) return;
    if (!ready || !instructionsAvailable || (kind === "memory" && !memoryEditable)) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    Keyboard.dismiss();
    try {
      const payload = kind === "instructions"
        ? instructionsSavePayload({ expectedRevision: instructionsRevision, instructions, personaPreset, agentProfileAvailable })
        : memorySavePayload({ expectedRevision: instructionsRevision, memoryEnabled, inheritAccountMemory });
      const result = await store.personalSettings(
        item.nodeId,
        item.botId,
        payload,
        controller.signal,
      );
      if (!controller.signal.aborted) {
        // Fields this page did not submit fall back to the last read values, never to drafts.
        const saved = applySavedSettings(result, kind === "instructions"
          ? { personaPreset, memoryEnabled: savedMemoryEnabled, inheritAccountMemory: savedInheritAccountMemory }
          : { personaPreset: savedPersonaPreset, memoryEnabled, inheritAccountMemory });
        setInstructions(result.instructions);
        setPersonaPreset(saved.personaPreset);
        setMemoryEnabled(saved.memoryEnabled);
        setInheritAccountMemory(saved.inheritAccountMemory);
        setInstructionsRevision(result.revision);
        if (page === initialPage) onClose();
        else choose("menu");
      }
    } catch {
      if (!controller.signal.aborted) {
        preserveDraft.current = true;
        setError(kind === "instructions"
          ? "无法确认使用说明已保存。请读取最新版本后再提交，当前编辑会保留。"
          : "无法确认记忆设置已保存。请读取最新设置后再提交，当前选择会保留。");
        setInstructionsRevision(null);
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  // The task center renders inside chat. Hide this native modal while keeping its navigation state.
  if (!visible || taskCenterOpen) return null;
  if (typeof page !== "string") {
    return connectors && platformAccount && (page.initialConnectorId !== "dsh" || dshAuthorized)
      ? <AppConnectionsModal {...page} client={platformAccount} target={item} onClose={() => choose("devices")} />
      : null;
  }

  const validName = name.trim().length > 0 && [...name.trim()].length <= BOT_PERSONAL_MAX_NAME;
  const maxInstructionsLen = agentProfileAvailable ? BOT_PERSONAL_MAX_INSTRUCTIONS : BOT_PERSONAL_LEGACY_MAX_INSTRUCTIONS;
  const instructionsDirty =
    instructions !== savedInstructions || (agentProfileAvailable && personaPreset !== savedPersonaPreset);
  const memoryDirty = memoryEnabled !== savedMemoryEnabled || inheritAccountMemory !== savedInheritAccountMemory;
  const editorLocked = busy || !ready || !instructionsAvailable || instructionsRevision === null;
  const settingsSummary = {
    status: summaryStatus,
    personaPreset: savedPersonaPreset,
    memoryEnabled: savedMemoryEnabled,
    inheritAccountMemory: savedInheritAccountMemory,
  };
  const title = {
    menu: "Bot 设置",
    devices: "应用与设备",
    resources: "空间与知识库",
    more: "更多设置",
    identity: "名称与头像",
    instructions: agentProfileAvailable ? "人格与指令" : "使用说明",
    memory: "记忆",
    computer: "Mac 电脑控制",
    spaces: "空间与资源",
    delete: "删除个人 Bot",
  }[page];
  const activeComputerEnabled = computerSettings?.enabled ?? computerSettingsOption?.enabled ?? true;
  const activeComputerPolicy = computerSettings?.execPolicy ?? computerSettingsOption?.execPolicy ?? "smart";

  const summary = summarySubtitle || {
    preparing: "准备中", ready: "就绪", failed: "创建失败", disabled: "已停用", deleting: "删除中", deleted: "已删除",
  }[item.state];
  const reconnect = onReconnect ? <ActionButton label="重连" size="sm" onPress={onReconnect} /> : null;
  const parent = page === "delete" ? "more" : page === "computer" ? "devices" : page === "spaces" ? "resources" : "menu";
  function back() {
    if (busyRef.current) return;
    if (page === initialPage || page === "menu") return close();
    Keyboard.dismiss();
    choose(parent);
  }

  return (
    <ConnectorPage key={page} title={title} onBack={back}>
      {page === "menu" ? (
        <>
          <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.md }}>
            <Pressable accessibilityRole={ready ? "button" : undefined} accessibilityHint={ready ? "编辑名称与头像" : undefined}
              disabled={!ready} onPress={() => choose("identity")}
              style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: metrics.space.md, minHeight: 60 }}>
              <BotAvatar avatar={item.avatar} accessory={savedAccessory} name={item.displayName} size={52} />
              <View style={{ flex: 1, gap: 3 }}>
                <Text numberOfLines={1} style={text(fonts.header, { color: colors.text, weight: "700" })}>{item.displayName}</Text>
                <Text numberOfLines={2} style={text(fonts.small, { color: colors.textSecondary })}>{summary}</Text>
              </View>
              {ready ? <PencilIcon color={colors.textSecondary} /> : null}
            </Pressable>
            {showReconnect ? reconnect : null}
          </View>
          {ready && (instructionsAvailable || onOpenMemory) ? (
            <SettingsGroup title="个性化">
              {instructionsAvailable ? <SettingsRow icon={ChatBubbleIcon} title={agentProfileAvailable ? "人格与指令" : "使用说明"}
                note={agentProfileAvailable && summaryStatus === "ready" ? personaMenuNote(true, settingsSummary).split(" · ")[0] : undefined}
                onPress={() => choose("instructions")} /> : null}
              {memoryEditable || onOpenMemory ? <SettingsRow icon={ThinkIcon} title="记忆"
                note={memoryEditable && summaryStatus === "ready" ? memoryMenuNote(settingsSummary).split(" · ")[0] : undefined}
                onPress={() => choose("memory")} /> : null}
            </SettingsGroup>
          ) : null}
          {(ready && onOpenSkills) || resources || devices ? (
            <SettingsGroup title="能力与资源">
              {ready && onOpenSkills ? <SettingsRow icon={SparkIcon} title="技能" note={skillsSubtitle} onPress={onOpenSkills} /> : null}
              {resources ? <SettingsRow icon={FolderIcon} title="空间与知识库" onPress={() => choose("resources")} /> : null}
              {devices ? <SettingsRow icon={ConnectorsIcon} title="应用与设备" onPress={() => choose("devices")} /> : null}
            </SettingsGroup>
          ) : null}
          {ready && <BotPushSettings nodeId={item.nodeId} botId={item.botId} />}
          {ready && <BotTaskPushSettings nodeId={item.nodeId} botId={item.botId} />}
          <SettingsGroup title="通用">
            {workbenchToggle ? <SettingsRow icon={LaptopIcon} title="在工作台显示" toggle={workbenchToggle} onPress={workbenchToggle.onToggle} /> : null}
            <SettingsRow icon={GearIcon} title="更多设置" onPress={() => choose("more")} />
          </SettingsGroup>
          {pending ? <Hint>上次更新尚待确认，请打开原操作继续核对。</Hint> : null}
        </>
      ) : (
        <View style={{ gap: metrics.space.md }}>
          {page === "more" ? (
            <>
              <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>运行状态与模型</Text>
              <Hint>{summary}</Hint>
              {reconnect}
              {ready && tasksOption ? <SheetRow title="任务中心" note={tasksOption.subtitle} onPress={tasksOption.onPress} /> : null}
              {deliverablesOption && deliverablesOption.count > 0 ? (
                <SheetRow title={`本会话交付物（${deliverablesOption.count}）`} note={deliverablesOption.latestName}
                  onPress={deliverablesOption.onPress} />
              ) : null}
              {canDelete ? <View style={{ marginTop: metrics.space.xl }}>
                <SheetRow title="删除 Bot" danger onPress={() => choose("delete")} />
              </View> : null}
            </>
          ) : null}
          {page === "devices" ? (
            <>
              {connectors ? <BotConnectorSettingsRows onOpen={choose} dshAuthorized={dshAuthorized} /> : null}
              {ready && computerSettingsOption ? <SheetRow title="Mac 电脑控制"
                note={activeComputerEnabled ? `已开启 · ${formatBotComputerExecPolicyLabel(activeComputerPolicy)}` : "已关闭"}
                onPress={() => choose("computer")} /> : null}
              {webCapabilitySummary ? <Hint>{webCapabilitySummary}</Hint> : null}
            </>
          ) : null}
          {page === "resources" && ready ? (
            <>
              {onOpenSpaces ? <SheetRow title="空间、记忆与知识库" note="归类旧记忆、管理各空间记忆与知识库" onPress={onOpenSpaces} /> : null}
              {policies ? <SheetRow title="空间与资源" note="个人空间、研发空间及其绑定的知识库、电脑和连接器" onPress={() => choose("spaces")} /> : null}
            </>
          ) : null}
          {page === "identity" && ready ? (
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
              {agentProfileAvailable ? (
                <View style={{ gap: metrics.space.xs }}>
                  <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>人格预设</Text>
                  <PersonaPresetRadioList value={personaPreset} disabled={editorLocked} onChange={setPersonaPreset} />
                </View>
              ) : null}

              <View style={{ gap: 4 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                  <Text style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>自定义使用说明</Text>
                  <Text style={text(fonts.micro, { color: colors.textTertiary })}>
                    {`${instructions.length} / ${maxInstructionsLen}`}
                  </Text>
                </View>
                <Hint>设置后，Bot 会在后续对话中参考这些说明（节点安全底线始终优先）。留空可清除。</Hint>
                <TextInput
                  accessibilityLabel="Bot 使用说明"
                  value={instructions}
                  onChangeText={setInstructions}
                  multiline
                  maxLength={maxInstructionsLen}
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
                    minHeight: 132,
                    padding: metrics.space.md,
                  })}
                />
              </View>

              {instructionsAvailable && instructionsRevision === null && error ? (
                <ActionButton label="读取最新说明" onPress={() => setInstructionsAttempt(attempt => attempt + 1)} />
              ) : null}
              {!instructionsAvailable ? (
                <Hint accessibilityLiveRegion="polite">请先打开该 Bot 并保持在线后再编辑使用说明。</Hint>
              ) : null}
              <ActionButton
                label={busy ? "正在保存…" : agentProfileAvailable ? "保存人格与说明" : "保存说明"}
                variant="primary"
                disabled={editorLocked || !instructionsDirty}
                onPress={() => void saveSettings("instructions")}
              />
            </>
          ) : null}

          {page === "memory" ? (
            <>
              {ready && onOpenMemory ? (
                <View>
                  <SheetRow title="我的记忆" note={`账号共享（L1）· ${legacyMemoryNote ?? "跨 Bot 的称呼、偏好与长期背景"}`}
                    onPress={() => !busyRef.current && onOpenMemory("account")} />
                  <SheetRow title="专属记忆" note={`当前 Bot（L2）· ${legacyMemoryNote ?? "仅本 Bot 生效的工作记忆与项目背景"}`}
                    onPress={() => !busyRef.current && onOpenMemory("bot")} />
                </View>
              ) : null}
              {!memoryEditable ? (
                !onOpenMemory || !ready ? <Hint>当前无法管理记忆，请检查连接与权限。</Hint> : null
              ) : instructionsRevision === null ? (
                error ? <ActionButton label="重新读取记忆设置" onPress={() => setInstructionsAttempt(attempt => attempt + 1)} />
                  : <Hint>正在读取记忆设置…</Hint>
              ) : (
                <>
                  <Pressable
                    accessibilityRole="switch"
                    accessibilityLabel="自动记忆"
                    accessibilityState={{ checked: memoryEnabled }}
                    disabled={editorLocked}
                    onPress={() => setMemoryEnabled(v => !v)}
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
                      opacity: editorLocked ? 0.65 : 1,
                    })}
                  >
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>自动记忆</Text>
                      <Text style={text(fonts.micro, { color: colors.textSecondary })}>
                        允许此 Bot 在对话中记录重要偏好、决定与工作记忆（敏感密钥会自动拦截）
                      </Text>
                    </View>
                    <CodexSwitch
                      accessibilityLabel="自动记忆"
                      value={memoryEnabled}
                      disabled={editorLocked}
                      onValueChange={setMemoryEnabled}
                    />
                  </Pressable>

                  <Pressable
                    accessibilityRole="switch"
                    accessibilityLabel="使用账号记忆"
                    accessibilityState={{ checked: inheritAccountMemory }}
                    disabled={editorLocked}
                    onPress={() => setInheritAccountMemory(v => !v)}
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
                      opacity: editorLocked ? 0.65 : 1,
                    })}
                  >
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text style={text(fonts.body, { color: colors.text, weight: "600" })}>使用账号记忆</Text>
                      <Text style={text(fonts.micro, { color: colors.textSecondary })}>
                        关闭后此 Bot 将不再读取你在「我的记忆」中保存的跨 Bot 通用信息
                      </Text>
                    </View>
                    <CodexSwitch
                      accessibilityLabel="使用账号记忆"
                      value={inheritAccountMemory}
                      disabled={editorLocked}
                      onValueChange={setInheritAccountMemory}
                    />
                  </Pressable>

                  <ActionButton
                    label={busy ? "正在保存…" : "保存记忆设置"}
                    variant="primary"
                    disabled={editorLocked || !agentProfileAvailable || !memoryDirty}
                    onPress={() => void saveSettings("memory")}
                  />
                </>
              )}
            </>
          ) : null}

          {page === "computer" && ready && computerSettingsOption ? (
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

          {page === "spaces" && policies ? (
            <BotSpacePolicyPanel store={store} nodeId={item.nodeId} botId={item.botId}
              client={platformAccount} registrationId={store.registrationId()} />
          ) : null}

          {page === "delete" && canDelete ? (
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
              <ActionButton label="暂不删除" disabled={busy} onPress={back} />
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
    </ConnectorPage>
  );
}

export function SettingsGroup({ title, children }: { title: string; children: ReactNode }) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <View style={{ gap: metrics.space.xs }}>
      <Text accessibilityRole="header" style={text(fonts.small, { color: colors.textSecondary, weight: "600" })}>{title}</Text>
      <View style={{ backgroundColor: colors.bgElevated, borderRadius: metrics.radius.card, overflow: "hidden" }}>{children}</View>
    </View>
  );
}

export function SettingsRow({ icon: Icon, title, note, onPress, toggle }: {
  icon: typeof GearIcon;
  title: string;
  note?: string | undefined;
  onPress: () => void;
  toggle?: BotWorkbenchToggleOption;
}) {
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  return (
    <Pressable accessibilityRole={toggle ? "switch" : "button"} accessibilityState={toggle ? { checked: toggle.enabled } : {}}
      onPress={onPress} style={({ pressed }) => ({
        minHeight: 48, flexDirection: "row", alignItems: "center", paddingHorizontal: metrics.space.md,
        gap: metrics.space.md, backgroundColor: pressed ? colors.bgRow : colors.bgElevated,
      })}>
      <Icon size={19} color={colors.textSecondary} />
      <Text style={text(fonts.body, { color: colors.text, weight: "600", flex: 1 })}>{title}</Text>
      {note ? <Text numberOfLines={1} style={text(fonts.small, { color: colors.textSecondary, maxWidth: "45%" })}>{note}</Text> : null}
      {toggle ? <View pointerEvents="none" importantForAccessibility="no-hide-descendants">
        <CodexSwitch accessibilityLabel={title} value={toggle.enabled} onValueChange={onPress} />
      </View> : <ChevronRightIcon color={colors.textTertiary} />}
    </Pressable>
  );
}
