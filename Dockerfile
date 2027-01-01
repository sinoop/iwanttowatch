# syntax=docker/dockerfile:1

# 1. Build the web app. Its output is plain static files, so it runs on the build
#    machine's native architecture even when targeting arm64 (e.g. Raspberry Pi).
FROM --platform=$BUILDPLATFORM node:26-slim AS web
RUN npm install --global pnpm@12.0.0
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY web/package.json web/
COPY packages/api-client/package.json packages/api-client/
COPY packages/core/package.json packages/core/
COPY packages/engine/package.json packages/engine/
COPY server/package.json server/
RUN pnpm install --frozen-lockfile --filter web...
COPY packages/api-client packages/api-client
COPY packages/core packages/core
COPY web web
RUN pnpm --filter web build

# 2. Install production server dependencies (including native better-sqlite3 / argon2
#    for the target architecture). Build tools stay in this stage only.
FROM node:26-slim AS server
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/* \
    && npm install --global pnpm@12.0.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY packages/engine/package.json packages/engine/
COPY server/package.json server/
RUN pnpm install --frozen-lockfile --prod --filter @iwanttowatch/server...
COPY packages/core/src packages/core/src
COPY packages/engine/src packages/engine/src
COPY server/src server/src

# 3. Runtime: Node 26 slim, production server + shared packages, and built web app.
FROM node:26-slim
RUN (userdel -r node 2>/dev/null || true) \
    && useradd --system --uid 1000 --home-dir /data iwanttowatch \
    && mkdir /data && chown iwanttowatch:iwanttowatch /data
WORKDIR /app
COPY --from=server /app /app
COPY --from=web /src/web/dist /app/web
RUN printf '#!/bin/sh\nexec /app/server/node_modules/.bin/tsx /app/server/src/cli.ts "$@"\n' > /usr/local/bin/iwanttowatch \
    && chmod +x /usr/local/bin/iwanttowatch
ENV NODE_ENV=production \
    IWANTTOWATCH_DATA_DIR=/data \
    IWANTTOWATCH_STATIC_DIR=/app/web
USER iwanttowatch
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
    CMD ["node", "-e", "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
ENTRYPOINT []
CMD ["iwanttowatch", "serve"]
