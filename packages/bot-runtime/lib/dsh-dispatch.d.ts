import { type BotDshConnectionRequest, type BotDshConnectionView, type BotDshDispatchReceipt, type BotDshHostSummary, type BotDshLeaseRequest, type PlatformSigned } from "@dsh-mobile/protocol";
import { type BotAdmissionController, type BotSessionActor, type Ed25519KeyPair } from "./admission.ts";
import type { DshDialer } from "./dsh-transport.ts";
import type { BotLedger } from "./ledger.ts";
/** Keep snippets textual and bounded. Remove common secret formats before truncating. */
export declare function redactDshText(value: unknown, max: number): string;
export type DshReadRequest = {
    action: "list_hosts";
} | {
    action: "list_workspaces";
    hostId: string;
} | {
    action: "list_sessions";
    hostId: string;
    workspaceId?: string;
} | {
    action: "get_session_summary";
    hostId: string;
    sessionId: string;
};
export type DshWriteRequest = {
    action: "create_and_send";
    hostId: string;
    workspaceId?: string;
    cwd?: string;
    instruction: string;
    title?: string;
} | {
    action: "send_to_session";
    hostId: string;
    sessionId: string;
    instruction: string;
} | {
    action: "stop";
    hostId: string;
    sessionId: string;
};
export interface DshPreparedTarget {
    readonly host: BotDshHostSummary;
    readonly switchRevision: number;
    readonly workspaceId: string | null;
    readonly workspaceName: string;
    readonly sessionId: string | null;
    readonly sessionName: string | null;
}
type LeaseIssuer = (input: BotDshLeaseRequest, signal: AbortSignal) => Promise<PlatformSigned<"bot-dsh-lease">>;
export declare class BotDshDispatch {
    #private;
    private readonly options;
    constructor(options: {
        admission: BotAdmissionController;
        ledger: BotLedger;
        nodeKeyPair: Ed25519KeyPair;
        issueLease: LeaseIssuer;
        dial: DshDialer;
    });
    private hosts;
    usable(session: BotSessionActor): boolean;
    canSee(session: BotSessionActor, hostId: unknown): boolean;
    private settings;
    private target;
    enforcePolicy(): void;
    close(): void;
    status(session: BotSessionActor): {
        enabled: boolean;
        count: number;
    };
    connection(session: BotSessionActor, request: BotDshConnectionRequest, signal: AbortSignal): Promise<BotDshConnectionView>;
    private listHosts;
    private withHost;
    read(session: BotSessionActor, request: DshReadRequest, signal: AbortSignal): Promise<unknown>;
    private workspaces;
    private pending;
    private session;
    private sessionSummary;
    private resolveTarget;
    prepare(session: BotSessionActor, request: DshWriteRequest, signal: AbortSignal): Promise<DshPreparedTarget>;
    execute(session: BotSessionActor, request: DshWriteRequest, target: DshPreparedTarget, signal: AbortSignal, consumeApproval: () => void): Promise<BotDshDispatchReceipt | {
        stopped: true;
        sessionId: string;
    }>;
}
export {};
