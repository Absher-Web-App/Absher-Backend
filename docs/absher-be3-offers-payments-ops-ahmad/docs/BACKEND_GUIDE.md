# Absher (أبشر) — Backend Technical Design Document (`BACKEND_GUIDE.md`)

> **Audience:** All 3 Backend Developers (`BE-1`, `BE-2`, `BE-3`).
> **Read Alongside:** Your personal role split file (`BE_1_DASHBOARD.md`, `BE_2_CORE_AUTH_POSTS.md`, or `BE_3_OFFERS_PAYMENTS_OPS.md`) · [`../openapi.yaml`](../openapi.yaml) · [`../API_REFERENCE.md`](../API_REFERENCE.md) · [`PRD.md`](./PRD.md)
> **Standards:** Strictly aligned with `nestjs-universe` engineering rules and the **8-Point Back-End Grading Rubric**.
> **Zero Business Invention Rule:** **NEVER** invent or assume business requirements, service categories, user roles, statuses, fields, pricing/fee policies, or seed data not explicitly stated in [`PRD.md`](./PRD.md) or [`../openapi.yaml`](../openapi.yaml) — if anything is missing or ambiguous, stop and ask the team/product owner.

---

## 1. System Architecture (3 Isolated Microservices + Nginx Gateway)

```mermaid
flowchart TB
    WebApp["Responsive Web Frontend (Client · Provider · Admin)"]
    GW["Nginx API Gateway (:8080) - Routes /v1/* & Blocks /internal/*"]

    subgraph Monorepo["absher-backend/ NestJS Monorepo (libs/common + libs/contracts)"]
        subgraph CoreSvc["Service 1: apps/core (:3001) - 5-Layer One-Way DAG"]
            CoreMods["Users · Categories · Providers · Auth · Posts · Offers · Reviews · Admin · Health"]
        end
        subgraph PaySvc["Service 2: apps/payments (:3002)"]
            PayHTTP["HTTP: /v1/payments/* & /internal/payments/hold + Health"]
            PayWorker["BullMQ Worker: payment-settlements (3 retries + exp backoff + DLQ)"]
        end
        subgraph NotifSvc["Service 3: apps/notifications (:3003)"]
            NotifHTTP["HTTP: /v1/notifications/* & Health"]
            NotifWorker["BullMQ Worker: notifications (3 retries + exp backoff + DLQ)"]
        end
    end

    subgraph Infra["Infrastructure (docker-compose.yml)"]
        CoreDB[("PostgreSQL: core_db (8 Tables)")]
        PayDB[("PostgreSQL: payments_db (1 Table)")]
        NotifDB[("PostgreSQL: notifications_db (1 Table)")]
        Redis[("Redis --appendonly yes (Cache + 2 BullMQ Queues)")]
        Mail["Mailpit (Local) / SMTP (Prod)"]
    end

    WebApp -- "HTTP /v1/*" --> GW
    GW -- "/v1/auth, /users, /providers, /categories, /posts, /offers, /admin, /health*" --> CoreMods
    GW -- "/v1/payments/*" --> PayHTTP
    GW -- "/v1/notifications/*" --> NotifHTTP

    CoreMods --> CoreDB
    CoreMods -- "Sync POST /internal/payments/hold (2s timeout)" --> PayHTTP
    CoreMods -- "Categories Cache + Enqueue Jobs" --> Redis

    PayHTTP --> PayDB
    PayWorker --> PayDB
    NotifHTTP --> NotifDB
    NotifWorker --> NotifDB
    Redis -- "payment-settlements" --> PayWorker
    Redis -- "notifications" --> NotifWorker
    NotifWorker --> Mail
```

### Cross-Service Payment Hold, 2-Tier Cancel & Settlement Sequence

```mermaid
sequenceDiagram
    actor C as Client Web
    participant GW as Nginx Gateway
    participant CORE as apps/core (core_db)
    participant PAY as apps/payments (payments_db)
    participant Q as Redis (BullMQ)
    participant NOTIF as apps/notifications
    actor P as Provider Web

    P->>GW: POST /v1/posts/{id}/offers
    GW->>CORE: Validate open, not expired, not suspended, offeredPrice <= maxPrice; save OFFER
    CORE->>Q: Enqueue notifications (offer.created)
    Q-->>NOTIF: Send email (retries + DLQ)

    C->>GW: POST /v1/posts/{id}/offers/{offerId}/accept
    GW->>CORE: Verify owner, open, not expired, !provider.is_suspended
    CORE->>PAY: Sync POST /internal/payments/hold (x-internal-api-key + Idempotency-Key + 2s timeout)
    PAY-->>CORE: 201 Payment Held (status = held)
    CORE->>CORE: Local tx - Offer accepted, others rejected, Post assigned (assigned_at)
    Note right of CORE: If local tx fails, catch enqueues compensating refund_full!
    CORE->>Q: Enqueue notifications (offer.accepted)
    CORE-->>C: 200 PostResponse WITH counterpartyPhone unlocked

    alt Cancel While Assigned (Before Departure)
        C->>GW: POST /v1/posts/{id}/cancel-and-reopen (reason)
        GW->>CORE: Local tx - Log POST_CANCELLATIONS, Offer cancelled, Post reopened
        CORE->>Q: Enqueue payment-settlements (refund_full, jobId=settle-{offerId})
        CORE->>Q: Enqueue notifications (post.cancelled)
        Q-->>PAY: Settle 100 pct client refund
    else Provider Departs then Client Cancels
        P->>GW: POST /v1/posts/{id}/depart
        GW->>CORE: status = on_the_way, departed_at = NOW(), enqueue provider.departed
        C->>GW: POST /v1/posts/{id}/cancel-and-reopen (reason)
        GW->>CORE: Local tx - Log POST_CANCELLATIONS (on_the_way), Offer cancelled, Post reopened
        CORE->>Q: Enqueue payment-settlements (split_50_50, jobId=settle-{offerId})
        CORE->>Q: Enqueue notifications (post.cancelled)
        Q-->>PAY: Settle 50 pct provider + 50 pct client refund
    else Provider Starts (Cancel Locked 409) then Client Completes
        P->>GW: POST /v1/posts/{id}/start (status = in_progress, started_at = NOW())
        C->>GW: POST /v1/posts/{id}/complete (rating 1-5 + optional privateNote)
        GW->>CORE: Local tx - Post completed, REVIEWS, ADMIN_NOTES, updateStats(avg, count)
        CORE->>Q: Enqueue payment-settlements (release minus PLATFORM_FEE_PERCENT)
        CORE->>Q: Enqueue notifications (job.completed)
        Q-->>PAY: Settle release (provider payout + platform fee)
    end
```

