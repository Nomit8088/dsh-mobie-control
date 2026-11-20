import type { PlatformAccount } from './platform-auth.ts';
import { type ConsoleContext } from './platform-console.ts';
import type { ConsoleHostAccess } from './platform-control.ts';
import type { ResourceOperation, ResourceView } from './platform-resources.ts';
export declare function resourceChanges(operations: ResourceOperation[], resources: ResourceView[], accounts: readonly PlatformAccount[]): string;
export declare function resourcePanel(context: ConsoleContext, hostId: string, hostName: string, resources: ResourceView[], operations: ResourceOperation[], accounts: readonly PlatformAccount[], access: ConsoleHostAccess, selected?: ResourceView, emptyReportAt?: number | null): string;
export declare function accountResources(accountId: string, resources: ResourceView[], hostNames: Map<string, string>, admin: boolean): string;
export declare function resourceResult(context: ConsoleContext, op: ResourceOperation): string;
