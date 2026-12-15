# syntax=docker/dockerfile:1.7

FROM node:24.18.0-bookworm-slim AS base
COPY --from=oven/bun:1.3.14 /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
ENV CI=true

FROM base AS deps
COPY package.json bun.lock ./
COPY apps/server/package.json ./apps/server/package.json
COPY apps/storefront/package.json ./apps/storefront/package.json
RUN bun install --frozen-lockfile

FROM deps AS build
COPY apps/server/tsconfig.json apps/server/tsconfig.dashboard.json apps/server/vite.config.mts apps/server/vitest.config.mts ./apps/server/
COPY apps/server/src ./apps/server/src
WORKDIR /app/apps/server
RUN bun run build

FROM base AS prod-deps
COPY package.json bun.lock ./
COPY apps/server/package.json ./apps/server/package.json
COPY apps/storefront/package.json ./apps/storefront/package.json
RUN bun install --frozen-lockfile --production --filter=server

FROM node:24.18.0-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN groupadd --system --gid 991 eastbengal-server \
    && useradd --system --uid 991 --gid 991 --home-dir /app --shell /usr/sbin/nologin eastbengal-server \
    && mkdir -p /app/apps/server/static/assets/cache /app/apps/server/static/assets/preview /app/apps/server/static/assets/source /app/apps/server/static/email/test-emails /run/eastbengal \
    && chown -R 991:991 /app/apps/server/static /run/eastbengal

COPY --from=prod-deps --chown=0:0 /app/node_modules /app/node_modules
COPY --from=prod-deps --chown=0:0 /app/apps/server/node_modules /app/apps/server/node_modules
COPY --from=prod-deps --chown=0:0 /app/apps/server/package.json /app/apps/server/package.json
COPY --from=build --chown=0:0 /app/apps/server/dist /app/apps/server/dist
COPY --chown=991:991 apps/server/static/email/templates /app/apps/server/static/email/templates

USER 991:991
WORKDIR /app/apps/server
EXPOSE 3000
CMD ["node", "dist/index.js"]