---

## 2. Monorepo Structure & One-Way Module DAG

### Locked Directory Layout (`absher-backend/`)

```text
absher-backend/
├── .env.example                            # All env vars (DATABASE_URLs, REDIS_URL, JWT_SECRET, INTERNAL_API_KEY, PLATFORM_FEE_PERCENT, UPLOAD_DIR)
├── .github/workflows/ci.yml                # lint -> format -> build -> unit -> gated Postgres integration -> deploy
├── Dockerfile                              # Multi-stage Node LTS (USER node, exec CMD ["node", ...])
├── .dockerignore                           # node_modules, dist, coverage, .git, .env*
├── docker-compose.yml                      # nginx, core (+ private uploads_data volume), payments, notifications, postgres (3 DBs), redis (--appendonly yes), mailpit
├── nginx/nginx.conf                        # /v1/payments/* -> :3002, /v1/notifications/* -> :3003, /v1/* -> :3001, blocks /internal/* & NEVER serves /uploads/*
├── nest-cli.json                           # Monorepo mode + @nestjs/swagger CLI plugin
├── libs/
│   ├── common/                             # Shared HTTP, Security, Redis & Observability plumbing (@absher/common)
│   │   ├── configure-app.ts                # /v1 prefix, helmet(), compression(), cookieParser(), CORS (credentials: true), ValidationPipe, HttpErrorFilter, TimingInterceptor, shutdown hooks
│   │   ├── redis.module.ts                 # @Global() RedisModule exporting Symbol('REDIS') (enableOfflineQueue: false + OnApplicationShutdown quit)
│   │   ├── redis-throttler.storage.ts      # Custom ThrottlerStorage on ioredis (NestJS v12 compatible; zero third-party peer conflict)
│   │   ├── http-error.filter.ts            # Unified { error: { code, message, details } } + PG 23505 -> 409
│   │   ├── timing.interceptor.ts           # RxJS finalize() latency + X-Correlation-Id logging
│   │   ├── validation-exception.factory.ts # Field-level 400 error details
│   │   ├── dto/error-response.dto.ts       # Shared Swagger 4xx schema
│   │   └── guards/                         # JwtAuthGuard, RolesGuard, InternalApiKeyGuard, @Public(), @Roles(), @CurrentUser()
│   └── contracts/                          # Pure TypeScript interfaces & BullMQ constants (ZERO runtime DB/Nest deps)
│       ├── queues.ts                       # PAYMENT_SETTLEMENTS_QUEUE, NOTIFICATIONS_QUEUE
│       ├── payment.contracts.ts            # CreatePaymentHoldRequest, PaymentResponse, SettlePaymentJob
│       └── notification.contracts.ts       # NotificationJob
└── apps/
    ├── core/src/                           # Service 1 (:3001) — owns core_db (8 tables)
    │   ├── main.ts · app.module.ts · core.module.ts
    │   ├── config/                         # Joi env validation + registerAs namespaces
    │   ├── database/                       # data-source.ts, seed.ts, migrations/InitCore.ts
    │   ├── health/                         # GET /v1/health/live & /v1/health (@nestjs/terminus)
    │   ├── users/                          # Layer 1 — USERS (+ setSuspension helper)
    │   ├── categories/                     # Layer 1 — SERVICE_CATEGORIES + fail-open Redis cache-aside
    │   ├── providers/                      # Layer 2 — PROVIDER_PROFILES (+ private ID upload & verification helpers)
    │   ├── auth/                           # Layer 2 — Auth routes + Redis-backed @nestjs/throttler
    │   ├── posts/                          # Layer 3 — JOB_POSTS (@Controller('posts'); GET /mine ABOVE /:id!)
    │   ├── offers/                         # Layer 4 — OFFERS, POST_CANCELLATIONS (@Controller() explicit subpaths)
    │   ├── reviews/                        # Layer 4 — REVIEWS, ADMIN_NOTES (@Controller() explicit subpath)
    │   └── admin/                          # Layer 5 — Moderation inbox, suspend & manual ID verification (no own tables)
    ├── payments/src/                       # Service 2 (:3002) — owns payments_db (PAYMENTS)
    │   ├── main.ts · app.module.ts · health/
    │   ├── database/                       # data-source.ts, migrations/InitPayments.ts
    │   ├── entities/payment.entity.ts
    │   ├── payments.controller.ts          # GET /v1/payments/mine, /v1/payments/earnings, POST /internal/payments/hold
    │   ├── payments.service.ts             # Idempotent hold + exact minor-unit integer split/release math
    │   └── settlements.processor.ts        # @Processor(PAYMENT_SETTLEMENTS_QUEUE) WorkerHost
    └── notifications/src/                  # Service 3 (:3003) — owns notifications_db (NOTIFICATIONS)
        ├── main.ts · app.module.ts · health/
        ├── database/                       # data-source.ts, migrations/InitNotifications.ts
        ├── entities/notification.entity.ts
        ├── notifications.controller.ts     # GET /v1/notifications, PATCH /v1/notifications/:id/read, POST /v1/notifications/read-all
        ├── notifications.service.ts        # Idempotent event_id upsert + unreadCount & paginated inbox queries
        ├── notifications.processor.ts      # @Processor(NOTIFICATIONS_QUEUE) WorkerHost (persist bell row + send email)
        └── mailer.service.ts               # Nodemailer (Mailpit locally / SMTP in prod)
```

