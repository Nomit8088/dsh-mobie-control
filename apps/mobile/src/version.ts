/**
 * App version identity — the single source for what the app calls itself.
 *
 * Two places show it (关于 in settings, the drawer footer) and the handshake and
 * pairing report it to the host, so it has to be one value.
 *
 * The authoritative value is the **installed build's** `versionName`, read from
 * Android's PackageManager through `ApkUpdateBridge.getBuildInfo()`. That is
 * deliberately the same reading the APK update check compares, because a
 * hand-maintained literal previously drifted out of step with the build: 关于
 * rendered "v0.1.0" while the installed APK was already 0.2.0, so the two rows on
 * one settings screen contradicted each other ("DSH Mobile v0.1.0" above "已是
 * 最新版本（0.2.0）").
 *
 * `APP_VERSION_FALLBACK` is therefore only for builds that cannot ask the
 * platform — no native module, or a PackageManager refusal. A test pins it to
 * `app.json`'s `expo.version` so it cannot silently drift again.
 */
export const APP_VERSION_FALLBACK = "0.7.10";
export const APP_BUILD_LABEL = process.env.EXPO_PUBLIC_CETUS_BUILD;

/**
 * Prefer the installed build's versionName; fall back when the platform reports
 * nothing usable, so the UI never renders an empty "v".
 */
export function resolveAppVersion(buildVersionName: string | null | undefined): string {
  const reported = typeof buildVersionName === "string" ? buildVersionName.trim() : "";
  return reported.length > 0 ? reported : APP_VERSION_FALLBACK;
}
