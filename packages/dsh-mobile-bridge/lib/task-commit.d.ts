import type { DatabaseSync } from 'node:sqlite';
import { type TaskCommand, type TaskReceipt } from '@dsh-mobile/protocol/task-journal';
type Method = 'task/bind' | 'task/submit' | 'task/status';
/** Returned only by a trusted, synchronous verifier. Never deserialize this from the peer. */
export interface HostAdmission {
    generation: number;
    commandDigest: string;
    method: Method;
    expiresAt: number;
    sessionId?: string;
}
export interface HostCommitAuthority {
    verify(method: Method, command: Readonly<TaskCommand>): HostAdmission | undefined;
    now(): number;
    prepare(command: Readonly<TaskCommand>, payload: unknown): Promise<void>;
}
/** One database per isolated host. The row itself is the simulated creation or acceptance.
 * This cannot serialize an external controller.prompt/create or an external authority store. */
export declare class IsolatedHostCommands {
    private readonly db;
    private readonly hostId;
    private readonly authority;
    private readonly journal;
    constructor(db: DatabaseSync, hostId: string, authority: HostCommitAuthority);
    private transaction;
    /** Trusted control plane only. Every policy change, including re-enable, advances the fence. */
    changeAuthority(expected: number, enabled: boolean): number;
    private check;
    private evidence;
    /** Read committed evidence only. A fresh read grant is required even for a duplicate write. */
    lookup(input: TaskCommand, requestId: string): TaskReceipt | null;
    run(input: TaskCommand, body: unknown): Promise<TaskReceipt>;
}
export {};
