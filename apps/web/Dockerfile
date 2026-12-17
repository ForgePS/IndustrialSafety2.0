# 2.0's web app as a container image, for ECS (docs/DEPLOY_2X_PRODUCTION_PLAN.md).
#
# Build from the repo root, so the workspace packages are in the context:
#   docker build -f apps/web/Dockerfile -t forge2-web --build-arg BASEPATH=/v2 .
#
# NEXT_PUBLIC_* values and BASEPATH are baked into the build, so each environment gets its own
# image (the pipeline passes them as build args). Everything else, secrets included, is read at
# runtime from the task's environment and is never in the image.

ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-alpine AS base
RUN apk add --no-cache libc6-compat
RUN corepack enable && corepack prepare pnpm@9.13.2 --activate
WORKDIR /repo

# Dependencies: only the manifests first, so the install layer is cached until they change.
FROM base AS deps
# .npmrc hoists shared packages (shamefully-hoist): the app imports some, like react-hook-form,
# that only @repo/ui declares.
COPY .npmrc pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/web/package.json apps/web/package.json
COPY packages packages
RUN find packages -type f ! -name package.json -delete
RUN pnpm install --frozen-lockfile --filter forge-industrial-safety-2.0-web...

FROM base AS build
# Build-time values. Only the ones given are passed on: an empty value would override the
# app's own defaults (appConfig.ts falls back only when a variable is unset).
ARG BASEPATH
ARG NEXT_PUBLIC_APP_URL
ARG NEXT_PUBLIC_SITE_URL
ARG NEXT_PUBLIC_APP_NAME
ARG NEXT_PUBLIC_APP_TITLE
ARG NEXT_PUBLIC_APP_DESCRIPTION
ARG NEXT_PUBLIC_APP_VERSION
ARG NEXT_PUBLIC_BUILD_ID
ARG NEXT_PUBLIC_FORGE_AUTH_PROVIDER
ARG NEXT_PUBLIC_FORGE_PLATFORM_LOGIN_URL
ARG NEXT_PUBLIC_FORGE_PLATFORM_LOGOUT_URL
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_ANON_KEY
ARG NEXT_PUBLIC_AUTH_PASSWORD
ARG NEXT_PUBLIC_AUTH_MAGIC_LINK
ARG NEXT_PUBLIC_I18N_COOKIE_NAME
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /repo/node_modules node_modules
COPY --from=deps /repo/apps/web/node_modules apps/web/node_modules
COPY --from=deps /repo/packages packages
COPY .npmrc pnpm-workspace.yaml package.json ./
COPY packages packages
COPY apps/web apps/web
RUN for name in BASEPATH NEXT_PUBLIC_APP_URL NEXT_PUBLIC_SITE_URL NEXT_PUBLIC_APP_NAME NEXT_PUBLIC_APP_TITLE NEXT_PUBLIC_APP_DESCRIPTION NEXT_PUBLIC_APP_VERSION NEXT_PUBLIC_BUILD_ID NEXT_PUBLIC_FORGE_AUTH_PROVIDER NEXT_PUBLIC_FORGE_PLATFORM_LOGIN_URL NEXT_PUBLIC_FORGE_PLATFORM_LOGOUT_URL NEXT_PUBLIC_SUPABASE_URL NEXT_PUBLIC_SUPABASE_ANON_KEY NEXT_PUBLIC_AUTH_PASSWORD NEXT_PUBLIC_AUTH_MAGIC_LINK NEXT_PUBLIC_I18N_COOKIE_NAME; do \
      value="$(printenv "$name" || true)"; \
      if [ -n "$value" ]; then printf '%s=%s\n' "$name" "$value" >> apps/web/.env.production.local; fi; \
    done; \
    if [ -f apps/web/.env.production.local ]; then cut -d= -f1 apps/web/.env.production.local; fi
RUN pnpm --filter forge-industrial-safety-2.0-web build

# Runtime: the standalone server, its static files and public/, run as a non-root user.
FROM node:${NODE_VERSION}-alpine AS runtime
# DejaVu fonts for label text in the PNGs sent to printer bridges (@resvg/resvg-js draws text only with a font it can
# find, and leaves it out silently otherwise; port slice 32b).
RUN apk add --no-cache libc6-compat wget font-dejavu
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
RUN addgroup -S -g 1001 forge && adduser -S -u 1001 -G forge forge
COPY --from=build --chown=forge:forge /repo/apps/web/.next/standalone ./
COPY --from=build --chown=forge:forge /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=forge:forge /repo/apps/web/public ./apps/web/public
USER forge
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
