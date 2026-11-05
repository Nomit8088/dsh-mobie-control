/** Keep fresh and incremental prebuilds consistent after image-picker once blocked audio. */
const { withAndroidManifest } = require("expo/config-plugins");

const RECORD_AUDIO = "android.permission.RECORD_AUDIO";

module.exports = function withSpeechPermission(config) {
  return withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults.manifest;
    // Expo's permission helper skips existing entries, including tools:node="remove".
    // Replace only our permission so old merge directives/maxSdkVersion cannot survive.
    manifest["uses-permission"] = [
      ...(manifest["uses-permission"] ?? []).filter(entry => entry.$?.["android:name"] !== RECORD_AUDIO),
      { $: { "android:name": RECORD_AUDIO } },
    ];
    if (manifest["uses-permission-sdk-23"]) {
      manifest["uses-permission-sdk-23"] = manifest["uses-permission-sdk-23"].filter(entry => entry.$?.["android:name"] !== RECORD_AUDIO);
    }
    // Manifest declaration only. Runtime permission is still requested by an explicit voice tap.
    return mod;
  });
};
