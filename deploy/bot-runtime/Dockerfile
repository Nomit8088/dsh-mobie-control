FROM node:24-bookworm-slim

ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers

# Create non-root runtime user/group (UID/GID 10001) and data/config mount points
RUN groupadd -g 10001 cetusbot \
    && useradd -u 10001 -g 10001 -m -d /home/cetusbot -s /usr/sbin/nologin cetusbot \
    && mkdir -p /opt/cetus-bot /var/lib/cetus-bot /etc/cetus-bot /opt/playwright-browsers \
    && chown 10001:10001 /var/lib/cetus-bot

WORKDIR /opt/cetus-bot

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/mobile-protocol/package.json packages/mobile-protocol/
COPY packages/bot-runtime/package.json packages/bot-runtime/

RUN corepack enable && pnpm install --frozen-lockfile --filter @dsh-mobile/bot-runtime...

# Install Playwright Chromium, official GitHub CLI (`gh`), Feishu CLI (`lark-cli`), and WeCom CLI (`wecom-cli`)
ARG LARK_CLI_VERSION=1.0.100
ARG WECOM_CLI_VERSION=1.3.4
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl ca-certificates git \
    && mkdir -p -m 755 /etc/apt/keyrings \
    && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /etc/apt/keyrings/githubcli-archive-keyring.gpg \
    && chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
      > /etc/apt/sources.list.d/github-cli.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends gh \
    && arch="$(dpkg --print-architecture)" \
    && case "$arch" in \
         amd64) lark_arch="amd64"; lark_sha="cd7363f731c9e5dd2becd909837922cffea8aad229d581a84eb13c6aa0ce6808"; wecom_arch="x64"; wecom_sri="Mguwa8AqwTM5hqKZXBs7lwMJ7AZLCJpu+usuHdQLQV9bzF3gM9e70khKHAQCS7focgMHvT/+mW++S7JvXKdL6Q==" ;; \
         arm64) lark_arch="arm64"; lark_sha="166e95ffaec34f82123f50316480250329884c09e71a6f92313047e2c5c3fa5d"; wecom_arch="arm64"; wecom_sri="BUvkJCMiM6aImK1MGjA6TuNslfay9eg/cOrmmvg3RLAlB9xTQUfqdq9YQxFog04wEpnlZSsgNXq6bWQaIvwX9w==" ;; \
         *) echo "Unsupported architecture: $arch" >&2; exit 1 ;; \
       esac \
    && (curl -fsSL --retry 3 "https://registry.npmmirror.com/-/binary/lark-cli/v${LARK_CLI_VERSION}/lark-cli-${LARK_CLI_VERSION}-linux-${lark_arch}.tar.gz" -o /tmp/lark-cli.tar.gz \
        || curl -fsSL --retry 3 "https://github.com/larksuite/cli/releases/download/v${LARK_CLI_VERSION}/lark-cli-${LARK_CLI_VERSION}-linux-${lark_arch}.tar.gz" -o /tmp/lark-cli.tar.gz) \
    && echo "${lark_sha}  /tmp/lark-cli.tar.gz" | sha256sum -c - \
    && tar -xzf /tmp/lark-cli.tar.gz -C /tmp \
    && install -m 0755 /tmp/lark-cli /usr/local/bin/lark-cli \
    && rm -rf /tmp/lark-cli /tmp/lark-cli.tar.gz \
    && (curl -fsSL --retry 3 "https://registry.npmmirror.com/@wecom/cli-linux-${wecom_arch}/-/cli-linux-${wecom_arch}-${WECOM_CLI_VERSION}.tgz" -o /tmp/wecom-cli.tgz \
        || curl -fsSL --retry 3 "https://registry.npmjs.org/@wecom/cli-linux-${wecom_arch}/-/cli-linux-${wecom_arch}-${WECOM_CLI_VERSION}.tgz" -o /tmp/wecom-cli.tgz) \
    && actual_wecom_sri="$(openssl dgst -sha512 -binary /tmp/wecom-cli.tgz | openssl base64 -A)" \
    && test "$actual_wecom_sri" = "$wecom_sri" \
    && mkdir -p /tmp/wecom-cli \
    && tar -xzf /tmp/wecom-cli.tgz -C /tmp/wecom-cli \
    && install -m 0755 /tmp/wecom-cli/package/bin/wecom-cli /usr/local/bin/wecom-cli \
    && rm -rf /tmp/wecom-cli /tmp/wecom-cli.tgz \
    && gh --version \
    && lark-cli --version \
    && wecom-cli --version \
    && ./packages/bot-runtime/node_modules/.bin/playwright-core install-deps chromium \
    && ./packages/bot-runtime/node_modules/.bin/playwright-core install chromium \
    && rm -rf /var/lib/apt/lists/* \
    && chmod -R a+rX /opt/playwright-browsers

COPY packages/mobile-protocol/src packages/mobile-protocol/src
COPY packages/mobile-protocol/tsconfig.build.json packages/mobile-protocol/
COPY packages/bot-runtime/src packages/bot-runtime/src
COPY packages/bot-runtime/tsconfig.build.json packages/bot-runtime/

RUN pnpm --filter @dsh-mobile/bot-runtime build

COPY deploy/bot-runtime/entrypoint.mjs deploy/bot-runtime/backup-sqlite.mjs deploy/bot-runtime/restore-point.mjs deploy/bot-runtime/connector-keys.mjs deploy/bot-runtime/

# Keep application layer owned by root and read-only to the runtime user
RUN chmod -R a+rX /opt/cetus-bot

USER 10001:10001

# Required on both sides of a managed switch, including the rollback image.
LABEL io.cetus.upgrade-gate="v1"

EXPOSE 8788

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.BOT_LISTEN_PORT || '8788') + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT ["node", "/opt/cetus-bot/deploy/bot-runtime/entrypoint.mjs"]
