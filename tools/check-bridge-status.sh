#!/usr/bin/env bash
set -e

TOKEN=$(cat /home/ubuntu/.dsh/storages/mobile-bridge/admin.token 2>/dev/null || cat /home/ubuntu/.dsh/admin.token 2>/dev/null || find /home/ubuntu/.dsh -name 'admin.token' -exec cat {} \;)

echo "=== Admin Info ==="
curl -s -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:3781/admin/info" | python3 -m json.tool || true

echo "=== Local Bindings ==="
curl -s -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:3781/admin/bindings" | python3 -m json.tool || true
