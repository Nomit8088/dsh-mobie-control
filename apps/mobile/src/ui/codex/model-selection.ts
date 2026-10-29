import type { ControlCatalog, ControlModelOption, ModelSelection, SessionControlSettings } from "@dsh-mobile/protocol";

export interface ModelSelectionScope {
  hostId: string | null;
  generation: number;
  sessionId: string | null;
  mode: "new" | "session";
  draftId?: string;
  bindingId?: string;
}

interface ConfigState {
  currentHostId: string | null;
  activeSessionId: string | null;
  phase: { kind: string; generation?: number };
  controlsLoading: boolean;
  controlsSaving: boolean;
  creatingSession: boolean;
  sending: boolean;
  sessionSettings: SessionControlSettings | null;
  localDraft?: { id: string; selection?: unknown } | null;
  hosts?: readonly { binding: { hostId: string; bindingId: string } }[];
}

/** Check live state at the final tap, including deferred permission confirmations. */
export function canApplyConfig(state: ConfigState, scope: ModelSelectionScope): boolean {
  return state.phase.kind === "ready" && state.phase.generation === scope.generation &&
    state.currentHostId === scope.hostId && state.activeSessionId === scope.sessionId &&
    !state.controlsLoading && !state.controlsSaving && !state.creatingSession && !state.sending &&
    (scope.draftId === undefined || state.localDraft?.id === scope.draftId) &&
    (scope.bindingId === undefined || state.hosts?.find((row) => row.binding.hostId === scope.hostId)?.binding.bindingId === scope.bindingId) &&
    (scope.mode !== "new" || state.localDraft?.selection === undefined) &&
    (scope.mode === "new" || (scope.sessionId !== null && state.sessionSettings?.sessionId === scope.sessionId && !state.sessionSettings.running));
}

export function sameModel(left: ModelSelection | undefined, right: ModelSelection | undefined): boolean {
  return left !== undefined && right !== undefined && left.provider === right.provider && left.model === right.model;
}

/** Omitted effort means host/model default; unsupported efforts never cross models. */
export function buildModelSelection(option: ControlModelOption, effort?: string): ModelSelection | null {
  if (effort !== undefined && !option.reasoningEfforts?.includes(effort)) return null;
  return { provider: option.provider, model: option.model, ...(effort === undefined ? {} : { reasoningEffort: effort }) };
}

export function modelEffortLabel(model: ModelSelection | undefined): string {
  return model?.reasoningEffort ?? "模型默认";
}

interface ModelSelectionActions {
  getState: () => ConfigState & { controlCatalog: ControlCatalog | null };
  setCreateModel: (selection: ModelSelection | undefined) => void;
  updateSessionSettings: (patch: { model: ModelSelection }) => Promise<boolean>;
}

/** Resolve the draft against the latest catalog and commit model + effort once. */
export async function commitModelSelection(actions: ModelSelectionActions, scope: ModelSelectionScope,
  draft: ControlModelOption | undefined, effort?: string): Promise<boolean> {
  const current = actions.getState();
  if (!canApplyConfig(current, scope)) return false;
  if (draft === undefined) {
    if (scope.mode !== "new") return false;
    actions.setCreateModel(undefined);
    return true;
  }
  const option = current.controlCatalog?.models.find((item) => item.id === draft.id && sameModel(item, draft));
  if (!current.controlCatalog?.canSelectModel || !option) return false;
  const selection = buildModelSelection(option, effort);
  if (!selection) return false;
  if (scope.mode === "new") { actions.setCreateModel(selection); return true; }
  return actions.updateSessionSettings({ model: selection });
}
