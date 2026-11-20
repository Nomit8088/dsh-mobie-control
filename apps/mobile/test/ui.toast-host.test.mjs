/**
 * Guard: a screen that fires a toast must also render something that shows it.
 *
 * Why a test and not just review: `showToast` (src/store/store.ts) only writes
 * `state.toast`; the text reaches the user through `<ToastHost />`, and
 * `ToastHost`'s own effect clears it after 3.6s. On a screen with no host the
 * write still happens, the timer still runs, and **nothing is ever painted** —
 * so a button whose whole feedback is a toast is indistinguishable from a dead
 * button. That is exactly how the 设备工具授权 card looked: all six buttons
 * greyed (the shared `busy` flag) and appeared to do nothing.
 *
 * `ScreenScaffold` renders a host internally, so scaffolded screens satisfy the
 * invariant too. Screens that drive toasts only *indirectly* (through a store
 * action such as `renameHost`, or through a child card such as
 * `DeviceToolsCard`) hold no literal call and are invisible to that scan — so the
 * regression this bug actually shipped as is also pinned **directly** on the
 * Settings screen below. Do not read this file as full coverage of every path
 * that can set `state.toast`; it checks what it can prove from source.
 *
 * Intentionally source-level, like ui.codex-text-color.test.mjs: no emulator,
 * and it cannot pass vacuously (see the self-check at the bottom).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const MOBILE_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCREENS_ROOT = join(MOBILE_ROOT, "src", "screens");

/** Screen sources that fire a toast directly but render no host for it. */
function findToastScreensWithoutHost() {
  const findings = [];
  for (const entry of readdirSync(SCREENS_ROOT, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".tsx")) continue;
    const file = join(SCREENS_ROOT, entry.name);
    const source = readFileSync(file, "utf8");
    // The store seam is `showToast(...)`; a bare `toast` mention (a comment, a
    // type import) must not trip the scanner.
    if (!/\bshowToast\(/.test(source)) continue;
    const rendersHost = /<ToastHost\b/.test(source);
    const rendersScaffold = /<ScreenScaffold\b/.test(source);
    if (rendersHost || rendersScaffold) continue;
    const at = source.search(/\bshowToast\(/);
    const line = at < 0 ? 1 : source.slice(0, at).split("\n").length;
    findings.push(`${relative(MOBILE_ROOT, file)}:${line}`);
  }
  return findings;
}

test("every screen that calls showToast renders a ToastHost or ScreenScaffold", () => {
  const findings = findToastScreensWithoutHost();
  assert.deepEqual(
    findings,
    [],
    `screens whose toasts can never be seen (add <ToastHost /> or use ScreenScaffold):\n${findings.join("\n")}`,
  );
});

test("the settings screen renders a host for the authorisation card's toasts", () => {
  // The reported bug: 设备工具授权 pressed six buttons that only greyed. The card
  // toasts, SettingsScreen owns its chrome (no ScreenScaffold), and nothing
  // rendered the toast. Scan-scoped: the screen has no literal showToast, so the
  // general guard above cannot see this pairing.
  const settings = readFileSync(join(SCREENS_ROOT, "SettingsScreen.tsx"), "utf8");
  assert.match(settings, /<DeviceToolsCard\b/, "the settings screen must still mount the grant card");
  assert.doesNotMatch(settings, /<ScreenScaffold\b/, "it owns its chrome, so scaffold cannot cover it");
  assert.match(
    settings,
    /<ToastHost\b/,
    "SettingsScreen renders no host: every authorisation/folder toast would silently expire",
  );
});

test("the toast-host scanner actually detects a violation (self-check)", () => {
  // A refactor that renames the seam or the component would otherwise leave this
  // guard silently green — the same trap the colour scanner documents.
  const offender = [
    'import { useAppStore } from "../store/AppStoreProvider.tsx";',
    "export function FakeScreen() {",
    "  const showToast = useAppStore((state) => state.showToast);",
    '  return <View onPress={() => showToast("已授权", "success")} />;',
    "}",
  ].join("\n");
  assert.match(offender, /\bshowToast\(/, "the trigger probe must match a real call site");
  assert.doesNotMatch(offender, /<ToastHost\b/, "probe must render no host");
  assert.doesNotMatch(offender, /<ScreenScaffold\b/, "probe must use no scaffold");

  const fixed = offender.replace("<View", "<View><ToastHost />") + "\n";
  assert.match(fixed, /<ToastHost\b/, "the host probe must match the component as written in real screens");

  const scaffolded = "  return <ScreenScaffold title=\"x\" />;";
  assert.match(scaffolded, /<ScreenScaffold\b/, "scaffold counts as a host because it renders one");
  assert.doesNotMatch(scaffolded, /\bshowToast\(/, "the scaffold probe is only an escape, not a trigger");

  const files = readdirSync(SCREENS_ROOT).filter((name) => name.endsWith(".tsx"));
  assert.ok(files.length > 5, "scanner must see the real screens directory");

  // The guard is screen-scoped on purpose: a shared component (the 设备工具授权
  // card) owns no chrome and delegates the host to whatever screen mounts it, so
  // demanding a host per component would be false. Pin that boundary here so a
  // future "fix" cannot quietly widen the scan into noise, or narrow it to nothing.
  const directToastScreens = files.filter((name) =>
    /\bshowToast\(/.test(readFileSync(join(SCREENS_ROOT, name), "utf8")),
  );
  assert.ok(
    directToastScreens.length >= 1,
    `expected at least the device-control screen to toast directly, saw ${directToastScreens.join(", ") || "none"}`,
  );
  // The settings card no longer owns toasts: it only navigates to the managed
  // device-control screen, which owns its own chrome and host.
  const card = readFileSync(join(MOBILE_ROOT, "src", "ui", "codex", "DeviceToolsCard.tsx"), "utf8");
  assert.match(card, /navigate\(\{ name: "device_control" \}\)/, "the settings card must lead to the permission center");
  assert.doesNotMatch(card, /\bshowToast\(/, "the card should delegate messaging to the permission center");
  assert.doesNotMatch(card, /<ToastHost\b/, "the card must not own a host");
});
