import type { PlatformAccount } from './platform-auth.ts';
import { type ConsoleContext } from './platform-console.ts';
import type { ConsoleHost, ConsoleHostAccess, ConsolePhone } from './platform-control.ts';
import { type ConsoleNas } from './platform-nas.ts';
export interface NasHostView {
    readonly view: ConsoleHost;
    readonly access: ConsoleHostAccess;
}
export declare function nasHostReadability(path: ConsoleNas['paths'][number], view: ConsoleHost | undefined): {
    ready: boolean;
    label: string;
};
export declare function nasOverview(nas: ConsoleNas, hosts: readonly NasHostView[]): {
    readyCount: number;
    grantImpact: string;
    revokeImpact: string;
    paths: {
        removeImpact: string;
        name: string;
        ready: boolean;
        label: string;
        hostId: string;
        state: "waiting" | "ready" | "unavailable" | "stale";
        reportedAt: number | null;
    }[];
};
export declare const addPathImpact = "\u6DFB\u52A0\u540E\u8BF7\u5728\u6B64\u7535\u8111\u7684 Bridge \u914D\u7F6E\u672C\u673A\u53EA\u8BFB\u6302\u8F7D\u3002\u7B49\u5F85\u7B7E\u540D\u4E0A\u62A5\uFF0C\u518D\u6838\u5BF9\u8D26\u53F7\u4E0E\u624B\u673A\u6388\u6743\u3002";
export declare function diagnoseNasAccount(nas: ConsoleNas, accountId: string, hosts: readonly NasHostView[], phones: readonly ConsolePhone[], active?: boolean): {
    hasGrant: boolean;
    hasReadyHost: boolean;
    appReachable: boolean;
    paths: {
        name: string;
        member: boolean;
        matching: ConsolePhone[];
        ready: boolean;
        label: string;
        hostId: string;
        state: "waiting" | "ready" | "unavailable" | "stale";
        reportedAt: number | null;
    }[];
    summary: string;
    tone: string;
};
export declare function accountNasContent(context: ConsoleContext, account: PlatformAccount, nasList: readonly ConsoleNas[], hosts: readonly NasHostView[], phones: readonly ConsolePhone[]): string;
export declare function consoleNasDirectory(context: ConsoleContext, nasList: readonly ConsoleNas[], hosts: readonly NasHostView[], accounts: readonly PlatformAccount[], phones: readonly ConsolePhone[], banner?: {
    kind: 'notice' | 'error';
    message: string;
    node?: string;
}): string;
