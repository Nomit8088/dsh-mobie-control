import type { DshMobileNativeModule } from "../../modules/dsh-mobile-native/index.ts";
import type { PluginClipboard } from "../contracts/plugin-interactions.ts";
import { makeRequestId } from "../store/logic.ts";

export function createPluginClipboard(native: Partial<DshMobileNativeModule>): PluginClipboard {
  return {
    retire() { native.setPluginCopyOwner?.(""); },
    async copy(text, tapExpiresAt) {
      if (typeof native.copyPluginText !== "function" || typeof native.setPluginCopyOwner !== "function") throw new Error("plugin clipboard unavailable");
      const token = makeRequestId();
      native.setPluginCopyOwner(token);
      await native.copyPluginText(text, tapExpiresAt, token);
    },
  };
}
