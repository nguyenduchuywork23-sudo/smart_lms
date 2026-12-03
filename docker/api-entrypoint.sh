#!/bin/sh
set -eu

if [ -s /gitea-bootstrap/gitea_token ]; then
  BOOTSTRAPPED_TOKEN=$(tr -d '[:space:]' < /gitea-bootstrap/gitea_token)
  if [ -n "$BOOTSTRAPPED_TOKEN" ]; then
    export GITEA_ADMIN_TOKEN="$BOOTSTRAPPED_TOKEN"
  fi
fi

if [ "${RUN_MIGRATIONS:-false}" = "true" ]; then
  echo "[entrypoint] Running Prisma migrate deploy..."
  npx prisma migrate deploy
fi

exec "$@"
