#!/usr/bin/env bash
# ==============================================================================
# Smart LMS — Automated EC2 Deployment, Rollback, Migration & SSM Suite (14 Cases)
# ==============================================================================
#   Case 1 : Happy-path sequential deploy + atomic 3-marker backup + zero canary leak
#   Case 2 : Healthcheck HTTP 502 failure -> verified rollback of HEAD, Dockerfiles,
#            active & `:previous` tags, running container image IDs, and HTTP 200
#   Case 3 : Low disk space (< MIN_FREE_DISK_MB) -> clean pre-flight abort
#   Case 4 : Failed `prisma migrate deploy` -> restores HEAD, Dockerfiles & `:previous`
#            WITHOUT restarting live api/web containers
#   Case 5 : SSM Document JSON schema/regex check & base migration gate
#   Case 6 : SSM Document pre-extraction `origin/main` ancestry gate (`[SSM-FATAL]`)
#   Case 7 : NOT NULL / immutability migration rules & dirty `_prisma_migrations` gate
#   Case 8 : `die()` inside shell function + `SIGTERM` mid-deploy + `SIGKILL`
#            persisted interrupted-deploy recovery (`--recover-interrupted` & startup)
#   Case 9 : Fail-closed `psql` errors in `query_dirty_prisma_migrations` &
#            `query_applied_prisma_migrations` (zero `|| true`)
#   Case 10: `check-migration-safety.sh` fail-closed (`--base`, `--file`, unclosed `/*`),
#            `git mv` rename detection, block-comment + optional-`COLUMN` DDL rules,
#            and EC2 runtime gate across `PREV_COMMIT..DEPLOY_COMMIT_SHA`
#   Case 11: Pre-arm `pg_dump` failure leaves `:previous` tags untouched; injected
#            rollback verification failure logs `[CRITICAL: ROLLBACK_VERIFICATION_FAILED]`,
#            never logs `[ROLLBACK_VERIFIED_OK]`, and retains `ROLLBACK_INCOMPLETE`
#   Case 12: Mid-stream `pg_dump` failure leaves ZERO partial `pre-deploy-*.sql.gz`
#            files; wrong DB (`gitea_db`, mismatch, missing LMS tables) fails closed
#            in both `deploy-ec2.sh` and `restore-db-backup.sh`
#   Case 13: Dirty tracked working tree & backward commit downgrade (`V2 -> V1`)
#            blocked fail-closed in both `ssm-deploy-document.json` and `deploy-ec2.sh`
#   Case 14: Programmatic audit of `ssm-deploy-document.json` & `ci-cd.yml` timeout
#            hierarchy (`180 < 2400 < 2550 < 3000`), `AWS_MAX_ATTEMPTS=1`, and
#            pre-dispatch `aws ssm list-commands` active-command guard
# ==============================================================================
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
DEPLOY_SCRIPT="${REPO_ROOT}/docker/aws/deploy-ec2.sh"
RESTORE_SCRIPT="${REPO_ROOT}/docker/aws/restore-db-backup.sh"
MIGRATION_CHECK_SCRIPT="${REPO_ROOT}/docker/aws/check-migration-safety.sh"
SSM_DOC_JSON="${REPO_ROOT}/docker/aws/ssm-deploy-document.json"
WORKFLOW_YML="${REPO_ROOT}/.github/workflows/ci-cd.yml"

to_node_path() {
  if command -v cygpath >/dev/null 2>&1; then
    cygpath -w "$1"
  else
    printf '%s' "$1"
  fi
}

assert_eq() {
  local expected="$1"
  local actual="$2"
  local msg="$3"
  if [[ "${expected}" != "${actual}" ]]; then
    printf '[TEST FAIL] %s\n  expected: %s\n  actual  : %s\n' "${msg}" "${expected}" "${actual}" >&2
    exit 1
  fi
}

assert_contains() {
  local haystack_file="$1"
  local needle="$2"
  local msg="$3"
  if ! grep -Fq -- "${needle}" "${haystack_file}"; then
    printf '[TEST FAIL] %s (missing "%s" in %s)\n' "${msg}" "${needle}" "${haystack_file}" >&2
    cat "${haystack_file}" >&2 || true
    exit 1
  fi
}

assert_not_contains() {
  local haystack_file="$1"
  local needle="$2"
  local msg="$3"
  if grep -Fq -- "${needle}" "${haystack_file}"; then
    printf '[TEST FAIL] %s (unexpected "%s" found in %s)\n' "${msg}" "${needle}" "${haystack_file}" >&2
    cat "${haystack_file}" >&2 || true
    exit 1
  fi
}

SUITES_TMP="$(mktemp -d "${TMPDIR:-/tmp}/smartlms-deploy-tests.XXXXXXXX")"
SERVER_PIDS=()

cleanup_all() {
  local pid
  for pid in "${SERVER_PIDS[@]:-}"; do
    if [[ -n "${pid}" ]]; then
      kill "${pid}" >/dev/null 2>&1 || true
      wait "${pid}" >/dev/null 2>&1 || true
    fi
  done
  rm -rf "${SUITES_TMP}" >/dev/null 2>&1 || true
}
trap cleanup_all EXIT

extract_ssm_ubuntu_script() {
  local out_script="$1"
  node - "$(to_node_path "${SSM_DOC_JSON}")" "$(to_node_path "${out_script}")" <<'EOF'
const fs = require('node:fs');
const assert = require('node:assert/strict');
const doc = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const lines = doc.mainSteps[0].inputs.runCommand;
const startIdx = lines.findIndex((l) => l.includes('exec runuser -u ubuntu --'));
assert.ok(startIdx >= 0, 'runuser line not found');
const innerLines = lines.slice(startIdx + 1, lines.length - 1);
fs.writeFileSync(process.argv[3], '#!/usr/bin/env bash\n' + innerLines.join('\n') + '\n', 'utf8');
EOF
  chmod +x "${out_script}"
}

create_case_fixture() {
  local case_name="$1"
  local fx="${SUITES_TMP}/${case_name}"
  mkdir -p "${fx}/bin" "${fx}/poison-bin" "${fx}/config" "${fx}/backups" "${fx}/state"

  cat > "${fx}/poison-bin/docker" <<EOF
#!/usr/bin/env bash
echo "BARE_DOCKER_BYPASS:\$*" >> "${fx}/state/bare_docker.log"
echo "FATAL: bare docker called without sudo -n docker wrapper!" >&2
exit 99
EOF
  chmod +x "${fx}/poison-bin/docker"

  if ! command -v flock >/dev/null 2>&1; then
    cat > "${fx}/poison-bin/flock" <<'EOF'
#!/usr/bin/env bash
exit 0
EOF
    chmod +x "${fx}/poison-bin/flock"
  fi

  cat > "${fx}/state/images.db" <<'EOF'
smart_lms-api=sha256:1111111111111111111111111111111111111111111111111111111111111111
smart_lms-web=sha256:2222222222222222222222222222222222222222222222222222222222222222
smartlms-rollback/api:previous=sha256:0000111100001111000011110000111100001111000011110000111100001111
smartlms-rollback/web:previous=sha256:0000222200002222000022220000222200002222000022220000222200002222
EOF
  echo "sha256:1111111111111111111111111111111111111111111111111111111111111111" > "${fx}/state/running_api_id"
  echo "sha256:2222222222222222222222222222222222222222222222222222222222222222" > "${fx}/state/running_web_id"
  echo "" > "${fx}/state/running_worker_id"
  echo "false" > "${fx}/state/worker_running"
  echo '{"status":"ok","autogradeEnabled":false}' > "${fx}/state/worker_health_body"
  echo "200" > "${fx}/state/api_http_code"
  echo "200" > "${fx}/state/web_http_code"
  echo "smart_lms:4" > "${fx}/state/db_fingerprint"
  echo "20260101000000_init" > "${fx}/state/migrations.db"
  : > "${fx}/state/dirty_migrations.db"
  : > "${fx}/state/docker_calls.log"
  : > "${fx}/state/compose_calls.log"

  cat > "${fx}/bin/mock-sudo-docker.sh" <<EOF
#!/usr/bin/env bash
set -euo pipefail
exec 9>&- 2>/dev/null || true
echo "sudo-n-docker \$*" >> "${fx}/state/docker_calls.log"

lookup_img() {
  local key="\$1"
  grep -F "\${key}=" "${fx}/state/images.db" 2>/dev/null | tail -n 1 | cut -d '=' -f 2- || true
}

set_img() {
  local key="\$1"
  local val="\$2"
  grep -Fv "\${key}=" "${fx}/state/images.db" > "${fx}/state/images.db.tmp" 2>/dev/null || true
  mv -f "${fx}/state/images.db.tmp" "${fx}/state/images.db"
  printf '%s=%s\n' "\${key}" "\${val}" >> "${fx}/state/images.db"
}

subcmd="\${1:-}"
shift || true

case "\${subcmd}" in
  inspect)
    fmt=""
    if [[ "\${1:-}" == "-f" ]]; then
      fmt="\$2"
      shift 2
    fi
    target="\${1:-}"
    case "\${fmt}" in
      "{{.State.Running}}")
        case "\${target}" in
          smart_lms_postgres|smart_lms_redis|smart_lms_minio|smart_lms_gitea) echo "true" ;;
          smart_lms_worker) cat "${fx}/state/worker_running" ;;
          *) echo "true" ;;
        esac
        ;;
      "{{.State.Status}}")
        case "\${target}" in
          smart_lms_worker)
            if [[ "\$(cat "${fx}/state/worker_running")" == "true" ]]; then echo "running"; else echo "exited"; fi
            ;;
          *) echo "running" ;;
        esac
        ;;
      "{{.Config.Image}}")
        case "\${target}" in
          smart_lms_api) echo "smart_lms-api" ;;
          smart_lms_web) echo "smart_lms-web" ;;
          smart_lms_worker)
            if [[ -s "${fx}/state/running_worker_id" ]]; then echo "smartlms-worker"; else echo ""; fi
            ;;
          *) echo "" ;;
        esac
        ;;
      "{{.Image}}")
        case "\${target}" in
          smart_lms_api) cat "${fx}/state/running_api_id" ;;
          smart_lms_web) cat "${fx}/state/running_web_id" ;;
          smart_lms_worker) cat "${fx}/state/running_worker_id" ;;
          *) echo "" ;;
        esac
        ;;
      *'com.docker.compose.project'*)
        case "\${target}" in
          smart_lms_api) echo "\${MOCK_API_COMPOSE_PROJECT-smartlms}" ;;
          smart_lms_worker) echo "\${MOCK_WORKER_COMPOSE_PROJECT-smartlms}" ;;
          *) echo "smartlms" ;;
        esac
        ;;
    esac
    ;;
  exec)
    if [[ "\$*" == *"smart_lms_worker"* && "\$*" == *"4001/worker/health"* ]]; then
      cat "${fx}/state/worker_health_body"
      exit 0
    fi
    exit 0
    ;;
  stop)
    if [[ "\${1:-}" == "smart_lms_worker" ]]; then
      echo "false" > "${fx}/state/worker_running"
    fi
    exit 0
    ;;
  pull)
    ref="\$1"
    if [[ "\${SIMULATE_GHCR_PULL_OK:-0}" == "1" ]]; then
      set_img "\${ref}" "sha256:cccc999999999999999999999999999999999999999999999999999999999999"
      exit 0
    fi
    exit 1
    ;;
  tag)
    src="\$1"
    dst="\$2"
    if [[ "\${FAIL_TAG_WEB_PREVIOUS:-0}" == "1" && "\${dst}" == "smartlms-rollback/web:previous" && "\${src}" == "sha256:2222222222222222222222222222222222222222222222222222222222222222" ]]; then
      echo "simulated docker tag failure rotating web:previous" >&2
      exit 1
    fi
    if [[ "\${FAIL_RESTORE_API_PREVIOUS:-0}" == "1" && "\${dst}" == "smartlms-rollback/api:previous" && "\${src}" == "sha256:0000111100001111000011110000111100001111000011110000111100001111" ]]; then
      echo "simulated docker tag failure restoring api:previous during rollback" >&2
      exit 1
    fi
    if [[ "\${src}" =~ ^sha256: ]]; then
      resolved="\${src}"
    else
      resolved="\$(lookup_img "\${src}")"
      [[ -z "\${resolved}" ]] && resolved="\${src}"
    fi
    set_img "\${dst}" "\${resolved}"
    ;;
  rmi)
    tag_to_rm="\$1"
    grep -Fv "\${tag_to_rm}=" "${fx}/state/images.db" > "${fx}/state/images.db.tmp" 2>/dev/null || true
    mv -f "${fx}/state/images.db.tmp" "${fx}/state/images.db"
    ;;
  image)
    img_sub="\${1:-}"
    shift || true
    if [[ "\${img_sub}" == "prune" ]]; then
      exit 0
    elif [[ "\${img_sub}" == "inspect" ]]; then
      if [[ "\${1:-}" == "-f" ]]; then
        fmt="\$2"
        target="\${3:-}"
        if [[ "\${fmt}" == *"org.opencontainers.image.revision"* ]]; then
          echo "\${MOCK_GHCR_REVISION_LABEL:-wrong_revision_sha}"
          exit 0
        fi
        if [[ "\${fmt}" == *"com.smartlms.next_public_api_url"* ]]; then
          echo "\${MOCK_GHCR_URL_LABEL:-https://smart-lms.app/api/v1}"
          exit 0
        fi
        val="\$(lookup_img "\${target}")"
        if [[ -z "\${val}" ]]; then
          exit 1
        fi
        if [[ "\${fmt}" == "{{.Id}}" ]]; then
          echo "\${val}"
          exit 0
        fi
      fi
    fi
    ;;
  *)
    exit 0
    ;;
esac
EOF
  chmod +x "${fx}/bin/mock-sudo-docker.sh"

  cat > "${fx}/config/compose.sh" <<EOF
#!/usr/bin/env bash
set -euo pipefail
exec 9>&- 2>/dev/null || true
echo "compose \$*" >> "${fx}/state/compose_calls.log"

set_img() {
  local key="\$1"
  local val="\$2"
  grep -Fv "\${key}=" "${fx}/state/images.db" > "${fx}/state/images.db.tmp" 2>/dev/null || true
  mv -f "${fx}/state/images.db.tmp" "${fx}/state/images.db"
  printf '%s=%s\n' "\${key}" "\${val}" >> "${fx}/state/images.db"
}

lookup_img() {
  local key="\$1"
  grep -F "\${key}=" "${fx}/state/images.db" 2>/dev/null | tail -n 1 | cut -d '=' -f 2- || true
}

cmd="\${1:-}"
shift || true

