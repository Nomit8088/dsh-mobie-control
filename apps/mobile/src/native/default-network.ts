import type { DshMobileNativeModule } from "../../modules/dsh-mobile-native/index.ts";

export type DefaultNetworkState = "online" | "offline" | "unknown";

/** A notification invalidates the snapshot. Never trust an older queued network identity. */
export function observeDefaultNetwork(native: Pick<DshMobileNativeModule, "getDefaultNetworkStatus" | "addListener">) {
  const getSnapshot = (): DefaultNetworkState => {
    try {
      const facts = native.getDefaultNetworkStatus?.();
      if (facts?.networkAvailable === false || facts?.networkBlocked === true) return "offline";
      if (facts?.networkAvailable === true) return "online";
    } catch { /* An old or retiring module may not expose connectivity. */ }
    return "unknown";
  };
  const subscribe = (notify: () => void) => {
    if (!native.getDefaultNetworkStatus) return () => {};
    const listener = native.addListener("onDefaultNetworkChanged", notify);
    return () => listener.remove();
  };
  return { getSnapshot, subscribe };
}
