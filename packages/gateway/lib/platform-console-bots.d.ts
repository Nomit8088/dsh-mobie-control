import type { PlatformAccount } from './platform-auth.ts';
import type { ConsoleBotNodeView, ConsoleBotView, PersonalBotAccountView } from './platform-bots.ts';
import { type ConsoleContext } from './platform-console.ts';
export interface AccountPersonalBotSummary {
    readonly account: PlatformAccount;
    readonly view: PersonalBotAccountView;
}
export declare function botGrantDrawerPath(nodeId: string, botId: string): string;
export declare function consoleBots(context: ConsoleContext, botNodes: readonly ConsoleBotNodeView[], accounts: readonly PlatformAccount[], personalSummaries: readonly AccountPersonalBotSummary[], options?: {
    selectedBot?: {
        node: ConsoleBotNodeView;
        bot: ConsoleBotView;
    };
    savedNotice?: 'saved' | 'saved-first';
    errorMessage?: string;
}): string;
