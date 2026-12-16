import { type BotTaskDirectoryRequest, type BotTaskMethod } from "@dsh-mobile/protocol";
import { type Ed25519KeyPair } from "./admission.ts";
import type { DshDialer } from "./dsh-transport.ts";
import type { BotPlatformSync } from "./platform-sync.ts";
export interface DshTaskRequest {
    sync: Pick<BotPlatformSync, "taskDirectory" | "issueTaskLease" | "getTrustedTime">;
    nodeKeyPair: Ed25519KeyPair;
    dial: DshDialer;
    /** Recheck the authenticated private actor, switch revision, command and resource grants. Throw on any change. */
    authorize: () => void;
    signal: AbortSignal;
    request: BotTaskDirectoryRequest & {
        scopeDigest: string;
    } & ({
        purpose: "discover";
        taskId?: never;
    } | {
        purpose: "task";
        taskId: string;
    });
    onDirectory?: (revision: number, caps: readonly BotTaskMethod[]) => void;
    method: BotTaskMethod;
    args: unknown;
}
/** One authenticated `/mobile/bot-v2` channel for a single read-only method. */
export interface DshTaskSession {
    /** Lease end (trusted node time). Renew before it is reached. */
    readonly expiresAt: number;
    readonly closed: boolean;
    /** Send one `req` frame with a fresh id and wait for its `res`. Transport failures close the session. */
    call(args: unknown, signal?: AbortSignal): Promise<unknown>;
    close(): void;
}
/**
 * Open one lease and one authenticated channel for a read-only method (`task/pending`, `task/export/*`) and keep it
 * for several sequential requests. The Bridge rechecks the lease on every frame; the node re-runs the same
 * authorization and trusted-time window checks before and after every call. Write methods never use sessions.
 */
export declare function openDshTaskSession(options: Omit<DshTaskRequest, "args">): Promise<DshTaskSession>;
/** One lease, one authenticated channel, one RPC. A lost write response never triggers a resend. */
export declare function requestDshTask(options: DshTaskRequest): Promise<unknown>;
