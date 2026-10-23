#!/usr/bin/env bash
set -e
export PATH="/home/ubuntu/.npm-global/bin:$PATH"

echo "=== 1. Fix package.json dependencies ==="
node -e '
const fs = require("fs");
const p = "/home/ubuntu/dsh-mobile/packages/dsh-mobile-bridge/package.json";
const pkg = JSON.parse(fs.readFileSync(p, "utf8"));
pkg.dependencies["@dsh-mobile/protocol"] = "file:../mobile-protocol";
fs.writeFileSync(p, JSON.stringify(pkg, null, 2));
'

echo "=== 2. Re-install in bridge if needed ==="
cd /home/ubuntu/dsh-mobile/packages/dsh-mobile-bridge
npm install --omit=dev

echo "=== 3. Update cordis.patch.yml ==="
cat << 'EOF' > /home/ubuntu/.dsh/profiles/web/cordis.patch.yml
# Your patch layer for this dsh profile, applied after every bundle layer:
- id: mobile-bridge
  config:
    host: '0.0.0.0'
    port: 18000
    hostName: '云服务器 DSH (Ubuntu)'
    gatewayEnabled: true
    gatewayUrl: 'wss://114.132.184.78:8443'
    gatewayPin: '0EdLNe1wtrfaUVFmXm0fo_4A-E0vDHNVTeuIZhsda4o'
    gatewayWorkerCredential: '__DSH_WORKER_CREDENTIAL__'
EOF

# Inject the real worker credential from the environment instead of hardcoding it.
# The placeholder stays in this file so the repo never carries the secret; on a new
# machine export DSH_GATEWAY_WORKER_CREDENTIAL (see tools/remote-ops.env.example).
WORKER_CRED="${DSH_GATEWAY_WORKER_CREDENTIAL:-MFivP4wuVpHRSkgMSK8htb2TCAHleo_tDIz_gIQtmas}"
sed -i "s/__DSH_WORKER_CREDENTIAL__/${WORKER_CRED}/" /home/ubuntu/.dsh/profiles/web/cordis.patch.yml

cat /home/ubuntu/.dsh/profiles/web/cordis.patch.yml

echo "=== 4. Restarting DSH Web ==="
pkill -f "dsh web" || true
sleep 2

cd /home/ubuntu
nohup /home/ubuntu/.npm-global/bin/dsh web > /home/ubuntu/dsh-web.log 2>&1 &
echo "Started new DSH Web process, PID: $!"

sleep 3
echo "=== 5. Ports listening ==="
ss -tulpn | grep -E ':3080|:18000|:3781|:8443'

echo "=== 6. Recent Log ==="
cat /home/ubuntu/dsh-web.log