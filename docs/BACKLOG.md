# BACKLOG.md — Enterprise Agile/Scrum Product Backlog

**Project:** Zero-Contact Asynchronous Learning Management System (Smart LMS)  
**Methodology:** Agile / Scrum (6 Sprints × 2 Weeks, Fibonacci Estimation)  
**Architecture Baseline:** `RULES.md` & `docs/ARCHITECTURE_SPEC.md`  
**Total Scope:** **8 Epics** | **6 Sprints** | **34 User Stories** | **222 Story Points** | **81 OpenAPI Endpoints** | **26 Prisma Models**

---

## Sprint Roadmap & Velocity Summary

| Sprint | Target Epics | User Stories | Story Points | Primary Swarm Owners | Sprint Goal |
| :---: | :--- | :---: | :---: | :--- | :--- |
| **Sprint 1** | EPIC 1, EPIC 2 | `US-001` – `US-009` (9) | **55 SP** | Agent 1, Agent 2, Agent 4 | 7-service Docker stack, 26-model Prisma schema, OpenAPI pipeline, 4-role UI shells, JWT/OAuth2/TOTP 2FA & Dual-Layer RBAC |
| **Sprint 2** | EPIC 3, EPIC 4 | `US-010` – `US-017` (8) | **41 SP** | Agent 2, Agent 4 | `SysAdmin` infrastructure/audit governance portal & `Admin` zero-paperwork academic catalog, CSV cohort import, and enrollments |
| **Sprint 3** | EPIC 5 | `US-018` – `US-021` (4) | **29 SP** | Agent 3, Agent 4 | Hierarchical curriculum tree (`Module`/`Lesson`), DAG `UnlockRule` engine, S3 video streaming & automated telemetry attendance |
| **Sprint 4** | EPIC 6 | `US-022` – `US-025` (4) | **34 SP** | Agent 3, Agent 4 | Multi-modal assignments, weighted rubrics, Rich-Text auto-save, MinIO SHA-256 file uploads & Gitea webhook BullMQ auto-grading |
| **Sprint 5** | EPIC 7 | `US-026` – `US-030` (5) | **34 SP** | Agent 3, Agent 4 | Inline PDF/Code annotations, Rubric grading, Double-Blind Peer Review, S3 Deadline Extension / Grade Appeal tickets & Contextual Q&A |
| **Sprint 6** | EPIC 8 | `US-031` – `US-034` (4) | **29 SP** | Agent 3, Agent 4 | Remote exam integrity proctoring (`visibilitychange` + webcam S3 snapshots) & full Jest / Supertest / Playwright verification suite |
| **Total** | **8 Epics** | **34 Stories** | **222 SP** | **4 Parallel Agents** | **100% Zero-Contact Asynchronous LMS Production Release** |

---

## Global Definition of Done (DoD)
Every User Story (`US-001` through `US-034`) is considered **DONE** only when all criteria below pass:
1. **Strict Type Safety:** `tsc --noEmit` passes with `"strict": true`, `"noImplicitAny": true`, and zero `any` types across `apps/api`, `apps/web`, and `packages/shared`.
2. **Schema & Transaction Integrity:** `npx prisma validate` compiles cleanly; all multi-table writes execute inside `prisma.$transaction`.
3. **OpenAPI 3.0 Synchronization:** Every endpoint carries `@ApiTags`, `@ApiOperation`, `@ApiBearerAuth`, `@ApiProperty`, and typed `@ApiResponse`, exporting cleanly to `packages/shared/openapi/openapi.json`.
4. **Dual-Layer Security & Audit:** Protected routes enforce `RolesGuard` (with mandatory `tfaVerified === true` for `SYSADMIN`/`ADMIN`) + `CourseContextGuard` (anti-IDOR), and write immutable `AuditLog` entries on administrative/grade mutations.
5. **Automated QA Gate:** Associated `Jest` unit tests, `Supertest` API boundary tests, and `Playwright` E2E browser journeys pass 100%.

---

# EPIC 1 — Infrastructure, Docker Orchestration & Core Scaffolding
**Sprint:** Sprint 1 | **Total Points:** 23 SP (`US-001` – `US-004`)

---

### `US-001` — 7-Service Docker Compose Topology & Automated Backing Service Initialization
- **Sprint:** Sprint 1 | **Actor:** `SysAdmin` | **Story Points:** `5`
- **User Story:** As a `SysAdmin`, I want a reproducible `docker-compose.yml` orchestrating `postgres:16-alpine`, `redis:7-alpine`, `minio`, `gitea`, `api`, `worker`, and `web` with strict healthchecks and automated MinIO bucket/Gitea bootstrap scripts, so that the entire LMS infrastructure starts cleanly with zero manual configuration.
- **Related OpenAPI Endpoints:**
  - `GET /api/v1/health`
  - `GET /api/v1/system/public-status`
- **Impacted Prisma Models:** `SystemSetting`
- **Acceptance Criteria:**
  - **Given** a clean host running Docker Engine, **When** `docker compose up -d --build` is executed, **Then** `postgres`, `redis`, `minio`, and `gitea` pass their native healthchecks before `api`, `worker`, and `web` boot.
  - **Given** `minio` reaches `service_healthy`, **When** the `minio-init` sidecar executes `docker/minio/init-buckets.sh`, **Then** private buckets `lms-curriculum`, `lms-submissions`, `lms-tickets`, and `lms-proctoring` are idempotently created with browser CORS rules allowing `PUT`/`GET` from `web` (`:3000`) and lifecycle expiration (180d) on `lms-proctoring`.
  - **Given** all 7 services are running, **When** `GET /api/v1/health` is requested, **Then** NestJS `@nestjs/terminus` returns `200 OK` verifying live connectivity to PostgreSQL 16, Redis 7, MinIO S3, and Gitea `/api/healthz`.
- **Automated Test Cases:**
  - **Jest (`health.service.spec.ts`):** Unit-test health indicator aggregation when individual dependencies (Redis or Gitea) report degraded status.
  - **Supertest (`health.e2e-spec.ts`):** Verify `GET /api/v1/health` returns `200` with `{ status: "ok", details: { database, redis, minio, gitea } }` and `GET /api/v1/system/public-status` exposes maintenance state without leaking internal credentials.
  - **Playwright (`infra-smoke.spec.ts`):** Navigate to `http://localhost:3000/login` and verify zero console/network `502`/`503` errors against `api`.

---

### `US-002` — 26-Model Prisma Database Schema, Immutability Triggers & 4-Role Seed Pipeline
- **Sprint:** Sprint 1 | **Actor:** `SysAdmin` | **Story Points:** `8`
- **User Story:** As a `SysAdmin`, I want the complete 26-model Prisma schema migrated onto PostgreSQL 16 with SQL immutability triggers and deterministic seed accounts for `SYSADMIN`, `ADMIN`, `TEACHER`, and `STUDENT`, so that all domain workflows enforce relational integrity and non-repudiation at the database layer.
- **Related OpenAPI Endpoints:** Internal Prisma Data Layer (supports all 81 endpoints)
- **Impacted Prisma Models:** All 26 models (`User`, `OAuthAccount`, `RefreshTokenSession`, `TotpSecret`, `AuditLog`, `SystemSetting`, `AcademicTerm`, `Department`, `Course`, `CourseSection`, `CourseEnrollment`, `Module`, `Lesson`, `UnlockRule`, `Assignment`, `Rubric`, `RubricCriterion`, `Submission`, `SubmissionAttempt`, `InlineAnnotation`, `GradeRecord`, `PeerReviewAssignment`, `LearningTelemetry`, `ExamIntegrityLog`, `ContextualThread`, `AcademicTicket`)
- **Acceptance Criteria:**
  - **Given** `apps/api/prisma/schema.prisma`, **When** `npx prisma migrate deploy` runs, **Then** all 26 tables, foreign keys, `@unique` constraints, composite indexes, and PostgreSQL triggers (`prevent_audit_log_mutation` and `prevent_submission_attempt_overwrite`) are created cleanly.
  - **Given** an existing row in `AuditLog`, **When** any raw SQL or Prisma `update`/`delete` is attempted on `AuditLog`, **Then** PostgreSQL aborts the transaction with SQLSTATE `55000`.
  - **Given** a fresh database, **When** `npx prisma db seed` executes, **Then** seeded accounts (`sysadmin@lms.edu`, `admin@lms.edu`, `teacher@lms.edu`, `student1@lms.edu`, `student2@lms.edu`), default `SystemSetting` entries, 1 active `AcademicTerm`, 1 `Department`, 1 `Course`, and 1 enrolled `CourseSection` are created idempotently.
- **Automated Test Cases:**
  - **Jest (`prisma-constraints.spec.ts`):** Verify composite uniqueness on `CourseEnrollment(sectionId, userId)`, `Submission(assignmentId, studentId)`, and `SubmissionAttempt(submissionId, attemptNumber)`.
  - **Supertest (`db-immutability.e2e-spec.ts`):** Attempt direct `prisma.auditLog.delete` and `prisma.submissionAttempt.update({ data: { sha256: 'tampered' } })` against test PostgreSQL container and assert trigger rejection.
  - **Playwright (`seed-login-check.spec.ts`):** Verify seeded accounts render expected role indicators after authentication.

---

### `US-003` — NestJS 10 Modular Core, BullMQ Worker Bootstrap & OpenAPI 3.0 Type Generator
- **Sprint:** Sprint 1 | **Actor:** `SysAdmin` | **Story Points:** `5`
- **User Story:** As a platform engineer / `SysAdmin`, I want `apps/api` structured with modular HTTP (`main.ts`) and BullMQ Worker (`main.worker.ts`) entrypoints, strict global validation/exception filters, and automated Swagger OpenAPI 3.0 export into `packages/shared`, so that frontend and backend share 100% compile-time contract safety.
- **Related OpenAPI Endpoints:**
  - `/api/docs` (Swagger UI) & `/api/docs-json` (OpenAPI 3.0 Spec)
- **Impacted Prisma Models:** `AuditLog`, `SystemSetting`
- **Acceptance Criteria:**
  - **Given** any incoming request with unknown JSON fields or invalid types, **When** NestJS `ValidationPipe` (`whitelist: true`, `forbidNonWhitelisted: true`, `transform: true`) runs, **Then** `400 Bad Request` is returned with structured field errors (`{ statusCode, errorCode, message, path, timestamp }`).
  - **Given** `npm run openapi:generate` is executed, **Then** `packages/shared/openapi/openapi.json` and `packages/shared/src/generated/api-schema.d.ts` are generated with zero missing DTO schemas.
  - **Given** `worker` container starts via `node dist/main.worker.js`, **Then** all 5 BullMQ consumers (`gitea-autograde`, `submission-integrity`, `curriculum-unlock`, `telemetry-rollup`, `academic-workflows`) register cleanly on Redis 7 without binding public HTTP API routes.
