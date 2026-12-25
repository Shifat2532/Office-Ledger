# syntax=docker/dockerfile:1.7
# ---------- deps ----------
FROM node:22-bookworm-slim AS deps
WORKDIR /app
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && apt-get clean && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci

# ---------- build ----------
FROM deps AS builder
WORKDIR /app
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# ---------- migrate (one-shot job used by docker compose) ----------
FROM deps AS migrate
WORKDIR /app
CMD ["npx", "prisma", "migrate", "deploy"]

# ---------- ops (encrypted off-site backups; docker compose service "offsite") ----------
# age (public-key encryption) + rclone (S3 / B2 / SFTP / … uploads), from Debian's own
# packages so they receive Debian security updates. Holds no secrets: the rclone config
# and backups are mounted at run time; only the age PUBLIC key is ever on the server.
FROM debian:bookworm-slim AS ops
RUN apt-get update \
  && apt-get install -y --no-install-recommends age rclone ca-certificates curl \
  && apt-get clean && rm -rf /var/lib/apt/lists/*

# ---------- runtime (keep last: the default build target) ----------
FROM node:22-bookworm-slim AS runner
WORKDIR /app
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && apt-get clean && rm -rf /var/lib/apt/lists/* \
  && groupadd --system app && useradd --system --gid app --home /app app
# Version shown by /api/health (set by scripts/ops/deploy.sh to the git commit).
ARG APP_VERSION=dev
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright APP_VERSION=${APP_VERSION}
# Headless Chromium (+ its system libraries) for PDF reports. The version is pinned
# to the playwright-core in package.json so the browser build matches.
RUN npx -y playwright-core@1.63.0 install --with-deps chromium-headless-shell \
  && chmod -R o+rx /ms-playwright \
  && apt-get clean && rm -rf /var/lib/apt/lists/*
COPY --from=builder --chown=app:app /app/.next/standalone ./
COPY --from=builder --chown=app:app /app/.next/static ./.next/static
# Static files served as-is (the Kalpurush web font and its license).
COPY --from=builder --chown=app:app /app/public ./public
# Operator tools: password reset and read-only integrity check, e.g.
#   docker compose exec -it app node scripts/reset-password.mjs <user>
#   docker compose exec app node scripts/check-integrity.mjs
COPY --from=builder --chown=app:app /app/scripts ./scripts
USER app
EXPOSE 3000
# Healthy = app up, database reachable, no failed/unfinished migration (see /api/health).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
