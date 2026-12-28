import { type PersonalRpc } from '@dsh-mobile/protocol';
import type { FileScope, FileService } from './files.ts';
export declare const FILE_METHODS: readonly ["file/list", "file/stat", "file/read", "file/read/abort"];
type Request = PersonalRpc<typeof FILE_METHODS[number]>;
type Root = {
    path: string;
    check(): void;
};
export declare function personalFile(files: FileService, scope: FileScope, key: string, req: Request, capture: () => Promise<Root>): Promise<Record<string, never> | {
    name: string;
    bytes: number;
    kind: string;
    previewable: boolean;
    inWorkspace: boolean;
    version: string;
} | {
    offset: number;
    length: number;
    data: string;
    version: string;
    bytes: number;
    eof: boolean;
    kind: string;
} | {
    sessionId: string;
    items: {
        name: string;
        bytes: number;
        kind: string;
        previewable: boolean;
        inWorkspace: boolean;
        version: string;
        seq: number;
        index: number;
    }[];
    truncated: boolean;
} | undefined>;
export {};
