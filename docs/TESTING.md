# Absher (أبشر) — Testing Strategy & Documentation

> **Quality Assurance Standard** — Documents the test pyramid, test types, exact module/service scope, isolation rules, local setup, and CI execution across the Absher Backend monorepo (`apps/core`, `apps/payments`, `apps/notifications`, `libs/common`).

---

## 1. Test Strategy & Testing Pyramid

Absher follows a **two-tier Vitest + Supertest automated test pyramid** tailored for a 3-microservice NestJS backend: fast boundary-mocked **Unit Tests** on every module, paired with real **Supertest E2E / Integration Suites** wired through the shared `configureApp()` HTTP pipeline against isolated PostgreSQL, Redis, and Mailpit services.

```text
          /^\
         /E2E\          7 Supertest + Socket.IO Suites (**/*.e2e-spec.ts)
        /-----\         Real Postgres (3 DBs) · Redis · BullMQ · Mailpit
       /  Unit \        39 Vitest Suites (**/*.spec.ts — 286 tests)
      /---------\       NestJS TestingModule · Boundary Mocks · Pure Math/DTOs
```

### Layer Breakdown

| Layer | Config & Pattern | Tooling | Execution Mode | Scope |
| :--- | :--- | :--- | :--- | :--- |
| **Unit Tests** | `vitest.config.ts` (`**/*.spec.ts`) | Vitest 4 · SWC · `@nestjs/testing` | Parallel, zero external infra | Controllers, services, guards, filters, DTO validation, cursors, escrow rounding math, email templates, Nginx config assertions |
| **Integration Hook** | `vitest.config.int.ts` (`**/*.int-spec.ts`) | Vitest 4 (`fileParallelism: false`) | Sequential (CI `--passWithNoTests`) | Reserved slot for standalone DB/adapter integration specs |
| **E2E / Cross-Service** | `vitest.config.e2e.ts` (`**/*.e2e-spec.ts`) | Vitest 4 · Supertest · `socket.io-client` | Sequential (`fileParallelism: false`) | Full HTTP/WS flows across Core, Payments, Notifications, PostgreSQL, Redis, BullMQ, and Mailpit |

*(Note: Test files are colocated beside source modules (`*.spec.ts`) and inside per-app `test/` folders (`apps/*/test/*.e2e-spec.ts`) rather than a single root `test/` directory, following NestJS monorepo conventions.)*

---

## 2. Testing Scope & Suite Inventory

### 2.1 In-Scope (46 Test Files Total)

#### A. Unit Test Suites — 39 Files (286 Tests)

| Service / Library | Files | Tests | Covered Scope |
| :--- | :---: | :---: | :--- |
| **`apps/core`** | 21 | 197 | Auth session & refresh rotation race-condition safety (`auth.service.spec.ts`, `auth.controller.spec.ts`), `UsersService` suspension & token revocation, `CategoriesService` Redis cache-aside & Lua invalidation, `PostsService` + `post-requests.dto.spec.ts` + `posts-cursor.spec.ts`, `OffersService` / `OffersController` (`<= maxPrice`, Location header, Saga compensation), `ReviewsService` / `ReviewsController` (avg rating, private AdminNote), `ChatService` + `RealtimeGateway` (anti-oracle 404, `GROUP BY` unread batching, WS auth), `AdminService` + verification/moderation/document streaming, verification image magic-byte checks, health & DB/Redis config validation |
| **`apps/payments`** | 4 | 19 | `PaymentsController` (`Idempotency-Key` validation, ledger endpoints), `SettlementsProcessor` (BullMQ `release`, `refund_full`, `split_50_50`, minor-unit math, `UnrecoverableError`), health probes, config validation |
| **`apps/notifications`** | 5 | 33 | `NotificationsController` (inbox ownership), `NotificationsProcessor` (idempotent DB insert, emit-once on retry), `MailerService` (18 tests for `auto`/`mailpit`/`smtp` routing), `email-template.spec.ts`, `RealtimeEmitterService` (`@socket.io/redis-emitter`) |
| **`libs/common`** | 9 | 37 | `AppThrottlerGuard` + fail-closed outage behavior (`http-throttler-outage.spec.ts`), `RedisThrottlerStorage`, `trust-proxy-throttler.spec.ts` (spoofed `X-Forwarded-For` protection behind Nginx), `InternalApiKeyGuard` (`timingSafeEqual`), `HttpErrorFilter` (PG `23505 -> 409`, secret leak prevention), `RedisModule`, `config-helpers.spec.ts`, `nginx-config.spec.ts` |

#### B. End-to-End (E2E) Suites — 7 Files

