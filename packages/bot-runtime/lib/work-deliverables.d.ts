import { type BotDeliverableSummary } from '@dsh-mobile/protocol';
import type { BotAuthenticatedSession } from './admission.ts';
import type { BotSandboxFs } from './capabilities/sandbox-fs.ts';
import type { BotLedger } from './ledger.ts';
import type { WorkSource } from './work-read.ts';
/** Match the browser's entire native result to the one registration observed inside execute(). */
export declare function matchesDelivery(tool: string, file: BotDeliverableSummary, path: string | undefined, result: unknown): boolean;
export declare function deliverableWorkSource(ledger: BotLedger, sandbox: BotSandboxFs, session: BotAuthenticatedSession, now: () => number): WorkSource;