case "\${cmd}" in
  exec)
    full_args="\$*"
    if [[ "\${full_args}" == *"pg_dump"* ]]; then
      if [[ "\${SIMULATE_PG_DUMP_FAIL_PRE:-0}" == "1" ]]; then
        echo "pg_dump: error: connection to database failed" >&2
        exit 1
      fi
      printf -- '-- Smart LMS PostgreSQL database dump\n'
      printf -- 'CREATE TABLE public."_prisma_migrations" (id character varying(36) NOT NULL, migration_name character varying(255) NOT NULL);\n'
      printf -- 'CREATE TABLE public."User" (id uuid PRIMARY KEY, email text NOT NULL);\n'
      printf -- 'CREATE TABLE public."AuditLog" (id uuid PRIMARY KEY, action text NOT NULL);\n'
      printf -- 'CREATE TABLE public."CourseEnrollment" (id uuid PRIMARY KEY);\n'
      if [[ "\${SIMULATE_PG_DUMP_FAIL_MIDSTREAM:-0}" == "1" ]]; then
        echo "pg_dump: error: server closed the connection unexpectedly mid-stream" >&2
        exit 1
      fi
      printf -- '-- Padding to exceed 200-byte compressed safety threshold: %0300d\n' 1
      for n in 1 2 3 4 5 6 7 8; do
        printf -- 'INSERT INTO public."User" VALUES ('\''22222222-2222-4222-8222-22222222222%d'\'', '\''user%d-%s@lms.edu'\'');\n' "\${n}" "\${n}" "\$(date +%s%N 2>/dev/null || echo 123456)"
      done
      printf -- '-- PostgreSQL database dump complete\n'
    elif [[ "\${full_args}" == *"information_schema.tables"* ]]; then
      if [[ "\${SIMULATE_DB_FINGERPRINT_ERROR:-0}" == "1" ]]; then
        echo "psql: error: connection to server refused" >&2
        exit 2
      fi
      cat "${fx}/state/db_fingerprint"
    elif [[ "\${full_args}" == *"finished_at IS NULL"* ]]; then
      if [[ "\${SIMULATE_DIRTY_QUERY_PSQL_ERROR:-0}" == "1" ]]; then
        echo "psql: error: FATAL: database error querying _prisma_migrations" >&2
        exit 2
      fi
      cat "${fx}/state/dirty_migrations.db"
    elif [[ "\${full_args}" == *"finished_at IS NOT NULL"* ]]; then
      if [[ "\${SIMULATE_APPLIED_QUERY_PSQL_ERROR:-0}" == "1" ]]; then
        echo "psql: error: FATAL: lost connection querying applied _prisma_migrations" >&2
        exit 2
      fi
      cat "${fx}/state/migrations.db"
    elif [[ "\${full_args}" == *"pg_terminate_backend"* || "\${full_args}" == *"DROP SCHEMA IF EXISTS public"* ]]; then
      exit 0
    elif [[ "\${full_args}" == *"psql -v ON_ERROR_STOP=1"* ]]; then
      cat >/dev/null || true
      exit 0
    fi
    ;;
  build)
    last_arg="\${!#}"
    if [[ "\${last_arg}" == "api" ]]; then
      if [[ "\${SIMULATE_SIGKILL_ON_BUILD:-0}" == "1" ]]; then
        kill -9 "\${PPID}" "\$\$"
      fi
      if [[ "\${SIMULATE_SIGTERM_ON_BUILD:-0}" == "1" ]]; then
        kill -TERM "\${PPID}"
        sleep 1
        exit 143
      fi
      set_img "smart_lms-api" "sha256:aaaa999999999999999999999999999999999999999999999999999999999999"
    elif [[ "\${last_arg}" == "web" ]]; then
      if [[ "\$*" != *"NEXT_PUBLIC_API_URL=https://smart-lms.app/api/v1"* ]]; then
        echo "Missing validated NEXT_PUBLIC_API_URL build-arg on web build!" >&2
        exit 1
      fi
      set_img "smart_lms-web" "sha256:bbbb999999999999999999999999999999999999999999999999999999999999"
    elif [[ "\${last_arg}" == "worker" ]]; then
      echo "worker_build_profile=\${COMPOSE_PROFILES:-}" >> "${fx}/state/compose_calls.log"
      set_img "smartlms-worker" "sha256:dddd999999999999999999999999999999999999999999999999999999999999"
    fi
    ;;
  run)
    if [[ "\$*" == *"prisma migrate deploy"* ]]; then
      if [[ "\${SIMULATE_MIGRATE_FAIL:-0}" == "1" ]]; then
        echo "Error: P3018 A migration failed to apply." >&2
        exit 1
      fi
      if [[ "\${SIMULATE_NEW_MIGRATION:-0}" == "1" ]]; then
        echo "20261218010000_add_audit_index" >> "${fx}/state/migrations.db"
      fi
    fi
    ;;
  up)
    last_arg="\${!#}"
    if [[ "\${last_arg}" == "api" ]]; then
      cur_api="\$(lookup_img "smart_lms-api")"
      if [[ "\${SIMULATE_BROKEN_ROLLBACK_IMAGE_ID:-0}" == "1" && "\${cur_api}" == "sha256:1111111111111111111111111111111111111111111111111111111111111111" ]]; then
        echo "sha256:deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef" > "${fx}/state/running_api_id"
      else
        echo "\${cur_api}" > "${fx}/state/running_api_id"
      fi
      if [[ "\${FAIL_NEW_API_HEALTH:-0}" == "1" && "\${cur_api}" == "sha256:aaaa999999999999999999999999999999999999999999999999999999999999" ]]; then
        echo "502" > "${fx}/state/api_http_code"
      elif [[ "\${FAIL_ROLLBACK_API_HEALTH:-0}" == "1" ]]; then
        echo "503" > "${fx}/state/api_http_code"
      else
        echo "200" > "${fx}/state/api_http_code"
      fi
    elif [[ "\${last_arg}" == "web" ]]; then
      cur_web="\$(lookup_img "smart_lms-web")"
      echo "\${cur_web}" > "${fx}/state/running_web_id"
      if [[ "\${FAIL_NEW_WEB_HEALTH:-0}" == "1" && "\${cur_web}" == "sha256:bbbb999999999999999999999999999999999999999999999999999999999999" ]]; then
        echo "500" > "${fx}/state/web_http_code"
      else
        echo "200" > "${fx}/state/web_http_code"
      fi
    elif [[ "\${last_arg}" == "worker" ]]; then
      echo "worker_up_profile=\${COMPOSE_PROFILES:-}" >> "${fx}/state/compose_calls.log"
      echo "worker_up_autograde=\${ENABLE_GITEA_AUTOGRADE:-}" >> "${fx}/state/compose_calls.log"
      echo "worker_up_args=\$*" >> "${fx}/state/compose_calls.log"
      cur_worker="\$(lookup_img "smartlms-worker")"
      # Simulate real Docker Compose behavior: only guarantee container image swap when --force-recreate is passed
      if [[ "\$*" == *"--force-recreate"* ]]; then
        echo "\${cur_worker}" > "${fx}/state/running_worker_id"
      fi
      echo "true" > "${fx}/state/worker_running"
      if [[ "\${FAIL_NEW_WORKER_HEALTH:-0}" == "1" && "\${cur_worker}" == "sha256:dddd999999999999999999999999999999999999999999999999999999999999" ]]; then
        echo '{"status":"degraded"}' > "${fx}/state/worker_health_body"
      elif [[ "\${SIMULATE_MISSING_AUTOGRADE_FIELD:-0}" == "1" && "\${cur_worker}" == "sha256:dddd999999999999999999999999999999999999999999999999999999999999" ]]; then
        echo '{"status":"ok"}' > "${fx}/state/worker_health_body"
      else
        echo "{\"status\":\"ok\",\"autogradeEnabled\":\${ENABLE_GITEA_AUTOGRADE:-false}}" > "${fx}/state/worker_health_body"
      fi
    fi
    ;;
  stop)
    if [[ "\${!#}" == "worker" ]]; then
      echo "false" > "${fx}/state/worker_running"
    fi
    exit 0
    ;;
  ps)
    echo "NAME              STATUS"
    echo "smart_lms_api     Up (healthy)"
    echo "smart_lms_web     Up (healthy)"
    ;;
esac
EOF
  chmod 700 "${fx}/config/compose.sh"

  # Runtime-generated non-secret canary values to verify production.env values never leak
  local mock_canary_val
  mock_canary_val="canary_$(date +%s)_$$_${case_name}"
  echo "${mock_canary_val}" > "${fx}/state/canary_val"

  cat > "${fx}/config/production.env" <<EOF
NODE_ENV=production
DATABASE_URL=postgresql://lms_user@127.0.0.1:5432/smart_lms?schema=public
POSTGRES_DB=smart_lms
POSTGRES_USER=lms_user
NEXT_PUBLIC_API_URL=https://smart-lms.app/api/v1
RUNTIME_ENV_CANARY=${mock_canary_val}
EOF
  chmod 600 "${fx}/config/production.env"

  echo "services: {}" > "${fx}/config/compose.runtime.yml"
  echo "# PRE_DEPLOY_RUNTIME_API_DOCKERFILE_V1" > "${fx}/config/api.Dockerfile"
  echo "# PRE_DEPLOY_RUNTIME_WEB_DOCKERFILE_V1" > "${fx}/config/web.Dockerfile"
  chmod 600 "${fx}/config/api.Dockerfile" "${fx}/config/web.Dockerfile"

  git init --bare -q "${fx}/origin.git"
  git -C "${fx}/origin.git" symbolic-ref HEAD refs/heads/main
  git init -q "${fx}/seed-repo"
  (
    cd "${fx}/seed-repo"
    git config core.autocrlf false
    git config user.email "ci@smart-lms.app"
    git config user.name "Smart LMS CI"
    git checkout -q -b main
    mkdir -p docker/aws apps/api/prisma/migrations/20260101000000_init
    echo 'CREATE TABLE "User" ("id" TEXT PRIMARY KEY);' > apps/api/prisma/migrations/20260101000000_init/migration.sql
    echo "# REPO_API_DOCKERFILE_V1" > docker/api.Dockerfile
    echo "# REPO_WEB_DOCKERFILE_V1" > docker/web.Dockerfile
    cp "${DEPLOY_SCRIPT}" docker/aws/deploy-ec2.sh
    cp "${RESTORE_SCRIPT}" docker/aws/restore-db-backup.sh
    cp "${MIGRATION_CHECK_SCRIPT}" docker/aws/check-migration-safety.sh
    git add .
    git commit -q -m "release v1 (prev)"
    git rev-parse HEAD > "${fx}/state/prev_commit"

    echo "# REPO_API_DOCKERFILE_V2_NODE22" > docker/api.Dockerfile
    echo "# REPO_WEB_DOCKERFILE_V2_NODE22" > docker/web.Dockerfile
    echo "v2" > release.txt
    git add .
    git commit -q -m "release v2 (target)"
    git rev-parse HEAD > "${fx}/state/new_commit"

    git remote add origin "${fx}/origin.git"
    git push -q -u origin main
  )

  git -c core.autocrlf=false clone -q -b main "${fx}/origin.git" "${fx}/app"
  (
    cd "${fx}/app"
    git config core.autocrlf false
    git checkout -q "$(cat "${fx}/state/prev_commit")"
  )

  cat > "${fx}/mock-server.js" <<'EOF'
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const stateDir = process.argv[2];
const portFile = path.join(stateDir, 'http_port');

const server = http.createServer((req, res) => {
  if (req.url === '/api/v1/health') {
    const code = Number(fs.readFileSync(path.join(stateDir, 'api_http_code'), 'utf8').trim()) || 500;
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: code === 200 ? 'ok' : 'error' }));
    return;
  }
  if (req.url === '/api/health' || req.url === '/login') {
    const code = Number(fs.readFileSync(path.join(stateDir, 'web_http_code'), 'utf8').trim()) || 500;
    res.writeHead(code, { 'Content-Type': 'text/plain' });
    res.end(code === 200 ? 'OK' : 'WEB_ERROR');
    return;
  }
  res.writeHead(404);
  res.end('Not Found');
});

server.listen(0, '127.0.0.1', () => {
  const addr = server.address();
  fs.writeFileSync(portFile, String(addr.port), 'utf8');
});
EOF

  node "$(to_node_path "${fx}/mock-server.js")" "$(to_node_path "${fx}/state")" &
  SERVER_PIDS+=("$!")

  for _ in $(seq 1 50); do
    [[ -s "${fx}/state/http_port" ]] && break
    sleep 0.1
  done
  [[ -s "${fx}/state/http_port" ]] || { echo "Mock HTTP server failed to bind" >&2; exit 1; }
}

run_deploy_in_fixture() {
  local fx="$1"
  local target_arg="$2"
  shift 2
  local port
  port="$(cat "${fx}/state/http_port")"

  env \
    PATH="${fx}/poison-bin:${PATH}" \
    SMARTLMS_TEST_MODE="1" \
    SMARTLMS_DOCKER_CMD="${fx}/bin/mock-sudo-docker.sh" \
    AWS_APP_DIR="${fx}/app" \
    PROD_ENV_FILE="${fx}/config/production.env" \
    RUNTIME_CONFIG_DIR="${fx}/config" \
    COMPOSE_WRAPPER="${fx}/config/compose.sh" \
    BACKUP_DIR="${fx}/backups" \
    DEPLOY_LOCK_FILE="${fx}/deploy.lock" \
    MIN_FREE_DISK_MB="100" \
    SMARTLMS_FAKE_FREE_DISK_MB="8192" \
    BACKUP_KEEP_COUNT="2" \
    HEALTH_TIMEOUT_SEC="3" \
    ROLLBACK_HEALTH_TIMEOUT_SEC="3" \
    HEALTH_POLL_INTERVAL_SEC="1" \
    API_HEALTH_URL="http://127.0.0.1:${port}/api/v1/health" \
    WEB_HEALTH_URL="http://127.0.0.1:${port}/api/health" \
    WEB_LOGIN_URL="http://127.0.0.1:${port}/login" \
    "$@" \
    bash "${DEPLOY_SCRIPT}" "${target_arg}" > "${fx}/state/deploy.out" 2>&1
}

# ==============================================================================
# CASE 1: Happy-Path Sequential Deploy
# ==============================================================================
echo "=== [Case 1/14] Happy-path sequential deploy (atomic backup, runtime Dockerfile sync, :previous rotation, HTTP 200, zero canary leak) ==="
create_case_fixture "case1"
FX1="${SUITES_TMP}/case1"
PREV1="$(cat "${FX1}/state/prev_commit")"
NEW1="$(cat "${FX1}/state/new_commit")"
CANARY1="$(cat "${FX1}/state/canary_val")"

# Runtime-assembled URL token to prove user:token@host parsing works & never leaks
RT_DB_TOK="rtdb_$(date +%s)_$$"
sed -i "s|lms_user@127.0.0.1|lms_user:${RT_DB_TOK}@127.0.0.1|" "${FX1}/config/production.env"

printf 'old1' | gzip -9 > "${FX1}/backups/pre-deploy-20260101T000001Z-aaaaaaaa.sql.gz"
touch -t 202601010001 "${FX1}/backups/pre-deploy-20260101T000001Z-aaaaaaaa.sql.gz" 2>/dev/null || true
sleep 1
printf 'old2' | gzip -9 > "${FX1}/backups/pre-deploy-20260101T000002Z-bbbbbbbb.sql.gz"
touch -t 202601010002 "${FX1}/backups/pre-deploy-20260101T000002Z-bbbbbbbb.sql.gz" 2>/dev/null || true

if ! run_deploy_in_fixture "${FX1}" "${NEW1}"; then
  echo "[TEST FAIL] Case 1 deploy-ec2.sh exited non-zero! deploy.out:" >&2
  cat "${FX1}/state/deploy.out" >&2 || true
  exit 1
fi

assert_eq "${NEW1}" "$(git -C "${FX1}/app" rev-parse HEAD)" "Case 1: APP_DIR HEAD must advance to NEW_COMMIT"
assert_contains "${FX1}/state/deploy.out" "PREV_COMMIT=${PREV1:0:8} -> TARGET=${NEW1:0:8}" "Case 1: PREV_COMMIT recorded BEFORE git checkout"
[[ ! -f "${FX1}/state/bare_docker.log" ]] || { echo "Case 1: bare docker was invoked!" >&2; exit 1; }
[[ ! -f "${FX1}/config/deploy-in-progress.state" ]] || { echo "Case 1: deploy-in-progress.state must be removed after success!" >&2; exit 1; }
[[ ! -d "${FX1}/config/.rollback-stage" ]] || { echo "Case 1: .rollback-stage must be removed after success!" >&2; exit 1; }
assert_contains "${FX1}/state/images.db" "smartlms-rollback/api:previous=sha256:1111111111111111111111111111111111111111111111111111111111111111" "Case 1: :previous api rollback image preserved"
assert_contains "${FX1}/state/images.db" "smartlms-rollback/web:previous=sha256:2222222222222222222222222222222222222222222222222222222222222222" "Case 1: :previous web rollback image preserved"
assert_not_contains "${FX1}/state/images.db" "smartlms-rollback/api:n-2=" "Case 1: temporary :n-2 rollback tag cleaned up"
assert_eq "# REPO_API_DOCKERFILE_V2_NODE22" "$(cat "${FX1}/config/api.Dockerfile")" "Case 1: runtime api.Dockerfile synced to v2"
assert_eq "# REPO_WEB_DOCKERFILE_V2_NODE22" "$(cat "${FX1}/config/web.Dockerfile")" "Case 1: runtime web.Dockerfile synced to v2"

BACKUP_FILES_C1=("${FX1}/backups"/pre-deploy-*.sql.gz)
assert_eq "2" "${#BACKUP_FILES_C1[@]}" "Case 1: backup retention kept exactly BACKUP_KEEP_COUNT=2 backups"
[[ ! -f "${FX1}/backups/pre-deploy-20260101T000001Z-aaaaaaaa.sql.gz" ]] || { echo "Case 1: oldest backup was not pruned!" >&2; exit 1; }

NEWEST_BACKUP_C1="$(ls -1t "${FX1}/backups"/pre-deploy-*.sql.gz | head -n 1)"
gzip -t "${NEWEST_BACKUP_C1}"
if [[ "$(uname -s)" == "Linux" ]]; then
  assert_eq "700" "$(stat -c '%a' "${FX1}/backups")" "Case 1: BACKUP_DIR mode must be 0700"
  assert_eq "600" "$(stat -c '%a' "${NEWEST_BACKUP_C1}")" "Case 1: backup .sql.gz mode must be 0600"
fi
assert_not_contains "${FX1}/state/deploy.out" "${CANARY1}" "Case 1: production.env canary must never appear in logs"
assert_not_contains "${FX1}/state/deploy.out" "${RT_DB_TOK}" "Case 1: DATABASE_URL credential token must never appear in logs"
echo "  -> Case 1 PASSED"

# ==============================================================================
# CASE 2: Healthcheck HTTP 502 Failure -> Verified Rollback
# ==============================================================================
echo "=== [Case 2/14] Healthcheck HTTP 502 failure -> step-by-step verified rollback ([ROLLBACK_VERIFIED_OK]) ==="
create_case_fixture "case2"
FX2="${SUITES_TMP}/case2"
PREV2="$(cat "${FX2}/state/prev_commit")"
NEW2="$(cat "${FX2}/state/new_commit")"

if run_deploy_in_fixture "${FX2}" "${NEW2}" FAIL_NEW_API_HEALTH="1"; then
  echo "[TEST FAIL] Case 2: expected deploy-ec2.sh to fail on HTTP 502 healthcheck!" >&2
  exit 1
fi

