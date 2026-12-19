import type { DshMobileNativeModule } from "../../modules/dsh-mobile-native/index.ts";
import type { PluginClipboard } from "../contracts/plugin-interactions.ts";
import { makeRequestId } from "../store/logic.ts";

type CopyMethods = Required<Pick<DshMobileNativeModule, "copyPluginText" | "setPluginCopyOwner">>;

function hasCopyMethods(native: Partial<DshMobileNativeModule>): native is CopyMethods {
  return typeof native.copyPluginText === "function" && typeof native.setPluginCopyOwner === "function";
}

export function createPluginClipboard(native: Partial<DshMobileNativeModule>): PluginClipboard {
  return {
    get available() { return hasCopyMethods(native); },
    retire() { native.setPluginCopyOwner?.(""); },
    async copy(text, tapExpiresAt) {
      if (!hasCopyMethods(native)) throw new Error("plugin clipboard unavailable");
      const token = makeRequestId();
      native.setPluginCopyOwner(token);
      await native.copyPluginText(text, tapExpiresAt, token);
    },
  };
}