### Strict 5-Layer One-Way Module DAG (`apps/core`)
Every module may import **only downward** and must export **only its Service** (never raw TypeORM repositories, **zero `forwardRef()`**):
- **Layer 1:** `UsersModule`, `CategoriesModule` *(no feature imports)*
- **Layer 2:** `ProvidersModule` *(imports `UsersModule`)* · `AuthModule` *(imports `UsersModule`, `ProvidersModule`)*
- **Layer 3:** `PostsModule` *(imports `UsersModule`, `CategoriesModule`)*
- **Layer 4:** `OffersModule` *(imports `PostsModule`, `UsersModule`, `ProvidersModule`)* · `ReviewsModule` *(imports `PostsModule`, `ProvidersModule`, `OffersModule`)*
- **Layer 5:** `AdminModule` *(imports `UsersModule`, `ProvidersModule`, `PostsModule`, `OffersModule`, `ReviewsModule`)*

> **Route Collision Rule (`apps/core`):**
> - `ProvidersController` uses `@Controller('providers')` and **MUST declare `@Get('me')`, `@Patch('me')`, and `@Post('me/verification')` ABOVE `@Get(':id')`** so `ParseUUIDPipe` never rejects `"me"` with `400`.
> - `PostsController` uses `@Controller('posts')` and **MUST declare `@Get('mine')` ABOVE `@Get(':id')`** so `ParseUUIDPipe` never rejects `"mine"` with `400`.
> - `OffersController` and `ReviewsController` use `@Controller()` with full subpaths (`posts/:id/cancel`, `posts/:id/offers`, `offers/mine`, `posts/:id/cancel-and-reopen`, `posts/:id/complete`) so `BE-3` never edits `posts.controller.ts`.
> - `apps/payments/src/main.ts` **MUST** call `app.setGlobalPrefix('v1', { exclude: ['internal/payments/hold'] })` so internal calls resolve cleanly at `http://payments:3002/internal/payments/hold`.

---

## 3. Database ERDs & Mandatory PostgreSQL Constraints

> **DB-per-Service Rule:** `core_db`, `payments_db`, and `notifications_db` run as **3 separate PostgreSQL databases** (inside 1 local Docker Postgres container via an init script) with **zero cross-DB FKs** and **zero cross-DB SQL queries**.
> **ORM Rules:** PostgreSQL native types (`uuid`, `text` + `CHECK` instead of rigid PG `ENUM`, `timestamptz`, `numeric(12,2)`), `onDelete: 'RESTRICT'` default, **`synchronize: false` AND `migrationsRun: false`** (run `migration:run` pre-rollout).

### Database 1: `core_db` (Owned by `apps/core` — 8 Tables)

