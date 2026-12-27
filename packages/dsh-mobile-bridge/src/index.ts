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
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { Bridge, type BridgeContext } from "./bridge.ts";
import type { BridgeConfig } from "./types.ts";
import { registerPanel } from "./personal-panel.ts";
import { personalHostScope } from "./personal-host.ts";
import { registerSkillLibraryPanel } from "./skill-library-panel.ts";
import { supportedDsh } from "./host-version.ts";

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
  // A direct Cordis patch can bypass bundle compatibility checks. Use the launcher-owned anchor.
  const profile = ctx.get("profileContext") as { installAnchor?: unknown } | undefined;
  const anchor = profile?.installAnchor;
  const host = typeof anchor === "string" && isAbsolute(anchor) ? JSON.parse(readFileSync(anchor, "utf8")) : null;
  if (host?.name !== "@deepseek-ai/dsh" || host.version !== supportedDsh) {
    throw new Error(`unsupported DSH host: expected @deepseek-ai/dsh@${supportedDsh}`);
  }
  const bridge = new Bridge(ctx, { ...config, dshVersion: host.version });
  let closePanel: ReturnType<typeof registerPanel> | undefined;
  let closeSkillLibraryPanel: ReturnType<typeof registerSkillLibraryPanel> | undefined;
  try {
    await bridge.start();
    const fetchRegistry = (ctx.connection as { fetch?: Parameters<typeof registerPanel>[0] })?.fetch;
    if (fetchRegistry) {
      closeSkillLibraryPanel = registerSkillLibraryPanel(fetchRegistry, () => bridge.skillLibraryStatus());
      const owner = config.personalBot;
      if (owner) {
        const scope = personalHostScope(owner);
        closePanel = registerPanel(fetchRegistry, scope, owner.botId, () => bridge.personalAuthorized(scope, owner.botId));
      }
    }
  } catch (error) {
    try { await closeSkillLibraryPanel?.(); } finally {
      try { await closePanel?.(); } finally { await bridge.stop(); }
    }
    throw error;
  }
  // Cordis collects the returned disposer and awaits it before clearing the
  // injected services or reapplying the plugin. `on("dispose")` is an ordinary
  // event listener in current DSH, so it leaves sockets/timers alive on reload.
  return async () => {
    try { await closeSkillLibraryPanel?.(); } finally {
      try { await closePanel?.(); } finally { await bridge.stop(); }
    }
  };
}
