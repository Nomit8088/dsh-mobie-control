export type Chunk = {
    offset: number;
    bytes: number;
    digest: string;
};
export declare class SkillFiles {
    private readonly root;
    constructor(database: string);
    private stage;
    write(uploadId: string, part: Chunk, data: Buffer): Promise<void>;
    assemble(uploadId: string, parts: Chunk[], total: number): Promise<Buffer<ArrayBuffer>>;
    retain(uploadId: string, bytes: Buffer, digest: string): Promise<void>;
    discard(uploadId: string): Promise<void>;
}
