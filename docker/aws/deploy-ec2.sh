#!/usr/bin/env bash
# ==============================================================================
# Smart LMS — Production-Safe AWS EC2 Rolling Deployment Script (ap-southeast-2)
# ==============================================================================
# Target Host : AWS EC2 t3.small (ap-southeast-2 Sydney, 2 vCPU, 2 GB RAM + 2 GB Swap)
# Runtime     : Node.js 22 (Docker multi-stage)
# Entrypoints :
#   1) deploy-ec2.sh <40-char-verified-main-commit-sha>
#   2) deploy-ec2.sh --recover-interrupted
#
# Hardened Production Guarantees:
#   1. Unified EXIT + SIGTERM/SIGINT rollback handler (`set -Eeuo pipefail`) with
#      atomic persisted state (`${RUNTIME_CONFIG_DIR}/deploy-in-progress.state`,
#      mode 0600) and persistent stage dir (`${RUNTIME_CONFIG_DIR}/.rollback-stage`,
#      mode 0700) surviving shell-function `die()`, `SIGTERM`, reboot, and `SIGKILL`.
#   2. 100% fail-closed PostgreSQL queries (`psql -v ON_ERROR_STOP=1`, zero `|| true`)
#      bound strictly to the parsed & verified Smart LMS application database from
#      `DATABASE_URL` in `production.env` (4-table fingerprint check).
#   3. Clean working tree gate, forward-only anti-downgrade gate (`PREV_COMMIT` must
#      be an ancestor of `DEPLOY_COMMIT_SHA` unless local `ALLOW_BACKWARD_DEPLOY=true`),
#      and runtime EC2 `check-migration-safety.sh --base PREV_COMMIT --target TARGET`.
#   4. Atomic `.tmp.$$` PostgreSQL backup (`PIPESTATUS` + `gzip -t` + 3-marker SQL
#      completeness verification) completed BEFORE mutating any rollback tags, git
#      `HEAD`, or runtime Dockerfiles.
#   5. Step-by-step post-condition rollback verification (`ROLLBACK_ERRORS` counter):
#      verifies `HEAD` + clean status, runtime Dockerfile SHA-256 parity, active &
#      `:previous` image IDs, running container image IDs, and HTTP 200 responses;
#      never claims success if any verification fails (`ROLLBACK_INCOMPLETE`).
# ==============================================================================
set -Eeuo pipefail
set +x
umask 077

DEPLOY_ARG="${1:-${DEPLOY_COMMIT_SHA:-}}"
RECOVER_ONLY_MODE="false"
DEPLOY_COMMIT_SHA=""

if [[ "${DEPLOY_ARG}" == "--recover-interrupted" ]]; then
  RECOVER_ONLY_MODE="true"
else
  DEPLOY_COMMIT_SHA="${DEPLOY_ARG}"
fi

APP_DIR="${AWS_APP_DIR:-/home/ubuntu/smart_lms}"
PROD_ENV_FILE="${PROD_ENV_FILE:-/home/ubuntu/.config/smartlms/production.env}"
RUNTIME_CONFIG_DIR="${RUNTIME_CONFIG_DIR:-$(dirname "${PROD_ENV_FILE}")}"
COMPOSE_WRAPPER="${COMPOSE_WRAPPER:-/home/ubuntu/.config/smartlms/compose.sh}"
BACKUP_DIR="${BACKUP_DIR:-/home/ubuntu/backups/postgres}"
LOCK_FILE="${DEPLOY_LOCK_FILE:-/tmp/smartlms-deploy.lock}"

DEPLOY_STATE_FILE="${DEPLOY_STATE_FILE:-${RUNTIME_CONFIG_DIR}/deploy-in-progress.state}"
PERSISTED_STAGE_DIR="${PERSISTED_STAGE_DIR:-${RUNTIME_CONFIG_DIR}/.rollback-stage}"

MIN_FREE_DISK_MB="${MIN_FREE_DISK_MB:-4096}"
BACKUP_KEEP_COUNT="${BACKUP_KEEP_COUNT:-10}"

IMAGE_STRATEGY="${IMAGE_STRATEGY:-build}"
GHCR_REPO="${GHCR_REPO:-nguyenduchuywork23-sudo/smart_lms}"
GHCR_API_IMAGE="${GHCR_API_IMAGE:-}"
GHCR_WEB_IMAGE="${GHCR_WEB_IMAGE:-}"
GHCR_WORKER_IMAGE="${GHCR_WORKER_IMAGE:-}"
API_IMAGE_DIGEST="${API_IMAGE_DIGEST:-}"
WEB_IMAGE_DIGEST="${WEB_IMAGE_DIGEST:-}"
WORKER_IMAGE_DIGEST="${WORKER_IMAGE_DIGEST:-}"
GHCR_TOKEN_FILE="${GHCR_TOKEN_FILE:-${RUNTIME_CONFIG_DIR}/ghcr_token}"
GHCR_USER="${GHCR_USER:-nguyenduchuywork23-sudo}"

DEPLOY_ENABLE_WORKER="${DEPLOY_ENABLE_WORKER:-false}"
DEPLOY_ENABLE_GITEA_AUTOGRADE="${DEPLOY_ENABLE_GITEA_AUTOGRADE:-false}"
EXPECTED_COMPOSE_PROJECT="${EXPECTED_COMPOSE_PROJECT:-smartlms}"
DEFAULT_WORKER_IMAGE_TAG="${DEFAULT_WORKER_IMAGE_TAG:-${EXPECTED_COMPOSE_PROJECT}-worker}"
WORKER_COMPOSE_PROFILE="${WORKER_COMPOSE_PROFILE:-autograde-disabled}"
ALLOW_BACKWARD_DEPLOY="${ALLOW_BACKWARD_DEPLOY:-false}"

HEALTH_TIMEOUT_SEC="${HEALTH_TIMEOUT_SEC:-90}"
ROLLBACK_HEALTH_TIMEOUT_SEC="${ROLLBACK_HEALTH_TIMEOUT_SEC:-60}"
HEALTH_POLL_INTERVAL_SEC="${HEALTH_POLL_INTERVAL_SEC:-3}"
API_HEALTH_URL="${API_HEALTH_URL:-http://127.0.0.1:4000/api/v1/health}"
WEB_HEALTH_URL="${WEB_HEALTH_URL:-http://127.0.0.1:3000/api/health}"
WEB_LOGIN_URL="${WEB_LOGIN_URL:-http://127.0.0.1:3000/login}"

ROLLBACK_API_REF="smartlms-rollback/api:previous"
ROLLBACK_WEB_REF="smartlms-rollback/web:previous"
ROLLBACK_WORKER_REF="smartlms-rollback/worker:previous"
ROLLBACK_API_N2_REF="smartlms-rollback/api:n-2"
ROLLBACK_WEB_N2_REF="smartlms-rollback/web:n-2"
ROLLBACK_WORKER_N2_REF="smartlms-rollback/worker:n-2"

log() {
  printf '[smartlms-deploy %s] %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*"
}

die() {
  printf '[smartlms-deploy %s] ERROR: %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*" >&2
  exit 1
}

docker_cmd() {
  if [[ "${SMARTLMS_TEST_MODE:-0}" == "1" ]] && [[ -n "${SMARTLMS_DOCKER_CMD:-}" ]]; then
    "${SMARTLMS_DOCKER_CMD}" "$@"
  else
    sudo -n docker "$@"
  fi
}

compute_sha256() {
  local target_file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "${target_file}" | awk '{print $1}'
  else
    shasum -a 256 "${target_file}" | awk '{print $1}'
  fi
}

# Ephemeral per-process temp files (persisted state & stage dir are NEVER deleted blindly here)
HEALTH_BODY_TMP=""
BACKUP_TMP_FILE=""
TMP_MIGRATION_CHECKER=""

# Rollback & persisted state machine variables
ROLLBACK_ARMED=0
DEPLOY_COMPLETED="false"
ROLLBACK_EXECUTED=0

STATE_STATUS="IN_PROGRESS"
PHASE="INIT"
PREV_COMMIT=""
TARGET_COMMIT=""
PREV_API_ID=""
PREV_API_TAG=""
PREV_WEB_ID=""
PREV_WEB_TAG=""
PREV_WORKER_ID=""
PREV_WORKER_TAG=""
PREV_WORKER_WAS_RUNNING="false"
PREV_WORKER_AUTOGRADE_ENABLED=""
PREEXISTING_RB_API_ID=""
PREEXISTING_RB_WEB_ID=""
PREEXISTING_RB_WORKER_ID=""
HAD_RUNTIME_API_DOCKERFILE=0
PRE_RUNTIME_API_DF_SHA=""
HAD_RUNTIME_WEB_DOCKERFILE=0
PRE_RUNTIME_WEB_DF_SHA=""
BACKUP_FILE=""
ROLLBACK_TAGS_MUTATION_STARTED="false"
ROLLBACK_TAGS_ROTATED="false"
QUEUES_PAUSED_BY_DEPLOY="false"
MIGRATION_PHASE_STARTED="false"
MIGRATION_IN_FLIGHT="false"
MIGRATION_APPLIED="false"
CONTAINERS_TOUCHED="false"

PRE_MIGRATIONS_SNAPSHOT=""
POST_MIGRATIONS_SNAPSHOT=""

APP_DB_USER=""
APP_DB_NAME=""
RESOLVED_NEXT_PUBLIC_API_URL=""

cleanup_ephemeral_files() {
  if [[ -n "${BACKUP_TMP_FILE:-}" && -e "${BACKUP_TMP_FILE}" ]]; then
    rm -f "${BACKUP_TMP_FILE}" 2>/dev/null || true
  fi
  if [[ -n "${TMP_MIGRATION_CHECKER:-}" && -e "${TMP_MIGRATION_CHECKER}" ]]; then
    rm -f "${TMP_MIGRATION_CHECKER}" 2>/dev/null || true
  fi
  if [[ -n "${HEALTH_BODY_TMP:-}" && -e "${HEALTH_BODY_TMP}" ]]; then
    rm -f "${HEALTH_BODY_TMP}" 2>/dev/null || true
  fi
}

on_signal_interrupt() {
  local sig_name="$1"
  local sig_code="$2"
  log "WARNING: Received ${sig_name} during PHASE=${PHASE} (ROLLBACK_ARMED=${ROLLBACK_ARMED}); exiting ${sig_code} via unified EXIT handler."
  exit "${sig_code}"
}

on_exit_handler() {
  local exit_code=$?
  trap - EXIT
  set +e

  if [[ "${ROLLBACK_ARMED}" -eq 1 && "${DEPLOY_COMPLETED}" != "true" && "${ROLLBACK_EXECUTED}" -eq 0 ]]; then
    rollback_on_failure "${exit_code}"
    local rb_rc=$?
    cleanup_ephemeral_files
    if [[ "${exit_code}" -eq 0 ]]; then
      exit "${rb_rc}"
    fi
    exit "${exit_code}"
  fi

  cleanup_ephemeral_files
  exit "${exit_code}"
}

trap on_exit_handler EXIT
trap 'on_signal_interrupt SIGTERM 143' TERM
trap 'on_signal_interrupt SIGINT 130' INT

# ------------------------------------------------------------------------------
# Helper Functions: Persisted State, Fail-Closed DB Queries, Health & Verification
# ------------------------------------------------------------------------------
write_deploy_state_atomic() {
  mkdir -p "${RUNTIME_CONFIG_DIR}"
  local tmp_state
  tmp_state="$(mktemp "${RUNTIME_CONFIG_DIR}/.deploy-state.tmp.XXXXXXXX")"
  chmod 600 "${tmp_state}"
  cat > "${tmp_state}" <<EOF
STATE_STATUS=${STATE_STATUS}
PHASE=${PHASE}
PREV_COMMIT=${PREV_COMMIT}
TARGET_COMMIT=${TARGET_COMMIT}
PREV_API_ID=${PREV_API_ID}
PREV_API_TAG=${PREV_API_TAG}
PREV_WEB_ID=${PREV_WEB_ID}
PREV_WEB_TAG=${PREV_WEB_TAG}
PREV_WORKER_ID=${PREV_WORKER_ID}
PREV_WORKER_TAG=${PREV_WORKER_TAG}
PREV_WORKER_WAS_RUNNING=${PREV_WORKER_WAS_RUNNING}
PREV_WORKER_AUTOGRADE_ENABLED=${PREV_WORKER_AUTOGRADE_ENABLED}
PREEXISTING_RB_API_ID=${PREEXISTING_RB_API_ID}
PREEXISTING_RB_WEB_ID=${PREEXISTING_RB_WEB_ID}
PREEXISTING_RB_WORKER_ID=${PREEXISTING_RB_WORKER_ID}
HAD_RUNTIME_API_DOCKERFILE=${HAD_RUNTIME_API_DOCKERFILE}
PRE_RUNTIME_API_DF_SHA=${PRE_RUNTIME_API_DF_SHA}
HAD_RUNTIME_WEB_DOCKERFILE=${HAD_RUNTIME_WEB_DOCKERFILE}
PRE_RUNTIME_WEB_DF_SHA=${PRE_RUNTIME_WEB_DF_SHA}
BACKUP_FILE=${BACKUP_FILE}
ROLLBACK_TAGS_MUTATION_STARTED=${ROLLBACK_TAGS_MUTATION_STARTED}
ROLLBACK_TAGS_ROTATED=${ROLLBACK_TAGS_ROTATED}
QUEUES_PAUSED_BY_DEPLOY=${QUEUES_PAUSED_BY_DEPLOY}
MIGRATION_PHASE_STARTED=${MIGRATION_PHASE_STARTED}
MIGRATION_IN_FLIGHT=${MIGRATION_IN_FLIGHT}
MIGRATION_APPLIED=${MIGRATION_APPLIED}
CONTAINERS_TOUCHED=${CONTAINERS_TOUCHED}
EOF
  mv -f "${tmp_state}" "${DEPLOY_STATE_FILE}"
}

