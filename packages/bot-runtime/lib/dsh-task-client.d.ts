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
/** One lease, one authenticated channel, one RPC. A lost write response never triggers a resend. */
export declare function requestDshTask(options: DshTaskRequest): Promise<unknown>;
