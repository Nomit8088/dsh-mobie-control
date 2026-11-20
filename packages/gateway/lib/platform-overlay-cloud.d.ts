export interface OverlayCloud {
    mint(marker: string): Promise<{
        keyId: string;
        authKey: string;
        expiresAt: number;
    }>;
    owned(hostname: string, filter?: string): Promise<{
        id: string;
        hostname: string;
    }[]>;
    revokeKey(id: string): Promise<void>;
    remove(id: string): Promise<void>;
}
export declare class TailscaleCloud implements OverlayCloud {
    private token?;
    private refreshing?;
    private readonly clientId;
    private readonly secret;
    private readonly tailnet;
    private readonly request;
    constructor(clientId: string, secret: string, tailnet?: string, request?: typeof fetch);
    private send;
    private renew;
    private call;
    private get network();
    mint(marker: string): Promise<{
        keyId: string;
        authKey: string;
        expiresAt: number;
    }>;
    owned(hostname: string, filter?: string): Promise<{
        id: string;
        hostname: string;
    }[]>;
    revokeKey(id: string): Promise<void>;
    remove(id: string): Promise<void>;
}
export declare function overlayCloudFromEnv(env?: NodeJS.ProcessEnv): OverlayCloud | undefined;
