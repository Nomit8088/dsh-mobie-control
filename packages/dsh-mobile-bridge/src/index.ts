/**
 * Cordis Host plugin entry for the P1 mobile bridge. Loaded through a profile
 * patch insert entry pointing at this file (DSH runs TypeScript natively on
 * Node 24). See docs/handoff for the exact patch YAML.
 */
import "./patch-realpath.ts";
import { Bridge, type BridgeContext } from "./bridge.ts";
import type { BridgeConfig } from "./types.ts";

export const name = "dsh-mobile-bridge";
export const inject = ["sessionController", "userQuestions", "webServer", "connection"] as const;

function apply(ctx: BridgeContext, config: BridgeConfig = {}): void {
  const bridge = new Bridge(ctx, config);
  void bridge.start().catch((error: unknown) => {
    ctx.logger.error("[mobile-bridge] failed to start: " + (error instanceof Error ? (error.stack ?? error.message) : String(error)));
  });
  ctx.on("dispose", () => {
    void bridge.stop();
  });
}

export default { name, inject, apply };
