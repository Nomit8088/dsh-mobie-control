import type { PlatformStatus } from '@dsh-mobile/protocol';
import type { PlatformAccount } from './platform-auth.ts';
import type { ConsoleBotNodeView } from './platform-bots.ts';
import { type ConsoleContext } from './platform-console.ts';
import type { ConsoleHost, ConsoleHostAccess, ConsoleInventory, ConsoleOperation, ConsolePhone, PlatformControl } from './platform-control.ts';
import type { ConsoleNas } from './platform-nas.ts';
import type { PlatformVersionInventoryItem } from './platform-version.ts';
export declare const hostPath: (id: string) => string;
export declare const phonePath: (id: string) => string;
export declare const userPath: (id: string) => string;
export declare const operationPath: (id: string) => string;
export declare function section(title: string, body: string): string;
export declare function list(items: string[], empty: string): string;
export declare function link(path: string, label: string): string;
export declare function unifiedDeviceState(approval: ConsoleHost['host']['approval'], status: PlatformStatus): {
    code: 'revoked' | 'pending' | 'rejected' | 'disabled' | 'active';
    label: string;
    tone: 'active' | 'pending' | 'off' | '';
};
export declare function unifiedDevicePill(approval: ConsoleHost['host']['approval'], status: PlatformStatus): string;
export declare function overlayPill(status: ConsolePhone['overlayStatus']): string;
/** Single-track 1-click device lifecycle actions (with explicit irreversible revoke confirmation). */
export declare function unifiedDeviceActions(csrf: string, kind: 'instance' | 'registration', id: string, revision: number, approval: ConsoleHost['host']['approval'], status: PlatformStatus, returnTo: string, compact?: boolean): string;
export declare function reviewReceipt(view: ConsoleOperation | undefined, reloadUrl?: string): string;
/** Diagnostic checklist explaining why a phone can or cannot connect to a DSH host. */
export declare function hostDiagnosticStrip(view: ConsoleHost, access: ConsoleHostAccess, account: PlatformAccount | undefined, accountPhones: readonly ConsolePhone[]): string;
export declare function consoleOverview(context: ConsoleContext, hosts: ConsoleHost[], phones: ConsolePhone[], operations: ConsoleOperation[], versions: PlatformVersionInventoryItem[], resourceAttention?: string, botNodes?: readonly ConsoleBotNodeView[], trustBanner?: string, accounts?: readonly PlatformAccount[], receipt?: ConsoleOperation): string;
/** Focused Phone Registration page (computers now live solely under DSH 电脑). */
export declare function consoleDevices(context: ConsoleContext, accounts: readonly PlatformAccount[], _hosts: ConsoleHost[], phones: ConsolePhone[], appVersions: ReadonlyMap<string, PlatformVersionInventoryItem>, receipt?: ConsoleOperation): string;
export declare function consolePhone(context: ConsoleContext, phone: ConsolePhone, peers: ConsolePhone[], accounts: readonly PlatformAccount[], instances: string, report: PlatformVersionInventoryItem | undefined, review?: ConsoleOperation): string;
export declare function consoleInstances(context: ConsoleContext, hosts: ConsoleHost[], accounts?: readonly PlatformAccount[], accessByHost?: ReadonlyMap<string, ConsoleHostAccess>): string;
export type InstanceTab = 'overview' | 'members' | 'resources' | 'operations';
export declare function consoleInstance(context: ConsoleContext, view: ConsoleHost, peers: ConsoleHost[], accounts: readonly PlatformAccount[], phones: ConsolePhone[], access: ConsoleHostAccess, mode: ReturnType<PlatformControl['consoleMode']>, inventory: ConsoleInventory, versionReportAt: number | null, tab?: InstanceTab, resourceContent?: string, operations?: ConsoleOperation[], review?: ConsoleOperation): string;
export declare function accountPhonesTab(context: ConsoleContext, account: PlatformAccount, phones: readonly ConsolePhone[]): string;
export declare function accountHostsTab(context: ConsoleContext, account: PlatformAccount, hosts: readonly {
    view: ConsoleHost;
    access: ConsoleHostAccess;
}[], accountPhones: readonly ConsolePhone[]): string;
export declare function accountBotsTab(_context: ConsoleContext, _account: PlatformAccount, _botNodes: readonly ConsoleBotNodeView[], accountBotsHtml: string): string;
export declare function accountNasSection(context: ConsoleContext, account: PlatformAccount, nasList: readonly ConsoleNas[], hosts: readonly {
    view: ConsoleHost;
    access: ConsoleHostAccess;
}[], phones: readonly ConsolePhone[]): string;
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
