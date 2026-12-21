export declare const platformCommands: readonly ["platform-init", "platform-start", "platform-bootstrap", "platform-recover", "platform-status", "platform-audit", "platform-trust-status", "platform-trust-rotate", "platform-trust-revoke", "platform-trust-root-rotate", "platform-maintain", "platform-discard-draft"];
declare const timeoutOptions: readonly [{
    readonly flag: "headers-timeout-ms";
    readonly env: "CETUS_PLATFORM_HEADERS_TIMEOUT_MS";
    readonly key: "headersMs";
}, {
    readonly flag: "request-timeout-ms";
    readonly env: "CETUS_PLATFORM_REQUEST_TIMEOUT_MS";
    readonly key: "requestMs";
}, {
    readonly flag: "upload-timeout-ms";
    readonly env: "CETUS_PLATFORM_UPLOAD_TIMEOUT_MS";
    readonly key: "uploadMs";
}, {
    readonly flag: "download-timeout-ms";
    readonly env: "CETUS_PLATFORM_DOWNLOAD_TIMEOUT_MS";
    readonly key: "downloadMs";
}];
type TimeoutFlag = (typeof timeoutOptions)[number]['flag'];
type TimeoutValues = Partial<Record<TimeoutFlag, string>>;
export declare const platformTimeoutCliOptions: {
    [k: string]: {
        type: "string";
    };
};
export declare const platformTimeoutHelp: string;
/** Personal skill library mode, off unless `CETUS_SKILL_LIBRARY` is 1, true or yes. */
export declare function skillLibraryEnabledFromEnv(env?: NodeJS.ProcessEnv): boolean;
export declare function platformTimeoutValuesFromEnv(env: NodeJS.ProcessEnv): TimeoutValues;
export interface PlatformCliOptions extends TimeoutValues {
    target?: string;
    'dry-run'?: boolean;
    execute?: boolean;
    offline?: boolean;
    vacuum?: boolean;
    'keep-acks'?: string;
    'keep-days'?: string;
    'release-id'?: string;
    'expected-revision'?: string;
    'data-dir'?: string;
    witness?: string;
    origin?: string;
    'signing-key-file'?: string;
    'new-signing-key-file'?: string;
    domain?: string;
    kid?: string;
    reason?: string;
    username?: string;
    'display-name'?: string;
    port?: string;
    limit?: string;
    'update-public-key'?: string;
    'distribution-port'?: string;
    'distribution-host'?: string;
    'distribution-cert-file'?: string;
    'distribution-key-file'?: string;
    'apk-java-path'?: string;
    'apk-apksigner-jar'?: string;
    'apk-certificate-sha256'?: string;
}
export declare function runPlatformCommand(cmd: string, values: PlatformCliOptions): Promise<void>;
export {};
