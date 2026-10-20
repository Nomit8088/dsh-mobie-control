export interface AdminDeps {
    info(): Promise<Record<string, unknown>>;
    newPairing(ipOverride?: string): Promise<Record<string, unknown>>;
    bindings(): Record<string, unknown>;
    revoke(input: unknown): Promise<Record<string, unknown>>;
    debug(): Record<string, unknown>;
    /** Bearer token required on every /admin/* route. */
    token(): string;
    log(level: "info" | "warn" | "error", message: string): void;
}
export declare function isLoopback(address: string | undefined): boolean;
export declare class AdminServer {
    private readonly deps;
    private server;
    private boundPort;
    constructor(deps: AdminDeps);
    /** Base URL without credentials; pages append `?token=`. */
    get url(): string;
    /** Full URL the user can click: lands on the device list. */
    get browserUrl(): string;
    start(host: string, port: number): Promise<void>;
    stop(): Promise<void>;
    private authorized;
    private handle;
    /** Normalize `bindings()` (bridge.ts adminBindings) into the page's row shape. */
    private bindingsPageData;
    /**
     * Optional server-side confirmation for destructive calls (defense in depth for
     * the page's modal). Absent `confirm` keeps the historical behaviour so the
     * bridge-probe / mobile-e2e admin clients keep working; when present it must
     * match the target's deviceId or deviceName, which stops a script that has the
     * token from revoking the wrong row by accident.
     */
    private assertRevokeConfirmation;
}
