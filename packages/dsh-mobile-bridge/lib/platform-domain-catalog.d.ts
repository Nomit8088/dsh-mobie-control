type List = () => Promise<readonly {
    header: {
        id: string;
    };
    location?: {
        path?: string;
    };
}[]>;
export interface DomainCatalogObservation {
    domain: string;
    fingerprint: string;
    providerCount: number;
    onDiskCount: number;
    missing: number;
    extra: number;
    counts: {
        legacy: number;
        v3: number;
        v4: number;
    };
    issues: string[];
    contentStatus: "unverified";
    modeEligible: false;
}
/** Offline preflight only. Provider membership and concurrent changes require scanDomainCatalog. */
export declare function scanDomainDiskIssues(root: string): Promise<string[]>;
/** Host-local metadata check. No history handles, session headers, paths or IDs in the result. */
export declare function scanDomainCatalog(root: string, list: List): Promise<DomainCatalogObservation>;
/** Monotonic local observation number, never an admission token. A caller retaining an
 * independent revision floor can also detect a consistent backup rollback/deletion. */
export declare function observeDomainCatalog(options: {
    root: string;
    dataDir: string;
    hostId: string;
    list: List;
    minimumRevision?: number;
}): Promise<{
    observation: DomainCatalogObservation;
    revision: number;
}>;
export {};
