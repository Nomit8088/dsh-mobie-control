import { type SkillManifest } from './skill-resources.ts';
export declare const MAX_BUNDLE_BYTES: number;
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
export declare function packSkillBundle(root: string): Promise<Buffer>;
