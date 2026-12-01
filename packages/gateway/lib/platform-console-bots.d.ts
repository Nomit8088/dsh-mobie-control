import type { PlatformAccount } from './platform-auth.ts';
import type { ConsoleBotNodeView, PersonalBotAccountView } from './platform-bots.ts';
import { type ConsoleContext } from './platform-console.ts';
export interface AccountPersonalBotSummary {
    readonly account: PlatformAccount;
    readonly view: PersonalBotAccountView;
}
export declare function consoleBots(context: ConsoleContext, botNodes: readonly ConsoleBotNodeView[], accounts: readonly PlatformAccount[], personalSummaries: readonly AccountPersonalBotSummary[]): string;
