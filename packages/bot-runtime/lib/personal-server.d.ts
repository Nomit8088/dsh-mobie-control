import { type PersonalScope } from '@dsh-mobile/protocol';
import { PersonalTargetServer, type PersonalBusiness, type PersonalPeer } from '@dsh-mobile/protocol/personal-target';
import type { PersonalNode } from './personal-node.ts';
export declare function generatePersonalTls(): Promise<{
    certPem: string;
    keyPem: string;
}>;
export type BotGrant = 'read' | 'chat' | 'model';
export declare function botScope(node: PersonalNode, grant: BotGrant): PersonalScope;
type Chat = {
    connect(peer: PersonalPeer): Promise<PersonalBusiness>;
    close(): Promise<void>;
};
/** This owner controls exactly one local definition. No platform, HTTP control plane or DSH is composed here. */
export declare class PersonalBotHost {
    readonly target: PersonalTargetServer;
    private readonly node;
    private readonly chat;
    private active?;
    private closed;
    private opening;
    private generation;
    constructor(node: PersonalNode, chat: Chat, methods: readonly string[], witness: (node: PersonalNode) => string);
    get network(): {
        vpnAddresses: string[];
        vpnHost?: string;
        vpnPort?: number;
        host: string;
        port: number;
    } | undefined;
    restore(): Promise<boolean>;
    enable(host: string): Promise<{
        host: string;
        port: number;
        fingerprint: string;
    }>;
    private bind;
    selectVpn(host?: string): Promise<void>;
    issue(grant: BotGrant): Promise<import("@dsh-mobile/protocol").PersonalInvite>;
    private retire;
    disable(): Promise<void>;
    close(): Promise<void>;
}
export {};