- **Automated Test Cases:**
  - **Jest (`global-exception.filter.spec.ts`):** Verify Prisma `P2002` unique violation maps deterministically to `409 Conflict` without leaking stack traces.
  - **Supertest (`openapi-contract.e2e-spec.ts`):** Fetch `/api/docs-json`, validate OpenAPI 3.0.x schema compliance, and assert every non-public operation carries `bearerAuth` security metadata.
  - **Playwright (`swagger-ui.spec.ts`):** Load `/api/docs` in development/test mode and assert OpenAPI title and version render.

---

### `US-004` — Next.js 14 App Router Role-Segregated Workspace Shells & Design System
- **Sprint:** Sprint 1 | **Actor:** `SysAdmin`, `Admin`, `Teacher`, `Student` | **Story Points:** `5`
- **User Story:** As any authenticated user, I want `apps/web` built exclusively on Next.js 14 App Router + Tailwind CSS + `shadcn/ui` with 4 dedicated role portal layouts (`/sysadmin`, `/admin`, `/teacher`, `/student`) and Edge middleware routing, so that I immediately land in a tailored workspace with zero cross-role UI leakage.
- **Related OpenAPI Endpoints:**
  - `GET /api/v1/auth/me`
  - `GET /api/v1/system/public-status`
- **Impacted Prisma Models:** `User`
- **Acceptance Criteria:**
  - **Given** `apps/web`, **When** scanned by CI, **Then** zero files exist under `pages/` and Server Components are used by default for all route `layout.tsx` and `page.tsx` shells.
  - **Given** an authenticated `STUDENT` navigating manually to `/sysadmin/settings` or `/teacher/sections`, **When** Next.js `middleware.ts` inspects the session claims, **Then** the user is immediately redirected to `/student/dashboard` with `403` toast feedback.
  - **Given** an authenticated `SYSADMIN` or `ADMIN` whose token has `tfaVerified: false`, **When** requesting any `/sysadmin/*` or `/admin/*` page, **Then** Next.js middleware forces redirection to `/2fa/setup` or `/2fa/verify`.
- **Automated Test Cases:**
  - **Jest (`middleware.spec.ts`):** Unit-test route-group matcher matrix across all 4 roles and `tfaVerified` boolean states.
  - **Supertest (`me-profile.e2e-spec.ts`):** Verify `GET /api/v1/auth/me` returns exact role and `totpEnabled` flags.
  - **Playwright (`portal-routing.spec.ts`):** Verify each role sees only its dedicated navigation sidebar, breadcrumbs, and responsive `shadcn/ui` command shell.

---

# EPIC 2 — Multi-Factor Identity (JWT + OAuth2 + TOTP 2FA) & 4-Tier RBAC
**Sprint:** Sprint 1 | **Total Points:** 32 SP (`US-005` – `US-009`)

---

### `US-005` — JWT Access Authentication, Rotating `HttpOnly` Refresh Token & Reuse Detection
- **Sprint:** Sprint 1 | **Actor:** `SysAdmin`, `Admin`, `Teacher`, `Student` | **Story Points:** `8`
- **User Story:** As a platform user, I want short-lived JWT Access Tokens (15m) paired with rotating 7-day `HttpOnly` Refresh Token cookies backed by Redis and PostgreSQL reuse detection, so that my session remains seamless while stolen refresh tokens trigger immediate session-family revocation.
- **Related OpenAPI Endpoints:**
  - `POST /api/v1/auth/login`
  - `POST /api/v1/auth/refresh`
  - `POST /api/v1/auth/logout`
- **Impacted Prisma Models:** `User`, `RefreshTokenSession`, `AuditLog`
- **Acceptance Criteria:**
  - **Given** valid email/password for an `ACTIVE` `STUDENT` (without 2FA), **When** `POST /api/v1/auth/login` is called, **Then** a 15m JWT Access Token is returned and `Set-Cookie: slms_rt=...; HttpOnly; Secure; SameSite=Lax; Path=/api/v1/auth` is set, storing only the `SHA-256` hash in `RefreshTokenSession`.
  - **Given** a valid `slms_rt` cookie `Token_A` in `Family_1`, **When** `POST /api/v1/auth/refresh` succeeds, **Then** `Token_A` is marked `revokedAt = now()`, `Token_B` is issued in `Family_1`, and Redis `rt:session` is updated atomically.
  - **Given** `Token_A` has already been rotated to `Token_B`, **When** an attacker replays `Token_A` at `POST /api/v1/auth/refresh`, **Then** NestJS revokes `Token_B` and **every** session in `Family_1` across PostgreSQL + Redis, logs `AUTH_REFRESH_TOKEN_REUSE_DETECTED` to `AuditLog`, and returns `401 Unauthorized`.
- **Automated Test Cases:**
  - **Jest (`token-rotation.service.spec.ts`):** Test token hashing, TTL boundaries, and family revocation logic.
  - **Supertest (`auth-refresh-reuse.e2e-spec.ts`):** Execute login -> refresh (`Token_A -> Token_B`) -> replay `Token_A` -> assert `Token_B` immediately fails subsequent refresh with `401`.
  - **Playwright (`auth-lifecycle.spec.ts`):** Log in, reload page (silent refresh), log out, and verify browser back navigation cannot access protected routes.

---

### `US-006` — OAuth2 Institutional SSO (`Google`, `Gitea`, `OIDC`) & Verified Account Linking
- **Sprint:** Sprint 1 | **Actor:** `SysAdmin`, `Admin`, `Teacher`, `Student` | **Story Points:** `5`
- **User Story:** As a user, I want to sign in via institutional OAuth2 (`Google`, `Gitea`, or `OIDC`) and link/unlink external accounts to my LMS identity without bypassing mandatory 2FA rules, so that I can authenticate with single sign-on securely.
- **Related OpenAPI Endpoints:**
  - `GET /api/v1/auth/oauth/:provider`
  - `GET /api/v1/auth/oauth/:provider/callback`
  - `DELETE /api/v1/auth/oauth/:provider/unlink`
- **Impacted Prisma Models:** `User`, `OAuthAccount`, `AuditLog`
- **Acceptance Criteria:**
  - **Given** an `ACTIVE` `User` whose institutional email matches a verified OAuth2 callback profile, **When** `GET /api/v1/auth/oauth/:provider/callback` completes, **Then** an `OAuthAccount` record is linked (`provider`, `providerAccountId`) with AES-encrypted provider tokens.
  - **Given** an `ADMIN` authenticating via Google OAuth2, **When** the callback completes, **Then** the user receives only a `preAuthToken` (`tfaVerified: false`) and MUST still pass TOTP 2FA verification before accessing `/api/v1/admin/*`.
  - **Given** a user with no `passwordHash` and only 1 linked `OAuthAccount`, **When** calling `DELETE /api/v1/auth/oauth/:provider/unlink`, **Then** the API returns `400 Bad Request ('CANNOT_UNLINK_LAST_AUTH_FACTOR')` to prevent account lockout.
- **Automated Test Cases:**
  - **Jest (`oauth-linking.service.spec.ts`):** Test unverified provider email rejection, account matching, and lockout prevention on unlink.
  - **Supertest (`oauth-2fa-gate.e2e-spec.ts`):** Mock Passport OAuth2 strategy for an `ADMIN` user and assert callback enforces `TFA_VERIFY_REQUIRED` rather than issuing `tfaVerified: true`.
  - **Playwright (`oauth-profile-link.spec.ts`):** Verify OAuth2 SSO buttons on `/login` and linked provider badges in account security settings.

---

### `US-007` — Mandatory RFC 6238 TOTP 2FA & Recovery Codes for `SysAdmin` / `Admin`
- **Sprint:** Sprint 1 | **Actor:** `SysAdmin`, `Admin` (Mandatory), `Teacher`, `Student` (Opt-in) | **Story Points:** `8`
- **User Story:** As a security-governed organization, I want `SYSADMIN` and `ADMIN` accounts strictly forced to enroll and verify RFC 6238 TOTP 2FA (with AES-256-GCM encrypted secrets and 10 single-use hashed recovery codes) before calling any privileged endpoint, while allowing `TEACHER` and `STUDENT` optional 2FA enrollment.
- **Related OpenAPI Endpoints:**
  - `POST /api/v1/auth/2fa/setup`
  - `POST /api/v1/auth/2fa/enable`
  - `POST /api/v1/auth/2fa/verify`
- **Impacted Prisma Models:** `User`, `TotpSecret`, `RefreshTokenSession`, `AuditLog`
- **Acceptance Criteria:**
  - **Given** a newly seeded `SYSADMIN` (`totpEnabled: false`), **When** logging in, **Then** `POST /api/v1/auth/login` returns `{ challenge: "TFA_SETUP_REQUIRED", preAuthToken }` and any call to `/api/v1/sysadmin/*` with `preAuthToken` returns `403 TOTP_2FA_VERIFICATION_REQUIRED`.
  - **Given** `POST /api/v1/auth/2fa/setup` generated a QR secret, **When** the user submits a valid 6-digit RFC 6238 code to `POST /api/v1/auth/2fa/enable`, **Then** `TotpSecret` is persisted encrypted (`AES-256-GCM`), 10 plaintext recovery codes are shown **once** (stored hashed), `User.totpEnabled` becomes `true`, an `AuditLog` is written, and a `tfaVerified: true` JWT is issued.
  - **Given** a user submits a valid recovery code to `POST /api/v1/auth/2fa/verify`, **When** verification succeeds, **Then** that specific recovery code hash is atomically removed from `TotpSecret.recoveryCodesHash` so it can never be reused, and TOTP code replay within the same 30s window is blocked via Redis.
- **Automated Test Cases:**
  - **Jest (`totp.service.spec.ts`):** Test AES-256-GCM encrypt/decrypt roundtrip, RFC 6238 window tolerance (`±1`), TOTP replay rejection, and recovery-code single-use consumption.
  - **Supertest (`mandatory-2fa.e2e-spec.ts`):** Prove `SYSADMIN` and `ADMIN` cannot access any `SysAdmin`/`Admin` route prior to `2fa/enable` + `2fa/verify`, whereas `STUDENT` accesses `/api/v1/sections` without 2FA unless opted in.
  - **Playwright (`admin-2fa-onboarding.spec.ts`):** Automate full `SysAdmin` first-login -> QR secret extraction -> OTP computation -> recovery code modal -> redirect into `/sysadmin` portal.

---

### `US-008` — Active Device Session Inventory & Remote Session Revocation
- **Sprint:** Sprint 1 | **Actor:** `SysAdmin`, `Admin`, `Teacher`, `Student` | **Story Points:** `3`
- **User Story:** As an authenticated user, I want to inspect all active login sessions (`deviceInfo`, `ipAddress`, `userAgent`, `createdAt`) and remotely revoke any unfamiliar device session, so that I retain full control over my account security.
- **Related OpenAPI Endpoints:**
  - `GET /api/v1/auth/sessions`
  - `DELETE /api/v1/auth/sessions/:sessionId`
