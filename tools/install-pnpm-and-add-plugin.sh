#!/usr/bin/env bash
set -e
export PATH="/home/ubuntu/.npm-global/bin:$PATH"

echo "=== Installing pnpm ==="
npm install -g pnpm
which pnpm
pnpm -v

echo "=== Re-running dsh plugin add ==="
dsh plugin --profile web add /home/ubuntu/dsh-mobile/packages/dsh-mobile-bridge

echo "=== Inspecting profile ==="
cat /home/ubuntu/.dsh/profiles/web/package.json
