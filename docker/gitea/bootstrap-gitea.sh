#!/bin/bash
set -euo pipefail

GITEA_URL="${GITEA_INTERNAL_URL:-}"
if [ -z "${GITEA_URL}" ]; then
  if curl -fsS "http://localhost:3000/api/healthz" >/dev/null 2>&1; then
    GITEA_URL="http://localhost:3000"
  else
    GITEA_URL="http://gitea:3000"
  fi
fi
ADMIN_USER="${GITEA_ADMIN_USERNAME:-lms-gitea-admin}"
ADMIN_PASS="${GITEA_ADMIN_PASSWORD:-SmartLmsGiteaAdmin2026!}"
ADMIN_EMAIL="${GITEA_ADMIN_EMAIL:-gitea-admin@lms.edu}"
SEED_USER_PASS="${LMS_SEED_PASSWORD:-SmartLms@2026!}"
BOOTSTRAP_DIR="/gitea-bootstrap"
TOKEN_FILE="${BOOTSTRAP_DIR}/gitea_token"
APP_INI="/data/gitea/conf/app.ini"

mkdir -p "${BOOTSTRAP_DIR}"
chmod 755 "${BOOTSTRAP_DIR}"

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

# 2. Otherwise check env-supplied token if valid (ignoring placeholder values)
case "${GITEA_INITIAL_TOKEN:-}" in
  ""|pending_bootstrap|replace-*)
    ;;
  *)
    if [ -z "${TOKEN}" ]; then
      TOKEN_CHECK=$(curl -s -o /dev/null -w "%{http_code}" -H "Authorization: token ${GITEA_INITIAL_TOKEN}" "${GITEA_URL}/api/v1/user" || true)
      if [ "${TOKEN_CHECK}" = "200" ]; then
        echo "[gitea-init] Provided GITEA_INITIAL_TOKEN verified."
        TOKEN="${GITEA_INITIAL_TOKEN}"
      fi
    fi
    ;;
esac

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

# ------------------------------------------------------------------------------
# 4. Idempotently seed LMS Organizations, Starter Template Repo, and LMS Users
# ------------------------------------------------------------------------------
ensure_gitea_org() {
  local org_name="$1"
  local full_name="$2"
  local visibility="$3"
  local status
  status=$(curl -s -o /dev/null -w "%{http_code}" \
    -H "Authorization: token ${TOKEN}" \
    "${GITEA_URL}/api/v1/orgs/${org_name}" || true)
  if [ "${status}" != "200" ]; then
    echo "[gitea-init] Creating Gitea organization ${org_name} (${visibility})..."
    curl -fsS -X POST "${GITEA_URL}/api/v1/orgs" \
      -H "Authorization: token ${TOKEN}" \
      -H "Content-Type: application/json" \
      -d "{\"username\":\"${org_name}\",\"full_name\":\"${full_name}\",\"visibility\":\"${visibility}\",\"repo_admin_change_team_access\":true}" >/dev/null
  fi
}

ensure_gitea_user() {
  local username="$1"
  local email="$2"
  local full_name="$3"
  local status
  status=$(curl -s -o /dev/null -w "%{http_code}" \
    -H "Authorization: token ${TOKEN}" \
    "${GITEA_URL}/api/v1/users/${username}" || true)
  if [ "${status}" != "200" ]; then
    echo "[gitea-init] Creating Gitea LMS user ${username} (${email})..."
    curl -fsS -X POST "${GITEA_URL}/api/v1/admin/users" \
      -H "Authorization: token ${TOKEN}" \
      -H "Content-Type: application/json" \
      -d "{\"username\":\"${username}\",\"email\":\"${email}\",\"full_name\":\"${full_name}\",\"password\":\"${SEED_USER_PASS}\",\"must_change_password\":false,\"visibility\":\"public\"}" >/dev/null
  fi
}

ensure_template_file() {
  local file_path="$1"
  local content_b64="$2"
  local commit_msg="$3"
  local status
  status=$(curl -s -o /dev/null -w "%{http_code}" \
    -H "Authorization: token ${TOKEN}" \
    "${GITEA_URL}/api/v1/repos/lms-templates/cs301-starter/contents/${file_path}?ref=main" || true)
  if [ "${status}" != "200" ]; then
    echo "[gitea-init] Seeding starter file lms-templates/cs301-starter/${file_path}..."
    curl -fsS -X POST "${GITEA_URL}/api/v1/repos/lms-templates/cs301-starter/contents/${file_path}" \
      -H "Authorization: token ${TOKEN}" \
      -H "Content-Type: application/json" \
      -d "{\"message\":\"${commit_msg}\",\"content\":\"${content_b64}\",\"branch\":\"main\"}" >/dev/null
  fi
}

ensure_gitea_org "lms-templates" "Smart LMS Starter Templates" "public"
ensure_gitea_org "2026f-cs301-01" "CS301-01 Distributed Systems (Fall 2026)" "private"

TEMPLATE_STATUS=$(curl -s -o /dev/null -w "%{http_code}" \
  -H "Authorization: token ${TOKEN}" \
  "${GITEA_URL}/api/v1/repos/lms-templates/cs301-starter" || true)

if [ "${TEMPLATE_STATUS}" != "200" ]; then
  echo "[gitea-init] Creating template repository lms-templates/cs301-starter..."
  curl -fsS -X POST "${GITEA_URL}/api/v1/orgs/lms-templates/repos" \
    -H "Authorization: token ${TOKEN}" \
    -H "Content-Type: application/json" \
    -d '{"name":"cs301-starter","description":"CS301 Distributed Systems Node.js Starter Template","private":false,"auto_init":true,"default_branch":"main","template":true}' >/dev/null
fi

# Enforce template=true and default_branch=main idempotently
curl -fsS -X PATCH "${GITEA_URL}/api/v1/repos/lms-templates/cs301-starter" \
  -H "Authorization: token ${TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"template":true,"default_branch":"main"}' >/dev/null

INDEX_JS_B64=$(printf '%s' 'function sum(a, b) {
  return a + b;
}

module.exports = { sum };
' | base64 | tr -d '\r\n')

TEST_JS_B64=$(printf '%s' 'const assert = require("node:assert/strict");
const { sum } = require("./index");
assert.equal(sum(2, 3), 5);
console.log("STARTER_SELF_CHECK_OK");
' | base64 | tr -d '\r\n')

PKG_JSON_B64=$(printf '%s' '{
  "name": "cs301-starter",
  "version": "1.0.0",
  "description": "Smart LMS CS301 Starter Workspace",
  "main": "index.js",
  "scripts": {
    "test": "node test.js"
  }
}
' | base64 | tr -d '\r\n')

README_B64=$(printf '%s' '# CS301 Starter Workspace

Implement the exported functions in `index.js` and push to `main` to trigger automated grading.
' | base64 | tr -d '\r\n')

ensure_template_file "index.js" "${INDEX_JS_B64}" "chore: seed starter index.js"
ensure_template_file "test.js" "${TEST_JS_B64}" "chore: seed starter test.js"
ensure_template_file "package.json" "${PKG_JSON_B64}" "chore: seed starter package.json"
ensure_template_file "README.md" "${README_B64}" "chore: seed starter README.md"

ensure_gitea_user "teacher-lms" "teacher@lms.edu" "Dr. Nguyen Minh Khoa"
ensure_gitea_user "student1-lms" "student1@lms.edu" "Tran Thu Ha"
ensure_gitea_user "student2-lms" "student2@lms.edu" "Le Hoang Nam"

echo "[gitea-init] Gitea bootstrap complete and API verified ready."