- **Impacted Prisma Models:** `RefreshTokenSession`, `AuditLog`
- **Acceptance Criteria:**
  - **Given** a user signed in on Laptop and Mobile, **When** `GET /api/v1/auth/sessions` is called, **Then** both non-revoked, non-expired `RefreshTokenSession` rows are returned with `isCurrent: true` flagged on the calling session.
  - **Given** the user calls `DELETE /api/v1/auth/sessions/:mobileSessionId`, **Then** `revokedAt` is stamped in PostgreSQL, the Redis session entry is deleted immediately, and attempting to revoke another user's `sessionId` returns `403 Forbidden`.
- **Automated Test Cases:**
  - **Jest (`session.service.spec.ts`):** Test ownership filtering and expired-session exclusion.
  - **Supertest (`sessions-idor.e2e-spec.ts`):** Verify `Student A` cannot `DELETE` `Student B`'s `sessionId` (`403`).
  - **Playwright (`device-sessions.spec.ts`):** Sign in from two isolated Playwright browser contexts, revoke Context B from Context A's Security tab, and verify Context B is logged out on next token refresh.

---

### `US-009` — Dual-Layer Authorization (`RolesGuard` + `CourseContextGuard`) Anti-IDOR Engine
- **Sprint:** Sprint 1 | **Actor:** `SysAdmin`, `Admin`, `Teacher`, `Student` | **Story Points:** `8`
- **User Story:** As a security architect, I want every API endpoint protected by `RolesGuard` (Layer 1) and Redis-cached `CourseContextGuard` (Layer 2), so that privilege escalation, `SysAdmin` grade tampering, cross-course `Teacher`/`Student` snooping, and horizontal `Student-to-Student` IDOR attacks are mathematically blocked.
- **Related OpenAPI Endpoints:** Applied globally across all protected endpoints in `ARCHITECTURE_SPEC.md` Section 7
- **Impacted Prisma Models:** `User`, `CourseSection`, `CourseEnrollment`, `Submission`, `AcademicTicket`, `AuditLog`
- **Acceptance Criteria:**
  - **Given** `Teacher A` is enrolled as `TEACHER` in `Section 101` only, **When** `Teacher A` calls `GET /api/v1/sections/:section102Id/assignments/:id/submissions` or `POST /api/v1/sections/:section102Id/modules`, **Then** `CourseContextGuard` returns `403 Forbidden` in `< 5ms` via Redis cache lookup.
  - **Given** `Student A` and `Student B` are both enrolled in `Section 101`, **When** `Student A` calls `GET /api/v1/sections/:section101Id/submissions/:studentBSubmissionId`, **Then** horizontal ownership verification rejects the request with `403 Forbidden`.
  - **Given** `SYSADMIN` holds a valid `tfaVerified: true` token, **When** `SYSADMIN` attempts `POST /api/v1/sections/:id/submissions/:subId/grade` or `PATCH /api/v1/sections/:id/lessons/:lessonId`, **Then** `RolesGuard` denies access (`403 Forbidden`) enforcing strict role segregation.
- **Automated Test Cases:**
  - **Jest (`course-context.guard.spec.ts`):** Unit-test entity-to-section resolution (`lessonId -> sectionId`, `attemptId -> sectionId`), Redis cache hit/miss, and student ownership branches.
  - **Supertest (`rbac-idor-matrix.e2e-spec.ts`):** Parameterized matrix test executing 40+ cross-role and cross-section IDOR attack vectors across `SYSADMIN`, `ADMIN`, `Teacher A/B`, and `Student A/B`, asserting `403` on every unauthorized combination.
  - **Playwright (`idor-url-tamper.spec.ts`):** Manipulate URL UUIDs in browser address bar as `Student A` targeting `Student B`'s submission and verify immediate `403 Access Denied` boundary UI.

---

# EPIC 3 — SysAdmin Infrastructure & Security Governance Portal
**Sprint:** Sprint 2 | **Total Points:** 18 SP (`US-010` – `US-013`)

---

### `US-010` — Dynamic Runtime System Configuration (`SystemSetting`) with Secret Masking
- **Sprint:** Sprint 2 | **Actor:** `SysAdmin` | **Story Points:** `5`
- **User Story:** As a `SysAdmin`, I want to view and update runtime `SystemSetting` parameters (MinIO max upload size, global allowed MIME list, Gitea API URL/token/webhook secret, OAuth2 client configs, SMTP relay) with encrypted secrets masked in UI/API responses and full before/after `AuditLog` capture.
- **Related OpenAPI Endpoints:**
  - `GET /api/v1/sysadmin/settings`
  - `PUT /api/v1/sysadmin/settings/:key`
- **Impacted Prisma Models:** `SystemSetting`, `AuditLog`
- **Acceptance Criteria:**
  - **Given** `SystemSetting` rows where `isSecret === true` (e.g., `gitea.adminToken`, `smtp.password`), **When** `GET /api/v1/sysadmin/settings` responds, **Then** secret values are masked (`"********abcd"`) and never transmitted in cleartext.
  - **Given** `SysAdmin` updates `storage.maxUploadSizeMb` from `50` to `100` via `PUT /api/v1/sysadmin/settings/storage.maxUploadSizeMb`, **Then** `StorageService` enforces the new `100 MB` ceiling immediately without restarting `api`, and `AuditLog` records `beforeJson: { maxMb: 50 }` and `afterJson: { maxMb: 100 }`.
- **Automated Test Cases:**
  - **Jest (`sysadmin-settings.service.spec.ts`):** Test secret masking serializer, AES encryption for secret settings, and Zod validation per `SettingCategory`.
  - **Supertest (`sysadmin-settings.e2e-spec.ts`):** Verify `ADMIN`/`TEACHER` receive `403` on `/api/v1/sysadmin/settings`, and verify `PUT` creates an immutable `AuditLog` entry.
  - **Playwright (`sysadmin-settings.spec.ts`):** Update upload size limit in `SysAdmin` portal and verify toast confirmation + Audit Log row appearance.

---

### `US-011` — BullMQ Queue Telemetry, Storage/Gitea Health Monitor & Failed-Job Recovery
- **Sprint:** Sprint 2 | **Actor:** `SysAdmin` | **Story Points:** `5`
- **User Story:** As a `SysAdmin`, I want a real-time infrastructure dashboard displaying BullMQ queue depths (`waiting`, `active`, `completed`, `failed`, `delayed`), Redis memory usage, MinIO bucket statistics, and Gitea API status, with one-click retry for failed jobs and manual metadata backup triggers.
- **Related OpenAPI Endpoints:**
  - `GET /api/v1/sysadmin/infrastructure/overview`
  - `GET /api/v1/sysadmin/queues`
  - `POST /api/v1/sysadmin/queues/:queueName/jobs/:jobId/retry`
  - `POST /api/v1/sysadmin/backups/trigger`
- **Impacted Prisma Models:** `AuditLog`, `SystemSetting`
- **Acceptance Criteria:**
  - **Given** all 5 BullMQ queues are registered, **When** `SysAdmin` opens `/sysadmin/queues`, **Then** live job counts and failure stack excerpts are displayed per queue.
  - **Given** a failed job in `gitea-autograde`, **When** `SysAdmin` triggers `POST /api/v1/sysadmin/queues/gitea-autograde/jobs/:jobId/retry`, **Then** BullMQ re-queues the job, `AuditLog` records `SYSADMIN_QUEUE_JOB_RETRY`, and `200 OK` is returned.
  - **Given** `SysAdmin` clicks "Trigger Snapshot Backup", **When** `POST /api/v1/sysadmin/backups/trigger` executes, **Then** an async worker dumps non-binary system configuration & catalog metadata to MinIO and logs completion in `AuditLog`.
- **Automated Test Cases:**
  - **Jest (`queue-monitor.service.spec.ts`):** Test BullMQ queue inspection adapter and unknown queue name rejection (`404`).
  - **Supertest (`sysadmin-queues.e2e-spec.ts`):** Inject a synthetic failed BullMQ job, invoke retry endpoint as `SYSADMIN` (2FA), and assert job transitions out of `failed` state + `AuditLog` entry exists.
  - **Playwright (`sysadmin-infra-dashboard.spec.ts`):** Verify `SysAdmin` Infrastructure Overview renders healthy badges for PostgreSQL, Redis, MinIO (4 buckets), and Gitea.

---

### `US-012` — Immutable `AuditLog` Forensics Explorer & Compliance Export
- **Sprint:** Sprint 2 | **Actor:** `SysAdmin` | **Story Points:** `5`
- **User Story:** As a `SysAdmin`, I want to search, filter, inspect JSON diffs (`beforeJson` vs `afterJson`), and export immutable `AuditLog` records by actor, role, action, target entity, IP address, and date range, so that every privileged or grade-altering event is forensically traceable.
- **Related OpenAPI Endpoints:**
  - `GET /api/v1/sysadmin/audit-logs`
  - `GET /api/v1/sysadmin/audit-logs/export`
- **Impacted Prisma Models:** `AuditLog`, `User`
- **Acceptance Criteria:**
  - **Given** `SYSADMIN`, `ADMIN`, or `TEACHER` executes a tracked mutation (setting update, enrollment change, user lock, grade modification, ticket resolution), **When** `AuditLogInterceptor` / service hook runs, **Then** `actorId`, `actorRole`, `action`, `targetEntity`, `targetId`, `beforeJson`, `afterJson`, `ipAddress`, and `userAgent` are persisted.
  - **Given** `SysAdmin` filters by `actorRole=TEACHER&action=GRADE_UPDATED&from=...&to=...`, **When** `GET /api/v1/sysadmin/audit-logs` is called, **Then** cursor/offset paginated logs return in `< 200ms` utilizing composite indexes, and no edit/delete endpoints exist anywhere in the API.
- **Automated Test Cases:**
  - **Jest (`audit-log.interceptor.spec.ts`):** Verify sensitive fields (`passwordHash`, `encryptedSecret`, tokens) are automatically scrubbed before writing `beforeJson`/`afterJson`.
  - **Supertest (`audit-logs.e2e-spec.ts`):** Perform an `ADMIN` user lock and a `TEACHER` grade update, then query `/api/v1/sysadmin/audit-logs` and `/export?format=csv` asserting exact trail capture.
  - **Playwright (`sysadmin-audit-explorer.spec.ts`):** Filter audit table by action, open side-sheet JSON diff viewer, and verify `beforeJson` vs `afterJson` highlighting.

---

