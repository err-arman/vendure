# syntax=docker/dockerfile:1.7

FROM node:24.18.0-bookworm-slim AS base
COPY --from=oven/bun:1.3.14 /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
ENV CI=true

FROM base AS deps
COPY package.json bun.lock ./
COPY apps/server/package.json ./apps/server/package.json
COPY apps/storefront/package.json ./apps/storefront/package.json
RUN bun install --frozen-lockfile --filter=storefront

FROM deps AS build
COPY apps/storefront/next.config.ts apps/storefront/tsconfig.json apps/storefront/postcss.config.mjs apps/storefront/eslint.config.mjs apps/storefront/components.json apps/storefront/graphql.config.yml ./apps/storefront/
COPY apps/storefront/src ./apps/storefront/src
COPY apps/storefront/public ./apps/storefront/public
COPY apps/storefront/messages ./apps/storefront/messages
COPY apps/storefront/scripts ./apps/storefront/scripts
WORKDIR /app/apps/storefront

# Build-time values come from a temporary BuildKit secret file (KEY=VALUE
# lines). They are not stored as image ENV or build arguments. NEXT_PUBLIC_*
# values are inlined into the client bundle by Next.js as required by the app;
# runtime secrets stay in the read-only env_file mount at run time.
RUN --mount=type=secret,id=storefront_build_env,target=/run/secrets/storefront_build_env,required=true \
    node scripts/build-storefront.mjs

FROM node:24.18.0-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN groupadd --system --gid 990 storefront \
    && useradd --system --uid 990 --gid 990 --home-dir /app --shell /usr/sbin/nologin storefront

COPY --from=build --chown=0:0 /app/apps/storefront/.next/standalone/. /app/
COPY --from=build --chown=0:0 /app/apps/storefront/public /app/apps/storefront/public
COPY --from=build --chown=0:0 /app/apps/storefront/.next/static /app/apps/storefront/.next/static

RUN mkdir -p /app/apps/storefront/.next/cache /run/eastbengal \
    && chown -R 990:990 /app/apps/storefront/.next/cache /run/eastbengal

USER 990:990
WORKDIR /app/apps/storefront
EXPOSE 3005
CMD ["node", "server.js"]