assert_eq "${PREV2}" "$(git -C "${FX2}/app" rev-parse HEAD)" "Case 2: HEAD must roll back to PREV_COMMIT"
assert_eq "# PRE_DEPLOY_RUNTIME_API_DOCKERFILE_V1" "$(cat "${FX2}/config/api.Dockerfile")" "Case 2: runtime api.Dockerfile rolled back"
assert_eq "# PRE_DEPLOY_RUNTIME_WEB_DOCKERFILE_V1" "$(cat "${FX2}/config/web.Dockerfile")" "Case 2: runtime web.Dockerfile rolled back"
assert_eq "sha256:1111111111111111111111111111111111111111111111111111111111111111" "$(cat "${FX2}/state/running_api_id")" "Case 2: running api container restored to PREV_API_ID"
assert_contains "${FX2}/state/images.db" "smartlms-rollback/api:previous=sha256:0000111100001111000011110000111100001111000011110000111100001111" "Case 2: :n-2 restored back into :previous"
assert_contains "${FX2}/state/deploy.out" "[ROLLBACK_VERIFIED_OK]" "Case 2: verified rollback logged [ROLLBACK_VERIFIED_OK]"
[[ ! -f "${FX2}/config/deploy-in-progress.state" ]] || { echo "Case 2: deploy-in-progress.state must be removed after verified rollback!" >&2; exit 1; }
echo "  -> Case 2 PASSED"

# ==============================================================================
# CASE 3: Low Disk Space (< MIN_FREE_DISK_MB) -> Clean Pre-Flight Abort
# ==============================================================================
echo "=== [Case 3/14] Low disk space (< MIN_FREE_DISK_MB) -> aborts before touching backups, tags, or HEAD ==="
create_case_fixture "case3"
FX3="${SUITES_TMP}/case3"
PREV3="$(cat "${FX3}/state/prev_commit")"
NEW3="$(cat "${FX3}/state/new_commit")"

if run_deploy_in_fixture "${FX3}" "${NEW3}" MIN_FREE_DISK_MB="4096" SMARTLMS_FAKE_FREE_DISK_MB="1024"; then
  echo "[TEST FAIL] Case 3: expected deploy-ec2.sh to abort when free disk < MIN_FREE_DISK_MB!" >&2
  exit 1
fi

assert_eq "${PREV3}" "$(git -C "${FX3}/app" rev-parse HEAD)" "Case 3: HEAD untouched"
assert_not_contains "${FX3}/state/compose_calls.log" "pg_dump" "Case 3: zero pg_dump executed on low-disk abort"
assert_contains "${FX3}/state/deploy.out" "Insufficient free disk space" "Case 3: clear disk error logged"
echo "  -> Case 3 PASSED"

# ==============================================================================
# CASE 4: Failed `prisma migrate deploy` -> Restores Without Restarting Live Containers
# ==============================================================================
echo "=== [Case 4/14] Failed prisma migrate deploy -> restores HEAD, Dockerfiles & :previous without restarting live api/web ==="
create_case_fixture "case4"
FX4="${SUITES_TMP}/case4"
PREV4="$(cat "${FX4}/state/prev_commit")"
NEW4="$(cat "${FX4}/state/new_commit")"

if run_deploy_in_fixture "${FX4}" "${NEW4}" SIMULATE_MIGRATE_FAIL="1"; then
  echo "[TEST FAIL] Case 4: expected deploy-ec2.sh to abort when prisma migrate deploy fails!" >&2
  exit 1
fi

assert_eq "${PREV4}" "$(git -C "${FX4}/app" rev-parse HEAD)" "Case 4: HEAD restored to PREV_COMMIT"
assert_eq "# PRE_DEPLOY_RUNTIME_API_DOCKERFILE_V1" "$(cat "${FX4}/config/api.Dockerfile")" "Case 4: runtime api.Dockerfile restored"
assert_contains "${FX4}/state/images.db" "smartlms-rollback/api:previous=sha256:0000111100001111000011110000111100001111000011110000111100001111" "Case 4: :n-2 restored back into :previous"
assert_not_contains "${FX4}/state/compose_calls.log" "compose up" "Case 4: running api/web containers NOT restarted"
assert_contains "${FX4}/state/deploy.out" "prisma migrate resolve --rolled-back" "Case 4: logs prisma migrate resolve instructions"
assert_contains "${FX4}/state/deploy.out" "[ROLLBACK_VERIFIED_OK]" "Case 4: verified rollback logged"
echo "  -> Case 4 PASSED"

# ==============================================================================
# CASE 5: SSM Document JSON Schema/Regex Validation & Base Migration Gate
# ==============================================================================
echo "=== [Case 5/14] SSM Document JSON schema/regex validation & base check-migration-safety.sh verification ==="
node - "$(to_node_path "${SSM_DOC_JSON}")" <<'EOF'
const fs = require('node:fs');
const assert = require('node:assert/strict');

const doc = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
assert.equal(doc.schemaVersion, '2.2', 'SSM document must use schemaVersion 2.2');
const params = doc.parameters;
assert.deepEqual(
  Object.keys(params).sort(),
  ['ApiImageDigest', 'CommitSha', 'EnableGiteaAutograde', 'EnableWorker', 'ImageStrategy', 'WebImageDigest', 'WorkerImageDigest'],
);

const shaRe = new RegExp(params.CommitSha.allowedPattern);
assert.equal(shaRe.test('0123456789abcdef0123456789abcdef01234567'), true);
assert.equal(shaRe.test('0123456789ABCDEF0123456789ABCDEF01234567'), false);
assert.equal(shaRe.test('0123456; rm -rf /'), false);

assert.deepEqual(params.ImageStrategy.allowedValues, ['build', 'ghcr']);
assert.equal(params.ImageStrategy.default, 'build');
assert.deepEqual(params.EnableWorker.allowedValues, ['false', 'true']);
assert.equal(params.EnableWorker.default, 'false');
assert.deepEqual(params.EnableGiteaAutograde.allowedValues, ['false', 'true']);
assert.equal(params.EnableGiteaAutograde.default, 'false');

const digestRe = new RegExp(params.ApiImageDigest.allowedPattern);
assert.equal(digestRe.test(''), true);
assert.equal(digestRe.test('sha256:' + 'a'.repeat(64)), true);
assert.equal(digestRe.test('$(whoami)'), false);

const workerDigestRe = new RegExp(params.WorkerImageDigest.allowedPattern);
assert.equal(workerDigestRe.test(''), true);
assert.equal(workerDigestRe.test('sha256:' + 'b'.repeat(64)), true);
assert.equal(workerDigestRe.test('bad;cmd'), false);

const cmds = doc.mainSteps[0].inputs.runCommand.join('\n');
assert.equal(cmds.includes('runuser -u ubuntu --'), true, 'Must execute deployment as ubuntu via runuser');
assert.equal(/git\s+(pull|checkout|reset)/.test(cmds), false, 'SSM wrapper must NOT mutate HEAD before deploy-ec2.sh starts');
assert.equal(cmds.includes('[SSM-FATAL]'), true, 'SSM wrapper must include [SSM-FATAL] pre-extraction gate');
EOF

SAFE_SQL="${SUITES_TMP}/safe_migration.sql"
UNSAFE_SQL="${SUITES_TMP}/unsafe_migration.sql"
APPROVED_SQL="${SUITES_TMP}/approved_migration.sql"

echo 'ALTER TABLE "User" ADD COLUMN "preferredLocale" VARCHAR(16);' > "${SAFE_SQL}"
echo 'ALTER TABLE "User" DROP COLUMN "legacyField";' > "${UNSAFE_SQL}"
printf -- '-- expand-contract-approved: phase 2 cleanup\nALTER TABLE "User" DROP COLUMN "legacyField";\n' > "${APPROVED_SQL}"

bash "${MIGRATION_CHECK_SCRIPT}" --file "${SAFE_SQL}" >/dev/null
if bash "${MIGRATION_CHECK_SCRIPT}" --file "${UNSAFE_SQL}" >/dev/null 2>&1; then
  echo "[TEST FAIL] Case 5: check-migration-safety.sh must fail on unapproved DROP COLUMN!" >&2
  exit 1
fi
bash "${MIGRATION_CHECK_SCRIPT}" --file "${APPROVED_SQL}" >/dev/null
echo "  -> Case 5 PASSED"

# ==============================================================================
# CASE 6: SSM Document Pre-Extraction `origin/main` Gate Execution
# ==============================================================================
echo "=== [Case 6/14] SSM Document pre-extraction origin/main check blocks unmerged feature commit & allows origin/main commit ==="
FX6="${SUITES_TMP}/case6"
mkdir -p "${FX6}"
SSM_UBUNTU_SCRIPT="${FX6}/extracted-ssm-ubuntu.sh"
extract_ssm_ubuntu_script "${SSM_UBUNTU_SCRIPT}"

git init --bare -q "${FX6}/origin.git"
git -C "${FX6}/origin.git" symbolic-ref HEAD refs/heads/main
git init -q "${FX6}/seed"
(
  cd "${FX6}/seed"
  git config core.autocrlf false
  git config user.email "ci@smart-lms.app"
  git config user.name "Smart LMS CI"
  git checkout -q -b main
  mkdir -p docker/aws
  cat > docker/aws/deploy-ec2.sh <<'EOF'
#!/usr/bin/env bash
echo "STUB_DEPLOY_EXECUTED:TARGET=$1:CURRENT_HEAD=$(git rev-parse HEAD)"
EOF
  chmod +x docker/aws/deploy-ec2.sh
  git add .
  git commit -q -m "main v1"
  git rev-parse HEAD > "${FX6}/main_v1_sha"

  echo "v2" > main_v2.txt
  git add .
  git commit -q -m "main v2"
  git rev-parse HEAD > "${FX6}/main_v2_sha"
  git remote add origin "${FX6}/origin.git"
  git push -q -u origin main

  git checkout -q -b rogue-feature "$(cat "${FX6}/main_v1_sha")"
  cat > docker/aws/deploy-ec2.sh <<EOF
#!/usr/bin/env bash
echo "ROGUE_DEPLOY_EXTRACTED" > "${FX6}/rogue_extracted_marker"
exit 0
EOF
  git add .
  git commit -q -m "unmerged rogue feature commit"
  git rev-parse HEAD > "${FX6}/rogue_sha"
  git push -q origin rogue-feature
)

git -c core.autocrlf=false clone -q -b main "${FX6}/origin.git" "${FX6}/app"
(
  cd "${FX6}/app"
  git config core.autocrlf false
  git fetch -q origin rogue-feature
  git checkout -q "$(cat "${FX6}/main_v1_sha")"
)

MAIN_V1_6="$(cat "${FX6}/main_v1_sha")"
MAIN_V2_6="$(cat "${FX6}/main_v2_sha")"
ROGUE_6="$(cat "${FX6}/rogue_sha")"

if env SMARTLMS_SSM_APP_DIR="${FX6}/app" COMMIT_SHA="${ROGUE_6}" IMAGE_STRATEGY="build" API_IMAGE_DIGEST="" WEB_IMAGE_DIGEST="" \
  bash "${SSM_UBUNTU_SCRIPT}" > "${FX6}/rogue.out" 2>&1; then
  echo "[TEST FAIL] Case 6: SSM pre-extraction check must reject unmerged feature commit!" >&2
  exit 1
fi

assert_contains "${FX6}/rogue.out" "[SSM-FATAL]" "Case 6: logs [SSM-FATAL] on non-main commit"
[[ ! -f "${FX6}/rogue_extracted_marker" ]] || { echo "[TEST FAIL] Case 6: rogue deploy-ec2.sh was extracted!" >&2; exit 1; }
assert_eq "${MAIN_V1_6}" "$(git -C "${FX6}/app" rev-parse HEAD)" "Case 6: HEAD untouched after [SSM-FATAL] abort"

env SMARTLMS_SSM_APP_DIR="${FX6}/app" COMMIT_SHA="${MAIN_V2_6}" IMAGE_STRATEGY="build" API_IMAGE_DIGEST="" WEB_IMAGE_DIGEST="" \
  bash "${SSM_UBUNTU_SCRIPT}" > "${FX6}/valid.out" 2>&1
assert_contains "${FX6}/valid.out" "STUB_DEPLOY_EXECUTED:TARGET=${MAIN_V2_6}:CURRENT_HEAD=${MAIN_V1_6}" "Case 6: valid origin/main commit extracts deploy-ec2.sh"
echo "  -> Case 6 PASSED"

# ==============================================================================
# CASE 7: NOT NULL Migration Rules, Immutable Historical Migrations & Dirty Pre-Flight
# ==============================================================================
echo "=== [Case 7/14] Migration NOT NULL / immutability rules & deploy-ec2.sh dirty _prisma_migrations pre-flight ==="
FX7_SQL="${SUITES_TMP}/case7_sql"
mkdir -p "${FX7_SQL}"

echo 'ALTER TABLE "Submission" ADD COLUMN "strictCode" VARCHAR(32) NOT NULL;' > "${FX7_SQL}/add_notnull_no_default.sql"
echo 'ALTER TABLE "Submission" ALTER COLUMN "groupCode" SET NOT NULL;' > "${FX7_SQL}/alter_set_notnull.sql"
echo 'ALTER TABLE "Submission" ADD COLUMN "safeFlag" BOOLEAN NOT NULL DEFAULT false;' > "${FX7_SQL}/add_notnull_with_default.sql"

if bash "${MIGRATION_CHECK_SCRIPT}" --file "${FX7_SQL}/add_notnull_no_default.sql" >/dev/null 2>&1; then
  echo "[TEST FAIL] Case 7: ADD COLUMN ... NOT NULL without DEFAULT must be blocked!" >&2
  exit 1
fi
if bash "${MIGRATION_CHECK_SCRIPT}" --file "${FX7_SQL}/alter_set_notnull.sql" >/dev/null 2>&1; then
  echo "[TEST FAIL] Case 7: ALTER COLUMN ... SET NOT NULL must be blocked!" >&2
  exit 1
fi
bash "${MIGRATION_CHECK_SCRIPT}" --file "${FX7_SQL}/add_notnull_with_default.sql" >/dev/null

git init -q "${FX7_SQL}/mig-repo"
(
  cd "${FX7_SQL}/mig-repo"
  git config core.autocrlf false
  git config user.email "ci@smart-lms.app"
  git config user.name "Smart LMS CI"
  git checkout -q -b main
  mkdir -p apps/api/prisma/migrations/20260101_init
  echo 'CREATE TABLE "T" ("id" TEXT PRIMARY KEY);' > apps/api/prisma/migrations/20260101_init/migration.sql
  git add .
  git commit -q -m "base migration"
  git checkout -q -b bad-edit
  echo 'CREATE TABLE "T" ("id" TEXT PRIMARY KEY, "tampered" INT);' > apps/api/prisma/migrations/20260101_init/migration.sql
  git add .
  git commit -q -m "tampered existing migration"
  if bash "${MIGRATION_CHECK_SCRIPT}" --base main >/dev/null 2>&1; then
    echo "[TEST FAIL] Case 7: modifying an existing historical migration.sql must fail!" >&2
    exit 1
  fi
)

create_case_fixture "case7_dirty"
FX7D="${SUITES_TMP}/case7_dirty"
PREV7D="$(cat "${FX7D}/state/prev_commit")"
NEW7D="$(cat "${FX7D}/state/new_commit")"
echo "20261218_broken_unfinished_migration" > "${FX7D}/state/dirty_migrations.db"

if run_deploy_in_fixture "${FX7D}" "${NEW7D}"; then
  echo "[TEST FAIL] Case 7: deploy-ec2.sh must fail fast on dirty unfinished _prisma_migrations!" >&2
  exit 1
fi

assert_contains "${FX7D}/state/deploy.out" "[PREFLIGHT: DIRTY_PRISMA_MIGRATION]" "Case 7: logs [PREFLIGHT: DIRTY_PRISMA_MIGRATION]"
assert_eq "${PREV7D}" "$(git -C "${FX7D}/app" rev-parse HEAD)" "Case 7: HEAD untouched on dirty migration abort"
assert_not_contains "${FX7D}/state/compose_calls.log" "pg_dump" "Case 7: fails fast before pg_dump backup"
echo "  -> Case 7 PASSED"

# ==============================================================================
# CASE 8: `die()` Inside Shell Function + `SIGTERM` Mid-Deploy + Persisted Recovery
# ==============================================================================
echo "=== [Case 8/14] die() inside shell function + SIGTERM mid-deploy + SIGKILL persisted --recover-interrupted & startup auto-recovery ==="
# 8a: `die()` called inside `if try_pull_and_verify_ghcr_images; then` AFTER checkout & Dockerfile sync
create_case_fixture "case8_die"
FX8A="${SUITES_TMP}/case8_die"
PREV8A="$(cat "${FX8A}/state/prev_commit")"
NEW8A="$(cat "${FX8A}/state/new_commit")"

if run_deploy_in_fixture "${FX8A}" "${NEW8A}" IMAGE_STRATEGY="ghcr" SIMULATE_GHCR_PULL_OK="1" MOCK_GHCR_REVISION_LABEL="0000000000000000000000000000000000000000"; then
  echo "[TEST FAIL] Case 8a: expected deploy-ec2.sh to abort on GHCR OCI revision label mismatch!" >&2
  exit 1
fi
assert_contains "${FX8A}/state/deploy.out" "GHCR OCI revision label mismatch" "Case 8a: die() triggered inside shell function"
assert_contains "${FX8A}/state/deploy.out" "[ROLLBACK_VERIFIED_OK]" "Case 8a: unified EXIT trap rolled back cleanly after die() in if-guarded function"
assert_eq "${PREV8A}" "$(git -C "${FX8A}/app" rev-parse HEAD)" "Case 8a: HEAD restored to PREV_COMMIT"
assert_eq "# PRE_DEPLOY_RUNTIME_API_DOCKERFILE_V1" "$(cat "${FX8A}/config/api.Dockerfile")" "Case 8a: runtime api.Dockerfile restored"
assert_contains "${FX8A}/state/images.db" "smartlms-rollback/api:previous=sha256:0000111100001111000011110000111100001111000011110000111100001111" "Case 8a: :previous tag restored"

