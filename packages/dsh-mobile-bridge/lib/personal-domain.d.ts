import { type PersonalIdentity } from '@dsh-mobile/protocol';
import { type ProviderReader } from './platform-provider.ts';
import type { BridgeConfig } from './types.ts';
export interface PersonalDomain {
    /** Persist with the local grant. A different profile or history root requires a new grant. */
    readonly digest: string;
    recheck(): void;
    reserve?(identity: PersonalIdentity): void;
    /** No permission is implied by a match. Persist the returned physical identity with the session grant. */
    checkSession(id: string): Promise<string>;
    recheckSession(id: string, identity: string): void;
}
interface DomainOptions {
    reader: ProviderReader;
    config: BridgeConfig;
    dataDir: string;
    active?: () => boolean;
}
/** Only the launched profile's single, already mounted RC1 JSONL directory is eligible. No session handles or claims. */
export declare function bindPersonalDomain(options: DomainOptions): Promise<PersonalDomain>;
export {};
