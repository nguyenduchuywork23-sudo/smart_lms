#!/usr/bin/env bash
# ==============================================================================
# Smart LMS — Operator-Approved Controlled PostgreSQL Restore Script (ap-southeast-2)
# ==============================================================================
# Purpose:
#   Deterministic, operator-approved PostgreSQL restore from a verified `0600`
#   `pre-deploy-<timestamp>-<sha8>.sql.gz` backup created by `deploy-ec2.sh`.
#
# Safety Guardrails:
#   - Requires explicit `--confirm-restore <file.sql.gz>` flag
#   - Enforces `set -Eeuo pipefail`, `set +x`, `umask 077`
#   - Parses & validates `APP_DB_USER` and `APP_DB_NAME` strictly from `DATABASE_URL`
#     in `production.env` (cross-checked against `POSTGRES_DB`, rejecting `gitea_db`,
#     `postgres`, `template0`, `template1`) and verifies the 4-table Smart LMS schema
#     fingerprint via fail-closed `psql -v ON_ERROR_STOP=1` (zero `|| true`)
#   - Verifies incoming `.sql.gz` passes `gzip -t` AND contains `_prisma_migrations`,
#     `AuditLog`, and `PostgreSQL database dump complete` BEFORE stopping writers
#   - Creates an atomic `.tmp.$$` reversible `0600` pre-restore safety snapshot
#     (`PIPESTATUS` + `gzip -t` + 3-marker check) before dropping `public` schema
#   - Routes 100% of direct Docker CLI calls through `docker_cmd()` (`sudo -n docker`)
#     and invokes `/home/ubuntu/.config/smartlms/compose.sh` directly as `ubuntu`
# ==============================================================================
set -Eeuo pipefail
set +x
umask 077

PROD_ENV_FILE="${PROD_ENV_FILE:-/home/ubuntu/.config/smartlms/production.env}"
COMPOSE_WRAPPER="${COMPOSE_WRAPPER:-/home/ubuntu/.config/smartlms/compose.sh}"
BACKUP_DIR="${BACKUP_DIR:-/home/ubuntu/backups/postgres}"
LOCK_FILE="${DEPLOY_LOCK_FILE:-/tmp/smartlms-deploy.lock}"
HEALTH_TIMEOUT_SEC="${HEALTH_TIMEOUT_SEC:-90}"
HEALTH_POLL_INTERVAL_SEC="${HEALTH_POLL_INTERVAL_SEC:-3}"
API_HEALTH_URL="${API_HEALTH_URL:-http://127.0.0.1:4000/api/v1/health}"

log() {
  printf '[smartlms-db-restore %s] %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*"
}

die() {
  printf '[smartlms-db-restore %s] ERROR: %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*" >&2
  exit 1
}

docker_cmd() {
  if [[ "${SMARTLMS_TEST_MODE:-0}" == "1" ]] && [[ -n "${SMARTLMS_DOCKER_CMD:-}" ]]; then
    "${SMARTLMS_DOCKER_CMD}" "$@"
  else
    sudo -n docker "$@"
  fi
}

SAFETY_TMP_FILE=""
BODY_TMP=""

cleanup_restore_tmp() {
  if [[ -n "${SAFETY_TMP_FILE:-}" && -e "${SAFETY_TMP_FILE}" ]]; then
    rm -f "${SAFETY_TMP_FILE}" 2>/dev/null || true
  fi
  if [[ -n "${BODY_TMP:-}" && -e "${BODY_TMP}" ]]; then
    rm -f "${BODY_TMP}" 2>/dev/null || true
  fi
}
trap cleanup_restore_tmp EXIT

verify_lms_sql_gz_contents() {
  local gz_path="$1"
  [[ -f "${gz_path}" && -s "${gz_path}" ]] || return 1
  gzip -t "${gz_path}" >/dev/null 2>&1 || return 1
  gzip -dc "${gz_path}" | awk '
    /_prisma_migrations/ { has_mig = 1 }
    /AuditLog/ { has_audit = 1 }
    /PostgreSQL database dump complete/ { has_complete = 1 }
    END { exit (has_mig && has_audit && has_complete ? 0 : 1) }
  '
  local pipe_rc=("${PIPESTATUS[@]}")
  if [[ "${pipe_rc[0]:-1}" -ne 0 || "${pipe_rc[1]:-1}" -ne 0 ]]; then
    return 1
  fi
  return 0
}

