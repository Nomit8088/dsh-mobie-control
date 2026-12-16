import assert from "node:assert/strict";
import test from "node:test";
import { runP4aDemo } from "./p4a-task-center-demo.mjs";

for (const scenario of ["empty", "normal", "offline", "verifying", "no-permission"]) {
  test(`P4-A end-to-end isolated demo scenario: ${scenario}`, async () => {
    const results = await runP4aDemo(scenario);
    assert.equal(results.length, 1);
    assert.equal(results[0].ok, true);
  });
}
