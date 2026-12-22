# Phase 13 — container images for the SGK Growth Partner platform (Hostinger VPS, Docker Compose).
# Build from the repository root:
#   docker build -f deploy/docker/Dockerfile --target api -t sgk-api .
#   docker build -f deploy/docker/Dockerfile --target web -t sgk-web .
# The "api" image runs the API, the background worker and the migration / admin scripts (different commands).
# No secret is baked into any image: every secret is passed at run time from the server's env file.

ARG NODE_IMAGE=node:22-bookworm-slim

# ---- 1. all dependencies (dev included: TypeScript, Next build) ------------------------------------------------------
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
# Optional: an extra CA bundle for builds behind a TLS-inspecting proxy (never needed on GitHub or the VPS).
RUN --mount=type=secret,id=npm_ca,required=false \
    if [ -f /run/secrets/npm_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/npm_ca; fi; \
    npm ci --no-audit --no-fund

# ---- 2. build --------------------------------------------------------------------------------------------------------
FROM deps AS build
# Next.js fixes these at BUILD time (rewrites and headers are written into the build output):
#   API_ORIGIN       where the website forwards /api/v1/* (the API on the same server)
#   COOKIE_SECURE    "true" adds Strict-Transport-Security to every page (HTTPS environments)
#   NEXT_PUBLIC_OTP_TEST_MODE  "false" (email OTP, set by deploy.sh) shows the email wording on the OTP screens;
#                              "true" keeps the development / test-mode wording
ARG API_ORIGIN=http://127.0.0.1:4000
ARG COOKIE_SECURE=true
ARG NEXT_PUBLIC_OTP_TEST_MODE=true
ENV API_ORIGIN=${API_ORIGIN} COOKIE_SECURE=${COOKIE_SECURE} NEXT_PUBLIC_OTP_TEST_MODE=${NEXT_PUBLIC_OTP_TEST_MODE} NEXT_TELEMETRY_DISABLED=1
COPY apps apps
RUN npm run build --workspace apps/api && npm run build --workspace apps/web \
 && rm -rf apps/web/.next/cache

# ---- 3. production dependencies only ---------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN --mount=type=secret,id=npm_ca,required=false \
    if [ -f /run/secrets/npm_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/npm_ca; fi; \
    npm ci --omit=dev --no-audit --no-fund && npm cache clean --force \
 && mkdir -p apps/api/node_modules apps/web/node_modules
# npm may place a production dependency inside a workspace (apps/<name>/node_modules) instead of the root, e.g. when
# another package needs a different copy; each image therefore takes the root AND its own workspace node_modules.

# ---- 4a. API / worker / scripts image --------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS api
ENV NODE_ENV=production
# IRM site proof (Phase 3): ffmpeg stamps and transcodes PM videos (H.264 720p); DejaVu is the stamp font.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core && rm -rf /var/lib/apt/lists/*
ENV IRM_STAMP_FONT=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf
WORKDIR /app
COPY --from=prod-deps /app/node_modules node_modules
COPY --from=prod-deps /app/apps/api/node_modules apps/api/node_modules
COPY package.json ./
COPY apps/api/package.json apps/api/package.json
COPY --from=build /app/apps/api/dist apps/api/dist
# The SQL migrations travel with the image; dist/scripts/migrate.js finds them at apps/api/db/migrations.
COPY apps/api/db apps/api/db
# Private KYC / profile-picture storage (encrypted by the application). A named volume is mounted here.
RUN mkdir -p /data/files && chown -R node:node /data && chmod 700 /data/files
USER node
WORKDIR /app/apps/api
EXPOSE 4000
CMD ["node", "dist/src/main.js"]

# ---- 4b. website image -----------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY --from=prod-deps /app/node_modules node_modules
COPY --from=prod-deps /app/apps/web/node_modules apps/web/node_modules
COPY package.json ./
COPY apps/web/package.json apps/web/next.config.mjs apps/web/
COPY apps/web/public apps/web/public
COPY --from=build --chown=node:node /app/apps/web/.next apps/web/.next
USER node
WORKDIR /app/apps/web
EXPOSE 3000
# WEB_HOST / WEB_PORT come from the compose file (127.0.0.1 so only the reverse proxy can reach it).
CMD ["sh", "-c", "exec node /app/node_modules/next/dist/bin/next start -H \"${WEB_HOST:-127.0.0.1}\" -p \"${WEB_PORT:-3000}\""]