APP_DB_USER=""
APP_DB_NAME=""

parse_and_validate_app_database_env() {
  local parsed_out
  if ! parsed_out="$(
    awk '
      function trim(s) {
        sub(/\r$/, "", s)
        sub(/^[[:space:]]+/, "", s)
        sub(/[[:space:]]+$/, "", s)
        if ((substr(s, 1, 1) == "\"" && substr(s, length(s), 1) == "\"") || (substr(s, 1, 1) == "\047" && substr(s, length(s), 1) == "\047")) {
          s = substr(s, 2, length(s) - 2)
        }
        return s
      }
      /^[[:space:]]*#/ || /^[[:space:]]*$/ { next }
      /^[[:space:]]*DATABASE_URL=/ {
        line = $0
        sub(/^[[:space:]]*DATABASE_URL=/, "", line)
        db_url = trim(line)
      }
      /^[[:space:]]*POSTGRES_DB=/ {
        line = $0
        sub(/^[[:space:]]*POSTGRES_DB=/, "", line)
        pg_db = trim(line)
      }
      /^[[:space:]]*POSTGRES_USER=/ {
        line = $0
        sub(/^[[:space:]]*POSTGRES_USER=/, "", line)
        pg_user = trim(line)
      }
      END {
        if (db_url == "") {
          print "ERR:MISSING_DATABASE_URL"
          exit 0
        }
        rest = db_url
        if (rest !~ /^postgres(ql)?:\/\//) {
          print "ERR:INVALID_DATABASE_URL_SCHEME"
          exit 0
        }
        sub(/^postgres(ql)?:\/\//, "", rest)
        slash_idx = index(rest, "/")
        if (slash_idx <= 1) {
          print "ERR:INVALID_DATABASE_URL_PATH"
          exit 0
        }
        authority = substr(rest, 1, slash_idx - 1)
        path_part = substr(rest, slash_idx + 1)
        q_idx = index(path_part, "?")
        if (q_idx > 0) {
          path_part = substr(path_part, 1, q_idx - 1)
        }
        sub(/\/+$/, "", path_part)

        at_idx = 0
        for (i = 1; i <= length(authority); i++) {
          if (substr(authority, i, 1) == "@") {
            at_idx = i
          }
        }
        if (at_idx <= 1) {
          print "ERR:INVALID_DATABASE_URL_USER"
          exit 0
        }
        userinfo = substr(authority, 1, at_idx - 1)
        colon_idx = index(userinfo, ":")
        if (colon_idx > 0) {
          url_user = substr(userinfo, 1, colon_idx - 1)
        } else {
          url_user = userinfo
        }

        printf "OK\t%s\t%s\t%s\t%s\n", url_user, path_part, pg_db, pg_user
      }
    ' "${PROD_ENV_FILE}"
  )"; then
    die "Failed reading database configuration from ${PROD_ENV_FILE}."
  fi

  if [[ "${parsed_out}" == ERR:* ]]; then
    die "${parsed_out#ERR:} in ${PROD_ENV_FILE} (credentials omitted)."
  fi

  local status_tag parsed_user parsed_db env_pg_db env_pg_user
  IFS=$'\t' read -r status_tag parsed_user parsed_db env_pg_db env_pg_user <<< "${parsed_out}"

  if [[ "${status_tag}" != "OK" ]] || [[ ! "${parsed_user}" =~ ^[a-zA-Z0-9_]+$ ]] || [[ ! "${parsed_db}" =~ ^[a-zA-Z0-9_]+$ ]]; then
    die "Parsed DATABASE_URL user/database identifier failed strict ^[a-zA-Z0-9_]+$ validation."
  fi

  local db_lc="${parsed_db,,}"
  case "${db_lc}" in
    gitea_db|gitea|postgres|template0|template1)
      die "Refusing restore: DATABASE_URL targets non-LMS database '${parsed_db}'."
      ;;
  esac

  if [[ -n "${env_pg_db}" && "${env_pg_db}" != "${parsed_db}" ]]; then
    die "DATABASE_URL database ('${parsed_db}') does not match POSTGRES_DB ('${env_pg_db}') in ${PROD_ENV_FILE}."
  fi

  if [[ -n "${env_pg_user}" && "${env_pg_user}" != "${parsed_user}" ]]; then
    die "DATABASE_URL user ('${parsed_user}') does not match POSTGRES_USER ('${env_pg_user}') in ${PROD_ENV_FILE}."
  fi

  APP_DB_USER="${parsed_user}"
  APP_DB_NAME="${parsed_db}"
}

