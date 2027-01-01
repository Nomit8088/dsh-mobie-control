/** Reused on every turn grant hit, even when no model call is required. */
export declare function reviewCandidate(userIntent: string, rawEvidence: unknown, rawAction: unknown): "stale" | "uncertain" | "sensitive" | "out_of_scope" | "insufficient_evidence" | {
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
