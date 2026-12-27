import type { PlatformAccount } from './platform-auth.ts';
import type { AccountBotItemView, AccountBotManagementView, ConsoleBotNodeView } from './platform-bots.ts';
import type { PlatformBotDsh } from './platform-bot-dsh.ts';
import { type ConsoleContext } from './platform-console.ts';
export declare function personalBotAdminPath(accountId: string): string;
export declare function policyPermissions(policy: AccountBotManagementView['policy'], isAdmin: boolean): string[];
export declare function nodePolicyStatus(node: ConsoleBotNodeView): string;
export declare function personalBotReceipt(bot: AccountBotItemView): string;
export declare function personalBotAction(csrf: string, bot: AccountBotItemView, policy: AccountBotManagementView['policy'], owner?: PlatformAccount, node?: ConsoleBotNodeView, returnTo?: string): string;
export declare function consoleAccountBots(context: ConsoleContext, accountId: string, view: AccountBotManagementView, options?: {
    saved?: boolean;
    isAdmin?: boolean;
    account?: PlatformAccount;
    botNodes?: readonly ConsoleBotNodeView[];
    dshGrants?: ReturnType<PlatformBotDsh['activeForConsole']>;
}): string;
