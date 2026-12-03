#!/bin/sh
set -eu

echo "[minio-init] Connecting to MinIO at ${MINIO_INTERNAL_ENDPOINT:-http://minio:9000}..."

ATTEMPTS=0
until mc alias set local "${MINIO_INTERNAL_ENDPOINT:-http://minio:9000}" "${MINIO_ROOT_USER}" "${MINIO_ROOT_PASSWORD}" >/dev/null 2>&1; do
  ATTEMPTS=$((ATTEMPTS + 1))
  if [ "$ATTEMPTS" -ge 30 ]; then
    echo "[minio-init] ERROR: MinIO did not become ready in time."
    exit 1
  fi
  sleep 2
done

BUCKETS="lms-curriculum lms-submissions lms-tickets lms-proctoring"

for BUCKET in $BUCKETS; do
  echo "[minio-init] Ensuring private bucket: ${BUCKET}"
  mc mb --ignore-existing "local/${BUCKET}"
  mc anonymous set none "local/${BUCKET}"
done

echo "[minio-init] Configuring 180-day lifecycle expiration on lms-proctoring..."
ILM_OUT=$(mc ilm rule ls local/lms-proctoring 2>/dev/null || true)
case "$ILM_OUT" in
  *180*)
    echo "[minio-init] 180-day lifecycle rule already exists on lms-proctoring."
    ;;
  *)
    mc ilm rule add --expire-days 180 local/lms-proctoring
    ;;
esac

echo "[minio-init] Configuring CORS policy for web origin (:3000)..."
mc admin config set local api cors_allow_origin="${CORS_ORIGIN:-http://localhost:3000},http://127.0.0.1:3000" >/dev/null 2>&1 || true

echo "[minio-init] Verifying provisioned buckets:"
mc ls local

echo "[minio-init] Completed successfully."
