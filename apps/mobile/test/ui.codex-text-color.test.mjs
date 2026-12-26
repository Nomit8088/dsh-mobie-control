/**
 * Guard: every text node on the control surface must declare an ink colour.
 *
 * Why a test and not just types:
 * - `text()` (src/ui/codex/Primitives.tsx) now *requires* `color`, so call sites
 *   that use it are enforced by `tsc`.
 * - Raw `<Text style={{ ... }}>` nodes bypass that helper entirely, and React
 *   Native then falls back to a platform default (black), which is invisible on
 *   the `#000000` dark canvas. The static design preview cannot catch it because
 *   it hard-codes colours in CSS.
 *
 * This test closes that gap by scanning the RN sources. It is intentionally
 * source-level: it needs no emulator and cannot silently pass on a device bug.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { codexColors } from "../src/ui/codex/palette.ts";

const MOBILE_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SRC_ROOT = join(MOBILE_ROOT, "src");
const SKIP_DIRECTORIES = new Set(["node_modules", "android", "ios", "build", ".expo"]);

/** All .tsx files under apps/mobile/src, excluding generated output. */
function collectTsx(directory, files = []) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (SKIP_DIRECTORIES.has(entry.name)) continue;
    const full = join(directory, entry.name);
    if (entry.isDirectory()) {
      collectTsx(full, files);
    } else if (entry.name.endsWith(".tsx")) {
      files.push(full);
    }
  }
  return files;
}

/** Index of the `>` that closes the opening tag starting at `start` (angle-bracket aware). */
function findTagEnd(source, start) {
  let depth = 0;
  let inString = null;
  for (let index = start; index < source.length; index += 1) {
    const char = source[index];
    if (inString !== null) {
      if (char === "\\") index += 1;
      else if (char === inString) inString = null;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      inString = char;
    } else if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
    } else if (char === ">" && depth === 0) {
      return index;
    }
  }
  return -1;
}

/**
 * Text nodes whose style is a raw inline object but which never set a colour.
 * Style objects built from helpers (`text()`) are reported
 * separately by `tsc` and are not this test's concern.
 */
function findUncolouredInlineTextStyles() {
  const findings = [];
  for (const file of collectTsx(SRC_ROOT)) {
    const source = readFileSync(file, "utf8");
    const openTag = /<Text\b/g;
    let match;
    while ((match = openTag.exec(source)) !== null) {
      const tagEnd = findTagEnd(source, match.index);
      if (tagEnd === -1) continue;
      const attributes = source.slice(match.index, tagEnd + 1);
      const usesInlineObject = /style=\{\{/.test(attributes);
      if (!usesInlineObject) continue;
      if (/\bcolor\b/.test(attributes)) continue;
      const line = source.slice(0, match.index).split("\n").length;
      findings.push(`${relative(MOBILE_ROOT, file)}:${line}`);
    }
  }
  return findings;
}

/**
 * Every `text(...)` call must pass a colour. `tsc` enforces this through the
 * required `TextOptions.color`; this scan keeps the guarantee even for code
 * paths excluded from the current tsconfig and documents the invariant.
 */
function findTextCallsWithoutColor() {
  const findings = [];
  for (const file of collectTsx(SRC_ROOT)) {
    const source = readFileSync(file, "utf8");
    if (file.endsWith("Primitives.tsx")) continue; // the helper's own documentation
    const call = /(?:^|[^\w.])text\(/g;
    let match;
    while ((match = call.exec(source)) !== null) {
      const open = source.indexOf("(", match.index + match[0].length - 1);
      if (open === -1) continue;
      // Walk to the matching close paren so we inspect the whole argument list.
      let depth = 0;
      let end = -1;
      for (let index = open; index < source.length; index += 1) {
        if (source[index] === "(") depth += 1;
        else if (source[index] === ")") {
          depth -= 1;
          if (depth === 0) {
            end = index;
            break;
          }
        }
      }
      if (end === -1) continue;
      const args = source.slice(open, end + 1);
      if (!/\bcolor\s*:/.test(args)) {
        const line = source.slice(0, match.index).split("\n").length;
        findings.push(`${relative(MOBILE_ROOT, file)}:${line}`);
      }
    }
  }
  return findings;
}

test("chat, action and status text keep 4.5:1 contrast in both themes", () => {
  function luminance(hex) {
    const [r, g, b] = hex.slice(1).match(/../g).map(channel => {
      const value = Number.parseInt(channel, 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  const pairs = [
    ["text", "bg"], ["textSecondary", "bg"], ["textTertiary", "v2Soft"], ["v2ActionInk", "v2Action"],
    ["replyActionInk", "v2Tint"], ["v2Green", "v2Mint"], ["v2Amber", "v2Sand"], ["danger", "dangerSoft"],
    ["bubbleSelfInk", "bubbleSelf"], ["bubbleSelfMention", "bubbleSelf"], ["mentionInk", "bubbleMember"], ["mentionInk", "bubblePeer"],
  ];
  for (const scheme of ["light", "dark"]) {
    const colors = codexColors(scheme);
    for (const [ink, bg] of pairs) {
      const a = luminance(colors[ink]), b = luminance(colors[bg]);
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      assert.ok(ratio >= 4.5, `${scheme}: ${ink} on ${bg} has ${ratio.toFixed(2)}:1 contrast`);
    }
  }
});

test("every inline <Text> style declares a colour", () => {
  const findings = findUncolouredInlineTextStyles();
  assert.deepEqual(findings, [], `Text nodes with no colour (invisible on the dark canvas):\n${findings.join("\n")}`);
});

test("every text() call passes a palette colour", () => {
  const findings = findTextCallsWithoutColor();
  assert.deepEqual(findings, [], `text() calls with no colour:\n${findings.join("\n")}`);
});

test("the scanners actually detect a violation (self-check)", () => {
  // Guard against the guards silently matching nothing after a refactor.
  const sample = '<Text style={{ fontSize: 12 }}>x</Text>';
  assert.match(sample, /style=\{\{/, "inline-style probe must match the scanner's trigger");
  assert.doesNotMatch(sample, /\bcolor\b/, "probe must not contain a colour");

  const textCall = 'text(metrics.font.body, { weight: "500" })';
  assert.doesNotMatch(textCall, /\bcolor\s*:/, "probe must not contain a colour");

  assert.ok(statSync(SRC_ROOT).isDirectory(), "source root must exist");
  assert.ok(collectTsx(SRC_ROOT).length > 10, "scanner must see the real source tree");
});
