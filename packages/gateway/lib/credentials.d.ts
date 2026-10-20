export declare const ADMIN_TOKEN_FILE = "admin.token";
export declare const WORKER_CREDENTIAL_FILE = "worker.credential";
export declare function generateSecret(): string;
export declare function timingSafeEqualString(left: string, right: string): boolean;
export interface SecretFileResult {
    value: string;
    path: string;
    created: boolean;
}
export declare function loadOrCreateAdminToken(dataDir: string): Promise<SecretFileResult>;
export declare function loadOrCreateWorkerCredential(dataDir: string): Promise<SecretFileResult>;
