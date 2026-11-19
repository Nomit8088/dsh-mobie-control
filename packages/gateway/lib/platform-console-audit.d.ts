import { type ConsoleContext } from './platform-console.ts';
import type { PlatformStore } from './platform-store.ts';
export declare const auditIdCheck: (value: unknown) => value is string;
export declare function consoleAudit(context: ConsoleContext, store: PlatformStore, id?: string): string;
