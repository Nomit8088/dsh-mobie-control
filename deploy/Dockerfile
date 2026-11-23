FROM node:24-bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends openjdk-17-jre-headless \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/dsh
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/mobile-protocol/package.json packages/mobile-protocol/
COPY packages/gateway/package.json packages/gateway/
RUN corepack enable && pnpm install --frozen-lockfile
COPY packages/gateway/src packages/gateway/src
COPY packages/gateway/assets packages/gateway/assets
COPY packages/gateway/tsconfig.build.json packages/gateway/
COPY packages/mobile-protocol/src packages/mobile-protocol/src
COPY packages/mobile-protocol/tsconfig.build.json packages/mobile-protocol/
RUN pnpm build:gateway
COPY deploy/platform.mjs deploy/
USER 10001:10001
ENV NODE_ENV=production
ENTRYPOINT ["node", "deploy/platform.mjs"]
CMD ["start"]
