# Smart LMS — Zero-Port-22 AWS EC2 Production CD (`ap-southeast-2` Sydney) via Custom SSM Document & Immutable GitHub OIDC

Tài liệu này mô tả kiến trúc triển khai tự động (**Continuous Deployment**) đã được gia cố toàn diện trên máy chủ **AWS EC2 `t3.small` (`ap-southeast-2` Sydney, 2 vCPU, 2 GB RAM + 2 GB Swap)** mà **không mở cổng SSH 22 ra Internet**, **không dùng `AWS-RunShellScript` tùy ý dưới quyền root**, **không lưu SSH private key** và **không lưu static AWS Access Key** trên GitHub.

---

## 1. Tổng hợp Kiến trúc Gia Cố Sản Xuất (Production Hardening Guarantees)

### 1.1. `sudo -n docker` cho mọi lệnh Docker CLI trực tiếp & giữ nguyên `compose.sh`
- **100% lệnh Docker CLI trực tiếp** (`inspect`, `image inspect`, `pull`, `tag`, `rmi`, `image prune`, `login`) đi qua wrapper duy nhất `docker_cmd() { sudo -n docker "$@"; }`.
- Wrapper `/home/ubuntu/.config/smartlms/compose.sh` được gọi trực tiếp dưới quyền `ubuntu` (không bọc `sudo`). Bên trong `compose.sh` trên EC2, lệnh `sudo` gọi `docker compose` **bắt buộc** giữ lại hai biến môi trường điều khiển Worker bằng `--preserve-env=ENABLE_GITEA_AUTOGRADE,COMPOSE_PROFILES`:
  ```bash
  exec sudo -n --preserve-env=ENABLE_GITEA_AUTOGRADE,COMPOSE_PROFILES docker compose ...
  ```
  Nếu thiếu `--preserve-env`, `sudo` sẽ xóa `ENABLE_GITEA_AUTOGRADE` và `COMPOSE_PROFILES` khiến Worker khởi động sai trạng thái Auto-Grader.

### 1.2. Unified `EXIT`/`TERM`/`INT` Rollback + Persisted Interrupted-Deploy Recovery (`--recover-interrupted`)
- **`set -Eeuo pipefail` + Unified `on_exit_handler()`**: Bắt trọn vẹn mọi lối thoát lỗi — bao gồm cả `die()` bên trong hàm con/nhánh `if`, lệnh con thất bại, và tín hiệu hủy `SIGTERM`/`SIGINT` từ AWS SSM. Bên trong `rollback_on_failure()`, khóa `trap '' TERM INT` để quá trình rollback không bị cắt ngang giữa chừng.
- **Lưu trạng thái bền vững trước mọi thay đổi (`0600 deploy-in-progress.state` & `0700 .rollback-stage`)**:
  - Trước khi xoay tag `:previous`, đổi `HEAD`, hay đồng bộ runtime Dockerfiles, `deploy-ec2.sh` ghi nguyên tử (`mktemp` + `chmod 600` + `mv -f`) file `/home/ubuntu/.config/smartlms/deploy-in-progress.state` và lưu bản chụp runtime Dockerfiles vào `/home/ubuntu/.config/smartlms/.rollback-stage` (không dùng `/tmp` nên sống sót qua `SIGKILL`/reboot).
  - **Khôi phục chủ động**: `bash docker/aws/deploy-ec2.sh --recover-interrupted` đọc lại file trạng thái, khôi phục và đối chiếu hậu điều kiện từng bước (`PREV_COMMIT`, runtime Dockerfiles khớp SHA-256, image tags & container image IDs, HTTP `200`), và chỉ xóa file trạng thái khi `ROLLBACK_ERRORS == 0`.
  - **Tự động bảo vệ ở lần deploy kế tiếp**: Nếu tồn tại `deploy-in-progress.state` từ một lần crash/`SIGKILL` trước đó, `deploy-ec2.sh` **không bao giờ ghi đè `PREV_COMMIT` bằng `HEAD` dở dang** — nếu `MIGRATION_IN_FLIGHT=true` hoặc có dirty DB migration thì chặn ngay với `[PREFLIGHT: INTERRUPTED_DEPLOY_STATE]`, ngược lại tự khôi phục về `SAVED_PREV_COMMIT` trước khi bắt đầu deploy mới.