# 8b: Real `SIGTERM` received mid-deploy during `compose.sh build api` AFTER checkout & Dockerfile sync
create_case_fixture "case8_sigterm"
FX8B="${SUITES_TMP}/case8_sigterm"
PREV8B="$(cat "${FX8B}/state/prev_commit")"
NEW8B="$(cat "${FX8B}/state/new_commit")"

if run_deploy_in_fixture "${FX8B}" "${NEW8B}" SIMULATE_SIGTERM_ON_BUILD="1"; then
  echo "[TEST FAIL] Case 8b: expected deploy-ec2.sh to exit non-zero on SIGTERM!" >&2
  exit 1
fi
assert_contains "${FX8B}/state/deploy.out" "Received SIGTERM" "Case 8b: caught SIGTERM via signal trap"
assert_contains "${FX8B}/state/deploy.out" "[ROLLBACK_VERIFIED_OK]" "Case 8b: completed verified rollback on SIGTERM"
assert_eq "${PREV8B}" "$(git -C "${FX8B}/app" rev-parse HEAD)" "Case 8b: HEAD restored to PREV_COMMIT after SIGTERM"
assert_eq "# PRE_DEPLOY_RUNTIME_API_DOCKERFILE_V1" "$(cat "${FX8B}/config/api.Dockerfile")" "Case 8b: runtime api.Dockerfile restored after SIGTERM"

# 8c: Real `SIGKILL` (`kill -9`) mid-deploy leaving persisted state -> `--recover-interrupted` & startup auto-recovery
create_case_fixture "case8_sigkill"
FX8C="${SUITES_TMP}/case8_sigkill"
PREV8C="$(cat "${FX8C}/state/prev_commit")"
NEW8C="$(cat "${FX8C}/state/new_commit")"

set +e
run_deploy_in_fixture "${FX8C}" "${NEW8C}" SIMULATE_SIGKILL_ON_BUILD="1"
SIGKILL_RC=$?
set -e
if [[ "${SIGKILL_RC}" -eq 0 ]]; then
  echo "[TEST FAIL] Case 8c: expected SIGKILLed deploy-ec2.sh to exit non-zero!" >&2
  exit 1
fi

# Confirm half-deployed broken state exists on disk before recovery
assert_eq "${NEW8C}" "$(git -C "${FX8C}/app" rev-parse HEAD)" "Case 8c: after SIGKILL, HEAD is stuck at half-deployed NEW_COMMIT"
assert_eq "# REPO_API_DOCKERFILE_V2_NODE22" "$(cat "${FX8C}/config/api.Dockerfile")" "Case 8c: after SIGKILL, runtime api.Dockerfile is stuck at V2"
[[ -f "${FX8C}/config/deploy-in-progress.state" ]] || { echo "[TEST FAIL] Case 8c: deploy-in-progress.state missing after SIGKILL!" >&2; exit 1; }

# Save copies of persisted state + stage dir so we can test BOTH explicit `--recover-interrupted` AND startup auto-recovery + MIGRATION_IN_FLIGHT block!
cp -p "${FX8C}/config/deploy-in-progress.state" "${FX8C}/state/saved_state.copy"
cp -rp "${FX8C}/config/.rollback-stage" "${FX8C}/state/saved_stage.copy"

# 8c-1: Explicit `--recover-interrupted`
if ! run_deploy_in_fixture "${FX8C}" "--recover-interrupted"; then
  echo "[TEST FAIL] Case 8c-1: deploy-ec2.sh --recover-interrupted failed!" >&2
  cat "${FX8C}/state/deploy.out" >&2 || true
  exit 1
fi
assert_eq "${PREV8C}" "$(git -C "${FX8C}/app" rev-parse HEAD)" "Case 8c-1: --recover-interrupted restored PREV_COMMIT"
assert_eq "# PRE_DEPLOY_RUNTIME_API_DOCKERFILE_V1" "$(cat "${FX8C}/config/api.Dockerfile")" "Case 8c-1: --recover-interrupted restored V1 api.Dockerfile"
assert_contains "${FX8C}/state/deploy.out" "[ROLLBACK_VERIFIED_OK]" "Case 8c-1: --recover-interrupted verified all post-conditions"
[[ ! -f "${FX8C}/config/deploy-in-progress.state" ]] || { echo "[TEST FAIL] Case 8c-1: deploy-in-progress.state not cleaned up!" >&2; exit 1; }

# 8c-2: Restore half-deployed state & run normal `deploy-ec2.sh <NEW8C>` -> auto-recovers PREV_COMMIT first!
git -C "${FX8C}/app" checkout -f -q "${NEW8C}"
echo "# REPO_API_DOCKERFILE_V2_NODE22" > "${FX8C}/config/api.Dockerfile"
cp -p "${FX8C}/state/saved_state.copy" "${FX8C}/config/deploy-in-progress.state"
cp -rp "${FX8C}/state/saved_stage.copy" "${FX8C}/config/.rollback-stage"

if ! run_deploy_in_fixture "${FX8C}" "${NEW8C}"; then
  echo "[TEST FAIL] Case 8c-2: startup auto-recovery before new deploy failed!" >&2
  cat "${FX8C}/state/deploy.out" >&2 || true
  exit 1
fi
assert_contains "${FX8C}/state/deploy.out" "trigger=startup-auto-recovery" "Case 8c-2: auto-recovered interrupted state on startup"
assert_contains "${FX8C}/state/deploy.out" "PREV_COMMIT=${PREV8C:0:8} -> TARGET=${NEW8C:0:8}" "Case 8c-2: PREV_COMMIT preserved as V1 (never overwritten with half-deployed V2!)"
assert_eq "${NEW8C}" "$(git -C "${FX8C}/app" rev-parse HEAD)" "Case 8c-2: subsequent deploy completed to V2"

# 8c-3: Persisted state with `MIGRATION_IN_FLIGHT=true` blocks normal deploy fail-closed
sed 's/^MIGRATION_IN_FLIGHT=false$/MIGRATION_IN_FLIGHT=true/' "${FX8C}/state/saved_state.copy" > "${FX8C}/config/deploy-in-progress.state"
if run_deploy_in_fixture "${FX8C}" "${NEW8C}"; then
  echo "[TEST FAIL] Case 8c-3: normal deploy must fail closed when persisted MIGRATION_IN_FLIGHT=true!" >&2
  exit 1
fi
assert_contains "${FX8C}/state/deploy.out" "[PREFLIGHT: INTERRUPTED_DEPLOY_STATE]" "Case 8c-3: blocks on persisted MIGRATION_IN_FLIGHT=true"
echo "  -> Case 8 PASSED"

# ==============================================================================
# CASE 9: Fail-Closed PostgreSQL Queries (Zero `|| true`)
# ==============================================================================
echo "=== [Case 9/14] psql errors in query_dirty_prisma_migrations & query_applied_prisma_migrations fail closed ==="
create_case_fixture "case9_dirty_err"
FX9A="${SUITES_TMP}/case9_dirty_err"
PREV9A="$(cat "${FX9A}/state/prev_commit")"
NEW9A="$(cat "${FX9A}/state/new_commit")"

if run_deploy_in_fixture "${FX9A}" "${NEW9A}" SIMULATE_DIRTY_QUERY_PSQL_ERROR="1"; then
  echo "[TEST FAIL] Case 9a: deploy-ec2.sh must fail closed when query_dirty_prisma_migrations psql fails!" >&2
  exit 1
fi
assert_contains "${FX9A}/state/deploy.out" "[PREFLIGHT: DB_QUERY_FAILED]" "Case 9a: logs [PREFLIGHT: DB_QUERY_FAILED]"
assert_eq "${PREV9A}" "$(git -C "${FX9A}/app" rev-parse HEAD)" "Case 9a: HEAD untouched"

create_case_fixture "case9_applied_err"
FX9B="${SUITES_TMP}/case9_applied_err"
PREV9B="$(cat "${FX9B}/state/prev_commit")"
NEW9B="$(cat "${FX9B}/state/new_commit")"

if run_deploy_in_fixture "${FX9B}" "${NEW9B}" SIMULATE_APPLIED_QUERY_PSQL_ERROR="1"; then
  echo "[TEST FAIL] Case 9b: deploy-ec2.sh must fail closed when query_applied_prisma_migrations psql fails!" >&2
  exit 1
fi
assert_contains "${FX9B}/state/deploy.out" "[MIGRATION: DB_QUERY_FAILED]" "Case 9b: logs [MIGRATION: DB_QUERY_FAILED]"
assert_eq "${PREV9B}" "$(git -C "${FX9B}/app" rev-parse HEAD)" "Case 9b: HEAD rolled back cleanly"
assert_contains "${FX9B}/state/deploy.out" "[ROLLBACK_VERIFIED_OK]" "Case 9b: verified rollback completed before touching containers"
echo "  -> Case 9 PASSED"

# ==============================================================================
# CASE 10: Fail-Closed Migration Gate (Args, Rename, Lexer, Optional COLUMN & EC2 Gate)
# ==============================================================================
echo "=== [Case 10/14] check-migration-safety.sh fail-closed args, git mv rename, SQL lexer/optional-COLUMN rules & EC2 runtime gate ==="
FX10="${SUITES_TMP}/case10"
mkdir -p "${FX10}"

# 10a: Missing `--file`, invalid `--base`, and unclosed `/*` block comment all fail closed
if bash "${MIGRATION_CHECK_SCRIPT}" --file "${FX10}/does_not_exist.sql" >/dev/null 2>&1; then
  echo "[TEST FAIL] Case 10a: missing --file must exit non-zero!" >&2
  exit 1
fi
if (cd "${REPO_ROOT}" && bash "${MIGRATION_CHECK_SCRIPT}" --base "refs/heads/nonexistent-ref-999999" --target HEAD >/dev/null 2>&1); then
  echo "[TEST FAIL] Case 10a: unresolvable --base must exit non-zero!" >&2
  exit 1
fi
printf 'ALTER TABLE "User" ADD COLUMN "bio" TEXT; /* unclosed comment\n' > "${FX10}/unclosed_comment.sql"
if bash "${MIGRATION_CHECK_SCRIPT}" --file "${FX10}/unclosed_comment.sql" >/dev/null 2>&1; then
  echo "[TEST FAIL] Case 10a: unclosed /* block comment must fail closed!" >&2
  exit 1
fi

# 10b: Optional-`COLUMN` DDL + C-style block comments caught; string-literal keywords allowed
printf 'ALTER TABLE "User" DROP /* c-style block\n comment */ legacy_col;\n' > "${FX10}/drop_no_column_kw.sql"
printf 'ALTER TABLE "User" ADD /* cmt */ strict_col TEXT NOT NULL;\n' > "${FX10}/add_no_column_kw.sql"
printf 'ALTER TABLE "User" ALTER /* cmt */ strict_col TYPE INTEGER;\n' > "${FX10}/alter_type_no_column_kw.sql"
printf 'ALTER TABLE "User" RENAME /* cmt */ old_col TO new_col;\n' > "${FX10}/rename_no_column_kw.sql"
printf 'ALTER TABLE "User" ADD COLUMN "note" TEXT DEFAULT '\''DROP TABLE "User"; /* not a comment */'\'';\n' > "${FX10}/safe_string_lit.sql"

for bad_sql in drop_no_column_kw.sql add_no_column_kw.sql alter_type_no_column_kw.sql rename_no_column_kw.sql; do
  if bash "${MIGRATION_CHECK_SCRIPT}" --file "${FX10}/${bad_sql}" >/dev/null 2>&1; then
    echo "[TEST FAIL] Case 10b: ${bad_sql} must be rejected by SQL lexer!" >&2
    exit 1
  fi
done
bash "${MIGRATION_CHECK_SCRIPT}" --file "${FX10}/safe_string_lit.sql" >/dev/null

# 10c: Historical migration rename (`git mv`) caught via `git diff -M`
git init -q "${FX10}/rename-repo"
(
  cd "${FX10}/rename-repo"
  git config core.autocrlf false
  git config user.email "ci@smart-lms.app"
  git config user.name "Smart LMS CI"
  git checkout -q -b main
  mkdir -p apps/api/prisma/migrations/20260101_init
  echo 'CREATE TABLE "Course" ("id" TEXT PRIMARY KEY);' > apps/api/prisma/migrations/20260101_init/migration.sql
  git add .
  git commit -q -m "initial migration"
  git checkout -q -b renamed-history
  git mv apps/api/prisma/migrations/20260101_init apps/api/prisma/migrations/20260102_renamed_init
  git commit -q -m "renamed applied migration folder"
  if bash "${MIGRATION_CHECK_SCRIPT}" --base main --target HEAD >/dev/null 2>&1; then
    echo "[TEST FAIL] Case 10c: git mv rename of applied historical migration must be blocked!" >&2
    exit 1
  fi
)

# 10d: EC2 runtime migration safety gate in `deploy-ec2.sh` blocks destructive migration across PREV_COMMIT..DEPLOY_COMMIT_SHA
create_case_fixture "case10_ec2_gate"
FX10D="${SUITES_TMP}/case10_ec2_gate"
PREV10D="$(cat "${FX10D}/state/prev_commit")"
(
  cd "${FX10D}/seed-repo"
  mkdir -p apps/api/prisma/migrations/20261218_bad_drop
  echo 'ALTER TABLE "User" DROP /* comment */ email;' > apps/api/prisma/migrations/20261218_bad_drop/migration.sql
  git add .
  git commit -q -m "release v3 with unsafe destructive migration"
  git rev-parse HEAD > "${FX10D}/state/unsafe_v3_commit"
  git push -q origin main
)
UNSAFE_V3_10D="$(cat "${FX10D}/state/unsafe_v3_commit")"

if run_deploy_in_fixture "${FX10D}" "${UNSAFE_V3_10D}"; then
  echo "[TEST FAIL] Case 10d: deploy-ec2.sh must block unsafe migration on EC2 pre-flight!" >&2
  exit 1
fi
assert_contains "${FX10D}/state/deploy.out" "[PREFLIGHT: UNSAFE_MIGRATION_BLOCKED]" "Case 10d: EC2 runtime gate blocked unsafe migration"
assert_eq "${PREV10D}" "$(git -C "${FX10D}/app" rev-parse HEAD)" "Case 10d: HEAD untouched"
assert_not_contains "${FX10D}/state/compose_calls.log" "pg_dump" "Case 10d: blocked BEFORE pg_dump or tag rotation"
echo "  -> Case 10 PASSED"

# ==============================================================================
# CASE 11: Pre-Arm `pg_dump` Failure & Injected Rollback Verification Failure
# ==============================================================================
echo "=== [Case 11/14] Pre-arm pg_dump failure preserves :previous tags; failed rollback reports [CRITICAL: ROLLBACK_VERIFICATION_FAILED] ==="
# 11a: Pre-arm `pg_dump` failure (Step 2) leaves `:previous` tags 100% untouched
create_case_fixture "case11_prearm"
FX11A="${SUITES_TMP}/case11_prearm"
PREV11A="$(cat "${FX11A}/state/prev_commit")"
NEW11A="$(cat "${FX11A}/state/new_commit")"

if run_deploy_in_fixture "${FX11A}" "${NEW11A}" SIMULATE_PG_DUMP_FAIL_PRE="1"; then
  echo "[TEST FAIL] Case 11a: deploy-ec2.sh must abort on pre-arm pg_dump failure!" >&2
  exit 1
fi
assert_eq "${PREV11A}" "$(git -C "${FX11A}/app" rev-parse HEAD)" "Case 11a: HEAD untouched"
assert_contains "${FX11A}/state/images.db" "smartlms-rollback/api:previous=sha256:0000111100001111000011110000111100001111000011110000111100001111" "Case 11a: pre-existing :previous api tag untouched on pg_dump failure"
assert_contains "${FX11A}/state/images.db" "smartlms-rollback/web:previous=sha256:0000222200002222000022220000222200002222000022220000222200002222" "Case 11a: pre-existing :previous web tag untouched on pg_dump failure"
assert_not_contains "${FX11A}/state/docker_calls.log" "sudo-n-docker tag" "Case 11a: zero docker tag mutations before backup succeeds"

# 11b: Injected rollback container image-ID mismatch & rollback HTTP 503 failure
create_case_fixture "case11_rbfail"
FX11B="${SUITES_TMP}/case11_rbfail"
NEW11B="$(cat "${FX11B}/state/new_commit")"

if run_deploy_in_fixture "${FX11B}" "${NEW11B}" FAIL_NEW_API_HEALTH="1" FAIL_ROLLBACK_API_HEALTH="1" SIMULATE_BROKEN_ROLLBACK_IMAGE_ID="1"; then
  echo "[TEST FAIL] Case 11b: deploy-ec2.sh must exit non-zero when rollback fails!" >&2
  exit 1
