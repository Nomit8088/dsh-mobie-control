#!/usr/bin/env bash
# Check the generated Hermes bundle, including when Gradle reuses cached output.
set -euo pipefail
unzip -p "${1:?APK path required}" assets/index.android.bundle | node -e '
  const bundle = require("node:fs").readFileSync(0);
  for (const name of ["EXPO_PUBLIC_PLATFORM_ORIGIN", "EXPO_PUBLIC_PLATFORM_ID"]) {
    const value = process.env[name]?.trim();
    if (!value || !bundle.includes(Buffer.from(value))) {
      console.error(`Release blocked: ${name} missing from Android bundle or environment`);
      process.exitCode = 1;
    }
  }
'