### 1.3. Truy vấn PostgreSQL Fail-Closed (`ON_ERROR_STOP=1`, Zero `|| true`) & Xác thực Đúng CSDL Smart LMS
- Loại bỏ hoàn toàn `2>/dev/null || true` trên mọi truy vấn `psql` (`query_dirty_prisma_migrations`, `query_applied_prisma_migrations`, kiểm tra kết nối). Mọi lỗi kết nối/xác thực/thiếu bảng đều trả mã lỗi khác `0` và chặn đứng deploy ngay lập tức.
- Trích xuất `APP_DB_USER` & `APP_DB_NAME` trực tiếp từ `DATABASE_URL` trong `production.env` (không bao giờ in thông tin nhạy cảm ra log), đối chiếu chéo với `POSTGRES_DB`/`POSTGRES_USER`, từ chối cứng `gitea_db`/`postgres`/`template0`/`template1`, và xác minh 4 bảng lõi Smart LMS (`_prisma_migrations`, `User`, `AuditLog`, `CourseEnrollment` -> `count = 4`) trước mọi thao tác backup hoặc restore.

### 1.4. Backup Nguyên Tử qua File Tạm (`.tmp.$$`) Trước Khi Xoay Tag Rollback
- Toàn bộ bước kiểm tra pre-flight VÀ bước tạo backup PostgreSQL hoàn tất **TRƯỚC KHI** chạm vào tag `:previous`/`:n-2`, `HEAD`, hoặc runtime Dockerfiles.
- Ghi luồng `pg_dump | gzip -9` vào file ẩn `.pre-deploy-<ts>-<sha8>.sql.gz.tmp.$$` (`0600`), kiểm tra đồng thời `${PIPESTATUS[0]} == 0` và `${PIPESTATUS[1]} == 0`, kiểm tra `gzip -t`, quét luồng giải nén xác nhận đủ cả 3 dấu hiệu (`_prisma_migrations`, `AuditLog`, `PostgreSQL database dump complete`), rồi mới `mv -f` nguyên tử sang `pre-deploy-*.sql.gz` và áp dụng chính sách giữ `BACKUP_KEEP_COUNT=10`. Nếu `pg_dump` đứt giữa chừng, xóa sạch `.tmp` và không để lại bất kỳ file `.sql.gz` hỏng nào.

### 1.5. Cổng Kiểm Tra Tương Thích Ngược Prisma Migration Fail-Closed (Trên CI VÀ Trên EC2)
- **`docker/aws/check-migration-safety.sh` (`--base`, `--target`, `--file`)**:
  - **Fail-closed 100%**: Tham số `--file` không đọc được, `--base`/`--target` không phân giải được, `git diff`/`git show` lỗi, hoặc comment `/*` chưa đóng đều thoát `exit 1`.
  - **Bất biến lịch sử migration**: Phát hiện qua `git diff -M --find-copies --name-status` — bất kỳ thay đổi, xóa, hoặc đổi tên thư mục (`git mv` / `R*`) trên `migration.sql` hay `migration_lock.toml` đã tồn tại đều bị chặn cứng.
  - **Bộ phân tích từ vựng SQL (`awk` character-state lexer)**: Xử lý cả `--` line comment, `/* ... */` block comment nhiều dòng/lồng nhau, chuỗi `'...'` và định danh `"..."`; chặn toàn bộ DDL phá vỡ tương thích ngược (kể cả cú pháp lược bỏ từ khóa `COLUMN` như `ALTER TABLE t DROP col` hay `ALTER TABLE t ADD col TEXT NOT NULL`) trừ khi có `-- expand-contract-approved`.
  - **Thực thi kép**: Chạy trên GitHub Actions CI VÀ chạy trực tiếp trên EC2 đối chiếu khoảng `PREV_COMMIT..DEPLOY_COMMIT_SHA` ngay ở bước pre-flight trước khi tạo backup hay checkout.

