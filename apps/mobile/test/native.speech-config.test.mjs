import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const appRoot = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(new URL("../package.json", import.meta.url));
const { AndroidConfig, withPlugins } = require("expo/config-plugins");
const { expo } = JSON.parse(readFileSync(new URL("../app.json", import.meta.url), "utf8"));
const audio = "android.permission.RECORD_AUDIO";
const permission = (name, extra = {}) => ({ $: { "android:name": name, ...extra } });

async function runManifestMods(manifest) {
  // Apply the actual configured Expo plugin stack, not a copy of the transform.
  const config = withPlugins({ ...structuredClone(expo), _internal: { projectRoot: appRoot } }, expo.plugins);
  const result = await config.mods.android.manifest({ ...config, modResults: structuredClone(manifest),
    modRequest: { projectRoot: appRoot, platformProjectRoot: appRoot, platform: "android", modName: "manifest", introspect: false } });
  return result.modResults;
}
const base = () => ({ manifest: { $: { "xmlns:android": "http://schemas.android.com/apk/res/android", "xmlns:tools": "http://schemas.android.com/tools" },
  application: [{ $: { "android:name": ".MainApplication" } }] } });
function assertAudio(manifest) {
  const entries = manifest.manifest["uses-permission"].filter(entry => entry.$["android:name"] === audio);
  assert.deepEqual(entries, [permission(audio)]);
  assert.equal((manifest.manifest["uses-permission-sdk-23"] ?? []).some(entry => entry.$["android:name"] === audio), false);
}

test("fresh Expo manifest declares system speech audio permission without an image-picker removal rule", async () => {
  assert.ok(expo.android.permissions.includes(audio));
  const picker = expo.plugins.find(plugin => Array.isArray(plugin) && plugin[0] === "expo-image-picker");
  assert.match(picker[1].microphonePermission, /语音.*草稿/);
  assert.ok(expo.plugins.indexOf("./plugins/withSpeechPermission.js") > expo.plugins.indexOf(picker));
  const output = await runManifestMods(base()); assertAudio(output);
});

test("incremental Expo mods replace stale remove directives, deduplicate audio and preserve unrelated permissions", async () => {
  const input = base(), cameraBlock = permission("android.permission.CAMERA", { "tools:node": "remove" });
  input.manifest["uses-permission"] = [permission(audio, { "tools:node": "remove" }), permission(audio, { "android:maxSdkVersion": "28" }), cameraBlock];
  input.manifest["uses-permission-sdk-23"] = [permission(audio, { "tools:node": "remove" }), permission("android.permission.POST_NOTIFICATIONS")];
  const output = await runManifestMods(input); assertAudio(output);
  assert.deepEqual(output.manifest["uses-permission"].find(entry => entry.$["android:name"] === "android.permission.CAMERA"), cameraBlock);
  assert.deepEqual(output.manifest["uses-permission-sdk-23"], [permission("android.permission.POST_NOTIFICATIONS")]);
  const repeated = await runManifestMods(output); assertAudio(repeated);
  // Earlier Expo mods can append their own permissions on the first pass; XML permission order has no meaning.
  const canonical = value => { const copy = structuredClone(value); copy.manifest["uses-permission"].sort((a, b) => a.$["android:name"].localeCompare(b.$["android:name"])); return copy; };
  assert.deepEqual(canonical(repeated), canonical(output));
});

test("native library exposes recognition-service queries for Android package visibility without background microphone capture", async () => {
  const manifest = await AndroidConfig.Manifest.readAndroidManifestAsync(fileURLToPath(new URL("../modules/dsh-mobile-native/android/src/main/AndroidManifest.xml", import.meta.url)));
  assertAudio(manifest);
  const queries = manifest.manifest.queries ?? [];
  assert.ok(queries.flatMap(query => query.intent ?? []).some(intent => (intent.action ?? []).some(action => action.$["android:name"] === "android.speech.RecognitionService")));
  assert.equal(manifest.manifest["uses-permission"].some(entry => ["android.permission.QUERY_ALL_PACKAGES", "android.permission.FOREGROUND_SERVICE_MICROPHONE"].includes(entry.$["android:name"])), false);
  assert.equal((manifest.manifest.application ?? []).flatMap(app => app.service ?? []).some(service => service.$["android:foregroundServiceType"]?.split("|").includes("microphone")), false);
});

test("speech config only changes declarations and installs no automatic runtime authorization or startup action", async () => {
  const withSpeechPermission = require("./plugins/withSpeechPermission.js");
  const config = withSpeechPermission({ name: "Cetus", slug: "cetus", android: {} });
  assert.deepEqual(Object.keys(config.mods), ["android"]);
  assert.deepEqual(Object.keys(config.mods.android), ["manifest"]);
  const input = base(), application = structuredClone(input.manifest.application);
  const result = await config.mods.android.manifest({ ...config, modResults: input, modRequest: { projectRoot: appRoot } });
  assertAudio(result.modResults); assert.deepEqual(result.modResults.manifest.application, application);
});
