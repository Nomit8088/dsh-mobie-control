import type { PlatformAccount } from './platform-auth.ts';
import type { AccountBotManagementView, ConsoleBotNodeView, PlatformBots } from './platform-bots.ts';
import { type PlatformBotGroups } from './platform-bot-groups.ts';
import { type ConsoleContext } from './platform-console.ts';
export interface AccountBotSummary {
    readonly account: PlatformAccount;
    readonly view: Omit<AccountBotManagementView, 'nodes' | 'bots'>;
}
export declare function consoleBots(context: ConsoleContext, botNodes: readonly ConsoleBotNodeView[], accountSummaries: readonly AccountBotSummary[], listing: ReturnType<PlatformBots['userBotPage']>, options?: {
    sharedGroups?: ReturnType<PlatformBotGroups['adminGroups']>;
    savedNotice?: 'saved' | 'saved-first';
    errorMessage?: string;
}): string;
