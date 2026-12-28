import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeEngineFixtureDir } from "./engine-fixture-cleanup.mjs";

// Node runs after hooks in registration order. Nested fixtures share one LIFO stack
// so clients, servers and databases close before their directories are removed.
const stacks = new WeakMap();
export function defer(t, dispose) {
  let stack = stacks.get(t);
  if (!stack) {
    stack = new AsyncDisposableStack();
    stacks.set(t, stack);
    t.after(() => stack.disposeAsync());
  }
  stack.defer(dispose);
}

export function fixtureDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  defer(t, () => removeEngineFixtureDir(dir));
  return dir;
}
