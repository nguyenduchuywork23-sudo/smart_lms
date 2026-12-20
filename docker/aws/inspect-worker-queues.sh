#!/usr/bin/env bash
# ==============================================================================
# Smart LMS — BullMQ Redis Queue Backlog Inspector & Pre-Activation Operator Tool
# ==============================================================================
# Inspects all 5 canonical BullMQ queues in Redis DB 1 (`REDIS_QUEUE_DB:-1`)
# without exposing credentials in `ps`, stdout, or shell traces (`set +x`).
#
# Usage:
#   bash docker/aws/inspect-worker-queues.sh                 # Read-only status
#   bash docker/aws/inspect-worker-queues.sh --status        # Read-only status
#   bash docker/aws/inspect-worker-queues.sh --pause-all     # Pause all 5 queues
#   bash docker/aws/inspect-worker-queues.sh --resume-all    # Resume all 5 queues
#   bash docker/aws/inspect-worker-queues.sh --drain-waiting --confirm
# ==============================================================================
set -Eeuo pipefail
set +x

COMPOSE_WRAPPER="${COMPOSE_WRAPPER:-/home/ubuntu/.config/smartlms/compose.sh}"
PROD_ENV_FILE="${PROD_ENV_FILE:-/home/ubuntu/.config/smartlms/production.env}"
BULL_PREFIX="${BULLMQ_PREFIX:-bull}"
QUEUE_DB="${REDIS_QUEUE_DB:-1}"

CANONICAL_QUEUES=(
  "gitea-autograde"
  "submission-integrity"
  "curriculum-unlock"
  "telemetry-rollup"
  "academic-workflows"
)

MODE="status"
CONFIRMED="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --status)
      MODE="status"
      shift
      ;;
    --pause-all)
      MODE="pause-all"
      shift
      ;;
    --resume-all)
      MODE="resume-all"
      shift
      ;;
    --drain-waiting)
      MODE="drain-waiting"
      shift
      ;;
    --confirm)
      CONFIRMED="true"
      shift
      ;;
    -h|--help)
      echo "Usage: inspect-worker-queues.sh [--status | --pause-all | --resume-all | --drain-waiting --confirm]"
      exit 0
      ;;
    *)
      echo "ERROR: Unknown option '$1'. Expected --status, --pause-all, --resume-all, or --drain-waiting --confirm." >&2
      exit 1
      ;;
  esac
done

if [[ "${MODE}" == "drain-waiting" && "${CONFIRMED}" != "true" ]]; then
  echo "ERROR: --drain-waiting is destructive and requires explicit '--confirm' flag." >&2
  exit 1
fi

if [[ ! "${QUEUE_DB}" =~ ^[0-9]+$ ]]; then
  echo "ERROR: Invalid REDIS_QUEUE_DB '${QUEUE_DB}' (expected non-negative integer)." >&2
  exit 1
fi

if [[ ! "${BULL_PREFIX}" =~ ^[a-zA-Z0-9_:-]+$ ]]; then
  echo "ERROR: Invalid BULLMQ_PREFIX '${BULL_PREFIX}'." >&2
  exit 1
fi

docker_cmd() {
  if [[ "${SMARTLMS_TEST_MODE:-0}" == "1" ]] && [[ -n "${SMARTLMS_DOCKER_CMD:-}" ]]; then
    "${SMARTLMS_DOCKER_CMD}" "$@"
  elif command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    docker "$@"
  else
    sudo -n docker "$@"
  fi
}

# Read REDIS_PASSWORD from PROD_ENV_FILE only if present on host and needed as fallback;
# inside smart_lms_redis, --requirepass is also inspectable or passed via REDIS_PASSWORD env.
RESOLVED_REDIS_PASS="${REDIS_PASSWORD:-}"
if [[ -z "${RESOLVED_REDIS_PASS}" && -f "${PROD_ENV_FILE}" && -r "${PROD_ENV_FILE}" ]]; then
  RESOLVED_REDIS_PASS="$(
    grep -E '^[[:space:]]*REDIS_PASSWORD=' "${PROD_ENV_FILE}" \
      | tail -n 1 \
      | cut -d '=' -f 2- \
      | tr -d '\r' \
      | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//" \
      || true
  )"
fi

run_redis_script() {
  local sh_payload="$1"
  if [[ -x "${COMPOSE_WRAPPER}" ]]; then
    "${COMPOSE_WRAPPER}" exec -T -e "SMARTLMS_CLI_AUTH=${RESOLVED_REDIS_PASS}" redis sh -c "${sh_payload}"
  else
    docker_cmd exec -i -e "SMARTLMS_CLI_AUTH=${RESOLVED_REDIS_PASS}" smart_lms_redis sh -c "${sh_payload}"
  fi
}

