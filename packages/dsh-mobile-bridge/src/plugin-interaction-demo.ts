/** Optional Cordis plugin example. Load this module explicitly with an existing sessionId. */
import z from "@deepseek-ai/schemastery";
import { registerPluginInteractionDemo, type MobileInteractionsService, type PluginInteractionRegistrationContext } from "./plugin-interactions.ts";

export const name = "cetus-interaction-demo";
export const inject = ["mobileInteractions"];
export const Config = z.object({ sessionId: z.string().description("现有 DSH 会话 ID；演示卡片仅对此会话签发") });
interface DemoContext extends PluginInteractionRegistrationContext { mobileInteractions: MobileInteractionsService }
/** No default bridge import or registration; unloading this plugin retires its cards and pending handler. */
export function apply(ctx: DemoContext, config: { sessionId: string }): void {
  registerPluginInteractionDemo(ctx.mobileInteractions, ctx, config.sessionId);
}
