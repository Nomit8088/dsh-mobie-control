#!/usr/bin/env node
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const handoff = "APK upload and release moved to the signed-in Gateway Web console at /console/releases. " +
  "Use publish.mjs locally to produce the signed manifest, then select the original APK and manifest in the console. " +
  "Read legacy distribution status with the Gateway status command.";

export function main(argv, io = process) {
  const help = argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h");
  (help ? io.stdout : io.stderr).write(handoff + "\n");
  return help ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