### `US-013` — Emergency Maintenance Mode Lockout & Academic Non-Interference Guardrails
- **Sprint:** Sprint 2 | **Actor:** `SysAdmin` | **Story Points:** `3`
- **User Story:** As a `SysAdmin`, I want a global Emergency Maintenance Mode switch that gracefully blocks `ADMIN`, `TEACHER`, and `STUDENT` write/portal access with a custom banner while preserving `SYSADMIN` recovery access, without ever granting `SYSADMIN` access to student grades or course materials.
- **Related OpenAPI Endpoints:**
  - `POST /api/v1/sysadmin/maintenance`
  - `GET /api/v1/system/public-status`
- **Impacted Prisma Models:** `SystemSetting`, `AuditLog`
- **Acceptance Criteria:**
  - **Given** `SysAdmin` enables Maintenance Mode (`{ enabled: true, reason: "Database security patching", estimatedEndAt }`), **When** any `STUDENT`, `TEACHER`, or `ADMIN` calls protected API endpoints, **Then** `MaintenanceGuard` returns `503 Service Unavailable` (`SYSTEM_UNDER_MAINTENANCE`), while `SYSADMIN` endpoints and `/api/v1/health` remain operational.
  - **Given** Maintenance Mode is disabled (`{ enabled: false }`), **Then** Redis `sys:maintenance` updates immediately and normal operations resume with full `AuditLog` trail.
- **Automated Test Cases:**
  - **Jest (`maintenance.guard.spec.ts`):** Test Redis flag evaluation and `SYSADMIN` / `/health` / `/auth/login` exemptions.
  - **Supertest (`maintenance-lockout.e2e-spec.ts`):** Enable maintenance as `SYSADMIN`, assert `STUDENT` gets `503`, disable maintenance, assert `STUDENT` gets `200`.
  - **Playwright (`maintenance-banner.spec.ts`):** Toggle Maintenance Mode in `SysAdmin` UI and verify `Student` browser session displays the `/maintenance` status screen.

---

# EPIC 4 — Admin Academic Operations & Cohort Automation (Zero Paperwork)
**Sprint:** Sprint 2 | **Total Points:** 23 SP (`US-014` – `US-017`)

---

### `US-014` — Academic Terms, Departments, Course Catalog & Section Provisioning
- **Sprint:** Sprint 2 | **Actor:** `Admin` | **Story Points:** `5`
- **User Story:** As an `Admin`, I want to manage `AcademicTerm`s, `Department`s, catalog `Course`s, and `CourseSection`s (automatically provisioning the corresponding Gitea organization namespace per section), so that each semester's academic structure is ready without manual IT tickets.
- **Related OpenAPI Endpoints:**
  - `GET /api/v1/admin/terms`, `POST /api/v1/admin/terms`, `PATCH /api/v1/admin/terms/:termId`
  - `GET /api/v1/admin/departments`, `POST /api/v1/admin/departments`
  - `GET /api/v1/admin/courses`, `POST /api/v1/admin/courses`
  - `GET /api/v1/admin/sections`, `POST /api/v1/admin/sections`
- **Impacted Prisma Models:** `AcademicTerm`, `Department`, `Course`, `CourseSection`, `AuditLog`
- **Acceptance Criteria:**
  - **Given** an authenticated `ADMIN` (`tfaVerified: true`), **When** setting an `AcademicTerm` to `isCurrent: true` via `PATCH /api/v1/admin/terms/:termId`, **Then** `prisma.$transaction` atomically clears `isCurrent` on previous terms and activates the target term.
  - **Given** valid `courseId` and `termId`, **When** `Admin` calls `POST /api/v1/admin/sections` (`sectionCode: "CS301-01"`), **Then** `CourseSection` is created, Gitea API provisions private organization `2026f-cs301-01` (`giteaOrgName`), and duplicate `(courseId, termId, sectionCode)` returns `409 Conflict`.
- **Automated Test Cases:**
  - **Jest (`academic-catalog.service.spec.ts`):** Test single-current-term invariant and date validation (`startDate < endDate`).
  - **Supertest (`admin-catalog.e2e-spec.ts`):** Create Term -> Department -> Course -> Section end-to-end via Supertest, verifying `AuditLog` creation and `409` on duplicate codes.
  - **Playwright (`admin-catalog-setup.spec.ts`):** Create a new Course and CourseSection via `Admin` portal forms (`react-hook-form` + `zod`) and verify table update.

---

### `US-015` — Bulk CSV Cohort User Import (`Teacher` & `Student`) & Lifecycle Controls
- **Sprint:** Sprint 2 | **Actor:** `Admin` | **Story Points:** `8`
- **User Story:** As an `Admin`, I want to bulk-import hundreds of `Teacher` and `Student` accounts via CSV with row-by-row Zod schema validation, dry-run preview, Gitea user mapping, and account lock/unlock controls, eliminating manual account creation paperwork.
- **Related OpenAPI Endpoints:**
  - `GET /api/v1/admin/users`
  - `POST /api/v1/admin/users/import-csv`
  - `PATCH /api/v1/admin/users/:userId/status`
- **Impacted Prisma Models:** `User`, `RefreshTokenSession`, `AuditLog`
- **Acceptance Criteria:**
  - **Given** a CSV containing 50 rows (`email,fullName,institutionalCode,role,sectionCode`), **When** `POST /api/v1/admin/users/import-csv` runs with 2 malformed emails/duplicate codes, **Then** structured row-level errors (`[{ row: 14, field: "email", reason }]`) are returned, valid rows are transactionally imported (or rolled back when `atomic: true`), and `ADMIN` is strictly blocked from creating `SYSADMIN` or `ADMIN` roles via CSV (`403 PRIVILEGE_ESCALATION_BLOCKED`).
  - **Given** an active user, **When** `Admin` locks the user via `PATCH /api/v1/admin/users/:userId/status` (`{ status: "LOCKED" }`), **Then** all active `RefreshTokenSession`s and Redis `jti`s for that user are revoked immediately and logged in `AuditLog`.
- **Automated Test Cases:**
  - **Jest (`csv-import.parser.spec.ts`):** Test CSV streaming parser, BOM/UTF-8 Vietnamese diacritics handling, duplicate institutional code detection, and forbidden role rejection (`SYSADMIN` in CSV).
  - **Supertest (`admin-csv-import.e2e-spec.ts`):** Upload mixed valid/invalid CSV payload, verify row error diagnostics, import valid CSV, then lock an imported user and assert immediate `401` on their active token.
  - **Playwright (`admin-bulk-import.spec.ts`):** Upload sample CSV in `Admin` Users page, review validation table preview, confirm import, and search newly created students.

---

### `US-016` — Section Enrollment Automation & Instant Redis Context Cache Invalidation
- **Sprint:** Sprint 2 | **Actor:** `Admin` | **Story Points:** `5`
- **User Story:** As an `Admin`, I want to assign `TEACHER`s (`TA`s) and enroll `STUDENT`s into `CourseSection`s (individually or in bulk) while automatically busting Redis `CourseContextGuard` cache entries, so that access rights take effect instantaneously.
- **Related OpenAPI Endpoints:**
  - `POST /api/v1/admin/sections/:sectionId/enrollments`
  - `DELETE /api/v1/admin/sections/:sectionId/enrollments/:enrollmentId`
- **Impacted Prisma Models:** `CourseEnrollment`, `CourseSection`, `AuditLog`
- **Acceptance Criteria:**
  - **Given** `CourseSection` has `capacity = 60`, **When** `Admin` enrolls `STUDENT` users exceeding capacity without explicit override flag, **Then** `409 Conflict ('SECTION_CAPACITY_EXCEEDED')` is returned.
  - **Given** `Student A` is removed/dropped via `DELETE /api/v1/admin/sections/:sectionId/enrollments/:enrollmentId`, **When** `Student A` immediately requests `GET /api/v1/sections/:sectionId/curriculum`, **Then** Redis key `ctx:enroll:{sectionId}:{studentAId}` has already been invalidated and `CourseContextGuard` denies access (`403`) with zero stale-cache window.
- **Automated Test Cases:**
  - **Jest (`enrollment.service.spec.ts`):** Test capacity checks, role compatibility (`GlobalRole.TEACHER` -> `SectionRole.TEACHER`), and Redis cache key invalidation calls.
  - **Supertest (`enrollment-cache-sync.e2e-spec.ts`):** Verify `Student A` gets `403` before enrollment -> `Admin` enrolls `Student A` -> `Student A` immediately gets `200` -> `Admin` removes enrollment -> `Student A` immediately gets `403`.
  - **Playwright (`admin-enrollments.spec.ts`):** Assign `Teacher` and 2 `Student`s to a section via `Admin` Enrollment drawer and verify roster counts update.

---

### `US-017` — Global Grading Policy Governance, Escalated Ticket Overrides & Institution Analytics
- **Sprint:** Sprint 2 | **Actor:** `Admin` | **Story Points:** `5`
- **User Story:** As an `Admin`, I want to configure term-wide grading scales/extension ceilings, adjudicate `AcademicTicket`s escalated beyond instructor authority (`ESCALATED_ADMIN` / `LEAVE_EXCESS_OVERRIDE`), and view institution-wide asynchronous engagement analytics.
- **Related OpenAPI Endpoints:**
  - `PATCH /api/v1/admin/tickets/:ticketId/override`
  - `GET /api/v1/admin/analytics/overview`
- **Impacted Prisma Models:** `AcademicTerm`, `AcademicTicket`, `Submission`, `GradeRecord`, `CourseEnrollment`, `AuditLog`
- **Acceptance Criteria:**
  - **Given** a `DEADLINE_EXTENSION` ticket exceeding the instructor's max extension days (`status: ESCALATED_ADMIN`), **When** `Admin` approves it via `PATCH /api/v1/admin/tickets/:ticketId/override` with `requestedDueDate`, **Then** `prisma.$transaction` marks `AcademicTicket.status = APPROVED`, sets `Submission.effectiveDueDate = requestedDueDate`, and writes an immutable `AuditLog`.
  - **Given** active sections across departments, **When** `Admin` calls `GET /api/v1/admin/analytics/overview`, **Then** aggregated KPIs (total active learners, telemetry attendance rate by department, submission on-time rate, open vs resolved tickets, and grade distribution) are returned cleanly.
- **Automated Test Cases:**
  - **Jest (`admin-ticket-override.service.spec.ts`):** Test state transition guards (`PENDING_TEACHER` vs `ESCALATED_ADMIN`) and `effectiveDueDate` calculation.
  - **Supertest (`admin-override-analytics.e2e-spec.ts`):** Escalate ticket as `TEACHER`, approve override as `ADMIN` (2FA), verify `Submission.effectiveDueDate` updated + `AuditLog` recorded.
  - **Playwright (`admin-analytics-tickets.spec.ts`):** Review escalated ticket S3 evidence in `Admin` portal, approve override, and verify KPI cards render on `/admin/analytics`.

---