### 1.6. Kiểm Chứng Hậu Điều Kiện Rollback Từng Bước (`ROLLBACK_ERRORS`)
- Khi rollback, `deploy-ec2.sh` kiểm chứng rõ ràng từng bước:
  1. `git checkout -f "$PREV_COMMIT"` -> đối chiếu `HEAD == PREV_COMMIT` và cây thư mục sạch (`git status --porcelain --untracked-files=no` rỗng).
  2. Khôi phục runtime Dockerfiles -> đối chiếu **SHA-256 parity** khớp bản chụp trước deploy.
  3. Khôi phục active tags & `:previous` rollback tags -> đối chiếu `docker image inspect -f '{{.Id}}'` khớp chính xác ID gốc (không fallback build ngầm che giấu lỗi).
  4. Khi đã chạm container (`CONTAINERS_TOUCHED=true`): khởi động lại `api` & `web`, đối chiếu `docker inspect -f '{{.Image}}'` trên container đang chạy khớp `PREV_API_ID` / `PREV_WEB_ID`, và xác thực HTTP `200` trên cả API (`/api/v1/health`) lẫn Web (`/api/health` + `/login`).
- Nếu bất kỳ bước nào thất bại (`ROLLBACK_ERRORS > 0`), ghi `STATE_STATUS=ROLLBACK_INCOMPLETE`, báo `[CRITICAL: ROLLBACK_VERIFICATION_FAILED]`, giữ nguyên file trạng thái để xử lý sự cố và tuyệt đối không báo thành công giả.

### 1.7. Cổng Cây Thư Mục Sạch, Chống Hạ Cấp Ngược (`Anti-Downgrade`) & Đồng Bộ Chuỗi Timeout `t3.small`
- **Clean Working Tree & Anti-Downgrade Gate** (ở CẢ `ssm-deploy-document.json` trước khi trích xuất VÀ `deploy-ec2.sh` Step 1): Từ chối deploy nếu working tree có file tracked bị sửa dở / kẹt `MERGE_HEAD`/`rebase`, hoặc nếu `INITIAL_HEAD` (`PREV_COMMIT`) không phải tổ tiên của `COMMIT_SHA` (chặn deploy lùi về commit `main` cũ trừ khi quản trị viên chạy thủ công trên EC2 với `ALLOW_BACKWARD_DEPLOY=true`).
- **Đồng bộ phân cấp Timeout cho `t3.small` & Cổng Chặn Lệnh SSM Chồng Lấn Toàn Vùng (`ap-southeast-2` Sydney)**:
  - Trước khi gọi `aws ssm send-command`, workflow thực thi hai truy vấn `AWS_MAX_ATTEMPTS=1 aws ssm list-commands` ở cấp vùng (`ap-southeast-2` Sydney, **không truyền `--instance-id`** vì AWS SSM API cấm kết hợp `--instance-id` với `Status=Pending` và không chấp nhận `Delayed`/`Cancelling` trên bộ lọc `Status`):
    1. `--filters "key=Status,value=Pending"`
    2. `--filters "key=ExecutionStage,value=Executing"`
    Nếu bất kỳ lệnh gọi API nào lỗi/trả JSON không hợp lệ hoặc tổng mảng `.Commands` (đã tự phân trang và gộp trùng theo `CommandId`) có `>= 1` lệnh đang `Pending`/`Executing`, workflow dừng **fail-closed (`exit 1`)** ngay lập tức và không bao giờ bắn đè deploy mới.
  - Gửi lệnh với `AWS_MAX_ATTEMPTS=1` (chống AWS CLI tự retry nhân đôi lệnh) và chuỗi timeout đồng bộ có buffer rõ ràng:
    - SSM delivery timeout: **`180s`** (`3m`)
    - SSM execution `timeoutSeconds` (`ssm-deploy-document.json`): **`2400s`** (`40m` -> tổng vòng đời SSM tối đa = **`2580s`** / `43m`)
    - Workflow wall-clock `SECONDS` polling budget (`POLL_TIMEOUT_SEC`, kèm `--cli-connect-timeout 5 --cli-read-timeout 15`): **`2880s`** (`48m` = `180 + 2400 + 300s` buffer API/trạng thái)
    - GitHub Actions job `timeout-minutes`: **`58m`** (`3480s` = `2880s` polling + `600s` headroom cho OIDC, `list-commands`, log teardown)
    - Bất đẳng thức bắt buộc: **`180s + 2400s + 240s <= 2880s`** VÀ **`2880s + 300s <= 3480s`**.

