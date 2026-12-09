# syntax=docker/dockerfile:1
# Helmspace in one container: the Node server, the web app, SQLite in /data, and Litestream for continuous backups to S3.
#   docker build -t helmspace .
#   SIGNING_SECRET=$(openssl rand -hex 32)   # keep it: pass the same one whenever the container is recreated
#   SETUP_CODE=$(openssl rand -hex 16); echo "Setup code: $SETUP_CODE"
#   docker run -d --name helmspace -p 8080:8080 -v helmspace-data:/data -e PUBLIC_URL=http://localhost:8080 \
#     -e SIGNING_SECRET="$SIGNING_SECRET" -e SETUP_CODE="$SETUP_CODE" helmspace
# Every setting is in deploy/node/.env.example.

FROM node:26-bookworm-slim AS build
WORKDIR /src
RUN corepack enable
# Dependencies first, so editing source does not download them again.
# No install scripts: the bundle leaves better-sqlite3 out (the final image adds its prebuilt binary), and nothing else
# the build uses needs one.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN pnpm fetch --ignore-scripts
COPY . .
RUN pnpm install --offline --frozen-lockfile --ignore-scripts --filter "@helmspace/node..." --filter "@helmspace/web..." \
 && pnpm --filter @helmspace/web build \
 && pnpm --filter @helmspace/node build \
 && node -p "require('./deploy/node/node_modules/better-sqlite3/package.json').version" > /src/better-sqlite3.version

FROM node:26-bookworm-slim
ARG LITESTREAM_VERSION=0.5.18
# The archives' hashes are pinned here, so a release swapped after the fact is refused, not trusted.
ARG LITESTREAM_SHA256_AMD64=d3687b9fd0f2e9426bbd3da828429ff3f1dfc5c9b74d54fdf028e4ee510e7dea
ARG LITESTREAM_SHA256_ARM64=922a09e6a7ac67f2095571894dc6382e94e1dd4cdd9674883ddf1a8e74ab982d
ARG TARGETARCH
# Litestream for backups; tini reaps processes and passes signals on.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl tini \
 && case "$TARGETARCH" in \
      amd64) arch=x86_64; sum="$LITESTREAM_SHA256_AMD64" ;; \
      arm64) arch=arm64; sum="$LITESTREAM_SHA256_ARM64" ;; \
      *) echo "unsupported architecture: $TARGETARCH" >&2; exit 1 ;; esac \
 && file="litestream-${LITESTREAM_VERSION}-linux-${arch}.tar.gz" \
 && cd /tmp && curl -fsSLO "https://github.com/benbjohnson/litestream/releases/download/v${LITESTREAM_VERSION}/$file" \
 && echo "$sum  $file" | sha256sum -c - \
 && tar -xzf "$file" -C /usr/local/bin litestream && rm -f "$file" \
 && apt-get purge -y curl && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/data PORT=8080
# The server is one bundled file; only the native SQLite module is installed beside it. better-sqlite3 ships prebuilt
# binaries for Linux, so its compile step is skipped (no compiler in the image). Its version is the one pnpm-lock.yaml
# resolved for @helmspace/node in the build stage, so the image never drifts from the lockfile.
COPY --from=build /src/better-sqlite3.version /tmp/better-sqlite3.version
RUN npm install --omit=dev --ignore-scripts --no-save --no-package-lock --no-audit --no-fund "better-sqlite3@$(cat /tmp/better-sqlite3.version)" \
 && rm /tmp/better-sqlite3.version \
 && mkdir -p /data && chown node:node /data
COPY --from=build /src/deploy/node/dist/server.mjs /app/dist/server.mjs
COPY --from=build /src/apps/web/dist /app/web
COPY packages/db/migrations/sqlite /app/migrations
COPY deploy/docker/litestream.yml /etc/litestream.yml
COPY --chmod=755 deploy/docker/entrypoint.sh /app/entrypoint.sh

USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--", "/app/entrypoint.sh"]