# EPIC 5 — Asynchronous Curriculum & Conditional Unlock Engine
**Sprint:** Sprint 3 | **Total Points:** 29 SP (`US-018` – `US-021`)

---

### `US-018` — Hierarchical Curriculum Studio (`Module` -> `Lesson`: S3 Video, PDF, Markdown & Quiz)
- **Sprint:** Sprint 3 | **Actor:** `Teacher` | **Story Points:** `8`
- **User Story:** As a `Teacher`, I want to build an ordered curriculum tree (`Module` -> `Lesson`) supporting MinIO S3-uploaded videos, PDFs, rich Markdown notes, and structured auto-graded quizzes within my assigned `CourseSection`, so that students can learn asynchronously without live lecture scheduling.
- **Related OpenAPI Endpoints:**
  - `GET /api/v1/sections`
  - `GET /api/v1/sections/:sectionId/curriculum`
  - `POST /api/v1/sections/:sectionId/modules`, `PATCH /api/v1/sections/:sectionId/modules/:moduleId`
  - `POST /api/v1/sections/:sectionId/modules/:moduleId/lessons`, `PATCH /api/v1/sections/:sectionId/lessons/:lessonId`
  - `POST /api/v1/storage/presign-upload`
- **Impacted Prisma Models:** `CourseSection`, `Module`, `Lesson`, `AuditLog`
- **Acceptance Criteria:**
  - **Given** `Teacher` is assigned to `Section A`, **When** uploading a 300 MB `MP4` lecture, **Then** the file uploads directly from the browser to MinIO bucket `lms-curriculum` via `POST /api/v1/storage/presign-upload` without traversing NestJS RAM, storing `minioObjectKey` and `mediaDurationSec` on `Lesson`.
  - **Given** a `QUIZ` lesson with `quizSchemaJson`, **When** serialized to a `STUDENT`, **Then** `correctOptionIds` / answer hashes are strictly stripped from the response DTO to prevent client DevTools inspection cheating.
  - **Given** unpublished `Module`s or `Lesson`s (`isPublished: false`), **When** a `STUDENT` calls `GET /api/v1/sections/:sectionId/curriculum`, **Then** draft items are hidden from students while visible to the section's `TEACHER`.
- **Automated Test Cases:**
  - **Jest (`curriculum.serializer.spec.ts`):** Verify `QUIZ` answer keys are scrubbed for `STUDENT` role and preserved for `TEACHER`.
  - **Supertest (`curriculum-crud.e2e-spec.ts`):** Create Module + 4 Lesson types (`VIDEO`, `DOCUMENT_PDF`, `MARKDOWN`, `QUIZ`) as `Teacher A`, verify `Teacher B` (unassigned) receives `403`, and verify `Student` cannot see unpublished lessons or quiz answers.
  - **Playwright (`teacher-curriculum-builder.spec.ts`):** Build a 2-module curriculum with video upload and quiz builder in `Teacher` workspace and publish.

---

### `US-019` — Cycle-Safe DAG Conditional Release Engine (`UnlockRule`)
- **Sprint:** Sprint 3 | **Actor:** `Teacher` | **Story Points:** `8`
- **User Story:** As a `Teacher`, I want to attach `UnlockRule` conditions (`AND`/`OR` combinations of `minWatchPercent >= 85%` on prerequisite video lessons and `minQuizScore >= 70%` on checkpoint quizzes) to target `Lesson`s, `Module`s, and `Assignment` portals, with automatic cycle detection.
- **Related OpenAPI Endpoints:**
  - `POST /api/v1/sections/:sectionId/unlock-rules`
  - `DELETE /api/v1/sections/:sectionId/unlock-rules/:ruleId`
  - `GET /api/v1/sections/:sectionId/lessons/:lessonId/content`
- **Impacted Prisma Models:** `UnlockRule`, `Module`, `Lesson`, `Assignment`, `LearningTelemetry`
- **Acceptance Criteria:**
  - **Given** `Lesson 2` requires `Lesson 1 (watchPercent >= 85%)` AND `Quiz 1 (score >= 80%)`, **When** `Teacher` attempts to add a rule making `Lesson 1` depend on `Lesson 2`, **Then** topological sort / DFS cycle detection rejects the rule with `400 Bad Request ('PREREQUISITE_DAG_CYCLE_DETECTED')`.
  - **Given** `Student` has watched only `50%` of `Lesson 1`, **When** `Student` requests `GET /api/v1/sections/:sectionId/lessons/:lesson2Id/content` or attempts to submit a gated `Assignment`, **Then** the server enforces the gate and returns `403 Forbidden ('CONTENT_LOCKED_BY_PREREQUISITE')` with unmet condition metadata.
- **Automated Test Cases:**
  - **Jest (`unlock-dag.evaluator.spec.ts`):** Unit-test cycle detection (2-node and 4-node cycles), `AND`/`OR` boolean evaluation trees, and composite `conditionsJson` rules.
  - **Supertest (`conditional-unlock.e2e-spec.ts`):** Configure rule gating `Lesson 2` and `Assignment 1`; assert `Student` receives `403` on both before meeting criteria.
  - **Playwright (`teacher-unlock-rules.spec.ts`):** Configure conditional release rule in `Teacher` DAG Rule Drawer and verify lock icons + prerequisite tooltips appear in `Student` portal.

---

### `US-020` — S3 Video Range Streaming & Anti-Fast-Forward Heartbeat Telemetry
- **Sprint:** Sprint 3 | **Actor:** `Student` | **Story Points:** `8`
- **User Story:** As a `Student`, I want smooth HTTP Range video playback via short-lived MinIO pre-signed GET URLs while the player reports 15-second playback interval heartbeats (`watchedRangesJson`), accurately tracking watched coverage without letting fast-forwarding spoof completion.
- **Related OpenAPI Endpoints:**
  - `GET /api/v1/sections/:sectionId/lessons/:lessonId/content`
  - `POST /api/v1/sections/:sectionId/lessons/:lessonId/heartbeat`
- **Impacted Prisma Models:** `Lesson`, `LearningTelemetry`
- **Acceptance Criteria:**
  - **Given** an unlocked `VIDEO` lesson (`mediaDurationSec = 600`), **When** `Student` watches continuously, **Then** `VideoTelemetryPlayer` sends `POST .../heartbeat` every 15s (`{ startSec, endSec, currentPosSec, playbackRate }`), merging non-overlapping intervals in `watchedRangesJson` and updating `watchedSeconds` and `watchPercent`.
  - **Given** `Student` drags the scrubber directly from `00:10` to `09:55` without watching the intermediate segments or sets `playbackRate > 2.0`, **When** the heartbeat is evaluated, **Then** skipped intervals are **not** merged into `watchedRangesJson` and `watchPercent` cannot be spoofed to `100%`.
- **Automated Test Cases:**
  - **Jest (`telemetry-interval-merger.spec.ts`):** Test interval union algorithm (`[[0,15],[10,30],[100,115]] -> 45s`), max delta validation per heartbeat interval, and playback speed clamping (`<= 2.0x`).
  - **Supertest (`video-heartbeat.e2e-spec.ts`):** Attempt spoofed jump heartbeat (`startSec: 0, endSec: 600` in 1 request) and assert `400`/`watchPercent` anti-cheat clamp; submit valid sequential intervals and assert accurate `watchPercent`.
  - **Playwright (`student-video-telemetry.spec.ts`):** Play seeded sample video in `Student` workspace, observe progress bar sync via heartbeat responses, and reload page to verify resume position (`maxPositionSec`).

---

### `US-021` — Automated Zero-Contact Attendance Crediting & Quiz-Triggered Progression
- **Sprint:** Sprint 3 | **Actor:** `Student`, `Teacher` | **Story Points:** `5`
- **User Story:** As a `Student` and `Teacher`, I want meeting a lesson's `requiredWatchPercent` and passing checkpoint quizzes (`minPassScore`) to automatically credit section attendance (`attendanceCredited = true`) and unlock downstream modules/assignments in real time, eliminating manual roll calls.
- **Related OpenAPI Endpoints:**
  - `POST /api/v1/sections/:sectionId/lessons/:lessonId/quiz-attempt`
  - `GET /api/v1/sections/:sectionId/telemetry/attendance`
- **Impacted Prisma Models:** `LearningTelemetry`, `CourseEnrollment`, `UnlockRule`, `Lesson`
- **Acceptance Criteria:**
  - **Given** `Student` reaches `watchPercent >= 85%` on `Lesson 1` AND submits `POST .../quiz-attempt` scoring `90% >= minPassScore (80%)`, **When** evaluation runs (synchronously + `curriculum-unlock` worker), **Then** `LearningTelemetry.completionStatus = 'COMPLETED'`, `attendanceCredited = true`, `CourseEnrollment.attendanceRate` recalculates, and `Lesson 2` + `Assignment 1` immediately transition to `UNLOCKED`.
  - **Given** `Teacher` opens `/teacher/sections/:id/attendance`, **When** `GET /api/v1/sections/:sectionId/telemetry/attendance` responds, **Then** each enrolled student's per-module completion, watched minutes, `attendanceRate`, and last active timestamp are displayed.
- **Automated Test Cases:**
  - **Jest (`attendance-calculator.service.spec.ts`):** Test `attendanceRate` percentage computation across published required lessons.
  - **Supertest (`unlock-progression.e2e-spec.ts`):** Complete `Lesson 1` telemetry + pass `Quiz 1`, then assert `GET .../lessons/:lesson2Id/content` changes from `403` to `200 OK` and `attendanceRate > 0`.
  - **Playwright (`conditional-unlock-journey.spec.ts`):** Student completes video + quiz -> UI automatically unlocks locked Assignment card without page crash -> Teacher verifies green `Credited` attendance badge.

---

# EPIC 6 — Direct Assignment & Multi-Modal Submission Engine (File, Rich-Text & Gitea)
**Sprint:** Sprint 4 | **Total Points:** 34 SP (`US-022` – `US-025`)

---

### `US-022` — Multi-Modal Assignment Configuration, Late-Penalty Engine & Weighted `Rubric` Studio
- **Sprint:** Sprint 4 | **Actor:** `Teacher` | **Story Points:** `8`
- **User Story:** As a `Teacher`, I want to create individual or group assignments across 4 submission modes (`RICH_TEXT`, `FILE_UPLOAD`, `MEDIA_RECORD`, `GITEA_REPO`) with `availableFrom`, `dueDate`, `hardCutOffDate`, automatic daily late-penalty rules, and multi-level `Rubric` matrices.
- **Related OpenAPI Endpoints:**
  - `GET /api/v1/sections/:sectionId/assignments`
  - `POST /api/v1/sections/:sectionId/assignments`
  - `PATCH /api/v1/sections/:sectionId/assignments/:assignmentId`
  - `PUT /api/v1/sections/:sectionId/assignments/:assignmentId/rubric`
