export declare const platformCommands: readonly ["platform-init", "platform-start", "platform-bootstrap", "platform-recover", "platform-status", "platform-audit", "platform-publish-keyset", "platform-bot-init-keyset", "platform-bot-publish-keyset"];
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
    'update-public-key'?: string;
    'distribution-port'?: string;
    'distribution-host'?: string;
    'distribution-cert-file'?: string;
    'distribution-key-file'?: string;
    'apk-java-path'?: string;
    'apk-apksigner-jar'?: string;
    'apk-certificate-sha256'?: string;
    'headers-timeout-ms'?: string;
    'request-timeout-ms'?: string;
    'upload-timeout-ms'?: string;
    'download-timeout-ms'?: string;
}
export declare function runPlatformCommand(cmd: string, values: PlatformCliOptions): Promise<void>;
