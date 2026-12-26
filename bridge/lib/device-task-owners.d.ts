/** Structural SDK shapes verified against DSH 0.2.1-rc.2 runtime-types/tool declarations. */
export interface HostMessage {
    id: string;
    role: "user";
    source: {
        kind: string;
        form?: string;
        summary?: string;
    };
    content: readonly {
        type: "text";
        text: string;
    }[];
}
export interface HostAgent {
    readonly id: string;
    readonly session: {
        readonly id: string;
        requestHeader?(): {
            config?: {
                provider?: string;
                model?: string;
            };
        } | undefined;
    };
    readonly options?: {
        provider?: string;
        model?: string;
    };
    readonly ctx: {
        get(name: string): unknown;
    };
    steer(message: HostMessage): void;
    inject(message: HostMessage): void;
}
export interface TrustedOwner {
    ownerId: string;
    originInputId: string;
    ownerEpoch: number;
    hostBootId: string;
    sessionId: string;
    agentId: string;
}
export interface OwnedDeviceTask {
    taskId: string;
    generation: number;
    deviceId: string;
    connectionId: string;
    state: string;
    deadlineAt: number;
    pending: boolean;
}
export interface OwnerState {
    readonly agent: HostAgent;
    readonly owner: TrustedOwner;
    valid: boolean;
    task?: OwnedDeviceTask;
}
export declare const isHumanInput: (message: {
    id?: unknown;
    source?: {
        kind?: unknown;
    };
}) => boolean;
/** Agent object identity, not session-id equality, owns each logical user goal. */
export declare class DeviceTaskOwners {
    private readonly owners;
    private readonly epochs;
    private readonly deliveries;
    private readonly latestHuman;
    private readonly hostBootId;
    private readonly terminate;
    private readonly now;
    constructor(hostBootId: string, terminate: (state: OwnerState, reason: string) => void, now?: () => number);
    /** Called synchronously when a new ordinary input enters the trusted SDK inbox. */
    onInput(agent: HostAgent, message: {
        id?: unknown;
        source?: {
            kind?: unknown;
        };
    }): void;
    /** Only admitted pre-step messages can establish the origin; tool arguments cannot. */
    admit(agent: HostAgent, messages: readonly HostMessage[]): OwnerState | undefined;
    filterMessages(agent: HostAgent, messages: readonly HostMessage[]): HostMessage[];
    supports(agent: HostAgent | undefined): agent is HostAgent;
    require(agent: HostAgent | undefined): OwnerState;
    current(agent: HostAgent): OwnerState | undefined;
    all(): readonly OwnerState[];
    turnStopping(agent: HostAgent): void;
    /** Check state after every await, including the continuation RPC, before waking. */
    isCurrent(state: OwnerState): boolean;
    clearDeliveries(state: OwnerState): void;
    wake(state: OwnerState, summary: string): boolean;
    end(agent: HostAgent, reason: string): void;
    disconnect(connectionId: string): void;
    expire(): void;
    dispose(): void;
}
