import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  BOT_RUNTIME_VERSION,
  botMainThreadId,
  botResourceId,
  isForbiddenMastraEeSpecifier,
  scanPackageForForbiddenEeImports,
  scanPackageJsonForForbiddenEeDeps,
  scanSourceForForbiddenEeImports,
} from "../lib/index.js";

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("M0-1: bot-runtime scaffold, pinned dependencies, and static */ee license guard", () => {
  test("exports the package version and deterministic multi-tenant scope key builders", () => {
    const pkg = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8"));
    assert.equal(BOT_RUNTIME_VERSION, pkg.version);
    assert.equal(botResourceId("bot_search", "acc_alice"), "bot_search:acc_alice");
    assert.equal(botMainThreadId("bot_search", "acc_alice"), "main:bot_search:acc_alice");
  });

  test("package.json pins exact Mastra & Playwright versions with zero */ee dependencies", () => {
    const pkg = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8"));
    assert.equal(pkg.name, "@dsh-mobile/bot-runtime");
    assert.equal(pkg.dependencies["@mastra/core"], "1.86.0");
    assert.equal(pkg.dependencies["@mastra/memory"], "1.41.3");
    assert.equal(pkg.dependencies["@mastra/mcp"], "2.11.0");
    assert.equal(pkg.dependencies["@mastra/libsql"], "1.32.0");
    assert.equal(pkg.dependencies["zod"], "^4.2.0");
    assert.equal(pkg.dependencies["playwright-core"], "1.65.1");
  });

  test("static EE scanner detects forbidden Mastra Enterprise subpaths and packages", () => {
    const forbidden = [
      ["@mastra/core", "auth", "ee"].join("/"),
      ["@mastra/core", "agent-builder", "ee"].join("/"),
      ["@mastra/editor", "ee"].join("/"),
      ["@mastra/core", "auth", "ee", "jwt"].join("/"),
      ["@mastra", "ee"].join("/"),
      ["@mastra", "core-ee"].join("/"),
    ];
    for (const spec of forbidden) {
      assert.equal(isForbiddenMastraEeSpecifier(spec), true, `expected forbidden: ${spec}`);
    }

    const allowed = [
      "@mastra/core",
      "@mastra/core/agent",
      "@mastra/core/agent/durable",
      "@mastra/core/schedules",
      "@mastra/memory",
      "@mastra/mcp",
      "@mastra/libsql",
      "playwright-core",
      "zod",
    ];
    for (const spec of allowed) {
      assert.equal(isForbiddenMastraEeSpecifier(spec), false, `expected allowed: ${spec}`);
    }

    const eeAuth = ["@mastra/core", "auth", "ee"].join("/");
    const eeEditor = ["@mastra/editor", "ee"].join("/");
    const sampleSource = [
      `import { Agent } from "@mastra/core/agent";`,
      `import { bad1 } from "${eeAuth}";`,
      `const bad2 = await import('${eeEditor}');`,
      `const bad3 = require("${eeAuth}/helper");`,
    ].join("\n");

    const matches = scanSourceForForbiddenEeImports(sampleSource, "virtual.ts");
    assert.equal(matches.length, 3);
    assert.deepEqual(
      matches.map(m => m.line),
      [2, 3, 4],
    );

    const pkgMatches = scanPackageJsonForForbiddenEeDeps(
      JSON.stringify({
        dependencies: {
          "@mastra/core": "1.86.0",
          ["@mastra/" + "core-ee"]: "1.0.0",
        },
      }),
      "virtual-package.json",
    );
    assert.equal(pkgMatches.length, 1);
  });

  test("entire packages/bot-runtime tree (src, lib, test, package.json) has zero */ee imports", () => {
    const violations = scanPackageForForbiddenEeImports(PACKAGE_ROOT);
    assert.deepEqual(violations, [], `Found forbidden Mastra EE imports: ${JSON.stringify(violations)}`);
  });
});
