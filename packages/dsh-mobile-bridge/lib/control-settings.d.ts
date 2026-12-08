/** Adapts the installed DSH control APIs without exposing provider credentials or preset bodies. */
import { type ControlCatalog, type ModelSelection, type SessionControlSettings, type SessionSettingsPatch } from "@dsh-mobile/protocol";
export interface ControlContextLike {
    get(name: string): unknown;
}
export interface ControlSessionControllerLike {
    resolveAgent?(sessionId: string): Promise<unknown>;
    projections?(request: {
        sessionId: string;
    }, signal: AbortSignal): Promise<unknown>;
    modelCatalog?(): Promise<unknown>;
    selectModel?(request: ModelSelection & {
        sessionId: string;
    }): Promise<unknown>;
}
export declare class ControlSettingsService {
    private readonly pending;
    private readonly ctx;
    private readonly controller;
    constructor(ctx: ControlContextLike, controller: ControlSessionControllerLike);
    get available(): boolean;
    get settingsAvailable(): boolean;
    private optionalService;
    private services;
    catalog(): Promise<ControlCatalog>;
    private resolve;
    private read;
    get(request: {
        sessionId: string;
    }, authorize?: () => void): Promise<SessionControlSettings>;
    update(request: SessionSettingsPatch, authorize?: () => void, onDispatch?: () => void): Promise<SessionControlSettings>;
    private apply;
}
