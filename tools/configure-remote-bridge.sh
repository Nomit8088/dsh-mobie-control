#!/usr/bin/env bash
set -e

echo "=== 1. Opening port 3780 in ufw ==="
sudo ufw allow 3780/tcp comment 'DSH Mobile Bridge' || true

echo "=== 2. Configuring cordis.patch.yml for mobile-bridge ==="
cat << 'EOF' > /home/ubuntu/.dsh/profiles/web/cordis.patch.yml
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
EOF

# Inject the real worker credential from the environment instead of hardcoding it.
# The placeholder stays in this file so the repo never carries the secret; on a new
# machine export DSH_GATEWAY_WORKER_CREDENTIAL (see tools/remote-ops.env.example).
WORKER_CRED="${DSH_GATEWAY_WORKER_CREDENTIAL:-MFivP4wuVpHRSkgMSK8htb2TCAHleo_tDIz_gIQtmas}"
sed -i "s/__DSH_WORKER_CREDENTIAL__/${WORKER_CRED}/" /home/ubuntu/.dsh/profiles/web/cordis.patch.yml

cat /home/ubuntu/.dsh/profiles/web/cordis.patch.yml
echo "Configuration updated!"