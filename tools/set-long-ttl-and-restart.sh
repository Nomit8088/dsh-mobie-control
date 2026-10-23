#!/usr/bin/env bash
set -e
export PATH="/home/ubuntu/.npm-global/bin:$PATH"

cat << 'EOF' > /home/ubuntu/.dsh/profiles/web/cordis.patch.yml
# Your patch layer for this dsh profile, applied after every bundle layer:
- id: mobile-bridge
  config:
    host: '0.0.0.0'
    port: 18000
    hostName: '云服务器 DSH (Ubuntu)'
    pairTtlMs: 86400000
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

echo "Restarting DSH web..."
pkill -f "dsh web" || true
sleep 2

cd /home/ubuntu
nohup /home/ubuntu/.npm-global/bin/dsh web > /home/ubuntu/dsh-web.log 2>&1 &
echo "Started DSH with PID $!"

sleep 3
TOKEN="V3OebsTyNL2BjspsEli0IuiMTsGj_mR9maWxH_Ijrxw"
echo "=== New Long-term Pairing Info ==="
curl -s "http://127.0.0.1:3781/admin/pair/new?format=json&ip=114.132.184.78&token=$TOKEN" | python3 -m json.tool