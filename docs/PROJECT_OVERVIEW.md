# Absher (أبشر) — Backend Project Overview

> **Reverse-Marketplace Backend Monorepo** — An on-demand local errands platform where Clients post tasks with a maximum budget, verified Providers submit competitive fixed-price offers, funds are protected via simulated escrow, and both parties coordinate through contact/pin unlock, real-time chat, and live notifications.

| Metadata | Value |
| :--- | :--- |
| **Architecture Style** | NestJS Monorepo · 3 Isolated Microservices + Nginx API Gateway · Strict DB-per-Service |
| **Runtime & Language** | Node.js 24 LTS (Native ESM) · TypeScript 6 · NestJS 12 |
| **Data & Messaging** | PostgreSQL 17 (3 isolated databases) · Redis 7 (AOF: Cache, Throttler, BullMQ, Socket.IO Pub/Sub) |
| **API Entry Point** | `http://localhost:8080/v1/*` & `ws://localhost:8080/socket.io/` (via Nginx Gateway) |
| **System Diagram** | [system-design.svg](./system-design.svg) |
| **Database ERD** | [database-erd.svg](./database-erd.svg) |
| **Role & Permission Design** | [role-permission-design.svg](./role-permission-design.svg) |
| **Performance Report** | [PERFORMANCE_OPTIMIZATION.md](./PERFORMANCE_OPTIMIZATION.md) |
| **Testing Strategy** | [TESTING.md](./TESTING.md) |
| **CI/CD Pipeline** | [CICD.md](./CICD.md) |
| **AI Tools & Workflow** | [AI_TOOLS.md](./AI_TOOLS.md) |
| **OpenAPI / Swagger** | [swagger.json](./swagger.json) |

---

## 1. Executive Summary & Project Goal

**Absher (أبشر)** connects busy residents (**Clients**) who need everyday errands completed with vetted local workers (**Providers**) across five structured service categories:

- **Car Wash** (`غسيل سيارة`)
- **Shopping** (`تسوق`)
- **Delivery** (`توصيل`)
- **Pickup** (`استلام`)
- **Waiting** (`انتظار`)

Instead of fixed platform pricing, Absher uses a **reverse-marketplace (bidding) model**: clients define the errand, location, timing (`ASAP` with expiry or `Scheduled`), and maximum budget; verified providers compete with fixed-price offers (`offered_price <= max_price`). The backend enforces escrow holds, privacy-preserving contact/map-pin reveal, a fair two-tier cancellation policy, real-time messaging, and an Admin moderation & manual ID-verification console.

### Target Actors (Personas)

| Role | Description | Primary Backend Capabilities |
| :--- | :--- | :--- |
| **Guest** | Unregistered visitor | Browse active service categories (`GET /v1/categories`), register via dedicated Client or Provider signup routes, log in. |
| **Client** | Service requester | Create/manage service posts, compare/decline/accept offers, chat with assigned provider, cancel & re-open (with mandatory reason), mark job completed, submit 1–5 star rating + Admin-only private note, view payment history. |
| **Provider** | Local errand worker | Upload government ID for manual Admin verification, manage public profile, browse open post feed, submit offers (`<= max_price`), chat with client, update job progression (`depart` → `start`), track payout earnings. |
| **Admin** | Platform moderator | View live dashboard KPIs, browse users/posts/chat conversations, inspect private ID documents & approve/reject provider verifications, review private notes & cancellation logs, suspend abusive users (self-suspension blocked), manage service categories. |

---

## 2. Core Product Lifecycle & Domain Rules

1. **Manual Provider Verification Gate:** Providers upload an ID image (`<= 5 MB`, magic-byte validated JPEG/PNG/WebP) to private storage. Bidding is strictly blocked (`403 Forbidden`) until an Admin approves the document (`verification_status = 'verified'`).
2. **Service Post Creation & Live Feed:** Clients publish posts under one of the 5 categories with either `asap` (`expires_at` in the future) or `scheduled` (`scheduled_at` in the future) and optional Leaflet/OSM coordinates (`latitude` & `longitude` validated as a pair). Expired ASAP posts are excluded dynamically via SQL (`expires_at IS NULL OR expires_at > NOW()`).
3. **Bidding & Offer Selection:** Verified, non-suspended providers submit one active offer per post (`offered_price <= max_price`, enforced by service validation + partial unique index). Clients compare offers by price, rating, and completed jobs count, and may decline individual offers while keeping the post open.
4. **Escrow Hold & Privacy-Safe Contact Unlock:** Accepting an offer synchronously places an escrow hold in `apps/payments`, opens an active chat conversation, and unlocks counterparty phone numbers plus exact address/map pin **only** while the post is active (`assigned`, `on_the_way`, `in_progress`).
5. **Two-Tier Cancellation & Completion Settlement:**