### 1.8. Bộ Kiểm Thử Hồi Quy Tự Động 18 Kịch Bản (`docker/aws/tests/test-deploy-rollback.sh`)
Chạy tự động trên mọi lượt `push` / `pull_request` trong GitHub Actions CI, bao phủ toàn bộ 18 kịch bản: happy-path deploy + kiểm tra không rò rỉ canary/credential (Case 1), HTTP `502` verified rollback (Case 2), low-disk gate (Case 3), failed `prisma migrate deploy` không restart container sống (Case 4), SSM JSON schema/regex (Case 5), cổng `[SSM-FATAL]` chặn nhánh chưa merge `origin/main` (Case 6), `NOT NULL` & dirty `_prisma_migrations` (Case 7), `die()` trong hàm con + `SIGTERM` + `SIGKILL` `--recover-interrupted` & startup auto-recovery (Case 8), lỗi `psql` fail-closed (Case 9), bộ lexer SQL comment/optional-`COLUMN`/`git mv` rename & EC2 migration gate (Case 10), lỗi `pg_dump` trước khi arm & lỗi hậu kiểm rollback `ROLLBACK_INCOMPLETE` (Case 11), lỗi `pg_dump` đứt giữa dòng không để lại file rác & chặn nhầm DB `gitea_db` (Case 12), chặn dirty working tree & deploy lùi `V2 -> V1` (Case 13), kiểm toán phân cấp timeout `180 + 2400 < 2880 < 3480` + `AWS_MAX_ATTEMPTS=1` + bộ lọc hợp lệ của `list-commands` (Case 14), khôi phục lỗi xoay tag `:previous` dở dang giữa chừng (Case 15), chặn `DROP SCHEMA`, khối PL/pgSQL `DO` / `EXECUTE` động & giả mạo marker `-- expand-contract-approved` bên trong string/comment (Case 16), kiểm thử thực thi hành vi cổng chặn `aws ssm list-commands` trích xuất trực tiếp từ `ci-cd.yml` với mock AWS CLI nghiêm ngặt (Case 17), và kiểm thử bật/tắt BullMQ Worker tùy chọn (`DEPLOY_ENABLE_WORKER=false|true`) kèm xác thực `:4001/worker/health` & khôi phục/dừng `smart_lms_worker` nguyên vẹn khi rollback (Case 18).

### 1.9. BullMQ Worker, Cô lập Tầng OS/Container & Tách Riêng `gitea-autograde` (`EnableWorker=false`, `EnableGiteaAutograde=false` Mặc Định)
- **An toàn mặc định 100%**: Cả `ssm-deploy-document.json`, `deploy-ec2.sh`, `docker-compose.yml`, lẫn `.github/workflows/ci-cd.yml` đều giữ `EnableWorker=false` và `EnableGiteaAutograde=false` làm mặc định.
- **Tách riêng 4 hàng đợi nghiệp vụ khỏi `gitea-autograde`**:
  - `QueuesWorkerModule.register()` chỉ đăng ký `GiteaAutogradeProcessor` khi `ENABLE_GITEA_AUTOGRADE=true` **VÀ** `AUTOGRADE_SANDBOX_MODE` được cấu hình rõ (trong `NODE_ENV=production`, chế độ `in-process-dev` bị từ chối cứng bằng `OS_ISOLATION_REQUIRED` vì Node `--permission` và preload chỉ là defense-in-depth, không thay thế ranh giới OS/container không credentials).
  - Do đó có thể bật an toàn **4 hàng đợi nghiệp vụ tin cậy** (`submission-integrity`, `curriculum-unlock`, `telemetry-rollup`, `academic-workflows`) với `EnableWorker=true, EnableGiteaAutograde=false`, trong khi `gitea-autograde` giữ tắt độc lập (job vẫn nằm nguyên an toàn trong Redis, không mất bài nộp) cho tới khi có dedicated OS/container runner (`--network=none`, zero credentials).
