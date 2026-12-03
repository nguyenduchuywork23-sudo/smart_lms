# RULES.md — SYSTEM GOVERNANCE & ARCHITECTURAL GUARDRAILS
**Project:** Zero-Contact Asynchronous LMS (4-Tier RBAC)
**IDE Environment:** Google Antigravity IDE (Multi-Agent Execution)

---

## 1. CORE DOMAIN PHILOSOPHY (ZERO-CONTACT / ASYNC-FIRST)
1. **Zero Face-to-Face Dependency:** Every academic and administrative interaction MUST be digitized into state-machine workflows (Conditional Module Unlock, Direct Multi-Modal Submission, Inline Grading, Automated Telemetry Attendance, Digital Extension/Grade-Appeal Tickets, Asynchronous Contextual Q&A).
2. **Strict 4-Role Segregation:**
   - `SYSADMIN` (Global Infrastructure Scope): Manages system configs, OAuth2/IdP providers, SMTP/Webhook endpoints, MinIO buckets, Gitea integration keys, Redis queues, backup triggers, and immutable Audit Logs. Strictly forbidden from altering student grades or course materials directly.
   - `ADMIN` (Academic/Organization Scope): Manages academic terms, departments, course catalogs, user lifecycle (CSV bulk import, lock/unlock), class enrollments (assigning Teachers & Students), global grading policies, academic tickets (leave/extension overrides), and institution-wide analytics.
   - `TEACHER` (Course-Context Scope): Restricted strictly to assigned courses/sections. Builds curriculum trees with prerequisite rules, creates assignments/rubrics/Gitea starter repos, performs inline annotation & rubric grading, resolves grade appeals, and monitors at-risk learner telemetry.
   - `STUDENT` (Learner-Context Scope): Restricted strictly to enrolled courses and personal records. Unlocks learning modules sequentially, submits assignments directly (Rich-Text, MinIO File Upload, or Gitea Git Push), executes anonymous peer reviews, views rubric breakdowns, and submits digital requests (deadline extension, grade appeal).

---

## 2. FROZEN TECH STACK (100% STRICT ADHERENCE)
Agents MUST NOT introduce alternative frameworks, ORMs, UI libraries, or databases outside this stack:
- **Language:** TypeScript 5.x (`"strict": true`, `"noImplicitAny": true`, zero `any` types).
- **Backend Framework:** NestJS 10.x (Modular Architecture, Guards, Interceptors, Pipes, Global Exception Filter).
- **API Specification:** OpenAPI 3.0 via `@nestjs/swagger` (Every Controller & DTO MUST have `@ApiTags`, `@ApiOperation`, `@ApiBearerAuth`, `@ApiProperty`, and typed `@ApiResponse`).
- **Frontend Framework:** Next.js 14 (App Router ONLY — strictly forbid `pages/` router) + React 18 (Server Components by default; `'use client'` strictly at interactive leaves).
- **Styling & UI Components:** Tailwind CSS + `shadcn/ui` (Radix UI primitives) + `lucide-react`. Forms validated with `react-hook-form` + `zod`.
- **Database & ORM:** PostgreSQL 16 + Prisma ORM (Schema-first migrations, strict foreign keys, composite indexes, `prisma.$transaction` for all multi-table mutations).
- **Cache & Async Message Broker:** Redis 7 + BullMQ (Background workers for Gitea auto-grading, plagiarism/checksum verification, deadline nudges, telemetry aggregation, and JWT revocation/rate-limiting).
- **Object Storage:** MinIO (S3-compatible) via `@aws-sdk/client-s3` & `@aws-sdk/s3-request-presigner`. Never stream heavy files through NestJS RAM — enforce Pre-signed PUT/GET URLs with strict TTL, MIME-type validation, size limits, and SHA-256 checksum logging.
- **Git & Code Submission Engine:** Gitea (Self-hosted via Docker). NestJS provisions private student repositories per coding assignment via Gitea REST API and consumes Gitea Push Webhooks verified via `X-Gitea-Signature` (HMAC-SHA256).
- **Authentication & Security:**
  - **JWT:** Short-lived Access Token (15m) + Rotating Refresh Token (7d, stored hashed in Redis/PostgreSQL, delivered via `HttpOnly`, `Secure`, `SameSite=Lax` cookies) with Reuse Detection.
  - **OAuth2:** Institutional SSO / Google / Gitea OAuth2 linking via Passport strategies.
  - **TOTP 2FA:** RFC 6238 Time-based OTP + hashed recovery codes. **Mandatory enforcement** for `SYSADMIN` and `ADMIN` before accessing privileged endpoints; optional opt-in for `TEACHER` and `STUDENT`.
- **Infrastructure:** Docker Compose orchestrating `postgres:16-alpine`, `redis:7-alpine`, `minio/minio`, `gitea/gitea`, `api`, `worker`, and `web`.
- **Testing Matrix:**
  - **Unit Tests:** Jest (`*.spec.ts` for NestJS services, guards, rubric calculators, and prerequisite DAG evaluators).
  - **API Integration Tests:** Jest + Supertest (`*.e2e-spec.ts` testing RBAC boundaries, IDOR prevention, auth flows, and submission state machines against isolated test containers).
  - **Browser E2E Tests:** Playwright (Testing end-to-end cross-role journeys across `SysAdmin`, `Admin`, `Teacher`, and `Student`).

---

## 3. REPOSITORY & ARCHITECTURAL RULES
1. **Workspace Layout:**
   ```text
   /
   ├── apps/
   │   ├── api/          # NestJS REST API + BullMQ Workers + Prisma
   │   └── web/          # Next.js 14 App Router + Tailwind + shadcn/ui
   ├── packages/
   │   └── shared/       # Shared Zod schemas, Enums, OpenAPI generated types
   ├── docker/           # Dockerfiles, MinIO init scripts, Gitea bootstrap
   ├── docs/             # BACKLOG.md, ARCHITECTURE_SPEC.md, ERD & API specs
   ├── docker-compose.yml
   └── RULES.md
   ```
2. **Dual-Layer Authorization Guard (RBAC + Context Guard):**
   - Layer 1 (`RolesGuard`): Checks Global Role (`SYSADMIN`, `ADMIN`, `TEACHER`, `STUDENT`) + `TwoFactorAuthenticated` claim for `SYSADMIN`/`ADMIN`.
   - Layer 2 (`CourseContextGuard`): Prevents IDOR (Insecure Direct Object Reference). A `TEACHER` or `STUDENT` requesting `/courses/:courseId/*` or `/submissions/:id` MUST have an active `CourseEnrollment` record verified via Redis-cached lookup.
3. **Immutable Submission & Audit Integrity:**
   - Student submissions are append-only by version (`attemptNumber = 1, 2, ...`). Never overwrite previous attempts. Every uploaded artifact records `sha256Hash`, `minioObjectKey`, `fileSize`, `submittedAt` (server UTC time), and `latePenaltyPercent`.
   - Every action by `SYSADMIN`, `ADMIN`, and grade modifications by `TEACHER` MUST write an immutable entry to `AuditLog` (`actorId`, `role`, `action`, `targetEntity`, `beforeJson`, `afterJson`, `ipAddress`, `userAgent`).
4. **Definition of Done (DoD) for Every Task:**
   - Prisma migration compiles cleanly (`prisma validate`).
   - OpenAPI 3.0 spec updates automatically at `/api/docs` and exports cleanly to `openapi.json`.
   - Zero TypeScript compiler errors (`tsc --noEmit`), zero ESLint errors, and passing Jest/Supertest/Playwright suites for the implemented user story.