- **Impacted Prisma Models:** `Assignment`, `Rubric`, `RubricCriterion`, `AuditLog`
- **Acceptance Criteria:**
  - **Given** `Teacher` submits an assignment form, **When** `availableFrom >= dueDate` or `dueDate > hardCutOffDate`, **Then** Zod / DTO validation rejects the payload with `400 Bad Request`.
  - **Given** `Teacher` configures a `Rubric` via `PUT .../rubric` with criteria `[Design (40 pts), Implementation (40 pts), Testing (20 pts)]`, **When** criterion max points do not sum to `Assignment.maxScore` (`100`), **Then** validation returns `400 ('RUBRIC_POINTS_MISMATCH')`; when valid, `Rubric` and ordered `RubricCriterion` rows are saved in a single `prisma.$transaction`.
- **Automated Test Cases:**
  - **Jest (`late-penalty.calculator.spec.ts`):** Test on-time (`0%`), 1-minute late (`1 day * penalty%`), multi-day ceiling (`maxLatePenaltyPercent`), `effectiveDueDate` extension override, and post-`hardCutOffDate` rejection.
  - **Supertest (`assignments-rubric.e2e-spec.ts`):** Create assignments for all 4 `SubmissionMode`s and attach a 3-criterion `Rubric`; verify `Rubric` locking once student grading begins.
  - **Playwright (`teacher-assignment-rubric.spec.ts`):** Author an Assignment + interactive Rubric matrix in `Teacher` Studio and verify student-facing rubric preview renders.

---

### `US-023` — Direct Browser Rich-Text / Markdown Authoring with Auto-Save & Versioned Attempts
- **Sprint:** Sprint 4 | **Actor:** `Student` | **Story Points:** `5`
- **User Story:** As a `Student`, I want to write Rich-Text / Markdown responses directly inside the LMS with periodic draft auto-saving and submit finalized immutable `SubmissionAttempt` snapshots (`Attempt 1..N`) without losing work on network blips.
- **Related OpenAPI Endpoints:**
  - `PUT /api/v1/sections/:sectionId/assignments/:assignmentId/draft`
  - `POST /api/v1/sections/:sectionId/assignments/:assignmentId/submit-text`
  - `GET /api/v1/sections/:sectionId/assignments/:assignmentId/my-submission`
- **Impacted Prisma Models:** `Submission`, `SubmissionAttempt`
- **Acceptance Criteria:**
  - **Given** `Student` types in `RichTextSubmissionEditor`, **When** 10 seconds elapse after keystroke idle, **Then** `PUT .../draft` saves `draftContentJson` and `draftUpdatedAt` without consuming one of `Assignment.maxAttempts`.
  - **Given** `Student` clicks "Submit Final Attempt", **When** `POST .../submit-text` runs, **Then** server UTC timestamp computes `isLate` and `latePenalty`, computes `SHA-256` of normalized text content, creates append-only `SubmissionAttempt` (`attemptNumber = latestAttemptNumber + 1`), and rejects if `latestAttemptNumber >= maxAttempts` (`409 MAX_ATTEMPTS_REACHED`).
- **Automated Test Cases:**
  - **Jest (`rich-text-submission.service.spec.ts`):** Verify HTML/Markdown XSS sanitization, `SHA-256` digest generation, and `maxAttempts` enforcement.
  - **Supertest (`submit-text-versions.e2e-spec.ts`):** Save draft -> Submit `Attempt 1` -> Edit & Submit `Attempt 2` -> Verify `Attempt 1` content and timestamp remain completely untouched in DB.
  - **Playwright (`student-richtext-autosave.spec.ts`):** Type essay, verify `"Draft saved"` badge, reload browser tab, confirm draft restoration, and submit `Attempt 1`.

---

### `US-024` — Direct-to-MinIO Pre-Signed File/Media Submission with `SHA-256` Non-Repudiation
- **Sprint:** Sprint 4 | **Actor:** `Student` | **Story Points:** `8`
- **User Story:** As a `Student`, I want to drag-and-drop files or record browser audio/video directly to MinIO via Pre-signed `PUT` URLs with strict MIME/size validation, client + BullMQ worker `SHA-256` checksum verification, and full `Attempt 1..N` receipt history.
- **Related OpenAPI Endpoints:**
  - `POST /api/v1/storage/presign-upload`
  - `GET /api/v1/storage/presign-download`
  - `POST /api/v1/sections/:sectionId/assignments/:assignmentId/submit-file`
  - `GET /api/v1/sections/:sectionId/assignments/:assignmentId/my-submission`
- **Impacted Prisma Models:** `Submission`, `SubmissionAttempt`, `SystemSetting`
- **Acceptance Criteria:**
  - **Given** an assignment allowing `["application/pdf", "application/zip"]` up to `25 MB`, **When** `Student` requests `POST /api/v1/storage/presign-upload` for `.exe` (`application/x-msdownload`) or a `40 MB` file, **Then** NestJS rejects immediately with `400 Bad Request` before issuing any S3 URL.
  - **Given** a valid PDF, **When** the browser computes WebCrypto `SHA-256`, uploads directly via `PUT` to MinIO (`lms-submissions`), and commits via `POST .../submit-file`, **Then** NestJS verifies `HeadObject` on MinIO, creates `SubmissionAttempt` (`attemptNumber = N`, `minioKey`, `sha256`), and BullMQ `submission-integrity` worker streams the MinIO object to set `checksumVerified = true` (or flags tampering if binary magic bytes / hash mismatch).
- **Automated Test Cases:**
  - **Jest (`storage-presign.service.spec.ts`):** Test MIME whitelist matching, size ceiling intersection (`min(assignment.maxFileSizeMb, systemSetting.maxMb)`), and deterministic S3 object key sanitization against path traversal (`../`).
  - **Supertest (`minio-direct-submission.e2e-spec.ts`):** Request presigned PUT -> upload real PDF buffer directly to MinIO container -> commit submission -> await BullMQ worker -> assert `checksumVerified === true` and exact `sha256` match.
  - **Playwright (`student-file-upload-attempts.spec.ts`):** Drag-and-drop `v1.pdf` (`Attempt 1`) and `v2.pdf` (`Attempt 2`), verifying both attempts display distinct timestamps, file sizes, and `SHA-256` digital receipts.

---

### `US-025` — Automated Gitea Coding Assignment Pipeline & Sandboxed BullMQ Auto-Grader
- **Sprint:** Sprint 4 | **Actor:** `Teacher`, `Student` | **Story Points:** `13`
- **User Story:** As a `Teacher` and `Student`, I want coding assignments (`GITEA_REPO`) to automatically generate a private student Git repository from the teacher's Gitea starter template, verify `git push` webhooks via `X-Gitea-Signature` (HMAC-SHA256), run automated test suites inside a sandboxed BullMQ worker, and post scores/logs directly into `SubmissionAttempt` and `GradeRecord`.
- **Related OpenAPI Endpoints:**
  - `POST /api/v1/sections/:sectionId/assignments/:assignmentId/gitea/provision`
  - `POST /api/v1/webhooks/gitea`
  - `GET /api/v1/sections/:sectionId/assignments/:assignmentId/my-submission`
- **Impacted Prisma Models:** `Assignment`, `Submission`, `SubmissionAttempt`, `GradeRecord`, `AuditLog`
- **Acceptance Criteria:**
  - **Given** an unlocked `GITEA_REPO` assignment linked to a Gitea template repo, **When** `Student` calls `POST .../gitea/provision`, **Then** NestJS invokes Gitea REST API to generate a private student repository, grants student write access, registers the push webhook with a cryptographic secret, and stores `giteaCloneUrl` on `Submission` (idempotent on repeated clicks).
  - **Given** Gitea fires `POST /api/v1/webhooks/gitea` upon `git push`, **When** `X-Gitea-Signature` is missing or fails `crypto.timingSafeEqual` HMAC-SHA256 verification against raw request bytes, **Then** NestJS rejects with `401 Unauthorized` without enqueuing any BullMQ job.
  - **Given** a valid signed push webhook before `hardCutOffDate`, **When** `gitea-autograde` BullMQ worker processes the job, **Then** it clones exact `giteaCommitSha`, overlays immutable teacher test files (preventing student test tampering), runs tests with strict timeout (`30s`), persists `autogradeStatus`, `autogradeScore`, and `autogradeLogJson` on `SubmissionAttempt`, and updates `GradeRecord` (`finalScore` net of `latePenalty`).
- **Automated Test Cases:**
  - **Jest (`gitea-webhook-hmac.spec.ts` & `autograde-runner.spec.ts`):** Test constant-time HMAC signature verification, infinite-loop timeout kill (`30s`), and student test-file overwrite protection.
  - **Supertest (`gitea-autograde-pipeline.e2e-spec.ts`):** Provision repo against live/test Gitea -> push failing code -> verify webhook enqueues job & records partial score -> push passing code (`Attempt 2`) -> assert `autogradeStatus: 'PASSED'` and `GradeRecord.finalScore === 100`.
  - **Playwright (`student-gitea-submission.spec.ts`):** Click `"Provision Git Workspace"` in `Student` portal, verify clone URL + commit history UI, trigger push, and verify live auto-grader test report logs render in browser.

---

# EPIC 7 — Inline Rubric Grading, Peer Review & Zero-Contact Workflows
**Sprint:** Sprint 5 | **Total Points:** 34 SP (`US-026` – `US-030`)

---

### `US-026` — Split-Screen Browser Grading Studio (`InlineAnnotation` & Auto-Summed `Rubric`)
- **Sprint:** Sprint 5 | **Actor:** `Teacher` | **Story Points:** `8`
- **User Story:** As a `Teacher`, I want to inspect student PDFs, code diffs, and Rich-Text essays directly in the browser without downloading files, pin spatial/line `InlineAnnotation` comments, and click `Rubric` levels that automatically compute `GradeRecord.finalScore` (including late penalties) with full `AuditLog` tracking.
- **Related OpenAPI Endpoints:**
  - `GET /api/v1/sections/:sectionId/assignments/:assignmentId/submissions`
  - `GET /api/v1/sections/:sectionId/submissions/:submissionId`
  - `POST /api/v1/sections/:sectionId/attempts/:attemptId/annotations`
  - `PATCH /api/v1/sections/:sectionId/annotations/:annotationId`, `DELETE /api/v1/sections/:sectionId/annotations/:annotationId`
  - `POST /api/v1/sections/:sectionId/submissions/:submissionId/grade`
  - `GET /api/v1/sections/:sectionId/gradebook`
