#!/usr/bin/env bash
set -e

TOKEN=$(cat /home/ubuntu/.dsh/storages/mobile-bridge/admin.token 2>/dev/null || cat /home/ubuntu/.dsh/admin.token 2>/dev/null || find /home/ubuntu/.dsh -name 'admin.token' -exec cat {} \;)
echo "Admin Token: $TOKEN"

echo "=== Admin Info ==="
curl -s "http://127.0.0.1:3781/admin/info?token=$TOKEN" | python3 -m json.tool || true

echo "=== Pair Info (JSON) ==="
curl -s "http://127.0.0.1:3781/admin/pair/new?format=json&token=$TOKEN" | python3 -m json.tool || true
