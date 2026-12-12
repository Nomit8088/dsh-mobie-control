import { type SkillBundleRules } from './skill-bundle.ts';
export type Chunk = {
    offset: number;
    bytes: number;
    digest: string;
};
export type ArtifactFacts = {
    manifest_digest: string;
    bundle_digest: string;
    tree_digest: string;
    bytes: number;
};
export declare class SkillFiles {
    private readonly root;
    /** Personal library mode accepts local paths in stored artifacts. Default strict. */
    readonly rules: SkillBundleRules;
    constructor(database: string, rules?: SkillBundleRules);
    private stage;
    write(uploadId: string, part: Chunk, data: Buffer): Promise<void>;
    assemble(uploadId: string, parts: Chunk[], total: number): Promise<Buffer<ArrayBuffer>>;
    retain(uploadId: string, bytes: Buffer, digest: string): Promise<void>;
    /** Store a bundle built by the Gateway itself, e.g. a manifest rewrite. Same content addressing as an upload. */
    save(bytes: Buffer, digest: string): Promise<void>;
    inspect(facts: ArtifactFacts): Promise<{
        data: Buffer<ArrayBuffer>;
        recheck: () => void;
    }>;
    discard(uploadId: string): Promise<void>;
}
