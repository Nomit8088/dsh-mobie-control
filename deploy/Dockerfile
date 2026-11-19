# Legacy read-only APK snapshot — Node 22, non-root, public 8443 only.
# Build from the repository root:
#   docker build -f deploy/Dockerfile -t dsh-gateway:local .
FROM node:22-bookworm-slim

WORKDIR /opt/dsh

# Minimal workspace: protocol (runtime dep) + gateway.
COPY package.json pnpm-lock.yaml ./
COPY packages/mobile-protocol ./packages/mobile-protocol
COPY packages/gateway ./packages/gateway

RUN printf 'packages:\n  - "packages/*"\n' > pnpm-workspace.yaml \
  && corepack enable \
  && corepack prepare pnpm@11.7.0 --activate \
  && pnpm install --no-frozen-lockfile --filter @dsh-mobile/gateway... \
  && pnpm --filter @dsh-mobile/protocol build \
  && pnpm --filter @dsh-mobile/gateway build \
  && groupadd --system --gid 10001 dshgw \
  && useradd --system --uid 10001 --gid dshgw --home-dir /var/lib/dsh-gateway --create-home --shell /usr/sbin/nologin dshgw \
  && mkdir -p /var/lib/dsh-gateway \
  && chown -R dshgw:dshgw /var/lib/dsh-gateway /opt/dsh

USER dshgw
WORKDIR /opt/dsh/packages/gateway

# Persist the update ledger/artifacts, TLS material and admin.token.
# Directory should be 0700 on the host bind-mount as well.
VOLUME ["/var/lib/dsh-gateway"]

# Public APK HTTPS only. Admin HTTP is 127.0.0.1:8444 inside the
# container and is intentionally not EXPOSEd.
EXPOSE 8443

ENV NODE_ENV=production
# Replace at runtime: -e PUBLIC_IP=x.x.x.x  (used as cert SAN on first generate)
ENV PUBLIC_IP=SETME

# Keep 8444 inside the container.
CMD ["sh", "-c", "exec node lib/cli.js start --port 8443 --host 0.0.0.0 --data-dir /var/lib/dsh-gateway --public-ip \"${PUBLIC_IP}\""]
