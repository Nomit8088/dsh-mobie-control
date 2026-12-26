import type { DshMobileNativeModule } from "../../modules/dsh-mobile-native/index.ts";
import type { PlatformBackgroundService } from "../store/platform-background.ts";

export function createPlatformBackgroundService(native: DshMobileNativeModule, loginKey: () => string | null): PlatformBackgroundService | undefined {
  if (typeof native.getBackgroundState !== "function" || typeof native.platformNotificationsBindScopeForLogin !== "function") return undefined;
  return {
    read: () => native.getBackgroundState!(),
    subscribe(listener) {
      const subscription = native.addListener("onBackgroundState", listener);
      return () => subscription.remove();
    },
    sync({ enabled, configuredCount, connectedCount, mode, eventsEnabled, eventsConnected, userInitiated, appForeground, anchor }) {
      return native.syncBackgroundState({
        enabled,
        configuredCount,
        connectedCount,
        ...(mode !== undefined ? { mode } : {}),
        ...(eventsEnabled !== undefined ? { eventsEnabled } : {}),
        ...(eventsConnected !== undefined ? { eventsConnected } : {}),
        userInitiated,
        appForeground,
        loginKey: loginKey() ?? undefined,
        ...(anchor && { platformScopeJson: JSON.stringify({ schemaVersion: anchor.schemaVersion, accountId: anchor.accountId,
          hostId: anchor.hostId, registrationId: anchor.registrationId, bindingId: anchor.bindingId }),
        platformFenceJson: JSON.stringify({ bootId: anchor.bootId, connectionGeneration: anchor.connectionGeneration, taskGeneration: anchor.taskGeneration }) }),
      });
    },
  };
}