```mermaid
erDiagram
    USERS ||--o| PROVIDER_PROFILES : "has profile"
    SERVICE_CATEGORIES ||--o{ JOB_POSTS : "classifies"
    USERS ||--o{ JOB_POSTS : "creates as client"
    USERS ||--o{ JOB_POSTS : "assigned as provider"
    JOB_POSTS ||--o{ OFFERS : "receives"
    USERS ||--o{ OFFERS : "submits as provider"
    JOB_POSTS ||--o{ POST_CANCELLATIONS : "logs reopen cancels"
    OFFERS ||--o| POST_CANCELLATIONS : "cancelled in"
    USERS ||--o{ POST_CANCELLATIONS : "cancelled by client"
    USERS ||--o{ POST_CANCELLATIONS : "affected provider"
    JOB_POSTS ||--o| REVIEWS : "rated by"
    USERS ||--o{ REVIEWS : "rates"
    USERS ||--o{ REVIEWS : "receives rating"
    JOB_POSTS ||--o| ADMIN_NOTES : "has private note"
    USERS ||--o{ ADMIN_NOTES : "submitted by client"
    USERS ||--o{ ADMIN_NOTES : "about provider"

    USERS {
        uuid id PK
        text full_name
        text email UK "lowercase trimmed"
        text phone UK "counterparty revealed ONLY while active"
        text password_hash "bcrypt cost >= 10, never in DTOs"
        text refresh_token_hash "nullable, indexed, SHA-256 hex"
        timestamptz refresh_token_expires_at "nullable"
        text role "CHECK: client, provider, admin"
        text city
        text avatar_url "nullable"
        boolean is_suspended "default false"
        timestamptz created_at
    }

    PROVIDER_PROFILES {
        uuid id PK
        uuid user_id FK "UNIQUE"
        text bio "nullable"
        text verification_status "CHECK: unverified, pending, verified, rejected"
        text id_document_url "nullable, private storage filename only"
        text verification_rejection_reason "nullable, set when Admin rejects"
        numeric avg_rating "NUMERIC 3,2 default 0"
        int completed_jobs_count "default 0"
        timestamptz updated_at
    }

    SERVICE_CATEGORIES {
        uuid id PK
        text name_ar
        text name_en
        text slug UK
        text icon_name
        boolean is_active "default true"
    }

    JOB_POSTS {
        uuid id PK
        uuid client_id FK "indexed"
        uuid category_id FK "indexed"
        uuid assigned_provider_id FK "nullable, indexed, reset on reopen"
        text description "required, no title column"
        text city
        text area
        text exact_address "nullable, hidden unless active"
        numeric latitude "NUMERIC 9,6 nullable"
        numeric longitude "NUMERIC 9,6 nullable"
        numeric max_price "NUMERIC 12,2 CHECK > 0"
        text timing_type "CHECK: asap, scheduled"
        timestamptz scheduled_at "required if scheduled, null if asap"
        timestamptz expires_at "required if asap, null if scheduled"
        text status "CHECK: open, assigned, on_the_way, in_progress, completed, cancelled"
        timestamptz assigned_at "nullable, reset on reopen"
        timestamptz departed_at "nullable, reset on reopen"
        timestamptz started_at "nullable"
        timestamptz completed_at "nullable"
        timestamptz cancelled_at "nullable"
        timestamptz created_at
    }

    OFFERS {
        uuid id PK
        uuid post_id FK "indexed"
        uuid provider_id FK "indexed"
        numeric offered_price "NUMERIC 12,2 CHECK > 0"
        text note "nullable"
        text status "CHECK: pending, accepted, rejected, cancelled"
        timestamptz created_at
    }

    POST_CANCELLATIONS {
        uuid id PK
        uuid post_id FK "indexed"
        uuid offer_id FK "UNIQUE"
        uuid client_id FK "indexed"
        uuid provider_id FK "indexed"
        text post_status_at_cancel "CHECK: assigned, on_the_way"
        text reason "non-empty"
        text admin_status "CHECK: unread, reviewed, action_taken"
        text admin_action_log "nullable"
        timestamptz created_at
    }

    REVIEWS {
        uuid id PK
        uuid post_id FK "UNIQUE"
        uuid client_id FK "indexed"
        uuid provider_id FK "indexed"
        int rating "CHECK BETWEEN 1 AND 5"
        timestamptz created_at
    }

    ADMIN_NOTES {
        uuid id PK
        uuid post_id FK "UNIQUE"
        uuid client_id FK "indexed"
        uuid provider_id FK "indexed"
        text note_text
        text admin_status "CHECK: unread, reviewed, action_taken"
        text admin_action_log "nullable"
        timestamptz created_at
    }
```

### Database 2: `payments_db` (Owned by `apps/payments` — 1 Table)

```mermaid
erDiagram
    PAYMENTS {
        uuid id PK
        uuid post_id "plain UUID ref, indexed"
        uuid offer_id UK "plain UUID ref, UNIQUE"
        uuid client_id "plain UUID ref, indexed"
        uuid provider_id "plain UUID ref, indexed"
        text idempotency_key UK "unique hold key per offer"
        numeric total_amount "NUMERIC 12,2 CHECK > 0"
        numeric provider_payout_amount "NUMERIC 12,2 default 0"
        numeric client_refund_amount "NUMERIC 12,2 default 0"
        numeric platform_fee_amount "NUMERIC 12,2 default 0"
        text status "CHECK: held, released, refunded_full, split_50_50"
        timestamptz held_at
        timestamptz settled_at "nullable"
    }
```

### Database 3: `notifications_db` (Owned by `apps/notifications` — 1 Table)

```mermaid
erDiagram
    NOTIFICATIONS {
        uuid id PK
        text event_id UK "idempotent key matching BullMQ eventId"
        uuid user_id "plain UUID ref, indexed"
        text type "CHECK: offer.created, offer.accepted, provider.departed, post.cancelled, job.completed, provider.verification_updated"
        text title
        text body
        uuid post_id "nullable plain UUID ref for FE deep-link"
        boolean is_read "default false"
        timestamptz read_at "nullable"
        timestamptz created_at
    }
```

### Mandatory SQL Constraints & Indexes (Put Directly in `InitCore.ts`, `InitPayments.ts` & `InitNotifications.ts`)

**`InitCore.ts` (`core_db`):**
```sql
-- Partial unique concurrency guards (PG 23505 -> 409 Conflict via HttpErrorFilter)
CREATE UNIQUE INDEX uq_one_accepted_offer_per_post
  ON offers (post_id) WHERE status = 'accepted';
CREATE UNIQUE INDEX uq_one_active_offer_per_provider_post
  ON offers (post_id, provider_id) WHERE status IN ('pending', 'accepted');

-- Integrity CHECKs on job_posts
ALTER TABLE job_posts ADD CONSTRAINT chk_job_posts_timing
  CHECK (
    (timing_type = 'asap' AND expires_at IS NOT NULL AND scheduled_at IS NULL)
    OR (timing_type = 'scheduled' AND scheduled_at IS NOT NULL AND expires_at IS NULL)
  );
ALTER TABLE job_posts ADD CONSTRAINT chk_job_posts_pin
  CHECK (
    (latitude IS NULL AND longitude IS NULL)
    OR (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)
  );

-- Partial feed & moderation indexes (with id DESC tie-breaker)
CREATE INDEX idx_job_posts_open_cat_city
  ON job_posts (category_id, city, created_at DESC, id DESC) WHERE status = 'open';
CREATE INDEX idx_job_posts_open_city
  ON job_posts (city, created_at DESC, id DESC) WHERE status = 'open';
CREATE INDEX idx_admin_notes_unread
  ON admin_notes (created_at DESC, id DESC) WHERE admin_status = 'unread';
CREATE INDEX idx_post_cancellations_unread
  ON post_cancellations (created_at DESC, id DESC) WHERE admin_status = 'unread';
CREATE INDEX idx_provider_profiles_verification_pending
  ON provider_profiles (updated_at DESC, id DESC) WHERE verification_status = 'pending';
CREATE INDEX idx_users_refresh_token
  ON users (refresh_token_hash) WHERE refresh_token_hash IS NOT NULL;
```
*(Also index every child FK column: `job_posts(client_id, category_id, assigned_provider_id)`, `offers(post_id, provider_id)`, `post_cancellations(post_id, client_id, provider_id)`, `reviews(client_id, provider_id)`, `admin_notes(client_id, provider_id)`.)*

