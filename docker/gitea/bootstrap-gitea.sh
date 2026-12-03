#!/bin/bash
set -euo pipefail

GITEA_URL="${GITEA_INTERNAL_URL:-http://gitea:3000}"
ADMIN_USER="${GITEA_ADMIN_USERNAME:-lms-gitea-admin}"
ADMIN_PASS="${GITEA_ADMIN_PASSWORD:-SmartLmsGiteaAdmin2026!}"
ADMIN_EMAIL="${GITEA_ADMIN_EMAIL:-gitea-admin@lms.edu}"
BOOTSTRAP_DIR="/gitea-bootstrap"
TOKEN_FILE="${BOOTSTRAP_DIR}/gitea_token"
APP_INI="/data/gitea/conf/app.ini"

mkdir -p "${BOOTSTRAP_DIR}"

echo "[gitea-init] Waiting for Gitea /api/healthz at ${GITEA_URL}..."
ATTEMPTS=0
until curl -fsS "${GITEA_URL}/api/healthz" >/dev/null 2>&1 && [ -f "${APP_INI}" ]; do
  ATTEMPTS=$((ATTEMPTS + 1))
  if [ "${ATTEMPTS}" -ge 60 ]; then
    echo "[gitea-init] ERROR: Gitea healthz or app.ini not ready after 120s."
    exit 1
  fi
  sleep 2
done

echo "[gitea-init] Checking Gitea admin user (${ADMIN_USER})..."
AUTH_STATUS=$(curl -s -o /dev/null -w "%{http_code}" -u "${ADMIN_USER}:${ADMIN_PASS}" "${GITEA_URL}/api/v1/user" || true)

if [ "${AUTH_STATUS}" != "200" ]; then
  echo "[gitea-init] Provisioning Gitea admin user ${ADMIN_USER}..."
  if ! su-exec git gitea admin user create \
    --config "${APP_INI}" \
    --username "${ADMIN_USER}" \
    --password "${ADMIN_PASS}" \
    --email "${ADMIN_EMAIL}" \
    --admin \
    --must-change-password=false; then
    echo "[gitea-init] Admin user exists; syncing password and must-change-password=false..."
    su-exec git gitea admin user change-password \
      --config "${APP_INI}" \
      --username "${ADMIN_USER}" \
      --password "${ADMIN_PASS}" \
      --must-change-password=false
  fi
fi

# Verify admin Basic Auth works
VERIFY_BASIC=$(curl -s -o /dev/null -w "%{http_code}" -u "${ADMIN_USER}:${ADMIN_PASS}" "${GITEA_URL}/api/v1/user")
if [ "${VERIFY_BASIC}" != "200" ]; then
  echo "[gitea-init] ERROR: Failed to authenticate admin user ${ADMIN_USER} (HTTP ${VERIFY_BASIC})."
  exit 1
fi

TOKEN=""

# 1. Reuse persisted bootstrap token if valid
if [ -s "${TOKEN_FILE}" ]; then
  EXISTING_TOKEN=$(tr -d '[:space:]' < "${TOKEN_FILE}")
  if [ -n "${EXISTING_TOKEN}" ]; then
    TOKEN_CHECK=$(curl -s -o /dev/null -w "%{http_code}" -H "Authorization: token ${EXISTING_TOKEN}" "${GITEA_URL}/api/v1/user" || true)
    if [ "${TOKEN_CHECK}" = "200" ]; then
      echo "[gitea-init] Existing Gitea API token in ${TOKEN_FILE} verified."
      TOKEN="${EXISTING_TOKEN}"
    fi
  fi
fi

# 2. Otherwise check env-supplied token if valid
if [ -z "${TOKEN}" ] && [ -n "${GITEA_INITIAL_TOKEN:-}" ] && [ "${GITEA_INITIAL_TOKEN}" != "pending_bootstrap" ]; then
  TOKEN_CHECK=$(curl -s -o /dev/null -w "%{http_code}" -H "Authorization: token ${GITEA_INITIAL_TOKEN}" "${GITEA_URL}/api/v1/user" || true)
  if [ "${TOKEN_CHECK}" = "200" ]; then
    echo "[gitea-init] Provided GITEA_INITIAL_TOKEN verified."
    TOKEN="${GITEA_INITIAL_TOKEN}"
  fi
fi

# 3. Otherwise generate a fresh admin API access token idempotently
if [ -z "${TOKEN}" ]; then
  TOKEN_NAME="smart-lms-token-$(date +%s)"
  echo "[gitea-init] Generating Gitea API access token (${TOKEN_NAME})..."
  RAW_TOKEN=$(su-exec git gitea admin user generate-access-token \
    --config "${APP_INI}" \
    --username "${ADMIN_USER}" \
    --token-name "${TOKEN_NAME}" \
    --scopes "all" \
    --raw 2>/dev/null | tail -n 1 | tr -d '[:space:]' || true)

  if [ -z "${RAW_TOKEN}" ]; then
    echo "[gitea-init] Falling back to REST API token creation..."
    RESP=$(curl -fsS -X POST "${GITEA_URL}/api/v1/users/${ADMIN_USER}/tokens" \
      -u "${ADMIN_USER}:${ADMIN_PASS}" \
      -H "Content-Type: application/json" \
      -d "{\"name\":\"${TOKEN_NAME}\",\"scopes\":[\"all\"]}")
    RAW_TOKEN=$(printf '%s' "${RESP}" | sed -n 's/.*"sha1":"\([^"]*\)".*/\1/p')
  fi

  TOKEN="${RAW_TOKEN}"
fi

if [ -z "${TOKEN}" ]; then
  echo "[gitea-init] ERROR: Unable to obtain Gitea API token."
  exit 1
fi

printf '%s' "${TOKEN}" > "${TOKEN_FILE}"
chmod 644 "${TOKEN_FILE}"

# Final readiness check via token authentication
API_VERSION_STATUS=$(curl -s -o /dev/null -w "%{http_code}" -H "Authorization: token ${TOKEN}" "${GITEA_URL}/api/v1/user")
if [ "${API_VERSION_STATUS}" != "200" ]; then
  echo "[gitea-init] ERROR: Gitea API token readiness verification failed (HTTP ${API_VERSION_STATUS})."
  exit 1
fi

echo "[gitea-init] Gitea bootstrap complete and API verified ready."
