export declare const ADMIN_TOKEN_FILE = "admin.token";
/** 32 bytes of CSPRNG output, base64url without padding (43 characters). */
export declare function generateAdminToken(): string;
export interface AdminTokenResult {
    token: string;
    path: string;
    /** True when this call minted a fresh token (first start or corrupt file). */
    created: boolean;
}
/**
 * Read `<dataDir>/admin.token`, creating it when absent or unusable.
 * A corrupt/blank file is replaced rather than trusted.
 */
export declare function loadOrCreateAdminToken(dataDir: string): Promise<AdminTokenResult>;
