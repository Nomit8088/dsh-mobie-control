import { type SkillManifest } from '@dsh-mobile/protocol';
export declare const MAX_BUNDLE_BYTES: number;
export declare function assertSkillText(text: string): void;
export declare function verifySkillBundle(bytes: Buffer): {
    manifest: SkillManifest;
    manifestDigest: string;
    treeDigest: string;
    bundleDigest: string;
};
export declare function packSkillBundle(root: string): Promise<Buffer>;
