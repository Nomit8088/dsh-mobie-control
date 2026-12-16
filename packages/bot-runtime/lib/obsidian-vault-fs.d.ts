import { type Stats } from "node:fs";
export declare const MAX_VAULT_ENTRIES = 50000;
export interface VaultStoragePaths {
    readonly container: string;
    readonly root: string;
    readonly stage: string;
    readonly backup: string;
}
export interface InspectedVaultPath {
    readonly absolute: string;
    readonly stats: Stats | undefined;
}
export declare function pathKey(segment: string): string;
export declare function vaultPathParts(path: string, access?: "notes" | "checkout"): string[];
export declare function isMarkdown(path: string): boolean;
export declare function validateVaultAccount(accountId: string): void;
export declare function vaultStorage(dataDir: string, accountId: string, create: boolean): Promise<VaultStoragePaths | undefined>;
export declare function recoverVault(paths: VaultStoragePaths): Promise<boolean>;
export declare function publishVault(paths: VaultStoragePaths, hadActive: boolean, signal?: AbortSignal, check?: () => void): Promise<void>;
export declare function discardStage(paths: VaultStoragePaths): Promise<void>;
export declare function stageVault(paths: VaultStoragePaths, signal?: AbortSignal): Promise<void>;
export declare function inspectVaultPath(root: string, parts: readonly string[], options?: {
    readonly missingLeaf?: boolean;
    readonly createParents?: boolean;
}): Promise<InspectedVaultPath>;
export declare function verifyVaultMetadata(root: string, signal?: AbortSignal): Promise<void>;
export declare function measureVault(root: string, limit: number, signal?: AbortSignal, changing?: boolean | "git"): Promise<number>;
export declare function readVaultBytes(root: string, parts: readonly string[], limit: number, signal?: AbortSignal): Promise<{
    bytes: Buffer;
    stats: Stats;
}>;
export declare function decodeVaultText(bytes: Buffer): string;
export declare function storeVaultNote(root: string, parts: readonly string[], path: InspectedVaultPath, bytes: Buffer, signal?: AbortSignal): Promise<void>;
