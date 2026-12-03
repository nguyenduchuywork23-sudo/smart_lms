# ARCHITECTURE_SPEC.md — Enterprise System Architecture & Tech Stack Integration Specification

**Project:** Zero-Contact Asynchronous Learning Management System (Smart LMS)  
**Architecture Paradigm:** Modular Monorepo, Event-Driven Async Workflows, 4-Tier Zero-Trust RBAC  
**Governance Compliance:** 100% Strict Adherence to `RULES.md` Frozen Tech Stack  
**Document Version:** 1.0.0  

---

## Table of Contents
1. [Architectural Vision & Monorepo Structure](#1-architectural-vision--monorepo-structure)
2. [System Topology & Docker Compose Network](#2-system-topology--docker-compose-network)
3. [Authentication, 2FA & Dual-Layer 4-Role RBAC Flow](#3-authentication-2fa--dual-layer-4-role-rbac-flow)
4. [Prisma Database Schema Blueprint (26-Model ERD)](#4-prisma-database-schema-blueprint-26-model-erd)
5. [MinIO (S3) & Gitea Integration Pipelines](#5-minio-s3--gitea-integration-pipelines)
6. [OpenAPI 3.0 Contract & Next.js 14 Frontend Data Layer](#6-openapi-30-contract--nextjs-14-frontend-data-layer)
7. [Canonical OpenAPI 3.0 Endpoint Catalog (81 Endpoints)](#7-canonical-openapi-30-endpoint-catalog-81-endpoints)

---

## 1. Architectural Vision & Monorepo Structure

### 1.1 Zero-Contact / Async-First Design Principles
Smart LMS eliminates all mandatory face-to-face administrative and academic dependencies by encoding every interaction into deterministic, auditable state machines:
- **Self-Paced Conditional Progression:** Directed Acyclic Graph (DAG) `UnlockRule` evaluators automatically release modules, lessons, and assignment submission gates based on verified video watch telemetry and quiz mastery.
- **Automated Telemetry Attendance:** Periodic client playback heartbeats (`LearningTelemetry`) replace manual roll-call attendance.
- **Non-Repudiable Multi-Modal Submissions:** Append-only `SubmissionAttempt` records (`Attempt 1..N`) support Rich-Text, Direct-to-MinIO S3 Pre-signed Uploads (verified via `SHA-256`), In-Browser Media Recordings, and Automated Gitea Git Repositories with sandboxed BullMQ test runners.
- **Paperless Academic Governance:** Deadline extensions (with S3-stored medical/official evidence) and grade appeals execute as structured `AcademicTicket` state machines (`PENDING_TEACHER -> APPROVED | REJECTED | ESCALATED_ADMIN`) that automatically recalculate `effectiveDueDate` or `GradeRecord` entries upon approval.
- **Strict 4-Role Segregation:**
  - `SYSADMIN`: Infrastructure, dynamic system settings, MinIO/Redis/BullMQ monitoring, maintenance lock, and immutable `AuditLog` governance. **Hard-blocked** from modifying grades or course curriculum.
  - `ADMIN`: Academic terms, departments, course catalog, CSV bulk user provisioning, `CourseEnrollment` mapping, grading policy, and escalated `AcademicTicket` overrides.
  - `TEACHER`: Scoped strictly to assigned `CourseSection`s via `CourseContextGuard`. Manages curriculum, unlock rules, assignments, rubrics, Gitea templates, inline annotations, grading, and section-level tickets.
  - `STUDENT`: Scoped strictly to enrolled `CourseSection`s and personal records. Streams content, completes quizzes, submits multi-modal work, performs double-blind peer reviews, posts in contextual Q&A, and files digital academic tickets.

### 1.2 Frozen Tech Stack Matrix
| Layer | Technology | Mandatory Constraints |
| :--- | :--- | :--- |
| **Language** | TypeScript 5.x | `"strict": true`, `"noImplicitAny": true`, zero `any` types across all packages |
| **Frontend** | Next.js 14 + React 18 | App Router ONLY (`src/app/`), Server Components by default, `'use client'` at interactive leaves |
| **UI & Forms** | Tailwind CSS + `shadcn/ui` | Radix UI primitives, `lucide-react`, `react-hook-form` + `zod` schema validation |
| **Backend API** | NestJS 10.x | Modular architecture, Global ValidationPipe (`whitelist: true`, `forbidNonWhitelisted: true`), Global Exception Filter |
| **API Contract** | OpenAPI 3.0 (`@nestjs/swagger`) | Full decorator coverage (`@ApiTags`, `@ApiOperation`, `@ApiBearerAuth`, `@ApiProperty`, `@ApiResponse`) |
| **Async Worker** | NestJS Worker + BullMQ + Redis 7 | Isolated worker process (`main.worker.ts`) for Gitea auto-grading, SHA-256 verification, peer-review dispatch, and early-warning crons |
| **Database & ORM** | PostgreSQL 16 + Prisma ORM | Schema-first migrations, strict FKs, composite indexes, `prisma.$transaction` on all multi-table mutations |
| **Object Storage** | MinIO (S3-Compatible) | `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`; zero heavy binary streaming through NestJS RAM |
| **Git Engine** | Gitea (Self-Hosted) | REST API template repo provisioning + `X-Gitea-Signature` (HMAC-SHA256) Push Webhooks |
| **Testing** | Jest + Supertest + Playwright | Unit (`*.spec.ts`), API/RBAC/IDOR integration (`*.e2e-spec.ts`), Cross-role browser E2E (`tests/e2e/*.spec.ts`) |

### 1.3 Monorepo Workspace Layout
```text
/
├── apps/
│   ├── api/                        # NestJS 10 REST API + BullMQ Worker Entrypoint + Prisma
│   │   ├── prisma/
│   │   │   ├── schema.prisma       # Single source of truth (26 models)
│   │   │   ├── migrations/         # SQL migrations + AuditLog immutability trigger
│   │   │   └── seed.ts             # Deterministic seed for 4 roles + sample cohort
│   │   ├── src/
│   │   │   ├── main.ts             # HTTP API Server + Swagger OpenAPI exporter (:4000)
│   │   │   ├── main.worker.ts      # Standalone BullMQ Worker process (:4001 internal probe)
│   │   │   ├── common/             # Guards (RolesGuard, CourseContextGuard), Interceptors (AuditLog), Filters
│   │   │   └── modules/            # auth, sysadmin, admin, curriculum, assignments, grading, storage, gitea, tickets, telemetry, integrity
│   │   └── test/                   # Supertest integration suites (*.e2e-spec.ts)
│   └── web/                        # Next.js 14 App Router + Tailwind + shadcn/ui (:3000)
│       ├── src/
│       │   ├── app/
│       │   │   ├── (public)/       # /login, /oauth/callback, /maintenance
│       │   │   ├── (auth-gate)/    # /2fa/setup, /2fa/verify
│       │   │   └── (portals)/      # /sysadmin/*, /admin/*, /teacher/*, /student/*
│       │   ├── components/         # shadcn/ui primitives + domain interactive leaves
│       │   └── lib/                # Typed RSC fetcher, client API hooks, WebCrypto SHA-256
│       └── tests/e2e/              # Playwright multi-role E2E journeys
├── packages/
│   └── shared/                     # Shared Enums, Zod validators, OpenAPI generated TypeScript types
├── docker/
│   ├── api.Dockerfile              # Multi-stage build targeting `api` and `worker`
│   ├── web.Dockerfile              # Next.js 14 standalone output image
│   ├── minio/init-buckets.sh       # Idempotent bucket + CORS + lifecycle provisioning
│   ├── postgres/init-multi-db.sql  # Creates `smart_lms` and `gitea_db` schemas/databases
│   └── gitea/bootstrap-gitea.sh    # Automated Gitea admin + API token bootstrap
├── docs/
│   ├── ARCHITECTURE_SPEC.md
│   └── BACKLOG.md
├── docker-compose.yml
└── RULES.md
```

---

## 2. System Topology & Docker Compose Network

### 2.1 Container & Network Topology Diagram
All 7 runtime services (plus one-shot initialization containers `minio-init` and `gitea-init`) communicate over an isolated Docker bridge network `smart_lms_net` (`172.28.0.0/16`). Browser traffic interacts exclusively with `web` (`:3000`), `api` (`:4000`), `minio` S3 API (`:9000` via Pre-signed URLs only), and `gitea` (`:3002` / SSH `:2222`). `postgres`, `redis`, and `worker` have zero public internet exposure in production.

```mermaid
flowchart TB
    subgraph Client["User Browser / Git CLI"]
        Browser["Browser (React 18 Leaf Hydrated + RSC)"]
        GitCLI["Student Git Client (HTTPS :3002 / SSH :2222)"]
    end

    subgraph DockerNet["Docker Bridge Network: smart_lms_net"]
        Web["web: Next.js 14 App Router\nPort 3000:3000"]
        API["api: NestJS 10 REST + OpenAPI\nPort 4000:4000"]
        Worker["worker: NestJS BullMQ Processor\nInternal Probe :4001"]
        
        subgraph DataPlane["Stateful Backing Services"]
            PG[("postgres: PostgreSQL 16-alpine\nPort 5432:5432")]
            Redis[("redis: Redis 7-alpine (AOF)\nPort 6379:6379")]
            MinIO[("minio: MinIO S3 Storage\nAPI 9000:9000 | Console 9001:9001")]
            Gitea["gitea: Self-Hosted Git Server\nHTTP 3002:3000 | SSH 2222:22"]
        end
    end

    Browser -->|"SSR / RSC HTML & Actions"| Web
    Browser -->|"REST JSON + HttpOnly Cookie"| API
    Browser -->|"Direct Pre-signed PUT / GET (Zero API RAM)"| MinIO
    GitCLI -->|"git clone / git push"| Gitea

    Web -->|"Internal SSR Fetch (http://api:4000)"| API
    API -->|"Prisma ORM ($transaction)"| PG
    API -->|"Cache / Session / Enqueue BullMQ"| Redis
    API -->|"Sign PutObject / GetObject / HeadObject"| MinIO
    API -->|"REST API: Provision Repo & Webhook"| Gitea
    Gitea -->|"POST /api/v1/webhooks/gitea (HMAC-SHA256)"| API

    Redis <-->|"Dequeue Jobs & Heartbeats"| Worker
    Worker -->|"Clone Commit SHA & Fetch Test Assets"| Gitea
    Worker -->|"Verify SHA-256 Stream"| MinIO
    Worker -->|"Write Autograde, Unlocks & Telemetry"| PG
```

### 2.2 Service Port, Volume & Healthcheck Matrix
| Service Name | Docker Image / Build | Internal Port | Host Port | Persistent Volume | Healthcheck Command | Interval / Retries |Startup Dependency (`depends_on`) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `postgres` | `postgres:16-alpine` | `5432` | `5432` | `pg_data:/var/lib/postgresql/data` | `pg_isready -U ${POSTGRES_USER} -d smart_lms` | `5s` / `5` retries | None |
| `redis` | `redis:7-alpine` | `6379` | `6379` | `redis_data:/data` | `redis-cli -a ${REDIS_PASSWORD} ping \| grep PONG` | `5s` / `5` retries | None |
| `minio` | `minio/minio:RELEASE.2024-11-07T00-52-20Z` | `9000`, `9001` | `9000`, `9001` | `minio_data:/data` | `mc ready local` | `5s` / `5` retries | None |
| `minio-init` | `minio/mc:latest` | N/A (One-shot) | None | None | Exits `0` after creating buckets & CORS | One-shot | `minio: service_healthy` |
| `gitea` | `gitea/gitea:1.22` | `3000`, `22` | `3002`, `2222` | `gitea_data:/data` | `curl -fsS http://localhost:3000/api/healthz` | `10s` / `6` retries | `postgres: service_healthy` |
| `api` | Build: `docker/api.Dockerfile` (`target: api`) | `4000` | `4000` | None (Stateless) | `wget -qO- http://localhost:4000/api/v1/health` | `10s` / `5` retries | `postgres`, `redis`, `minio`, `gitea` (`service_healthy`), `minio-init` (`service_completed_successfully`) |
| `worker` | Build: `docker/api.Dockerfile` (`target: worker`) | `4001` | None | `/tmp/autograde-work` (`tmpfs`, `noexec` off, size `512m`) | `wget -qO- http://localhost:4001/worker/health` | `10s` / `5` retries | `postgres`, `redis`, `minio`, `gitea` (`service_healthy`) |
| `web` | Build: `docker/web.Dockerfile` | `3000` | `3000` | None (Stateless) | `wget -qO- http://localhost:3000/api/health` | `10s` / `5` retries | `api: service_healthy` |

### 2.3 Redis 7 Keyspace & BullMQ Queue Design
Redis 7 serves dual roles with logical namespace isolation:
- **Low-Latency State & Security Cache (`db 0`):**
  - `rt:session:{sessionId}` -> JSON `{ userId, familyId, tokenHash, exp }` (TTL = 7d) — O(1) Refresh Token validation.
  - `rt:revoked-jti:{jti}` -> `"1"` (TTL = remaining Access Token lifetime <= 15m) — Immediate logout/lockout revocation.
  - `ctx:enroll:{sectionId}:{userId}` -> `"TEACHER" | "TA" | "STUDENT" | "NONE"` (TTL = 300s) — Sub-millisecond `CourseContextGuard` lookup; invalidated immediately on enrollment mutation.
  - `ctx:map:{entityType}:{entityId}` -> `sectionId` (TTL = 600s) — Maps `lessonId`, `assignmentId`, `submissionId`, `ticketId`, or `threadId` to its owning `sectionId` for anti-IDOR resolution.
  - `sys:maintenance` -> `"0" | "1"` — Cached global Maintenance Mode flag synced from `SystemSetting`.
  - `ratelimit:{route}:{ipOrUserId}` -> Sliding-window counter (`@nestjs/throttler` Redis storage).
- **BullMQ Asynchronous Queues (`db 1`, `maxmemory-policy: noeviction`):**
  1. `gitea-autograde` (Concurrency: 4, Timeout: 60s, Attempts: 2 with exponential backoff): Clones exact `giteaCommitSha`, executes isolated test harness, logs output, updates `SubmissionAttempt` & `GradeRecord`.
  2. `submission-integrity` (Concurrency: 8, Attempts: 3): Streams newly committed MinIO objects to verify server-side `SHA-256` hash and file magic bytes against declared MIME type.
  3. `curriculum-unlock` (Concurrency: 10): Evaluates `UnlockRule` DAG dependencies whenever `LearningTelemetry` crosses `requiredWatchPercent` or a `QUIZ` lesson score meets `minPassScore`.
  4. `telemetry-rollup` (Scheduled every 60s + event-driven): Aggregates buffered playback heartbeats into `LearningTelemetry` and updates `CourseEnrollment.attendanceRate`.
  5. `academic-workflows` (Cron + Delayed Jobs): Dispatches anonymized `PeerReviewAssignment` pairs exactly at `Assignment.hardCutOffDate` (or `dueDate`), runs nightly At-Risk Learner scans (`inactiveDays >= atRiskThresholdDays` or upcoming unsubmitted deadline < 24h), and sends transactional notifications.

---

## 3. Authentication, 2FA & Dual-Layer 4-Role RBAC Flow

### 3.1 JWT, Rotating Refresh Token & Reuse Detection Flow
1. **Token Pair Specification:**
   - **Access Token (JWT, 15m TTL):** Returned in response JSON body and held in memory (or short-lived server-readable session cookie for RSC SSR). Claims:
     ```typescript
     interface JwtAccessPayload {
       sub: string;               // User UUID
       email: string;
       role: 'SYSADMIN' | 'ADMIN' | 'TEACHER' | 'STUDENT';
       tfaEnabled: boolean;
       tfaVerified: boolean;      // MUST be true for SYSADMIN & ADMIN on protected routes
       sessionId: string;         // Links to RefreshTokenSession.id
       jti: string;               // Unique token ID for instant revocation
       iat: number;
       exp: number;
     }
     ```
   - **Refresh Token (Opaque 256-bit random token, 7d TTL):** Delivered **exclusively** via `Set-Cookie: slms_rt=<sessionId>.<rawSecret>; HttpOnly; Secure; SameSite=Lax; Path=/api/v1/auth; Max-Age=604800`. Only `SHA-256(rawSecret)` is persisted in `RefreshTokenSession.tokenHash` and cached in Redis.
2. **Rotation & Reuse Detection:**
   - Every `POST /api/v1/auth/refresh` atomically marks the current `RefreshTokenSession` as `revokedAt = now()`, creates a child `RefreshTokenSession` in the same `tokenFamilyId`, updates `replacedBySessionId`, and sets the new `HttpOnly` cookie.
   - **Theft / Replay Detection:** If a client presents a `RefreshTokenSession` where `revokedAt !== null`, NestJS detects **Refresh Token Reuse**, immediately revokes **all** sessions sharing `tokenFamilyId` in PostgreSQL + Redis, inserts a `HIGH_SEVERITY` `AuditLog` (`AUTH_REFRESH_TOKEN_REUSE_DETECTED`), and clears the cookie with `401 Unauthorized`.

### 3.2 Mandatory TOTP 2FA Enforcement (`SYSADMIN` & `ADMIN`) & OAuth2 Linking
```mermaid
sequenceDiagram
    autonumber
    actor User as User (SYSADMIN / ADMIN / TEACHER / STUDENT)
    participant Web as Next.js 14 App Router
    participant API as NestJS AuthController
    participant Redis as Redis 7
    participant DB as PostgreSQL 16 (Prisma)

    User->>Web: Submit Credentials or OAuth2 Callback
    Web->>API: POST /api/v1/auth/login (or GET /oauth/:provider/callback)
    API->>DB: Lookup User + TotpSecret + Check UserStatus == ACTIVE

    alt Role is SYSADMIN or ADMIN & totpEnabled == false
        API-->>Web: 200 OK { challenge: "TFA_SETUP_REQUIRED", preAuthToken (5m, scope: 2fa_setup) }
        Web->>User: Redirect to /2fa/setup
        User->>Web: Scan QR & Submit 6-digit RFC 6238 Code
        Web->>API: POST /api/v1/auth/2fa/enable (Bearer preAuthToken + code)
        API->>DB: Save AES-256-GCM TotpSecret + 10 Argon2/SHA-256 Recovery Codes + AuditLog
        API->>Redis: Store RefreshTokenSession
        API-->>Web: 200 OK { accessToken (tfaVerified: true), recoveryCodes } + Set-Cookie(slms_rt)
    else totpEnabled == true (Mandatory for SYSADMIN/ADMIN, Opt-in for TEACHER/STUDENT)
        API-->>Web: 200 OK { challenge: "TFA_VERIFY_REQUIRED", preAuthToken (5m, scope: 2fa_verify) }
        Web->>User: Redirect to /2fa/verify
        User->>Web: Enter 6-digit TOTP or Recovery Code
        Web->>API: POST /api/v1/auth/2fa/verify (Bearer preAuthToken + code)
        API->>DB: Verify RFC 6238 (±1 window, replay-locked in Redis) + AuditLog
        API->>Redis: Store RefreshTokenSession
        API-->>Web: 200 OK { accessToken (tfaVerified: true) } + Set-Cookie(slms_rt)
    else TEACHER or STUDENT with totpEnabled == false
        API->>DB: Create RefreshTokenSession
        API->>Redis: Cache Session
        API-->>Web: 200 OK { accessToken (tfaVerified: false) } + Set-Cookie(slms_rt)
    end
```

- **OAuth2 SSO Account Linking Rules:**
  - Supports `GOOGLE`, `GITEA`, and institutional `OIDC` providers via Passport strategies.
  - When an OAuth2 callback arrives, NestJS checks `OAuthAccount(provider, providerAccountId)`. If unlinked, it links automatically **only** if `email_verified === true` and `email` matches an existing `ACTIVE` institutional `User` (or when an already logged-in user triggers `Link Account` from Profile settings). Unknown external emails cannot self-register privileged roles. Crucially, OAuth2 login **still routes through the TOTP 2FA gate** above when `role IN ('SYSADMIN', 'ADMIN')` or `totpEnabled === true`.

### 3.3 Dual-Layer Authorization Architecture (`RolesGuard` + `CourseContextGuard`)
Every protected controller endpoint executes a deterministic 4-stage guard pipeline:
1. **`JwtAuthGuard`:** Validates JWT signature, expiration, and checks `rt:revoked-jti:{jti}` not present in Redis.
2. **`MaintenanceGuard`:** Reads `sys:maintenance` from Redis. If `"1"` and `user.role !== 'SYSADMIN'`, throws `503 ServiceUnavailableException ('SYSTEM_UNDER_MAINTENANCE')`.
3. **Layer 1 — `RolesGuard` (Global Role + Mandatory 2FA Enforcement):**
   - Reads `@Roles(...)` decorator metadata. Rejects if `!allowedRoles.includes(user.role)`.
   - **Hard 2FA Gate:** If `user.role === 'SYSADMIN' || user.role === 'ADMIN'` and `user.tfaVerified !== true`, immediately throws `403 ForbiddenException ('TOTP_2FA_VERIFICATION_REQUIRED')`.
   - **Strict Role Non-Interference:** `SYSADMIN` is never included in `@Roles(...)` on curriculum, grading, or enrollment mutation endpoints, making it structurally impossible for `SYSADMIN` to alter grades or course content.
4. **Layer 2 — `CourseContextGuard` (Anti-IDOR & Section-Scoped Isolation):**
   - Activated via `@CourseContext({ idSource: 'sectionId' | 'moduleId' | 'lessonId' | 'assignmentId' | 'submissionId' | 'attemptId' | 'ticketId' | 'threadId', sectionRoles?: ('TEACHER' | 'TA' | 'STUDENT')[], checkOwnership?: boolean })`.
   - **Resolution Algorithm:**
     1. Resolves canonical `sectionId`: directly from `req.params.sectionId`, or from child entity ID via Redis cache `ctx:map:{idSource}:{id}` (falling back to a single indexed Prisma `select: { sectionId: true }` query and populating Redis for 10m).
     2. Checks Redis `ctx:enroll:{sectionId}:{user.sub}` (falling back to `CourseEnrollment` where `sectionId`, `userId`, `enrollmentStatus: 'ACTIVE'` and caching for 5m).
     3. Verifies `enrollment.sectionRole` is in `sectionRoles` (e.g., `TEACHER` only for grading/rubric creation; `TEACHER` or `STUDENT` for reading curriculum).
     4. **Fine-Grained Resource Ownership (Horizontal Anti-IDOR among Students in the same Section):** When `user.role === 'STUDENT'` and `checkOwnership: true` (e.g., `GET /submissions/:submissionId` or `GET /tickets/:ticketId`), verifies `entity.studentId === user.sub` (or, on peer-review endpoints, an active `PeerReviewAssignment` linking `reviewerStudentId === user.sub` while stripping `studentId` and author metadata from the serialized DTO).
     5. Any mismatch returns `403 ForbiddenException` and logs unauthorized cross-tenant probing attempts.

---

## 4. Prisma Database Schema Blueprint (26-Model ERD)

### 4.1 Domain Entity-Relationship Diagram (Mermaid)
```mermaid
erDiagram
    User ||--o{ OAuthAccount : "links"
    User ||--o{ RefreshTokenSession : "maintains"
    User ||--o| TotpSecret : "secures_with"
    User ||--o{ AuditLog : "records_actor"
    User ||--o{ SystemSetting : "updates"

    AcademicTerm ||--o{ CourseSection : "schedules"
    Department ||--o{ Course : "owns"
    Course ||--o{ CourseSection : "instantiates"
    CourseSection ||--o{ CourseEnrollment : "enrolls"
    User ||--o{ CourseEnrollment : "participates_in"

    CourseSection ||--o{ Module : "contains"
    Module ||--o{ Lesson : "orders"
    CourseSection ||--o{ UnlockRule : "enforces"
    Lesson ||--o{ UnlockRule : "prerequisite_for"

    CourseSection ||--o{ Assignment : "assigns"
    Module |o--o{ Assignment : "groups"
    Assignment ||--o| Rubric : "graded_by"
    Rubric ||--o{ RubricCriterion : "comprises"
    Assignment ||--o{ Submission : "receives"
    User ||--o{ Submission : "authors"
    Submission ||--o{ SubmissionAttempt : "versions"
    SubmissionAttempt ||--o{ InlineAnnotation : "annotated_with"
    Submission ||--o| GradeRecord : "finalizes"
    SubmissionAttempt ||--o{ GradeRecord : "scored_from"
    Assignment ||--o{ PeerReviewAssignment : "distributes"
    Submission ||--o{ PeerReviewAssignment : "reviewed_in"

    Lesson ||--o{ LearningTelemetry : "tracks"
    User ||--o{ LearningTelemetry : "generates"
    CourseSection ||--o{ ExamIntegrityLog : "monitors"
    User ||--o{ ExamIntegrityLog : "triggers"
    CourseSection ||--o{ ContextualThread : "hosts"
    ContextualThread |o--o{ ContextualThread : "replies_to"
    CourseSection ||--o{ AcademicTicket : "processes"
    User ||--o{ AcademicTicket : "requests"
```

### 4.2 Complete Prisma Schema Specification (`apps/api/prisma/schema.prisma`)
All 26 models below are locked as the canonical database contract for Agent 1 (`Infra & Data Architect`), Agent 2 (`Security & Core Backend`), and Agent 3 (`LMS & Async Workflow`):

```prisma
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

generator client {
  provider = "prisma-client-js"
}

// ============================================================================
// ENUMS
// ============================================================================

enum GlobalRole {
  SYSADMIN
  ADMIN
  TEACHER
  STUDENT
}

enum UserStatus {
  ACTIVE
  LOCKED
  SUSPENDED
  PENDING_ACTIVATION
}

enum OAuthProvider {
  GOOGLE
  GITEA
  OIDC
}

enum SettingCategory {
  STORAGE
  GITEA
  OAUTH
  SMTP
  SECURITY
  MAINTENANCE
  ACADEMIC_DEFAULT
}

enum TermStatus {
  UPCOMING
  ACTIVE
  CLOSED
  ARCHIVED
}

enum SectionStatus {
  DRAFT
  OPEN
  IN_PROGRESS
  GRADING_LOCKED
  ARCHIVED
}

enum SectionRole {
  TEACHER
  TA
  STUDENT
}

enum EnrollmentStatus {
  ACTIVE
  DROPPED
  COMPLETED
  SUSPENDED
}

enum LessonType {
  VIDEO
  DOCUMENT_PDF
  MARKDOWN
  QUIZ
}

enum UnlockTargetType {
  MODULE
  LESSON
  ASSIGNMENT
}

enum LogicOperator {
  AND
  OR
}

enum SubmissionMode {
  RICH_TEXT
  FILE_UPLOAD
  MEDIA_RECORD
  GITEA_REPO
}

enum SubmissionStatus {
  DRAFT
  PROVISIONED
  SUBMITTED
  LATE_SUBMITTED
  GRADING
  GRADED
  APPEALED
}

enum AutogradeStatus {
  NOT_APPLICABLE
  QUEUED
  RUNNING
  PASSED
  FAILED
  SYSTEM_ERROR
}

enum AnnotationTargetType {
  PDF_REGION
  CODE_LINE
  TEXT_RANGE
}

enum PeerReviewStatus {
  ASSIGNED
  SUBMITTED
  EXPIRED
  FLAGGED
}

enum CompletionStatus {
  NOT_STARTED
  IN_PROGRESS
  COMPLETED
}

enum IntegrityEventType {
  TAB_BLUR
  VISIBILITY_HIDDEN
  FULLSCREEN_EXIT
  CLIPBOARD_ATTEMPT
  WEBCAM_SNAPSHOT
  WEBCAM_MISSING
  IP_CHANGE
}

enum RiskSeverity {
  LOW
  MEDIUM
  HIGH
  CRITICAL
}

enum TicketType {
  DEADLINE_EXTENSION
  GRADE_APPEAL
  LEAVE_EXCESS_OVERRIDE
}

enum TicketStatus {
  PENDING_TEACHER
  ESCALATED_ADMIN
  APPROVED
  REJECTED
  CANCELLED
}

// ============================================================================
// DOMAIN 1: IDENTITY, SECURITY & GOVERNANCE (6 MODELS)
// ============================================================================

model User {
  id                  String                @id @default(uuid()) @db.Uuid
  email               String                @unique @db.VarChar(255)
  passwordHash        String?               @db.VarChar(255)
  fullName            String                @db.VarChar(150)
  institutionalCode   String?               @unique @db.VarChar(64)
  giteaUsername       String?               @unique @db.VarChar(100)
  giteaUserId         Int?                  @unique
  role                GlobalRole
  status              UserStatus            @default(ACTIVE)
  totpEnabled         Boolean               @default(false)
  lastLoginAt         DateTime?
  createdAt           DateTime              @default(now())
  updatedAt           DateTime              @updatedAt

  oauthAccounts       OAuthAccount[]
  refreshSessions     RefreshTokenSession[]
  totpSecret          TotpSecret?
  auditLogs           AuditLog[]            @relation("AuditActor")
  updatedSettings     SystemSetting[]       @relation("SettingUpdater")
  enrollments         CourseEnrollment[]
  submissions         Submission[]          @relation("StudentSubmissions")
  annotationsAuthored InlineAnnotation[]    @relation("AnnotationAuthor")
  gradesGiven         GradeRecord[]         @relation("GraderRecords")
  peerReviewsAssigned PeerReviewAssignment[] @relation("PeerReviewer")
  telemetryRecords    LearningTelemetry[]
  integrityLogs       ExamIntegrityLog[]
  threadsAuthored     ContextualThread[]
  ticketsSubmitted    AcademicTicket[]      @relation("StudentTickets")
  ticketsTeacherRev   AcademicTicket[]      @relation("TeacherReviewedTickets")
  ticketsAdminRev     AcademicTicket[]      @relation("AdminReviewedTickets")

  @@index([role, status])
  @@index([institutionalCode])
}

model OAuthAccount {
  id                String        @id @default(uuid()) @db.Uuid
  userId            String        @db.Uuid
  provider          OAuthProvider
  providerAccountId String        @db.VarChar(255)
  providerEmail     String?       @db.VarChar(255)
  accessTokenEnc    String?       @db.Text
  refreshTokenEnc   String?       @db.Text
  createdAt         DateTime      @default(now())
  updatedAt         DateTime      @updatedAt

  user              User          @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([provider, providerAccountId])
  @@index([userId])
}

model RefreshTokenSession {
  id                  String    @id @default(uuid()) @db.Uuid
  userId              String    @db.Uuid
  tokenFamilyId       String    @db.Uuid
  tokenHash           String    @unique @db.VarChar(128)
  deviceInfo          String?   @db.VarChar(255)
  ipAddress           String?   @db.VarChar(64)
  userAgent           String?   @db.VarChar(512)
  expiresAt           DateTime
  revokedAt           DateTime?
  revokeReason        String?   @db.VarChar(100)
  replacedBySessionId String?   @db.Uuid
  createdAt           DateTime  @default(now())

  user                User      @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId, revokedAt])
  @@index([tokenFamilyId])
  @@index([expiresAt])
}

model TotpSecret {
  id                String    @id @default(uuid()) @db.Uuid
  userId            String    @unique @db.Uuid
  encryptedSecret   String    @db.Text
  iv                String    @db.VarChar(64)
  authTag           String    @db.VarChar(64)
  recoveryCodesHash String[]
  verifiedAt        DateTime?
  createdAt         DateTime  @default(now())
  updatedAt         DateTime  @updatedAt

  user              User      @relation(fields: [userId], references: [id], onDelete: Cascade)
}

model AuditLog {
  id           String     @id @default(uuid()) @db.Uuid
  actorId      String?    @db.Uuid
  actorRole    GlobalRole
  action       String     @db.VarChar(120)
  targetEntity String     @db.VarChar(80)
  targetId     String?    @db.VarChar(120)
  beforeJson   Json?
  afterJson    Json?
  ipAddress    String?    @db.VarChar(64)
  userAgent    String?    @db.VarChar(512)
  createdAt    DateTime   @default(now())

  actor        User?      @relation("AuditActor", fields: [actorId], references: [id], onDelete: SetNull)

  @@index([actorId, createdAt(sort: Desc)])
  @@index([targetEntity, targetId, createdAt(sort: Desc)])
  @@index([action, createdAt(sort: Desc)])
  @@index([createdAt(sort: Desc)])
}

model SystemSetting {
  key         String          @id @db.VarChar(100)
  category    SettingCategory
  valueJson   Json
  isSecret    Boolean         @default(false)
  description String?         @db.VarChar(500)
  updatedById String?         @db.Uuid
  updatedAt   DateTime        @updatedAt

  updatedBy   User?           @relation("SettingUpdater", fields: [updatedById], references: [id], onDelete: SetNull)

  @@index([category])
}

// ============================================================================
// DOMAIN 2: ACADEMIC STRUCTURE & CONDITIONAL CURRICULUM (8 MODELS)
// ============================================================================

model AcademicTerm {
  id                String          @id @default(uuid()) @db.Uuid
  code              String          @unique @db.VarChar(32)
  name              String          @db.VarChar(120)
  startDate         DateTime
  endDate           DateTime
  isCurrent         Boolean         @default(false)
  status            TermStatus      @default(UPCOMING)
  gradingPolicyJson Json            // Letter thresholds, max extension days, attendance minimum
  createdAt         DateTime        @default(now())
  updatedAt         DateTime        @updatedAt

  sections          CourseSection[]

  @@index([isCurrent, status])
}

model Department {
  id          String   @id @default(uuid()) @db.Uuid
  code        String   @unique @db.VarChar(32)
  name        String   @db.VarChar(150)
  description String?  @db.Text
  isActive    Boolean  @default(true)
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt

  courses     Course[]
}

model Course {
  id                      String          @id @default(uuid()) @db.Uuid
  departmentId            String          @db.Uuid
  code                    String          @unique @db.VarChar(32)
  title                   String          @db.VarChar(200)
  credits                 Int             @default(3)
  description             String?         @db.Text
  defaultGradingScaleJson Json?
  isActive                Boolean         @default(true)
  createdAt               DateTime        @default(now())
  updatedAt               DateTime        @updatedAt

  department              Department      @relation(fields: [departmentId], references: [id], onDelete: Restrict)
  sections                CourseSection[]

  @@index([departmentId, isActive])
}

model CourseSection {
  id                  String              @id @default(uuid()) @db.Uuid
  courseId            String              @db.Uuid
  termId              String              @db.Uuid
  sectionCode         String              @db.VarChar(50)
  capacity            Int                 @default(60)
  giteaOrgName        String?             @unique @db.VarChar(100)
  latePolicyJson      Json?
  atRiskThresholdDays Int                 @default(7)
  status              SectionStatus       @default(DRAFT)
  createdAt           DateTime            @default(now())
  updatedAt           DateTime            @updatedAt

  course              Course              @relation(fields: [courseId], references: [id], onDelete: Restrict)
  term                AcademicTerm        @relation(fields: [termId], references: [id], onDelete: Restrict)
  enrollments         CourseEnrollment[]
  modules             Module[]
  unlockRules         UnlockRule[]
  assignments         Assignment[]
  telemetry           LearningTelemetry[]
  integrityLogs       ExamIntegrityLog[]
  threads             ContextualThread[]
  tickets             AcademicTicket[]

  @@unique([courseId, termId, sectionCode])
  @@index([termId, status])
}

model CourseEnrollment {
  id               String           @id @default(uuid()) @db.Uuid
  sectionId        String           @db.Uuid
  userId           String           @db.Uuid
  sectionRole      SectionRole
  enrollmentStatus EnrollmentStatus @default(ACTIVE)
  attendanceRate   Float            @default(0)
  finalScore       Float?
  letterGrade      String?          @db.VarChar(8)
  enrolledAt       DateTime         @default(now())
  updatedAt        DateTime         @updatedAt

  section          CourseSection    @relation(fields: [sectionId], references: [id], onDelete: Cascade)
  user             User             @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([sectionId, userId])
  @@index([userId, enrollmentStatus])
  @@index([sectionId, sectionRole, enrollmentStatus])
}

model Module {
  id          String        @id @default(uuid()) @db.Uuid
  sectionId   String        @db.Uuid
  title       String        @db.VarChar(200)
  description String?       @db.Text
  orderIndex  Int
  isPublished Boolean       @default(false)
  createdAt   DateTime      @default(now())
  updatedAt   DateTime      @updatedAt

  section     CourseSection @relation(fields: [sectionId], references: [id], onDelete: Cascade)
  lessons     Lesson[]
  assignments Assignment[]
  unlockRules UnlockRule[]  @relation("TargetModuleRules")

  @@index([sectionId, orderIndex])
}

model Lesson {
  id                   String              @id @default(uuid()) @db.Uuid
  moduleId             String              @db.Uuid
  title                String              @db.VarChar(200)
  type                 LessonType
  contentMarkdown      String?             @db.Text
  minioObjectKey       String?             @db.VarChar(512)
  mediaDurationSec     Int?
  quizSchemaJson       Json?               // Questions, options, correct hashes, timeLimitSec, proctoringEnabled
  minPassScore         Float?
  requiredWatchPercent Float               @default(85)
  orderIndex           Int
  isPublished          Boolean             @default(false)
  createdAt            DateTime            @default(now())
  updatedAt            DateTime            @updatedAt

  module               Module              @relation(fields: [moduleId], references: [id], onDelete: Cascade)
  telemetry            LearningTelemetry[]
  sourceUnlockRules    UnlockRule[]        @relation("SourceLessonPrerequisite")
  targetUnlockRules    UnlockRule[]        @relation("TargetLessonRules")
  integrityLogs        ExamIntegrityLog[]
  threads              ContextualThread[]

  @@index([moduleId, orderIndex])
}

model UnlockRule {
  id                 String           @id @default(uuid()) @db.Uuid
  sectionId          String           @db.Uuid
  targetType         UnlockTargetType
  targetModuleId     String?          @db.Uuid
  targetLessonId     String?          @db.Uuid
  targetAssignmentId String?          @db.Uuid
  sourceLessonId     String?          @db.Uuid
  ruleOperator       LogicOperator    @default(AND)
  minWatchPercent    Float?
  minQuizScore       Float?
  conditionsJson     Json?            // Composite multi-lesson prerequisite array for complex DAGs
  createdAt          DateTime         @default(now())
  updatedAt          DateTime         @updatedAt

  section            CourseSection    @relation(fields: [sectionId], references: [id], onDelete: Cascade)
  targetModule       Module?          @relation("TargetModuleRules", fields: [targetModuleId], references: [id], onDelete: Cascade)
  targetLesson       Lesson?          @relation("TargetLessonRules", fields: [targetLessonId], references: [id], onDelete: Cascade)
  targetAssignment   Assignment?      @relation("TargetAssignmentRules", fields: [targetAssignmentId], references: [id], onDelete: Cascade)
  sourceLesson       Lesson?          @relation("SourceLessonPrerequisite", fields: [sourceLessonId], references: [id], onDelete: Cascade)

  @@index([sectionId, targetType])
  @@index([sourceLessonId])
}

// ============================================================================
// DOMAIN 3: ASSIGNMENT, DIRECT SUBMISSION & GRADING ENGINE (8 MODELS)
// ============================================================================

model Assignment {
  id                       String                 @id @default(uuid()) @db.Uuid
  sectionId                String                 @db.Uuid
  moduleId                 String?                @db.Uuid
  title                    String                 @db.VarChar(200)
  instructionsMarkdown     String                 @db.Text
  submissionMode           SubmissionMode
  isGroupAssignment        Boolean                @default(false)
  maxScore                 Float                  @default(100)
  weightPercent            Float                  @default(10)
  availableFrom            DateTime
  dueDate                  DateTime
  hardCutOffDate           DateTime
  latePenaltyPerDayPercent Float                  @default(10)
  maxLatePenaltyPercent    Float                  @default(50)
  maxAttempts              Int                    @default(5)
  allowedMimeTypes         String[]
  maxFileSizeMb            Int                    @default(50)
  giteaTemplateOwner       String?                @db.VarChar(100)
  giteaTemplateRepo        String?                @db.VarChar(100)
  autogradeConfigJson      Json?                  // Test command, timeoutSec, grading breakdown
  peerReviewEnabled        Boolean                @default(false)
  peerReviewsPerStudent    Int                    @default(2)
  peerReviewDueAt          DateTime?
  proctoringEnabled        Boolean                @default(false)
  isPublished              Boolean                @default(false)
  createdAt                DateTime               @default(now())
  updatedAt                DateTime               @updatedAt

  section                  CourseSection          @relation(fields: [sectionId], references: [id], onDelete: Cascade)
  module                   Module?                @relation(fields: [moduleId], references: [id], onDelete: SetNull)
  rubric                   Rubric?
  submissions              Submission[]
  peerReviews              PeerReviewAssignment[]
  unlockRules              UnlockRule[]           @relation("TargetAssignmentRules")
  integrityLogs            ExamIntegrityLog[]
  threads                  ContextualThread[]
  tickets                  AcademicTicket[]

  @@index([sectionId, dueDate])
  @@index([hardCutOffDate, peerReviewEnabled])
}

model Rubric {
  id           String            @id @default(uuid()) @db.Uuid
  assignmentId String            @unique @db.Uuid
  title        String            @db.VarChar(200)
  totalPoints  Float
  isLocked     Boolean           @default(false)
  createdAt    DateTime          @default(now())
  updatedAt    DateTime          @updatedAt

  assignment   Assignment        @relation(fields: [assignmentId], references: [id], onDelete: Cascade)
  criteria     RubricCriterion[]
}

model RubricCriterion {
  id          String   @id @default(uuid()) @db.Uuid
  rubricId    String   @db.Uuid
  title       String   @db.VarChar(200)
  description String?  @db.Text
  maxPoints   Float
  orderIndex  Int
  levelsJson  Json     // Array<{ id: string, label: string, points: number, description: string }>
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt

  rubric      Rubric   @relation(fields: [rubricId], references: [id], onDelete: Cascade)

  @@index([rubricId, orderIndex])
}

model Submission {
  id                  String                 @id @default(uuid()) @db.Uuid
  assignmentId        String                 @db.Uuid
  studentId           String                 @db.Uuid
  groupCode           String?                @db.VarChar(64)
  giteaRepoOwner      String?                @db.VarChar(100)
  giteaRepoName       String?                @db.VarChar(150)
  giteaCloneUrl       String?                @db.VarChar(512)
  giteaWebhookSecret  String?                @db.VarChar(128)
  draftContentJson    Json?
  draftUpdatedAt      DateTime?
  latestAttemptNumber Int                    @default(0)
  effectiveDueDate    DateTime?              // Populated when DEADLINE_EXTENSION ticket is APPROVED
  status              SubmissionStatus       @default(DRAFT)
  createdAt           DateTime               @default(now())
  updatedAt           DateTime               @updatedAt

  assignment          Assignment             @relation(fields: [assignmentId], references: [id], onDelete: Cascade)
  student             User                   @relation("StudentSubmissions", fields: [studentId], references: [id], onDelete: Cascade)
  attempts            SubmissionAttempt[]
  gradeRecord         GradeRecord?
  peerReviews         PeerReviewAssignment[]

  @@unique([assignmentId, studentId])
  @@index([giteaRepoOwner, giteaRepoName])
  @@index([assignmentId, status])
}

model SubmissionAttempt {
  id                  String             @id @default(uuid()) @db.Uuid
  submissionId        String             @db.Uuid
  attemptNumber       Int
  mode                SubmissionMode
  richTextContent     String?            @db.Text
  minioKey            String?            @db.VarChar(512)
  fileName            String?            @db.VarChar(255)
  mimeType            String?            @db.VarChar(128)
  fileSize            Int?
  sha256              String?            @db.VarChar(64)
  checksumVerified    Boolean            @default(false)
  giteaCommitSha      String?            @db.VarChar(64)
  giteaBranch         String?            @db.VarChar(100)
  autogradeStatus     AutogradeStatus    @default(NOT_APPLICABLE)
  autogradeScore      Float?
  autogradeLogJson    Json?
  isLate              Boolean            @default(false)
  lateDurationMinutes Int                @default(0)
  latePenalty         Float              @default(0) // Percentage deducted (0..100)
  submittedAt         DateTime           @default(now())

  submission          Submission         @relation(fields: [submissionId], references: [id], onDelete: Restrict)
  annotations         InlineAnnotation[]
  gradeRecords        GradeRecord[]

  @@unique([submissionId, attemptNumber])
  @@index([giteaCommitSha])
  @@index([submissionId, submittedAt(sort: Desc)])
}

model InlineAnnotation {
  id              String               @id @default(uuid()) @db.Uuid
  attemptId       String               @db.Uuid
  authorId        String               @db.Uuid
  targetType      AnnotationTargetType
  filePath        String?              @db.VarChar(255)
  pageNumber      Int?
  lineStart       Int?
  lineEnd         Int?
  boundingBoxJson Json?                // { x, y, width, height } normalized 0..1 for PDF/Image
  commentText     String               @db.Text
  isResolved      Boolean              @default(false)
  createdAt       DateTime             @default(now())
  updatedAt       DateTime             @updatedAt

  attempt         SubmissionAttempt    @relation(fields: [attemptId], references: [id], onDelete: Cascade)
  author          User                 @relation("AnnotationAuthor", fields: [authorId], references: [id], onDelete: Cascade)

  @@index([attemptId])
}

model GradeRecord {
  id                  String            @id @default(uuid()) @db.Uuid
  submissionId        String            @unique @db.Uuid
  attemptId           String            @db.Uuid
  graderId            String?           @db.Uuid      // Null when auto-graded prior to instructor review
  rubricBreakdownJson Json?                           // Array<{ criterionId, levelId, pointsAwarded, comment }>
  rawScore            Float
  latePenaltyApplied  Float             @default(0)
  peerReviewScoreAvg  Float?
  finalScore          Float
  feedbackMarkdown    String?           @db.Text
  isPublished         Boolean           @default(false)
  gradedAt            DateTime          @default(now())
  updatedAt           DateTime          @updatedAt

  submission          Submission        @relation(fields: [submissionId], references: [id], onDelete: Cascade)
  attempt             SubmissionAttempt @relation(fields: [attemptId], references: [id], onDelete: Restrict)
  grader              User?             @relation("GraderRecords", fields: [graderId], references: [id], onDelete: SetNull)
  tickets             AcademicTicket[]

  @@index([graderId])
}

model PeerReviewAssignment {
  id                String           @id @default(uuid()) @db.Uuid
  assignmentId      String           @db.Uuid
  submissionId      String           @db.Uuid
  reviewerStudentId String           @db.Uuid
  anonymousAlias    String           @db.VarChar(32)  // e.g. "Reviewer #A7F2"
  rubricScoresJson  Json?
  totalScore        Float?
  feedbackMarkdown  String?          @db.Text
  status            PeerReviewStatus @default(ASSIGNED)
  assignedAt        DateTime         @default(now())
  submittedAt       DateTime?

  assignment        Assignment       @relation(fields: [assignmentId], references: [id], onDelete: Cascade)
  submission        Submission       @relation(fields: [submissionId], references: [id], onDelete: Cascade)
  reviewer          User             @relation("PeerReviewer", fields: [reviewerStudentId], references: [id], onDelete: Cascade)

  @@unique([submissionId, reviewerStudentId])
  @@index([assignmentId, reviewerStudentId, status])
}

// ============================================================================
// DOMAIN 4: ZERO-CONTACT TELEMETRY, WORKFLOWS & INTEGRITY (4 MODELS)
// ============================================================================

model LearningTelemetry {
  id                 String           @id @default(uuid()) @db.Uuid
  studentId          String           @db.Uuid
  sectionId          String           @db.Uuid
  lessonId           String           @db.Uuid
  watchedSeconds     Int              @default(0)
  maxPositionSec     Int              @default(0)
  watchPercent       Float            @default(0)
  watchedRangesJson  Json?            // Merged interval segments [[0, 120], [120, 300]] preventing fast-forward spoofing
  heartbeatCount     Int              @default(0)
  quizAttemptsCount  Int              @default(0)
  bestQuizScore      Float?
  completionStatus   CompletionStatus @default(NOT_STARTED)
  attendanceCredited Boolean          @default(false)
  completedAt        DateTime?
  lastHeartbeatAt    DateTime         @default(now())
  updatedAt          DateTime         @updatedAt

  student            User             @relation(fields: [studentId], references: [id], onDelete: Cascade)
  section            CourseSection    @relation(fields: [sectionId], references: [id], onDelete: Cascade)
  lesson             Lesson           @relation(fields: [lessonId], references: [id], onDelete: Cascade)

  @@unique([studentId, lessonId])
  @@index([sectionId, studentId, attendanceCredited])
  @@index([sectionId, lastHeartbeatAt])
}

model ExamIntegrityLog {
  id               String             @id @default(uuid()) @db.Uuid
  studentId        String             @db.Uuid
  sectionId        String             @db.Uuid
  lessonId         String?            @db.Uuid
  assignmentId     String?            @db.Uuid
  sessionToken     String             @db.VarChar(128)
  eventType        IntegrityEventType
  tabSwitchCount   Int                @default(0)
  snapshotMinioKey String?            @db.VarChar(512)
  snapshotSha256   String?            @db.VarChar(64)
  metadataJson     Json?
  ipAddress        String?            @db.VarChar(64)
  userAgent        String?            @db.VarChar(512)
  severity         RiskSeverity       @default(LOW)
  occurredAt       DateTime           @default(now())

  student          User               @relation(fields: [studentId], references: [id], onDelete: Cascade)
  section          CourseSection      @relation(fields: [sectionId], references: [id], onDelete: Cascade)
  lesson           Lesson?            @relation(fields: [lessonId], references: [id], onDelete: SetNull)
  assignment       Assignment?        @relation(fields: [assignmentId], references: [id], onDelete: SetNull)

  @@index([sectionId, studentId, occurredAt(sort: Desc)])
  @@index([assignmentId, severity])
  @@index([lessonId, severity])
}

model ContextualThread {
  id                   String             @id @default(uuid()) @db.Uuid
  sectionId            String             @db.Uuid
  lessonId             String?            @db.Uuid
  assignmentId         String?            @db.Uuid
  parentId             String?            @db.Uuid
  authorId             String             @db.Uuid
  title                String?            @db.VarChar(255)
  bodyMarkdown         String             @db.Text
  isInstructorEndorsed Boolean            @default(false)
  isResolved           Boolean            @default(false)
  isPinned             Boolean            @default(false)
  upvotesCount         Int                @default(0)
  createdAt            DateTime           @default(now())
  updatedAt            DateTime           @updatedAt

  section              CourseSection      @relation(fields: [sectionId], references: [id], onDelete: Cascade)
  lesson               Lesson?            @relation(fields: [lessonId], references: [id], onDelete: Cascade)
  assignment           Assignment?        @relation(fields: [assignmentId], references: [id], onDelete: Cascade)
  parent               ContextualThread?  @relation("ThreadReplies", fields: [parentId], references: [id], onDelete: Cascade)
  replies              ContextualThread[] @relation("ThreadReplies")
  author               User               @relation(fields: [authorId], references: [id], onDelete: Cascade)

  @@index([sectionId, lessonId, createdAt(sort: Desc)])
  @@index([sectionId, assignmentId, createdAt(sort: Desc)])
  @@index([parentId])
}

model AcademicTicket {
  id                String        @id @default(uuid()) @db.Uuid
  ticketCode        String        @unique @db.VarChar(32)
  sectionId         String        @db.Uuid
  studentId         String        @db.Uuid
  assignmentId      String?       @db.Uuid
  gradeRecordId     String?       @db.Uuid
  type              TicketType
  status            TicketStatus  @default(PENDING_TEACHER)
  reasonMarkdown    String        @db.Text
  requestedDueDate  DateTime?
  evidenceMinioKey  String?       @db.VarChar(512)
  evidenceSha256    String?       @db.VarChar(64)
  evidenceMimeType  String?       @db.VarChar(128)
  teacherReviewerId String?       @db.Uuid
  adminReviewerId   String?       @db.Uuid
  resolutionNote    String?       @db.Text
  previousScore     Float?
  adjustedScore     Float?
  resolvedAt        DateTime?
  createdAt         DateTime      @default(now())
  updatedAt         DateTime      @updatedAt

  section           CourseSection @relation(fields: [sectionId], references: [id], onDelete: Cascade)
  student           User          @relation("StudentTickets", fields: [studentId], references: [id], onDelete: Cascade)
  assignment        Assignment?   @relation(fields: [assignmentId], references: [id], onDelete: SetNull)
  gradeRecord       GradeRecord?  @relation(fields: [gradeRecordId], references: [id], onDelete: SetNull)
  teacherReviewer   User?         @relation("TeacherReviewedTickets", fields: [teacherReviewerId], references: [id], onDelete: SetNull)
  adminReviewer     User?         @relation("AdminReviewedTickets", fields: [adminReviewerId], references: [id], onDelete: SetNull)

  @@index([sectionId, status, type])
  @@index([studentId, createdAt(sort: Desc)])
  @@index([status, type])
}
```

### 4.3 Database-Level Immutability Enforcement
In addition to NestJS service constraints, the initial Prisma SQL migration attaches two PostgreSQL triggers:
1. **`prevent_audit_log_mutation` (`BEFORE UPDATE OR DELETE ON "AuditLog"`):** Raises SQL exception `ERRCODE '55000'` (`AuditLog records are strictly immutable`).
2. **`prevent_submission_attempt_overwrite` (`BEFORE UPDATE OF "minioKey", "sha256", "richTextContent", "giteaCommitSha", "submittedAt" OR DELETE ON "SubmissionAttempt"`):** Guarantees non-repudiable academic integrity (allowing updates ONLY to asynchronous `checksumVerified`, `autogradeStatus`, `autogradeScore`, and `autogradeLogJson` columns populated by BullMQ workers).

---

## 5. MinIO (S3) & Gitea Integration Pipelines

### 5.1 MinIO (S3) Direct Pre-Signed Upload & Streaming Pipeline
To guarantee NestJS API heap stability under thousands of concurrent video streams and multi-megabyte assignment uploads, **NestJS never buffers or proxies raw file binaries**. All binary payloads flow directly between the client browser and MinIO (`:9000`) via short-lived AWS Signature V4 Pre-signed URLs.

#### Bucket Segmentation & Policy Matrix
| Bucket Name | Purpose | Max Object Size (Default `SystemSetting`) | Allowed MIME Types | Lifecycle / Retention |
| :--- | :--- | :--- | :--- | :--- |
| `lms-curriculum` | Lesson videos (`MP4`/`WebM`), PDFs, slide decks | `1024 MB` | `video/mp4`, `video/webm`, `application/pdf` | Permanent per term |
| `lms-submissions` | Student `FILE_UPLOAD` & `MEDIA_RECORD` attempts | `100 MB` | Configurable per `Assignment.allowedMimeTypes` | Immutable append-only |
| `lms-tickets` | Medical/official supporting documents for `AcademicTicket` | `20 MB` | `application/pdf`, `image/jpeg`, `image/png` | 5-year compliance |
| `lms-proctoring` | Randomized `ExamIntegrityLog` webcam snapshots | `2 MB` | `image/webp`, `image/jpeg` | Auto-expire after 180 days |

#### End-to-End Direct Upload & Non-Repudiation Sequence
```mermaid
sequenceDiagram
    autonumber
    actor Student as Student Browser (Next.js Client Leaf)
    participant API as NestJS Storage & Submission API
    participant MinIO as MinIO S3 (:9000)
    participant Redis as Redis 7 (BullMQ)
    participant Worker as NestJS BullMQ Worker

    Student->>Student: Compute WebCrypto SHA-256 + Validate MIME & Size locally
    Student->>API: POST /api/v1/storage/presign-upload { context: "SUBMISSION", targetId, fileName, mimeType, fileSize, sha256 }
    API->>API: Verify RolesGuard + CourseContextGuard + UnlockRule + HardCutOffDate + SystemSetting limits
    API->>API: Sign PutObjectCommand (TTL=300s, ContentLength, ContentType, ChecksumSHA256)
    API-->>Student: 201 Created { uploadUrl, minioKey, expiresAt }

    Student->>MinIO: Direct HTTP PUT <uploadUrl> (Raw Binary + Content-Type + x-amz-checksum-sha256)
    MinIO-->>Student: 200 OK (ETag + Checksum Verified)

    Student->>API: POST /api/v1/sections/:sectionId/assignments/:assignmentId/submit-file { minioKey, sha256 }
    API->>MinIO: HeadObjectCommand(bucket, minioKey) -> Confirm existence & exact ContentLength
    API->>API: prisma.$transaction -> Increment latestAttemptNumber, Insert immutable SubmissionAttempt + Calculate latePenalty
    API->>Redis: Enqueue "submission-integrity" job { attemptId, minioKey, expectedSha256, declaredMimeType }
    API-->>Student: 201 Created { attemptNumber, submittedAt, sha256, latePenalty }

    Redis->>Worker: Dequeue "submission-integrity"
    Worker->>MinIO: GetObjectCommand stream -> Compute SHA-256 + Inspect 16-byte Magic Header
    Worker->>API: Update SubmissionAttempt { checksumVerified: true } (or flag integrity alert on mismatch)
```

> [!IMPORTANT]
> **Docker Host Header Signing Alignment:** AWS S3 Signature V4 binds the `Host` header into the cryptographic signature. `StorageService` instantiates two S3 clients: an `internalS3Client` (`endpoint: http://minio:9000`) for server-side `HeadObject`/`GetObject` streams, and a `presignS3Client` (`endpoint: process.env.MINIO_PUBLIC_ENDPOINT`, e.g., `http://localhost:9000` with `forcePathStyle: true`) exclusively for `@aws-sdk/s3-request-presigner`, ensuring browser-originated `PUT`/`GET` requests validate cleanly without signature mismatch.

---

### 5.2 Gitea Automated Repository Provisioning & Webhook Auto-Grading Pipeline
For `Assignment` records configured with `submissionMode = 'GITEA_REPO'`, Smart LMS automates repository lifecycle management and zero-touch grading:

```mermaid
sequenceDiagram
    autonumber
    actor Teacher as Teacher
    actor Student as Student (Browser + Git CLI)
    participant API as NestJS API (:4000)
    participant Gitea as Gitea Server (:3002)
    participant Redis as Redis 7 (BullMQ)
    participant Worker as BullMQ Auto-Grader Worker
    participant DB as PostgreSQL 16

    Teacher->>API: POST /api/v1/sections/:sectionId/assignments (mode: GITEA_REPO, templateRepo, autogradeConfigJson)
    API->>Gitea: Verify Template Repo exists & is_template == true

    Student->>API: POST /api/v1/sections/:sectionId/assignments/:assignmentId/gitea/provision
    API->>API: Verify CourseContextGuard + UnlockRule + AvailableFrom <= now()
    API->>Gitea: POST /api/v1/repos/{tmplOwner}/{tmplRepo}/generate (private: true, owner: sectionOrg, name: "{asgnSlug}-{studentCode}")
    API->>Gitea: PUT /api/v1/repos/{org}/{repo}/collaborators/{giteaUsername} (permission: "write")
    API->>Gitea: POST /api/v1/repos/{org}/{repo}/hooks (url: "http://api:4000/api/v1/webhooks/gitea", events: ["push"], secret: perRepoHmacSecret)
    API->>DB: Upsert Submission { status: PROVISIONED, giteaRepoOwner, giteaRepoName, giteaCloneUrl, giteaWebhookSecret }
    API-->>Student: 201 Created { cloneUrl, sshUrl, branch: "main" }

    Student->>Gitea: git commit && git push origin main
    Gitea->>API: POST /api/v1/webhooks/gitea (Headers: X-Gitea-Event: push, X-Gitea-Signature: <hmac_sha256>)
    API->>API: Verify RawBody HMAC-SHA256 via crypto.timingSafeEqual + Check now() <= hardCutOffDate
    API->>DB: Insert SubmissionAttempt { attemptNumber: N, mode: GITEA_REPO, giteaCommitSha, autogradeStatus: QUEUED, latePenalty }
    API->>Redis: Enqueue "gitea-autograde" (jobId: "autograde:{submissionId}:{commitSha}")
    API-->>Gitea: 202 Accepted { queued: true }

    Redis->>Worker: Dequeue "gitea-autograde"
    Worker->>DB: Mark SubmissionAttempt { autogradeStatus: RUNNING }
    Worker->>Gitea: Shallow git clone --depth 1 <commitSha> into ephemeral /tmp/autograde-work/{jobId}
    Worker->>Worker: Overlay locked teacher test suite + Execute isolated runner (unprivileged UID, network disabled, timeout=30s, maxRAM=256MB)
    Worker->>DB: prisma.$transaction -> Update SubmissionAttempt { autogradeStatus: PASSED|FAILED, autogradeScore, autogradeLogJson } + Upsert GradeRecord (applying latePenalty)
```

#### Late Submission Penalty Formula (Deterministic Server UTC Calculation)
For every submission mode (`RICH_TEXT`, `FILE_UPLOAD`, `MEDIA_RECORD`, `GITEA_REPO`), the server calculates `deadline = submission.effectiveDueDate ?? assignment.dueDate`:
- If `submittedAt <= deadline`: `isLate = false`, `latePenalty = 0`.
- If `deadline < submittedAt <= assignment.hardCutOffDate`:
  $$\text{lateDays} = \left\lceil \frac{\text{submittedAt} - \text{deadline}}{86{,}400{,}000\text{ ms}} \right\rceil$$
  $$\text{latePenalty} = \min\left(\text{maxLatePenaltyPercent},\; \text{lateDays} \times \text{latePenaltyPerDayPercent}\right)$$
  $$\text{finalScore} = \max\left(0,\; \text{rawScore} \times \left(1 - \frac{\text{latePenalty}}{100}\right)\right)$$
- If `submittedAt > assignment.hardCutOffDate` (and no approved `effectiveDueDate` covers `submittedAt`): Rejected with `403 SUBMISSION_HARD_CUTOFF_EXCEEDED` (Gitea commits pushed after hard cutoff are ignored with logged webhook rejection).

---

## 6. OpenAPI 3.0 Contract & Next.js 14 Frontend Data Layer

### 6.1 Contract-First OpenAPI 3.0 Pipeline (`@nestjs/swagger` -> `packages/shared`)
1. **Strict NestJS Decorator Enforcement:** Every Controller in `apps/api` declares `@ApiTags(...)`, `@ApiBearerAuth('access-token')`, and every route declares `@ApiOperation(...)` plus explicit `@ApiResponse({ status, type })` DTO classes. Every request/response DTO property carries `@ApiProperty(...)` alongside `class-validator` / `zod` constraints.
2. **Automated Type Generation:**
   - Running `npm run openapi:generate` spins up the NestJS Swagger `DocumentBuilder` in headless CLI mode, writes `packages/shared/openapi/openapi.json`, and invokes `openapi-typescript` to emit `packages/shared/src/generated/api-schema.d.ts`.
   - Both `apps/api` and `apps/web` import shared enums, error codes, and `zod` form schemas from `@smart-lms/shared`, guaranteeing **zero drift** between backend DTOs and frontend TypeScript types (`tsc --noEmit` fails immediately on breaking contract changes).

### 6.2 Next.js 14 App Router Architecture & RSC / Client Boundary
`apps/web` strictly uses the **Next.js 14 App Router** (`src/app/`) with zero `pages/` legacy routes:

1. **Role-Segregated Portal Route Groups:**
   - `src/app/(public)/login/page.tsx` & `oauth/callback/page.tsx` — Unified login & SSO entry.
   - `src/app/(auth-gate)/2fa/setup/page.tsx` & `2fa/verify/page.tsx` — Mandatory TOTP onboarding & challenge screen.
   - `src/app/(portals)/sysadmin/layout.tsx` — Infrastructure sidebar (Settings, Queues, Storage/Gitea Health, Audit Explorer, Maintenance Switch).
   - `src/app/(portals)/admin/layout.tsx` — Academic Ops sidebar (Terms, Departments, Courses, Sections, CSV Cohort Import, Enrollments, Escalated Tickets, Analytics).
   - `src/app/(portals)/teacher/layout.tsx` — Course Teaching Workspace (Curriculum Builder, Unlock DAG Editor, Multi-Modal Assignment & Rubric Studio, Split-Screen Inline Grader, Gradebook, Section Tickets, Proctoring Reports).
   - `src/app/(portals)/student/layout.tsx` — Learner Workspace (Sequential Module Map with Lock Indicators, S3 Video Player + Quiz Runner, Multi-Modal Submission Studio, Peer Review Queue, Contextual Q&A, My Extensions & Appeals).
2. **Server Components (RSC) vs. Interactive Client Leaves (`'use client'`):**
   - **Server Components (Default):** Layouts, dashboard shells, initial tables, curriculum trees, and gradebook summaries execute server-side via typed `apiServerFetch<Path>()` targeting `http://api:4000/api/v1/*`, forwarding session credentials and tagging responses (`next: { tags: ['curriculum', sectionId] }`) for granular Server Action `revalidateTag` invalidation.
   - **Client Components (`'use client'` Strictly at Interactive Leaves):**
     - `shadcn/ui` Dialogs, Forms (`react-hook-form` + `zodResolver`), DataTable filters.
     - `VideoTelemetryPlayer.tsx` (HTML5/HLS range player emitting 15s playback interval heartbeats).
     - `DirectMinioUploader.tsx` (Drag-and-drop zone with WebCrypto `SHA-256` computation & XHR upload progress).
     - `RichTextSubmissionEditor.tsx` (Markdown/Rich-Text editor with 10s debounced draft auto-save).
     - `InlineSubmissionGrader.tsx` (PDF bounding-box & code-line annotation canvas + live Rubric score calculator).
     - `ExamIntegrityMonitor.tsx` (`visibilitychange` / `blur` event listener + randomized `navigator.mediaDevices.getUserMedia` canvas frame capture to MinIO).

### 6.3 Multi-Agent Non-Colliding File Ownership Matrix (Phase 2 Swarm Contract)
To guarantee **zero merge/file collisions** during parallel 4-Agent Swarm execution in Phase 2, repository paths are strictly partitioned:

| Swarm Worker | Exclusive Owned Paths | Read-Only Dependencies | Forbidden Paths |
| :--- | :--- | :--- | :--- |
| **Agent 1 (`infra-data`)** | `docker-compose.yml`, `.env.example`, `docker/**`, `package.json` (root workspaces), `packages/shared/src/enums.ts`, `apps/api/prisma/**` (`schema.prisma`, `migrations/**`, `seed.ts`), `apps/api/src/prisma/**` | `RULES.md`, `docs/**` | `apps/web/**`, `apps/api/src/modules/**` |
| **Agent 2 (`sec-core-api`)** | `apps/api/src/main.ts`, `apps/api/src/app.module.ts`, `apps/api/src/common/**` (Guards, Interceptors, Decorators, Filters), `apps/api/src/modules/{health,auth,sysadmin,admin}/**`, `packages/shared/src/schemas/{auth,admin,sysadmin}.ts` | `apps/api/prisma/schema.prisma`, `docs/**` | `apps/web/**`, `apps/api/src/modules/{curriculum,assignments,grading,storage,gitea,tickets,telemetry,integrity}/**` |
| **Agent 3 (`lms-workflow`)** | `apps/api/src/main.worker.ts`, `apps/api/src/worker.module.ts`, `apps/api/src/queues/**`, `apps/api/src/modules/{storage,gitea,curriculum,telemetry,assignments,grading,peer-review,tickets,threads,integrity}/**`, `packages/shared/src/schemas/lms.ts` | `apps/api/prisma/schema.prisma`, `apps/api/src/common/**`, `docs/**` | `apps/web/**`, `apps/api/src/modules/{auth,sysadmin,admin}/**` |
| **Agent 4 (`web-qa`)** | `apps/web/**`, `packages/shared/src/generated/**`, `apps/api/test/**` (`*.e2e-spec.ts`), `playwright.config.ts` | `docs/**`, `packages/shared/**`, `apps/api/src/**` | `docker-compose.yml`, `apps/api/prisma/schema.prisma` |

---

## 7. Canonical OpenAPI 3.0 Endpoint Catalog (81 Endpoints)

| # | Tag | Method | Endpoint Path | Allowed Roles (`RolesGuard`) | `CourseContextGuard` | Summary |
| :-: | :--- | :---: | :--- | :--- | :--- | :--- |
| 1 | `Health` | `GET` | `/api/v1/health` | Public | None | Liveness & readiness probe (DB, Redis, MinIO, Gitea) |
| 2 | `Health` | `GET` | `/api/v1/system/public-status` | Public | None | Maintenance status & enabled OAuth2 providers |
| 3 | `Auth` | `POST` | `/api/v1/auth/login` | Public | None | Credential login returning JWT or 2FA challenge |
| 4 | `Auth` | `POST` | `/api/v1/auth/refresh` | Cookie (`slms_rt`) | None | Rotate `HttpOnly` refresh token with reuse detection |
| 5 | `Auth` | `POST` | `/api/v1/auth/logout` | Authenticated | None | Revoke session + blacklist `jti` + clear cookie |
| 6 | `Auth` | `GET` | `/api/v1/auth/me` | Authenticated | None | Current user identity, role, and 2FA status |
| 7 | `Auth` | `GET` | `/api/v1/auth/oauth/:provider` | Public | None | Start OAuth2 SSO redirect (`google`, `gitea`, `oidc`) |
| 8 | `Auth` | `GET` | `/api/v1/auth/oauth/:provider/callback` | Public | None | Handle OAuth2 callback, link account & enforce 2FA gate |
| 9 | `Auth` | `DELETE` | `/api/v1/auth/oauth/:provider/unlink` | Authenticated | None | Unlink OAuth2 provider from current user |
| 10 | `Auth` | `POST` | `/api/v1/auth/2fa/setup` | Authenticated / Pre-2FA | None | Generate AES-256-GCM TOTP secret & QR `otpauth://` URI |
| 11 | `Auth` | `POST` | `/api/v1/auth/2fa/enable` | Authenticated / Pre-2FA | None | Verify first TOTP code, activate 2FA & issue recovery codes |
| 12 | `Auth` | `POST` | `/api/v1/auth/2fa/verify` | Pre-2FA Token | None | Verify TOTP or recovery code to mint `tfaVerified: true` JWT |
| 13 | `Auth` | `GET` | `/api/v1/auth/sessions` | Authenticated | None | List active `RefreshTokenSession` devices |
| 14 | `Auth` | `DELETE` | `/api/v1/auth/sessions/:sessionId` | Authenticated | Owner only | Revoke target device session |
| 15 | `SysAdmin` | `GET` | `/api/v1/sysadmin/settings` | `SYSADMIN` (2FA) | None | List dynamic `SystemSetting` configs (secrets masked) |
| 16 | `SysAdmin` | `PUT` | `/api/v1/sysadmin/settings/:key` | `SYSADMIN` (2FA) | None | Update dynamic system setting & record `AuditLog` |
| 17 | `SysAdmin` | `POST` | `/api/v1/sysadmin/maintenance` | `SYSADMIN` (2FA) | None | Toggle emergency Maintenance Mode in DB & Redis |
| 18 | `SysAdmin` | `GET` | `/api/v1/sysadmin/infrastructure/overview` | `SYSADMIN` (2FA) | None | Inspect Redis memory, MinIO bucket usage, Gitea & DB health |
| 19 | `SysAdmin` | `GET` | `/api/v1/sysadmin/queues` | `SYSADMIN` (2FA) | None | List BullMQ queue metrics & failed jobs |
| 20 | `SysAdmin` | `POST` | `/api/v1/sysadmin/queues/:queueName/jobs/:jobId/retry` | `SYSADMIN` (2FA) | None | Retry failed BullMQ job & write `AuditLog` |
| 21 | `SysAdmin` | `POST` | `/api/v1/sysadmin/backups/trigger` | `SYSADMIN` (2FA) | None | Trigger logical DB/metadata backup job to MinIO |
| 22 | `SysAdmin` | `GET` | `/api/v1/sysadmin/audit-logs` | `SYSADMIN` (2FA) | None | Query immutable `AuditLog` with advanced filters |
| 23 | `SysAdmin` | `GET` | `/api/v1/sysadmin/audit-logs/export` | `SYSADMIN` (2FA) | None | Export filtered `AuditLog` dataset as CSV/JSON |
| 24 | `Admin` | `GET` | `/api/v1/admin/terms` | `ADMIN` (2FA) | None | List all `AcademicTerm` records |
| 25 | `Admin` | `POST` | `/api/v1/admin/terms` | `ADMIN` (2FA) | None | Create `AcademicTerm` & grading policy |
| 26 | `Admin` | `PATCH` | `/api/v1/admin/terms/:termId` | `ADMIN` (2FA) | None | Update academic term status or active flag |
| 27 | `Admin` | `GET` | `/api/v1/admin/departments` | `ADMIN` (2FA) | None | List academic `Department` records |
| 28 | `Admin` | `POST` | `/api/v1/admin/departments` | `ADMIN` (2FA) | None | Create `Department` |
| 29 | `Admin` | `GET` | `/api/v1/admin/courses` | `ADMIN` (2FA) | None | List catalog `Course` records |
| 30 | `Admin` | `POST` | `/api/v1/admin/courses` | `ADMIN` (2FA) | None | Create catalog `Course` |
| 31 | `Admin` | `GET` | `/api/v1/admin/sections` | `ADMIN` (2FA) | None | List `CourseSection` cohorts with enrollment counts |
| 32 | `Admin` | `POST` | `/api/v1/admin/sections` | `ADMIN` (2FA) | None | Create `CourseSection` & initialize Gitea org |
| 33 | `Admin` | `GET` | `/api/v1/admin/users` | `ADMIN` (2FA) | None | Search/filter `Teacher` & `Student` accounts |
| 34 | `Admin` | `POST` | `/api/v1/admin/users/import-csv` | `ADMIN` (2FA) | None | Bulk CSV user import with row-level Zod validation |
| 35 | `Admin` | `PATCH` | `/api/v1/admin/users/:userId/status` | `ADMIN` (2FA) | None | Lock/unlock user account & revoke active sessions |
| 36 | `Admin` | `POST` | `/api/v1/admin/sections/:sectionId/enrollments` | `ADMIN` (2FA) | None | Assign Teachers/Students to section & flush Redis cache |
| 37 | `Admin` | `DELETE` | `/api/v1/admin/sections/:sectionId/enrollments/:enrollmentId` | `ADMIN` (2FA) | None | Remove enrollment & flush Redis context cache |
| 38 | `Admin` | `GET` | `/api/v1/admin/analytics/overview` | `ADMIN` (2FA) | None | Institution-wide attendance, grade & ticket analytics |
| 39 | `Curriculum` | `GET` | `/api/v1/sections` | `TEACHER`, `STUDENT` | Enrolled only | List assigned/enrolled `CourseSection`s for current user |
| 40 | `Curriculum` | `GET` | `/api/v1/sections/:sectionId/curriculum` | `TEACHER`, `STUDENT` | `sectionId` (`TEACHER`, `STUDENT`) | Fetch `Module` -> `Lesson` tree with live unlock statuses |
| 41 | `Curriculum` | `POST` | `/api/v1/sections/:sectionId/modules` | `TEACHER` | `sectionId` (`TEACHER`) | Create curriculum `Module` |
| 42 | `Curriculum` | `PATCH` | `/api/v1/sections/:sectionId/modules/:moduleId` | `TEACHER` | `moduleId` (`TEACHER`) | Update, reorder, or publish `Module` |
| 43 | `Curriculum` | `POST` | `/api/v1/sections/:sectionId/modules/:moduleId/lessons` | `TEACHER` | `moduleId` (`TEACHER`) | Create `Lesson` (`VIDEO`, `DOCUMENT_PDF`, `MARKDOWN`, `QUIZ`) |
| 44 | `Curriculum` | `PATCH` | `/api/v1/sections/:sectionId/lessons/:lessonId` | `TEACHER` | `lessonId` (`TEACHER`) | Update `Lesson` content, S3 key, or quiz schema |
| 45 | `Curriculum` | `POST` | `/api/v1/sections/:sectionId/unlock-rules` | `TEACHER` | `sectionId` (`TEACHER`) | Create/update DAG `UnlockRule` (cycle-checked) |
| 46 | `Curriculum` | `DELETE` | `/api/v1/sections/:sectionId/unlock-rules/:ruleId` | `TEACHER` | `sectionId` (`TEACHER`) | Delete `UnlockRule` |
| 47 | `Curriculum` | `GET` | `/api/v1/sections/:sectionId/lessons/:lessonId/content` | `TEACHER`, `STUDENT` | `lessonId` + Unlock Gate | Fetch unlocked lesson payload & MinIO streaming GET URL |
| 48 | `Telemetry` | `POST` | `/api/v1/sections/:sectionId/lessons/:lessonId/heartbeat` | `STUDENT` | `lessonId` (`STUDENT`) | Record video playback interval, credit attendance & trigger unlock |
| 49 | `Telemetry` | `POST` | `/api/v1/sections/:sectionId/lessons/:lessonId/quiz-attempt` | `STUDENT` | `lessonId` (`STUDENT`) | Score lesson quiz submission & evaluate downstream `UnlockRule`s |
| 50 | `Telemetry` | `GET` | `/api/v1/sections/:sectionId/telemetry/attendance` | `TEACHER`, `STUDENT` | `sectionId` (Scoped) | Section telemetry attendance matrix & at-risk flags |
| 51 | `Storage` | `POST` | `/api/v1/storage/presign-upload` | `TEACHER`, `STUDENT` | Target entity context | Issue MIME/size/SHA-256 constrained MinIO Pre-signed `PUT` URL |
| 52 | `Storage` | `GET` | `/api/v1/storage/presign-download` | `ADMIN`, `TEACHER`, `STUDENT` | Object context/owner | Issue authorized short-lived MinIO Pre-signed `GET` URL |
| 53 | `Assignments` | `GET` | `/api/v1/sections/:sectionId/assignments` | `TEACHER`, `STUDENT` | `sectionId` (`TEACHER`, `STUDENT`) | List section assignments with unlock & `effectiveDueDate` |
| 54 | `Assignments` | `POST` | `/api/v1/sections/:sectionId/assignments` | `TEACHER` | `sectionId` (`TEACHER`) | Create multi-modal `Assignment` |
| 55 | `Assignments` | `PATCH` | `/api/v1/sections/:sectionId/assignments/:assignmentId` | `TEACHER` | `assignmentId` (`TEACHER`) | Update assignment parameters & late policy |
| 56 | `Assignments` | `PUT` | `/api/v1/sections/:sectionId/assignments/:assignmentId/rubric` | `TEACHER` | `assignmentId` (`TEACHER`) | Upsert `Rubric` and `RubricCriterion` matrix |
| 57 | `Submissions` | `PUT` | `/api/v1/sections/:sectionId/assignments/:assignmentId/draft` | `STUDENT` | `assignmentId` (`STUDENT`) | Auto-save Rich-Text / Markdown submission draft |
| 58 | `Submissions` | `POST` | `/api/v1/sections/:sectionId/assignments/:assignmentId/submit-text` | `STUDENT` | `assignmentId` (`STUDENT`) | Commit Rich-Text submission as immutable `SubmissionAttempt` |
| 59 | `Submissions` | `POST` | `/api/v1/sections/:sectionId/assignments/:assignmentId/submit-file` | `STUDENT` | `assignmentId` (`STUDENT`) | Commit MinIO file/media upload (`minioKey`, `sha256`) as `Attempt N` |
| 60 | `Submissions` | `POST` | `/api/v1/sections/:sectionId/assignments/:assignmentId/gitea/provision` | `STUDENT` | `assignmentId` (`STUDENT`) | Provision private student Gitea repo from template & bind webhook |
| 61 | `Webhooks` | `POST` | `/api/v1/webhooks/gitea` | Public (`X-Gitea-Signature`) | HMAC-SHA256 Verified | Consume Gitea push event & enqueue `gitea-autograde` BullMQ job |
| 62 | `Submissions` | `GET` | `/api/v1/sections/:sectionId/assignments/:assignmentId/my-submission` | `STUDENT` | `assignmentId` (`STUDENT`) | Retrieve own `Submission`, `Attempt 1..N` history, autograde & grade |
| 63 | `Submissions` | `GET` | `/api/v1/sections/:sectionId/assignments/:assignmentId/submissions` | `TEACHER` | `assignmentId` (`TEACHER`) | List all student submissions & statuses for an assignment |
| 64 | `Submissions` | `GET` | `/api/v1/sections/:sectionId/submissions/:submissionId` | `TEACHER`, `STUDENT` | `submissionId` (Owner/`TEACHER`) | Fetch full submission attempts, annotations & viewer URLs |
| 65 | `Grading` | `POST` | `/api/v1/sections/:sectionId/attempts/:attemptId/annotations` | `TEACHER` | `attemptId` (`TEACHER`) | Pin `InlineAnnotation` on PDF region, code line, or text range |
| 66 | `Grading` | `PATCH` | `/api/v1/sections/:sectionId/annotations/:annotationId` | `TEACHER` | `sectionId` (`TEACHER`) | Edit or resolve `InlineAnnotation` |
| 67 | `Grading` | `DELETE` | `/api/v1/sections/:sectionId/annotations/:annotationId` | `TEACHER` | `sectionId` (`TEACHER`) | Remove `InlineAnnotation` |
| 68 | `Grading` | `POST` | `/api/v1/sections/:sectionId/submissions/:submissionId/grade` | `TEACHER` | `submissionId` (`TEACHER`) | Submit Rubric scores, calculate `GradeRecord` & write `AuditLog` |
| 69 | `Grading` | `GET` | `/api/v1/sections/:sectionId/gradebook` | `TEACHER`, `STUDENT` | `sectionId` (Scoped) | Section gradebook matrix (`TEACHER`) or personal transcript (`STUDENT`) |
| 70 | `PeerReview` | `POST` | `/api/v1/sections/:sectionId/assignments/:assignmentId/peer-reviews/dispatch` | `TEACHER` | `assignmentId` (`TEACHER`) | Dispatch anonymized Double-Blind `PeerReviewAssignment` pairs |
| 71 | `PeerReview` | `GET` | `/api/v1/sections/:sectionId/assignments/:assignmentId/peer-reviews/assigned` | `STUDENT` | `assignmentId` (`STUDENT`) | List anonymized peer submissions assigned to student |
| 72 | `PeerReview` | `POST` | `/api/v1/sections/:sectionId/peer-reviews/:peerReviewId/submit` | `STUDENT` | Assigned Reviewer | Submit double-blind rubric review & feedback |
| 73 | `Workflows` | `POST` | `/api/v1/sections/:sectionId/tickets` | `STUDENT` | `sectionId` (`STUDENT`) | Create `AcademicTicket` (`DEADLINE_EXTENSION` or `GRADE_APPEAL`) |
| 74 | `Workflows` | `GET` | `/api/v1/sections/:sectionId/tickets` | `TEACHER`, `STUDENT` | `sectionId` (Scoped) | List academic tickets (all in section for `TEACHER`, own for `STUDENT`) |
| 75 | `Workflows` | `PATCH` | `/api/v1/sections/:sectionId/tickets/:ticketId/review` | `TEACHER` | `ticketId` (`TEACHER`) | Approve/reject/escalate ticket (auto-updating due date or grade) |
| 76 | `Workflows` | `PATCH` | `/api/v1/admin/tickets/:ticketId/override` | `ADMIN` (2FA) | None | Adjudicate `ESCALATED_ADMIN` or `LEAVE_EXCESS_OVERRIDE` ticket |
| 77 | `Workflows` | `GET` | `/api/v1/sections/:sectionId/threads` | `TEACHER`, `STUDENT` | `sectionId` (`TEACHER`, `STUDENT`) | Fetch `ContextualThread` Q&A tree for lesson or assignment |
| 78 | `Workflows` | `POST` | `/api/v1/sections/:sectionId/threads` | `TEACHER`, `STUDENT` | `sectionId` (`TEACHER`, `STUDENT`) | Post contextual question or reply |
| 79 | `Workflows` | `PATCH` | `/api/v1/sections/:sectionId/threads/:threadId/moderate` | `TEACHER` | `threadId` (`TEACHER`) | Endorse answer, mark resolved, or pin thread |
| 80 | `Integrity` | `POST` | `/api/v1/sections/:sectionId/integrity/events` | `STUDENT` | `sectionId` (`STUDENT`) | Record `ExamIntegrityLog` (`visibilitychange` or MinIO snapshot) |
| 81 | `Integrity` | `GET` | `/api/v1/sections/:sectionId/integrity/reports` | `ADMIN`, `TEACHER` | `sectionId` (`TEACHER` / `ADMIN`) | View proctoring risk timeline & snapshot evidence |
