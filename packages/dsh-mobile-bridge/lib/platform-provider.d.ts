import z from "@deepseek-ai/schemastery";
export declare const name = "mobile-platform-provider";
export declare const Config: z<Schemastery.ObjectS<NoInfer<{
    runtimeRoot: z<string, string, "defined">;
    root: z<string, string, "defined">;
}>>, Schemastery.ObjectT<NoInfer<{
    runtimeRoot: z<string, string, "defined">;
    root: z<string, string, "defined">;
}>>, "plain">;
export declare const serviceName = "mobilePlatformProviderIdentity";
type Lookup = (name: string) => unknown;
interface ListedSession {
    header: {
        id: string;
        cwd?: string;
    };
    location?: {
        kind?: string;
        path?: string;
    };
    formatStatus?: string;
}
interface Backend {
    identity: symbol;
    persistenceId?: string;
    stat(id: string): Promise<ListedSession | undefined>;
    list(): Promise<readonly ListedSession[]>;
    capabilities(): {
        delete: boolean;
    };
    reserveDeletion(id: string): Promise<unknown>;
    name?: string;
    root?: string;
}
interface Fiber {
    uid: number | null;
    await(): Promise<void>;
    runtime?: {
        name?: string;
    };
    parent?: {
        fiber?: Fiber;
    };
    dispose(): Promise<void>;
}
interface ServiceImpl {
    value: Backend;
    ctx?: {
        fiber: Fiber;
    };
}
interface PluginContext {
    get: Lookup;
    provide(name: string, value: object): unknown;
    plugin(plugin: object, config: object): Fiber;
    logger?: {
        warn(message: string): void;
    };
    reflect: {
        _getImpl(name: string, strict: boolean): ServiceImpl | undefined;
    };
    on?(event: "internal/service", listener: (name: string, value: unknown) => void): (() => void) | undefined;
}
export type ProviderReader = {
    get: Lookup;
    reflect?: PluginContext["reflect"];
    registry?: {
        values(): Iterable<{
            name?: string;
            callback: unknown;
        }>;
    };
};
export declare function implementationOwner(impl: ServiceImpl | undefined): Fiber | undefined;
/** RC1 can issue a distinct trace proxy for every Context lookup. */
export declare function currentSessionController(reader: ProviderReader, controller: object): boolean;
/** Inspect only an already mounted stock service. Never call provider apply(), mount storage or issue platform credentials. */
export declare function inspectNativeHistory(reader: ProviderReader, rootPath: string, anchor: string): Promise<{
    recheck: () => void;
    list: () => Promise<readonly ListedSession[]>;
    stat: (id: string) => Promise<ListedSession | undefined>;
}>;
export declare function apply(ctx: PluginContext, config: {
    runtimeRoot: string;
    root: string;
}): Promise<() => void>;
export interface ProviderIdentity {
    readonly hostId: string;
    readonly bootId: string;
    readonly canonicalRoot: string;
    readonly physicalDomain: string;
    readonly providerGeneration: string;
    readonly bridgeVersion: string;
    readonly providerSha256: string;
    readonly backendVersion: string;
    readonly backendSha256: string;
}
export interface PlatformVerifiedProvider {
    /** A fresh identity observation; undefined permanently after loss. */
    identity(): Readonly<ProviderIdentity> | undefined;
    list(): ReturnType<Backend["list"]>;
    unattributedChange(): void;
    close(): void;
}
/** Bind only the in-process registration minted by our mounted plugin. */
export declare function bindPlatformProvider(options: {
    reader: ProviderReader;
    root: string;
    hostId: string;
    publicKey: Uint8Array;
    bootId: string;
}): Promise<PlatformVerifiedProvider>;
export {};
