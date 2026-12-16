import type { SetupReason } from '@dsh-mobile/protocol';
export interface SetupToolPin {
    path: string;
    sha256: string;
}
/** `login-required`: the owner must sign in locally; the executor waits and never retries on its own. */
export type SetupToolOutcome = 'ok' | 'login-required';
export type SetupManager = 'uv' | 'poetry';
import { type SetupLoginBroker, type SetupLoginGuard, type SetupLoginScope } from './environment-setup-login.ts';
export interface SetupToolLogin {
    broker: SetupLoginBroker;
    scope: SetupLoginScope;
    guard: SetupLoginGuard;
}
export interface CloneInput {
    git: SetupToolPin;
    remote: string;
    target: string;
    branch?: string;
    home: string;
    login?: SetupToolLogin;
}
export interface SyncInput {
    manager: SetupManager;
    tool: SetupToolPin;
    venv: string;
    work: string;
    platform: 'darwin' | 'win32';
    home: string;
    login?: SetupToolLogin;
}
export interface SetupToolbox {
    /** Copies a pinned artifact into an existing, run-owned directory and returns the verified copy. */
    installTool(input: {
        source: SetupToolPin;
        directory: string;
    }): Promise<string>;
    /** `target` is an existing empty directory owned by this run; `home` is the run-private HOME. */
    clone(input: CloneInput): Promise<SetupToolOutcome>;
    /** `venv` is an existing empty directory owned by this run. */
    createEnvironment(input: {
        manager: SetupManager;
        tool: SetupToolPin;
        interpreter: SetupToolPin;
        venv: string;
        work: string;
        home: string;
    }): Promise<SetupToolOutcome>;
    syncDependencies(input: SyncInput): Promise<SetupToolOutcome>;
}
export declare class SetupStepError extends Error {
    readonly reason: SetupReason;
    constructor(reason: SetupReason);
}
export interface ProcessToolboxOptions {
    timeoutMs?: Partial<Record<'clone' | 'environment' | 'dependencies', number>>;
    /** Tests only: allow `file://` remotes. Production accepts https and ssh. */
    allowFileProtocol?: boolean;
}
export declare function verifySetupPin(pin: SetupToolPin): Promise<void>;
/** https, ssh or scp-like `user@host:path`; never credentials in the URL, options or whitespace. */
export declare function setupRemoteAllowed(remote: string, allowFile?: boolean): boolean;
export declare function setupLoginCommand(input: CloneInput | SyncInput): string;
export declare function processToolbox(options?: ProcessToolboxOptions): SetupToolbox;
