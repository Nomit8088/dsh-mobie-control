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

# Install Playwright Chromium, required Linux system libraries, and official GitHub CLI (`gh`)
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl ca-certificates \
    && mkdir -p -m 755 /etc/apt/keyrings \
    && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /etc/apt/keyrings/githubcli-archive-keyring.gpg \
    && chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
      > /etc/apt/sources.list.d/github-cli.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends gh \
    && ./packages/bot-runtime/node_modules/.bin/playwright-core install-deps chromium \
    && ./packages/bot-runtime/node_modules/.bin/playwright-core install chromium \
    && rm -rf /var/lib/apt/lists/* \
    && chmod -R a+rX /opt/playwright-browsers

COPY packages/mobile-protocol/src packages/mobile-protocol/src
COPY packages/mobile-protocol/tsconfig.build.json packages/mobile-protocol/
COPY packages/bot-runtime/src packages/bot-runtime/src
COPY packages/bot-runtime/tsconfig.build.json packages/bot-runtime/

RUN pnpm --filter @dsh-mobile/bot-runtime build

COPY deploy/bot-runtime/entrypoint.mjs deploy/bot-runtime/backup-sqlite.mjs deploy/bot-runtime/

# Keep application layer owned by root and read-only to the runtime user
RUN chmod -R a+rX /opt/cetus-bot

USER 10001:10001

EXPOSE 8788

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.BOT_LISTEN_PORT || '8788') + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT ["node", "/opt/cetus-bot/deploy/bot-runtime/entrypoint.mjs"]
