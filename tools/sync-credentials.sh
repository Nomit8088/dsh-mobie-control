#!/usr/bin/env bash
set -e

echo "=== 1. Writing credentials to /home/ubuntu/.dsh/.credentials.yaml ==="
cat << 'EOF' > /home/ubuntu/.dsh/.credentials.yaml
version: 1
refs:
  DEEPSEEK_API_KEY: sk-e6623fe238bb4191821d244335f893b8
  ANIONEX_FREE_VISION: sk-cp-3SEykvK22fqqeIStEUJ7vuiCHSzU3mww9lOA4wrlKBn3cMtNKtvAjTVy5_6Sqhh3TGYNAAlUyXgjN8T9vDSiDxlmAC7YJUGkB2T8mlWoHYRTxV2MEiKn4ds
  CW_API_API_KEY: sk-ljTGrzB4jLglOvhKXKUGklYCNMe1ObV5EDkmiquMrNx8m0U4
  XAI_API_KEY: sk-cp-3SEykvK22fqqeIStEUJ7vuiCHSzU3mww9lOA4wrlKBn3cMtNKtvAjTVy5_6Sqhh3TGYNAAlUyXgjN8T9vDSiDxlmAC7YJUGkB2T8mlWoHYRTxV2MEiKn4ds
  CW_API_KEY: sk-ljTGrzB4jLglOvhKXKUGklYCNMe1ObV5EDkmiquMrNx8m0U4
  MAGPIE_GATEWAY_KEY: magpie
records:
  client-connection/browser-session:
    kind: grant
    payload:
      version: 1
      secret: rmGZVUwmAx6kbvkMdGwtPu1HyHyYu9dI1uSdL_a8Z94
  deepseek-account-platform/device:
    kind: grant
    payload:
      id: 693df931-b040-44f6-8b33-5ccb820c492d
  deepseek-account-platform/default:
    kind: grant
    payload:
      version: 1
      token: GXltgDsXk/Hzen1EP4irNuE3T4iTs9yrdqhR5guOKl71aWQHEUWe9jAqWwkM1hMN
      issuer: https://platform.deepseek.com
EOF

chmod 600 /home/ubuntu/.dsh/.credentials.yaml

echo "=== 2. Exporting DEEPSEEK_API_KEY in ~/.bashrc ==="
sed -i '/DEEPSEEK_API_KEY/d' /home/ubuntu/.bashrc
echo 'export DEEPSEEK_API_KEY="sk-e6623fe238bb4191821d244335f893b8"' >> /home/ubuntu/.bashrc

echo "=== 3. Restarting DSH Web ==="
export PATH="/home/ubuntu/.npm-global/bin:$PATH"
pkill -f "dsh web" || true
sleep 2

cd /home/ubuntu
nohup /home/ubuntu/.npm-global/bin/dsh web > /home/ubuntu/dsh-web.log 2>&1 &
echo "Started DSH with PID $!"

sleep 3
echo "=== 4. Checking DSH Log ==="
cat /home/ubuntu/dsh-web.log
echo "Credentials sync completed!"
