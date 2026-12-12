import { type SkillManifest } from './skill-resources.ts';
/**
 * Optional relaxations. `localPaths` accepts local file system paths inside file contents. Only a personal library opts in:
 * its skills run on the owner's own computers. Credentials, metadata and path names keep the strict rules.
 */
export interface SkillBundleRules {
    localPaths?: boolean;
    /**
     * A credential key followed by a reference instead of a value (a variable, call, environment lookup, placeholder or constant
     * name), and restricted file names marked `.example`, `.sample` or `.template`, are allowed. Literal values, key material,
     * inline URL passwords and known token prefixes stay rejected.
     */
    credentialReferences?: boolean;
}
export declare const MAX_BUNDLE_BYTES: number;
/** Redacted rejection class. Never carries a path, name or file content. */
export type SkillBundleReason = 'link' | 'sensitive' | 'too-large' | 'path' | 'manifest' | 'content' | 'unreadable' | 'invalid';
/** Reason attached by `packSkillBundle` and the verifiers. Unknown errors map to `invalid`. */
export declare function skillBundleReason(error: unknown): SkillBundleReason;
export declare function assertSkillText(text: string, rules?: SkillBundleRules): void;
/** Whether text contains a local file system path under the strict rule. For notices only. */
export declare function skillTextHasLocalPath(text: string): boolean;
export declare function verifySkillBundle(bytes: Buffer, rules?: SkillBundleRules): {
    manifest: SkillManifest;
    manifestDigest: string;
    treeDigest: string;
    bundleDigest: string;
};
/** Verified file bytes in manifest order. Callers write them only below their own staging directory. */
export declare function unpackSkillBundle(bytes: Buffer, rules?: SkillBundleRules): {
    files: {
        path: string;
        data: Buffer<ArrayBuffer>;
    }[];
    manifest: SkillManifest;
    manifestDigest: string;
    treeDigest: string;
    bundleDigest: string;
};
export interface SkillPackOptions extends SkillBundleRules {
    /** Local editor or OS metadata file names to leave out, e.g. `.DS_Store`. Never applied to release trees. */
    ignore?(name: string): boolean;
    /** Local cache directory names to leave out with their contents, e.g. `__pycache__`. Never applied to release trees. */
    ignoreDirectory?(name: string): boolean;
}
export declare function packSkillBundle(root: string, options?: SkillPackOptions): Promise<Buffer>;
export interface SkillFileData {
    path: string;
    data: Buffer;
}
/**
 * Files of one skill folder under the same rules as `packSkillBundle`, without requiring `manifest.yaml`.
 * Personal library mode reads DSH-native folders this way and supplies the manifest itself.
 */
export declare function readSkillDirectory(root: string, options?: SkillPackOptions): Promise<SkillFileData[]>;
/** Canonical bundle for in-memory files, e.g. after Gateway rewrites `manifest.yaml`. Same checks as a packed folder. */
export declare function packSkillFiles(files: readonly SkillFileData[], rules?: SkillBundleRules): Buffer;
/** `manifest.yaml` text for the given v1 fields, as canonical JSON. Rejects anything the verifier would not read back. */
export declare function skillManifestText(fields: Omit<SkillManifest, 'files'>): string;
