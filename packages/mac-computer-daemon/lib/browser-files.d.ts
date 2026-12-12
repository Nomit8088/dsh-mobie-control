export declare function invalid(reason: string): never;
export declare function fileType(name: string): string;
export declare function ownerKey(owner: {
    accountId: string;
    botId: string;
}): string;
export declare function prepareFiles(root: string, key: string): Promise<{
    profile: string;
    uploadsDir: string;
    downloadsDir: string;
    autoDownload: boolean;
    idleMinutes: number;
    configure(auto: boolean, idle: number): Promise<void>;
    clear(): Promise<void>;
    list(): Promise<string[]>;
    upload(name: string): Promise<{
        name: string;
        mimeType: string;
        buffer: Buffer<ArrayBuffer>;
    }>;
    download(raw: string, name: string, cookie: string, signal?: AbortSignal): Promise<{
        fileName: string;
        bytes: number;
    }>;
}>;
