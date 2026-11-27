export interface AdminDeps {
    info(): Promise<Record<string, unknown>>;
    debug(): Record<string, unknown>;
    /** Bearer token required on every /admin/* route. */
    token(): string;
    log(level: "info" | "warn" | "error", message: string): void;
}
export declare function isLoopback(address: string | undefined): boolean;
/** Loopback-only admin API used by local deploy/preflight diagnostics. */
export declare class AdminServer {
    private readonly deps;
    private server;
    private boundPort;
    constructor(deps: AdminDeps);
    get url(): string;
    start(host: string, port: number): Promise<void>;
    stop(): Promise<void>;
    private authorized;
    private handle;
}