- **Impacted Prisma Models:** `Submission`, `SubmissionAttempt`, `InlineAnnotation`, `Rubric`, `GradeRecord`, `CourseEnrollment`, `AuditLog`
- **Acceptance Criteria:**
  - **Given** a student's `SubmissionAttempt` (PDF, Code, or Text), **When** `Teacher` highlights a bounding box (`PDF_REGION`), code lines (`CODE_LINE`), or text range (`TEXT_RANGE`) and saves a comment, **Then** `InlineAnnotation` is persisted and rendered at exact coordinates for both `Teacher` and owning `Student` (once grade is published).
  - **Given** `Teacher` selects Rubric performance levels across all criteria and clicks `"Publish Grade"`, **When** `POST .../grade` executes inside `prisma.$transaction`, **Then** `rawScore` sums criterion points, `latePenaltyApplied` deducts `attempt.latePenalty%`, `GradeRecord` is upserted, `CourseEnrollment.finalScore` refreshes, and `AuditLog` records `beforeJson`/`afterJson` grade state.
- **Automated Test Cases:**
  - **Jest (`rubric-grade-calculator.spec.ts`):** Test criterion sum validation (cannot exceed `criterion.maxPoints`), late-penalty deduction, peer-review weighting, and `CourseEnrollment` weighted average calculation.
  - **Supertest (`inline-grading.e2e-spec.ts`):** Pin `PDF_REGION` and `CODE_LINE` annotations, post rubric grade, modify grade a second time, and verify `AuditLog` captures exact old vs new `finalScore`.
  - **Playwright (`teacher-inline-grader.spec.ts`):** Open split-screen grader as `Teacher`, add inline annotation pin, click Rubric cells, publish grade, then log in as `Student` to verify inline pin and Rubric breakdown appear in Gradebook.

---

### `US-027` — Automated Double-Blind Peer Review Distribution & Anonymized Evaluation
- **Sprint:** Sprint 5 | **Actor:** `Teacher`, `Student` | **Story Points:** `8`
- **User Story:** As a `Teacher` and `Student`, I want assignments with `peerReviewEnabled: true` to automatically assign `K` randomized, double-blind peer submissions (`PeerReviewAssignment`) to each submitting student when the submission cutoff passes, ensuring neither author nor reviewer sees the other's real identity.
- **Related OpenAPI Endpoints:**
  - `POST /api/v1/sections/:sectionId/assignments/:assignmentId/peer-reviews/dispatch`
  - `GET /api/v1/sections/:sectionId/assignments/:assignmentId/peer-reviews/assigned`
  - `POST /api/v1/sections/:sectionId/peer-reviews/:peerReviewId/submit`
- **Impacted Prisma Models:** `Assignment`, `Submission`, `PeerReviewAssignment`, `GradeRecord`
- **Acceptance Criteria:**
  - **Given** `N >= 3` students submitted an assignment with `peerReviewsPerStudent = 2`, **When** BullMQ `academic-workflows` triggers at `hardCutOffDate` (or `Teacher` triggers manual dispatch), **Then** derangement/round-robin matching guarantees zero self-reviews (`submission.studentId !== reviewerStudentId`), balanced review load, and cryptographic `anonymousAlias` labels (e.g., `"Reviewer #8C4E"`).
  - **Given** `Student A` fetches `GET .../peer-reviews/assigned`, **When** inspecting the JSON network payload, **Then** `authorId`, `studentId`, `fullName`, `email`, and `giteaRepoOwner` are completely redacted from serialized artifacts; only `TEACHER` can view real mappings.
- **Automated Test Cases:**
  - **Jest (`peer-review-matcher.spec.ts`):** Test derangement graph construction for `N = 2..100` students (`K = 1..3`), proving zero self-assignment and deterministic fallback when `N <= K`.
  - **Supertest (`double-blind-peer-review.e2e-spec.ts`):** Dispatch peer reviews across 4 students, assert zero identity fields leak in `GET .../assigned` and `GET .../my-submission`, submit rubric reviews, and verify `peerReviewScoreAvg` updates on `GradeRecord`.
  - **Playwright (`student-peer-review.spec.ts`):** Complete anonymized peer rubric evaluation in `Student` Peer Review tab and verify author sees `"Reviewer #..."` feedback without identity disclosure.

---

### `US-028` — Zero-Contact Deadline Extension Ticket (`DEADLINE_EXTENSION`) with S3 Evidence
- **Sprint:** Sprint 5 | **Actor:** `Student`, `Teacher` | **Story Points:** `8`
- **User Story:** As a `Student`, I want to submit a digital Deadline Extension request (`AcademicTicket`) with supporting medical/official evidence uploaded to MinIO (`lms-tickets`), so that `Teacher` approval automatically extends my personal `Submission.effectiveDueDate` without emails or in-person visits.
- **Related OpenAPI Endpoints:**
  - `POST /api/v1/storage/presign-upload`
  - `POST /api/v1/sections/:sectionId/tickets`
  - `GET /api/v1/sections/:sectionId/tickets`
  - `PATCH /api/v1/sections/:sectionId/tickets/:ticketId/review`
- **Impacted Prisma Models:** `AcademicTicket`, `Submission`, `Assignment`, `AcademicTerm`, `AuditLog`
- **Acceptance Criteria:**
  - **Given** `Student` uploads a PDF medical certificate to `lms-tickets` via Pre-signed PUT, **When** `POST /api/v1/sections/:sectionId/tickets` (`type: 'DEADLINE_EXTENSION'`, `requestedDueDate`, `evidenceMinioKey`, `evidenceSha256`) is submitted, **Then** `AcademicTicket` opens in `PENDING_TEACHER` status with a unique `ticketCode` (`TKT-2026-XXXX`).
  - **Given** `Teacher` approves the ticket via `PATCH .../tickets/:ticketId/review` (`status: 'APPROVED'`), **When** `requestedDueDate` is within term policy limits, **Then** `prisma.$transaction` updates `Submission.effectiveDueDate = requestedDueDate` and logs `AuditLog`; when `Student` subsequently submits before `effectiveDueDate` (even after original `Assignment.dueDate` / `hardCutOffDate`), `isLate` evaluates to `false` and `latePenalty = 0`.
  - **Given** `requestedDueDate` exceeds instructor authority (e.g., `> 7 days` per `AcademicTerm.gradingPolicyJson`), **Then** `Teacher` can transition status to `ESCALATED_ADMIN` for `Admin` adjudication (`US-017`).
- **Automated Test Cases:**
  - **Jest (`extension-ticket.workflow.spec.ts`):** Test state machine transitions, policy max-day threshold checks, and retroactive/prospective `effectiveDueDate` penalty recalculation.
  - **Supertest (`deadline-extension.e2e-spec.ts`):** Create past-due assignment -> verify `Student` blocked or penalized -> file `DEADLINE_EXTENSION` ticket with S3 evidence -> `Teacher` approves -> `Student` submits -> assert `isLate === false` and `latePenalty === 0`.
  - **Playwright (`extension-ticket-flow.spec.ts`):** Student files extension request with PDF attachment -> Teacher previews evidence inline and clicks Approve -> Student sees updated personal countdown deadline and submits without penalty.

---

### `US-029` — Transparent Grade Appeal Workflow (`GRADE_APPEAL`) & Audited Re-Grading
- **Sprint:** Sprint 5 | **Actor:** `Student`, `Teacher` | **Story Points:** `5`
- **User Story:** As a `Student`, I want to submit a structured `GRADE_APPEAL` ticket referencing a published `GradeRecord` and specific Rubric criteria, allowing the `Teacher` (or `Admin` on escalation) to transparently review, adjust, or uphold the score with an immutable audit record.
- **Related OpenAPI Endpoints:**
  - `POST /api/v1/sections/:sectionId/tickets`
  - `PATCH /api/v1/sections/:sectionId/tickets/:ticketId/review`
- **Impacted Prisma Models:** `AcademicTicket`, `GradeRecord`, `Submission`, `CourseEnrollment`, `AuditLog`
- **Acceptance Criteria:**
  - **Given** a published `GradeRecord` (`finalScore: 72`), **When** `Student` submits `POST /api/v1/sections/:sectionId/tickets` (`type: 'GRADE_APPEAL'`, `gradeRecordId`, `reasonMarkdown`), **Then** `Submission.status` updates to `APPEALED`, `previousScore: 72` is snapshotted on `AcademicTicket`, and duplicate open appeals on the same `GradeRecord` return `409 Conflict`.
  - **Given** `Teacher` approves the appeal with `adjustedScore: 85` and `resolutionNote`, **When** `PATCH .../review` executes, **Then** `GradeRecord.finalScore` updates to `85`, `Submission.status` returns to `GRADED`, `CourseEnrollment.finalScore` recalculates, and `AuditLog` captures `{ previousScore: 72, adjustedScore: 85, ticketId }`.
- **Automated Test Cases:**
  - **Jest (`grade-appeal.service.spec.ts`):** Test duplicate active appeal prevention, score bounds (`0 <= adjustedScore <= assignment.maxScore`), and state rollback on rejection.
  - **Supertest (`grade-appeal.e2e-spec.ts`):** Publish grade `72` -> `Student` files appeal -> `Teacher` approves `85` -> assert `GradeRecord`, `AcademicTicket`, and `AuditLog` consistency.
  - **Playwright (`grade-appeal-flow.spec.ts`):** Student clicks `"Request Grade Appeal"` from Rubric view -> Teacher resolves with score adjustment -> Student views resolution note and updated grade badge.

---

### `US-030` — Contextual Q&A Forum (`ContextualThread`) & BullMQ At-Risk Early Warning Worker
- **Sprint:** Sprint 5 | **Actor:** `Student`, `Teacher` | **Story Points:** `5`
- **User Story:** As a `Student` and `Teacher`, I want threaded Q&A discussions (`ContextualThread`) anchored directly underneath each `Lesson` and `Assignment` (with instructor endorsement & resolved badges), paired with a background BullMQ worker that flags and nudges learners who are inactive or approaching unsubmitted deadlines.
- **Related OpenAPI Endpoints:**
  - `GET /api/v1/sections/:sectionId/threads`
  - `POST /api/v1/sections/:sectionId/threads`
  - `PATCH /api/v1/sections/:sectionId/threads/:threadId/moderate`
  - `GET /api/v1/sections/:sectionId/telemetry/attendance`
- **Impacted Prisma Models:** `ContextualThread`, `LearningTelemetry`, `Submission`, `CourseSection`, `CourseEnrollment`
- **Acceptance Criteria:**
  - **Given** `Student` is viewing `Lesson 1` or `Assignment 1`, **When** posting a Markdown question or nested reply (`parentId`) via `POST .../threads`, **Then** only enrolled members of that `CourseSection` can view/reply, and `Teacher` can mark an answer `isInstructorEndorsed: true` or `isResolved: true`.
  - **Given** `academic-workflows` BullMQ cron executes daily (and on-demand), **When** an enrolled `STUDENT` has `now() - lastHeartbeatAt >= CourseSection.atRiskThresholdDays` OR has an unsubmitted published assignment with `dueDate - now() <= 24h`, **Then** the student is flagged `atRisk: true` on the Teacher's Telemetry Dashboard and queued for automated reminder dispatch.
