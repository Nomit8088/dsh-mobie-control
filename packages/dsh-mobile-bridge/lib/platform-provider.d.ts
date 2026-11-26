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
}
interface Backend {
    identity: symbol;
    list(): Promise<readonly ListedSession[]>;
    locate?(header: ListedSession["header"]): {
        path?: string;
    } | undefined;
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
    fiber?: Fiber;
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
};
export declare function implementationOwner(impl: ServiceImpl | undefined): Fiber | undefined;
/** Normalize listed sessions to the location-bearing shape catalogs verify. */
export declare function withSessionLocations(rows: readonly ListedSession[], locate: Backend["locate"]): readonly ListedSession[];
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
