export declare function publicAddress(ip: string): boolean;
export declare function browserUrl(raw: string): URL | null;
type Resolver = (host: string) => Promise<readonly {
    address: string;
}[]>;
export declare function pinnedAddress(host: string, resolve?: Resolver): Promise<string>;
/** One ephemeral, credentialed loopback proxy per Chrome instance. No direct fallback. */
export declare function startBrowserProxy(resolve?: Resolver): Promise<{
    proxy: {
        server: string;
        username: string;
        password: string;
        bypass: string;
    };
    close(): void;
}>;
export {};