SAVED_STATE_STATUS=""
SAVED_PHASE=""
SAVED_PREV_COMMIT=""
SAVED_TARGET_COMMIT=""
SAVED_PREV_API_ID=""
SAVED_PREV_API_TAG=""
SAVED_PREV_WEB_ID=""
SAVED_PREV_WEB_TAG=""
SAVED_PREV_WORKER_ID=""
SAVED_PREV_WORKER_TAG=""
SAVED_PREV_WORKER_WAS_RUNNING="false"
SAVED_PREV_WORKER_AUTOGRADE_ENABLED=""
SAVED_PREEXISTING_RB_API_ID=""
SAVED_PREEXISTING_RB_WEB_ID=""
SAVED_PREEXISTING_RB_WORKER_ID=""
SAVED_HAD_RUNTIME_API_DOCKERFILE=0
SAVED_PRE_RUNTIME_API_DF_SHA=""
SAVED_HAD_RUNTIME_WEB_DOCKERFILE=0
SAVED_PRE_RUNTIME_WEB_DF_SHA=""
SAVED_BACKUP_FILE=""
SAVED_ROLLBACK_TAGS_MUTATION_STARTED="false"
SAVED_ROLLBACK_TAGS_ROTATED="false"
SAVED_QUEUES_PAUSED_BY_DEPLOY="false"
SAVED_MIGRATION_PHASE_STARTED="false"
SAVED_MIGRATION_IN_FLIGHT="false"
SAVED_MIGRATION_APPLIED="false"
SAVED_CONTAINERS_TOUCHED="false"

load_persisted_deploy_state() {
  [[ -f "${DEPLOY_STATE_FILE}" && -r "${DEPLOY_STATE_FILE}" ]] || die "Persisted deploy state file '${DEPLOY_STATE_FILE}' is missing or unreadable."

  SAVED_STATE_STATUS=""
  SAVED_PHASE=""
  SAVED_PREV_COMMIT=""
  SAVED_TARGET_COMMIT=""
  SAVED_PREV_API_ID=""
  SAVED_PREV_API_TAG=""
  SAVED_PREV_WEB_ID=""
  SAVED_PREV_WEB_TAG=""
  SAVED_PREV_WORKER_ID=""
  SAVED_PREV_WORKER_TAG=""
  SAVED_PREV_WORKER_WAS_RUNNING="false"
  SAVED_PREV_WORKER_AUTOGRADE_ENABLED=""
  SAVED_PREEXISTING_RB_API_ID=""
  SAVED_PREEXISTING_RB_WEB_ID=""
  SAVED_PREEXISTING_RB_WORKER_ID=""
  SAVED_HAD_RUNTIME_API_DOCKERFILE=0
  SAVED_PRE_RUNTIME_API_DF_SHA=""
  SAVED_HAD_RUNTIME_WEB_DOCKERFILE=0
  SAVED_PRE_RUNTIME_WEB_DF_SHA=""
  SAVED_BACKUP_FILE=""
  SAVED_ROLLBACK_TAGS_MUTATION_STARTED="false"
  SAVED_ROLLBACK_TAGS_ROTATED="false"
  SAVED_QUEUES_PAUSED_BY_DEPLOY="false"
  SAVED_MIGRATION_PHASE_STARTED="false"
  SAVED_MIGRATION_IN_FLIGHT="false"
  SAVED_MIGRATION_APPLIED="false"
  SAVED_CONTAINERS_TOUCHED="false"

  local k v
  while IFS='=' read -r k v; do
    v="${v%$'\r'}"
    case "${k}" in
      STATE_STATUS) SAVED_STATE_STATUS="${v}" ;;
      PHASE) SAVED_PHASE="${v}" ;;
      PREV_COMMIT) SAVED_PREV_COMMIT="${v}" ;;
      TARGET_COMMIT) SAVED_TARGET_COMMIT="${v}" ;;
      PREV_API_ID) SAVED_PREV_API_ID="${v}" ;;
      PREV_API_TAG) SAVED_PREV_API_TAG="${v}" ;;
      PREV_WEB_ID) SAVED_PREV_WEB_ID="${v}" ;;
      PREV_WEB_TAG) SAVED_PREV_WEB_TAG="${v}" ;;
      PREV_WORKER_ID) SAVED_PREV_WORKER_ID="${v}" ;;
      PREV_WORKER_TAG) SAVED_PREV_WORKER_TAG="${v}" ;;
      PREV_WORKER_WAS_RUNNING) SAVED_PREV_WORKER_WAS_RUNNING="${v}" ;;
      PREV_WORKER_AUTOGRADE_ENABLED) SAVED_PREV_WORKER_AUTOGRADE_ENABLED="${v}" ;;
      PREEXISTING_RB_API_ID) SAVED_PREEXISTING_RB_API_ID="${v}" ;;
      PREEXISTING_RB_WEB_ID) SAVED_PREEXISTING_RB_WEB_ID="${v}" ;;
      PREEXISTING_RB_WORKER_ID) SAVED_PREEXISTING_RB_WORKER_ID="${v}" ;;
      HAD_RUNTIME_API_DOCKERFILE) SAVED_HAD_RUNTIME_API_DOCKERFILE="${v}" ;;
      PRE_RUNTIME_API_DF_SHA) SAVED_PRE_RUNTIME_API_DF_SHA="${v}" ;;
      HAD_RUNTIME_WEB_DOCKERFILE) SAVED_HAD_RUNTIME_WEB_DOCKERFILE="${v}" ;;
      PRE_RUNTIME_WEB_DF_SHA) SAVED_PRE_RUNTIME_WEB_DF_SHA="${v}" ;;
      BACKUP_FILE) SAVED_BACKUP_FILE="${v}" ;;
      ROLLBACK_TAGS_MUTATION_STARTED) SAVED_ROLLBACK_TAGS_MUTATION_STARTED="${v}" ;;
      ROLLBACK_TAGS_ROTATED) SAVED_ROLLBACK_TAGS_ROTATED="${v}" ;;
      QUEUES_PAUSED_BY_DEPLOY) SAVED_QUEUES_PAUSED_BY_DEPLOY="${v}" ;;
      MIGRATION_PHASE_STARTED) SAVED_MIGRATION_PHASE_STARTED="${v}" ;;
      MIGRATION_IN_FLIGHT) SAVED_MIGRATION_IN_FLIGHT="${v}" ;;
      MIGRATION_APPLIED) SAVED_MIGRATION_APPLIED="${v}" ;;
      CONTAINERS_TOUCHED) SAVED_CONTAINERS_TOUCHED="${v}" ;;
    esac
  done < "${DEPLOY_STATE_FILE}"

  if [[ ! "${SAVED_PREV_COMMIT}" =~ ^[0-9a-fA-F]{40}$ ]]; then
    die "Corrupt persisted deploy state in '${DEPLOY_STATE_FILE}': invalid PREV_COMMIT='${SAVED_PREV_COMMIT}'."
  fi
}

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
    die "[PREFLIGHT: INVALID_APP_DATABASE] Failed reading database configuration from ${PROD_ENV_FILE}."
  fi

  if [[ "${parsed_out}" == ERR:* ]]; then
    die "[PREFLIGHT: INVALID_APP_DATABASE] ${parsed_out#ERR:} in ${PROD_ENV_FILE} (credentials omitted)."
  fi

  local status_tag parsed_user parsed_db env_pg_db env_pg_user
  IFS=$'\t' read -r status_tag parsed_user parsed_db env_pg_db env_pg_user <<< "${parsed_out}"

  if [[ "${status_tag}" != "OK" ]] || [[ ! "${parsed_user}" =~ ^[a-zA-Z0-9_]+$ ]] || [[ ! "${parsed_db}" =~ ^[a-zA-Z0-9_]+$ ]]; then
    die "[PREFLIGHT: INVALID_APP_DATABASE] Parsed DATABASE_URL user/database identifier failed strict ^[a-zA-Z0-9_]+$ validation."
  fi

  local db_lc="${parsed_db,,}"
  case "${db_lc}" in
    gitea_db|gitea|postgres|template0|template1)
      die "[PREFLIGHT: INVALID_APP_DATABASE] Refusing to operate on non-LMS database '${parsed_db}'."
      ;;
  esac

  if [[ -n "${env_pg_db}" && "${env_pg_db}" != "${parsed_db}" ]]; then
    die "[PREFLIGHT: INVALID_APP_DATABASE] DATABASE_URL database ('${parsed_db}') does not match POSTGRES_DB ('${env_pg_db}') in ${PROD_ENV_FILE}."
  fi

  if [[ -n "${env_pg_user}" && "${env_pg_user}" != "${parsed_user}" ]]; then
    die "[PREFLIGHT: INVALID_APP_DATABASE] DATABASE_URL user ('${parsed_user}') does not match POSTGRES_USER ('${env_pg_user}') in ${PROD_ENV_FILE}."
  fi

  APP_DB_USER="${parsed_user}"
  APP_DB_NAME="${parsed_db}"
}

verify_live_app_database_identity() {
  local fingerprint_raw
  local fingerprint
  if ! fingerprint_raw="$("${COMPOSE_WRAPPER}" exec -T postgres psql -v ON_ERROR_STOP=1 -U "${APP_DB_USER}" -d "${APP_DB_NAME}" -Atqc \
    "SELECT current_database() || ':' || COUNT(*)::text FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('_prisma_migrations', 'User', 'AuditLog', 'CourseEnrollment');")"; then
    die "[PREFLIGHT: DB_QUERY_FAILED] Failed connecting to PostgreSQL database '${APP_DB_NAME}' as '${APP_DB_USER}'."
  fi
  fingerprint="$(printf '%s' "${fingerprint_raw}" | tr -d '\r[:space:]')"
  if [[ "${fingerprint}" != "${APP_DB_NAME}:4" ]]; then
    die "[PREFLIGHT: INVALID_APP_DATABASE] Target database '${APP_DB_NAME}' failed 4-table Smart LMS schema verification (got '${fingerprint}', expected '${APP_DB_NAME}:4' for _prisma_migrations, User, AuditLog, CourseEnrollment)."
  fi
  log "Verified live PostgreSQL application database '${APP_DB_NAME}' (4/4 Smart LMS core tables present)."
}

query_dirty_prisma_migrations() {
  local raw_out=""
  raw_out="$("${COMPOSE_WRAPPER}" exec -T postgres psql -v ON_ERROR_STOP=1 -U "${APP_DB_USER}" -d "${APP_DB_NAME}" -Atqc \
    "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL ORDER BY started_at ASC;")" || return $?
  printf '%s' "${raw_out}" | tr -d '\r'
}

query_applied_prisma_migrations() {
  local raw_out=""
  raw_out="$("${COMPOSE_WRAPPER}" exec -T postgres psql -v ON_ERROR_STOP=1 -U "${APP_DB_USER}" -d "${APP_DB_NAME}" -Atqc \
    "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name ASC;")" || return $?
  printf '%s' "${raw_out}" | tr -d '\r'
}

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

verify_clean_git_working_tree() {
  local git_op_marker marker_path
  for git_op_marker in MERGE_HEAD rebase-merge rebase-apply CHERRY_PICK_HEAD REVERT_HEAD BISECT_LOG; do
    marker_path="$(git rev-parse --git-path "${git_op_marker}" 2>/dev/null || echo ".git/${git_op_marker}")"
    if [[ -e "${marker_path}" ]]; then
      die "[PREFLIGHT: DIRTY_WORKING_TREE] Unfinished Git operation (${git_op_marker}) detected in ${APP_DIR}. Refusing deployment."
    fi
  done

  local tracked_status
  tracked_status="$(git status --porcelain --untracked-files=no)"
  if [[ -n "${tracked_status}" ]]; then
    die "[PREFLIGHT: DIRTY_WORKING_TREE] Dirty tracked working tree detected in ${APP_DIR}. Commit or discard local changes before deploying."
  fi
}

