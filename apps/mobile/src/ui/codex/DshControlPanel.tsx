/** Store-connected DSH controls using the current GPT grayscale interaction style. */
import { useEffect, useState } from "react";
import { Alert, Text, View } from "react-native";
import type { ControlModelOption } from "@dsh-mobile/protocol";
import { useAppStore, useAppStoreApi } from "../../store/AppStoreProvider.tsx";
import { isPendingRespondable } from "../../store/logic.ts";
import { pendingCreateWorkspace, UNGROUPED_KEY, workspaceActivity } from "../../store/workspaces.ts";
import { DshConfigBar, DshSelectionSheet, type DshSelectionOption } from "./DshControls.tsx";
import {
  InfoIcon,
  PermissionAutoReviewIcon,
  PermissionFullAccessIcon,
  PermissionReadOnlyIcon,
  PermissionWorkspaceWriteIcon,
} from "./icons.tsx";
import { NativeSelectSheet, type NativeSelectRow } from "./NativeSelectSheet.tsx";
import {
  permissionPresetConfirmation,
  permissionPresetLabel,
  permissionPresetRows,
  type PermissionPresetRow,
  type PermissionPresetGlyph,
} from "./permission-labels.ts";
import { ActionButton, text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";
import { canApplyConfig, commitModelSelection, modelEffortLabel, sameModel, type ModelSelectionScope } from "./model-selection.ts";
import { workspaceActivityBadges } from "./view-model.ts";
import { WorkspaceActivityBadges } from "./WorkspaceRail.tsx";

/**
 * Glyph for one permission preset. Unknown Host presets get no icon, matching the
 * desktop client, which also only draws the glyphs it ships.
 */
function permissionPresetIcon(glyph: PermissionPresetGlyph | undefined, color: string) {
  switch (glyph) {
    case "shield-check":
      return <PermissionReadOnlyIcon size={18} color={color} />;
    case "shield-edit":
      return <PermissionWorkspaceWriteIcon size={18} color={color} />;
    case "shield-alert":
      return <PermissionFullAccessIcon size={18} color={color} />;
    case "auto":
      return <PermissionAutoReviewIcon size={18} color={color} />;
    default:
      return undefined;
  }
}

/** Sheet rows for the permission picker, with the new-session default row first. */
function permissionSelectRows(
  rows: readonly PermissionPresetRow[],
  options: {
    color: string;
    current: string | undefined;
    withDefaultRow: boolean;
    disabled: boolean;
    /** The default row is a local-only choice, so it follows a weaker gate. */
    defaultRowDisabled: boolean;
  },
): NativeSelectRow[] {
  const mapped: NativeSelectRow[] = rows.map((row) => {
    const icon = permissionPresetIcon(row.glyph, options.color);
    return {
      id: row.id,
      label: row.label,
      ...(row.description === undefined ? {} : { description: row.description }),
      ...(icon === undefined ? {} : { icon }),
      ...(row.badge === undefined ? {} : { badge: row.badge }),
      selected: row.id === options.current,
      disabled: options.disabled,
    };
  });
  if (!options.withDefaultRow) return mapped;
  return [
    {
      id: "default",
      label: "跟随电脑默认",
      description: "不在手机上覆盖权限，使用电脑端为新会话配置的默认权限",
      icon: <InfoIcon size={18} color={options.color} />,
      selected: options.current === undefined,
      disabled: options.defaultRowDisabled,
    },
    ...mapped,
  ];
}

/** One current workspace drives both the list and every new conversation. */
export function DshWorkspaceBar() {
  const store = useAppStoreApi();
  const state = useAppStore((value) => value);
  const [open, setOpen] = useState(false);
  const generation = state.phase.kind === "ready" ? state.phase.generation : null;
  useEffect(() => setOpen(false), [state.currentHostId, generation]);
  const workspaces = state.workspaces;
  const online = state.phase.kind === "ready";
  const current = pendingCreateWorkspace(state.createWorkspaceId, workspaces);
  const ungrouped = state.createWorkspaceId === UNGROUPED_KEY;
  const label = ungrouped ? "未分组" : current?.title ?? (workspaces === null ? "电脑默认" : "选择工作区");
  const hasUngrouped = ungrouped || (workspaces !== null && (workspaces.items.length === 0 || state.sessions.some((session) => !workspaces.items.some((workspace) => workspace.workspaceId === session.workspaceId))));
  // Same activity index as the home strip, so both workspace pickers agree about
  // which workspaces are busy (the pending half is exact for every workspace;
  // the running half comes from the host — see `store/workspaces.ts`).
  const activity = workspaceActivity(
    state.sessions,
    Object.values(state.pending).filter((card) => card.status === "pending" || card.status === "submitting" || isPendingRespondable(card)),
    workspaces,
    state.createWorkspaceId,
  );
  const options = (workspaces?.items ?? []).map((workspace) => {
    const rowActivity = activity.byKey.get(workspace.workspaceId);
    const labels = rowActivity === undefined ? [] : workspaceActivityBadges(rowActivity);
    return {
      id: workspace.workspaceId, label: workspace.title,
      description: `${workspace.path} · ${workspace.sessionCount} 个会话`, selected: !ungrouped && workspace.workspaceId === current?.workspaceId,
      ...(labels.length === 0 ? {} : { badges: <WorkspaceActivityBadges activity={rowActivity} />, badgesLabel: labels.join("，") }),
    };
  });
  return <View style={{ paddingVertical: 4 }}>
    <DshConfigBar items={[{
      key: "workspace", label: `工作区 · ${label}`, accessibilityLabel: `当前工作区：${label}，选择工作区`, disabled: !online || state.creatingSession || state.sending,
      onPress: () => { setOpen(true); void state.refreshWorkspaces(); },
    }]} />
    <DshSelectionSheet visible={open} title="选择工作区" subtitle="会话列表与接下来新建的会话都跟随当前工作区。"
      busy={state.workspacesLoading || state.creatingSession || state.sending} error={state.workspacesError ?? (workspaces === null ? "电脑未提供工作区列表，新会话将使用电脑默认目录。" : undefined)}
      options={[...options, ...(hasUngrouped ? [{ id: UNGROUPED_KEY, label: "未分组", description: "没有工作区归属的会话", selected: ungrouped }] : [])]}
      onClose={() => setOpen(false)} onSelect={(id) => {
        const currentState = store.getState();
        if (currentState.currentHostId !== state.currentHostId || currentState.phase.kind !== "ready" || currentState.phase.generation !== generation || currentState.creatingSession || currentState.sending) return;
        if (id !== UNGROUPED_KEY && !currentState.workspaces?.items.some((workspace) => workspace.workspaceId === id)) return;
        state.selectWorkspace(id); setOpen(false);
        // The list follows the selected workspace (§5.8.5), so the new scope has
        // to be read: the rows on screen describe the workspace just left. The
        // store paints a cached page first when it has one, so switching back to
        // a workspace already visited does not wait on the host.
        void state.refreshSessions();
      }}
      footer={<ActionButton label="刷新工作区" disabled={!online} onPress={() => void state.refreshWorkspaces()} />} />
  </View>;
}

type ConfigSheet = { scope: ModelSelectionScope } & (
  { kind: "model" | "permission" | "preset" } | { kind: "reasoning"; model: ControlModelOption }
);

/** Permissions alone may change during a live turn; retain every identity/loading guard. */
function canApplyPermission(state: Parameters<typeof canApplyConfig>[0], scope: ModelSelectionScope): boolean {
  if (scope.mode === "new") return canApplyConfig(state, scope);
  return canApplyConfig({ ...state, sending: false,
    sessionSettings: state.sessionSettings === null ? null : { ...state.sessionSettings, running: false },
  }, scope);
}

/** Model and thinking effort are chosen together for current and new sessions. */
export function DshSessionConfig({ mode, showPreset = false }: { mode: "new" | "session"; showPreset?: boolean }) {
  const colors = useCodexColors();
  const store = useAppStoreApi();
  const state = useAppStore((value) => value);
  const [sheet, setSheet] = useState<ConfigSheet | null>(null);
  const online = state.phase.kind === "ready";
  const generation = state.phase.kind === "ready" ? state.phase.generation : null;
  const catalog = state.controlCatalog;
  const settings = mode === "session" ? state.sessionSettings : null;
  const draftSelection = mode === "new" && state.routes.at(-1)?.name === "draft" ? state.localDraft?.selection : undefined;
  const draftLocked = draftSelection !== undefined;
  const presetId = draftLocked ? draftSelection.preset : state.createPreset;
  const presetLabel = catalog?.presets.find((item) => item.id === presetId)?.label ?? presetId ?? "电脑默认";
  const presetLocked = mode !== "new" || draftLocked;
  const model = mode === "new" ? draftLocked ? draftSelection.model : state.createModel : settings?.model;
  const permission = mode === "new" ? draftLocked ? draftSelection.permission : state.createPermission : settings?.permission;
  const modelOption = catalog?.models.find((item) => sameModel(item, model));
  const modelLabel = modelOption?.label ?? model?.model ?? (mode === "new" ? "电脑默认" : "未提供");
  const effortLabel = modelEffortLabel(model);
  // The Host name is only used when it is genuinely customised; otherwise the
  // localized label wins (see permission-labels.ts).
  const permissionHost = permission === undefined ? undefined : catalog?.permissions.find((item) => item.id === permission);
  const permissionLabel = permission === undefined
    ? (mode === "new" ? "电脑默认" : "未提供")
    : permissionPresetLabel(permission, permissionHost?.label);
  const permissionBusy = state.controlsLoading || state.controlsSaving || state.creatingSession || draftLocked || (mode === "new" && state.sending);
  const busy = permissionBusy || state.sending;
  const unavailableSession = mode === "session" && (settings === null || settings.sessionId !== state.activeSessionId);
  const blockedSession = unavailableSession || (mode === "session" && settings?.running === true);
  // Scope is captured when opening, rather than taken from a later render's store.
  const scopeMatches = sheet !== null && sheet.scope.hostId === state.currentHostId &&
    sheet.scope.generation === generation && sheet.scope.sessionId === state.activeSessionId && sheet.scope.mode === mode &&
    (sheet.scope.draftId === undefined || state.localDraft?.id === sheet.scope.draftId) &&
    (sheet.scope.bindingId === undefined || state.hosts.find((row) => row.binding.hostId === state.currentHostId)?.binding.bindingId === sheet.scope.bindingId);
  useEffect(() => {
    if (!online) return;
    void state.refreshControlCatalog();
    if (mode === "session") void state.refreshSessionSettings();
  }, [online, generation, state.currentHostId, state.activeSessionId, mode]);
  useEffect(() => setSheet(null), [state.currentHostId, generation, state.activeSessionId, mode, draftLocked]);

  function open(kind: "model" | "permission" | "preset"): void {
    const current = store.getState();
    if (current.phase.kind !== "ready" || draftLocked) return;
    setSheet({ kind, scope: { hostId: current.currentHostId, generation: current.phase.generation, sessionId: current.activeSessionId, mode,
      ...(current.localDraft === null ? {} : { draftId: current.localDraft.id }),
      bindingId: current.hosts.find((row) => row.binding.hostId === current.currentHostId)?.binding.bindingId } });
  }
  function close(completed: ConfigSheet): void {
    setSheet((current) => current === completed ? null : current);
  }
  async function apply(patch: { permission: string }, scope: ModelSelectionScope): Promise<boolean> {
    const current = store.getState();
    if (!canApplyPermission(current, scope)) return false;
    if (patch.permission !== undefined && (!current.controlCatalog?.canSelectPermission || !current.controlCatalog.permissions.some((item) => item.id === patch.permission))) return false;
    if (mode === "new") {
      if (patch.permission !== undefined) current.setCreatePermission(patch.permission);
      return true;
    }
    return current.updateSessionSettings(patch);
  }
  async function commitModel(opened: ConfigSheet, draft: ControlModelOption | undefined, effort?: string): Promise<void> {
    const ok = await commitModelSelection({
      getState: store.getState,
      setCreateModel: (selection) => store.getState().setCreateModel(selection),
      updateSessionSettings: (patch) => store.getState().updateSessionSettings(patch),
    }, opened.scope, draft, effort);
    if (ok) close(opened);
  }
  const commonError = state.controlsError ?? (!catalog ? "电脑未提供配置清单。可刷新重试，或更新电脑上的桥接插件。" : undefined);
  const defaultOption = mode === "new" ? [{ id: "default", label: "跟随电脑默认", description: "不覆盖电脑端配置", disabled: blockedSession }] : [];
  const pendingModel = sheet?.kind === "reasoning" ? catalog?.models.find((item) => item.id === sheet.model.id && sameModel(item, sheet.model)) : undefined;
  const permissionDisabled = !catalog?.canSelectPermission || unavailableSession;
  let options: DshSelectionOption[] = [];
  let title = "";
  let subtitle = mode === "new" ? "用于新会话" : blockedSession ? "当前回合结束后可修改" : "用于当前会话";
  if (sheet?.kind === "model") {
    title = "选择模型";
    subtitle += " 点击模型选择思考强度，选定后一起应用。";
    options = [...defaultOption.map((item) => ({ ...item, selected: !model })), ...(catalog?.models ?? []).map((item) => ({
      id: `model:${item.id}`, label: item.label, description: `${item.provider} / ${item.model}`,
      selected: sameModel(item, model), valueLabel: sameModel(item, model) ? effortLabel : "模型默认", disclosure: true,
      disabled: !catalog?.canSelectModel || blockedSession,
    }))];
  } else if (sheet?.kind === "reasoning") {
    title = `${sheet.model.label} · 思考强度`;
    subtitle += pendingModel?.reasoningEfforts?.length ? " 选择后将模型与强度一起应用。" : " 此模型未提供可选强度，使用模型默认。";
    const selectedEffort = sameModel(pendingModel, model) ? model?.reasoningEffort : undefined;
    const disabled = !pendingModel || !catalog?.canSelectModel || blockedSession;
    options = [{ id: "default", label: "模型默认", description: "使用电脑端为该模型配置的默认强度", selected: selectedEffort === undefined, disabled },
      ...[...new Set(pendingModel?.reasoningEfforts ?? [])].map((effort) => ({ id: `effort:${effort}`, label: effort, selected: effort === selectedEffort, disabled }))];
  } else if (sheet?.kind === "preset") {
    title = "选择 Agent 预设";
    options = [{ id: "default", label: "跟随电脑默认", selected: state.createPreset === undefined, disabled: presetLocked },
      ...(catalog?.presets ?? []).map((item) => ({ id: `preset:${item.id}`, label: item.label || item.id,
        description: item.description, selected: state.createPreset === item.id, disabled: presetLocked || !catalog?.canSelectPreset }))];
  }
  // Permission copy always comes from the localized preset table (the Host name
  // wins only when it is genuinely customised); the sheet is the DSH-style picker
  // rather than the generic search sheet.
  const permissionVisible = scopeMatches && sheet?.kind === "permission";
  const permissionRows = permissionVisible
    ? permissionSelectRows(permissionPresetRows(catalog?.permissions), {
      color: colors.textSecondary,
      current: permission,
      withDefaultRow: mode === "new",
      disabled: permissionDisabled,
      defaultRowDisabled: blockedSession,
    })
    : [];
  const permissionSubtitle = `${mode === "new" ? "用于新会话。" : "用于当前会话，运行中也可切换。"} 每一档决定电脑上的文件访问范围与需要你确认的方式。`;
  async function selectPermission(id: string, opened: ConfigSheet): Promise<void> {
    if (id === "default" && mode === "new") {
      if (!canApplyConfig(store.getState(), opened.scope)) return;
      store.getState().setCreatePermission(undefined); close(opened); return;
    }
    const hostOption = store.getState().controlCatalog?.permissions.find((item) => item.id === id);
    // Without a Host catalog nothing is switchable; rows stay disabled, so this
    // only guards a stale callback.
    if (hostOption === undefined) return;
    const confirmation = permissionPresetConfirmation(id, permissionPresetLabel(id, hostOption.label));
    const scopeNote = mode === "new" ? "用于接下来新建的会话。" : "应用到当前会话。";
    Alert.alert(confirmation.title, `${confirmation.message}\n${scopeNote}`, [
      { text: confirmation.cancelLabel, style: "cancel" },
      {
        text: confirmation.confirmLabel,
        style: confirmation.danger ? "destructive" : "default",
        onPress: () => { void apply({ permission: id }, opened.scope).then((ok) => { if (ok) close(opened); }); },
      },
    ]);
  }
  async function select(id: string): Promise<void> {
    const opened = sheet;
    if (!opened || !(opened.kind === "permission" ? canApplyPermission(store.getState(), opened.scope) : canApplyConfig(store.getState(), opened.scope))) return;
    if (opened.kind === "preset") {
      const current = store.getState();
      if (mode !== "new" || current.localDraft?.sessionId !== undefined) return;
      if (id === "default") current.setCreatePreset(undefined);
      else {
        const presetId = id.startsWith("preset:") ? id.slice("preset:".length) : undefined;
        if (!current.controlCatalog?.canSelectPreset || !current.controlCatalog.presets.some((item) => item.id === presetId)) return;
        current.setCreatePreset(presetId);
      }
      close(opened);
    } else if (opened.kind === "model") {
      if (id === "default") { await commitModel(opened, undefined); return; }
      const current = store.getState();
      const item = current.controlCatalog?.models.find((option) => `model:${option.id}` === id);
      if (current.controlCatalog?.canSelectModel && item) setSheet((value) => value === opened ? { kind: "reasoning", scope: opened.scope, model: item } : value);
    } else if (opened.kind === "reasoning") {
      if (id !== "default" && !id.startsWith("effort:")) return;
      await commitModel(opened, opened.model, id === "default" ? undefined : id.slice("effort:".length));
    } else {
      await selectPermission(id, opened);
    }
  }
  return <>
    {draftLocked ? <Text style={text(metrics.font.micro, { color: colors.textTertiary, paddingHorizontal: metrics.space.lg })}>本次发送的配置已确定，进入会话后可调整。</Text> : null}
    <DshConfigBar compact={!showPreset} items={[
      { key: "model", label: `模型 · ${modelLabel}${model ? ` · ${effortLabel}` : ""}`, compactLabel: modelLabel, accessibilityLabel: `当前模型：${modelLabel}，思考强度：${model ? effortLabel : "跟随电脑默认"}，选择模型和思考强度`, disabled: !online || busy, onPress: () => open("model") },
      { key: "permission", label: `权限 · ${permissionLabel}`, compactLabel: permissionLabel,
        icon: permissionPresetIcon(permissionPresetRows(catalog?.permissions).find((row) => row.id === permission)?.glyph, colors.textSecondary) ?? <InfoIcon size={16} color={colors.textSecondary} />,
        accessibilityLabel: `当前权限：${permissionLabel}，选择权限`, disabled: !online || permissionBusy, onPress: () => open("permission") },
      ...(showPreset && mode === "new" ? [{ key: "preset", label: `预设 · ${presetLabel}`, compactLabel: presetLabel,
        accessibilityLabel: `新会话 Agent 预设：${presetLabel}，选择预设`, disabled: !online || busy || presetLocked,
        onPress: () => open("preset") }] : []),
    ]} />
    <NativeSelectSheet visible={permissionVisible} title="选择权限" subtitle={permissionSubtitle}
      rows={permissionRows} busy={permissionBusy} error={commonError} onClose={() => setSheet(null)} onSelect={(id) => { void select(id); }}
      footer={<View style={{ gap: metrics.space.sm }}>
        {unavailableSession ? <Text style={text(13, { color: colors.textSecondary })}>会话配置尚未读取，请刷新电脑配置后重试。</Text> : null}
        <ActionButton label="刷新电脑配置" disabled={!online || permissionBusy} onPress={() => {
          if (!sheet || !permissionVisible) return;
          void store.getState().refreshControlCatalog(); if (mode === "session") void store.getState().refreshSessionSettings();
        }} />
      </View>} />
    <DshSelectionSheet visible={scopeMatches && sheet?.kind !== "permission"} title={title} subtitle={subtitle} options={options} busy={busy}
      showSearch={sheet?.kind !== "reasoning"} onBack={sheet?.kind === "reasoning" ? () => setSheet((value) => value?.kind === "reasoning" ? { kind: "model", scope: value.scope } : value) : undefined}
      error={commonError} onClose={() => setSheet(null)} onSelect={select}
      footer={<View style={{ gap: metrics.space.sm }}>
        {sheet?.kind === "model" || sheet?.kind === "reasoning" ? <Text style={text(13, { color: colors.textSecondary })}>当前模型：{modelLabel} · 思考强度：{model ? effortLabel : "跟随电脑默认"}</Text> : null}
        {sheet?.kind === "reasoning" && !pendingModel ? <Text accessibilityRole="alert" style={text(13, { color: colors.textSecondary })}>此模型已不在电脑配置中，请返回重新选择。</Text> : null}
        {blockedSession ? <Text style={text(13, { color: colors.textSecondary })}>会话忙碌或配置读取中；请等待本回合结束后刷新。</Text> : null}
        <ActionButton label="刷新电脑配置" disabled={!online || busy} onPress={() => {
          if (!sheet || !scopeMatches) return;
          void store.getState().refreshControlCatalog(); if (mode === "session") void store.getState().refreshSessionSettings();
        }} />
      </View>} />
  </>;
}
