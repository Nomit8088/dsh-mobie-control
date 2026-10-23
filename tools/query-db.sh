#!/usr/bin/env bash
set -e
node -e '
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync("/opt/dsh-gateway/data/gateway.sqlite");
console.log("=== Devices ===");
console.log(db.prepare("SELECT * FROM devices").all());
console.log("=== Bindings ===");
console.log(db.prepare("SELECT * FROM bindings").all());
'
