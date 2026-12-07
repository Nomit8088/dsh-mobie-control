import type { SensitiveAppPolicy } from "./helper-client.ts";
import type { HelperStatusSnapshot, MacHostDiskInfo, MacHostProfile } from "./types.ts";
export declare function parseDfOutput(stdout: string): MacHostDiskInfo[];
export declare function parseVmStatFreeGb(stdout: string): number | null;
export interface CollectHostProfileOptions {
    readonly helperStatus?: HelperStatusSnapshot | null;
    readonly sensitiveAppPolicy: SensitiveAppPolicy;
    readonly fallbackDisplay?: {
        readonly width: number;
        readonly height: number;
    };
}
export declare function collectMacHostProfile(options: CollectHostProfileOptions): Promise<MacHostProfile>;