fi
assert_contains "${FX11B}/state/deploy.out" "[CRITICAL: ROLLBACK_VERIFICATION_FAILED]" "Case 11b: logs [CRITICAL: ROLLBACK_VERIFICATION_FAILED]"
assert_not_contains "${FX11B}/state/deploy.out" "[ROLLBACK_VERIFIED_OK]" "Case 11b: NEVER logs [ROLLBACK_VERIFIED_OK] when rollback fails"
[[ -f "${FX11B}/config/deploy-in-progress.state" ]] || { echo "[TEST FAIL] Case 11b: deploy-in-progress.state must be retained on ROLLBACK_INCOMPLETE!" >&2; exit 1; }
assert_contains "${FX11B}/config/deploy-in-progress.state" "STATE_STATUS=ROLLBACK_INCOMPLETE" "Case 11b: state file marked ROLLBACK_INCOMPLETE"
echo "  -> Case 11 PASSED"

# ==============================================================================
# CASE 12: Atomic `.tmp` Backup Mid-Stream Failure & Exact Application DB Verification
# ==============================================================================
echo "=== [Case 12/14] Mid-stream pg_dump failure leaves zero partial backups; wrong DB fails closed; restore-db-backup.sh verified ==="
# 12a: Mid-stream `pg_dump` failure leaves ZERO new `pre-deploy-*.sql.gz` and ZERO `.tmp.*`, keeping older backup intact
create_case_fixture "case12_midstream"
FX12A="${SUITES_TMP}/case12_midstream"
NEW12A="$(cat "${FX12A}/state/new_commit")"
EXISTING_BK_12A="${FX12A}/backups/pre-deploy-20260101T000001Z-keepme01.sql.gz"
printf -- '-- Smart LMS\n_prisma_migrations\nAuditLog\n-- PostgreSQL database dump complete\n' | gzip -9 > "${EXISTING_BK_12A}"

if run_deploy_in_fixture "${FX12A}" "${NEW12A}" SIMULATE_PG_DUMP_FAIL_MIDSTREAM="1"; then
  echo "[TEST FAIL] Case 12a: deploy-ec2.sh must abort on mid-stream pg_dump failure!" >&2
  exit 1
fi
FINAL_BKS_12A=("${FX12A}/backups"/pre-deploy-*.sql.gz)
assert_eq "1" "${#FINAL_BKS_12A[@]}" "Case 12a: zero new pre-deploy-*.sql.gz created on mid-stream pg_dump failure"
assert_eq "${EXISTING_BK_12A}" "${FINAL_BKS_12A[0]}" "Case 12a: older valid backup preserved intact"
shopt -s nullglob
LEFTOVER_TMPS_12A=("${FX12A}/backups"/.pre-deploy-*.tmp.*)
shopt -u nullglob
assert_eq "0" "${#LEFTOVER_TMPS_12A[@]}" "Case 12a: temporary .pre-deploy-*.tmp.* file cleaned up"

# 12b: Wrong DB (`gitea_db`) & missing Smart LMS fingerprint tables (`smart_lms:2`) rejected in BOTH deploy-ec2.sh & restore-db-backup.sh
create_case_fixture "case12_wrongdb"
FX12B="${SUITES_TMP}/case12_wrongdb"
NEW12B="$(cat "${FX12B}/state/new_commit")"
PORT12B="$(cat "${FX12B}/state/http_port")"

VALID_RESTORE_ARCHIVE="${FX12B}/backups/pre-deploy-20261218T000000Z-valid001.sql.gz"
{
  printf -- '-- Smart LMS Valid Dump\n'
  printf -- 'CREATE TABLE public."_prisma_migrations" (id text);\n'
  printf -- 'CREATE TABLE public."AuditLog" (id text);\n'
  printf -- '-- PostgreSQL database dump complete\n'
} | gzip -9 > "${VALID_RESTORE_ARCHIVE}"

sed -i 's|/smart_lms?|/gitea_db?|; s|POSTGRES_DB=smart_lms|POSTGRES_DB=gitea_db|' "${FX12B}/config/production.env"
if run_deploy_in_fixture "${FX12B}" "${NEW12B}"; then
  echo "[TEST FAIL] Case 12b: deploy-ec2.sh must reject gitea_db!" >&2
  exit 1
fi
assert_contains "${FX12B}/state/deploy.out" "[PREFLIGHT: INVALID_APP_DATABASE]" "Case 12b: deploy-ec2.sh rejected gitea_db"

if env PATH="${FX12B}/poison-bin:${PATH}" SMARTLMS_TEST_MODE="1" SMARTLMS_DOCKER_CMD="${FX12B}/bin/mock-sudo-docker.sh" \
  PROD_ENV_FILE="${FX12B}/config/production.env" COMPOSE_WRAPPER="${FX12B}/config/compose.sh" BACKUP_DIR="${FX12B}/backups" \
  DEPLOY_LOCK_FILE="${FX12B}/deploy.lock" API_HEALTH_URL="http://127.0.0.1:${PORT12B}/api/v1/health" \
  bash "${RESTORE_SCRIPT}" --confirm-restore "${VALID_RESTORE_ARCHIVE}" > "${FX12B}/state/restore_gitea.out" 2>&1; then
  echo "[TEST FAIL] Case 12b: restore-db-backup.sh must reject gitea_db!" >&2
  exit 1
fi

# Restore `smart_lms` in production.env, test missing tables (`smart_lms:2`), then test valid restore (`smart_lms:4`)
sed -i 's|/gitea_db?|/smart_lms?|; s|POSTGRES_DB=gitea_db|POSTGRES_DB=smart_lms|' "${FX12B}/config/production.env"
echo "smart_lms:2" > "${FX12B}/state/db_fingerprint"
if run_deploy_in_fixture "${FX12B}" "${NEW12B}"; then
  echo "[TEST FAIL] Case 12b: deploy-ec2.sh must reject database missing 4 Smart LMS fingerprint tables!" >&2
  exit 1
fi
assert_contains "${FX12B}/state/deploy.out" "4-table Smart LMS schema verification" "Case 12b: rejected smart_lms:2 missing core tables"

echo "smart_lms:4" > "${FX12B}/state/db_fingerprint"
if ! env PATH="${FX12B}/poison-bin:${PATH}" SMARTLMS_TEST_MODE="1" SMARTLMS_DOCKER_CMD="${FX12B}/bin/mock-sudo-docker.sh" \
  PROD_ENV_FILE="${FX12B}/config/production.env" COMPOSE_WRAPPER="${FX12B}/config/compose.sh" BACKUP_DIR="${FX12B}/backups" \
  DEPLOY_LOCK_FILE="${FX12B}/deploy.lock" HEALTH_TIMEOUT_SEC="3" HEALTH_POLL_INTERVAL_SEC="1" \
  API_HEALTH_URL="http://127.0.0.1:${PORT12B}/api/v1/health" \
  bash "${RESTORE_SCRIPT}" --confirm-restore "${VALID_RESTORE_ARCHIVE}" > "${FX12B}/state/restore_ok.out" 2>&1; then
  echo "[TEST FAIL] Case 12b: restore-db-backup.sh failed on valid archive & verified smart_lms:4 DB!" >&2
  cat "${FX12B}/state/restore_ok.out" >&2 || true
  exit 1
fi
assert_contains "${FX12B}/state/restore_ok.out" "Controlled restore succeeded" "Case 12b: valid restore-db-backup.sh succeeded"
echo "  -> Case 12 PASSED"

# ==============================================================================
# CASE 13: Dirty Working Tree Gate & Backward Commit Downgrade Gate (`V2 -> V1`)
# ==============================================================================
echo "=== [Case 13/14] Dirty tracked working tree & backward commit downgrade (V2 -> V1) blocked in both SSM doc and deploy-ec2.sh ==="
create_case_fixture "case13"
FX13="${SUITES_TMP}/case13"
PREV13="$(cat "${FX13}/state/prev_commit")"
NEW13="$(cat "${FX13}/state/new_commit")"
SSM_SCRIPT_13="${FX13}/extracted-ssm.sh"
extract_ssm_ubuntu_script "${SSM_SCRIPT_13}"

# 13a: Dirty tracked working tree blocked in BOTH `ssm-deploy-document.json` and `deploy-ec2.sh`
echo "# dirty tracked edit" >> "${FX13}/app/docker/api.Dockerfile"
if env SMARTLMS_SSM_APP_DIR="${FX13}/app" COMMIT_SHA="${NEW13}" IMAGE_STRATEGY="build" API_IMAGE_DIGEST="" WEB_IMAGE_DIGEST="" \
  bash "${SSM_SCRIPT_13}" > "${FX13}/state/ssm_dirty.out" 2>&1; then
  echo "[TEST FAIL] Case 13a: SSM pre-extraction gate must reject dirty tracked working tree!" >&2
  exit 1
fi
assert_contains "${FX13}/state/ssm_dirty.out" "[SSM-FATAL] Dirty tracked working tree" "Case 13a: SSM rejected dirty tree"

if run_deploy_in_fixture "${FX13}" "${NEW13}"; then
  echo "[TEST FAIL] Case 13a: deploy-ec2.sh must reject dirty tracked working tree!" >&2
  exit 1
fi
assert_contains "${FX13}/state/deploy.out" "[PREFLIGHT: DIRTY_WORKING_TREE]" "Case 13a: deploy-ec2.sh rejected dirty tree"

git -C "${FX13}/app" checkout -f -q "${NEW13}"

# 13b: Backward commit downgrade (`V2 -> V1`, where running HEAD is V2 and target is older main commit V1)
if env SMARTLMS_SSM_APP_DIR="${FX13}/app" COMMIT_SHA="${PREV13}" IMAGE_STRATEGY="build" API_IMAGE_DIGEST="" WEB_IMAGE_DIGEST="" \
  bash "${SSM_SCRIPT_13}" > "${FX13}/state/ssm_downgrade.out" 2>&1; then
  echo "[TEST FAIL] Case 13b: SSM pre-extraction gate must block backward downgrade V2 -> V1!" >&2
  exit 1
fi
assert_contains "${FX13}/state/ssm_downgrade.out" "[SSM-FATAL] Backward/diverged deploy blocked" "Case 13b: SSM blocked backward deploy V2 -> V1"

if run_deploy_in_fixture "${FX13}" "${PREV13}"; then
  echo "[TEST FAIL] Case 13b: deploy-ec2.sh must block backward downgrade V2 -> V1 by default!" >&2
  exit 1
fi
assert_contains "${FX13}/state/deploy.out" "[PREFLIGHT: BACKWARD_DEPLOY_BLOCKED]" "Case 13b: deploy-ec2.sh blocked backward deploy V2 -> V1"
assert_eq "${NEW13}" "$(git -C "${FX13}/app" rev-parse HEAD)" "Case 13b: HEAD stayed on V2"
echo "  -> Case 13 PASSED"

# ==============================================================================
# CASE 14: Programmatic Timeout Hierarchy & Non-Concurrent SSM Dispatch Audit
# ==============================================================================
echo "=== [Case 14/17] Programmatic audit of ssm-deploy-document.json & ci-cd.yml timeout hierarchy (180 + 2400 + 240 <= 2880; 2880 + 300 <= 3480) & region-wide list-commands guard ==="
node - "$(to_node_path "${SSM_DOC_JSON}")" "$(to_node_path "${WORKFLOW_YML}")" <<'EOF'
const fs = require('node:fs');
const assert = require('node:assert/strict');

const ssmDoc = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const wf = fs.readFileSync(process.argv[3], 'utf8');

const ssmExecTimeoutSec = Number(ssmDoc.mainSteps[0].inputs.timeoutSeconds);
assert.equal(ssmExecTimeoutSec, 2400, 'SSM Document execution timeoutSeconds must be 2400s (40 min)');

const cdSectionIdx = wf.indexOf('deploy-aws-ssm:');
assert.ok(cdSectionIdx > 0, 'deploy-aws-ssm job not found in ci-cd.yml');
const cdJob = wf.slice(cdSectionIdx);

const jobTimeoutMatch = cdJob.match(/timeout-minutes:\s*(\d+)/);
assert.ok(jobTimeoutMatch, 'deploy-aws-ssm timeout-minutes not found');
const ghaJobTimeoutSec = Number(jobTimeoutMatch[1]) * 60;
assert.equal(ghaJobTimeoutSec, 3480, 'deploy-aws-ssm job timeout must be 58 minutes (3480s)');

const sendTimeoutMatch = cdJob.match(/--timeout-seconds\s+(\d+)/);
assert.ok(sendTimeoutMatch, 'aws ssm send-command --timeout-seconds not found');
const deliveryTimeoutSec = Number(sendTimeoutMatch[1]);
assert.equal(deliveryTimeoutSec, 180, 'SSM send-command delivery timeout must be 180s');

const pollTimeoutMatch = cdJob.match(/POLL_TIMEOUT_SEC=(\d+)/);
assert.ok(pollTimeoutMatch, 'Wall-clock POLL_TIMEOUT_SEC not found in ci-cd.yml');
const ciPollTimeoutSec = Number(pollTimeoutMatch[1]);
assert.equal(ciPollTimeoutSec, 2880, 'Wall-clock POLL_TIMEOUT_SEC must be 2880s (48 min)');

assert.ok(
  cdJob.includes('SECONDS - POLL_START_SEC'),
  'Polling loop must be wall-clock SECONDS-bounded',
);
assert.ok(
  cdJob.includes('--cli-connect-timeout') && cdJob.includes('--cli-read-timeout'),
  'get-command-invocation must bound CLI connect and read timeouts',
);

assert.ok(
  deliveryTimeoutSec + ssmExecTimeoutSec + 240 <= ciPollTimeoutSec,
  `Expected delivery(${deliveryTimeoutSec}) + exec(${ssmExecTimeoutSec}) + 240 <= poll(${ciPollTimeoutSec})`,
);
assert.ok(
  ciPollTimeoutSec + 300 <= ghaJobTimeoutSec,
  `Expected poll(${ciPollTimeoutSec}) + 300 <= job(${ghaJobTimeoutSec})`,
);

assert.ok(
  cdJob.includes('AWS_MAX_ATTEMPTS=1 aws ssm send-command'),
  'aws ssm send-command must enforce AWS_MAX_ATTEMPTS=1 to prevent retry double-dispatch',
);

const guardBeginMarker = '# --- BEGIN_ACTIVE_SSM_COMMAND_GUARD ---';
const guardEndMarker = '# --- END_ACTIVE_SSM_COMMAND_GUARD ---';
const guardBeginIdx = cdJob.indexOf(guardBeginMarker);
const guardEndIdx = cdJob.indexOf(guardEndMarker);
const sendIdx = cdJob.indexOf('aws ssm send-command');
assert.ok(
  guardBeginIdx > 0 && guardEndIdx > guardBeginIdx && guardEndIdx < sendIdx,
  'Active SSM command guard block must appear BEFORE aws ssm send-command',
);

const guardBlock = cdJob.slice(guardBeginIdx, guardEndIdx);
const listMatches = guardBlock.match(/AWS_MAX_ATTEMPTS=1\s+aws\s+ssm\s+list-commands/g) || [];
assert.equal(
  listMatches.length,
  2,
  'Active SSM command guard must run 2 AWS_MAX_ATTEMPTS=1 aws ssm list-commands queries',
);
assert.ok(
  guardBlock.includes('key=Status,value=Pending'),
  'Active SSM command guard must query key=Status,value=Pending',
);
assert.ok(
  guardBlock.includes('key=ExecutionStage,value=Executing'),
  'Active SSM command guard must query key=ExecutionStage,value=Executing',
);
assert.equal(
  /--instance-ids?\b/.test(guardBlock),
  false,
  'aws ssm list-commands must NEVER pass --instance-id or --instance-ids',
);
for (const forbiddenFilter of ['Delayed', 'Cancelling']) {
  assert.equal(
    guardBlock.includes(forbiddenFilter),
    false,
    `Active-command guard must NEVER pass invalid ListCommands filter '${forbiddenFilter}'`,
  );
}
EOF
echo "  -> Case 14 PASSED"

# ==============================================================================
# CASE 15: Partial Rollback Tag Mutation Recovery & Post-Condition Check
# ==============================================================================
echo "=== [Case 15/16] Partial rollback tag rotation failure (web:previous fails after api:previous mutated) -> full tag recovery & ROLLBACK_INCOMPLETE check ==="
# 15a: Tagging `web:previous` fails AFTER `api:previous` already rotated -> rollback restores `api:previous` & removes `:n-2`
create_case_fixture "case15_partial_tag"
FX15A="${SUITES_TMP}/case15_partial_tag"
PREV15A="$(cat "${FX15A}/state/prev_commit")"
NEW15A="$(cat "${FX15A}/state/new_commit")"

if run_deploy_in_fixture "${FX15A}" "${NEW15A}" FAIL_TAG_WEB_PREVIOUS="1"; then
  echo "[TEST FAIL] Case 15a: expected deploy-ec2.sh to abort when rotating web:previous fails!" >&2
  exit 1
fi
assert_eq "${PREV15A}" "$(git -C "${FX15A}/app" rev-parse HEAD)" "Case 15a: HEAD remains at PREV_COMMIT"
assert_contains "${FX15A}/state/images.db" "smartlms-rollback/api:previous=sha256:0000111100001111000011110000111100001111000011110000111100001111" "Case 15a: api:previous restored back to PREEXISTING_RB_API_ID after partial rotation failure"
assert_contains "${FX15A}/state/images.db" "smartlms-rollback/web:previous=sha256:0000222200002222000022220000222200002222000022220000222200002222" "Case 15a: web:previous preserved at PREEXISTING_RB_WEB_ID"
assert_not_contains "${FX15A}/state/images.db" "smartlms-rollback/api:n-2=" "Case 15a: temporary api:n-2 removed during rollback"
assert_not_contains "${FX15A}/state/images.db" "smartlms-rollback/web:n-2=" "Case 15a: temporary web:n-2 removed during rollback"
assert_contains "${FX15A}/state/deploy.out" "[ROLLBACK_VERIFIED_OK]" "Case 15a: verified rollback logged [ROLLBACK_VERIFIED_OK]"
[[ ! -f "${FX15A}/config/deploy-in-progress.state" ]] || { echo "[TEST FAIL] Case 15a: deploy-in-progress.state must be removed after verified tag recovery!" >&2; exit 1; }

