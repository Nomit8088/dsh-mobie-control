import { type ClientResFrame, type DeviceControlEventFrame } from "@dsh-mobile/protocol";
import { type DeviceConnectionInfo, type ToolRuntimeLike } from "./device-tools.ts";
import { DeviceTaskOwners } from "./device-task-owners.ts";
export interface DeviceControlChannelOptions {
    tools: ToolRuntimeLike;
    hostBootId: string;
    authorize(connection: DeviceConnectionInfo): {
        ok: true;
    } | {
        ok: false;
        code: string;
    };
    getService(name: string): unknown;
    on(event: string, handler: (...args: any[]) => unknown): unknown;
    now?: () => number;
    log?(message: string): void;
}
/**
 * SDK adapter: ordinary sessions see one discovery tool. The remaining tools are
 * registered on the actual agent context only after an explicit device binding.
 * No SDK runId, session==task inference, global registration toggling, or user-message synthesis.
 */
export declare class DeviceControlChannel {
    readonly owners: DeviceTaskOwners;
    readonly available: boolean;
    private readonly now;
    private readonly connections;
    private readonly pending;
    private readonly disposers;
    private readonly scoped;
    private readonly sequences;
    private readonly decisions;
    private readonly continuations;
    private readonly operationIds;
    private readonly suspended;
    private readonly operations;
    private readonly requests;
    private readonly notices;
    private readonly imageTransforms;
    private readonly polling;
    private readonly signals;
    private timer;
    private disposed;
    private readonly options;
    constructor(options: DeviceControlChannelOptions);
    private listen;
    private register;
    /** Call only for a mutually negotiated, authenticated connection generation. */
    connect(connection: DeviceConnectionInfo): void;
    disconnect(connectionId: string): void;
    private connection;
    private assertConnection;
    private assertOwner;
    private taskGuard;
    private invalidateTaskContent;
    private discover;
    private registerScoped;
    private execute;
    private releaseOperation;
    private updateTask;
    private updatePending;
    private wake;
    onClientRes(frame: ClientResFrame, connectionId: string): void;
    onEvent(input: DeviceControlEventFrame, connectionId: string): Promise<void>;
    private reconcile;
    private continue;
    private rpc;
    dispose(): void;
}
