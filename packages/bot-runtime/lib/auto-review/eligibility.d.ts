/** Reused on every turn grant hit, even when no model call is required. */
export declare function reviewCandidate(userIntent: string, rawEvidence: unknown, rawAction: unknown): "stale" | "insufficient_evidence" | "out_of_scope" | "uncertain" | "sensitive" | {
    evidence: import("@dsh-mobile/protocol").MacBrowserEvidence;
    action: import("@dsh-mobile/protocol").MacBrowserAction;
    prompt: {
        value?: string | undefined;
        intent: {
            resource: string;
            scope: string | undefined;
            state: string | undefined;
            sort: string | undefined;
        };
        operation: "click" | "select";
        kind: "filter" | "query" | "paginate";
        field: "scope" | "state" | "sort" | "page";
    };
};