| Post Status | Client Cancel Allowed? | Escrow Settlement (`apps/payments`) | Counterparty Phone & Pin | Active Chat |
| :--- | :---: | :--- | :---: | :---: |
| `open` | Permanent cancel | None | Hidden *(Owner sees own)* | None |
| `assigned` | Cancel & Re-open *(reason required)* | **`refunded_full`** (100% refund to Client) | **Unlocked (Both)** | **Active** |
| `on_the_way` | Cancel & Re-open *(reason required)* | **`split_50_50`** (50% Provider / 50% Client) | **Unlocked (Both)** | **Active** |
| `in_progress` | **Locked (`409 Conflict`)** | Remains `held` until completion | **Unlocked (Both)** | **Active** |
| `completed` | Terminal | **`released`** (minus `PLATFORM_FEE_PERCENT`) | Re-hidden | Closed |
| `cancelled` | Terminal | None | Hidden | Closed |

---

## 3. System Architecture (Building Block View)

![Absher System Architecture Diagram](./system-design.svg)

Absher is structured as a **NestJS Monorepo** producing **3 independently runnable microservices** behind a single **Nginx API Gateway**, backed by **strict Database-per-Service** isolation and **persistent Redis** for caching, rate limiting, BullMQ queues, and Socket.IO pub/sub.

### Main System Components

#### At a Glance

| Component | Port / Type | Data Store | Role |
| :--- | :--- | :--- | :--- |
| **Nginx Gateway** | `:8080 → :80` | None | Edge routing, WebSocket proxy & security |
| **Core Service** (`apps/core`) | `:3001` (HTTP + WS) | `core_db` (10 tables), `uploads_data` | Auth, marketplace, chat & admin console |
| **Payments Service** (`apps/payments`) | `:3002` (HTTP + Worker) | `payments_db` (1 table) | Escrow holds & async settlements |
| **Notifications Service** (`apps/notifications`) | `:3003` (HTTP + Worker) | `notifications_db` (1 table) | Bell inbox, live push & email delivery |
| **Shared Libraries** (`libs/*`) | Internal packages | — | Shared guards, filters, Redis & contracts |
| **PostgreSQL 17** (`postgres`) | `:5432` | 3 isolated DBs | Relational persistence (DB-per-Service) |
| **Redis 7** (`redis`) | `:6379` | `redis_data` (AOF) | Cache, throttler, BullMQ & Socket.IO pub/sub |
| **Migration Runner** (`absher-migrate`) | One-shot container | All 3 DBs | Pre-rollout TypeORM schema migrations |

#### Component Details

**Edge & Gateway**
- **Nginx API Gateway (`nginx/nginx.conf`):** Single external entry point routing `/v1/*`, `/v1/payments/*`, `/v1/notifications/*`, and WebSocket `/socket.io/`. Injects `X-Correlation-Id`, overwrites `X-Forwarded-For`, strips spoofed `X-User-*` headers, and returns `404` for `/internal/*` and `/uploads/*`.

**Microservices**
- **Core Service (`apps/core`):** Hosts Auth, Users, Categories (Redis cache-aside), Providers (private ID uploads), Posts, Offers (Escrow Saga), Reviews & Admin Notes, real-time Chat (`RealtimeGateway` + `RedisIoAdapter`), Admin Moderation Console, Health probes, and Swagger `/docs`.
- **Payments Service (`apps/payments`):** Isolated escrow ledger exposing public `/v1/payments/mine` & `/earnings`, internal `POST /internal/payments/hold` (API Key + `Idempotency-Key`), Swagger `/docs/payments`, and the BullMQ `SettlementsProcessor` (`payment-settlements` queue) using integer minor-unit math and a conservation-of-money `CHECK`.
- **Notifications Service (`apps/notifications`):** Exposes `/v1/notifications/*` for the bell inbox and runs the BullMQ `NotificationsProcessor` (`notifications` queue) to perform idempotent DB writes (`UNIQUE event_id`), live bell pushes via `@socket.io/redis-emitter`, and branded HTML email delivery via Nodemailer (`auto` / `mailpit` / `smtp`).

