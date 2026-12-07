import { type AuditLogger } from "./audit.ts";
import { type ExecRequest, type ExecResult } from "./types.ts";
export interface ExecPolicyDecision {
    readonly allowed: boolean;
    readonly reason?: string;
    readonly rule?: string;
}
export interface ExecRunnerOptions {
    readonly defaultTimeoutMs?: number;
    readonly maxTimeoutMs?: number;
    readonly maxOutputBytes?: number;
    readonly protectedPaths?: readonly string[];
    readonly audit?: AuditLogger;
    readonly extraSecrets?: () => readonly string[];
}
/**
 * Pure, deterministic, fail-closed command policy evaluator.
 * Rejects privilege escalation, macOS security/TCC changes, and sensitive key/credential paths.
 */
export declare function evaluateExecPolicy(request: ExecRequest, extraProtectedPaths?: readonly string[]): ExecPolicyDecision;
export declare class ExecRunner {
    private readonly defaultTimeoutMs;
    private readonly maxTimeoutMs;
    private readonly maxOutputBytes;
    private readonly protectedPaths;
    private readonly audit?;
    private readonly extraSecrets;
    private readonly activeChildren;
    constructor(options?: ExecRunnerOptions);
    get activeCount(): number;
    evaluate(request: ExecRequest): ExecPolicyDecision;
    /** Immediately SIGKILL all in-flight command process groups (used by E-Stop and disconnect recovery). */
    abortAll(reason?: string): number;
    run(request: ExecRequest, actor?: string): Promise<ExecResult>;
}
