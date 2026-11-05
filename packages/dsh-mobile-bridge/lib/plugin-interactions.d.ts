import { type PluginInteractionEffect, type PluginInteractionField, type PluginInteractionValues, type PluginInteractionsInvokeValue, type PluginInteractionsListValue } from "@dsh-mobile/protocol";
/** Pass the registering plugin's own Cordis ctx, so unloading it retires its cards and work. */
export interface PluginInteractionRegistrationContext {
    effect(effect: () => () => void, label?: string): unknown;
}
export interface PluginInteractionDefinition {
    sessionId: string;
    pluginId: string;
    title: string;
    text?: string;
    actions: {
        id: string;
        label: string;
        fields?: PluginInteractionField[];
    }[];
    invoke(input: {
        actionId: string;
        values: PluginInteractionValues;
    }, event: {
        sessionId: string;
        deviceId: string;
        signal: AbortSignal;
    }): PluginInteractionEffect[] | Promise<PluginInteractionEffect[]>;
}
/** New bridge-provided service; this is not a built-in DSH native-action API. */
export interface MobileInteractionsService {
    readonly version: 1;
    register(caller: PluginInteractionRegistrationContext, definition: PluginInteractionDefinition): () => void;
}
export interface PluginInteractionOwner {
    deviceId: string;
    /** Exact authenticated transport instance, not a client-supplied connection id. */
    connection: object;
    /** Rechecks connection/binding/role and this request's session access. May throw. */
    assertCurrent(): void;
}
export declare class PluginActionRegistry {
    readonly service: MobileInteractionsService;
    private readonly registrations;
    private readonly leases;
    private stopped;
    private readonly now;
    private readonly handlerMs;
    constructor(now?: () => number, handlerMs?: number);
    private register;
    private sweep;
    private retire;
    private current;
    list(owner: PluginInteractionOwner, input: unknown): PluginInteractionsListValue;
    private lookup;
    invoke(owner: PluginInteractionOwner, input: unknown): Promise<PluginInteractionsInvokeValue>;
    private run;
    cancel(owner: PluginInteractionOwner, input: unknown): {
        cancelled: true;
    };
    revokeConnection(connection: object): void;
    revokeSession(sessionId: string): void;
    dispose(): void;
}
/** Exported, opt-in demonstration for a real plugin or an isolated host fixture. No model/send side effect. */
export declare function registerPluginInteractionDemo(service: MobileInteractionsService, caller: PluginInteractionRegistrationContext, sessionId: string): () => void;
