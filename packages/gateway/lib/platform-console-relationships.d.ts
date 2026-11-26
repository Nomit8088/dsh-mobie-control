import type { PlatformAccount } from './platform-auth.ts';
import { type ConsoleContext } from './platform-console.ts';
import type { ConsoleHost, ConsoleHostAccess, ConsoleOperation, ConsolePhone } from './platform-control.ts';
import type { ConsoleNas } from './platform-nas.ts';
import type { ResourceOperation, ResourceView } from './platform-resources.ts';
export declare const relationshipsPath = "/console/relationships";
export declare const relationshipControlPath = "/admin/relationships";
type Instance = {
    view: ConsoleHost;
    access: ConsoleHostAccess;
    settled: boolean;
};
type RelationshipSelection = {
    accountId?: string;
    review?: ConsoleOperation;
    resourceOperation?: ResourceOperation;
    saved?: boolean;
    unchangedReview?: boolean;
    error?: {
        message: string;
        node?: string;
    };
};
export declare function consoleRelationships(context: ConsoleContext, accounts: PlatformAccount[], instances: Instance[], phones: ConsolePhone[], resources: ResourceView[], nas: ConsoleNas[], selection?: RelationshipSelection): string;
export {};
