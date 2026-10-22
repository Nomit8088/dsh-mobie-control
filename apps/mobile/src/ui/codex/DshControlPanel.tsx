/** Store-connected DSH controls using the current GPT grayscale interaction style. */
import { useEffect, useState } from "react";
import { Alert, Text, View } from "react-native";
import type { ControlModelOption, SessionSettingsPatch } from "@dsh-mobile/protocol";
import { useAppStore, useAppStoreApi } from "../../store/AppStoreProvider.tsx";
import { pendingCreateWorkspace, UNGROUPED_KEY } from "../../store/workspaces.ts";
import { DshConfigBar, DshSelectionSheet, type DshSelectionOption } from "./DshControls.tsx";
import { ActionButton, text } from "./Primitives.tsx";
import { metrics, useCodexColors } from "./tokens.ts";
import { canApplyConfig, commitModelSelection, modelEffortLabel, sameModel, type ModelSelectionScope } from "./model-selection.ts";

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
  const options = (workspaces?.items ?? []).map((workspace) => ({
    id: workspace.workspaceId, label: workspace.title,
    description: `${workspace.path} · ${workspace.sessionCount} 个会话`, selected: !ungrouped && workspace.workspaceId === current?.workspaceId,
  }));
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
      }}
      footer={<ActionButton label="刷新工作区" disabled={!online} onPress={() => void state.refreshWorkspaces()} />} />
  </View>;
}

type ConfigSheet = { scope: ModelSelectionScope } & (
  { kind: "model" | "permission" } | { kind: "reasoning"; model: ControlModelOption }
);

/** Model and thinking effort are chosen together for current and new sessions. */
export function DshSessionConfig({ mode }: { mode: "new" | "session" }) {
  const colors = useCodexColors();
  const store = useAppStoreApi();
  const state = useAppStore((value) => value);
  const [sheet, setSheet] = useState<ConfigSheet | null>(null);
  const online = state.phase.kind === "ready";
  const generation = state.phase.kind === "ready" ? state.phase.generation : null;
  const catalog = state.controlCatalog;
  const settings = mode === "session" ? state.sessionSettings : null;
  const model = mode === "new" ? state.createModel : settings?.model;
  const permission = mode === "new" ? state.createPermission : settings?.permission;
  const modelOption = catalog?.models.find((item) => sameModel(item, model));
  const modelLabel = modelOption?.label ?? model?.model ?? (mode === "new" ? "电脑默认" : "未提供");
  const effortLabel = modelEffortLabel(model);
  const permissionLabel = catalog?.permissions.find((item) => item.id === permission)?.label ?? permission ?? (mode === "new" ? "电脑默认" : "未提供");
  const busy = state.controlsLoading || state.controlsSaving || state.creatingSession || state.sending;
  const blockedSession = mode === "session" && (settings === null || settings.sessionId !== state.activeSessionId || settings.running);
  // Scope is captured when opening, rather than taken from a later render's store.
  const scopeMatches = sheet !== null && sheet.scope.hostId === state.currentHostId &&
    sheet.scope.generation === generation && sheet.scope.sessionId === state.activeSessionId && sheet.scope.mode === mode;
  useEffect(() => {
    if (!online) return;
    void state.refreshControlCatalog();
    if (mode === "session") void state.refreshSessionSettings();
  }, [online, generation, state.currentHostId, state.activeSessionId, mode]);
  useEffect(() => setSheet(null), [state.currentHostId, generation, state.activeSessionId, mode]);

  function open(kind: "model" | "permission"): void {
    const current = store.getState();
    if (current.phase.kind !== "ready") return;
    setSheet({ kind, scope: { hostId: current.currentHostId, generation: current.phase.generation, sessionId: current.activeSessionId, mode } });
  }
  function close(completed: ConfigSheet): void {
    setSheet((current) => current === completed ? null : current);
  }
  async function apply(patch: Omit<SessionSettingsPatch, "sessionId">, scope: ModelSelectionScope): Promise<boolean> {
    const current = store.getState();
    if (!canApplyConfig(current, scope)) return false;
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
  let options: DshSelectionOption[] = [];
  let title = "";
  let subtitle = mode === "new" ? "用于接下来新建的会话。" : "修改当前会话；请等待执行中的回合结束。";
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
  } else if (sheet?.kind === "permission") {
    title = "选择权限";
    subtitle += " 名称与说明由电脑提供，同时定义文件访问范围与审批策略。";
    options = [...defaultOption.map((item) => ({ ...item, selected: !permission })), ...(catalog?.permissions ?? []).map((item) => ({ ...item, selected: item.id === permission, disabled: !catalog?.canSelectPermission || blockedSession }))];
  }
  async function select(id: string): Promise<void> {
    const opened = sheet;
    if (!opened || !canApplyConfig(store.getState(), opened.scope)) return;
    if (opened.kind === "model") {
      if (id === "default") { await commitModel(opened, undefined); return; }
      const current = store.getState();
      const item = current.controlCatalog?.models.find((option) => `model:${option.id}` === id);
      if (current.controlCatalog?.canSelectModel && item) setSheet((value) => value === opened ? { kind: "reasoning", scope: opened.scope, model: item } : value);
    } else if (opened.kind === "reasoning") {
      if (id !== "default" && !id.startsWith("effort:")) return;
      await commitModel(opened, opened.model, id === "default" ? undefined : id.slice("effort:".length));
    } else if (opened.kind === "permission") {
      if (id === "default" && mode === "new") {
        store.getState().setCreatePermission(undefined); close(opened); return;
      }
      const option = store.getState().controlCatalog?.permissions.find((item) => item.id === id);
      if (!option) return;
      Alert.alert("确认切换权限", `${option.label}\n${option.description ?? "将采用电脑端此预设定义的文件访问和审批策略。"}\n${mode === "new" ? "用于接下来新建的会话。" : "应用到当前会话。"}`, [
        { text: "取消", style: "cancel" },
        { text: "确认切换", onPress: () => { void apply({ permission: id }, opened.scope).then((ok) => { if (ok) close(opened); }); } },
      ]);
    }
  }
  return <>
    <DshConfigBar items={[
      { key: "model", label: `模型 · ${modelLabel}${model ? ` · ${effortLabel}` : ""}`, accessibilityLabel: `当前模型：${modelLabel}，思考强度：${model ? effortLabel : "跟随电脑默认"}，选择模型和思考强度`, disabled: !online || busy, onPress: () => open("model") },
      { key: "permission", label: `权限 · ${permissionLabel}`, disabled: !online || busy, onPress: () => open("permission") },
    ]} />
    <DshSelectionSheet visible={scopeMatches} title={title} subtitle={subtitle} options={options} busy={busy}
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