**Shared Monorepo Libraries**
- **`@absher/common` (`libs/common`):** Shared `configureApp()` bootstrap (`helmet`, `compression`, `cookie-parser`, CORS, `ValidationPipe`, `HttpErrorFilter`, `TimingInterceptor`, shutdown hooks), auth/role/internal guards, `AppThrottlerGuard` + `RedisThrottlerStorage`, and `RedisModule`.
- **`@absher/contracts` (`libs/contracts`):** Shared queue names (`payment-settlements`, `notifications`), domain enums, payment/notification job payloads, and Socket.IO event/room contracts.

**Backing Infrastructure**
- **PostgreSQL 17 (`postgres`):** Hosts 3 isolated databases (`core_db`, `payments_db`, `notifications_db`) initialized by `docker/postgres/init-dbs.sql` with zero cross-database foreign keys.
- **Redis 7 (`redis`):** Persistent (`--appendonly yes`) backbone powering categories cache-aside, distributed rate limiting, BullMQ queues (`payment-settlements`, `notifications`), and Socket.IO pub/sub.
- **Migration Runner (`absher-migrate`):** Runs versioned TypeORM migrations across all 3 databases before services start (`synchronize: false`, `migrationsRun: false`).

### Internal Module Architecture (`apps/core` — 5-Layer One-Way DAG)

Inside `apps/core`, domain modules follow a strict acyclic dependency hierarchy (exporting services only, with zero `forwardRef()` cycles):

```text
Layer 1 (Foundational):   UsersModule  ·  CategoriesModule  ·  HealthModule
Layer 2 (Identity):       ProvidersModule  ·  AuthModule
Layer 3 (Core Domain):    PostsModule  ·  ChatModule (HTTP + Socket.IO RealtimeGateway)
Layer 4 (Transactions):   OffersModule (Escrow Saga & BullMQ Producer)  ·  ReviewsModule
Layer 5 (Operations):     AdminModule (KPIs, Verifications, Moderation, Chat Audit, Suspension)
```

---

## 4. Runtime View (Key Cross-Service Flows)

### 4.1 Offer Acceptance & Escrow Hold (Sync HTTP + Saga Compensation)
1. Client calls `POST /v1/posts/:id/offers/:offerId/accept` through Nginx → `apps/core`.
2. `OffersService` validates post ownership, `status === 'open'`, non-expired ASAP window, pending offer, and re-verifies `provider.is_suspended === false`.
3. `apps/core` makes a synchronous call `POST http://payments:3002/internal/payments/hold` with `x-internal-api-key`, `X-Correlation-Id`, `Idempotency-Key: hold-<offerId>`, and a 2-second timeout (retrying transient network/`5xx` errors only).
4. Once `payments_db` records `status = 'held'`, `apps/core` commits a local `core_db` transaction (accept offer, reject competing offers, assign post, open active `conversations` row).
5. **Saga Compensation:** If the local `core_db` commit fails after funds were held, the `catch` block enqueues an idempotent compensating `refund_full` job on `payment-settlements`.

### 4.2 Async Settlement & Notification Fan-Out
- On **Cancel & Re-open** (`assigned` → `refund_full`, `on_the_way` → `split_50_50`) or **Completion** (`release` minus `PLATFORM_FEE_PERCENT`), `apps/core` commits its local transaction and enqueues idempotent jobs (`jobId: settle-<offerId>`) onto `payment-settlements` and event jobs onto `notifications`.
- `SettlementsProcessor` (`apps/payments`) settles the ledger row using integer minor-unit arithmetic so `provider_payout_amount + client_refund_amount + platform_fee_amount = total_amount` is guaranteed at the database level.
- `NotificationsProcessor` (`apps/notifications`) inserts the bell notification row (`UNIQUE(event_id)` prevents duplicates on retry), broadcasts a live bell event over Redis Pub/Sub via `@socket.io/redis-emitter` to `apps/core`'s Socket.IO gateway, and dispatches a branded HTML email via Nodemailer.

---

## 5. Cross-Cutting Engineering Concepts

