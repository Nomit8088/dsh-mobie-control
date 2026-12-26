import { type BotLocalReviewStatus, type BotReviewStage, type BotTurnUsage } from "@dsh-mobile/protocol";
import { type ReviewInput } from "./proxy.ts";
export interface LocalReviewHandle {
    readonly key: string;
    readonly version: string;
    valid(): boolean;
    generate(input: ReviewInput): Promise<{
        output: unknown;
        usage?: BotTurnUsage;
    }>;
}
interface ClientOptions {
    readonly nodeId: string;
    readonly configPath: string;
    readonly chatModelIds: () => readonly string[];
    readonly onChange: () => void;
}
/** Configuration and authenticated health grant availability only. LocalReviewAccess checks policy separately. */
export declare class LocalReviewClient {
    #private;
    constructor(options: ClientOptions);
    start(): void;
    stop(): void;
    status(nodeEpoch: number, sampledAt: number, stage: false | BotReviewStage): BotLocalReviewStatus;
    ready(key: string): boolean;
    bind(key: string, effectiveModel: string): LocalReviewHandle | undefined;
}
export {};
