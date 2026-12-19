export declare const negative: RegExp;
export declare const versionPattern: RegExp;
export declare const versionLabels: (s: string) => string[];
type Requirement = {
    value: string;
    excluded: boolean;
};
/** A workspace can be refined by its session. Final evidence must prove every constraint. */
export declare function matchRelease(requested: Requirement[], labels: string[], partial?: boolean): boolean;
type Field = 'host' | 'project' | 'session';
type Term = {
    field: Field;
    name: string;
    excluded: boolean;
    id?: boolean;
};
/** Parse selectors before consulting the directory. A missing name is still a constraint. */
export declare function targetLanguage(raw: string, workspaceAction?: boolean): {
    filter: <T>(field: Field, rows: T[], names: (row: T) => string[]) => {
        explicit: boolean;
        rows: T[];
    };
    body: string;
    decode: (s: string) => string;
    text: string;
    terms: Term[];
    requested: Requirement[];
};
/** Consume a complete workspace command. Unparsed qualifiers must not become model defaults. */
export declare function workspaceCommand(raw: string): {
    filter: <T>(field: Field, rows: T[], names: (row: T) => string[]) => {
        explicit: boolean;
        rows: T[];
    };
    mode: string;
    name: string;
    source: string | undefined;
    sourceId: boolean;
};
export {};
