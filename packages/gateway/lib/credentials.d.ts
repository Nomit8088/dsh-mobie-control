export declare const ADMIN_TOKEN_FILE = "admin.token";
export declare function generateSecret(): string;
export declare function timingSafeEqualString(left: string, right: string): boolean;
export interface SecretFileResult {
    value: string;
    path: string;
    created: boolean;
}
export declare function loadOrCreateAdminToken(dataDir: string): Promise<SecretFileResult>;
/** Remove only retired credential entries directly under the configured data root.
 * lstat + unlink never follows a symlink or recursively removes a directory.
 */
export declare function removeLegacyWorkerCredential(dataDir: string): Promise<void>;