| Suite File | Backing Infra Used | Verified Flows |
| :--- | :--- | :--- |
| `apps/core/test/app.e2e-spec.ts` | `core_db` + Redis | Registration, login, `HttpOnly` refresh cookie rotation, logout revocation, provider verification upload, posts CRUD, Swagger bootstrap |
| `apps/core/test/offers-reviews.e2e-spec.ts` | `core_db` + `payments_db` + Redis + BullMQ | End-to-end bidding, offer accept → sync HTTP hold on `apps/payments`, depart/start, 2-tier cancel-and-reopen (`refund_full` & `split_50_50`), completion + rating + private admin note + payout release |
| `apps/core/test/chat.e2e-spec.ts` | `core_db` + `payments_db` + `notifications_db` + Redis + Socket.IO | Active job conversation creation, HTTP & WebSocket message delivery, typing events, unread counts, live notification bell push |
| `apps/core/src/admin/admin.e2e-spec.ts` | `core_db` + temp FS (sibling services mocked) | Admin RBAC (`@Roles('admin')`), symlink traversal protection on ID document streaming, categories & moderation HTTP endpoints |
| `apps/core/src/categories/categories.e2e-spec.ts` | `core_db` + Redis | Public category listing, Admin create/update, Redis cache invalidation |
| `apps/payments/test/app.e2e-spec.ts` | `payments_db` + Redis | Internal `/internal/payments/hold` (`InternalApiKeyGuard`, `Idempotency-Key` replay/conflict), `/v1/payments/mine` & `/earnings`, Redis throttling |
| `apps/notifications/test/app.e2e-spec.ts` | `notifications_db` + Redis + Mailpit | BullMQ notification job consumption, idempotent `event_id` deduplication, inbox ownership & read-all endpoints, Mailpit email verification |

### 2.2 Out-of-Scope
- Frontend React/UI rendering and browser DOM tests (covered in the separate Frontend repository).
- Real third-party payment gateway charges (Absher MVP uses an isolated simulated escrow ledger in `apps/payments`).
- Automated load/stress benchmarking (listed as a future production enhancement in [PERFORMANCE_OPTIMIZATION.md](./PERFORMANCE_OPTIMIZATION.md)).

---

## 3. Environment & Setup (Running Tests Locally)

### Prerequisites
- **Node.js 24 LTS** (matching [.nvmrc](../.nvmrc))
- **Docker** (required only for E2E suites: PostgreSQL 17, Redis 7, Mailpit)

### 3.1 Running Unit Tests (Zero External Services Needed)

```bash
# Run all 39 unit test suites once
npm test

# Watch mode during development
npm run test:watch

# Generate V8 coverage report
npm run test:cov
```

### 3.2 Running E2E Suites Against Disposable Test Services

> [!IMPORTANT]
> E2E tests **explicitly refuse to run against non-test databases** (they verify database names end with `_test` / `core_test` before running `TRUNCATE ... RESTART IDENTITY CASCADE`). Never point `TEST_*` variables at development or production databases.

`vitest.config.e2e.ts` defaults to isolated local ports (`127.0.0.1:15432` Postgres, `127.0.0.1:16379` Redis, `127.0.0.1:11025` / `18025` Mailpit), or accepts overrides via `TEST_DATABASE_URL`, `TEST_PAYMENTS_DATABASE_URL`, `TEST_NOTIFICATIONS_DATABASE_URL`, `TEST_REDIS_URL`, `TEST_SMTP_HOST`, `TEST_SMTP_PORT`, and `TEST_MAILPIT_URL`:

```bash
# 1. Run TypeORM migrations against the 3 isolated test databases
DATABASE_URL=postgresql://postgres:be2_local_test@127.0.0.1:15432/absher_be2_test npm run migration:run:core
PAYMENTS_DATABASE_URL=postgresql://postgres:be2_local_test@127.0.0.1:15432/absher_be2_payments_test npm run migration:run:payments
NOTIFICATIONS_DATABASE_URL=postgresql://postgres:be2_local_test@127.0.0.1:15432/absher_be2_notifications_test npm run migration:run:notifications

# 2. Execute all E2E suites sequentially
npm run test:e2e
```

---

## 4. Testing Standards & Conventions

1. **Shared HTTP Pipeline Fidelity:** Every E2E suite boots NestJS using the exact shared `configureApp(app)` helper (`ValidationPipe`, `HttpErrorFilter`, `TimingInterceptor`, `cookie-parser`, `/v1` prefix) so test behavior matches production routing and error envelopes.
2. **Deterministic Database Cleanup:** E2E suites run sequentially (`fileParallelism: false`), truncate tables with `TRUNCATE ... RESTART IDENTITY CASCADE` between cases, clean Redis `throttle:*` keys/temp upload dirs, and close NestJS apps + TypeORM/Redis connections cleanly in `afterAll`.
3. **Boundary-Only Mocking in Unit Tests:** Unit tests use `Test.createTestingModule()` and mock only module boundaries (repositories via `getRepositoryToken`, Redis clients, BullMQ queues, or sibling services) while keeping DTO validation, math, and guard logic unmocked.
4. **File Naming Conventions:**
   - Unit / module specs: `*.spec.ts` (matched by `vitest.config.ts`)
   - Integration specs: `*.int-spec.ts` (matched by `vitest.config.int.ts`)
   - End-to-end specs: `*.e2e-spec.ts` (matched by `vitest.config.e2e.ts`)

---

## 5. Quality Gates & Latest Verified Run

All PRs and pushes to `main` / `dev` are gated by `.github/workflows/ci.yml` (see [CICD.md](./CICD.md)):
- **Unit Suite Verification (`npm test`):** Verified **39/39 test files passed (286/286 tests)** in `46.38s` with zero skipped assertions.
- **E2E Suite Execution:** Runs automatically in the CI `integration` job against ephemeral PostgreSQL 17, Redis 7, and Mailpit service containers after all migrations complete.
