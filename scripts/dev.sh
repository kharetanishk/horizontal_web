#!/usr/bin/env bash
# Local dev: Postgres (docker), the API on :8080 and the web app on :3000.
# Usage: scripts/dev.sh            run everything
#        scripts/dev.sh invite you@example.com   print a sign-up link
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "copy .env.example to .env first"; exit 1; }
set -a; . ./.env; set +a
: "${APP_ORIGIN:=http://localhost:3000}"; export APP_ORIGIN
docker compose up -d --wait postgres >/dev/null
if [ "${1:-}" != "" ]; then exec cargo run -q -p nodemind-api -- "$@"; fi
cargo build -q -p nodemind-api
trap 'kill 0' EXIT
./target/debug/nodemind-api &
pnpm --filter @nodemind/web dev &
wait
