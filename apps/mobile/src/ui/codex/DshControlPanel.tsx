/** Store-connected DSH controls using the current GPT grayscale interaction style. */
import { useEffect, useState } from "react";
import { Alert, Text, View } from "react-native";
import type { ModelSelection, SessionSettingsPatch } from "@dsh-mobile/protocol";
import { useAppStore, useAppStoreApi } from "../../store/AppStoreProvider.tsx";
import { pendingCreateWorkspace, UNGROUPED_KEY } from "../../store/workspaces.ts";
import { DshConfigBar, DshSelectionSheet, type DshSelectionOption } from "./DshControls.tsx";
import { ActionButton, text } from "./Primitives.tsx";
import { useCodexColors } from "./tokens.ts";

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

/** Only model, permission and optional model reasoning belong beside the composer. */
export function DshSessionConfig({ mode }: { mode: "new" | "session" }) {
  const colors = useCodexColors();
  const store = useAppStoreApi();
  const state = useAppStore((value) => value);
  const [sheet, setSheet] = useState<"model" | "effort" | "permission" | null>(null);
  const online = state.phase.kind === "ready";
  const catalog = state.controlCatalog;
  const settings = mode === "session" ? state.sessionSettings : null;
  const model = mode === "new" ? state.createModel : settings?.model;
  const permission = mode === "new" ? state.createPermission : settings?.permission;
  const modelOption = catalog?.models.find((item) => item.provider === model?.provider && item.model === model?.model);
  const permissionLabel = catalog?.permissions.find((item) => item.id === permission)?.label ?? permission ?? (mode === "new" ? "电脑默认" : "未提供");
  const busy = state.controlsSaving || state.creatingSession || state.sending;
  const blockedSession = mode === "session" && (settings === null || settings.sessionId !== state.activeSessionId || settings.running);
  useEffect(() => {
    if (!online) return;
    void state.refreshControlCatalog();
    if (mode === "session") void state.refreshSessionSettings();
  }, [online, state.currentHostId, state.activeSessionId, mode]);
  useEffect(() => setSheet(null), [state.currentHostId, state.activeSessionId]);

  async function apply(patch: Omit<SessionSettingsPatch, "sessionId">): Promise<boolean> {
    const current = store.getState();
    if (current.phase.kind !== "ready" || current.controlsSaving || current.creatingSession || current.sending || current.currentHostId !== state.currentHostId || (mode === "session" && current.activeSessionId !== state.activeSessionId)) return false;
    if (mode === "new") {
      if (patch.model) state.setCreateModel(patch.model);
      if (patch.permission !== undefined) state.setCreatePermission(patch.permission);
      return true;
    }
    return state.updateSessionSettings(patch);
  }
  const commonError = state.controlsError ?? (!catalog ? "电脑未提供配置清单。可刷新重试，或更新电脑上的桥接插件。" : undefined);
  const defaultOption = mode === "new" ? [{ id: "default", label: "跟随电脑默认", description: "不覆盖电脑端配置" }] : [];
  let options: DshSelectionOption[] = [];
  let title = "";
  let subtitle = mode === "new" ? "用于接下来新建的会话。" : "修改当前会话；请等待执行中的回合结束。";
  if (sheet === "model") {
    title = "选择模型";
    subtitle += " 模型用于后续请求；DSH 也可能保存为电脑端默认模型。";
    options = [...defaultOption.map((item) => ({ ...item, selected: !model })), ...(catalog?.models ?? []).map((item) => ({ id: item.id, label: item.label, description: `${item.provider} / ${item.model}`, selected: item.provider === model?.provider && item.model === model?.model, disabled: !catalog?.canSelectModel || blockedSession }))];
  } else if (sheet === "effort") {
    title = "推理强度";
    options = [{ id: "default", label: "模型默认", selected: !model?.reasoningEffort, disabled: blockedSession }, ...(modelOption?.reasoningEfforts ?? []).map((id) => ({ id, label: id, selected: id === model?.reasoningEffort, disabled: blockedSession }))];
  } else if (sheet === "permission") {
    title = "选择权限";
    subtitle += " 名称与说明由电脑提供，同时定义文件访问范围与审批策略。";
    options = [...defaultOption.map((item) => ({ ...item, selected: !permission })), ...(catalog?.permissions ?? []).map((item) => ({ ...item, selected: item.id === permission, disabled: !catalog?.canSelectPermission || blockedSession }))];
  }
  async function select(id: string): Promise<void> {
    const current = store.getState();
    if (current.currentHostId !== state.currentHostId || current.phase.kind !== "ready") return;
    if (id === "default" && mode === "new" && sheet !== "effort") {
      if (sheet === "model") state.setCreateModel(undefined);
      if (sheet === "permission") state.setCreatePermission(undefined);
      setSheet(null); return;
    }
    if (sheet === "model") {
      const item = catalog?.models.find((option) => option.id === id);
      if (item && await apply({ model: { provider: item.provider, model: item.model } })) setSheet(null);
    } else if (sheet === "effort" && model) {
      const selection: ModelSelection = { provider: model.provider, model: model.model, ...(id === "default" ? {} : { reasoningEffort: id }) };
      if (await apply({ model: selection })) setSheet(null);
    } else if (sheet === "permission") {
      const option = catalog?.permissions.find((item) => item.id === id);
      Alert.alert("确认切换权限", `${option?.label ?? id}\n${option?.description ?? "将采用电脑端此预设定义的文件访问和审批策略。"}\n${mode === "new" ? "用于接下来新建的会话。" : "应用到当前会话。"}`, [
        { text: "取消", style: "cancel" },
        { text: "确认切换", onPress: () => { void apply({ permission: id }).then((ok) => { if (ok) setSheet(null); }); } },
      ]);
    }
  }
  return <>
    <DshConfigBar items={[
      { key: "model", label: `模型 · ${modelOption?.label ?? model?.model ?? "电脑默认"}`, disabled: !online || busy, onPress: () => setSheet("model") },
      { key: "permission", label: `权限 · ${permissionLabel}`, disabled: !online || busy, onPress: () => setSheet("permission") },
      ...(modelOption?.reasoningEfforts?.length && model ? [{ key: "effort", label: `推理 · ${model.reasoningEffort ?? "默认"}`, disabled: !online || busy, onPress: () => setSheet("effort") }] : []),
    ]} />
    <DshSelectionSheet visible={sheet !== null} title={title} subtitle={subtitle} options={options} busy={state.controlsLoading || state.controlsSaving}
      error={commonError} onClose={() => setSheet(null)} onSelect={select}
      footer={<View style={{ gap: 8 }}>
        {blockedSession ? <Text style={text(13, { color: colors.textSecondary })}>会话忙碌或配置读取中；请等待本回合结束后刷新。</Text> : null}
        <ActionButton label="刷新电脑配置" onPress={() => { void state.refreshControlCatalog(); if (mode === "session") void state.refreshSessionSettings(); }} />
      </View>} />
  </>;
}