# 15b: Tagging `web:previous` fails AND restoring `api:previous` during rollback ALSO fails -> ROLLBACK_INCOMPLETE retained!
create_case_fixture "case15_tag_rbfail"
FX15B="${SUITES_TMP}/case15_tag_rbfail"
NEW15B="$(cat "${FX15B}/state/new_commit")"

if run_deploy_in_fixture "${FX15B}" "${NEW15B}" FAIL_TAG_WEB_PREVIOUS="1" FAIL_RESTORE_API_PREVIOUS="1"; then
  echo "[TEST FAIL] Case 15b: expected deploy-ec2.sh to exit non-zero!" >&2
  exit 1
fi
assert_contains "${FX15B}/state/deploy.out" "[CRITICAL: ROLLBACK_VERIFICATION_FAILED]" "Case 15b: logs [CRITICAL: ROLLBACK_VERIFICATION_FAILED]"
assert_not_contains "${FX15B}/state/deploy.out" "[ROLLBACK_VERIFIED_OK]" "Case 15b: NEVER logs [ROLLBACK_VERIFIED_OK] when tag restoration fails"
[[ -f "${FX15B}/config/deploy-in-progress.state" ]] || { echo "[TEST FAIL] Case 15b: deploy-in-progress.state must be retained on ROLLBACK_INCOMPLETE!" >&2; exit 1; }
assert_contains "${FX15B}/config/deploy-in-progress.state" "STATE_STATUS=ROLLBACK_INCOMPLETE" "Case 15b: state file marked ROLLBACK_INCOMPLETE"
assert_contains "${FX15B}/config/deploy-in-progress.state" "ROLLBACK_TAGS_MUTATION_STARTED=true" "Case 15b: state file persisted ROLLBACK_TAGS_MUTATION_STARTED=true"
echo "  -> Case 15 PASSED"

# ==============================================================================
# CASE 16: `DROP SCHEMA`, PL/pgSQL `DO` / `EXECUTE` Dynamic DDL & Spoof-Proof Approval Marker
# ==============================================================================
echo "=== [Case 16/16] DROP SCHEMA, PL/pgSQL DO / EXECUTE dynamic DDL & spoof-proof top-level -- expand-contract-approved lexer checks ==="
FX16="${SUITES_TMP}/case16"
mkdir -p "${FX16}"

printf 'DROP SCHEMA public CASCADE;\n' > "${FX16}/drop_schema.sql"
printf 'DROP SCHEMA IF EXISTS public;\n' > "${FX16}/drop_schema_if_exists.sql"
printf 'ALTER SCHEMA public RENAME TO legacy_public;\n' > "${FX16}/rename_schema.sql"
printf 'DO $$ BEGIN EXECUTE '\''DROP TABLE "User"'\''; END $$;\n' > "${FX16}/do_exec_dollar.sql"
printf 'DO $body$ BEGIN EXECUTE format('\''DROP TABLE %%I'\'', '\''users'\''); END $body$;\n' > "${FX16}/do_exec_tagged.sql"
printf 'DO '\''BEGIN EXECUTE '\'''\''TRUNCATE users'\'''\''; END'\'';\n' > "${FX16}/do_exec_single_quote.sql"
printf 'DO $$ BEGIN DROP TABLE users; END $$;\n' > "${FX16}/do_direct_drop_table.sql"
printf 'DO $$ BEGIN DROP SCHEMA public CASCADE; END $$;\n' > "${FX16}/do_direct_drop_schema.sql"

for unsafe_f in \
  drop_schema.sql \
  drop_schema_if_exists.sql \
  rename_schema.sql \
  do_exec_dollar.sql \
  do_exec_tagged.sql \
  do_exec_single_quote.sql \
  do_direct_drop_table.sql \
  do_direct_drop_schema.sql; do
  if bash "${MIGRATION_CHECK_SCRIPT}" --file "${FX16}/${unsafe_f}" >/dev/null 2>&1; then
    echo "[TEST FAIL] Case 16a: ${unsafe_f} MUST be rejected by check-migration-safety.sh!" >&2
    exit 1
  fi
done

# Spoofed `-- expand-contract-approved` inside string literal, block comment, or dollar-quoted body MUST ALL FAIL!
printf 'SELECT '\''-- expand-contract-approved'\'';\nALTER TABLE "User" DROP COLUMN "email";\n' > "${FX16}/spoof_in_string.sql"
printf '/* -- expand-contract-approved */\nALTER TABLE "User" DROP COLUMN "email";\n' > "${FX16}/spoof_in_block_cmt.sql"
printf 'DO $$ BEGIN /* -- expand-contract-approved\n -- expand-contract-approved */ NULL; END $$;\nALTER TABLE "User" DROP COLUMN "email";\n' > "${FX16}/spoof_in_dollar.sql"
printf -- '-- expand-contract-approved\nALTER TABLE "User" DROP COLUMN "email"; /* unclosed block comment\n' > "${FX16}/approved_but_malformed.sql"

for spoof_f in spoof_in_string.sql spoof_in_block_cmt.sql spoof_in_dollar.sql approved_but_malformed.sql; do
  if bash "${MIGRATION_CHECK_SCRIPT}" --file "${FX16}/${spoof_f}" >/dev/null 2>&1; then
    echo "[TEST FAIL] Case 16b: ${spoof_f} MUST fail closed (spoofed or malformed approval)!" >&2
    exit 1
  fi
done

# Genuine top-level `-- expand-contract-approved` comment & additive PL/pgSQL DO block without EXECUTE must PASS
printf -- '-- expand-contract-approved: verified phase-2 column cleanup\nALTER TABLE "User" DROP COLUMN "legacyCol";\n' > "${FX16}/true_top_approved.sql"
printf 'DO $$ BEGIN ALTER TABLE "User" ADD COLUMN "bio" TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END $$;\n' > "${FX16}/safe_additive_do.sql"

bash "${MIGRATION_CHECK_SCRIPT}" --file "${FX16}/true_top_approved.sql" >/dev/null
bash "${MIGRATION_CHECK_SCRIPT}" --file "${FX16}/safe_additive_do.sql" >/dev/null
echo "  -> Case 16 PASSED"

# ==============================================================================
# CASE 17: Executable Behavioural Test of Extracted Active SSM Command Guard
# ==============================================================================
echo "=== [Case 17/17] Executable behavioural test of extracted ci-cd.yml active SSM command guard against strict mock AWS CLI ==="
FX17="${SUITES_TMP}/case17_ssm_guard"
mkdir -p "${FX17}/bin"
GUARD_SCRIPT_17="${FX17}/extracted-active-ssm-guard.sh"

node - "$(to_node_path "${WORKFLOW_YML}")" "$(to_node_path "${GUARD_SCRIPT_17}")" <<'EOF'
const fs = require('node:fs');
const assert = require('node:assert/strict');

const wf = fs.readFileSync(process.argv[2], 'utf8');
const lines = wf.split('\n');
const beginIdx = lines.findIndex((l) => l.includes('# --- BEGIN_ACTIVE_SSM_COMMAND_GUARD ---'));
const endIdx = lines.findIndex((l) => l.includes('# --- END_ACTIVE_SSM_COMMAND_GUARD ---'));
assert.ok(beginIdx >= 0 && endIdx > beginIdx, 'Guard markers not found in ci-cd.yml');

const body = lines
  .slice(beginIdx + 1, endIdx)
  .map((l) => l.replace(/^ {10}/, ''))
  .join('\n');

fs.writeFileSync(
  process.argv[3],
  '#!/usr/bin/env bash\nset -euo pipefail\n' + body + '\n',
  'utf8',
);
EOF
chmod +x "${GUARD_SCRIPT_17}"

# Provide a lightweight Node-backed `jq` shim ONLY on developer hosts without native `jq` (Ubuntu CI uses /usr/bin/jq)
if ! command -v jq >/dev/null 2>&1; then
  cat > "${FX17}/bin/jq-shim.js" <<'NODE_JQ'
const fs = require('node:fs');
const args = process.argv.slice(2);
let flagE = false;
const argJson = {};
for (let i = 0; i < args.length; i++) {
  if (args[i] === '-e') {
    flagE = true;
  } else if (args[i] === '-rn' || args[i] === '-r' || args[i] === '-n') {
    // flags
  } else if (args[i] === '--argjson') {
    argJson[args[i + 1]] = JSON.parse(args[i + 2]);
    i += 2;
  }
}
if (flagE) {
  try {
    const raw = fs.readFileSync(0, 'utf8');
    const parsed = JSON.parse(raw);
    const ok =
      parsed !== null &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      Array.isArray(parsed.Commands);
    process.stdout.write(String(ok) + '\n');
    process.exit(ok ? 0 : 1);
  } catch {
    process.exit(4);
  }
}
const pending = Array.isArray(argJson.pending?.Commands) ? argJson.pending.Commands : [];
const executing = Array.isArray(argJson.executing?.Commands) ? argJson.executing.Commands : [];
const seen = new Map();
for (const item of [...pending, ...executing]) {
  if (item && !seen.has(item.CommandId)) {
    seen.set(item.CommandId, item);
  }
}
const cmds = Array.from(seen.values()).sort((a, b) =>
  String(a.CommandId).localeCompare(String(b.CommandId)),
);
if (cmds.length === 0) {
  process.stdout.write('\n');
} else {
  const report = cmds
    .map(
      (c) =>
        `${c.CommandId} [doc=${c.DocumentName ?? 'unknown'}, status=${c.Status ?? 'unknown'}, details=${c.StatusDetails ?? 'unknown'}, instances=${(c.InstanceIds ?? []).join(',')}]`,
    )
    .join('; ');
  process.stdout.write(report + '\n');
}
NODE_JQ
  cat > "${FX17}/bin/jq" <<EOF
#!/usr/bin/env bash
exec node "$(to_node_path "${FX17}/bin/jq-shim.js")" "\$@"
EOF
  chmod +x "${FX17}/bin/jq"
fi

# Strict mock `aws` CLI rejecting `--instance-id`, missing `AWS_MAX_ATTEMPTS=1`, and invalid ListCommands filters
cat > "${FX17}/bin/aws" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

if [[ "${AWS_MAX_ATTEMPTS:-}" != "1" ]]; then
  echo "MockAWS Error: expected AWS_MAX_ATTEMPTS=1, got '${AWS_MAX_ATTEMPTS:-}'" >&2
  exit 252
fi

if [[ "${1:-}" != "ssm" || "${2:-}" != "list-commands" ]]; then
  echo "MockAWS Error: unexpected command '$*'" >&2
  exit 253
fi
shift 2

filter_val=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --instance-id|--instance-ids|--instance-id=*|--instance-ids=*)
      echo "An error occurred (ValidationException) when calling the ListCommands operation: --instance-id cannot be combined with Status=Pending" >&2
      exit 254
      ;;
    --filters)
      filter_val="${2:-}"
      shift 2
      ;;
    --cli-connect-timeout|--cli-read-timeout|--output)
      shift 2
      ;;
    *)
      echo "An error occurred (ValidationException) when calling the ListCommands operation: unexpected flag '$1'" >&2
      exit 254
      ;;
  esac
done

case "${filter_val}" in
  "key=Status,value=Pending")
    rc="${MOCK_PENDING_EXIT:-0}"
    if [[ "${rc}" -ne 0 ]]; then
      echo "An error occurred (ThrottlingException) when calling the ListCommands operation" >&2
      exit "${rc}"
    fi
    cat "${MOCK_PENDING_FILE}"
    ;;
  "key=ExecutionStage,value=Executing")
    rc="${MOCK_EXECUTING_EXIT:-0}"
    if [[ "${rc}" -ne 0 ]]; then
      echo "An error occurred (InternalServerError) when calling the ListCommands operation" >&2
      exit "${rc}"
    fi
    cat "${MOCK_EXECUTING_FILE}"
    ;;
  *)
    echo "An error occurred (ValidationException) when calling the ListCommands operation: invalid filter '${filter_val}'" >&2
    exit 254
    ;;
esac
EOF
chmod +x "${FX17}/bin/aws"

echo '{"Commands":[]}' > "${FX17}/empty.json"
cat > "${FX17}/pending_multi.json" <<'EOF'
{
  "Commands": [
    {
      "CommandId": "11111111-aaaa-4bbb-8ccc-111111111111",
      "DocumentName": "SmartLMS-Production-Deploy",
      "Status": "Pending",
      "StatusDetails": "Pending",
      "InstanceIds": ["i-0123456789abcdef0"]
    },
    {
      "CommandId": "22222222-aaaa-4bbb-8ccc-222222222222",
      "DocumentName": "AWS-UpdateSSMAgent",
      "Status": "Pending",
      "StatusDetails": "Delayed",
      "InstanceIds": []
    }
  ]
}
EOF
cat > "${FX17}/executing_region.json" <<'EOF'
{
  "Commands": [
    {
      "CommandId": "33333333-dddd-4eee-8fff-333333333333",
      "DocumentName": "SmartLMS-Production-Deploy",
      "Status": "InProgress",
      "StatusDetails": "Cancelling",
      "InstanceIds": []
    }
  ]
}
EOF
echo '{}' > "${FX17}/malformed_no_commands.json"

# (17a) Both queries return {"Commands":[]} -> exits 0
env PATH="${FX17}/bin:${PATH}" AWS_REGION="ap-southeast-2" \
  MOCK_PENDING_FILE="${FX17}/empty.json" \
  MOCK_EXECUTING_FILE="${FX17}/empty.json" \
  bash "${GUARD_SCRIPT_17}" > "${FX17}/17a.out" 2>&1
assert_contains "${FX17}/17a.out" "Active SSM command guard OK: 0 Pending or Executing commands in region ap-southeast-2." "Case 17a: passes when 0 active commands exist"

# (17b) Pending returns multi-item .Commands array -> fails closed & reports all active CommandIds
if env PATH="${FX17}/bin:${PATH}" AWS_REGION="ap-southeast-2" \
  MOCK_PENDING_FILE="${FX17}/pending_multi.json" \
  MOCK_EXECUTING_FILE="${FX17}/empty.json" \
  bash "${GUARD_SCRIPT_17}" > "${FX17}/17b.out" 2>&1; then
  echo "[TEST FAIL] Case 17b: guard must fail closed when Status=Pending returns active commands!" >&2
  exit 1
fi
assert_contains "${FX17}/17b.out" "11111111-aaaa-4bbb-8ccc-111111111111" "Case 17b: reports first pending CommandId"
assert_contains "${FX17}/17b.out" "22222222-aaaa-4bbb-8ccc-222222222222" "Case 17b: reports second pending CommandId across full .Commands array"

# (17c) ExecutionStage=Executing returns command (even with empty InstanceIds: []) -> fails closed
if env PATH="${FX17}/bin:${PATH}" AWS_REGION="ap-southeast-2" \
  MOCK_PENDING_FILE="${FX17}/empty.json" \
  MOCK_EXECUTING_FILE="${FX17}/executing_region.json" \
  bash "${GUARD_SCRIPT_17}" > "${FX17}/17c.out" 2>&1; then
  echo "[TEST FAIL] Case 17c: guard must fail closed when ExecutionStage=Executing returns an active command!" >&2
  exit 1
fi
assert_contains "${FX17}/17c.out" "33333333-dddd-4eee-8fff-333333333333" "Case 17c: reports region-wide executing CommandId"

# (17d) AWS API error (exit 254) OR malformed JSON ({}) -> fails closed
if env PATH="${FX17}/bin:${PATH}" AWS_REGION="ap-southeast-2" \
  MOCK_PENDING_EXIT="254" \
  MOCK_PENDING_FILE="${FX17}/empty.json" \
  MOCK_EXECUTING_FILE="${FX17}/empty.json" \
  bash "${GUARD_SCRIPT_17}" > "${FX17}/17d_api_err.out" 2>&1; then
  echo "[TEST FAIL] Case 17d-1: guard must fail closed on aws ssm list-commands API error!" >&2
  exit 1
fi
assert_contains "${FX17}/17d_api_err.out" "Fail-closed: aws ssm list-commands (key=Status,value=Pending) failed." "Case 17d-1: logs fail-closed API error"

if env PATH="${FX17}/bin:${PATH}" AWS_REGION="ap-southeast-2" \
  MOCK_PENDING_FILE="${FX17}/empty.json" \
  MOCK_EXECUTING_FILE="${FX17}/malformed_no_commands.json" \
  bash "${GUARD_SCRIPT_17}" > "${FX17}/17d_bad_json.out" 2>&1; then
  echo "[TEST FAIL] Case 17d-2: guard must fail closed on malformed JSON missing .Commands array!" >&2
  exit 1
fi
assert_contains "${FX17}/17d_bad_json.out" "Fail-closed: invalid JSON payload" "Case 17d-2: logs fail-closed JSON validation error"
echo "  -> Case 17 PASSED"