verify_live_app_database_identity() {
  local fingerprint_raw
  local fingerprint
  if ! fingerprint_raw="$("${COMPOSE_WRAPPER}" exec -T postgres psql -v ON_ERROR_STOP=1 -U "${APP_DB_USER}" -d "${APP_DB_NAME}" -Atqc \
    "SELECT current_database() || ':' || COUNT(*)::text FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('_prisma_migrations', 'User', 'AuditLog', 'CourseEnrollment');")"; then
    die "Failed connecting to PostgreSQL database '${APP_DB_NAME}' as '${APP_DB_USER}'."
  fi
  fingerprint="$(printf '%s' "${fingerprint_raw}" | tr -d '\r[:space:]')"
  if [[ "${fingerprint}" != "${APP_DB_NAME}:4" ]]; then
    die "Target database '${APP_DB_NAME}' failed 4-table Smart LMS schema verification (got '${fingerprint}', expected '${APP_DB_NAME}:4')."
  fi
}

usage() {
  cat >&2 <<'EOF'
Usage:
  bash docker/aws/restore-db-backup.sh --confirm-restore /home/ubuntu/backups/postgres/pre-deploy-<timestamp>-<sha8>.sql.gz
EOF
  exit 1
}

if [[ $# -ne 2 ]] || [[ "$1" != "--confirm-restore" ]]; then
  usage
fi

RESTORE_FILE="$2"

[[ -f "${RESTORE_FILE}" ]] || die "Backup file '${RESTORE_FILE}' does not exist."
[[ -s "${RESTORE_FILE}" ]] || die "Backup file '${RESTORE_FILE}' is empty (0 bytes)."
[[ -f "${PROD_ENV_FILE}" ]] || die "Production env file '${PROD_ENV_FILE}' does not exist."
[[ -x "${COMPOSE_WRAPPER}" ]] || die "Compose wrapper '${COMPOSE_WRAPPER}' is missing or not executable."

if ! verify_lms_sql_gz_contents "${RESTORE_FILE}"; then
  die "Backup file '${RESTORE_FILE}' failed gzip integrity or Smart LMS completeness verification (_prisma_migrations, AuditLog, PostgreSQL database dump complete). Aborting restore."
fi

exec 9>"${LOCK_FILE}"
if ! flock -n 9; then
  die "Another Smart LMS deployment or DB restore is holding ${LOCK_FILE}. Aborting."
fi

PG_RUNNING="$(docker_cmd inspect -f '{{.State.Running}}' smart_lms_postgres 2>/dev/null || echo 'false')"
if [[ "${PG_RUNNING}" != "true" ]]; then
  die "Container 'smart_lms_postgres' is not running. Start postgres before restoring."
fi

parse_and_validate_app_database_env
verify_live_app_database_identity

# 1. Capture atomic reversible 0600 pre-restore safety snapshot before modifying live schema/data
TIMESTAMP="$(date -u '+%Y%m%dT%H%M%SZ')"
mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"
rm -f "${BACKUP_DIR}"/.pre-restore-safety-*.tmp.* 2>/dev/null || true

SAFETY_SNAPSHOT="${BACKUP_DIR}/pre-restore-safety-${TIMESTAMP}.sql.gz"
SAFETY_TMP_FILE="${BACKUP_DIR}/.pre-restore-safety-${TIMESTAMP}.sql.gz.tmp.$$"

log "Creating atomic reversible 0600 pre-restore safety snapshot for '${APP_DB_NAME}' at ${SAFETY_SNAPSHOT}..."
set +e
"${COMPOSE_WRAPPER}" exec -T postgres pg_dump -U "${APP_DB_USER}" -d "${APP_DB_NAME}" --no-owner --no-acl \
  | gzip -9 > "${SAFETY_TMP_FILE}"
SNAP_PIPESTATUS=("${PIPESTATUS[@]}")
set -e

if [[ "${SNAP_PIPESTATUS[0]:-1}" -ne 0 || "${SNAP_PIPESTATUS[1]:-1}" -ne 0 ]]; then
  rm -f "${SAFETY_TMP_FILE}" 2>/dev/null || true
  SAFETY_TMP_FILE=""
  die "Failed creating pre-restore safety snapshot (pg_dump=${SNAP_PIPESTATUS[0]:-1}, gzip=${SNAP_PIPESTATUS[1]:-1}). Aborting before touching live database."
fi

chmod 600 "${SAFETY_TMP_FILE}"

if ! verify_lms_sql_gz_contents "${SAFETY_TMP_FILE}"; then
  rm -f "${SAFETY_TMP_FILE}" 2>/dev/null || true
  SAFETY_TMP_FILE=""
  die "Pre-restore safety snapshot failed gzip or Smart LMS completeness verification. Aborting before touching live database."
fi

mv -f "${SAFETY_TMP_FILE}" "${SAFETY_SNAPSHOT}"
SAFETY_TMP_FILE=""
log "Safety snapshot verified & finalized (mode 0600): ${SAFETY_SNAPSHOT}"

# 2. Quiesce LMS application writers (`api` and `worker`) while leaving `postgres`, `redis`, `minio`, `gitea` running
log "Stopping 'api' and 'worker' containers to release active Prisma DB connections..."
"${COMPOSE_WRAPPER}" stop api worker >/dev/null 2>&1 || "${COMPOSE_WRAPPER}" stop api >/dev/null 2>&1 || true

# 3. Terminate lingering connections to APP_DB_NAME ONLY (never gitea_db), reset public schema, and stream restore
log "Resetting 'public' schema on '${APP_DB_NAME}' and restoring from ${RESTORE_FILE}..."
"${COMPOSE_WRAPPER}" exec -T postgres psql -v ON_ERROR_STOP=1 -U "${APP_DB_USER}" -d postgres -c \
  "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${APP_DB_NAME}' AND pid <> pg_backend_pid();" >/dev/null

"${COMPOSE_WRAPPER}" exec -T postgres psql -v ON_ERROR_STOP=1 -U "${APP_DB_USER}" -d "${APP_DB_NAME}" -c \
  "DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; GRANT ALL ON SCHEMA public TO CURRENT_USER;" >/dev/null

set +e
gzip -dc "${RESTORE_FILE}" \
  | "${COMPOSE_WRAPPER}" exec -T postgres psql -v ON_ERROR_STOP=1 -U "${APP_DB_USER}" -d "${APP_DB_NAME}" >/dev/null
RESTORE_PIPESTATUS=("${PIPESTATUS[@]}")
set -e

if [[ "${RESTORE_PIPESTATUS[0]:-1}" -ne 0 || "${RESTORE_PIPESTATUS[1]:-1}" -ne 0 ]]; then
  die "PostgreSQL stream restore failed (gzip=${RESTORE_PIPESTATUS[0]:-1}, psql=${RESTORE_PIPESTATUS[1]:-1}). Safety snapshot preserved at ${SAFETY_SNAPSHOT}."
fi

verify_live_app_database_identity

log "Database restore completed & 4-table Smart LMS fingerprint verified. Restarting 'api' container (--no-deps --no-build)..."
"${COMPOSE_WRAPPER}" up -d --no-deps --no-build api

BODY_TMP="$(mktemp "${TMPDIR:-/tmp}/smartlms-restore-health.XXXXXXXX")"
chmod 600 "${BODY_TMP}"

ELAPSED=0
while (( ELAPSED < HEALTH_TIMEOUT_SEC )); do
  : > "${BODY_TMP}"
  HTTP_CODE="$(curl -sS --max-time 4 -o "${BODY_TMP}" -w "%{http_code}" "${API_HEALTH_URL}" 2>/dev/null || echo '000')"
  if [[ "${HTTP_CODE}" == "200" ]] && grep -Eq '"status"[[:space:]]*:[[:space:]]*"ok"' "${BODY_TMP}"; then
    log "Healthcheck OK: API (${API_HEALTH_URL} -> HTTP 200, status=ok) recovered in ${ELAPSED}s."
    log "Controlled restore succeeded from ${RESTORE_FILE} (safety snapshot retained at ${SAFETY_SNAPSHOT})."
    exit 0
  fi
  sleep "${HEALTH_POLL_INTERVAL_SEC}"
  ELAPSED=$(( ELAPSED + HEALTH_POLL_INTERVAL_SEC ))
done

die "API healthcheck did not return HTTP 200 + status=ok within ${HEALTH_TIMEOUT_SEC}s after DB restore. Inspect logs via '${COMPOSE_WRAPPER} logs --tail=100 api' (safety snapshot: ${SAFETY_SNAPSHOT})."
