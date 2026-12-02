#!/usr/bin/env bash
# Runs Helmspace locally behind a temporary public HTTPS address (a Cloudflare quick tunnel), so agents that
# connect from the cloud (Claude, Grok Bot, ChatGPT) can reach it. Uses your normal local database.
#
#   pnpm dev:tunnel
#
# macOS only: it relies on lsof and suggests Homebrew for cloudflared.
# The address changes every time this starts, so reconnect your agents after a restart.
# While it runs, anyone with the address can reach this Helmspace. Stop it with Ctrl+C.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# 8790 by default so it doesn't clash with pnpm dev on 8787.
PORT="${PORT:-8790}"
LOG="$(mktemp -t helmspace-tunnel.XXXXXX)"

command -v cloudflared >/dev/null || { echo "cloudflared is not installed: brew install cloudflared"; exit 1; }
if lsof -iTCP:"$PORT" -sTCP:LISTEN -n -P >/dev/null 2>&1; then
  echo "Port $PORT is in use. Stop what is using it, or pick another: PORT=8791 pnpm dev:tunnel"
  exit 1
fi

echo "Building the web app..."
pnpm --dir "$ROOT" -s build >/dev/null

echo "Opening a tunnel..."
cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:$PORT" >"$LOG" 2>&1 &
TUNNEL_PID=$!
CRON_PID=""
trap 'kill "$TUNNEL_PID" $CRON_PID 2>/dev/null || true; rm -f "$LOG"' EXIT

URL=""
for _ in $(seq 1 60); do
  URL="$(grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' "$LOG" | head -1 || true)"
  [ -n "$URL" ] && break
  kill -0 "$TUNNEL_PID" 2>/dev/null || break
  sleep 1
done
if [ -z "$URL" ]; then
  echo "The tunnel did not start:"
  cat "$LOG"
  exit 1
fi

cd "$ROOT/deploy/cloudflare"
pnpm exec wrangler d1 migrations apply DB --local >/dev/null

cat <<EOF

  Helmspace:   $URL
  Agent URL:   $URL/mcp/<workspace>   (copy it from Settings > Agents)

  Sign-in codes are printed below as [email] lines.
  Use the address above, not localhost: sign-in and agent connections are tied to it.

EOF

# Wrangler does not run cron triggers locally. Schedules and event-webhook retries need the every-minute run.
# The sleep runs as its own process, so the loop kills it on the way out instead of leaving it behind.
(
  trap 'kill "${SLEEP_PID:-}" 2>/dev/null; exit 0' TERM
  while true; do
    sleep 60 &
    SLEEP_PID=$!
    wait "$SLEEP_PID"
    curl -s -o /dev/null "http://127.0.0.1:$PORT/cdn-cgi/local/scheduled" || true
  done
) &
CRON_PID=$!

# --local-upstream: the Worker sees the tunnel address as its own host. Without it, Wrangler rewrites the browser's
# Origin header to 127.0.0.1 and every form post looks cross-site.
pnpm exec wrangler dev --ip 127.0.0.1 --port "$PORT" --local-upstream "${URL#https://}" --upstream-protocol https --var "PUBLIC_URL:$URL"