**`InitPayments.ts` (`payments_db`):**
```sql
ALTER TABLE payments ADD CONSTRAINT chk_payments_conservation
  CHECK (
    total_amount > 0
    AND provider_payout_amount >= 0
    AND client_refund_amount >= 0
    AND platform_fee_amount >= 0
    AND (
      status = 'held'
      OR provider_payout_amount + client_refund_amount + platform_fee_amount = total_amount
    )
  );

CREATE INDEX idx_payments_post_id ON payments (post_id);
CREATE INDEX idx_payments_client_held ON payments (client_id, held_at DESC);
CREATE INDEX idx_payments_provider_held ON payments (provider_id, held_at DESC);
```

**`InitNotifications.ts` (`notifications_db`):**
```sql
CREATE INDEX idx_notifications_user_created
  ON notifications (user_id, created_at DESC, id DESC);
CREATE INDEX idx_notifications_user_unread
  ON notifications (user_id) WHERE is_read = false;
```

---

## 4. Non-Negotiable Engineering Rules (`nestjs-universe`)

### 4.1 Architecture, DI, Config & HTTP Hygiene
1. **No `@Global()` Feature Modules & No `Scope.REQUEST`:** Restrict `@Global()` strictly to core infrastructure (`ConfigModule` and `RedisModule`). Keep default singleton provider scope everywhere; avoid `Scope.REQUEST`.
2. **Pragmatic SOLID (No Speculative Boilerplate):** Use concrete `@Injectable()` services + TypeORM `Repository<T>` directly — never create 1:1 `I*Service` interfaces or generic `BaseRepository<T>`. Use `Symbol` DI tokens + `useFactory` only for genuine interchangeable contracts (`Symbol('REDIS')`, `Symbol('MAILER')`).
3. **Startup Joi Config & Typed `registerAs`:** Validate all env vars at boot via `ConfigModule.forRoot({ isGlobal: true, validationSchema, load: [...] })` and inject typed namespaces via `@Inject(databaseConfig.KEY)` (`ConfigType<typeof databaseConfig>`). **Never read raw `process.env` inside domain services.**
4. **Avoid Manual `@Res()` Mode:** Never inject raw `@Res()` on JSON or `StreamableFile` handlers (it silently disables `TimingInterceptor` and NestJS serialization). When setting custom headers (`Location` on `201 Created`, `Cache-Control: private, no-store` on ID photo streams) or auth cookies (`res.cookie` / `res.clearCookie`), **MUST use `@Res({ passthrough: true })`** (or `@Header(...)`).
5. **Query DTOs Over `DefaultValuePipe` + `ParseIntPipe`:** Under global `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })`, **never** use `@Query('page', new DefaultValuePipe(1), ParseIntPipe)` (`?page=abc` transforms to `NaN`, which `DefaultValuePipe` silently converts to `1` instead of `400`!). Always use class-based Query DTOs (`@IsOptional()`, `@Type(() => Number)`, `@IsInt()`, `@Min(1)`, `@Max(50)`, and property defaults). Use `ParseUUIDPipe` / `ParseEnumPipe` for path params.
6. **Explicit Response DTOs & Mapped Update DTOs:** Never return raw ORM entities — map explicitly with `.toISOString()` on `Date` fields and strip all secret columns recursively. Derive update DTOs via `@nestjs/mapped-types` (`PartialType(OmitType(CreateCategoryDto, ['slug'] as const))`) instead of duplicating validators.

