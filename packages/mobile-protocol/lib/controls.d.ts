/** Credential-free, normalized DSH configuration exposed to paired phones. */
export interface ModelSelection {
    provider: string;
    model: string;
    reasoningEffort?: string;
}
export interface ControlModelOption extends ModelSelection {
    id: string;
    label: string;
    reasoningEfforts?: string[];
}
export interface ControlOption {
    id: string;
    label: string;
    description?: string;
}
export interface ControlCatalog {
    models: ControlModelOption[];
    presets: ControlOption[];
    permissions: ControlOption[];
    canSelectModel: boolean;
    canSelectPreset: boolean;
    canSelectPermission: boolean;
    canManageWorkspaces: boolean;
}
export interface SessionControlSettings {
    sessionId: string;
    model?: ModelSelection;
    preset?: string;
    permission?: string;
    blank: boolean;
    running: boolean;
}
export interface SessionSettingsPatch {
    sessionId: string;
    model?: ModelSelection;
    preset?: string;
    permission?: string;
}
