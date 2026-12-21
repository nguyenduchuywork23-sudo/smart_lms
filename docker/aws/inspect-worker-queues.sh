#!/usr/bin/env bash
# ==============================================================================
# Smart LMS — Official BullMQ Queue Operator CLI Wrapper
# ==============================================================================
# Executes the compiled BullMQ Queue API CLI (`dist/queues/inspect-queues.cli.js`)
# inside the running `smart_lms_api` container so:
#   1. ALL queue inspection/pause/resume/remove/clean actions use official BullMQ
#      APIs (ZERO raw Redis key manipulation / ZERO `RPOPLPUSH` / ZERO `DEL`).
#   2. NO bulk queue draining (`--drain-waiting` is intentionally disabled so
#      real student submissions can never be wiped accidentally).
#   3. NO Redis password is ever read into shell variables, scraped from
#      `/proc/1/cmdline`, or passed on command-line arguments / `docker exec -e`.
#
# Usage:
#   bash docker/aws/inspect-worker-queues.sh [--status]
#   bash docker/aws/inspect-worker-queues.sh --pause --queue <name>
#   bash docker/aws/inspect-worker-queues.sh --pause-all
#   bash docker/aws/inspect-worker-queues.sh --resume --queue <name>
#   bash docker/aws/inspect-worker-queues.sh --resume-business
#   bash docker/aws/inspect-worker-queues.sh --resume-all
#   bash docker/aws/inspect-worker-queues.sh --remove-job --queue <name> --job-id <id> --confirm
#   bash docker/aws/inspect-worker-queues.sh --clean-completed --queue <name> [--older-than-ms <ms>]
# ==============================================================================
set -Eeuo pipefail
set +x

COMPOSE_WRAPPER="${COMPOSE_WRAPPER:-/home/ubuntu/.config/smartlms/compose.sh}"
API_CONTAINER_NAME="${API_CONTAINER_NAME:-smart_lms_api}"

for arg in "$@"; do
  if [[ "${arg}" == "--drain-waiting" ]]; then
    echo "ERROR: Bulk queue draining (--drain-waiting) is disabled to protect student submissions. Use --pause --queue <name> or --remove-job --queue <name> --job-id <id> --confirm instead." >&2
    exit 1
  fi
done

docker_cmd() {
  if [[ "${SMARTLMS_TEST_MODE:-0}" == "1" ]] && [[ -n "${SMARTLMS_DOCKER_CMD:-}" ]]; then
    "${SMARTLMS_DOCKER_CMD}" "$@"
  elif command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
    docker "$@"
  else
    sudo -n docker "$@"
  fi
}

if [[ -x "${COMPOSE_WRAPPER}" ]]; then
  exec "${COMPOSE_WRAPPER}" exec -T api node dist/queues/inspect-queues.cli.js "$@"
else
  exec docker_cmd exec "${API_CONTAINER_NAME}" node dist/queues/inspect-queues.cli.js "$@"
fi
