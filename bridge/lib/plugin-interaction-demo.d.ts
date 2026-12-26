/** Optional Cordis plugin example. Load this module explicitly with an existing sessionId. */
import z from "@deepseek-ai/schemastery";
import { type MobileInteractionsService, type PluginInteractionRegistrationContext } from "./plugin-interactions.ts";
export declare const name = "cetus-interaction-demo";
export declare const inject: string[];
export declare const Config: z<Schemastery.ObjectS<NoInfer<{
    sessionId: z<string, string, "plain">;
}>>, Schemastery.ObjectT<NoInfer<{
    sessionId: z<string, string, "plain">;
}>>, "plain">;
interface DemoContext extends PluginInteractionRegistrationContext {
    mobileInteractions: MobileInteractionsService;
}
/** No default bridge import or registration; unloading this plugin retires its cards and pending handler. */
export declare function apply(ctx: DemoContext, config: {
    sessionId: string;
}): void;
export {};