- **Fail-Closed Security & Auth:** Global `APP_GUARD` chain (`AppThrottlerGuard` → `JwtAuthGuard` → `RolesGuard`) protects every route by default; public endpoints must opt out explicitly via `@Public()`. Registration routes (`/v1/auth/register/client`, `/v1/auth/register/provider`) hardcode roles server-side. Short-lived `15m` JWT access tokens pair with opaque rotating refresh tokens stored as `SHA-256` hashes with DB expiry and delivered via `HttpOnly; SameSite=Lax; Path=/v1/auth` cookies.
- **API Hygiene & Uniform Errors:** All external routes live under `/v1` with global `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })`, explicit Response DTOs (stripping secrets and hiding counterparty phones/pins outside active states), and a centralized `HttpErrorFilter` translating PostgreSQL `23505` unique violations to `409 Conflict`.
- **Resilience & Observability:** Every service exposes liveness/readiness probes via `@nestjs/terminus`, enables NestJS shutdown hooks, logs request latency via `TimingInterceptor`, propagates `X-Correlation-Id` end-to-end, and supports splitting Redis workloads via independent env URLs (`REDIS_CACHE_URL`, `REDIS_QUEUE_URL`, `REDIS_PUBSUB_URL`) with zero code changes.
- **Performance Foundations:** Fail-open Redis cache-aside with atomic Lua revision invalidation on categories, HTTP gzip `compression()`, cursor/bounded pagination with deterministic `id DESC` tie-breakers, single SQL `GROUP BY` for `offersCount` (zero N+1), partial/composite PostgreSQL indexes, and async BullMQ workers. *(See Performance Optimization deliverable for full details.)*

---

## 6. Architecture Decision Records (ADRs)

| ID | Decision | Context & Rationale | Trade-off / Consequence |
| :--- | :--- | :--- | :--- |
| **ADR-001** | **3 Microservices (`core`, `payments`, `notifications`)** instead of splitting Identity from Marketplace | Identity (`users`, `provider_profiles`) and Marketplace (`job_posts`, `offers`, `reviews`, `admin_notes`) join across 8+ hot queries. Extracting `payments` (financial escrow isolation) and `notifications` (async I/O & email isolation) achieves clean domain boundaries without a chatty distributed monolith. | `apps/core` remains the richest service, kept modular via a strict 5-layer one-way DAG. |
| **ADR-002** | **Strict Database-per-Service (`core_db`, `payments_db`, `notifications_db`)** | Enforces service ownership and independent deployability/migrations with zero cross-DB SQL joins or foreign keys. | Cross-service entities reference plain UUIDs; consistency relies on `Idempotency-Key` and BullMQ retries. |
| **ADR-003** | **Sync Escrow Hold + Async Settlement Saga** | Accepting an offer must confirm the payment hold before unlocking phone numbers/pins, while settlement payouts/refunds tolerate short eventual consistency with automatic retries and DLQ. | Requires compensating `refund_full` enqueue if `core_db` commit fails after hold succeeds. |
| **ADR-004** | **Fail-Closed Global Guards + `HttpOnly` Refresh Cookies** | Prevents accidental unauthenticated endpoints (`@Public()` opt-out) and protects refresh tokens from XSS exfiltration while keeping access tokens short-lived (`15m`). | Clients must send `credentials: 'include'` on `/v1/auth/*` cookie routes and configure `TRUST_PROXY` behind Nginx. |
| **ADR-005** | **Dynamic ASAP Expiry (`expires_at > NOW()`)** | Filtering expired ASAP posts in SQL and guarding bid/accept paths avoids background cron drift and race windows. | Read queries include the `expires_at` predicate; `PostResponseDto` computes `isExpired` on the fly. |
| **ADR-006** | **Redis Pub/Sub Bridge for Cross-Service Realtime Push** | `apps/notifications` runs separately from `apps/core`'s Socket.IO server; using `@socket.io/redis-emitter` + `@socket.io/redis-adapter` pushes live bell updates to connected browsers without coupling services over HTTP. | Requires healthy Redis pub/sub channel; emitter wraps publish errors fail-open so bell DB writes and emails still succeed. |

---

## 7. Technology Stack

| Layer | Technology | Version / Notes |
| :--- | :--- | :--- |
| **Runtime & Language** | Node.js LTS · TypeScript | Node `24` (Native ESM `"type": "module"`) · TS `6.0` |
| **Framework** | NestJS Monorepo | `@nestjs/core` `12.x` · `@nestjs/platform-express` · `@nestjs/swagger` |
| **Database & ORM** | PostgreSQL · TypeORM | PostgreSQL `17-alpine` · TypeORM `1.1` (versioned migrations, `synchronize: false`) |
| **Cache, Queues & Rate Limiting** | Redis · BullMQ · `@nestjs/throttler` | Redis `7-alpine` (`--appendonly yes`) · `ioredis` `5.x` · `bullmq` `6.x` |
| **Real-Time** | Socket.IO + Redis Adapter/Emitter | `socket.io` `4.8` · `@socket.io/redis-adapter` · `@socket.io/redis-emitter` |
| **Security & Validation** | Passport JWT · bcrypt · Helmet · Joi · class-validator | `bcrypt` `6.x`, `helmet` `8.x`, `cookie-parser`, `compression` |
| **Email Delivery** | Nodemailer · Mailpit (local) | `nodemailer` `10.x` · Mailpit `:1025` / `:8025` |
| **Edge Gateway & Containers** | Nginx · Docker · Docker Compose | `nginx:1.27-alpine` · Multi-stage non-root `USER node` [Dockerfile](../Dockerfile) |
| **Testing & Quality** | Vitest · Supertest · oxlint · Prettier | `vitest` `4.x` (Unit + E2E) · `oxlint` · `prettier` `3.x` · GitHub Actions CI |