### 4.2 Security & Auth Hygiene
1. **Fail-Closed Global Guards:** Register `JwtAuthGuard` and `RolesGuard` as `APP_GUARD` in `AppModule`. Opt public endpoints out explicitly via `@Public()` (`Reflector.getAllAndOverride([ctx.getHandler(), ctx.getClass()])` — never `reflector.get()`).
2. **Zero Client-Supplied `role` or `actorId`:** `RegisterClientRequest` and `RegisterProviderRequest` omit `role` (and global `ValidationPipe` returns `400` if sent). Always read actor ID from `req.user.sub`.
3. **Password, In-Memory JWT & `HttpOnly` Refresh Cookie:** Normalize `email.trim().toLowerCase()` on write and query bare `email` column (never `WHERE LOWER(email) = ...`). Hash passwords with **`bcrypt` (cost >= 10)**, return identical `401 Invalid email or password` on login failure, issue `15m` JWT `accessToken` in JSON (`{ user, accessToken, expiresIn }`) + CSPRNG opaque refresh token (`randomBytes(32).toString('base64url')`) stored as `SHA-256` hex digest + `refresh_token_expires_at` (`7d`) in `USERS` and delivered **strictly via `HttpOnly` cookie** (`absher_refresh_token`, `httpOnly: true`, `sameSite: 'lax'`, `secure: nodeEnv === 'production'`, `path: '/v1/auth'`, `maxAge: 604_800_000`) using `cookie-parser` + `@Res({ passthrough: true })` (**never** return `refreshToken` in JSON). On `POST /v1/auth/refresh` (no body), read `req.cookies?.absher_refresh_token`; if missing/invalid/expired, **clear any stale DB hash + `res.clearCookie('absher_refresh_token', { path: '/v1/auth', ... })` before throwing `401`**; otherwise rotate the cookie + return `{ accessToken, expiresIn }`. Clear DB hash + cookie on `/v1/auth/logout` (`204`) and clear DB hash on user suspension.
4. **Rate Limiting, CORS & Headers:** Enable `helmet()`, `cookieParser()`, explicit `CORS_ORIGINS` with `credentials: true` (**never** `origin: '*'` with credentials!), and **`APP_GUARD` → `ThrottlerGuard`** backed by a custom **`RedisThrottlerStorage`** (`libs/common/src/redis-throttler.storage.ts`) on your shared `Symbol('REDIS')` `ioredis` client (cleanly NestJS v12 compatible) with tight auth limits (`@Throttle({ default: { limit: 5, ttl: 60_000 } })`, `Retry-After` header, **fail-closed** on `/v1/auth/*` vs. **fail-open** on public reads).
5. **Gateway Header Sanitization, Upload Cap & Internal Auth:** Nginx MUST set `client_max_body_size 6m;` (so `<= 5MB` ID photos aren't rejected by Nginx's `1m` default), strip untrusted client `X-User-*` headers (`proxy_set_header X-User-Id ""; proxy_set_header X-User-Role "";`), generate/forward `X-Correlation-Id`, and block `/internal/*` externally. `InternalApiKeyGuard` MUST check `Boolean(expected) && timingSafeEqual(...)` so an unset `INTERNAL_API_KEY` never matches an empty header.
6. **Privacy & Anti-Oracle `404`:**
   - Never leak `password_hash`, `refresh_token_hash`, `id_document_url`, or `ADMIN_NOTES` outside authorized endpoints.
   - `GET /v1/posts/:id`: when `status === 'open'` (and not expired), readable by owning client or any provider (masking phone/address/pin for non-owners); when not `open`, readable ONLY by `clientId`, `assignedProviderId`, or `admin` — return uniform **`404`** otherwise (never mix `404` vs `403` for non-admins).
   - Unlock `counterpartyPhone`, `exactAddress`, `latitude`, `longitude` ONLY when `status IN ('assigned', 'on_the_way', 'in_progress')`.
7. **Self-Suspend Guard:** `PATCH /v1/admin/users/:id/suspend` MUST reject `targetId === req.user.sub` with **`403 Forbidden`**.
8. **Private National ID Upload & Hard Bidding Gate (`PROVIDER_PROFILES`):**
   - `POST /v1/providers/me/verification` accepts `multipart/form-data` (`file`, max `5MB` → `413` if exceeded). Validate **both** MIME type AND file magic bytes (`FF D8 FF` JPEG, `89 50 4E 47` PNG, `RIFF....WEBP` WebP → `400` otherwise). Never trust original filename — generate a random UUID filename (`<uuid>.<ext>`) stored inside a private Docker volume (`UPLOAD_DIR=/app/uploads/verifications`, **NEVER** mounted statically in Nginx!). Delete the old file when a provider re-uploads.
   - `GET /v1/admin/verifications/:id/document` (`@Roles('admin')` ONLY) resolves `path.basename(filename)` safely inside `UPLOAD_DIR` (preventing path traversal), sets `Cache-Control: private, no-store` via `@Res({ passthrough: true })`, streams via NestJS `StreamableFile`, and never leaks `id_document_url` on public endpoints (`GET /v1/providers/:id`).
   - **Hard Gate in `OffersService.createOffer`:** Check `providerProfile.verificationStatus === 'verified'` AND `!user.isSuspended` — reject unverified, pending, or rejected providers with **`403 Forbidden`**. Also re-check `verificationStatus === 'verified'` in `acceptOffer`.

### 4.3 Transactions, Concurrency, Money Math & Lazy Expiry
1. **TypeORM `numeric(12,2)` Returns `string` in JS (Critical!):** PostgreSQL `numeric` columns hydrate as strings (`"80.00"`). **NEVER compare money with raw strings** (`"100" > "80"` is `false` lexicographically!). Always parse to integer minor units (`Math.round(Number(val) * 100)`) before comparing (`offeredPrice <= post.maxPrice`) or computing splits.
2. **Transaction Propagation & SQL Hygiene:** For every multi-table write (`register/provider`, `cancelOpenPost`, `acceptOffer`, `cancelAndReopenPost`, `completePost`), run inside `dataSource.transaction(async (manager) => ...)` and execute **every** query via `manager.getRepository(...)` (never `this.repo`), passing `manager` into every collaborating helper. Never set `eager: true` on relations; prefer `NOT EXISTS` over `NOT IN` on nullable subqueries; place right-table filters in `LEFT JOIN ... ON` (not `WHERE`).
3. **No DB Writes Inside a Throwing Transaction (ASAP Expiry):** When `createOffer` or `acceptOffer` sees `post.timingType === 'asap' && post.expiresAt <= new Date()`, **immediately throw `409 Conflict`** — never try to update a column and then throw inside the same transaction (it would roll back).
4. **Sync Hold + Nested Timeouts + Jittered Retries + Saga (`acceptOffer`):**
   - Validate **all local preconditions FIRST** (owner, `open`, not expired, offer `pending`, `!provider.isSuspended`, `verificationStatus === 'verified'`) before touching the network.
   - Call `POST http://payments:3002/internal/payments/hold` with `AbortSignal.timeout(2000)`, `x-internal-api-key`, `X-Correlation-Id`, and `Idempotency-Key: hold-${offerId}`. Size retry budget strictly inside Nginx's outer `proxy_read_timeout` (e.g., Nginx `10s` > max `2` attempts × `2000ms` + jittered backoff `200 * 2 ** (attempt - 1) + rand(0..100)` ≈ `4.3s`). Retry transient network/`5xx` only (never `4xx`); map network/5xx → `502` and timeout → `504`.
   - Commit local `core_db` transaction (`offer = accepted`, sibling pending offers `= rejected`, `post = assigned`). If local commit throws, `catch` immediately enqueues `{ offerId, postId, action: 'refund_full' }` onto `payment-settlements` before rethrowing.
