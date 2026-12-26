import { type BridgeContext } from "./bridge.ts";
import type { BridgeConfig } from "./types.ts";
export { Config } from "./config.ts";
export declare const name = "dsh-mobile-bridge";
/**
 * Required services only. The workspace services are OPTIONAL and read lazily
 * from the context in `apply` — declaring them here would stop the plugin from
 * loading on profiles that compose no workspace controller
 * (implementation-facts.md §L9).
 */
export declare const inject: readonly ["sessionController", "userQuestions", "webServer", "connection"];
export declare function apply(ctx: BridgeContext, config?: BridgeConfig): Promise<() => Promise<void>>;
