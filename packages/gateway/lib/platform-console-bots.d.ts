import type { PlatformAccount } from './platform-auth.ts';
import type { AccountBotItemView, AccountBotManagementView, ConsoleBotNodeView } from './platform-bots.ts';
import { type ConsoleContext } from './platform-console.ts';
export interface AccountBotSummary {
    readonly account: PlatformAccount;
    readonly view: AccountBotManagementView;
}
export declare function consoleBots(context: ConsoleContext, botNodes: readonly ConsoleBotNodeView[], accountSummaries: readonly AccountBotSummary[], userBots: readonly AccountBotItemView[], options?: {
    savedNotice?: 'saved' | 'saved-first';
    errorMessage?: string;
}): string;
