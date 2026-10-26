/**
 * Cordis Host plugin entry for the mobile bridge.
 *
 * Loaded by the profile loader in two shapes:
 *   1. as a bundle layer, where `cordis.patch.yml` names `@dsh-mobile/bridge`;
 *   2. from a hand-written profile patch pointing straight at this file.
 *
 * Exports are deliberately NAMED ONLY. `cordis-plugin-loader`'s
 * `unwrapExports()` resolves a plugin as `module.default ?? module`, so a
 * `default` object would shadow the named exports — and with them `Config`.
 * A shadowed `Config` is not a loud failure: `dsh-settings` simply reports no
 * namespace for the entry, the browser half's `whileServed()` never fires, and
 * the configuration page silently disappears. Every shipped DSH plugin uses the
 * named-only shape for this reason.
 */
import "./patch-realpath.ts";
import { Bridge, type BridgeContext } from "./bridge.ts";
import type { BridgeConfig } from "./types.ts";

export { Config } from "./config.ts";

export const name = "dsh-mobile-bridge";
/**
 * Required services only. The workspace services are OPTIONAL and read lazily
 * from the context in `apply` — declaring them here would stop the plugin from
 * loading on profiles that compose no workspace controller
 * (implementation-facts.md §L9).
 */
export const inject = ["sessionController", "userQuestions", "webServer", "connection"] as const;

export async function apply(ctx: BridgeContext, config: BridgeConfig = {}): Promise<() => Promise<void>> {
  const bridge = new Bridge(ctx, config);
  try {
    await bridge.start();
  } catch (error) {
    await bridge.stop();
    throw error;
  }
  // Cordis collects the returned disposer and awaits it before clearing the
  // injected services or reapplying the plugin. `on("dispose")` is an ordinary
  // event listener in current DSH, so it leaves sockets/timers alive on reload.
  return () => bridge.stop();
}
