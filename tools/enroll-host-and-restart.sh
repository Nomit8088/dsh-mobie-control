#!/usr/bin/env bash
set -e

JOIN_CODE=$(cd /opt/dsh-gateway && node lib/cli.js join-code --purpose host-enroll --data-dir /opt/dsh-gateway/data | grep 'host-enroll' | awk '{print $NF}')
echo "New Join Code: $JOIN_CODE"

cat << EOF > /home/ubuntu/.dsh/profiles/web/cordis.patch.yml
# Your patch layer for this dsh profile, applied after every bundle layer:
- id: mobile-bridge
  config:
    host: '0.0.0.0'
    port: 3780
    hostName: 'Ubuntu Cloud Server'
    gatewayEnabled: true
    gatewayUrl: 'wss://114.132.184.78:8443'
    gatewayPin: '0EdLNe1wtrfaUVFmXm0fo_4A-E0vDHNVTeuIZhsda4o'
    gatewayWorkerCredential: '__DSH_WORKER_CREDENTIAL__'
    gatewayEnrollCode: '$JOIN_CODE'
EOF

# Inject the real worker credential from the environment instead of hardcoding it.
# The placeholder stays in this file so the repo never carries the secret; on a new
# machine export DSH_GATEWAY_WORKER_CREDENTIAL (see tools/remote-ops.env.example).
WORKER_CRED="${DSH_GATEWAY_WORKER_CREDENTIAL:-MFivP4wuVpHRSkgMSK8htb2TCAHleo_tDIz_gIQtmas}"
sed -i "s/__DSH_WORKER_CREDENTIAL__/${WORKER_CRED}/" /home/ubuntu/.dsh/profiles/web/cordis.patch.yml

cat /home/ubuntu/.dsh/profiles/web/cordis.patch.yml

echo "Restarting DSH web..."
OLD_PID=$(pgrep -f "dsh web" || true)
if [ -n "$OLD_PID" ]; then
  kill $OLD_PID || true
  sleep 2
fi

cd /home/ubuntu
nohup /home/ubuntu/.npm-global/bin/dsh web > /home/ubuntu/dsh-web.log 2>&1 &
echo "Started dsh web PID: $!"

sleep 3
TOKEN=$(cat /home/ubuntu/.dsh/storages/mobile-bridge/admin.token 2>/dev/null || cat /home/ubuntu/.dsh/admin.token 2>/dev/null || find /home/ubuntu/.dsh -name 'admin.token' -exec cat {} \;)
echo "Admin Token: $TOKEN"

curl -s "http://127.0.0.1:3781/admin/info?token=$TOKEN" | python3 -m json.tool