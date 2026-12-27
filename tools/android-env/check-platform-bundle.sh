#!/usr/bin/env bash
# Check the generated Hermes bundle, including when Gradle reuses cached output.
set -euo pipefail
exec node "$(dirname "${BASH_SOURCE[0]}")/check-platform-bundle.mjs" "${1:?APK path required}"
