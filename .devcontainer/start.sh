#!/usr/bin/env bash
# Starts the app and prints how to open it. Safe to run again: secrets and data are kept.
set -euo pipefail
cd "$(dirname "$0")"
if [ ! -f .env ]; then
  umask 077
  printf 'POSTGRES_PASSWORD=%s\nAPP_SECRET=%s\nSETUP_TOKEN=%s\n' "$(openssl rand -hex 24)" "$(openssl rand -hex 32)" "$(openssl rand -hex 8)" > .env
fi
echo 'Starting Fraganote OMS. The first start takes about 5 minutes...'
for _ in $(seq 60); do docker info > /dev/null 2>&1 && break; sleep 1; done
docker compose -f compose.yml --env-file .env up -d --build --quiet-pull
until curl -sf http://localhost:3000/api/v1/health > /dev/null; do sleep 2; done
URL=http://localhost:3000
[ -n "${CODESPACE_NAME:-}" ] && URL="https://$CODESPACE_NAME-3000.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-app.github.dev}"
printf '\n==============================================\n Fraganote OMS is ready\n Open:        %s\n Setup token: %s\n==============================================\n' "$URL" "$(grep SETUP_TOKEN .env | cut -d= -f2)"
