import type { BotSessionActor } from "../admission.ts";
import type { BotPlatformSync } from "../platform-sync.ts";
import type { BotToolMap } from "./registry.ts";
export declare function createEnvironmentTools(session: BotSessionActor, signal: AbortSignal, list: BotPlatformSync["listEnvironments"]): BotToolMap;