# ==============================================================================
# CASE 18: `DEPLOY_ENABLE_WORKER=false|true`, Worker Health Rollback & `inspect-worker-queues.sh`
# ==============================================================================
echo "=== [Case 18/18] DEPLOY_ENABLE_WORKER=false|true toggle, worker :4001/worker/health rollback & inspect-worker-queues.sh operator tool ==="
INSPECT_QUEUES_SCRIPT="${REPO_ROOT}/docker/aws/inspect-worker-queues.sh"

# 18a: Default DEPLOY_ENABLE_WORKER=false stops a running worker and verifies stopped state
create_case_fixture "case18_worker_off"
FX18A="${SUITES_TMP}/case18_worker_off"
NEW18A="$(cat "${FX18A}/state/new_commit")"
echo "true" > "${FX18A}/state/worker_running"
echo "sha256:3333333333333333333333333333333333333333333333333333333333333333" > "${FX18A}/state/running_worker_id"
printf 'smartlms-worker=sha256:3333333333333333333333333333333333333333333333333333333333333333\n' >> "${FX18A}/state/images.db"

if ! run_deploy_in_fixture "${FX18A}" "${NEW18A}" DEPLOY_ENABLE_WORKER="false"; then
  echo "[TEST FAIL] Case 18a: deploy with DEPLOY_ENABLE_WORKER=false failed!" >&2
  cat "${FX18A}/state/deploy.out" >&2 || true
  exit 1
fi
assert_eq "false" "$(cat "${FX18A}/state/worker_running")" "Case 18a: DEPLOY_ENABLE_WORKER=false stops smart_lms_worker"
assert_contains "${FX18A}/state/deploy.out" "Verified BullMQ 'worker' remains stopped" "Case 18a: verified worker stopped log"

# 18b: DEPLOY_ENABLE_WORKER=true builds with COMPOSE_PROFILES=autograde-disabled, starts worker, and verifies :4001/worker/health
create_case_fixture "case18_worker_on"
FX18B="${SUITES_TMP}/case18_worker_on"
NEW18B="$(cat "${FX18B}/state/new_commit")"

if ! run_deploy_in_fixture "${FX18B}" "${NEW18B}" DEPLOY_ENABLE_WORKER="true"; then
  echo "[TEST FAIL] Case 18b: deploy with DEPLOY_ENABLE_WORKER=true failed!" >&2
  cat "${FX18B}/state/deploy.out" >&2 || true
  exit 1
fi
assert_eq "true" "$(cat "${FX18B}/state/worker_running")" "Case 18b: DEPLOY_ENABLE_WORKER=true starts smart_lms_worker"
assert_eq "sha256:dddd999999999999999999999999999999999999999999999999999999999999" "$(cat "${FX18B}/state/running_worker_id")" "Case 18b: running worker image updated"
assert_contains "${FX18B}/state/compose_calls.log" "worker_build_profile=autograde-disabled" "Case 18b: passes COMPOSE_PROFILES=autograde-disabled during worker build"
assert_contains "${FX18B}/state/compose_calls.log" "worker_up_profile=autograde-disabled" "Case 18b: passes COMPOSE_PROFILES=autograde-disabled during worker up"
assert_contains "${FX18B}/state/deploy.out" "Healthcheck OK: Worker (:4001/worker/health)" "Case 18b: verified :4001/worker/health"

# 18c: DEPLOY_ENABLE_WORKER=true when new worker fails :4001/worker/health -> rolls back PREV_WORKER_ID & running worker cleanly
create_case_fixture "case18_worker_rb"
FX18C="${SUITES_TMP}/case18_worker_rb"
PREV18C="$(cat "${FX18C}/state/prev_commit")"
NEW18C="$(cat "${FX18C}/state/new_commit")"
echo "true" > "${FX18C}/state/worker_running"
echo "sha256:3333333333333333333333333333333333333333333333333333333333333333" > "${FX18C}/state/running_worker_id"
printf 'smartlms-worker=sha256:3333333333333333333333333333333333333333333333333333333333333333\n' >> "${FX18C}/state/images.db"
printf 'smartlms-rollback/worker:previous=sha256:0000333300003333000033330000333300003333000033330000333300003333\n' >> "${FX18C}/state/images.db"

if run_deploy_in_fixture "${FX18C}" "${NEW18C}" DEPLOY_ENABLE_WORKER="true" FAIL_NEW_WORKER_HEALTH="1"; then
  echo "[TEST FAIL] Case 18c: expected deploy to fail when new worker healthcheck reports degraded!" >&2
  exit 1
fi
assert_eq "${PREV18C}" "$(git -C "${FX18C}/app" rev-parse HEAD)" "Case 18c: HEAD rolled back to PREV_COMMIT"
assert_eq "sha256:3333333333333333333333333333333333333333333333333333333333333333" "$(cat "${FX18C}/state/running_worker_id")" "Case 18c: running worker container restored to PREV_WORKER_ID"
assert_contains "${FX18C}/state/images.db" "smartlms-rollback/worker:previous=sha256:0000333300003333000033330000333300003333000033330000333300003333" "Case 18c: worker:previous tag restored from :n-2"
assert_contains "${FX18C}/state/deploy.out" "[ROLLBACK_VERIFIED_OK]" "Case 18c: verified rollback logged [ROLLBACK_VERIFIED_OK]"

# 18d: Behavioural test of official BullMQ inspect-worker-queues.sh wrapper (zero raw Redis, zero --drain-waiting, zero password leak)
FX18D="${SUITES_TMP}/case18_queues"
mkdir -p "${FX18D}/state" "${FX18D}/config" "${FX18D}/bin"

cat > "${FX18D}/bin/mock-docker.sh" <<'EOF'
#!/usr/bin/env bash
echo "docker $*"
EOF
chmod +x "${FX18D}/bin/mock-docker.sh"

cat > "${FX18D}/config/compose.sh" <<EOF
#!/usr/bin/env bash
set -euo pipefail
echo "compose \$*" >> "${FX18D}/state/compose_calls.log"
echo "=== Smart LMS BullMQ Queue Snapshot (API=BullMQ, Redis DB=1, prefix=bull) ==="
echo "TOTALS: wait=3 | active=0 | delayed=0 | failed=0"
EOF
chmod 700 "${FX18D}/config/compose.sh"

# --drain-waiting MUST ALWAYS be rejected (even with --confirm) to protect student submissions
if env SMARTLMS_TEST_MODE="1" SMARTLMS_DOCKER_CMD="${FX18D}/bin/mock-docker.sh" \
  COMPOSE_WRAPPER="${FX18D}/config/compose.sh" \
  bash "${INSPECT_QUEUES_SCRIPT}" --drain-waiting --confirm > "${FX18D}/drain_blocked.out" 2>&1; then
  echo "[TEST FAIL] Case 18d: --drain-waiting must be rejected even with --confirm!" >&2
  exit 1
fi
assert_contains "${FX18D}/drain_blocked.out" "Bulk queue draining (--drain-waiting) is disabled" "Case 18d: refuses bulk queue draining"

env SMARTLMS_TEST_MODE="1" SMARTLMS_DOCKER_CMD="${FX18D}/bin/mock-docker.sh" \
  COMPOSE_WRAPPER="${FX18D}/config/compose.sh" \
  bash "${INSPECT_QUEUES_SCRIPT}" --status > "${FX18D}/status1.out" 2>&1
assert_contains "${FX18D}/status1.out" "API=BullMQ" "Case 18d: delegates to official BullMQ API CLI"
assert_contains "${FX18D}/state/compose_calls.log" "exec -T api node dist/queues/inspect-queues.cli.js --status" "Case 18d: invokes inspect-queues.cli.js inside api container"
assert_not_contains "${FX18D}/state/compose_calls.log" "REDIS_PASSWORD" "Case 18d: never passes REDIS_PASSWORD on CLI args"
assert_not_contains "${FX18D}/state/compose_calls.log" "redis-cli" "Case 18d: zero raw redis-cli invocations"

# 18e: Compose project mismatch rejected pre-flight
create_case_fixture "case18_project_mismatch"
FX18E="${SUITES_TMP}/case18_project_mismatch"
NEW18E="$(cat "${FX18E}/state/new_commit")"
if run_deploy_in_fixture "${FX18E}" "${NEW18E}" MOCK_API_COMPOSE_PROJECT="wrong-project"; then
  echo "[TEST FAIL] Case 18e: expected deploy to reject Compose project mismatch!" >&2
  exit 1
fi
assert_contains "${FX18E}/state/deploy.out" "[PREFLIGHT: COMPOSE_PROJECT_MISMATCH]" "Case 18e: rejects mismatched Compose project label"

# 18f: Worker rollout pauses queues BEFORE stopping/updating worker and keeps gitea-autograde paused when DEPLOY_ENABLE_GITEA_AUTOGRADE=false
create_case_fixture "case18_business_only"
FX18F="${SUITES_TMP}/case18_business_only"
NEW18F="$(cat "${FX18F}/state/new_commit")"
echo "true" > "${FX18F}/state/worker_running"
echo "sha256:3333333333333333333333333333333333333333333333333333333333333333" > "${FX18F}/state/running_worker_id"
printf 'smartlms-worker=sha256:3333333333333333333333333333333333333333333333333333333333333333\n' >> "${FX18F}/state/images.db"
echo '{"status":"ok","autogradeEnabled":false}' > "${FX18F}/state/worker_health_body"
if ! run_deploy_in_fixture "${FX18F}" "${NEW18F}" DEPLOY_ENABLE_WORKER="true" DEPLOY_ENABLE_GITEA_AUTOGRADE="false"; then
  echo "[TEST FAIL] Case 18f: business-only worker rollout failed!" >&2
  cat "${FX18F}/state/deploy.out" >&2 || true
  exit 1
fi
assert_contains "${FX18F}/state/compose_calls.log" "inspect-queues.cli.js --pause-all" "Case 18f: pauses queues via BullMQ API before worker update"
assert_contains "${FX18F}/state/compose_calls.log" "inspect-queues.cli.js --resume-business" "Case 18f: resumes 4 business queues only"
assert_contains "${FX18F}/state/compose_calls.log" "inspect-queues.cli.js --pause --queue gitea-autograde" "Case 18f: keeps gitea-autograde explicitly paused"
echo "  -> Case 18 PASSED"

# ==============================================================================
# CASE 19: TASK 4 Hardening — Persisted QUEUES_PAUSED_BY_DEPLOY Recovery & Fail-Closed Labels/Image IDs
# ==============================================================================
echo "=== [Case 19/19] Persisted QUEUES_PAUSED_BY_DEPLOY recovery keeps gitea-autograde paused; missing worker project label fails closed ==="

# 19a: --recover-interrupted with QUEUES_PAUSED_BY_DEPLOY=true and PREV_WORKER_WAS_RUNNING=true resumes business queues & keeps gitea-autograde paused
create_case_fixture "case19_queue_recover"
FX19A="${SUITES_TMP}/case19_queue_recover"
PREV19A="$(cat "${FX19A}/state/prev_commit")"
NEW19A="$(cat "${FX19A}/state/new_commit")"
echo "true" > "${FX19A}/state/worker_running"
echo "sha256:3333333333333333333333333333333333333333333333333333333333333333" > "${FX19A}/state/running_worker_id"
printf 'smartlms-worker=sha256:3333333333333333333333333333333333333333333333333333333333333333\n' >> "${FX19A}/state/images.db"
printf 'smartlms-rollback/worker:previous=sha256:0000333300003333000033330000333300003333000033330000333300003333\n' >> "${FX19A}/state/images.db"

cat > "${FX19A}/config/deploy-in-progress.state" <<EOF
STATE_STATUS=IN_PROGRESS
PHASE=CONTAINERS_UPDATING
PREV_COMMIT=${PREV19A}
TARGET_COMMIT=${NEW19A}
PREV_API_ID=sha256:1111111111111111111111111111111111111111111111111111111111111111
PREV_API_TAG=smart_lms-api
PREV_WEB_ID=sha256:2222222222222222222222222222222222222222222222222222222222222222
PREV_WEB_TAG=smart_lms-web
PREV_WORKER_ID=sha256:3333333333333333333333333333333333333333333333333333333333333333
PREV_WORKER_TAG=smartlms-worker
PREV_WORKER_WAS_RUNNING=true
PREEXISTING_RB_API_ID=sha256:0000111100001111000011110000111100001111000011110000111100001111
PREEXISTING_RB_WEB_ID=sha256:0000222200002222000022220000222200002222000022220000222200002222
PREEXISTING_RB_WORKER_ID=sha256:0000333300003333000033330000333300003333000033330000333300003333
HAD_RUNTIME_API_DOCKERFILE=0
PRE_RUNTIME_API_DF_SHA=
HAD_RUNTIME_WEB_DOCKERFILE=0
PRE_RUNTIME_WEB_DF_SHA=
BACKUP_FILE=${FX19A}/backups/dummy.sql.gz
ROLLBACK_TAGS_MUTATION_STARTED=false
ROLLBACK_TAGS_ROTATED=false
QUEUES_PAUSED_BY_DEPLOY=true
MIGRATION_PHASE_STARTED=false
MIGRATION_IN_FLIGHT=false
MIGRATION_APPLIED=false
CONTAINERS_TOUCHED=true
EOF

if ! run_deploy_in_fixture "${FX19A}" "--recover-interrupted" DEPLOY_ENABLE_GITEA_AUTOGRADE="false"; then
  echo "[TEST FAIL] Case 19a: --recover-interrupted failed restoring paused business queues!" >&2
  cat "${FX19A}/state/deploy.out" >&2 || true
  exit 1
fi
assert_contains "${FX19A}/state/compose_calls.log" "inspect-queues.cli.js --resume-business" "Case 19a: restores QUEUES_PAUSED_BY_DEPLOY and resumes 4 business queues"
assert_contains "${FX19A}/state/compose_calls.log" "inspect-queues.cli.js --pause --queue gitea-autograde" "Case 19a: keeps gitea-autograde paused after interrupted recovery"
assert_contains "${FX19A}/state/deploy.out" "[ROLLBACK_VERIFIED_OK]" "Case 19a: verified recovery OK"

# 19b: Empty/missing com.docker.compose.project label on smart_lms_worker fails closed
create_case_fixture "case19_empty_worker_proj"
FX19B="${SUITES_TMP}/case19_empty_worker_proj"
NEW19B="$(cat "${FX19B}/state/new_commit")"
if run_deploy_in_fixture "${FX19B}" "${NEW19B}" DEPLOY_ENABLE_WORKER="true" MOCK_WORKER_COMPOSE_PROJECT=""; then
  echo "[TEST FAIL] Case 19b: expected deploy to fail closed when smart_lms_worker Compose project label is empty!" >&2
  exit 1
fi
assert_contains "${FX19B}/state/deploy.out" "Compose project missing or mismatch" "Case 19b: fails closed on empty worker Compose project label"

echo "  -> Case 19 PASSED"

# ==============================================================================
# CASE 20: Worker Image Name Parity (smartlms-worker) & Compose Runner Wiring
# ==============================================================================
echo "=== [Case 20/20] smartlms-worker image name parity (build/GHCR/rollback) & docker-compose.yml private runner wiring ==="
if grep -Fq "smart_lms-worker" "${DEPLOY_SCRIPT}"; then
  echo "[TEST FAIL] Case 20a: deploy-ec2.sh still contains legacy 'smart_lms-worker' reference!" >&2
  exit 1
fi
assert_contains "${DEPLOY_SCRIPT}" 'DEFAULT_WORKER_IMAGE_TAG="${DEFAULT_WORKER_IMAGE_TAG:-${EXPECTED_COMPOSE_PROJECT}-worker}"' "Case 20a: derives worker image tag from EXPECTED_COMPOSE_PROJECT (smartlms-worker)"

# Verify docker-compose.yml keeps worker/autograde disabled by default, no docker.sock, no public 4100, and sets private runner wiring
node - "$(to_node_path "${REPO_ROOT}/docker-compose.yml")" <<'EOF'
const fs = require('node:fs');
const assert = require('node:assert/strict');
const yml = fs.readFileSync(process.argv[2], 'utf8');
const workerStart = yml.indexOf('\n  worker:');
const webStart = yml.indexOf('\n  web:');
assert.ok(workerStart > 0 && webStart > workerStart, 'Could not locate worker service block');
const workerBlock = yml.slice(workerStart, webStart);

assert.equal(workerBlock.includes('docker.sock'), false, 'worker must NEVER mount docker.sock');
assert.equal(/\bports:\s*/.test(workerBlock), false, 'worker must NOT publish ports');
assert.equal(yml.includes('4100:4100'), false, 'port 4100 must NEVER be published publicly');
assert.ok(workerBlock.includes('ENABLE_GITEA_AUTOGRADE: "${ENABLE_GITEA_AUTOGRADE:-false}"'), 'ENABLE_GITEA_AUTOGRADE must default to false');
assert.ok(workerBlock.includes('AUTOGRADE_SANDBOX_MODE: "${AUTOGRADE_SANDBOX_MODE:-disabled}"'), 'AUTOGRADE_SANDBOX_MODE must default to disabled');
assert.ok(workerBlock.includes('AUTOGRADE_RUNNER_URL: "${AUTOGRADE_RUNNER_URL:-}"'), 'worker must forward AUTOGRADE_RUNNER_URL');
assert.ok(workerBlock.includes('AUTOGRADE_RUNNER_AUTH_TOKEN: "${AUTOGRADE_RUNNER_AUTH_TOKEN:-}"'), 'worker must forward AUTOGRADE_RUNNER_AUTH_TOKEN');
assert.ok(workerBlock.includes('"host.docker.internal:host-gateway"'), 'worker must configure host.docker.internal:host-gateway');
EOF

