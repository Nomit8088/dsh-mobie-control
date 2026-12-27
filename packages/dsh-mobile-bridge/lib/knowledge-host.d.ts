import { type KnowledgeHostReply } from "@dsh-mobile/protocol";
import type { BotDshRequestScope } from "./bot-dsh-transport.ts";
import type { KnowledgeRepository } from "./types.ts";
/** A paired lease identifies the owner and Bot. The local pin alone chooses the repository. */
export declare class KnowledgeHost {
    private readonly repos;
    private readonly active;
    private readonly dataDir;
    constructor(dataDir: string, repositories?: readonly KnowledgeRepository[]);
    get enabled(): boolean;
    handle(scope: BotDshRequestScope, raw: unknown): Promise<KnowledgeHostReply>;
    private note;
}
