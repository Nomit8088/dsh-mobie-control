import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Linking, PermissionsAndroid, Platform } from "react-native";

import type { DshMobileNativeModule, NativeNotificationPermission } from "../../modules/dsh-mobile-native/index.ts";

export interface NotificationSettingsSnapshot {
  notificationsEnabled?: boolean;
  channels?: Readonly<Record<string, boolean | undefined>>;
  backgroundRunning?: boolean;
  backgroundRestricted?: boolean;
  canAskAgain?: boolean;
}

export interface NotificationSettings {
  /** Android versions below API 26 have a single app-level notification setting. */
  channelsSupported: boolean;
  read(): Promise<NotificationSettingsSnapshot>;
  openSettings(): Promise<void>;
  openBackgroundSettings?(): Promise<void>;
  requestPermission?(): Promise<void>;
  showTestNotification?(): Promise<"posted" | "blocked" | "notForeground" | "failed">;
}

/** Re-read after the user returns from Android settings and discard stale reads. */
export function useNotificationSettings(api?: NotificationSettings) {
  const [retrieved, setRetrieved] = useState<{ source: NotificationSettings; snapshot: NotificationSettingsSnapshot }>();
  const readRevision = useRef(0);
  const refresh = useCallback(() => {
    const revision = ++readRevision.current;
    setRetrieved(undefined);
    if (!api) return;
    void api.read().catch(() => ({})).then((snapshot) => {
      if (readRevision.current === revision) setRetrieved({ source: api, snapshot });
    });
  }, [api]);
  useEffect(() => {
    if (!api) return;
    refresh();
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "active") refresh();
    });
    return () => {
      readRevision.current += 1;
      listener.remove();
    };
  }, [api, refresh]);
  return { snapshot: retrieved?.source === api ? retrieved?.snapshot : undefined, refresh };
}

type NativeSettings = Partial<Pick<DshMobileNativeModule,
  "notificationPermission" | "requestNotificationPermission" | "openNotificationSettings" | "openBackgroundSettings" | "showTestNotification">>;

export function createNotificationSettings(native: NativeSettings): NotificationSettings {
  const android = Platform.OS === "android";
  const api = android ? Number(Platform.Version) : 0;
  const channelsSupported = api >= 26;
  return {
    channelsSupported,
    async read() {
      let snapshot: Partial<NativeNotificationPermission> | undefined;
      if (android) {
        try { snapshot = await native.notificationPermission?.(); }
        catch { /* Older builds can still report the Android 13+ runtime permission. */ }
      }
      const notificationsEnabled = snapshot?.notificationsEnabled ?? snapshot?.granted;
      if (typeof notificationsEnabled === "boolean") {
        return {
          notificationsEnabled,
          channels: channelsSupported ? snapshot?.channels : undefined,
          backgroundRunning: snapshot?.backgroundRunning,
          backgroundRestricted: api >= 28 ? snapshot?.backgroundRestricted : undefined,
          canAskAgain: api >= 33 ? snapshot?.canAskAgain : undefined,
        };
      }
      if (api >= 33) {
        try {
          // Grant alone does not give us NotificationManager's app-wide state.
          const granted = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
          if (!granted) return { notificationsEnabled: false };
        } catch { /* Leave unreadable state unknown. */ }
      }
      return {};
    },
    async openSettings() {
      if (android && typeof native.openNotificationSettings === "function") {
        try { await native.openNotificationSettings(); return; }
        catch { /* Some system settings activities are unavailable on vendor ROMs. */ }
      }
      await Linking.openSettings();
    },
    openBackgroundSettings: android && typeof native.openBackgroundSettings === "function"
      ? async () => { await native.openBackgroundSettings?.(); }
      : undefined,
    showTestNotification: android && native.showTestNotification
      ? () => native.showTestNotification!()
      : undefined,
    requestPermission: api >= 33 && typeof native.requestNotificationPermission === "function"
      ? async () => { await native.requestNotificationPermission?.(); }
      : undefined,
  };
}