echo "  -> Case 20 PASSED"

# ==============================================================================
# CASE 21: Workflow #56 Hotfix — Force-Recreate, Canonical Tag, Pre-Deploy Autograde State & Fail-Closed Health
# ==============================================================================
echo "=== [Case 21/21] Workflow #56 hotfix: --force-recreate/--pull never, canonical smartlms-worker tag, pre-deploy autogradeEnabled restore & legacy state ==="

# 21a: Pre-deploy autogradeEnabled=false + failed deploy with DEPLOY_ENABLE_GITEA_AUTOGRADE=true
#      -> rollback MUST recreate with --force-recreate --no-deps --no-build --pull never,
#         restore ENABLE_GITEA_AUTOGRADE=false, resume 4 business queues, and pause gitea-autograde
create_case_fixture "case21_rb_false"
FX21A="${SUITES_TMP}/case21_rb_false"
NEW21A="$(cat "${FX21A}/state/new_commit")"
echo "true" > "${FX21A}/state/worker_running"
echo "sha256:3333333333333333333333333333333333333333333333333333333333333333" > "${FX21A}/state/running_worker_id"
echo '{"status":"ok","autogradeEnabled":false}' > "${FX21A}/state/worker_health_body"
printf 'smartlms-worker=sha256:3333333333333333333333333333333333333333333333333333333333333333\n' >> "${FX21A}/state/images.db"
printf 'smartlms-rollback/worker:previous=sha256:0000333300003333000033330000333300003333000033330000333300003333\n' >> "${FX21A}/state/images.db"

if run_deploy_in_fixture "${FX21A}" "${NEW21A}" DEPLOY_ENABLE_WORKER="true" DEPLOY_ENABLE_GITEA_AUTOGRADE="true" FAIL_NEW_WORKER_HEALTH="1"; then
  echo "[TEST FAIL] Case 21a: expected deploy to fail when new worker healthcheck fails!" >&2
  exit 1
fi
assert_contains "${FX21A}/state/compose_calls.log" "worker_up_args=-d --force-recreate --no-deps --no-build --pull never worker" "Case 21a: uses --force-recreate --no-deps --no-build --pull never"
assert_contains "${FX21A}/state/compose_calls.log" "inspect-queues.cli.js --resume-business" "Case 21a: resumes 4 business queues per pre-deploy state (false)"
assert_contains "${FX21A}/state/compose_calls.log" "inspect-queues.cli.js --pause --queue gitea-autograde" "Case 21a: keeps gitea-autograde paused per pre-deploy state (false)"
assert_not_contains "${FX21A}/state/compose_calls.log" "inspect-queues.cli.js --resume-all" "Case 21a: MUST NOT call --resume-all from failed deploy flag"
assert_eq "sha256:3333333333333333333333333333333333333333333333333333333333333333" "$(cat "${FX21A}/state/running_worker_id")" "Case 21a: running worker recreated to PREV_WORKER_ID"
assert_contains "${FX21A}/state/deploy.out" "autogradeEnabled=false" "Case 21a: verifies pre-deploy autogradeEnabled=false"
assert_contains "${FX21A}/state/deploy.out" "[ROLLBACK_VERIFIED_OK]" "Case 21a: rollback verified OK"

# 21b: Pre-deploy autogradeEnabled=true + failed deploy with DEPLOY_ENABLE_GITEA_AUTOGRADE=false
#      -> rollback MUST restore ENABLE_GITEA_AUTOGRADE=true and call --resume-all
create_case_fixture "case21_rb_true"
FX21B="${SUITES_TMP}/case21_rb_true"
NEW21B="$(cat "${FX21B}/state/new_commit")"
echo "true" > "${FX21B}/state/worker_running"
echo "sha256:3333333333333333333333333333333333333333333333333333333333333333" > "${FX21B}/state/running_worker_id"
echo '{"status":"ok","autogradeEnabled":true}' > "${FX21B}/state/worker_health_body"
printf 'smartlms-worker=sha256:3333333333333333333333333333333333333333333333333333333333333333\n' >> "${FX21B}/state/images.db"
printf 'smartlms-rollback/worker:previous=sha256:0000333300003333000033330000333300003333000033330000333300003333\n' >> "${FX21B}/state/images.db"

if run_deploy_in_fixture "${FX21B}" "${NEW21B}" DEPLOY_ENABLE_WORKER="true" DEPLOY_ENABLE_GITEA_AUTOGRADE="false" FAIL_NEW_WORKER_HEALTH="1"; then
  echo "[TEST FAIL] Case 21b: expected deploy to fail when new worker healthcheck fails!" >&2
  exit 1
fi
assert_contains "${FX21B}/state/compose_calls.log" "inspect-queues.cli.js --resume-all" "Case 21b: resumes all 5 queues per pre-deploy state (true)"
assert_not_contains "${FX21B}/state/compose_calls.log" "inspect-queues.cli.js --resume-business" "Case 21b: MUST NOT downgrade to --resume-business"
assert_contains "${FX21B}/state/deploy.out" "autogradeEnabled=true" "Case 21b: verifies pre-deploy autogradeEnabled=true"
assert_contains "${FX21B}/state/deploy.out" "[ROLLBACK_VERIFIED_OK]" "Case 21b: rollback verified OK"

# 21c: Persisted PREV_WORKER_TAG set to image ID (sha256:...) or digest (@sha256:...) normalizes to smartlms-worker
create_case_fixture "case21_tag_norm"
FX21C="${SUITES_TMP}/case21_tag_norm"
PREV21C="$(cat "${FX21C}/state/prev_commit")"
NEW21C="$(cat "${FX21C}/state/new_commit")"
echo "true" > "${FX21C}/state/worker_running"
echo "sha256:3333333333333333333333333333333333333333333333333333333333333333" > "${FX21C}/state/running_worker_id"
printf 'smartlms-worker=sha256:3333333333333333333333333333333333333333333333333333333333333333\n' >> "${FX21C}/state/images.db"
printf 'smartlms-rollback/worker:previous=sha256:0000333300003333000033330000333300003333000033330000333300003333\n' >> "${FX21C}/state/images.db"

cat > "${FX21C}/config/deploy-in-progress.state" <<EOF
STATE_STATUS=IN_PROGRESS
PHASE=CONTAINERS_UPDATING
PREV_COMMIT=${PREV21C}
TARGET_COMMIT=${NEW21C}
PREV_API_ID=sha256:1111111111111111111111111111111111111111111111111111111111111111
PREV_API_TAG=smart_lms-api
PREV_WEB_ID=sha256:2222222222222222222222222222222222222222222222222222222222222222
PREV_WEB_TAG=smart_lms-web
PREV_WORKER_ID=sha256:3333333333333333333333333333333333333333333333333333333333333333
PREV_WORKER_TAG=ghcr.io/nguyenduchuywork23-sudo/smart_lms/worker@sha256:3333333333333333333333333333333333333333333333333333333333333333
PREV_WORKER_WAS_RUNNING=true
PREV_WORKER_AUTOGRADE_ENABLED=false
PREEXISTING_RB_API_ID=sha256:0000111100001111000011110000111100001111000011110000111100001111
PREEXISTING_RB_WEB_ID=sha256:0000222200002222000022220000222200002222000022220000222200002222
PREEXISTING_RB_WORKER_ID=sha256:0000333300003333000033330000333300003333000033330000333300003333
HAD_RUNTIME_API_DOCKERFILE=0
PRE_RUNTIME_API_DF_SHA=
HAD_RUNTIME_WEB_DOCKERFILE=0
PRE_RUNTIME_WEB_DF_SHA=
BACKUP_FILE=${FX21C}/backups/dummy.sql.gz
ROLLBACK_TAGS_MUTATION_STARTED=false
ROLLBACK_TAGS_ROTATED=false
QUEUES_PAUSED_BY_DEPLOY=true
MIGRATION_PHASE_STARTED=false
MIGRATION_IN_FLIGHT=false
MIGRATION_APPLIED=false
CONTAINERS_TOUCHED=true
EOF

if ! run_deploy_in_fixture "${FX21C}" "--recover-interrupted"; then
  echo "[TEST FAIL] Case 21c: digest PREV_WORKER_TAG should normalize to smartlms-worker!" >&2
  cat "${FX21C}/state/deploy.out" >&2 || true
  exit 1
fi
assert_contains "${FX21C}/state/docker_calls.log" "tag sha256:3333333333333333333333333333333333333333333333333333333333333333 smartlms-worker" "Case 21c: restores canonical smartlms-worker tag"
assert_not_contains "${FX21C}/state/docker_calls.log" "worker@sha256:" "Case 21c: never passes digest as docker tag target"

# 21d: Missing autogradeEnabled field on /worker/health fails closed during rollout (and triggers rollback)
create_case_fixture "case21_missing_ag"
FX21D="${SUITES_TMP}/case21_missing_ag"
NEW21D="$(cat "${FX21D}/state/new_commit")"
echo "true" > "${FX21D}/state/worker_running"
echo "sha256:3333333333333333333333333333333333333333333333333333333333333333" > "${FX21D}/state/running_worker_id"
echo '{"status":"ok","autogradeEnabled":false}' > "${FX21D}/state/worker_health_body"
printf 'smartlms-worker=sha256:3333333333333333333333333333333333333333333333333333333333333333\n' >> "${FX21D}/state/images.db"
printf 'smartlms-rollback/worker:previous=sha256:0000333300003333000033330000333300003333000033330000333300003333\n' >> "${FX21D}/state/images.db"

if run_deploy_in_fixture "${FX21D}" "${NEW21D}" DEPLOY_ENABLE_WORKER="true" DEPLOY_ENABLE_GITEA_AUTOGRADE="true" SIMULATE_MISSING_AUTOGRADE_FIELD="1"; then
  echo "[TEST FAIL] Case 21d: verify_worker_healthy must fail closed when autogradeEnabled field is missing!" >&2
  exit 1
fi
assert_contains "${FX21D}/state/deploy.out" "missing or mismatched autogradeEnabled" "Case 21d: logs missing or mismatched autogradeEnabled"
assert_contains "${FX21D}/state/deploy.out" "[ROLLBACK_VERIFIED_OK]" "Case 21d: rolls back cleanly to pre-deploy worker state"

# 21e: Invalid persisted PREV_WORKER_AUTOGRADE_ENABLED fails closed with ROLLBACK_INCOMPLETE
create_case_fixture "case21_bad_state"
FX21E="${SUITES_TMP}/case21_bad_state"
PREV21E="$(cat "${FX21E}/state/prev_commit")"
NEW21E="$(cat "${FX21E}/state/new_commit")"
echo "true" > "${FX21E}/state/worker_running"
echo "sha256:3333333333333333333333333333333333333333333333333333333333333333" > "${FX21E}/state/running_worker_id"
printf 'smartlms-worker=sha256:3333333333333333333333333333333333333333333333333333333333333333\n' >> "${FX21E}/state/images.db"
cat > "${FX21E}/config/deploy-in-progress.state" <<EOF
STATE_STATUS=IN_PROGRESS
PHASE=CONTAINERS_UPDATING
PREV_COMMIT=${PREV21E}
TARGET_COMMIT=${NEW21E}
PREV_API_ID=sha256:1111111111111111111111111111111111111111111111111111111111111111
PREV_API_TAG=smart_lms-api
PREV_WEB_ID=sha256:2222222222222222222222222222222222222222222222222222222222222222
PREV_WEB_TAG=smart_lms-web
PREV_WORKER_ID=sha256:3333333333333333333333333333333333333333333333333333333333333333
PREV_WORKER_TAG=smartlms-worker
PREV_WORKER_WAS_RUNNING=true
PREV_WORKER_AUTOGRADE_ENABLED=invalid
PREEXISTING_RB_API_ID=sha256:0000111100001111000011110000111100001111000011110000111100001111
PREEXISTING_RB_WEB_ID=sha256:0000222200002222000022220000222200002222000022220000222200002222
PREEXISTING_RB_WORKER_ID=sha256:0000333300003333000033330000333300003333000033330000333300003333
HAD_RUNTIME_API_DOCKERFILE=0
PRE_RUNTIME_API_DF_SHA=
HAD_RUNTIME_WEB_DOCKERFILE=0
PRE_RUNTIME_WEB_DF_SHA=
BACKUP_FILE=${FX21E}/backups/dummy.sql.gz
ROLLBACK_TAGS_MUTATION_STARTED=false
ROLLBACK_TAGS_ROTATED=false
QUEUES_PAUSED_BY_DEPLOY=true
MIGRATION_PHASE_STARTED=false
MIGRATION_IN_FLIGHT=false
MIGRATION_APPLIED=false
CONTAINERS_TOUCHED=true
EOF

if run_deploy_in_fixture "${FX21E}" "--recover-interrupted"; then
  echo "[TEST FAIL] Case 21e: invalid PREV_WORKER_AUTOGRADE_ENABLED must fail closed!" >&2
  exit 1
fi
assert_contains "${FX21E}/state/deploy.out" "invalid persisted PREV_WORKER_AUTOGRADE_ENABLED" "Case 21e: reports invalid persisted flag"
assert_contains "${FX21E}/state/deploy.out" "[CRITICAL: ROLLBACK_VERIFICATION_FAILED]" "Case 21e: marks ROLLBACK_INCOMPLETE"

# 21f: Legacy persisted state missing PREV_WORKER_AUTOGRADE_ENABLED defaults safely to false (keeps gitea-autograde paused)
create_case_fixture "case21_legacy_state"
FX21F="${SUITES_TMP}/case21_legacy_state"
PREV21F="$(cat "${FX21F}/state/prev_commit")"
NEW21F="$(cat "${FX21F}/state/new_commit")"
echo "true" > "${FX21F}/state/worker_running"
echo "sha256:3333333333333333333333333333333333333333333333333333333333333333" > "${FX21F}/state/running_worker_id"
printf 'smartlms-worker=sha256:3333333333333333333333333333333333333333333333333333333333333333\n' >> "${FX21F}/state/images.db"
printf 'smartlms-rollback/worker:previous=sha256:0000333300003333000033330000333300003333000033330000333300003333\n' >> "${FX21F}/state/images.db"

cat > "${FX21F}/config/deploy-in-progress.state" <<EOF
STATE_STATUS=IN_PROGRESS
PHASE=CONTAINERS_UPDATING
PREV_COMMIT=${PREV21F}
TARGET_COMMIT=${NEW21F}
PREV_API_ID=sha256:1111111111111111111111111111111111111111111111111111111111111111
PREV_API_TAG=smart_lms-api
PREV_WEB_ID=sha256:2222222222222222222222222222222222222222222222222222222222222222
PREV_WEB_TAG=smart_lms-web
PREV_WORKER_ID=sha256:3333333333333333333333333333333333333333333333333333333333333333
PREV_WORKER_TAG=smartlms-worker
PREV_WORKER_WAS_RUNNING=true
PREEXISTING_RB_API_ID=sha256:0000111100001111000011110000111100001111000011110000111100001111
PREEXISTING_RB_WEB_ID=sha256:0000222200002222000022220000222200002222000022220000222200002222
PREEXISTING_RB_WORKER_ID=sha256:0000333300003333000033330000333300003333000033330000333300003333
HAD_RUNTIME_API_DOCKERFILE=0
PRE_RUNTIME_API_DF_SHA=
HAD_RUNTIME_WEB_DOCKERFILE=0
PRE_RUNTIME_WEB_DF_SHA=
BACKUP_FILE=${FX21F}/backups/dummy.sql.gz
ROLLBACK_TAGS_MUTATION_STARTED=false
ROLLBACK_TAGS_ROTATED=false
QUEUES_PAUSED_BY_DEPLOY=true
MIGRATION_PHASE_STARTED=false
MIGRATION_IN_FLIGHT=false
MIGRATION_APPLIED=false
CONTAINERS_TOUCHED=true
EOF

if ! run_deploy_in_fixture "${FX21F}" "--recover-interrupted" DEPLOY_ENABLE_GITEA_AUTOGRADE="true"; then
  echo "[TEST FAIL] Case 21f: legacy persisted state without PREV_WORKER_AUTOGRADE_ENABLED should recover conservatively with false!" >&2
  cat "${FX21F}/state/deploy.out" >&2 || true
  exit 1
fi
assert_contains "${FX21F}/state/deploy.out" "Legacy persisted deploy state is missing PREV_WORKER_AUTOGRADE_ENABLED" "Case 21f: warns on legacy state"
assert_contains "${FX21F}/state/compose_calls.log" "inspect-queues.cli.js --resume-business" "Case 21f: resumes 4 business queues"
assert_contains "${FX21F}/state/compose_calls.log" "inspect-queues.cli.js --pause --queue gitea-autograde" "Case 21f: keeps gitea-autograde paused"
assert_contains "${FX21F}/state/deploy.out" "[ROLLBACK_VERIFIED_OK]" "Case 21f: verified legacy recovery OK"

echo "  -> Case 21 PASSED"

echo ""
echo "ALL 21 DEPLOY, ROLLBACK, WORKER-TOGGLE, MIGRATION-SAFETY, DB-IDENTITY, SSM ACTIVE-GUARD, QUEUE-RECOVERY, RUNNER-WIRING & HOTFIX-56 TEST CASES PASSED!"
