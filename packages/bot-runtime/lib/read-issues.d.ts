import type { ReadContext, ReadProvider } from './read-provider.ts';
export declare const issueSource: {
    serverId: string;
    service: string;
    label: string;
    qualifier: string;
    aliases: string[];
};
export declare function issueProviders(ctx: ReadContext, projects: ReadProvider[], record: (save: () => void) => void): ReadProvider[];
