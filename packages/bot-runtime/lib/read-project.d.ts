import type { ReadContext, ReadProvider } from './read-provider.ts';
/** Includes unavailable names solely for matching the owner's source restrictions. */
export declare function projectSources({ options, session }: ReadContext): {
    serverId: string;
    service: string;
    label: string;
    qualifier: string;
    aliases: string[];
}[];
export declare function projectProviders(ctx: ReadContext): ReadProvider[];