---

## 8. Repository Structure & Deliverables Map

```text
absher-backend/
├── apps/
│   ├── core/               # Service 1 (:3001) — Auth, Users, Categories, Providers, Posts, Chat, Offers, Reviews, Admin
│   ├── payments/           # Service 2 (:3002) — Escrow Holds, Payouts/Refunds, SettlementsProcessor Worker
│   └── notifications/      # Service 3 (:3003) — Bell Inbox API, NotificationsProcessor Worker, HTML Mailer, Live Emitter
├── libs/
│   ├── common/             # Shared HTTP bootstrap, Guards, Filters, Interceptors, RedisModule, Throttler Storage
│   └── contracts/          # Shared Queue names, Payment/Notification/Chat contracts & domain types
├── nginx/nginx.conf        # API Gateway routing, WebSocket upgrade, correlation IDs, security blocks
├── docker/postgres/        # Multi-DB initialization script (core_db, payments_db, notifications_db)
├── .github/workflows/      # Automated CI pipeline (format, lint, typecheck, build, unit, E2E, Docker smoke check)
├── docs/                   # Architecture diagrams, API specs, integration guides, and deliverable docs
├── Dockerfile              # Multi-stage Node 24 LTS non-root runtime image (all 3 apps + CLI migrations)
└── docker-compose.yml      # Full local stack (postgres, redis, mailpit, migrate, core, payments, notifications, nginx)
```

---

## 9. Quick Start (Local Development)

### Prerequisites
- **Docker** & **Docker Compose**
- **Node.js 24 LTS** (matching [.nvmrc](../.nvmrc)) — required only for running services or tests outside Docker

### Option A: Full Stack with Docker Compose (Recommended)

```bash
# 1. Copy environment template and set secrets (JWT_SECRET, INTERNAL_API_KEY)
cp .env.example .env

# 2. Build and start PostgreSQL (3 DBs), Redis, Mailpit, pre-rollout migrations, 3 services, and Nginx
docker compose up --build -d

# 3. (Optional) Seed the 5 predefined service categories + demo accounts (Admin, Client, Verified & Pending Providers)
npm ci
npm run seed:core
```

### Option B: Hybrid Local Dev (Infra in Docker, Apps Locally)

```bash
# 1. Start backing infrastructure only
docker compose up -d postgres redis mailpit

# 2. Install dependencies, run all 3 DB migrations, and seed core_db
npm ci
npm run migration:run:core
npm run migration:run:payments
npm run migration:run:notifications
npm run seed:core

# 3. Start each microservice in separate terminals
npx nest start core --watch
npx nest start payments --watch
npx nest start notifications --watch
```

### Key Local Endpoints

| Endpoint | URL | Description |
| :--- | :--- | :--- |
| **API Gateway (Single Entry)** | `http://localhost:8080/v1` | All REST APIs routed through Nginx |
| **Core Swagger UI** | `http://localhost:8080/docs` | Interactive OpenAPI docs for `apps/core` |
| **Payments Swagger UI** | `http://localhost:8080/docs/payments` | Interactive OpenAPI docs for `apps/payments` |
| **Health Checks** | `http://localhost:8080/v1/health` | Readiness probe (Postgres + Redis) |
| **Mailpit Inbox UI** | `http://localhost:8025` | Local email preview for notification alerts |

### Quality & Test Verification Commands

```bash
npm run format:check   # Prettier formatting check
npm run lint:check     # oxlint static analysis
npm run typecheck      # TypeScript strict typecheck (including tests)
npm run build:all      # Build core, payments, and notifications
npm test               # Run Vitest unit test suites
npm run test:e2e       # Run Supertest E2E suites (against isolated test Postgres, Redis & Mailpit)
```