resolve_and_validate_web_build_args() {
  RESOLVED_NEXT_PUBLIC_API_URL="$(
    grep -E '^[[:space:]]*NEXT_PUBLIC_API_URL=' "${PROD_ENV_FILE}" \
      | tail -n 1 \
      | cut -d '=' -f 2- \
      | tr -d '\r' \
      | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//" \
      || true
  )"

  if [[ -z "${RESOLVED_NEXT_PUBLIC_API_URL}" ]]; then
    die "NEXT_PUBLIC_API_URL is missing or empty in ${PROD_ENV_FILE}. Refusing production Next.js deployment."
  fi

  if [[ "${RESOLVED_NEXT_PUBLIC_API_URL}" =~ ^https?://(localhost|127\.0\.0\.1)([:/]|$) ]]; then
    die "NEXT_PUBLIC_API_URL in ${PROD_ENV_FILE} points to '${RESOLVED_NEXT_PUBLIC_API_URL}'. Refusing localhost in production Next.js bundle."
  fi

  log "Validated NEXT_PUBLIC_API_URL='${RESOLVED_NEXT_PUBLIC_API_URL}' from production.env."
}

sync_runtime_dockerfiles_if_configured() {
  if [[ ! -f "${RUNTIME_CONFIG_DIR}/api.Dockerfile" && ! -f "${RUNTIME_CONFIG_DIR}/web.Dockerfile" && ! -f "${RUNTIME_CONFIG_DIR}/compose.runtime.yml" ]]; then
    log "No external runtime Dockerfile override detected in ${RUNTIME_CONFIG_DIR}; using repo docker/*.Dockerfile directly."
    return 0
  fi

  mkdir -p "${RUNTIME_CONFIG_DIR}"

  local df_name src_df dst_df preserve_mode tmp_df src_sha dst_sha
  for df_name in api.Dockerfile web.Dockerfile; do
    src_df="${APP_DIR}/docker/${df_name}"
    dst_df="${RUNTIME_CONFIG_DIR}/${df_name}"
    [[ -f "${src_df}" ]] || die "Expected repository Dockerfile '${src_df}' is missing at commit ${DEPLOY_COMMIT_SHA:0:8}."

    preserve_mode="600"
    if [[ -f "${dst_df}" ]] && stat -c '%a' "${dst_df}" >/dev/null 2>&1; then
      preserve_mode="$(stat -c '%a' "${dst_df}")"
    fi

    tmp_df="$(mktemp "${RUNTIME_CONFIG_DIR}/.${df_name}.sync.XXXXXXXX")"
    cp "${src_df}" "${tmp_df}"
    chmod "${preserve_mode}" "${tmp_df}" 2>/dev/null || chmod 600 "${tmp_df}"
    mv -f "${tmp_df}" "${dst_df}"

    src_sha="$(compute_sha256 "${src_df}")"
    dst_sha="$(compute_sha256 "${dst_df}")"
    if [[ "${src_sha}" != "${dst_sha}" ]]; then
      die "SHA-256 parity verification failed syncing ${src_df} -> ${dst_df} (${src_sha} != ${dst_sha})."
    fi
    log "Synced ${dst_df} (sha256=${dst_sha:0:12}..., mode=${preserve_mode})."
  done
}

ensure_health_body_tmp() {
  if [[ -z "${HEALTH_BODY_TMP}" || ! -f "${HEALTH_BODY_TMP}" ]]; then
    HEALTH_BODY_TMP="$(mktemp "${TMPDIR:-/tmp}/smartlms-health-body.XXXXXXXX")"
    chmod 600 "${HEALTH_BODY_TMP}"
  fi
}

verify_api_http_200() {
  local label="$1"
  local timeout_sec="$2"
  local elapsed=0
  local http_code="000"
  ensure_health_body_tmp

  while (( elapsed < timeout_sec )); do
    : > "${HEALTH_BODY_TMP}"
    http_code="$(curl -sS --max-time 4 -o "${HEALTH_BODY_TMP}" -w "%{http_code}" "${API_HEALTH_URL}" 2>/dev/null || echo '000')"
    if [[ "${http_code}" == "200" ]] && grep -Eq '"status"[[:space:]]*:[[:space:]]*"ok"' "${HEALTH_BODY_TMP}"; then
      log "Healthcheck OK: ${label} (${API_HEALTH_URL} -> HTTP 200, status=ok) in ${elapsed}s."
      return 0
    fi
    sleep "${HEALTH_POLL_INTERVAL_SEC}"
    elapsed=$(( elapsed + HEALTH_POLL_INTERVAL_SEC ))
  done

  log "Healthcheck FAILED after ${timeout_sec}s: ${label} (${API_HEALTH_URL} -> last HTTP ${http_code})"
  return 1
}

verify_web_http_200() {
  local label="$1"
  local timeout_sec="$2"
  local elapsed=0
  local health_code="000"
  local login_code="000"
  ensure_health_body_tmp

  while (( elapsed < timeout_sec )); do
    health_code="$(curl -sS --max-time 4 -o "${HEALTH_BODY_TMP}" -w "%{http_code}" "${WEB_HEALTH_URL}" 2>/dev/null || echo '000')"
    login_code="$(curl -sS --max-time 4 -o "${HEALTH_BODY_TMP}" -w "%{http_code}" "${WEB_LOGIN_URL}" 2>/dev/null || echo '000')"
    if [[ "${health_code}" == "200" && "${login_code}" == "200" ]]; then
      log "Healthcheck OK: ${label} (${WEB_HEALTH_URL}=200 & ${WEB_LOGIN_URL}=200) in ${elapsed}s."
      return 0
    fi
    sleep "${HEALTH_POLL_INTERVAL_SEC}"
    elapsed=$(( elapsed + HEALTH_POLL_INTERVAL_SEC ))
  done

  log "Healthcheck FAILED after ${timeout_sec}s: ${label} (/api/health=${health_code}, /login=${login_code})"
  return 1
}

normalize_worker_image_tag() {
  local raw_ref="${1:-}"
  if [[ -z "${raw_ref}" || "${raw_ref}" =~ ^sha256:[0-9a-fA-F]{64}$ || "${raw_ref}" == *"@sha256:"* ]]; then
    printf '%s' "${DEFAULT_WORKER_IMAGE_TAG}"
  else
    printf '%s' "${raw_ref}"
  fi
}

verify_worker_healthy() {
  local label="$1"
  local timeout_sec="$2"
  local expect_autograde="${3:-}"
  local elapsed=0
  local w_running="false"
  local w_project=""
  local w_body=""

  if [[ -n "${expect_autograde}" && "${expect_autograde}" != "true" && "${expect_autograde}" != "false" ]]; then
    log "Healthcheck FAILED: ${label} invalid expected autogradeEnabled='${expect_autograde}'."
    return 1
  fi

  while (( elapsed < timeout_sec )); do
    w_running="$(docker_cmd inspect -f '{{.State.Running}}' smart_lms_worker 2>/dev/null || echo 'false')"
    if [[ "${w_running}" == "true" ]]; then
      w_project="$(docker_cmd inspect -f '{{ index .Config.Labels "com.docker.compose.project" }}' smart_lms_worker 2>/dev/null || echo '')"
      if [[ -z "${w_project}" || "${w_project}" != "${EXPECTED_COMPOSE_PROJECT}" ]]; then
        log "Healthcheck FAILED: ${label} Compose project missing or mismatch (got='${w_project}', expected='${EXPECTED_COMPOSE_PROJECT}')."
        return 1
      fi
      w_body="$(docker_cmd exec smart_lms_worker wget -qO- http://127.0.0.1:4001/worker/health 2>/dev/null || echo '')"
      if printf '%s' "${w_body}" | grep -Eq '"status"[[:space:]]*:[[:space:]]*"ok"'; then
        if [[ -n "${expect_autograde}" ]]; then
          if ! printf '%s' "${w_body}" | grep -Eq "\"autogradeEnabled\"[[:space:]]*:[[:space:]]*${expect_autograde}([[:space:],}]|$)"; then
            log "Healthcheck FAILED: ${label} missing or mismatched autogradeEnabled (expected=${expect_autograde}, body=${w_body:0:180})."
            return 1
          fi
        fi
        log "Healthcheck OK: ${label} (:4001/worker/health -> status=ok, autogradeEnabled=${expect_autograde:-unchecked}, project=${w_project:-n/a}) in ${elapsed}s."
        return 0
      fi
    fi
    sleep "${HEALTH_POLL_INTERVAL_SEC}"
    elapsed=$(( elapsed + HEALTH_POLL_INTERVAL_SEC ))
  done

  log "Healthcheck FAILED after ${timeout_sec}s: ${label} (running=${w_running}, project=${w_project}, body=${w_body:0:120})"
  return 1
}

capture_worker_autograde_state() {
  local w_body=""
  w_body="$(docker_cmd exec smart_lms_worker wget -qO- http://127.0.0.1:4001/worker/health 2>/dev/null || echo '')"
  if printf '%s' "${w_body}" | grep -Eq '"autogradeEnabled"[[:space:]]*:[[:space:]]*true([[:space:],}]|$)'; then
    printf 'true'
    return 0
  fi
  if printf '%s' "${w_body}" | grep -Eq '"autogradeEnabled"[[:space:]]*:[[:space:]]*false([[:space:],}]|$)'; then
    printf 'false'
    return 0
  fi
  return 1
}

run_official_queue_cli() {
  local cli_action="$1"
  "${COMPOSE_WRAPPER}" exec -T api node dist/queues/inspect-queues.cli.js "${cli_action}"
}

# Core step-by-step post-condition verified rollback/recovery engine.
# mode_arg: "in-process" (during active deploy failure) or "persisted-recovery" (--recover-interrupted / startup auto-recovery)
execute_verified_rollback_steps() {
  local mode_arg="$1"
  local ROLLBACK_ERRORS=0

  # Step 1: Restore Git HEAD to PREV_COMMIT & verify clean tracked working tree
  if ! git checkout -f "${PREV_COMMIT}" >/dev/null 2>&1; then
    ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
    log "[ROLLBACK_ERROR] Step 1: git checkout -f ${PREV_COMMIT} returned non-zero."
  else
    local actual_head actual_dirty
    actual_head="$(git rev-parse HEAD 2>/dev/null || echo '')"
    actual_dirty="$(git status --porcelain --untracked-files=no 2>/dev/null || echo 'GIT_STATUS_ERROR')"
    if [[ "${actual_head}" != "${PREV_COMMIT}" || -n "${actual_dirty}" ]]; then
      ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
      log "[ROLLBACK_ERROR] Step 1: post-checkout verification failed (HEAD='${actual_head}', expected='${PREV_COMMIT}', dirty='${actual_dirty}')."
    else
      log "Rollback Step 1 verified: HEAD=${PREV_COMMIT:0:8} (clean tracked working tree)."
    fi
  fi

  # Step 2: Restore runtime Dockerfiles from PERSISTED_STAGE_DIR & verify exact SHA-256 parity
  local tmp_restore actual_df_sha
  if [[ "${HAD_RUNTIME_API_DOCKERFILE}" -eq 1 ]]; then
    if [[ ! -f "${PERSISTED_STAGE_DIR}/api.Dockerfile" ]]; then
      ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
      log "[ROLLBACK_ERROR] Step 2: staged '${PERSISTED_STAGE_DIR}/api.Dockerfile' is missing."
    else
      tmp_restore="$(mktemp "${RUNTIME_CONFIG_DIR}/.api.Dockerfile.rb.XXXXXXXX" 2>/dev/null || echo '')"
      if [[ -z "${tmp_restore}" ]] || ! cp -p "${PERSISTED_STAGE_DIR}/api.Dockerfile" "${tmp_restore}" || ! mv -f "${tmp_restore}" "${RUNTIME_CONFIG_DIR}/api.Dockerfile"; then
        rm -f "${tmp_restore:-}" 2>/dev/null || true
        ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
        log "[ROLLBACK_ERROR] Step 2: failed moving staged api.Dockerfile back into ${RUNTIME_CONFIG_DIR}."
      else
        actual_df_sha="$(compute_sha256 "${RUNTIME_CONFIG_DIR}/api.Dockerfile" 2>/dev/null || echo '')"
        if [[ -z "${PRE_RUNTIME_API_DF_SHA}" || "${actual_df_sha}" != "${PRE_RUNTIME_API_DF_SHA}" ]]; then
          ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
          log "[ROLLBACK_ERROR] Step 2: api.Dockerfile SHA-256 mismatch (got '${actual_df_sha}', expected '${PRE_RUNTIME_API_DF_SHA}')."
        fi
      fi
    fi
  else
    rm -f "${RUNTIME_CONFIG_DIR}/api.Dockerfile" 2>/dev/null || true
    if [[ -e "${RUNTIME_CONFIG_DIR}/api.Dockerfile" ]]; then
      ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
      log "[ROLLBACK_ERROR] Step 2: ${RUNTIME_CONFIG_DIR}/api.Dockerfile could not be removed."
    fi
  fi

  if [[ "${HAD_RUNTIME_WEB_DOCKERFILE}" -eq 1 ]]; then
    if [[ ! -f "${PERSISTED_STAGE_DIR}/web.Dockerfile" ]]; then
      ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
      log "[ROLLBACK_ERROR] Step 2: staged '${PERSISTED_STAGE_DIR}/web.Dockerfile' is missing."
    else
      tmp_restore="$(mktemp "${RUNTIME_CONFIG_DIR}/.web.Dockerfile.rb.XXXXXXXX" 2>/dev/null || echo '')"
      if [[ -z "${tmp_restore}" ]] || ! cp -p "${PERSISTED_STAGE_DIR}/web.Dockerfile" "${tmp_restore}" || ! mv -f "${tmp_restore}" "${RUNTIME_CONFIG_DIR}/web.Dockerfile"; then
        rm -f "${tmp_restore:-}" 2>/dev/null || true
        ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
        log "[ROLLBACK_ERROR] Step 2: failed moving staged web.Dockerfile back into ${RUNTIME_CONFIG_DIR}."
      else
        actual_df_sha="$(compute_sha256 "${RUNTIME_CONFIG_DIR}/web.Dockerfile" 2>/dev/null || echo '')"
        if [[ -z "${PRE_RUNTIME_WEB_DF_SHA}" || "${actual_df_sha}" != "${PRE_RUNTIME_WEB_DF_SHA}" ]]; then
          ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
          log "[ROLLBACK_ERROR] Step 2: web.Dockerfile SHA-256 mismatch (got '${actual_df_sha}', expected '${PRE_RUNTIME_WEB_DF_SHA}')."
        fi
      fi
    fi
  else
    rm -f "${RUNTIME_CONFIG_DIR}/web.Dockerfile" 2>/dev/null || true
    if [[ -e "${RUNTIME_CONFIG_DIR}/web.Dockerfile" ]]; then
      ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
      log "[ROLLBACK_ERROR] Step 2: ${RUNTIME_CONFIG_DIR}/web.Dockerfile could not be removed."
    fi
  fi

  # Step 3: Restore active service image tags & :previous rollback tags, verifying exact Docker image IDs
  local target_api_tag="${PREV_API_TAG:-smart_lms-api}"
  local target_web_tag="${PREV_WEB_TAG:-smart_lms-web}"
  local target_worker_tag
  target_worker_tag="$(normalize_worker_image_tag "${PREV_WORKER_TAG}")"
  local inspected_id

  if [[ -n "${PREV_API_ID}" ]]; then
    if ! docker_cmd tag "${PREV_API_ID}" "${target_api_tag}" >/dev/null 2>&1; then
      ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
      log "[ROLLBACK_ERROR] Step 3: failed tagging PREV_API_ID (${PREV_API_ID}) -> ${target_api_tag}."
    else
      inspected_id="$(docker_cmd image inspect -f '{{.Id}}' "${target_api_tag}" 2>/dev/null || echo '')"
      if [[ "${inspected_id}" != "${PREV_API_ID}" ]]; then
        ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
        log "[ROLLBACK_ERROR] Step 3: ${target_api_tag} image ID '${inspected_id}' != expected '${PREV_API_ID}'."
      fi
    fi
  fi

  if [[ -n "${PREV_WEB_ID}" ]]; then
    if ! docker_cmd tag "${PREV_WEB_ID}" "${target_web_tag}" >/dev/null 2>&1; then
      ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
      log "[ROLLBACK_ERROR] Step 3: failed tagging PREV_WEB_ID (${PREV_WEB_ID}) -> ${target_web_tag}."
    else
      inspected_id="$(docker_cmd image inspect -f '{{.Id}}' "${target_web_tag}" 2>/dev/null || echo '')"
      if [[ "${inspected_id}" != "${PREV_WEB_ID}" ]]; then
        ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
        log "[ROLLBACK_ERROR] Step 3: ${target_web_tag} image ID '${inspected_id}' != expected '${PREV_WEB_ID}'."
      fi
    fi
  fi

  if [[ -n "${PREV_WORKER_ID}" ]]; then
    if ! docker_cmd tag "${PREV_WORKER_ID}" "${target_worker_tag}" >/dev/null 2>&1; then
      ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
      log "[ROLLBACK_ERROR] Step 3: failed tagging PREV_WORKER_ID (${PREV_WORKER_ID}) -> ${target_worker_tag}."
    else
      inspected_id="$(docker_cmd image inspect -f '{{.Id}}' "${target_worker_tag}" 2>/dev/null || echo '')"
      if [[ "${inspected_id}" != "${PREV_WORKER_ID}" ]]; then
        ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
        log "[ROLLBACK_ERROR] Step 3: ${target_worker_tag} image ID '${inspected_id}' != expected '${PREV_WORKER_ID}'."
      fi
    fi
  fi

  if [[ "${ROLLBACK_TAGS_MUTATION_STARTED}" == "true" || "${ROLLBACK_TAGS_ROTATED}" == "true" ]]; then
    local inspected_n2_id
    if [[ -n "${PREEXISTING_RB_API_ID}" ]]; then
      if ! docker_cmd tag "${PREEXISTING_RB_API_ID}" "${ROLLBACK_API_REF}" >/dev/null 2>&1; then
        ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
        log "[ROLLBACK_ERROR] Step 3: failed tagging pre-existing '${PREEXISTING_RB_API_ID}' -> '${ROLLBACK_API_REF}'."
      fi
      docker_cmd rmi "${ROLLBACK_API_N2_REF}" >/dev/null 2>&1 || true
      inspected_id="$(docker_cmd image inspect -f '{{.Id}}' "${ROLLBACK_API_REF}" 2>/dev/null || echo '')"
      if [[ "${inspected_id}" != "${PREEXISTING_RB_API_ID}" ]]; then
        ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
        log "[ROLLBACK_ERROR] Step 3: ${ROLLBACK_API_REF} image ID '${inspected_id}' != expected pre-existing '${PREEXISTING_RB_API_ID}'."
      fi
      inspected_n2_id="$(docker_cmd image inspect -f '{{.Id}}' "${ROLLBACK_API_N2_REF}" 2>/dev/null || echo '')"
      if [[ -n "${inspected_n2_id}" ]]; then
        ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
        log "[ROLLBACK_ERROR] Step 3: temporary ${ROLLBACK_API_N2_REF} still exists ('${inspected_n2_id}') after rollback."
      fi
    else
      docker_cmd rmi "${ROLLBACK_API_REF}" >/dev/null 2>&1 || true
      docker_cmd rmi "${ROLLBACK_API_N2_REF}" >/dev/null 2>&1 || true
      inspected_id="$(docker_cmd image inspect -f '{{.Id}}' "${ROLLBACK_API_REF}" 2>/dev/null || echo '')"
      inspected_n2_id="$(docker_cmd image inspect -f '{{.Id}}' "${ROLLBACK_API_N2_REF}" 2>/dev/null || echo '')"
      if [[ -n "${inspected_id}" || -n "${inspected_n2_id}" ]]; then
        ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
        log "[ROLLBACK_ERROR] Step 3: ${ROLLBACK_API_REF} ('${inspected_id}') or ${ROLLBACK_API_N2_REF} ('${inspected_n2_id}') could not be removed."
      fi
    fi

    if [[ -n "${PREEXISTING_RB_WEB_ID}" ]]; then
      if ! docker_cmd tag "${PREEXISTING_RB_WEB_ID}" "${ROLLBACK_WEB_REF}" >/dev/null 2>&1; then
        ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
        log "[ROLLBACK_ERROR] Step 3: failed tagging pre-existing '${PREEXISTING_RB_WEB_ID}' -> '${ROLLBACK_WEB_REF}'."
      fi
      docker_cmd rmi "${ROLLBACK_WEB_N2_REF}" >/dev/null 2>&1 || true
      inspected_id="$(docker_cmd image inspect -f '{{.Id}}' "${ROLLBACK_WEB_REF}" 2>/dev/null || echo '')"
      if [[ "${inspected_id}" != "${PREEXISTING_RB_WEB_ID}" ]]; then
        ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
        log "[ROLLBACK_ERROR] Step 3: ${ROLLBACK_WEB_REF} image ID '${inspected_id}' != expected pre-existing '${PREEXISTING_RB_WEB_ID}'."
      fi
      inspected_n2_id="$(docker_cmd image inspect -f '{{.Id}}' "${ROLLBACK_WEB_N2_REF}" 2>/dev/null || echo '')"
      if [[ -n "${inspected_n2_id}" ]]; then
        ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
        log "[ROLLBACK_ERROR] Step 3: temporary ${ROLLBACK_WEB_N2_REF} still exists ('${inspected_n2_id}') after rollback."
      fi
    else
      docker_cmd rmi "${ROLLBACK_WEB_REF}" >/dev/null 2>&1 || true
      docker_cmd rmi "${ROLLBACK_WEB_N2_REF}" >/dev/null 2>&1 || true
      inspected_id="$(docker_cmd image inspect -f '{{.Id}}' "${ROLLBACK_WEB_REF}" 2>/dev/null || echo '')"
      inspected_n2_id="$(docker_cmd image inspect -f '{{.Id}}' "${ROLLBACK_WEB_N2_REF}" 2>/dev/null || echo '')"
      if [[ -n "${inspected_id}" || -n "${inspected_n2_id}" ]]; then
        ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
        log "[ROLLBACK_ERROR] Step 3: ${ROLLBACK_WEB_REF} ('${inspected_id}') or ${ROLLBACK_WEB_N2_REF} ('${inspected_n2_id}') could not be removed."
      fi
    fi

    if [[ -n "${PREEXISTING_RB_WORKER_ID}" ]]; then
      if ! docker_cmd tag "${PREEXISTING_RB_WORKER_ID}" "${ROLLBACK_WORKER_REF}" >/dev/null 2>&1; then
        ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
        log "[ROLLBACK_ERROR] Step 3: failed tagging pre-existing '${PREEXISTING_RB_WORKER_ID}' -> '${ROLLBACK_WORKER_REF}'."
      fi
      docker_cmd rmi "${ROLLBACK_WORKER_N2_REF}" >/dev/null 2>&1 || true
      inspected_id="$(docker_cmd image inspect -f '{{.Id}}' "${ROLLBACK_WORKER_REF}" 2>/dev/null || echo '')"
      if [[ "${inspected_id}" != "${PREEXISTING_RB_WORKER_ID}" ]]; then
        ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
        log "[ROLLBACK_ERROR] Step 3: ${ROLLBACK_WORKER_REF} image ID '${inspected_id}' != expected pre-existing '${PREEXISTING_RB_WORKER_ID}'."
      fi
      inspected_n2_id="$(docker_cmd image inspect -f '{{.Id}}' "${ROLLBACK_WORKER_N2_REF}" 2>/dev/null || echo '')"
      if [[ -n "${inspected_n2_id}" ]]; then
        ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
        log "[ROLLBACK_ERROR] Step 3: temporary ${ROLLBACK_WORKER_N2_REF} still exists ('${inspected_n2_id}') after rollback."
      fi
    else
      docker_cmd rmi "${ROLLBACK_WORKER_REF}" >/dev/null 2>&1 || true
      docker_cmd rmi "${ROLLBACK_WORKER_N2_REF}" >/dev/null 2>&1 || true
      inspected_id="$(docker_cmd image inspect -f '{{.Id}}' "${ROLLBACK_WORKER_REF}" 2>/dev/null || echo '')"
      inspected_n2_id="$(docker_cmd image inspect -f '{{.Id}}' "${ROLLBACK_WORKER_N2_REF}" 2>/dev/null || echo '')"
      if [[ -n "${inspected_id}" || -n "${inspected_n2_id}" ]]; then
        ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
        log "[ROLLBACK_ERROR] Step 3: ${ROLLBACK_WORKER_REF} ('${inspected_id}') or ${ROLLBACK_WORKER_N2_REF} ('${inspected_n2_id}') could not be removed."
      fi
    fi
  fi

  # Step 4: Container restoration & live container image-ID + HTTP 200 verification
  local should_restart_containers="false"
  if [[ "${mode_arg}" == "persisted-recovery" ]]; then
    if [[ "${MIGRATION_IN_FLIGHT}" == "true" && "${CONTAINERS_TOUCHED}" == "false" ]]; then
      should_restart_containers="false"
    else
      should_restart_containers="true"
    fi
  else
    if [[ "${CONTAINERS_TOUCHED}" == "true" ]]; then
      should_restart_containers="true"
    fi
  fi

  if [[ "${should_restart_containers}" == "true" ]]; then
    if ! "${COMPOSE_WRAPPER}" up -d --no-deps --no-build api; then
      ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
      log "[ROLLBACK_ERROR] Step 4: compose up -d --no-deps --no-build api failed."
    fi
    if ! "${COMPOSE_WRAPPER}" up -d --no-deps --no-build web; then
      ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
      log "[ROLLBACK_ERROR] Step 4: compose up -d --no-deps --no-build web failed."
    fi

    local live_api_id live_web_id
    if [[ -n "${PREV_API_ID}" ]]; then
      live_api_id="$(docker_cmd inspect -f '{{.Image}}' smart_lms_api 2>/dev/null || echo '')"
      if [[ "${live_api_id}" != "${PREV_API_ID}" ]]; then
        ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
        log "[ROLLBACK_ERROR] Step 4: running smart_lms_api image '${live_api_id}' != expected PREV_API_ID '${PREV_API_ID}'."
      fi
    fi
    if [[ -n "${PREV_WEB_ID}" ]]; then
      live_web_id="$(docker_cmd inspect -f '{{.Image}}' smart_lms_web 2>/dev/null || echo '')"
      if [[ "${live_web_id}" != "${PREV_WEB_ID}" ]]; then
        ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
        log "[ROLLBACK_ERROR] Step 4: running smart_lms_web image '${live_web_id}' != expected PREV_WEB_ID '${PREV_WEB_ID}'."
      fi
    fi

    if ! verify_api_http_200 "Rollback API" "${ROLLBACK_HEALTH_TIMEOUT_SEC}"; then
      ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
      log "[ROLLBACK_ERROR] Step 4: Rollback API HTTP 200 healthcheck failed."
    fi
    if ! verify_web_http_200 "Rollback Web" "${ROLLBACK_HEALTH_TIMEOUT_SEC}"; then
      ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
      log "[ROLLBACK_ERROR] Step 4: Rollback Web HTTP 200 healthcheck failed."
    fi

    local restore_worker_autograde="${PREV_WORKER_AUTOGRADE_ENABLED}"
    if [[ "${PREV_WORKER_WAS_RUNNING}" == "true" ]]; then
      if [[ -z "${restore_worker_autograde}" ]]; then
        log "WARNING: Legacy persisted deploy state is missing PREV_WORKER_AUTOGRADE_ENABLED; conservatively restoring Worker with ENABLE_GITEA_AUTOGRADE=false and keeping gitea-autograde paused."
        restore_worker_autograde="false"
      elif [[ "${restore_worker_autograde}" != "true" && "${restore_worker_autograde}" != "false" ]]; then
        ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
        log "[ROLLBACK_ERROR] Step 4: invalid persisted PREV_WORKER_AUTOGRADE_ENABLED='${restore_worker_autograde}' (expected 'true' or 'false')."
        restore_worker_autograde=""
      fi

      if [[ -n "${restore_worker_autograde}" ]]; then
        if ! ENABLE_GITEA_AUTOGRADE="${restore_worker_autograde}" COMPOSE_PROFILES="${WORKER_COMPOSE_PROFILE}" "${COMPOSE_WRAPPER}" up -d --force-recreate --no-deps --no-build --pull never worker; then
          ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
          log "[ROLLBACK_ERROR] Step 4: compose up -d --force-recreate --no-deps --no-build --pull never worker failed."
        fi
        local live_worker_id live_worker_project
        live_worker_id="$(docker_cmd inspect -f '{{.Image}}' smart_lms_worker 2>/dev/null || echo '')"
        live_worker_project="$(docker_cmd inspect -f '{{ index .Config.Labels "com.docker.compose.project" }}' smart_lms_worker 2>/dev/null || echo '')"
        if [[ -z "${PREV_WORKER_ID}" || -z "${live_worker_id}" || "${live_worker_id}" != "${PREV_WORKER_ID}" ]]; then
          ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
          log "[ROLLBACK_ERROR] Step 4: running smart_lms_worker image '${live_worker_id}' missing or != expected PREV_WORKER_ID '${PREV_WORKER_ID}'."
        fi
        if [[ -z "${live_worker_project}" || "${live_worker_project}" != "${EXPECTED_COMPOSE_PROJECT}" ]]; then
          ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
          log "[ROLLBACK_ERROR] Step 4: running smart_lms_worker Compose project '${live_worker_project}' missing or != expected '${EXPECTED_COMPOSE_PROJECT}'."
        fi
        if ! verify_worker_healthy "Rollback Worker" "${ROLLBACK_HEALTH_TIMEOUT_SEC}" "${restore_worker_autograde}"; then
          ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
          log "[ROLLBACK_ERROR] Step 4: Rollback Worker :4001/worker/health check failed (expected autogradeEnabled=${restore_worker_autograde})."
        fi
      fi
    else
      local rb_worker_running
      rb_worker_running="$(docker_cmd inspect -f '{{.State.Running}}' smart_lms_worker 2>/dev/null || echo 'false')"
      if [[ "${rb_worker_running}" == "true" ]]; then
        COMPOSE_PROFILES="${WORKER_COMPOSE_PROFILE}" "${COMPOSE_WRAPPER}" stop worker >/dev/null 2>&1 || docker_cmd stop smart_lms_worker >/dev/null 2>&1 || true
        rb_worker_running="$(docker_cmd inspect -f '{{.State.Running}}' smart_lms_worker 2>/dev/null || echo 'false')"
        if [[ "${rb_worker_running}" == "true" ]]; then
          ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
          log "[ROLLBACK_ERROR] Step 4: failed stopping smart_lms_worker when PREV_WORKER_WAS_RUNNING=false."
        fi
      fi
    fi

    if [[ "${QUEUES_PAUSED_BY_DEPLOY}" == "true" && "${ROLLBACK_ERRORS}" -eq 0 && "${PREV_WORKER_WAS_RUNNING}" == "true" ]]; then
      if [[ "${restore_worker_autograde}" == "true" ]]; then
        if ! run_official_queue_cli "--resume-all" >/dev/null 2>&1; then
          ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
          log "[ROLLBACK_ERROR] Step 4: failed resuming all BullMQ queues after rollback (pre-deploy autogradeEnabled=true)."
        fi
      else
        if ! run_official_queue_cli "--resume-business" >/dev/null 2>&1; then
          ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
          log "[ROLLBACK_ERROR] Step 4: failed resuming 4 business BullMQ queues after rollback (pre-deploy autogradeEnabled=false)."
        fi
        if ! "${COMPOSE_WRAPPER}" exec -T api node dist/queues/inspect-queues.cli.js --pause --queue gitea-autograde >/dev/null 2>&1; then
          ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
          log "[ROLLBACK_ERROR] Step 4: failed keeping gitea-autograde paused after rollback."
        fi
      fi
    fi

    log "Rollback container status:"
    "${COMPOSE_WRAPPER}" ps || true
  fi

  # Check whether database was left mid-migration (unfinished dirty rows or unreachable DB during migration)
  local db_left_mid_migration="false"
  if [[ "${MIGRATION_IN_FLIGHT}" == "true" || "${MIGRATION_APPLIED}" == "unknown" ]]; then
    local dirty_check=""
    if ! dirty_check="$(query_dirty_prisma_migrations)"; then
      db_left_mid_migration="true"
      ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
      log "[ROLLBACK_ERROR] PostgreSQL _prisma_migrations query failed after interrupted migration; retaining persisted deploy state."
    elif [[ -n "${dirty_check}" ]]; then
      db_left_mid_migration="true"
      ROLLBACK_ERRORS=$(( ROLLBACK_ERRORS + 1 ))
      log "[ROLLBACK_ERROR] Unfinished dirty Prisma migration(s) remain in _prisma_migrations; retaining persisted deploy state until resolved."
    fi
  fi

  if (( ROLLBACK_ERRORS > 0 )); then
    STATE_STATUS="ROLLBACK_INCOMPLETE"
    PHASE="ROLLBACK_INCOMPLETE"
    write_deploy_state_atomic
    log "[CRITICAL: ROLLBACK_VERIFICATION_FAILED] (${ROLLBACK_ERRORS} verification step(s) failed, db_left_mid_migration=${db_left_mid_migration}). Persisted state retained at ${DEPLOY_STATE_FILE}."
    return 1
  fi

  rm -f "${DEPLOY_STATE_FILE}" 2>/dev/null || true
  rm -rf "${PERSISTED_STAGE_DIR}" 2>/dev/null || true
  log "[ROLLBACK_VERIFIED_OK] All rollback post-conditions verified cleanly for PREV_COMMIT=${PREV_COMMIT:0:8}."
  return 0
}

rollback_on_failure() {
  local exit_code="${1:-1}"
  ROLLBACK_EXECUTED=1
  trap '' TERM INT
  set +e

  if [[ "${MIGRATION_PHASE_STARTED}" == "true" && "${MIGRATION_APPLIED}" != "true" ]]; then
    local current_migrations=""
    if current_migrations="$(query_applied_prisma_migrations)"; then
      if [[ "${current_migrations}" != "${PRE_MIGRATIONS_SNAPSHOT}" ]]; then
        MIGRATION_APPLIED="true"
      fi
    else
      MIGRATION_APPLIED="unknown"
      log "[ALERT: DB_MIGRATION_STATE_UNKNOWN] Failed querying _prisma_migrations during rollback after MIGRATION_PHASE_STARTED=true; treating MIGRATION_APPLIED=unknown conservatively."
    fi
  fi

  log "======================================================================"
  log "DEPLOYMENT FAILED (exit=${exit_code}, phase=${PHASE}) — INITIATING VERIFIED ROLLBACK"
  log "MIGRATION_IN_FLIGHT=${MIGRATION_IN_FLIGHT} | MIGRATION_APPLIED=${MIGRATION_APPLIED} | CONTAINERS_TOUCHED=${CONTAINERS_TOUCHED}"
  log "Pre-deploy verified DB backup preserved at: ${BACKUP_FILE}"
  log "======================================================================"

  if [[ "${MIGRATION_IN_FLIGHT}" == "true" && "${CONTAINERS_TOUCHED}" == "false" ]]; then
    log "[ALERT: PRISMA_MIGRATE_DEPLOY_FAILED] Forward migration command failed before restarting running api/web containers."
    log "[ALERT: PRISMA_MIGRATE_DEPLOY_FAILED] Restoring HEAD (${PREV_COMMIT:0:8}), runtime Dockerfiles, active tags, and :previous rollback images WITHOUT restarting running api/web."
    log "[ALERT: PRISMA_MIGRATE_DEPLOY_FAILED] Operator Recovery Runbook:"
    log "  Case 1 (Transactional DDL rolled back cleanly in PostgreSQL — mark failed migration rolled back):"
    log "    ${COMPOSE_WRAPPER} run --rm --no-deps -e RUN_MIGRATIONS=false api npx prisma migrate resolve --rolled-back <failed_migration_name> --schema=prisma/schema.prisma"
    log "  Case 2 (Non-transactional partial change — execute operator-approved restore from verified backup):"
    log "    bash ${APP_DIR}/docker/aws/restore-db-backup.sh --confirm-restore ${BACKUP_FILE}"
  elif [[ "${CONTAINERS_TOUCHED}" == "false" && "${MIGRATION_APPLIED}" == "false" ]]; then
    log "[ROLLBACK: PRE_RESTART_ABORT] Build/verify failed prior to migrations or container restarts; restoring HEAD, runtime Dockerfiles & :previous tags to ${PREV_COMMIT:0:8}."
  elif [[ "${MIGRATION_APPLIED}" == "false" ]]; then
    log "[ROLLBACK: MIGRATION_APPLIED=false] Restoring ':previous' api & web containers at ${PREV_COMMIT:0:8}..."
  else
    log "[ALERT: DB_MIGRATION_WAS_APPLIED] Forward Prisma migration(s) were applied (or state=${MIGRATION_APPLIED}) before post-migration container/health failure!"
    log "[ALERT: DB_MIGRATION_WAS_APPLIED] Live PostgreSQL data was NEVER auto-overwritten."
    log "[ALERT: DB_MIGRATION_WAS_APPLIED] Verified pre-deploy backup path: ${BACKUP_FILE}"
    log "[ALERT: DB_MIGRATION_WAS_APPLIED] Restoring ':previous' api & web containers (Expand-and-Contract backward-compatible mode)..."
    log "[ALERT: DB_MIGRATION_WAS_APPLIED] If operator-approved DB restore is required, execute:"
    log "  bash ${APP_DIR}/docker/aws/restore-db-backup.sh --confirm-restore ${BACKUP_FILE}"
  fi

  execute_verified_rollback_steps "in-process"
  return $?
}

recover_from_persisted_state() {
  local trigger_source="$1"
  load_persisted_deploy_state

  STATE_STATUS="${SAVED_STATE_STATUS}"
  PHASE="${SAVED_PHASE}"
  PREV_COMMIT="${SAVED_PREV_COMMIT}"
  TARGET_COMMIT="${SAVED_TARGET_COMMIT}"
  PREV_API_ID="${SAVED_PREV_API_ID}"
  PREV_API_TAG="${SAVED_PREV_API_TAG}"
  PREV_WEB_ID="${SAVED_PREV_WEB_ID}"
  PREV_WEB_TAG="${SAVED_PREV_WEB_TAG}"
  PREV_WORKER_ID="${SAVED_PREV_WORKER_ID}"
  PREV_WORKER_TAG="$(normalize_worker_image_tag "${SAVED_PREV_WORKER_TAG}")"
  PREV_WORKER_WAS_RUNNING="${SAVED_PREV_WORKER_WAS_RUNNING}"
  PREV_WORKER_AUTOGRADE_ENABLED="${SAVED_PREV_WORKER_AUTOGRADE_ENABLED}"
  PREEXISTING_RB_API_ID="${SAVED_PREEXISTING_RB_API_ID}"
  PREEXISTING_RB_WEB_ID="${SAVED_PREEXISTING_RB_WEB_ID}"
  PREEXISTING_RB_WORKER_ID="${SAVED_PREEXISTING_RB_WORKER_ID}"
  HAD_RUNTIME_API_DOCKERFILE="${SAVED_HAD_RUNTIME_API_DOCKERFILE}"
  PRE_RUNTIME_API_DF_SHA="${SAVED_PRE_RUNTIME_API_DF_SHA}"
  HAD_RUNTIME_WEB_DOCKERFILE="${SAVED_HAD_RUNTIME_WEB_DOCKERFILE}"
  PRE_RUNTIME_WEB_DF_SHA="${SAVED_PRE_RUNTIME_WEB_DF_SHA}"
  BACKUP_FILE="${SAVED_BACKUP_FILE}"
  ROLLBACK_TAGS_MUTATION_STARTED="${SAVED_ROLLBACK_TAGS_MUTATION_STARTED}"
  ROLLBACK_TAGS_ROTATED="${SAVED_ROLLBACK_TAGS_ROTATED}"
  QUEUES_PAUSED_BY_DEPLOY="${SAVED_QUEUES_PAUSED_BY_DEPLOY}"
  MIGRATION_PHASE_STARTED="${SAVED_MIGRATION_PHASE_STARTED}"
  MIGRATION_IN_FLIGHT="${SAVED_MIGRATION_IN_FLIGHT}"
  MIGRATION_APPLIED="${SAVED_MIGRATION_APPLIED}"
  CONTAINERS_TOUCHED="${SAVED_CONTAINERS_TOUCHED}"

  log "======================================================================"
  log "RECOVERING INTERRUPTED DEPLOYMENT (trigger=${trigger_source}, saved_status=${SAVED_STATE_STATUS}, saved_phase=${SAVED_PHASE})"
  log "Restoring PREV_COMMIT=${PREV_COMMIT:0:8} (interrupted TARGET_COMMIT=${TARGET_COMMIT:0:8})"
  log "======================================================================"

  local rec_rc=0
  set +e
  execute_verified_rollback_steps "persisted-recovery"
  rec_rc=$?
  set -e

  if [[ "${rec_rc}" -ne 0 ]]; then
    die "Persisted interrupted-deploy recovery FAILED verification. Inspect logs and '${DEPLOY_STATE_FILE}'."
  fi
}

# ------------------------------------------------------------------------------
# 0. Argument, Mutex, Path & Application Database Identity Pre-Checks
# ------------------------------------------------------------------------------
if [[ "${RECOVER_ONLY_MODE}" != "true" ]]; then
  if [[ -z "${DEPLOY_COMMIT_SHA}" ]]; then
    die "Usage: deploy-ec2.sh <40-char-verified-main-commit-sha> | deploy-ec2.sh --recover-interrupted"
  fi

  if [[ ! "${DEPLOY_COMMIT_SHA}" =~ ^[0-9a-f]{40}$ ]]; then
    die "Invalid DEPLOY_COMMIT_SHA '${DEPLOY_COMMIT_SHA}' (expected 40-character lowercase hex SHA)."
  fi

  if [[ "${IMAGE_STRATEGY}" != "build" && "${IMAGE_STRATEGY}" != "ghcr" ]]; then
    die "Invalid IMAGE_STRATEGY '${IMAGE_STRATEGY}' (expected 'build' or 'ghcr')."
  fi

  if [[ -n "${API_IMAGE_DIGEST}" && ! "${API_IMAGE_DIGEST}" =~ ^sha256:[0-9a-f]{64}$ ]]; then
    die "Invalid API_IMAGE_DIGEST '${API_IMAGE_DIGEST}' (expected sha256:<64-hex>)."
  fi

  if [[ -n "${WEB_IMAGE_DIGEST}" && ! "${WEB_IMAGE_DIGEST}" =~ ^sha256:[0-9a-f]{64}$ ]]; then
    die "Invalid WEB_IMAGE_DIGEST '${WEB_IMAGE_DIGEST}' (expected sha256:<64-hex>)."
  fi

  if [[ -n "${WORKER_IMAGE_DIGEST}" && ! "${WORKER_IMAGE_DIGEST}" =~ ^sha256:[0-9a-f]{64}$ ]]; then
    die "Invalid WORKER_IMAGE_DIGEST '${WORKER_IMAGE_DIGEST}' (expected sha256:<64-hex>)."
  fi

  if [[ "${DEPLOY_ENABLE_WORKER}" != "false" && "${DEPLOY_ENABLE_WORKER}" != "true" ]]; then
    die "Invalid DEPLOY_ENABLE_WORKER '${DEPLOY_ENABLE_WORKER}' (expected 'false' or 'true')."
  fi

  if [[ "${DEPLOY_ENABLE_GITEA_AUTOGRADE}" != "false" && "${DEPLOY_ENABLE_GITEA_AUTOGRADE}" != "true" ]]; then
    die "Invalid DEPLOY_ENABLE_GITEA_AUTOGRADE '${DEPLOY_ENABLE_GITEA_AUTOGRADE}' (expected 'false' or 'true')."
  fi
fi

exec 9>"${LOCK_FILE}"
if ! flock -n 9; then
  die "Another Smart LMS deployment or DB restore is currently holding ${LOCK_FILE}. Aborting concurrent operation."
fi

[[ -d "${APP_DIR}" ]] || die "Application directory '${APP_DIR}' does not exist."
[[ -f "${PROD_ENV_FILE}" ]] || die "Production env file '${PROD_ENV_FILE}' does not exist."
[[ -x "${COMPOSE_WRAPPER}" ]] || die "Compose wrapper '${COMPOSE_WRAPPER}' is missing or not executable."

cd "${APP_DIR}"

for infra_ctn in smart_lms_postgres smart_lms_redis smart_lms_minio smart_lms_gitea; do
  ctn_running="$(docker_cmd inspect -f '{{.State.Running}}' "${infra_ctn}" 2>/dev/null || echo 'false')"
  if [[ "${ctn_running}" != "true" ]]; then
    die "Required backing container '${infra_ctn}' is not running. Refusing automated operation."
  fi
done

parse_and_validate_app_database_env
verify_live_app_database_identity

API_RUNNING="$(docker_cmd inspect -f '{{.State.Running}}' smart_lms_api 2>/dev/null || echo 'false')"
API_COMPOSE_PROJECT="$(docker_cmd inspect -f '{{ index .Config.Labels "com.docker.compose.project" }}' smart_lms_api 2>/dev/null || echo '')"
if [[ "${API_RUNNING}" == "true" ]]; then
  if [[ -z "${API_COMPOSE_PROJECT}" || "${API_COMPOSE_PROJECT}" != "${EXPECTED_COMPOSE_PROJECT}" ]]; then
    die "[PREFLIGHT: COMPOSE_PROJECT_MISMATCH] Running smart_lms_api Compose project missing or mismatch (got='${API_COMPOSE_PROJECT}', expected='${EXPECTED_COMPOSE_PROJECT}')."
  fi
fi

if [[ "${RECOVER_ONLY_MODE}" == "true" ]]; then
  [[ -f "${DEPLOY_STATE_FILE}" ]] || die "No persisted deploy state file found at '${DEPLOY_STATE_FILE}' for --recover-interrupted."
  recover_from_persisted_state "cli-recover-interrupted"
  log "Interrupted deployment recovery completed and verified."
  exit 0
fi

# Handle pre-existing interrupted deploy state BEFORE capturing PREV_COMMIT!
if [[ -f "${DEPLOY_STATE_FILE}" ]]; then
  load_persisted_deploy_state
  STARTUP_DIRTY_MIGRATIONS=""
  if ! STARTUP_DIRTY_MIGRATIONS="$(query_dirty_prisma_migrations)"; then
    die "[PREFLIGHT: DB_QUERY_FAILED] Failed querying _prisma_migrations while checking interrupted deploy state."
  fi
  if [[ -n "${STARTUP_DIRTY_MIGRATIONS}" || "${SAVED_MIGRATION_IN_FLIGHT}" == "true" ]]; then
    die "[PREFLIGHT: INTERRUPTED_DEPLOY_STATE] Prior deployment (${SAVED_PREV_COMMIT:0:8} -> ${SAVED_TARGET_COMMIT:0:8}, phase=${SAVED_PHASE}) was interrupted with MIGRATION_IN_FLIGHT=${SAVED_MIGRATION_IN_FLIGHT} or dirty DB migrations. Resolve DB migration state and run 'deploy-ec2.sh --recover-interrupted' before deploying."
  fi
  log "WARNING: Found persisted deploy state (${SAVED_STATE_STATUS}, phase=${SAVED_PHASE}); running verified recovery to ${SAVED_PREV_COMMIT:0:8} BEFORE capturing PREV_COMMIT..."
  recover_from_persisted_state "startup-auto-recovery"
fi

# ------------------------------------------------------------------------------
# 1. Read-Only Pre-Flight Gates (Clean Tree, Disk, Dirty Migrations, Ancestry,
#    Anti-Downgrade & EC2 Migration Safety Gate — ZERO mutations!)
# ------------------------------------------------------------------------------
verify_clean_git_working_tree

PREV_COMMIT="$(git rev-parse HEAD)"
if [[ ! "${PREV_COMMIT}" =~ ^[0-9a-fA-F]{40}$ ]]; then
  die "Unable to resolve valid 40-char PREV_COMMIT from current HEAD in ${APP_DIR}."
fi

mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"

get_free_disk_mb() {
  local target_dir="$1"
  if [[ "${SMARTLMS_TEST_MODE:-0}" == "1" ]] && [[ -n "${SMARTLMS_FAKE_FREE_DISK_MB:-}" ]]; then
    printf '%s\n' "${SMARTLMS_FAKE_FREE_DISK_MB}"
    return 0
  fi
  df -Pm "${target_dir}" | awk 'NR==2 {print $4}'
}

for disk_target in "${APP_DIR}" "${BACKUP_DIR}"; do
  free_mb="$(get_free_disk_mb "${disk_target}")"
  if [[ -z "${free_mb}" ]] || ! [[ "${free_mb}" =~ ^[0-9]+$ ]]; then
    die "Unable to determine free disk space (MB) for '${disk_target}'."
  fi
  if (( free_mb < MIN_FREE_DISK_MB )); then
    die "Insufficient free disk space on '${disk_target}': ${free_mb} MB available (< required ${MIN_FREE_DISK_MB} MB). Aborting before touching HEAD or containers."
  fi
done
log "Disk space pre-check OK (>= ${MIN_FREE_DISK_MB} MB free on APP_DIR & BACKUP_DIR)."

DIRTY_MIGRATIONS=""
if ! DIRTY_MIGRATIONS="$(query_dirty_prisma_migrations)"; then
  die "[PREFLIGHT: DB_QUERY_FAILED] Failed querying _prisma_migrations for unfinished/dirty rows on '${APP_DB_NAME}'."
fi
if [[ -n "${DIRTY_MIGRATIONS}" ]]; then
  DIRTY_LIST="$(printf '%s' "${DIRTY_MIGRATIONS}" | tr '\n' ',' | sed 's/,$//')"
  die "[PREFLIGHT: DIRTY_PRISMA_MIGRATION] Unfinished/failed Prisma migration(s) detected in _prisma_migrations (${DIRTY_LIST}). Resolve via '${COMPOSE_WRAPPER} run --rm --no-deps -e RUN_MIGRATIONS=false api npx prisma migrate resolve --rolled-back <migration_name> --schema=prisma/schema.prisma' (or restore-db-backup.sh) before deploying."
fi
log "Prisma migration pre-flight OK (zero unfinished/dirty migrations in _prisma_migrations)."

resolve_and_validate_web_build_args

log "Fetching origin/main (preserving HEAD=${PREV_COMMIT:0:8}) and verifying target commit ${DEPLOY_COMMIT_SHA:0:8}..."
git fetch --no-tags origin "+refs/heads/main:refs/remotes/origin/main" --prune

if [[ "$(git rev-parse HEAD)" != "${PREV_COMMIT}" ]]; then
  die "Working-tree HEAD mutated unexpectedly during git fetch (expected ${PREV_COMMIT}). Aborting."
fi

if ! git cat-file -e "${DEPLOY_COMMIT_SHA}^{commit}" 2>/dev/null; then
  die "Commit ${DEPLOY_COMMIT_SHA} was not found in repository after fetching origin/main."
fi

if ! git merge-base --is-ancestor "${DEPLOY_COMMIT_SHA}" refs/remotes/origin/main; then
  die "Commit ${DEPLOY_COMMIT_SHA} is NOT an ancestor of origin/main. Only verified main commits may be deployed."
fi

if [[ "${ALLOW_BACKWARD_DEPLOY}" != "true" ]]; then
  if ! git merge-base --is-ancestor "${PREV_COMMIT}" "${DEPLOY_COMMIT_SHA}"; then
    die "[PREFLIGHT: BACKWARD_DEPLOY_BLOCKED] Running HEAD (${PREV_COMMIT:0:8}) is NOT an ancestor of target commit (${DEPLOY_COMMIT_SHA:0:8}). Backward/diverged deployments are blocked unless local ALLOW_BACKWARD_DEPLOY=true."
  fi
fi

# Run target commit's check-migration-safety.sh across PREV_COMMIT..DEPLOY_COMMIT_SHA BEFORE backup or mutations
TMP_MIGRATION_CHECKER="$(mktemp "${TMPDIR:-/tmp}/smartlms-migcheck.XXXXXXXX.sh")"
chmod 700 "${TMP_MIGRATION_CHECKER}"
if ! git show "${DEPLOY_COMMIT_SHA}:docker/aws/check-migration-safety.sh" > "${TMP_MIGRATION_CHECKER}" 2>/dev/null; then
  die "[PREFLIGHT: MIGRATION_GATE_MISSING] Target commit ${DEPLOY_COMMIT_SHA:0:8} is missing docker/aws/check-migration-safety.sh."
fi
if ! bash "${TMP_MIGRATION_CHECKER}" --base "${PREV_COMMIT}" --target "${DEPLOY_COMMIT_SHA}"; then
  die "[PREFLIGHT: UNSAFE_MIGRATION_BLOCKED] Migration backward-compatibility check failed across ${PREV_COMMIT:0:8}..${DEPLOY_COMMIT_SHA:0:8}. Aborting before touching backups, tags, or HEAD."
fi
rm -f "${TMP_MIGRATION_CHECKER}" 2>/dev/null || true
TMP_MIGRATION_CHECKER=""

# ------------------------------------------------------------------------------
# 2. Atomic `.tmp` Compressed PostgreSQL Backup (BEFORE mutating tags or HEAD!)
# ------------------------------------------------------------------------------
rm -f "${BACKUP_DIR}"/.pre-deploy-*.tmp.* 2>/dev/null || true

TIMESTAMP="$(date -u '+%Y%m%dT%H%M%SZ')"
BACKUP_FILE="${BACKUP_DIR}/pre-deploy-${TIMESTAMP}-${DEPLOY_COMMIT_SHA:0:8}.sql.gz"
BACKUP_TMP_FILE="${BACKUP_DIR}/.pre-deploy-${TIMESTAMP}-${DEPLOY_COMMIT_SHA:0:8}.sql.gz.tmp.$$"

log "Creating atomic 0600 compressed PostgreSQL backup for '${APP_DB_NAME}'..."
set +e
"${COMPOSE_WRAPPER}" exec -T postgres pg_dump -U "${APP_DB_USER}" -d "${APP_DB_NAME}" --no-owner --no-acl \
  | gzip -9 > "${BACKUP_TMP_FILE}"
PG_DUMP_PIPESTATUS=("${PIPESTATUS[@]}")
set -e

if [[ "${PG_DUMP_PIPESTATUS[0]:-1}" -ne 0 || "${PG_DUMP_PIPESTATUS[1]:-1}" -ne 0 ]]; then
  rm -f "${BACKUP_TMP_FILE}" 2>/dev/null || true
  BACKUP_TMP_FILE=""
  die "Pre-deploy PostgreSQL pg_dump/gzip pipeline failed (pg_dump=${PG_DUMP_PIPESTATUS[0]:-1}, gzip=${PG_DUMP_PIPESTATUS[1]:-1}). Aborting before any changes."
fi

chmod 600 "${BACKUP_TMP_FILE}"

if ! verify_lms_sql_gz_contents "${BACKUP_TMP_FILE}"; then
  rm -f "${BACKUP_TMP_FILE}" 2>/dev/null || true
  BACKUP_TMP_FILE=""
  die "Pre-deploy PostgreSQL backup failed gzip or Smart LMS table/completeness marker verification (_prisma_migrations, AuditLog, PostgreSQL database dump complete). Aborting."
fi

BACKUP_BYTES="$(wc -c < "${BACKUP_TMP_FILE}" | tr -d ' ')"
if [[ "${BACKUP_BYTES}" -lt 200 ]]; then
  rm -f "${BACKUP_TMP_FILE}" 2>/dev/null || true
  BACKUP_TMP_FILE=""
  die "Pre-deploy PostgreSQL backup appears unexpectedly small (${BACKUP_BYTES} bytes). Aborting."
fi

mv -f "${BACKUP_TMP_FILE}" "${BACKUP_FILE}"
BACKUP_TMP_FILE=""
log "PostgreSQL backup verified & atomically finalized (${BACKUP_BYTES} bytes, mode 0600, 3/3 completeness markers OK): ${BACKUP_FILE}"

if [[ "${BACKUP_KEEP_COUNT}" =~ ^[0-9]+$ ]] && (( BACKUP_KEEP_COUNT >= 1 )); then
  mapfile -t existing_backups < <(ls -1t "${BACKUP_DIR}"/pre-deploy-*.sql.gz 2>/dev/null || true)
  if (( ${#existing_backups[@]} > BACKUP_KEEP_COUNT )); then
    pruned_count=0
    for (( idx = BACKUP_KEEP_COUNT; idx < ${#existing_backups[@]}; idx++ )); do
      rm -f "${existing_backups[$idx]}" || true
      pruned_count=$(( pruned_count + 1 ))
    done
    log "Backup retention policy (keep=${BACKUP_KEEP_COUNT}): pruned ${pruned_count} older pre-deploy backup(s)."
  fi
fi

# ------------------------------------------------------------------------------
# 3. Snapshot Pre-Deploy State, Persist Recovery File, Arm Rollback & Rotate Tags
# ------------------------------------------------------------------------------
TARGET_COMMIT="${DEPLOY_COMMIT_SHA}"
PREV_API_TAG="$(docker_cmd inspect -f '{{.Config.Image}}' smart_lms_api 2>/dev/null || echo '')"
PREV_API_ID="$(docker_cmd inspect -f '{{.Image}}' smart_lms_api 2>/dev/null || echo '')"
PREV_WEB_TAG="$(docker_cmd inspect -f '{{.Config.Image}}' smart_lms_web 2>/dev/null || echo '')"
PREV_WEB_ID="$(docker_cmd inspect -f '{{.Image}}' smart_lms_web 2>/dev/null || echo '')"
PREV_WORKER_WAS_RUNNING="$(docker_cmd inspect -f '{{.State.Running}}' smart_lms_worker 2>/dev/null || echo 'false')"
[[ "${PREV_WORKER_WAS_RUNNING}" == "true" ]] || PREV_WORKER_WAS_RUNNING="false"
PREV_WORKER_TAG="$(normalize_worker_image_tag "$(docker_cmd inspect -f '{{.Config.Image}}' smart_lms_worker 2>/dev/null || echo '')")"
PREV_WORKER_ID="$(docker_cmd inspect -f '{{.Image}}' smart_lms_worker 2>/dev/null || echo '')"
if [[ -z "${PREV_WORKER_ID}" ]]; then
  PREV_WORKER_ID="$(docker_cmd image inspect -f '{{.Id}}' "${PREV_WORKER_TAG}" 2>/dev/null || echo '')"
fi
if [[ -z "${PREV_WORKER_ID}" && "${PREV_WORKER_TAG}" != "${DEFAULT_WORKER_IMAGE_TAG}" ]]; then
  PREV_WORKER_ID="$(docker_cmd image inspect -f '{{.Id}}' "${DEFAULT_WORKER_IMAGE_TAG}" 2>/dev/null || echo '')"
  [[ -n "${PREV_WORKER_ID}" ]] && PREV_WORKER_TAG="${DEFAULT_WORKER_IMAGE_TAG}"
fi
if [[ "${PREV_WORKER_WAS_RUNNING}" == "true" ]]; then
  if ! PREV_WORKER_AUTOGRADE_ENABLED="$(capture_worker_autograde_state)"; then
    die "[PREFLIGHT: WORKER_AUTOGRADE_STATE_UNKNOWN] Running smart_lms_worker did not report boolean autogradeEnabled on :4001/worker/health. Refusing deployment without verified pre-deploy state."
  fi
  log "Captured pre-deploy Worker state: running=true, tag=${PREV_WORKER_TAG}, autogradeEnabled=${PREV_WORKER_AUTOGRADE_ENABLED}."
else
  PREV_WORKER_AUTOGRADE_ENABLED="false"
fi
PREEXISTING_RB_API_ID="$(docker_cmd image inspect -f '{{.Id}}' "${ROLLBACK_API_REF}" 2>/dev/null || echo '')"
PREEXISTING_RB_WEB_ID="$(docker_cmd image inspect -f '{{.Id}}' "${ROLLBACK_WEB_REF}" 2>/dev/null || echo '')"
PREEXISTING_RB_WORKER_ID="$(docker_cmd image inspect -f '{{.Id}}' "${ROLLBACK_WORKER_REF}" 2>/dev/null || echo '')"

rm -rf "${PERSISTED_STAGE_DIR}" 2>/dev/null || true
mkdir -p "${PERSISTED_STAGE_DIR}"
chmod 700 "${PERSISTED_STAGE_DIR}"

HAD_RUNTIME_API_DOCKERFILE=0
PRE_RUNTIME_API_DF_SHA=""
HAD_RUNTIME_WEB_DOCKERFILE=0
PRE_RUNTIME_WEB_DF_SHA=""

if [[ -f "${RUNTIME_CONFIG_DIR}/api.Dockerfile" ]]; then
  HAD_RUNTIME_API_DOCKERFILE=1
  PRE_RUNTIME_API_DF_SHA="$(compute_sha256 "${RUNTIME_CONFIG_DIR}/api.Dockerfile")"
  cp -p "${RUNTIME_CONFIG_DIR}/api.Dockerfile" "${PERSISTED_STAGE_DIR}/api.Dockerfile"
fi
if [[ -f "${RUNTIME_CONFIG_DIR}/web.Dockerfile" ]]; then
  HAD_RUNTIME_WEB_DOCKERFILE=1
  PRE_RUNTIME_WEB_DF_SHA="$(compute_sha256 "${RUNTIME_CONFIG_DIR}/web.Dockerfile")"
  cp -p "${RUNTIME_CONFIG_DIR}/web.Dockerfile" "${PERSISTED_STAGE_DIR}/web.Dockerfile"
fi

STATE_STATUS="IN_PROGRESS"
PHASE="ARMED_PRE_MUTATION"
ROLLBACK_TAGS_MUTATION_STARTED="false"
ROLLBACK_TAGS_ROTATED="false"
QUEUES_PAUSED_BY_DEPLOY="false"
MIGRATION_PHASE_STARTED="false"
MIGRATION_IN_FLIGHT="false"
MIGRATION_APPLIED="false"
CONTAINERS_TOUCHED="false"

write_deploy_state_atomic
ROLLBACK_ARMED=1

log "Recorded & armed pre-deploy state: PREV_COMMIT=${PREV_COMMIT:0:8} -> TARGET=${DEPLOY_COMMIT_SHA:0:8} (strategy=${IMAGE_STRATEGY})"

ROLLBACK_TAGS_MUTATION_STARTED="true"
PHASE="ROTATING_TAGS"
write_deploy_state_atomic

if [[ -n "${PREEXISTING_RB_API_ID}" ]]; then
  docker_cmd tag "${PREEXISTING_RB_API_ID}" "${ROLLBACK_API_N2_REF}"
else
  docker_cmd rmi "${ROLLBACK_API_N2_REF}" >/dev/null 2>&1 || true
fi

if [[ -n "${PREEXISTING_RB_WEB_ID}" ]]; then
  docker_cmd tag "${PREEXISTING_RB_WEB_ID}" "${ROLLBACK_WEB_N2_REF}"
else
  docker_cmd rmi "${ROLLBACK_WEB_N2_REF}" >/dev/null 2>&1 || true
fi

if [[ -n "${PREEXISTING_RB_WORKER_ID}" ]]; then
  docker_cmd tag "${PREEXISTING_RB_WORKER_ID}" "${ROLLBACK_WORKER_N2_REF}"
else
  docker_cmd rmi "${ROLLBACK_WORKER_N2_REF}" >/dev/null 2>&1 || true
fi

if [[ -n "${PREV_API_ID}" ]]; then
  docker_cmd tag "${PREV_API_ID}" "${ROLLBACK_API_REF}"
fi
if [[ -n "${PREV_WEB_ID}" ]]; then
  docker_cmd tag "${PREV_WEB_ID}" "${ROLLBACK_WEB_REF}"
fi
if [[ -n "${PREV_WORKER_ID}" ]]; then
  docker_cmd tag "${PREV_WORKER_ID}" "${ROLLBACK_WORKER_REF}"
fi

ROLLBACK_TAGS_ROTATED="true"
PHASE="TAGS_ROTATED"
write_deploy_state_atomic

# ------------------------------------------------------------------------------
# 4. Checkout Target Commit, Re-Verify Migration Gate, Sync Dockerfiles & Build
# ------------------------------------------------------------------------------
log "Checking out verified commit ${DEPLOY_COMMIT_SHA}..."
git checkout -f "${DEPLOY_COMMIT_SHA}"
PHASE="CHECKED_OUT"
write_deploy_state_atomic

bash "${APP_DIR}/docker/aws/check-migration-safety.sh" --base "${PREV_COMMIT}" --target "${DEPLOY_COMMIT_SHA}"

sync_runtime_dockerfiles_if_configured
PHASE="DOCKERFILES_SYNCED"
write_deploy_state_atomic

run_sequential_ec2_build() {
  local total_steps="2"
  [[ "${DEPLOY_ENABLE_WORKER}" == "true" ]] && total_steps="3"

  log "Mode B (Sequential EC2 Build): Building 'api' image (1/${total_steps})..."
  "${COMPOSE_WRAPPER}" build \
    --build-arg "GIT_COMMIT_SHA=${DEPLOY_COMMIT_SHA}" \
    api

  log "Mode B (Sequential EC2 Build): Building 'web' image (2/${total_steps}) with validated NEXT_PUBLIC_API_URL..."
  "${COMPOSE_WRAPPER}" build \
    --build-arg "GIT_COMMIT_SHA=${DEPLOY_COMMIT_SHA}" \
    --build-arg "NEXT_PUBLIC_API_URL=${RESOLVED_NEXT_PUBLIC_API_URL}" \
    web

  if [[ "${DEPLOY_ENABLE_WORKER}" == "true" ]]; then
    log "Mode B (Sequential EC2 Build): Building 'worker' image (3/${total_steps}, profile=${WORKER_COMPOSE_PROFILE})..."
    COMPOSE_PROFILES="${WORKER_COMPOSE_PROFILE}" "${COMPOSE_WRAPPER}" build \
      --build-arg "GIT_COMMIT_SHA=${DEPLOY_COMMIT_SHA}" \
      worker
  fi
}

try_pull_and_verify_ghcr_images() {
  if [[ -f "${GHCR_TOKEN_FILE}" ]]; then
    if [[ "$(uname -s)" == "Linux" ]] && stat -c '%a' "${GHCR_TOKEN_FILE}" >/dev/null 2>&1; then
      local tok_mode
      tok_mode="$(stat -c '%a' "${GHCR_TOKEN_FILE}")"
      if [[ "${tok_mode}" != "600" && "${tok_mode}" != "400" ]]; then
        log "WARNING: [GHCR_PULL_FALLBACK] ${GHCR_TOKEN_FILE} has insecure mode ${tok_mode} (expected 0600). Skipping GHCR login and falling back to sequential build."
        return 1
      fi
    fi
    if ! docker_cmd login ghcr.io -u "${GHCR_USER}" --password-stdin < "${GHCR_TOKEN_FILE}" >/dev/null 2>&1; then
      log "WARNING: [GHCR_PULL_FALLBACK] GHCR authentication via ${GHCR_TOKEN_FILE} failed. Falling back to sequential build."
      return 1
    fi
  fi

  local repo_lc="${GHCR_REPO,,}"
  local api_ref web_ref
  if [[ -n "${API_IMAGE_DIGEST}" ]]; then
    api_ref="ghcr.io/${repo_lc}/api@${API_IMAGE_DIGEST}"
  elif [[ -n "${GHCR_API_IMAGE}" ]]; then
    api_ref="${GHCR_API_IMAGE}"
  else
    api_ref="ghcr.io/${repo_lc}/api:sha-${DEPLOY_COMMIT_SHA}"
  fi

  if [[ -n "${WEB_IMAGE_DIGEST}" ]]; then
    web_ref="ghcr.io/${repo_lc}/web@${WEB_IMAGE_DIGEST}"
  elif [[ -n "${GHCR_WEB_IMAGE}" ]]; then
    web_ref="${GHCR_WEB_IMAGE}"
  else
    web_ref="ghcr.io/${repo_lc}/web:sha-${DEPLOY_COMMIT_SHA}"
  fi

  local worker_ref=""
  if [[ "${DEPLOY_ENABLE_WORKER}" == "true" ]]; then
    if [[ -n "${WORKER_IMAGE_DIGEST}" ]]; then
      worker_ref="ghcr.io/${repo_lc}/worker@${WORKER_IMAGE_DIGEST}"
    elif [[ -n "${GHCR_WORKER_IMAGE}" ]]; then
      worker_ref="${GHCR_WORKER_IMAGE}"
    else
      worker_ref="ghcr.io/${repo_lc}/worker:sha-${DEPLOY_COMMIT_SHA}"
    fi
  fi

  log "Mode A (GHCR): Pulling '${api_ref}' and '${web_ref}'${worker_ref:+ and '${worker_ref}'}..."
  if ! docker_cmd pull "${api_ref}" || ! docker_cmd pull "${web_ref}"; then
    log "WARNING: [GHCR_PULL_FALLBACK] Unable to pull GHCR images (auth not configured or registry unavailable). Falling back to Mode B sequential build."
    return 1
  fi
  if [[ -n "${worker_ref}" ]] && ! docker_cmd pull "${worker_ref}"; then
    log "WARNING: [GHCR_PULL_FALLBACK] Unable to pull GHCR worker image '${worker_ref}'. Falling back to Mode B sequential build."
    return 1
  fi

  local api_rev web_rev worker_rev web_baked_url
  api_rev="$(docker_cmd image inspect -f '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "${api_ref}" 2>/dev/null || echo '')"
  web_rev="$(docker_cmd image inspect -f '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "${web_ref}" 2>/dev/null || echo '')"
  web_baked_url="$(docker_cmd image inspect -f '{{ index .Config.Labels "com.smartlms.next_public_api_url" }}' "${web_ref}" 2>/dev/null || echo '')"

  if [[ "${api_rev}" != "${DEPLOY_COMMIT_SHA}" || "${web_rev}" != "${DEPLOY_COMMIT_SHA}" ]]; then
    die "GHCR OCI revision label mismatch (expected '${DEPLOY_COMMIT_SHA}', got api='${api_rev}', web='${web_rev}'). Refusing deployment."
  fi

  if [[ -n "${worker_ref}" ]]; then
    worker_rev="$(docker_cmd image inspect -f '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "${worker_ref}" 2>/dev/null || echo '')"
    if [[ "${worker_rev}" != "${DEPLOY_COMMIT_SHA}" ]]; then
      die "GHCR OCI revision label mismatch on worker image (expected '${DEPLOY_COMMIT_SHA}', got worker='${worker_rev}'). Refusing deployment."
    fi
  fi

  if [[ -z "${web_baked_url}" ]] || [[ "${web_baked_url}" =~ ^https?://(localhost|127\.0\.0\.1)([:/]|$) ]]; then
    die "GHCR web image carries invalid/localhost com.smartlms.next_public_api_url='${web_baked_url}'. Refusing deployment."
  fi

  if [[ "${web_baked_url}" != "${RESOLVED_NEXT_PUBLIC_API_URL}" ]]; then
    die "GHCR web image com.smartlms.next_public_api_url ('${web_baked_url}') does not match production.env NEXT_PUBLIC_API_URL ('${RESOLVED_NEXT_PUBLIC_API_URL}'). Refusing deployment."
  fi

  docker_cmd tag "${api_ref}" "${PREV_API_TAG:-smart_lms-api}" || die "Failed tagging GHCR API image '${api_ref}'."
  docker_cmd tag "${web_ref}" "${PREV_WEB_TAG:-smart_lms-web}" || die "Failed tagging GHCR Web image '${web_ref}'."
  if [[ -n "${worker_ref}" ]]; then
    local target_ghcr_worker_tag
    target_ghcr_worker_tag="$(normalize_worker_image_tag "${PREV_WORKER_TAG}")"
    docker_cmd tag "${worker_ref}" "${target_ghcr_worker_tag}" || die "Failed tagging GHCR Worker image '${worker_ref}' -> '${target_ghcr_worker_tag}'."
  fi
  log "Mode A (GHCR): Verified OCI revision + NEXT_PUBLIC_API_URL parity and tagged images."
  return 0
}

EFFECTIVE_IMAGE_STRATEGY="build"
if [[ "${IMAGE_STRATEGY}" == "ghcr" ]]; then
  if try_pull_and_verify_ghcr_images; then
    EFFECTIVE_IMAGE_STRATEGY="ghcr"
  else
    run_sequential_ec2_build
  fi
else
  run_sequential_ec2_build
fi

PHASE="IMAGES_BUILT"
write_deploy_state_atomic

# ------------------------------------------------------------------------------
# 5. Forward-Only Prisma Migration BEFORE Restarting Running `api` & `web`
# ------------------------------------------------------------------------------
PRE_MIGRATIONS_SNAPSHOT=""
if ! PRE_MIGRATIONS_SNAPSHOT="$(query_applied_prisma_migrations)"; then
  die "[MIGRATION: DB_QUERY_FAILED] Failed snapshotting applied _prisma_migrations prior to prisma migrate deploy."
fi

MIGRATION_PHASE_STARTED="true"
MIGRATION_IN_FLIGHT="true"
PHASE="MIGRATION_IN_FLIGHT"
write_deploy_state_atomic

log "Applying Prisma forward migrations (prisma migrate deploy — zero seed, prior to container restart)..."
"${COMPOSE_WRAPPER}" run --rm --no-deps -e RUN_MIGRATIONS=false api \
  npx prisma migrate deploy --schema=prisma/schema.prisma

MIGRATION_IN_FLIGHT="false"
POST_MIGRATIONS_SNAPSHOT=""
if ! POST_MIGRATIONS_SNAPSHOT="$(query_applied_prisma_migrations)"; then
  die "[MIGRATION: DB_QUERY_FAILED] Failed querying applied _prisma_migrations after prisma migrate deploy."
fi

if [[ "${POST_MIGRATIONS_SNAPSHOT}" != "${PRE_MIGRATIONS_SNAPSHOT}" ]]; then
  MIGRATION_APPLIED="true"
  log "Detected newly applied Prisma migration(s) (MIGRATION_APPLIED=true)."
else
  MIGRATION_APPLIED="false"
  log "No new Prisma migrations needed (MIGRATION_APPLIED=false)."
fi

PHASE="MIGRATION_DONE"
write_deploy_state_atomic

# ------------------------------------------------------------------------------
# 6. Rolling Update of `api` and `web` ONLY (True HTTP 200 Verification, `worker` Stopped)
# ------------------------------------------------------------------------------
CONTAINERS_TOUCHED="true"
PHASE="CONTAINERS_UPDATING"
write_deploy_state_atomic

log "Updating 'api' container (--no-deps --no-build, strategy=${EFFECTIVE_IMAGE_STRATEGY})..."
"${COMPOSE_WRAPPER}" up -d --no-deps --no-build api
verify_api_http_200 "API (:4000/api/v1/health)" "${HEALTH_TIMEOUT_SEC}"

log "Updating 'web' container (--no-deps --no-build, strategy=${EFFECTIVE_IMAGE_STRATEGY})..."
"${COMPOSE_WRAPPER}" up -d --no-deps --no-build web
verify_web_http_200 "Web (:3000/api/health + /login)" "${HEALTH_TIMEOUT_SEC}"

if [[ "${DEPLOY_ENABLE_WORKER}" == "true" ]]; then
  if [[ "${PREV_WORKER_WAS_RUNNING}" == "true" ]]; then
    log "Pausing BullMQ queues via official BullMQ API before replacing smart_lms_worker..."
    if run_official_queue_cli "--pause-all"; then
      QUEUES_PAUSED_BY_DEPLOY="true"
      write_deploy_state_atomic
    else
      die "Failed pausing BullMQ queues via official BullMQ API prior to worker rollout."
    fi
  fi
  log "DEPLOY_ENABLE_WORKER=true (ENABLE_GITEA_AUTOGRADE=${DEPLOY_ENABLE_GITEA_AUTOGRADE}): Starting 'worker' container (--force-recreate --no-deps --no-build --pull never, profile=${WORKER_COMPOSE_PROFILE}, project=${EXPECTED_COMPOSE_PROJECT})..."
  ENABLE_GITEA_AUTOGRADE="${DEPLOY_ENABLE_GITEA_AUTOGRADE}" COMPOSE_PROFILES="${WORKER_COMPOSE_PROFILE}" "${COMPOSE_WRAPPER}" up -d --force-recreate --no-deps --no-build --pull never worker
  verify_worker_healthy "Worker (:4001/worker/health)" "${HEALTH_TIMEOUT_SEC}" "${DEPLOY_ENABLE_GITEA_AUTOGRADE}"

  NEW_WORKER_IMG_ID="$(docker_cmd inspect -f '{{.Image}}' smart_lms_worker 2>/dev/null || echo '')"
  CANONICAL_WORKER_TAG="$(normalize_worker_image_tag "${PREV_WORKER_TAG}")"
  EXPECTED_WORKER_TAG_ID="$(docker_cmd image inspect -f '{{.Id}}' "${CANONICAL_WORKER_TAG}" 2>/dev/null || echo '')"
  if [[ -z "${EXPECTED_WORKER_TAG_ID}" || -z "${NEW_WORKER_IMG_ID}" || "${NEW_WORKER_IMG_ID}" != "${EXPECTED_WORKER_TAG_ID}" ]]; then
    die "Worker image ID verification failed after rollout (running='${NEW_WORKER_IMG_ID}', expected '${CANONICAL_WORKER_TAG}' ID='${EXPECTED_WORKER_TAG_ID}')."
  fi

  if [[ "${DEPLOY_ENABLE_GITEA_AUTOGRADE}" == "true" ]]; then
    run_official_queue_cli "--resume-all" || die "Failed resuming BullMQ queues after worker rollout."
  else
    run_official_queue_cli "--resume-business" || die "Failed resuming 4 business BullMQ queues after worker rollout."
    "${COMPOSE_WRAPPER}" exec -T api node dist/queues/inspect-queues.cli.js --pause --queue gitea-autograde \
      || die "Failed ensuring gitea-autograde queue stays paused when DEPLOY_ENABLE_GITEA_AUTOGRADE=false."
  fi
else
  WORKER_RUNNING="$(docker_cmd inspect -f '{{.State.Running}}' smart_lms_worker 2>/dev/null || echo 'false')"
  if [[ "${WORKER_RUNNING}" == "true" ]]; then
    log "Pausing BullMQ queues via official BullMQ API before stopping smart_lms_worker..."
    if run_official_queue_cli "--pause-all" >/dev/null 2>&1; then
      QUEUES_PAUSED_BY_DEPLOY="true"
      write_deploy_state_atomic
    fi
    log "Stopping smart_lms_worker because DEPLOY_ENABLE_WORKER=false..."
    COMPOSE_PROFILES="${WORKER_COMPOSE_PROFILE}" "${COMPOSE_WRAPPER}" stop worker >/dev/null 2>&1 || docker_cmd stop smart_lms_worker >/dev/null 2>&1 || true
  fi
  WORKER_STILL_RUNNING="$(docker_cmd inspect -f '{{.State.Running}}' smart_lms_worker 2>/dev/null || echo 'false')"
  if [[ "${WORKER_STILL_RUNNING}" == "true" ]]; then
    die "smart_lms_worker is still running despite DEPLOY_ENABLE_WORKER=false."
  fi
  log "Verified BullMQ 'worker' remains stopped (DEPLOY_ENABLE_WORKER=false)."
fi

# ------------------------------------------------------------------------------
# 7. Disarm Rollback, Remove Persisted State, Finalize `:previous`/`:n-2` & Prune
# ------------------------------------------------------------------------------
DEPLOY_COMPLETED="true"
ROLLBACK_ARMED=0
rm -f "${DEPLOY_STATE_FILE}" 2>/dev/null || true
rm -rf "${PERSISTED_STAGE_DIR}" 2>/dev/null || true

NEW_API_ID="$(docker_cmd inspect -f '{{.Image}}' smart_lms_api 2>/dev/null || echo '')"
NEW_WEB_ID="$(docker_cmd inspect -f '{{.Image}}' smart_lms_web 2>/dev/null || echo '')"
NEW_WORKER_ID="$(docker_cmd inspect -f '{{.Image}}' smart_lms_worker 2>/dev/null || echo '')"

if [[ -n "${NEW_API_ID}" && "${NEW_API_ID}" == "${PREV_API_ID}" && -n "${PREEXISTING_RB_API_ID}" ]]; then
  log "Idempotent API image detected (NEW_API_ID == PREV_API_ID); restoring prior :n-2 rollback image into ${ROLLBACK_API_REF}."
  docker_cmd tag "${ROLLBACK_API_N2_REF}" "${ROLLBACK_API_REF}" >/dev/null 2>&1 || true
fi
if [[ -n "${NEW_WEB_ID}" && "${NEW_WEB_ID}" == "${PREV_WEB_ID}" && -n "${PREEXISTING_RB_WEB_ID}" ]]; then
  log "Idempotent Web image detected (NEW_WEB_ID == PREV_WEB_ID); restoring prior :n-2 rollback image into ${ROLLBACK_WEB_REF}."
  docker_cmd tag "${ROLLBACK_WEB_N2_REF}" "${ROLLBACK_WEB_REF}" >/dev/null 2>&1 || true
fi
if [[ -n "${NEW_WORKER_ID}" && "${NEW_WORKER_ID}" == "${PREV_WORKER_ID}" && -n "${PREEXISTING_RB_WORKER_ID}" ]]; then
  log "Idempotent Worker image detected (NEW_WORKER_ID == PREV_WORKER_ID); restoring prior :n-2 rollback image into ${ROLLBACK_WORKER_REF}."
  docker_cmd tag "${ROLLBACK_WORKER_N2_REF}" "${ROLLBACK_WORKER_REF}" >/dev/null 2>&1 || true
fi

log "Pruning dangling untagged Docker layers (preserving ${ROLLBACK_API_REF}, ${ROLLBACK_WEB_REF}, ${ROLLBACK_WORKER_REF} & all volumes)..."
docker_cmd rmi "${ROLLBACK_API_N2_REF}" >/dev/null 2>&1 || true
docker_cmd rmi "${ROLLBACK_WEB_N2_REF}" >/dev/null 2>&1 || true
docker_cmd rmi "${ROLLBACK_WORKER_N2_REF}" >/dev/null 2>&1 || true
docker_cmd image prune -f >/dev/null 2>&1 || true

log "Deployment of ${DEPLOY_COMMIT_SHA:0:8} succeeded (EFFECTIVE_IMAGE_STRATEGY=${EFFECTIVE_IMAGE_STRATEGY}, MIGRATION_APPLIED=${MIGRATION_APPLIED})!"
"${COMPOSE_WRAPPER}" ps
log "Pre-deploy 0600 PostgreSQL backup archived at: ${BACKUP_FILE}"
