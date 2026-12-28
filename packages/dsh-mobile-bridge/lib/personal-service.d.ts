import { type PersonalScope } from '@dsh-mobile/protocol';
import type { Bridge } from './bridge.ts';
type Deps = ReturnType<Bridge['personalDependencies']>;
type Check = () => void;
/** Only an explicit owner action can persist a restartable listener. State and authority are separate. */
export declare class PersonalService {
    private readonly deps;
    private readonly name;
    private readonly directory;
    private readonly preference;
    private revision;
    private current?;
    private closed;
    private queue;
    constructor(deps: Deps, name: string);
    private keys;
    private remember;
    restore(): Promise<void>;
    private enable;
    private createTarget;
    private retired;
    private disable;
    private offline;
    private status;
    execute(input: unknown, guard?: Check): Promise<{
        sessions: {
            sessionId: string;
            title: string | undefined;
            workspaceId: string | undefined;
            canSend: boolean;
            permission: string | undefined;
            canReadFiles: boolean;
            canApprove: boolean;
            canAnswer: boolean;
        }[];
        workspaces: {
            workspaceId: string;
            title: string;
            permission: string;
        }[];
        revision: number;
        transition: "blocked" | ("ready" | "released" | "unused") | undefined;
        enabled: boolean;
        blocked: boolean;
        addresses: never[];
        devices: never[];
    } | {
        pending: {
            inviteId: string;
            bindingId: string;
            deviceName: string;
            expiresAt: number;
            shortCode: string;
            phoneOK: boolean;
            ownerOK: boolean;
        } | undefined;
        invite: {
            svg: string | undefined;
            inviteId: string;
            expiresAt: number;
            scope: PersonalScope;
        } | undefined;
        sessions: {
            sessionId: string;
            title: string | undefined;
            workspaceId: string | undefined;
            canSend: boolean;
            permission: string | undefined;
            canReadFiles: boolean;
            canApprove: boolean;
            canAnswer: boolean;
        }[];
        workspaces: {
            workspaceId: string;
            title: string;
            permission: string;
        }[];
        host: string | undefined;
        port: number | undefined;
        devices: {
            bindingId: string;
            deviceName: string;
            grantRev: number;
            scope: PersonalScope;
            createdAt: number;
        }[];
        vpnAddresses?: string[] | undefined;
        vpnHost?: string;
        vpnPort?: number;
        revision: number;
        transition: "blocked" | "ready" | "unused" | undefined;
        enabled: boolean;
        blocked: boolean;
        addresses: string[];
    } | {
        revision: number;
        inviteId: any;
        active: boolean;
        pending: {
            inviteId: string;
            bindingId: string;
            deviceName: string;
            expiresAt: number;
            shortCode: string;
            phoneOK: boolean;
            ownerOK: boolean;
        } | undefined;
        receipt?: undefined;
    } | {
        receipt: "accepted" | "unknown" | "not_dispatched";
        revision?: undefined;
        inviteId?: undefined;
        active?: undefined;
        pending?: undefined;
    }>;
    stop(): Promise<void>;
}
export {};
