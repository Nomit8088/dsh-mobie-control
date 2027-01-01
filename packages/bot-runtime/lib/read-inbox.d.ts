import type { ReadContext, ReadEvidence, ReadProvider } from './read-provider.ts';
export declare const inboxSources: ({
    serverId: string;
    service: "calendar";
    label: string;
    qualifier: string;
    aliases: string[];
} | {
    serverId: string;
    service: "gmail";
    label: string;
    qualifier: string;
    aliases: string[];
} | {
    serverId: string;
    service: "mail";
    label: string;
    qualifier: string;
    aliases: string[];
})[];
/** Only a successful read can supply evidence. Search titles and snippets are never a message body. */
export declare function uniqueMailBody(prior: readonly ReadEvidence[]): string | null;
export declare function inboxProviders(ctx: ReadContext): ReadProvider[];
