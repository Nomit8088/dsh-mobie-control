import { rm } from "node:fs/promises";
import { setImmediate } from "node:timers/promises";

export async function closeEngineFixture(engine, ledger, dir) {
  try {
    await engine.stop();
  } finally {
    ledger.close();
    await removeEngineFixtureDir(dir);
  }
}

export async function removeEngineFixtureDir(dir) {
  if (process.platform === "win32") {
    // Allow native libSQL statements to release their file handles before removing the database.
    await setImmediate();
    globalThis.gc?.();
    await setImmediate();
  }
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
}
