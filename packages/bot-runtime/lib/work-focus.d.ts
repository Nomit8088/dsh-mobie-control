import type { BotWorkReadArgs } from '@dsh-mobile/protocol';
export declare function matchingWork<T extends {
    row: {
        title: string;
        searchText?: string;
    };
    label: string;
}>(candidates: T[], hint: string, allowTypo: boolean): T[];
export declare const redo: RegExp;
export declare function focusConstraints(text: string): {
    earlier: boolean;
    first: boolean;
    dated: boolean;
    singleRun: boolean;
    latestRun: boolean;
    latestFinish: boolean;
    evening: boolean;
    unfinished: boolean;
    multiHost: boolean;
    redo: boolean;
};
export declare function explicitChange(text: string): string | undefined;
export declare function continuesWork(text: string): boolean;
export declare function constrainPeriod(text: string, query: BotWorkReadArgs, zone: string, now: number): BotWorkReadArgs | null;