5. **Exact Minor-Unit Integer Math (`apps/payments`):**
   - Convert `totalAmount` to integer minor units (`totalMinor = Math.round(Number(totalAmount) * 100)`) before computing splits:
     - **`split_50_50`:** `providerMinor = Math.floor(totalMinor / 2)`, `clientMinor = totalMinor - providerMinor`, `feeMinor = 0`. *(Even odd amounts like `15.01` conserve money exactly: `7.50 + 7.51 + 0 = 15.01`!)*
     - **`release`:** `feeMinor = Math.round(totalMinor * platformFeePercent / 100)`, `providerMinor = totalMinor - feeMinor`, `clientMinor = 0`.
     - **`refund_full`:** `clientMinor = totalMinor`, `providerMinor = 0`, `feeMinor = 0`.
   - Workers must be **idempotent**: execute status check (`status === 'held'`) and settlement update atomically inside one `payments_db` transaction; if already settled, log and return cleanly without throwing.

### 4.4 Performance, Caching & BullMQ
- **Zero N+1 & Bounded Pagination:** Never query inside loops (even `Promise.all(rows.map(...))`). Compute `offersCount` via a single SQL `GROUP BY post_id`; join `USERS` + `PROVIDER_PROFILES` in a single query on `GET /v1/posts/:id/offers`. Use cursor pagination (`take: limit + 1`, cursor predicate matching exact `ORDER BY` + `id DESC` tie-breaker) on feeds (`GET /v1/posts`, `/mine`) and offset pagination (`findAndCount`) on bounded tables. Keep indexed columns bare in `WHERE` clauses and enable TypeORM `maxQueryExecutionTime: 200` + `TimingInterceptor` (RxJS `finalize()`).
- **Global `Symbol('REDIS')` Module & Fail-Open Cache-Aside (`GET /v1/categories`):**
  - Export one shared `ioredis` client from `@Global()` `RedisModule` under `Symbol('REDIS')` with **`enableOfflineQueue: false`** (fast failover during outages) and **`await this.redis.quit()`** in `OnApplicationShutdown` (never use `KEYS *`; use `SCAN`).
  - Wrap `GET /v1/categories` cache reads/writes in fail-open `try/catch` with **random TTL jitter** (`300 + Math.floor(Math.random() * 60)`s) and fire-and-forget writes. On `POST /v1/categories` and `PATCH /v1/categories/:id`, write to Postgres **first**, then `DEL` the cache key.
  - **Show from Cache, Decide from DB:** Never read categories from Redis inside `POST /v1/posts` write validation — always check `core_db` directly.
- **BullMQ Queues (`@nestjs/bullmq` — NEVER legacy `@nestjs/bull`):**
  - Start Redis with `--appendonly yes`. Share exported queue constants from `libs/contracts`.
  - Configure `defaultJobOptions: { attempts: 3, backoff: { type: 'exponential', delay: 1000 }, removeOnFail: false }` (preserve `failed` set as DLQ!) and pass deterministic `jobId` (`settle-${offerId}`, `notify-${eventId}`).
  - **Payloads:** Keep `payment-settlements` strictly **ID-only** (`{ offerId, postId, action }`) so `apps/payments` loads fresh authoritative state from `payments_db`. For `apps/notifications`, pass `recipientUserId` + minimal display fields so the worker persists the in-app bell row idempotently (`ON CONFLICT (event_id) DO NOTHING` in `notifications_db`) and sends the email without querying `core_db`.
  - **Worker Error Handling:** Always catch, log (`job.id`, `job.attemptsMade`), and **re-throw** transient errors; throw `UnrecoverableError` from `bullmq` on poison messages (invalid email or permanently missing record) so they go straight to DLQ without wasting retries; log exhausted jobs in `@OnWorkerEvent('failed')`. If mounting Bull Board (`/admin/queues`), guard it behind Admin auth.

