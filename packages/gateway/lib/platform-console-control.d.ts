import type { PlatformAccount } from './platform-auth.ts';
import type { ConsoleBotNodeView } from './platform-bots.ts';
import { type ConsoleContext } from './platform-console.ts';
import type { ConsoleHost, ConsoleHostAccess, ConsoleInventory, ConsoleOperation, ConsolePhone, PlatformControl } from './platform-control.ts';
import type { PlatformVersionInventoryItem } from './platform-version.ts';
export declare const hostPath: (id: string) => string;
export declare const phonePath: (id: string) => string;
export declare const userPath: (id: string) => string;
export declare const operationPath: (id: string) => string;
export declare function section(title: string, body: string): string;
export declare function list(items: string[], empty: string): string;
export declare function link(path: string, label: string): string;
export declare function consoleOverview(context: ConsoleContext, hosts: ConsoleHost[], phones: ConsolePhone[], operations: ConsoleOperation[], versions: PlatformVersionInventoryItem[], resourceAttention?: string, botNodes?: readonly ConsoleBotNodeView[], trustBanner?: string): string;
export declare function consoleDevices(context: ConsoleContext, accounts: readonly PlatformAccount[], hosts: ConsoleHost[], phones: ConsolePhone[], appVersions: ReadonlyMap<string, PlatformVersionInventoryItem>): string;
export declare function reviewReceipt(view: ConsoleOperation | undefined): string;
export declare function consolePhone(context: ConsoleContext, phone: ConsolePhone, peers: ConsolePhone[], accounts: readonly PlatformAccount[], instances: string, report: PlatformVersionInventoryItem | undefined, review?: ConsoleOperation): string;
export declare function consoleInstances(context: ConsoleContext, hosts: ConsoleHost[]): string;
export type InstanceTab = 'overview' | 'members' | 'resources' | 'operations';
export declare function consoleInstance(context: ConsoleContext, view: ConsoleHost, peers: ConsoleHost[], accounts: readonly PlatformAccount[], phones: ConsolePhone[], access: ConsoleHostAccess, mode: ReturnType<PlatformControl['consoleMode']>, inventory: ConsoleInventory, versionReportAt: number | null, tab?: InstanceTab, resourceContent?: string, operations?: ConsoleOperation[], review?: ConsoleOperation): string;
export declare function relatedAccountAccess(phones: ConsolePhone[], instances: {
    view: ConsoleHost;
    access: ConsoleHostAccess;
}[]): string;
export declare function phoneAuthorizations(registrationId: string, hosts: {
    view: ConsoleHost;
    access: ConsoleHostAccess;
}[]): string;
export declare function personalAccess(accountId: string, phones: ConsolePhone[], instances: {
    view: ConsoleHost;
    access: ConsoleHostAccess;
}[], appVersions: ReadonlyMap<string, PlatformVersionInventoryItem>): string;
export declare function consoleOperations(context: ConsoleContext, views: ConsoleOperation[], resources?: string): string;
export declare function consoleOperation(context: ConsoleContext, view: ConsoleOperation): string;
