import type { PersonalBotAccountView } from './platform-bots.ts';
import { type ConsoleContext } from './platform-console.ts';
export declare function personalBotAdminPath(accountId: string): string;
export declare function consolePersonalBots(context: ConsoleContext, accountId: string, view: PersonalBotAccountView): string;
