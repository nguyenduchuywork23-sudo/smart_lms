# Smart LMS Standalone Auto-Grader Runner

Runs untrusted student code in ephemeral, zero-credential, zero-network Docker containers (`node:22-alpine`) on behalf of the credential-bearing BullMQ Worker.

## Security Controls
- Worker never mounts `/var/run/docker.sock`.
- Port `4100` is NEVER published publicly (never bind `0.0.0.0` or open port `4100` in EC2 Security Group).
- Runner exposes only `GET /health` and `POST /execute`.
- `AUTOGRADE_RUNNER_AUTH_TOKEN` is **mandatory**: if unset/empty, `/execute` fails closed with HTTP `503 RUNNER_AUTH_TOKEN_REQUIRED`. Missing/invalid Bearer token returns HTTP `401 UNAUTHORIZED`.
- Concurrency slot (`RUNNER_MAX_CONCURRENT`, default `1`) is reserved synchronously before reading the HTTP request body so concurrent requests never race past the limit (excess gets HTTP `429 RUNNER_BUSY`).
- Each submission runs in a fresh container with:
  - `--rm --init --network=none --ipc=none --read-only`
  - `--user 65534:65534 --cap-drop=ALL --security-opt no-new-privileges:true`
  - `--pids-limit 64 --memory 192m --memory-swap 192m --cpus 0.50`
  - `--tmpfs /tmp:rw,noexec,nosuid,nodev,size=32m`
  - `-v <workDir>:/workspace:ro`
- Per-run verdict nonce is piped once over stdin (never in env / `/proc/self/environ` or argv / `/proc/self/cmdline`).
- Hard timeout clamped to max `30s` with `docker rm -f` cleanup and guaranteed temp dir removal.

## EC2 Private Wiring (Same Host, No Public 4100, No Docker Socket)
In `docker-compose.yml`, the `worker` service sets:
- `extra_hosts: ["host.docker.internal:host-gateway"]`
- `AUTOGRADE_RUNNER_URL` (default empty)
- `AUTOGRADE_RUNNER_AUTH_TOKEN` (default empty)
- `ENABLE_GITEA_AUTOGRADE=false` and `AUTOGRADE_SANDBOX_MODE=disabled` by default

When explicitly enabling on EC2 `t3.small`, bind the runner only to the Docker bridge gateway (`172.17.0.1` or `127.0.0.1` with host firewall restricting access to the `smart_lms_net` subnet):
```bash
AUTOGRADE_RUNNER_AUTH_TOKEN="<secret>" \
RUNNER_HOST=172.17.0.1 \
RUNNER_PORT=4100 \
AUTOGRADE_SANDBOX_IMAGE=node:22-alpine \
AUTOGRADE_MEMORY_MB=192 \
AUTOGRADE_PIDS_LIMIT=64 \
AUTOGRADE_CPUS=0.50 \
RUNNER_MAX_CONCURRENT=1 \
node docker/autograde-runner/server.mjs
```
And set in `production.env` (never open port 4100 in Security Groups):
```env
AUTOGRADE_RUNNER_URL=http://host.docker.internal:4100
AUTOGRADE_RUNNER_AUTH_TOKEN=<same-secret>
```
