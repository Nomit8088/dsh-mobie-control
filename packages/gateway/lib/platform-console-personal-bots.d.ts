import type { AccountBotManagementView } from './platform-bots.ts';
import type { PlatformBotDsh } from './platform-bot-dsh.ts';
import { type ConsoleContext } from './platform-console.ts';
export declare function personalBotAdminPath(accountId: string): string;
export declare function consoleAccountBots(context: ConsoleContext, accountId: string, view: AccountBotManagementView, options?: {
    saved?: boolean;
    isAdmin?: boolean;
    dshGrants?: ReturnType<PlatformBotDsh['activeForConsole']>;
}): string;
