export interface AdminDeps {
    info(): Promise<Record<string, unknown>>;
    newPairing(ipOverride?: string): Promise<Record<string, unknown>>;
    bindings(): Record<string, unknown>;
    revoke(input: unknown): Promise<Record<string, unknown>>;
    debug(): Record<string, unknown>;
    accountStatus?(): Record<string, unknown>;
    initializeAccount?(input: unknown): Promise<Record<string, unknown>>;
    /** Bearer token required on every /admin/* route. */
    token(): string;
    log(level: "info" | "warn" | "error", message: string): void;
}
export declare function isLoopback(address: string | undefined): boolean;
/**
 * The loopback admin surface. Both page renderers and the `?format=` rule are
 * shared with the DSH Web routes (`web-pages.ts`); only the two gates and the
 * URL table below are specific to this listener.
 */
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
}