### 4.5 Module Mode Lock & Graceful Shutdown
- **Recommended Default:** **Native ESM (`"type": "module"`, `module: "nodenext"`)** + **Vitest**. Under Native ESM, append `.js` to every relative import, use `import type` for type-only imports, and wrap every TypeORM relation property in `Relation<T>` (`import type { Relation } from 'typeorm'`). *(If the team prefers CommonJS, omit `.js` — decide on Commit #1 before anyone branches.)*
- **Graceful Shutdown Everywhere:** Call **`app.enableShutdownHooks()`** in `main.ts` of **all 3 apps** (`core`, `payments`, `notifications`) so containers drain cleanly on `SIGTERM`.
- **Zero-Downtime Migrations:** Keep `synchronize: false` AND `migrationsRun: false`; follow expand-and-contract for any post-initial schema changes and never panic-run destructive `down` migrations.

---

## 5. Testing, CI/CD & 8-Point Grading Rubric Checklist

- **Vitest 3-Config Split (Native ESM):** `vitest.config.ts` (`**/*.spec.ts`), `vitest.config.int.ts` (`**/*.int-spec.ts`), `vitest.config.e2e.ts` (`**/*.e2e-spec.ts`) with `vite-tsconfig-paths` and `globals: true`.
- **Unit Tests (`*.spec.ts`):** `Test.createTestingModule` + `getRepositoryToken` (mock boundaries only; `vi.clearAllMocks()` in `beforeEach`; never `it.skip` or `.only`):
  - Money conservation & rounding (`split_50_50` on odd amounts like `15.01`, `release` with `PLATFORM_FEE_PERCENT`, `refund_full`).
  - `offeredPrice <= post.maxPrice` (including numeric-string edge cases like `"100" > "80"`!), expired ASAP `409`, hard unverified-provider `403`, cancelled provider re-bid block (`UX-7`).
  - `toPostResponseDto` privacy masking across all 6 `PostStatus` values.
- **Supertest Integration/E2E Tests (`*.e2e-spec.ts`):** Reuse shared `configureApp(app)` against dedicated `core_test` / `payments_test` DBs via runner `env` overrides with `fileParallelism: false`, `TRUNCATE ... RESTART IDENTITY CASCADE` in `beforeEach`, and `app.close()` in `afterAll` (assert exact `error.code`/`error.details` and zero leaked secrets in lists):
  - Concurrent double-accept race (`Promise.all`) → 1 succeeds (`200`), 1 gets `409` (`uq_one_accepted_offer_per_post`).
  - 2-tier cancel (`assigned` → `refund_full`, `on_the_way` → `split_50_50`, `in_progress` → `409`).
  - Admin self-suspend (`403`), non-admin blocked from `/v1/admin/*` including `/document` (`403`), and manual ID approve unlocking bidding (`403` → `201`).
- **CI/CD & Docker:**
  - Multi-stage `node:<lts>-alpine` `Dockerfile`: `COPY package*.json ./` → `npm ci` → `COPY . .` → `npm run build && npm prune --omit=dev` → runtime stage copies **`package.json`**, `node_modules/`, and `dist/` (required for ESM `"type": "module"`!) → `USER node` → exec-form `CMD ["node", "dist/apps/.../main.js"]` (never secrets in `ENV`/`ARG`).
  - Health probes: `/v1/health/live` (process-only, `@Public()`) & `/v1/health` (Postgres + Redis ping, `@Public()`) in **all 3 services** (`apps/core`, `apps/payments`, and `apps/notifications`).
  - `.github/workflows/ci.yml`: triggers on `pull_request` and `push` to **`[main, dev]`**, `concurrency: { cancel-in-progress: true }`, `timeout-minutes: 15`, `actions/setup-node` `cache: npm` (never cache `node_modules`), cheapest-first check-only order (`npm ci` → `format:check` → `lint:check` → `build` → unit tests — **never `--fix` or `continue-on-error: true`**) → `needs: checks` gated Postgres/Redis integration job.

### 5.1 Git Branching Workflow (`absher-backend`)
- **Permanent Branches (Protected — Never Push Directly):**
  - **`main`** — Stable / demo-ready branch ONLY (updated via standard **Merge commit** PR from `dev → main` once tested and CI green).
  - **`dev`** — Daily integration branch (all feature PRs target `dev` via **Squash & Merge** after 1 teammate review + green CI).
- **Short-Lived Feature Branches (Branch Off `dev`, Delete After Merge):**
  - Naming: `feat/be1-<topic>`, `feat/be2-<topic>`, `feat/be3-<topic>`, `fix/be<n>-<topic>`, `chore/be<n>-<topic>`.
  - Before pushing any PR: run `npm run format:check && npm run lint:check && npm run build && npm test`, then `git fetch origin && git merge origin/dev`.
  - If a PR modifies `package.json`, `libs/*`, `app.module.ts`, or `openapi.yaml`, announce immediately in team chat after merge so everyone runs `git pull origin dev && npm ci`.

| # | Rubric Criterion | Verified By |
| :-: | :--- | :--- |
| **1** | API Design | `/v1` prefix, `openapi.yaml` + Swagger `/docs`, `Location` on `201`, `ValidationPipe`, `HttpErrorFilter` |
| **2** | Architecture & Design | 3 isolated microservices + Nginx + 5-layer 1-way DAG + Saga + `Idempotency-Key` + `X-Correlation-Id` |
| **3** | Performance & Scalability | Partial indexes, bounded cursor/offset pagination + `id DESC`, single-query `offersCount`, fail-open Redis cache, `compression()` |
| **4** | Background Processing | Persistent Redis (`--appendonly yes`) + 2 isolated BullMQ queues + 3 retries/exp backoff + `jobId` idempotency + DLQ |
| **5** | Database Engineering | Strict `core_db` + `payments_db` + `notifications_db`, native PG types + `CHECK`s, `synchronize: false` + `migrationsRun: false`, versioned migrations + seeders |
| **6** | Security Engineering | Fail-closed `APP_GUARD`, no client `role`, `bcrypt >= 10`, rotating `HttpOnly; SameSite=Lax` cookie SHA-256 refresh + `204` logout, Redis throttler, `helmet()`, Nginx blocks `/internal/*`, privacy DTOs |
| **7** | Testing & Quality | Unit tests (money math, validation, privacy) + Supertest E2E (concurrency `409`, 2-tier cancel, RBAC) |
| **8** | CI/CD Pipeline | Multi-stage non-root `Dockerfile`, `docker-compose.yml`, Terminus healthchecks, pre-rollout `migration:run`, GitHub Actions CI |
