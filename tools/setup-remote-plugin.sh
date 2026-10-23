#!/usr/bin/env bash
set -e

export PATH="/home/ubuntu/.npm-global/bin:$PATH"

echo "=== 1. Checking Environment ==="
echo "Node: $(node -v)"
echo "NPM: $(npm -v)"
echo "DSH: $(dsh --version)"

echo "=== 2. Fixing package.json dependencies ==="
node -e '
const fs = require("fs");
const p = "/home/ubuntu/dsh-mobile/packages/dsh-mobile-bridge/package.json";
const pkg = JSON.parse(fs.readFileSync(p, "utf8"));
pkg.dependencies["@dsh-mobile/protocol"] = "file:../mobile-protocol";
fs.writeFileSync(p, JSON.stringify(pkg, null, 2));
console.log("Updated dependencies:", pkg.dependencies);
'

echo "=== 3. Installing dependencies in bridge package ==="
cd /home/ubuntu/dsh-mobile/packages/dsh-mobile-bridge
npm install --omit=dev

echo "=== 4. Adding plugin to DSH web profile ==="
dsh plugin --profile web add /home/ubuntu/dsh-mobile/packages/dsh-mobile-bridge

echo "=== 5. Inspecting profile package.json & bundles ==="
cat /home/ubuntu/.dsh/profiles/web/package.json
echo ""
echo "Plugin addition completed successfully!"
