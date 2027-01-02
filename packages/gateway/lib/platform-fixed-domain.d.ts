import type { DatabaseSync } from 'node:sqlite';
import { type IrohEndpointDescriptor, type PlatformBindingSubject } from '@dsh-mobile/protocol';
export declare const wholeDomainConsent = "all-existing-history-and-future-desktop-business";
export type BusinessEndpoint = {
    socketUrl: string;
    tlsSpkiSha256B64: string;
    iroh?: IrohEndpointDescriptor;
};
export declare function validEndpoint(input: unknown): input is BusinessEndpoint;
/** The single protocol identity for a business binding: SHA-256 over the domain-separated tuple. */
export declare const businessBindingId: (subject: PlatformBindingSubject) => string;
export type DomainClaim = {
    domain_id: string;
    owner_id: string;
    operation_id: string;
    administrator: string;
};
export declare class FixedDomains {
    private readonly db;
    constructor(db: DatabaseSync);
    claim(host: string): DomainClaim | undefined;
    reported(host: string): {
        domain_id: string;
        endpoint: string | null;
    } | undefined;
    report(host: string, domain?: string, endpoint?: BusinessEndpoint): void;
    reserve(host: string, domain: string, owner: string, operation: string, actor: string, now: number): void;
}
