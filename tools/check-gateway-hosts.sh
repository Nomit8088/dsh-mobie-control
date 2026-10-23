#!/usr/bin/env bash
set -e
node -e '
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync("/opt/dsh-gateway/data/gateway.sqlite");
console.log("=== Hosts in Gateway ===");
console.log(db.prepare("SELECT host_id, name, last_seen_at FROM hosts").all());
'

TOKEN="V3OebsTyNL2BjspsEli0IuiMTsGj_mR9maWxH_Ijrxw"
echo "=== Current Pairing URI & Info ==="
curl -s "http://127.0.0.1:3781/admin/pair/new?format=json&token=$TOKEN" | python3 -m json.tool
