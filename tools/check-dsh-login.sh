#!/usr/bin/env bash
export PATH="/home/ubuntu/.npm-global/bin:/usr/bin:/bin:$PATH"

echo "=== dsh --help ==="
dsh --help || true

echo "=== dsh auth ==="
dsh auth --help || true

echo "=== dsh login ==="
dsh login --help || true

echo "=== dsh credential ==="
dsh credential --help || true
