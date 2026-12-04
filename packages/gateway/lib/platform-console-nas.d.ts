import type { PlatformAccount } from './platform-auth.ts';
import { type ConsoleContext } from './platform-console.ts';
import type { ConsoleHost, ConsoleHostAccess, ConsolePhone } from './platform-control.ts';
import { type ConsoleNas } from './platform-nas.ts';
export interface NasHostView {
    readonly view: ConsoleHost;
    readonly access: ConsoleHostAccess;
}
export declare function nasHostReadability(path: ConsoleNas['paths'][number], host: ConsoleHost | undefined): {
    ready: boolean;
    label: string;
    tone: 'active' | 'pending' | 'off';
};
export declare function diagnoseNasAccount(nas: ConsoleNas, accountId: string, hosts: readonly NasHostView[], phones: readonly ConsolePhone[]): {
    hasGrant: boolean;
    hasReadyHost: boolean;
    appReachable: boolean;
    summary: string;
    tone: 'active' | 'pending' | '';
};
export declare function consoleNasDirectory(context: ConsoleContext, nasList: readonly ConsoleNas[], hosts: readonly NasHostView[], accounts: readonly PlatformAccount[], phones: readonly ConsolePhone[], banner?: {
    kind: 'notice' | 'error';
    message: string;
}): string;
