import { type BotNodeCapabilitiesReport, type UpgradeObservation } from "@dsh-mobile/protocol";
import type { RunningBotRuntime } from "./index.ts";
/** Fingerprint the running JS build, never a configured image tag or a desired release digest. */
export declare function buildReference(directory: string): string | null;
type Runtime = Pick<RunningBotRuntime, "engine" | "server" | "ledger" | "browser" | "computerBridge">;
export declare function createUpgradeObserver(runtime: Runtime, caps: BotNodeCapabilitiesReport, control?: {
    backgroundBusy(): boolean;
    checkKnowledgeSchema(): void;
}): () => UpgradeObservation;
export {};