format_epoch_ms() {
  local raw_ms="$1"
  if [[ -z "${raw_ms}" || ! "${raw_ms}" =~ ^[0-9]+$ ]]; then
    printf 'none'
    return 0
  fi
  local sec=$(( raw_ms / 1000 ))
  if date -u -d "@${sec}" '+%Y-%m-%dT%H:%M:%SZ' >/dev/null 2>&1; then
    date -u -d "@${sec}" '+%Y-%m-%dT%H:%M:%SZ'
  elif date -u -r "${sec}" '+%Y-%m-%dT%H:%M:%SZ' >/dev/null 2>&1; then
    date -u -r "${sec}" '+%Y-%m-%dT%H:%M:%SZ'
  else
    printf '%sms' "${raw_ms}"
  fi
}

redis_Auth_Prelude='
set -eu
if [ -n "${SMARTLMS_CLI_AUTH:-}" ]; then
  export REDISCLI_AUTH="${SMARTLMS_CLI_AUTH}"
else
  proc_pass="$(tr "\0" "\n" < /proc/1/cmdline 2>/dev/null | awk "/^--requirepass$/{getline; print; exit}" || true)"
  if [ -n "${proc_pass}" ]; then
    export REDISCLI_AUTH="${proc_pass}"
  fi
fi
unset SMARTLMS_CLI_AUTH
'

