#!/usr/bin/env bash
# Check the packaged platform asset and Hermes reader, including Gradle cache hits.
set -euo pipefail
exec node "$(dirname "${BASH_SOURCE[0]}")/check-platform-bundle.mjs" "${1:?APK path required}"
