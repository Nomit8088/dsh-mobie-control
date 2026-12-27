import type { PlatformAccount } from './platform-auth.ts';
import { type ConsoleContext } from './platform-console.ts';
import type { ConsoleHost, ConsolePhone } from './platform-control.ts';
import type { ConsoleNas } from './platform-nas.ts';
import type { PlatformStore } from './platform-store.ts';
export declare const auditIdCheck: (value: unknown) => value is string;
export interface AuditLookups {
    readonly accounts?: readonly PlatformAccount[];
    readonly hosts?: readonly ConsoleHost[];
    readonly phones?: readonly ConsolePhone[];
    readonly nas?: readonly ConsoleNas[];
    readonly nodes?: readonly {
        nodeId: string;
        displayName: string;
    }[];
}
export declare function consoleAudit(context: ConsoleContext, store: PlatformStore, id?: string, lookups?: AuditLookups): string;
