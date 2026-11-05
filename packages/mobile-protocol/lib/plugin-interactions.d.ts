export declare const CAP_PLUGIN_INTERACTIONS = "plugin/interactions/v1";
export declare const PLUGIN_INTERACTION_LIMITS: Readonly<{
    views: 16;
    actions: 8;
    fields: 8;
    options: 16;
    textChars: 1000;
    valueBytes: 4096;
    viewBytes: 16384;
    leaseMs: 60000;
    receiptMs: 120000;
    handlerMs: 3000;
    registrations: 128;
    leases: 256;
    effects: 4;
}>;
export type PluginInteractionValues = Record<string, string | string[] | boolean>;
interface FieldBase {
    id: string;
    label: string;
    required?: boolean;
}
export type PluginInteractionField = (FieldBase & {
    type: "text";
    maxLength?: number;
}) | (FieldBase & {
    type: "select" | "multiselect";
    options: {
        value: string;
        label: string;
    }[];
}) | (FieldBase & {
    type: "confirm";
});
export interface PluginInteractionAction {
    actionId: string;
    label: string;
    fields?: PluginInteractionField[];
}
export interface PluginInteractionView {
    viewId: string;
    token: string;
    expiresAt: number;
    pluginId: string;
    title: string;
    text?: string;
    actions: PluginInteractionAction[];
}
export type PluginInteractionEffect = {
    type: "insert" | "copy" | "toast";
    text: string;
} | {
    type: "refresh";
};
export interface PluginInteractionsListArgs {
    sessionId: string;
}
export interface PluginInteractionsListValue {
    views: PluginInteractionView[];
}
export interface PluginInteractionsCancelArgs {
    sessionId: string;
    viewId: string;
    token: string;
}
export interface PluginInteractionsInvokeArgs extends PluginInteractionsCancelArgs {
    actionId: string;
    requestId: string;
    values?: PluginInteractionValues;
}
export interface PluginInteractionsInvokeValue {
    status: "completed" | "unknown";
    effects: PluginInteractionEffect[];
}
export interface PluginInteractionMethodArgsMap {
    "plugin/interactions/list": PluginInteractionsListArgs;
    "plugin/interactions/invoke": PluginInteractionsInvokeArgs;
    "plugin/interactions/cancel": PluginInteractionsCancelArgs;
}
export interface PluginInteractionMethodValueMap {
    "plugin/interactions/list": PluginInteractionsListValue;
    "plugin/interactions/invoke": PluginInteractionsInvokeValue;
    "plugin/interactions/cancel": {
        cancelled: true;
    };
}
export declare function parsePluginInteractionsListArgs(input: unknown): PluginInteractionsListArgs;
export declare function parsePluginInteractionsCancelArgs(input: unknown): PluginInteractionsCancelArgs;
export declare function parsePluginInteractionsInvokeArgs(input: unknown): PluginInteractionsInvokeArgs;
/** Shared parser also checks trusted registration definitions so the phone receives one closed schema. */
export declare function parsePluginInteractionFields(input: unknown): PluginInteractionField[];
export declare function validatePluginInteractionValues(fields: readonly PluginInteractionField[], input: unknown): PluginInteractionValues;
export declare function parsePluginInteractionEffects(input: unknown): PluginInteractionEffect[];
export declare function parsePluginInteractionsListValue(input: unknown): PluginInteractionsListValue;
export declare const parsePluginInteractionListValue: typeof parsePluginInteractionsListValue;
export declare function parsePluginInteractionsInvokeValue(input: unknown): PluginInteractionsInvokeValue;
export declare const parsePluginInteractionInvokeValue: typeof parsePluginInteractionsInvokeValue;
export {};
