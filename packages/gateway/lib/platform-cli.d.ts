export declare const platformCommands: readonly ["platform-init", "platform-start", "platform-bootstrap", "platform-recover", "platform-status", "platform-audit", "platform-publish-keyset"];
export interface PlatformCliOptions {
    'data-dir'?: string;
    witness?: string;
    origin?: string;
    'signing-key-file'?: string;
    'keyset-file'?: string;
    username?: string;
    'display-name'?: string;
    port?: string;
    limit?: string;
}
export declare function runPlatformCommand(cmd: string, values: PlatformCliOptions): Promise<void>;