- **Automated Test Cases:**
  - **Jest (`at-risk-detector.processor.spec.ts`):** Test inactivity day calculation, upcoming-deadline filter (excluding already submitted or extended students), and idempotent notification deduplication.
  - **Supertest (`contextual-threads.e2e-spec.ts`):** Create lesson thread -> post student reply -> endorse as `Teacher` -> verify `Student` from another section gets `403`.
  - **Playwright (`contextual-qa-and-atrisk.spec.ts`):** Post question below video player as `Student`, endorse reply as `Teacher`, and verify At-Risk warning indicator on `Teacher` section dashboard.

---

# EPIC 8 — Remote Integrity Monitoring & Full-Stack Automated Testing
**Sprint:** Sprint 6 | **Total Points:** 29 SP (`US-031` – `US-034`)

---

### `US-031` — Remote Exam Integrity Telemetry (`visibilitychange` Counter & S3 Webcam Snapshots)
- **Sprint:** Sprint 6 | **Actor:** `Student`, `Teacher` | **Story Points:** `8`
- **User Story:** As an institution administering remote asynchronous quizzes/exams (`proctoringEnabled: true`), I want client-side `visibilitychange`/window-blur detection and randomized webcam snapshots uploaded directly to MinIO (`lms-proctoring`) and logged in `ExamIntegrityLog`, so that remote assessments maintain verifiable integrity without live human proctors.
- **Related OpenAPI Endpoints:**
  - `POST /api/v1/storage/presign-upload`
  - `POST /api/v1/sections/:sectionId/integrity/events`
- **Impacted Prisma Models:** `ExamIntegrityLog`, `Lesson`, `Assignment`
- **Acceptance Criteria:**
  - **Given** a `QUIZ` lesson or `Assignment` with `proctoringEnabled: true`, **When** `Student` starts the assessment after explicit consent prompt, **Then** `ExamIntegrityMonitor` attaches `document.visibilitychange`, `window.blur`, and `fullscreenchange` listeners, incrementing `tabSwitchCount` and posting `ExamIntegrityLog` events (`severity` escalating `LOW -> MEDIUM -> HIGH -> CRITICAL` as switches exceed thresholds `1, 3, 5`).
  - **Given** an active proctored session, **When** randomized jitter intervals (`45s–120s`) fire, **Then** a compressed `< 150 KB` WebP/JPEG webcam frame is uploaded via Pre-signed PUT to `lms-proctoring` and logged with `snapshotMinioKey` + `snapshotSha256` (or logs `WEBCAM_MISSING` if camera stream is revoked mid-exam).
- **Automated Test Cases:**
  - **Jest (`integrity-severity.calculator.spec.ts`):** Test severity escalation thresholds across `TAB_BLUR`, `FULLSCREEN_EXIT`, `WEBCAM_MISSING`, and `IP_CHANGE`.
  - **Supertest (`integrity-events.e2e-spec.ts`):** Submit sequence of `VISIBILITY_HIDDEN` and `WEBCAM_SNAPSHOT` events as enrolled `Student`; assert `ExamIntegrityLog` persistence and verify `Student` cannot query `/integrity/reports` (`403`).
  - **Playwright (`proctored-quiz-monitor.spec.ts`):** Launch Chromium with `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream`, start proctored quiz, simulate page visibility switch, and verify warning toast + snapshot upload completion.

---

### `US-032` — Proctoring Risk Timeline & Synchronized Snapshot Evidence Dashboard
- **Sprint:** Sprint 6 | **Actor:** `Teacher`, `Admin` | **Story Points:** `5`
- **User Story:** As a `Teacher` or `Admin`, I want an Integrity Review Dashboard grouping proctored quiz/assignment sessions by `RiskSeverity`, displaying chronological tab-switch timelines alongside authorized short-lived pre-signed MinIO webcam snapshots.
- **Related OpenAPI Endpoints:**
  - `GET /api/v1/sections/:sectionId/integrity/reports`
  - `GET /api/v1/storage/presign-download`
- **Impacted Prisma Models:** `ExamIntegrityLog`, `User`, `CourseSection`
- **Acceptance Criteria:**
  - **Given** `ExamIntegrityLog` entries exist for `Section A`, **When** `Teacher` calls `GET /api/v1/sections/:sectionId/integrity/reports?severity=HIGH`, **Then** student sessions are ranked by highest risk severity and total `tabSwitchCount`, with short-lived (`5m` TTL) MinIO pre-signed GET URLs generated for `snapshotMinioKey` thumbnails.
  - **Given** `Teacher` from `Section B` attempts to view `Section A`'s proctoring snapshots via `/storage/presign-download` or `/integrity/reports`, **Then** `CourseContextGuard` rejects the request with `403 Forbidden`.
- **Automated Test Cases:**
  - **Jest (`integrity-report.aggregator.spec.ts`):** Test session grouping, peak severity rollup, and snapshot pre-signing TTL (`300s`).
  - **Supertest (`integrity-reports-rbac.e2e-spec.ts`):** Verify `Section A Teacher` and `ADMIN` (2FA) can view `Section A` reports (`200`), while `Section B Teacher` and `Students` receive `403`.
  - **Playwright (`teacher-proctoring-review.spec.ts`):** Filter Integrity Dashboard by `HIGH` risk in `Teacher` workspace and inspect timeline modal with rendered webcam evidence frame.

---

### `US-033` — Comprehensive Backend Unit (`Jest`) & Isolated API/RBAC Integration (`Supertest`) Suite
- **Sprint:** Sprint 6 | **Actor:** Engineering / All Roles (`SysAdmin`, `Admin`, `Teacher`, `Student`) | **Story Points:** `8`
- **User Story:** As a quality engineering lead, I want a deterministic `Jest` unit test suite and containerized `Supertest` API integration suite validating every service calculation, state machine, Dual-Layer RBAC boundary, IDOR vector, and database immutability constraint with zero flaky dependencies.
- **Related OpenAPI Endpoints:** Full coverage across all 81 OpenAPI 3.0 endpoints
- **Impacted Prisma Models:** All 26 Prisma models
- **Acceptance Criteria:**
  - **Given** `npm run test` in `apps/api`, **When** `Jest` runs unit specs, **Then** 100% of security guards (`RolesGuard`, `CourseContextGuard`, `MaintenanceGuard`), calculators (`LatePenalty`, `RubricSum`, `TelemetryIntervalMerger`, `UnlockDagEvaluator`, `PeerReviewMatcher`, `IntegritySeverity`), and TOTP/HMAC cryptographic utilities pass with `>= 85%` core domain coverage.
  - **Given** `npm run test:e2e` in `apps/api`, **When** `Supertest` executes against isolated PostgreSQL/Redis/MinIO/Gitea test instances, **Then** every role-boundary matrix (`SYSADMIN`, `ADMIN` with/without 2FA, assigned vs unassigned `TEACHER`, enrolled vs unenrolled vs non-owner `STUDENT`), Refresh Token Reuse Detection, and `AuditLog`/`SubmissionAttempt` immutability test passes cleanly.
- **Automated Test Cases:**
  - **Jest (`apps/api/src/**/*.spec.ts`):** Complete unit test suite across all backend modules.
  - **Supertest (`apps/api/test/*.e2e-spec.ts`):** `auth-2fa.e2e-spec.ts`, `rbac-idor-matrix.e2e-spec.ts`, `sysadmin-governance.e2e-spec.ts`, `admin-cohort.e2e-spec.ts`, `curriculum-unlock.e2e-spec.ts`, `submissions-minio-gitea.e2e-spec.ts`, `grading-peer-tickets.e2e-spec.ts`, `integrity-proctoring.e2e-spec.ts`.
  - **Playwright:** Coordinated with `US-034` full browser verification.

---

### `US-034` — Cross-Role End-to-End Browser Automation Suite (`Playwright` Golden Lifecycle)
- **Sprint:** Sprint 6 | **Actor:** `SysAdmin` -> `Admin` -> `Teacher` -> `Student` | **Story Points:** `8`
- **User Story:** As a release manager, I want an automated `Playwright` E2E test suite executing complete cross-role user journeys in real Chromium browsers across all 4 portals (`SysAdmin -> Admin -> Teacher -> Student`), proving the Zero-Contact LMS operates seamlessly end-to-end.
- **Related OpenAPI Endpoints:** End-to-end browser verification across Auth, SysAdmin, Admin, Curriculum, Storage, Gitea, Grading, Tickets & Proctoring
- **Impacted Prisma Models:** All 26 Prisma models
- **Acceptance Criteria:**
  - **Given** the full Docker stack is running, **When** `npx playwright test` executes the **Golden Cross-Role Journey**, **Then** the following chain completes with zero uncaught page errors or `5xx` responses:
    1. **`SysAdmin`:** Logs in -> Completes mandatory TOTP 2FA onboarding -> Updates MinIO upload limit in `SystemSetting` -> Verifies `AuditLog` entry.
    2. **`Admin`:** Logs in + verifies TOTP 2FA -> Creates `AcademicTerm`, `Department`, `Course`, and `CourseSection` -> Imports `Teacher` & `Student` cohort via CSV -> Enrolls them into the section.
    3. **`Teacher`:** Logs in -> Builds `Module 1` (`VIDEO` + `QUIZ`) -> Sets `UnlockRule` gating `Assignment 1` -> Creates `Assignment 1` (`FILE_UPLOAD` + `Rubric`) and `Assignment 2` (`GITEA_REPO`).
    4. **`Student`:** Logs in -> Confirms `Assignment 1` is initially locked -> Streams `VIDEO` (telemetry heartbeats) + passes `QUIZ` (with fake media stream proctoring) -> Unlocks `Assignment 1` -> Uploads PDF directly to MinIO (`SHA-256` receipt) -> Requests `DEADLINE_EXTENSION` ticket with S3 evidence.
    5. **`Teacher` & `Student` Closure:** `Teacher` approves ticket, adds `InlineAnnotation` + scores `Rubric` -> `Student` views annotated PDF, Rubric breakdown, and files/resolves `ContextualThread` Q&A.
- **Automated Test Cases:**
  - **Jest:** Shared E2E fixture helpers & TOTP generator validation (`otplib` / RFC 6238 test helper).
  - **Supertest:** Pre-flight `/api/v1/health` readiness check prior to Playwright suite launch.
  - **Playwright (`apps/web/tests/e2e/`):**
    - `01-sysadmin-2fa-governance.spec.ts`
    - `02-admin-cohort-automation.spec.ts`
    - `03-teacher-curriculum-unlock.spec.ts`
    - `04-student-submissions-gitea.spec.ts`
    - `05-grading-peer-tickets-integrity.spec.ts`
    - `06-golden-cross-role-lifecycle.spec.ts`
