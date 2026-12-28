import type { PersonalKeys } from "@dsh-mobile/protocol/personal-network";
import { type PersonalBotConfig, type PersonalBotInput } from "./personal-model.ts";
export type { PersonalBotConfig, PersonalBotInput } from "./personal-model.ts";
export type PersonalListenerSelection = Readonly<{
    host: string;
    port: number;
    fingerprint: string;
}>;
export interface PersonalNode {
    readonly dataDir: string;
    readonly keys: PersonalKeys;
    readonly nodeId: string;
    readonly ownerId: string;
    readonly botId: string;
    readonly mainThreadId: string;
    readonly ready: boolean;
    readonly config: PersonalBotConfig;
    readonly listener?: PersonalListenerSelection;
    rememberListener(value: PersonalListenerSelection | undefined): void;
    recheck(policyRev?: number): void;
    configure(input: PersonalBotInput, expectedRev?: number): Promise<PersonalBotConfig>;
    models(policyRev: number): Promise<string[]>;
    resolveModel(model: string, policyRev: number): Promise<{
        id: `${string}/${string}`;
        url: string;
        apiKey: string;
        api: "chat";
    }>;
    close(): void;
}
interface Options {
    dataDir: string;
    generateTls(): Promise<{
        certPem: string;
        keyPem: string;
    }>;
    fetch?: typeof fetch;
    env?: NodeJS.ProcessEnv;
}
/** Check before the managed process creates a signing key or opens a business database. */
export declare function assertManagedDataDir(dataDir: string): void;
/** Called with the restore lock held. Catch a detached personal history even when its key directory is absent. */
export declare function assertManagedDatabases(dataDir: string, ledgerDbPath?: string): void;
/** Direct managed startup can race personal initialization before there is a ledger. */
export declare function openManagedLedger<T>(dataDir: string, open: () => T, ledgerDbPath?: string): T;
/** A separate local authority. Opening an existing node never contacts the provider. */
export declare function openPersonalNode(options: Options): Promise<PersonalNode>;
