import { type SkillManifest } from './skill-resources.ts';
export declare const MAX_BUNDLE_BYTES: number;
/** Redacted rejection class. Never carries a path, name or file content. */
export type SkillBundleReason = 'link' | 'sensitive' | 'too-large' | 'path' | 'manifest' | 'content' | 'unreadable' | 'invalid';
/** Reason attached by `packSkillBundle` and the verifiers. Unknown errors map to `invalid`. */
export declare function skillBundleReason(error: unknown): SkillBundleReason;
export declare function assertSkillText(text: string): void;
export declare function verifySkillBundle(bytes: Buffer): {
    manifest: SkillManifest;
    manifestDigest: string;
    treeDigest: string;
    bundleDigest: string;
};
/** Verified file bytes in manifest order. Callers write them only below their own staging directory. */
export declare function unpackSkillBundle(bytes: Buffer): {
    files: {
        path: string;
        data: Buffer<ArrayBuffer>;
    }[];
    manifest: SkillManifest;
    manifestDigest: string;
    treeDigest: string;
    bundleDigest: string;
};
export interface SkillPackOptions {
    /** Local editor or OS metadata names to leave out, e.g. `.DS_Store`. Never applied to release trees. */
    ignore?(name: string): boolean;
}
export declare function packSkillBundle(root: string, options?: SkillPackOptions): Promise<Buffer>;