- **Quản lý hàng đợi hoàn toàn qua BullMQ API chính thức (`docker/aws/inspect-worker-queues.sh`)**:
  - Thực thi `node dist/queues/inspect-queues.cli.js` trực tiếp bên trong container `smart_lms_api`: **không thao tác raw Redis key**, **không có `--drain-waiting` xóa toàn bộ queue**, **không đọc/truyền `REDIS_PASSWORD` qua CLI args hay `/proc/1/cmdline`**.
  - Các lệnh hợp lệ: `--status`, `--pause --queue <name>`, `--pause-all`, `--resume --queue <name>`, `--resume-business`, `--resume-all`, `--remove-job --queue <name> --job-id <id> --confirm`, `--clean-completed --queue <name> [--older-than-ms <ms>]`.
- **An toàn rollout/rollback Worker**: `deploy-ec2.sh` pause queues qua BullMQ API trước khi thay thế/dừng `smart_lms_worker`, kiểm tra cả image ID lẫn label `com.docker.compose.project` khớp `EXPECTED_COMPOSE_PROJECT` (`smartlms`), đối chiếu `autogradeEnabled` trên `:4001/worker/health`, và chỉ resume lại 4 queue nghiệp vụ (`--resume-business`, giữ `gitea-autograde` paused) nếu `DEPLOY_ENABLE_GITEA_AUTOGRADE=false`.

---

## 2. Hướng dẫn Thiết lập & Nâng Cấp AWS SSM Document (`v1 -> v2`) tại `ap-southeast-2` (Sydney)

### Bước 1: Nâng cấp Custom SSM Document `SmartLMS-Production-Deploy` từ `v1` lên `v2`
*(Chỉ dùng `create-document` khi đăng ký lần đầu; khi đã có bản `v1` trên AWS thì chạy `update-document` để thêm các tham số `EnableWorker`, `EnableGiteaAutograde`, `WorkerImageDigest`)*:

```bash
# 1. Cập nhật phiên bản mới (v2) từ repo
aws ssm update-document \
  --region ap-southeast-2 \
  --name "SmartLMS-Production-Deploy" \
  --content file://docker/aws/ssm-deploy-document.json \
  --document-version '$LATEST'

# 2. Kiểm tra danh sách tham số trên bản mới nhất (phải đủ CommitSha, ImageStrategy, ApiImageDigest, WebImageDigest, EnableWorker, EnableGiteaAutograde, WorkerImageDigest)
LATEST_VER="$(aws ssm describe-document \
  --region ap-southeast-2 \
  --name "SmartLMS-Production-Deploy" \
  --query 'Document.LatestVersion' --output text)"
aws ssm describe-document \
  --region ap-southeast-2 \
  --name "SmartLMS-Production-Deploy" \
  --document-version "${LATEST_VER}" \
  --query 'Document.Parameters[].Name'

# 3. Chuyển default version sang v2
aws ssm update-document-default-version \
  --region ap-southeast-2 \
  --name "SmartLMS-Production-Deploy" \
  --document-version "${LATEST_VER}"

# (Rollback về v1 nếu cần)
# aws ssm update-document-default-version --region ap-southeast-2 --name "SmartLMS-Production-Deploy" --document-version 1
```

### Bước 2: Tạo GitHub OIDC Provider & Least-Privilege IAM Role (Khớp Immutable OIDC `sub`)
1. Trong **AWS IAM -> Identity providers -> Add provider**:
   - Provider URL: `https://token.actions.githubusercontent.com`
   - Audience: `sts.amazonaws.com`