if [[ "${MODE}" == "pause-all" ]]; then
  for q in "${CANONICAL_QUEUES[@]}"; do
    run_redis_script "${redis_Auth_Prelude}
      if [ \"\$(redis-cli -n ${QUEUE_DB} --raw EXISTS ${BULL_PREFIX}:${q}:wait)\" = \"1\" ]; then
        while :; do
          jid=\"\$(redis-cli -n ${QUEUE_DB} --raw RPOPLPUSH ${BULL_PREFIX}:${q}:wait ${BULL_PREFIX}:${q}:paused)\"
          [ -z \"\${jid}\" ] && break
        done
      fi
      redis-cli -n ${QUEUE_DB} --raw HSET ${BULL_PREFIX}:${q}:meta paused 1 >/dev/null
    "
  done
  echo "[smartlms-queues] Paused all 5 BullMQ queues in Redis DB ${QUEUE_DB}."
elif [[ "${MODE}" == "resume-all" ]]; then
  for q in "${CANONICAL_QUEUES[@]}"; do
    run_redis_script "${redis_Auth_Prelude}
      if [ \"\$(redis-cli -n ${QUEUE_DB} --raw EXISTS ${BULL_PREFIX}:${q}:paused)\" = \"1\" ]; then
        while :; do
          jid=\"\$(redis-cli -n ${QUEUE_DB} --raw RPOPLPUSH ${BULL_PREFIX}:${q}:paused ${BULL_PREFIX}:${q}:wait)\"
          [ -z \"\${jid}\" ] && break
        done
      fi
      redis-cli -n ${QUEUE_DB} --raw HDEL ${BULL_PREFIX}:${q}:meta paused >/dev/null
    "
  done
  echo "[smartlms-queues] Resumed all 5 BullMQ queues in Redis DB ${QUEUE_DB}."
elif [[ "${MODE}" == "drain-waiting" ]]; then
  drained_total=0
  for q in "${CANONICAL_QUEUES[@]}"; do
    q_removed="$(run_redis_script "${redis_Auth_Prelude}
      removed=0
      for jid in \$(redis-cli -n ${QUEUE_DB} --raw LRANGE ${BULL_PREFIX}:${q}:wait 0 -1) \
                 \$(redis-cli -n ${QUEUE_DB} --raw LRANGE ${BULL_PREFIX}:${q}:paused 0 -1) \
                 \$(redis-cli -n ${QUEUE_DB} --raw ZRANGE ${BULL_PREFIX}:${q}:prioritized 0 -1) \
                 \$(redis-cli -n ${QUEUE_DB} --raw ZRANGE ${BULL_PREFIX}:${q}:delayed 0 -1); do
        if [ -n \"\${jid}\" ]; then
          redis-cli -n ${QUEUE_DB} --raw DEL \"${BULL_PREFIX}:${q}:\${jid}\" \"${BULL_PREFIX}:${q}:\${jid}:logs\" >/dev/null
          removed=\$(( removed + 1 ))
        fi
      done
      redis-cli -n ${QUEUE_DB} --raw DEL \
        \"${BULL_PREFIX}:${q}:wait\" \
        \"${BULL_PREFIX}:${q}:paused\" \
        \"${BULL_PREFIX}:${q}:prioritized\" \
        \"${BULL_PREFIX}:${q}:delayed\" >/dev/null
      printf '%s\n' \"\${removed}\"
    " | tr -d '\r[:space:]')"
    drained_total=$(( drained_total + ${q_removed:-0} ))
  done
  echo "[smartlms-queues] Drained ${drained_total} waiting/paused/prioritized/delayed job(s) across all 5 queues in Redis DB ${QUEUE_DB}."
fi

WORKER_STATE="$(docker_cmd inspect -f '{{.State.Status}}' smart_lms_worker 2>/dev/null || echo 'not-created')"
echo "=== Smart LMS BullMQ Queue Snapshot (Redis DB=${QUEUE_DB}, prefix=${BULL_PREFIX}, worker=${WORKER_STATE}) ==="
printf '%-23s %-8s %-7s %-7s %-8s %-7s %-10s %-8s %-22s\n' \
  "QUEUE" "PAUSED" "WAIT" "ACTIVE" "DELAYED" "FAILED" "COMPLETED" "REPEAT" "OLDEST_WAITING"

total_wait=0
total_active=0
total_delayed=0
total_failed=0

for q in "${CANONICAL_QUEUES[@]}"; do
  metrics_line="$(run_redis_script "${redis_Auth_Prelude}
    wait_len=\"\$(redis-cli -n ${QUEUE_DB} --raw LLEN ${BULL_PREFIX}:${q}:wait)\"
    paused_len=\"\$(redis-cli -n ${QUEUE_DB} --raw LLEN ${BULL_PREFIX}:${q}:paused)\"
    prio_len=\"\$(redis-cli -n ${QUEUE_DB} --raw ZCARD ${BULL_PREFIX}:${q}:prioritized)\"
    active_len=\"\$(redis-cli -n ${QUEUE_DB} --raw LLEN ${BULL_PREFIX}:${q}:active)\"
    delayed_len=\"\$(redis-cli -n ${QUEUE_DB} --raw ZCARD ${BULL_PREFIX}:${q}:delayed)\"
    failed_len=\"\$(redis-cli -n ${QUEUE_DB} --raw ZCARD ${BULL_PREFIX}:${q}:failed)\"
    comp_len=\"\$(redis-cli -n ${QUEUE_DB} --raw ZCARD ${BULL_PREFIX}:${q}:completed)\"
    rep_A=\"\$(redis-cli -n ${QUEUE_DB} --raw ZCARD ${BULL_PREFIX}:${q}:repeat)\"
    paused_flag=\"\$(redis-cli -n ${QUEUE_DB} --raw HGET ${BULL_PREFIX}:${q}:meta paused)\"
    oldest_id=\"\$(redis-cli -n ${QUEUE_DB} --raw LINDEX ${BULL_PREFIX}:${q}:wait -1)\"
    if [ -z \"\${oldest_id}\" ]; then
      oldest_id=\"\$(redis-cli -n ${QUEUE_DB} --raw LINDEX ${BULL_PREFIX}:${q}:paused -1)\"
    fi
    oldest_ts=\"\"
    if [ -n \"\${oldest_id}\" ]; then
      oldest_ts=\"\$(redis-cli -n ${QUEUE_DB} --raw HGET ${BULL_PREFIX}:${q}:\${oldest_id} timestamp)\"
    fi
    total_q_wait=\$(( wait_len + paused_len + prio_len ))
    is_paused=\"no\"
    if [ \"\${paused_flag}\" = \"1\" ]; then
      is_paused=\"yes\"
    fi
    printf '%s|%s|%s|%s|%s|%s|%s|%s\n' \"\${is_paused}\" \"\${total_q_wait}\" \"\${active_len}\" \"\${delayed_len}\" \"\${failed_len}\" \"\${comp_len}\" \"\${rep_A}\" \"\${oldest_ts}\"
  " | tr -d '\r')"

  IFS='|' read -r q_paused q_wait q_active q_delayed q_failed q_comp q_rep q_oldest_ms <<< "${metrics_line}"
  oldest_fmt="$(format_epoch_ms "${q_oldest_ms:-}")"

  total_wait=$(( total_wait + ${q_wait:-0} ))
  total_active=$(( total_active + ${q_active:-0} ))
  total_delayed=$(( total_delayed + ${q_delayed:-0} ))
  total_failed=$(( total_failed + ${q_failed:-0} ))

  printf '%-23s %-8s %-7s %-7s %-8s %-7s %-10s %-8s %-22s\n' \
    "${q}" "${q_paused:-no}" "${q_wait:-0}" "${q_active:-0}" "${q_delayed:-0}" "${q_failed:-0}" "${q_comp:-0}" "${q_rep:-0}" "${oldest_fmt}"
done

echo "---------------------------------------------------------------------------------------------------------------"
echo "TOTALS: wait=${total_wait} | active=${total_active} | delayed=${total_delayed} | failed=${total_failed} | smart_lms_worker=${WORKER_STATE}"
