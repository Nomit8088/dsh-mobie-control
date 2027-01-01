import type { BotAuthenticatedSession } from './admission.ts';
import type { ReadAction, ServiceGrant } from './engine/read-services.ts';
import type { BotWssServerOptions } from './transport.ts';
import type { ReadTrial } from './engine/read-directory.ts';
export type ReadContext = {
    session: BotAuthenticatedSession;
    options: Pick<BotWssServerOptions, 'admission' | 'ledger' | 'connectorAccess' | 'google' | 'mail' | 'appConnections'>;
    assertAccess: () => void;
    watchGrants?: ReadTrial['watchGrants'];
    text: string;
    timeZone: string;
    now: () => number;
    turnId: string;
};
export type ReadEvidence = {
    serverId: string;
    service?: string;
    action: string;
    text: string;
};
export type ReadProvider = {
    grant: ServiceGrant & {
        service: string;
        aliases?: string[];
        usage: string;
    };
    plan: (action: ReadAction, query: string, prior: readonly ReadEvidence[]) => {
        version: string;
        freshness: string;
        concurrency?: 1 | 2;
        resource?: string;
        historical?: boolean;
        execute: (signal: AbortSignal) => Promise<{
            text: string;
        }>;
    } | null;
};
/** No remote discovery. A lease holds an action binding, never a credential or a prior result. */
export declare function managedReads(ctx: ReadContext, begin: (services: () => ServiceGrant[]) => ReadTrial): ReadTrial;