2. Tạo IAM Role `SmartLmsGitHubSsmDeployRole` với **Trust Policy** khớp chính xác **Immutable OIDC Subject Claim** của repo trong GitHub Environment `production` (đã khóa chỉ cho nhánh `main`):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::<AWS_ACCOUNT_ID>:oidc-provider/token.actions.githubusercontent.com"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
          "token.actions.githubusercontent.com:sub": "repo:nguyenduchuywork23-sudo@229356225/smart_lms@1480371743:environment:production"
        }
      }
    }
  ]
}
```

3. Gắn **Permissions Policy** tối thiểu (**0 `AWS-RunShellScript`, 0 wildcard instance** — khóa `ssm:SendCommand` vào đúng `document/SmartLMS-Production-Deploy` + đúng EC2 instance ARN, khóa `ssm:GetCommandInvocation` vào `arn:aws:ssm:ap-southeast-2:<AWS_ACCOUNT_ID>:*`, và giới hạn hành động mức vùng `ssm:ListCommands` trên `"*"` bằng điều kiện `aws:RequestedRegion = ap-southeast-2` vì AWS IAM không hỗ trợ resource ARN cho `ssm:ListCommands`):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowSendCommandOnExactSmartLmsEc2InstanceSydney",
      "Effect": "Allow",
      "Action": "ssm:SendCommand",
      "Resource": "arn:aws:ec2:ap-southeast-2:<AWS_ACCOUNT_ID>:instance/<EC2_INSTANCE_ID>",
      "Condition": {
        "StringEquals": {
          "aws:ResourceTag/Project": "smart-lms"
        }
      }
    },
    {
      "Sid": "AllowOnlyParameterizedSmartLmsDeployDocument",
      "Effect": "Allow",
      "Action": "ssm:SendCommand",
      "Resource": "arn:aws:ssm:ap-southeast-2:<AWS_ACCOUNT_ID>:document/SmartLMS-Production-Deploy"
    },
    {
      "Sid": "AllowGetCommandInvocationInSydneyAccount",
      "Effect": "Allow",
      "Action": "ssm:GetCommandInvocation",
      "Resource": "arn:aws:ssm:ap-southeast-2:<AWS_ACCOUNT_ID>:*"
    },
    {
      "Sid": "AllowListCommandsInSydneyRegionOnly",
      "Effect": "Allow",
      "Action": "ssm:ListCommands",
      "Resource": "*",
      "Condition": {
        "StringEquals": {
          "aws:RequestedRegion": "ap-southeast-2"
        }
      }
    }
  ]
}
```

### Bước 3: Biến Cấu Hình GitHub Repository Variables (`CD_ENABLED` giữ `false`)

| Variable Name | Giá trị mẫu (`ap-southeast-2`) | Mô tả |
| :--- | :--- | :--- |
| `CD_ENABLED` | `false` *(giữ `false`, chỉ bật `true` khi sẵn sàng)* | Công tắc an toàn — khi `false`, job CD chỉ xuất summary kiểm tra và thoát `0` |
| `AWS_REGION` | `ap-southeast-2` | AWS Region Sydney đặt máy chủ EC2 |
| `AWS_SSM_DOCUMENT_NAME` | `SmartLMS-Production-Deploy` | Tên Custom SSM Command Document (`timeoutSeconds=2400`) |
| `AWS_OIDC_ROLE_ARN` | `arn:aws:iam::<AWS_ACCOUNT_ID>:role/SmartLmsGitHubSsmDeployRole` | ARN của IAM Role tạo ở Bước 2 |
| `AWS_EC2_INSTANCE_ID` | `<EC2_INSTANCE_ID>` | Instance ID duy nhất (`^i-[0-9a-f]{8,17}$`) của EC2 Smart LMS |
| `PROD_NEXT_PUBLIC_API_URL` | `https://smart-lms.app/api/v1` | URL API public đóng gói vào Next.js client bundle & đối chiếu nhãn OCI |
| `AWS_IMAGE_STRATEGY` | `build` *(mặc định)* | Mặc định `build` tuần tự qua `compose.sh`; đổi sang `ghcr` nếu đã cấu hình `0600 ~/.config/smartlms/ghcr_token` |
| `AWS_ENABLE_WORKER` | `false` *(mặc định)* | Giữ `false` mặc định; chỉ đổi sang `true` (hoặc dùng input `enable_worker` của `workflow_dispatch`) sau khi đã cập nhật SSM Document & kiểm tra backlog bằng `inspect-worker-queues.sh --status` |
