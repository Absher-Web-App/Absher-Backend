# Absher (أبشر) — Performance Optimization Report

> **Engineering Standard Report** — Documents the performance architecture, bottlenecks prevented, concrete optimizations implemented across the Absher backend monorepo (`apps/core`, `apps/payments`, `apps/notifications`, `libs/common`, `nginx`), and planned production-scale enhancements.

---

## 1. Executive Summary

Absher is a latency-sensitive reverse-marketplace featuring filtered job feeds, concurrent bidding, escrow holds, real-time chat, and asynchronous notifications. Rather than deferring performance until after launch, core optimizations were engineered directly into the database schema, caching layer, background job pipeline, HTTP transport, and real-time infrastructure.

### Implemented Optimizations — At a Glance

| Layer | Optimization Applied | Primary Benefit | Code Location |
| :--- | :--- | :--- | :--- |
| **Database Queries** | Keyset (cursor) pagination with `id` tie-breaker | Constant-time paging (no `OFFSET` scan) | `posts.service.ts`, `chat.service.ts` |
| **Database Queries** | Batched SQL `GROUP BY` aggregations | Eliminates N+1 query loops on feeds & chats | `posts.service.ts`, `chat.service.ts` |
| **Database Schema** | Partial, composite & child-FK B-tree indexes | Fast feed/moderation reads & lock-free guards | `1764200000000-InitCore.ts` + migrations |
| **Database Safety** | Slow-query logging (`maxQueryExecutionTime: 200`) | Surfaces >200ms queries automatically | `core.module.ts`, `payments.module.ts`, `notifications.module.ts` |
| **Caching** | Fail-open Redis cache-aside + Lua revision check | Sub-millisecond category reads, race-free invalidation | `categories.service.ts` |
| **Async Workloads** | 2 isolated BullMQ queues on Redis AOF | Keeps HTTP latency low during settlements & emails | `settlements.processor.ts`, `notifications.processor.ts` |
| **HTTP & Edge** | Gzip `compression()`, explicit DTOs, Nginx tuning | Smaller payloads, faster TTFB, zero buffered WS | `configure-app.ts`, `nginx.conf` |
| **Horizontal Scale** | Redis Socket.IO adapter/emitter + Redis Throttler | Stateless replicas for chat, bell push & rate limits | `redis-io.adapter.ts`, `redis-throttler.storage.ts` |
| **Observability** | `TimingInterceptor` + `X-Correlation-Id` | End-to-end latency tracking per request | `timing.interceptor.ts`, `nginx.conf` |

---

## 2. Database Optimization & Data Access

Database I/O is typically the dominant bottleneck in marketplace backends. Absher addresses this across pagination, query batching, and indexing.

### 2.1 Keyset (Cursor) Pagination Instead of Deep `OFFSET`
Traditional `OFFSET` pagination degrades linearly (`O(N)`) because PostgreSQL must scan and discard skipped rows. Absher implements **base64url keyset cursor pagination** on high-growth feeds and chat histories:

- **Job Posts Feed (`apps/core/src/posts/posts.service.ts`):**
  - Supports a strict sort whitelist (`newest`, `maxPriceAsc`, `maxPriceDesc`) with deterministic `post.id` tie-breakers:
    ```sql
    WHERE (post.created_at < :value OR (post.created_at = :value AND post.id < :id))
    ORDER BY post.created_at DESC, post.id DESC
    LIMIT :limit + 1
    ```
  - Preserves **PostgreSQL microsecond timestamp precision** (`cursor_created` raw projection) so JavaScript `Date` millisecond truncation never drops or duplicates rows.
  - Fetches `limit + 1` rows to compute `nextCursor` without running a separate `COUNT(*)` query.
- **Chat Message History (`apps/core/src/chat/chat.service.ts`):**
  - Uses `(msg.created_at < :cursorCreatedAt OR (msg.created_at = :cursorCreatedAt AND msg.id < :cursorId))`, directly backed by `idx_messages_conversation_cursor`.

### 2.2 Zero N+1 Queries via Single-Query Batching (`GROUP BY`)
Computing per-item counts inside loops creates `1 + N` database round-trips per page. Absher eliminates these with single-query batch aggregation:

- **Post Offer Counts (`apps/core/src/posts/posts.service.ts`):**
  ```sql
  SELECT post_id, COUNT(*)::int AS count
  FROM offers
  WHERE post_id = ANY($1) AND status IN ('pending', 'accepted')
  GROUP BY post_id
  ```
- **Conversation Unread Counts (`apps/core/src/chat/chat.service.ts`):**
  - Aggregates unread message counts across all conversations on the page in a single `GROUP BY m.conversation_id` query.
- **Eager Relational Joins:** Feed queries eagerly join `service_categories` and `assignedProvider` (`innerJoinAndSelect` / `leftJoinAndSelect`) in one round-trip.

### 2.3 Strategic PostgreSQL Indexing
Every service migration creates targeted indexes matched to actual query predicates (`WHERE` + `ORDER BY`):

- **Partial Open-Feed Indexes (`core_db`):**
  - `idx_job_posts_open_cat_city (category_id, city, created_at DESC, id DESC) WHERE status = 'open'`
  - `idx_job_posts_open_city (city, created_at DESC, id DESC) WHERE status = 'open'`
  - Keeps index size small by excluding terminal (`completed`, `cancelled`) and active rows from provider feed scans.
- **Partial Admin & Auth Indexes (`core_db` & `notifications_db`):**
  - `idx_admin_notes_unread` & `idx_post_cancellations_unread` (`WHERE admin_status = 'unread'`)
  - `idx_provider_profiles_verification_pending` (`WHERE verification_status = 'pending'`)
  - `idx_users_refresh_token` (`WHERE refresh_token_hash IS NOT NULL`)
  - `idx_notifications_user_unread` (`WHERE is_read = false`)
- **Lock-Free Concurrency Guards (Partial Unique Indexes):**
  - `uq_one_accepted_offer_per_post` and `uq_one_active_offer_per_provider_post` enforce bidding invariants atomically inside PostgreSQL without distributed locks (`PG 23505` mapped cleanly to `409 Conflict`).
- **Child Foreign-Key Coverage:** PostgreSQL does not auto-index foreign keys; all 15 child FK columns in `core_db` plus history composite indexes in `payments_db` (`client_id, held_at DESC, id DESC` and `provider_id, held_at DESC, id DESC`) are explicitly indexed.
- **Dynamic ASAP Expiry (Zero Cron Overhead):** Expired ASAP posts are filtered inline via `WHERE (expires_at IS NULL OR expires_at > NOW())`, eliminating periodic bulk-update sweep jobs and table-bloat churn.

---

## 3. Caching Strategy (Fail-Open Redis Cache-Aside)

Service categories (`GET /v1/categories`) are read on nearly every landing page load and filter render, yet change rarely (Admin-only writes). `CategoriesService` (`apps/core/src/categories/categories.service.ts`) implements a race-safe Redis cache-aside pattern:

1. **Read Path:** Checks Redis key `categories:active`. On a hit, returns cached JSON immediately with zero PostgreSQL load.
2. **Cache-Stampede Protection (TTL Jitter):** On a miss, populates Redis with a randomized TTL (`300 + Math.floor(Math.random() * 60)` seconds) so keys do not expire simultaneously under load.
3. **Atomic Revision-Guarded Population (Lua Script):**
   - Uses an atomic Redis Lua script (`POPULATE_IF_CURRENT`) that only writes the fetched DB snapshot if `categories:active:revision` has not changed since the read started.
   - Admin mutations commit to PostgreSQL first (DB-first consistency), then execute `INVALIDATE_WITH_REVISION` to rotate the revision token and `DEL` the cached key—preventing stale concurrent reads from poisoning the cache.
4. **Fail-Open Availability:** If Redis is unreachable, cache read/write errors are logged as warnings and requests transparently fall back to PostgreSQL instead of failing.

---

## 4. Asynchronous Processing & Workload Isolation

Slow I/O and non-blocking post-commit work are decoupled from HTTP request threads using **BullMQ** over persistent Redis (`--appendonly yes`):

- **Two Isolated Queues:**
  - `payment-settlements` (`apps/payments` → `SettlementsProcessor`): Handles `release`, `refund_full`, and `split_50_50` escrow settlements asynchronously after core commits.
  - `notifications` (`apps/notifications` → `NotificationsProcessor`): Persists bell inbox rows, pushes live WebSocket events, and renders/dispatches HTML emails via Nodemailer.
- **Retry, Backoff & Memory Hygiene (`apps/core/src/core.module.ts`):**
  - `attempts: 3` with exponential backoff (`1s → 2s → 4s`), deterministic `jobId` idempotency (`settle-<offerId>`, `notify-<eventId>`), `removeOnComplete: 1000` (bounds Redis memory growth), and `removeOnFail: false` (retains DLQ entries for inspection).
- **Role-Separated Redis Topology:** Configuration supports independent `REDIS_CACHE_URL`, `REDIS_QUEUE_URL`, and `REDIS_PUBSUB_URL` env variables so production deployments can split cache (eviction-safe) from BullMQ queues (`noeviction` AOF) with zero code changes.

---

## 5. API, Payload & Edge Transport Optimization

- **Response Compression:** Global `compression()` middleware in `libs/common/src/configure-app.ts` applies Gzip compression across all three services.
- **Explicit Response DTOs & Bounded Queries:** Controllers return dedicated Response DTOs rather than raw ORM entities—trimming payload size and stripping internal fields (`password_hash`, `refresh_token_hash`, conditional PII). Query DTOs enforce strict `limit` bounds via `ValidationPipe`.
- **Streamed File Transfers:** Admin ID document downloads stream directly from disk via NestJS `StreamableFile` (`Cache-Control: private, no-store`) instead of loading/base64-encoding images in memory.
- **Nginx Edge Tuning (`nginx/nginx.conf`):**
  - `worker_processes auto`, `sendfile on`, `keepalive_timeout 65`.
  - `client_max_body_size 6m` caps multipart upload payloads at the edge.
  - Tight upstream HTTP timeouts (`proxy_connect_timeout 3s`, `proxy_send_timeout 10s`, `proxy_read_timeout 10s`) prevent slow-client worker exhaustion.
  - Dedicated `/socket.io/` location disables proxy buffering (`proxy_buffering off`) with long-lived WebSocket timeouts (`3600s`).

---

## 6. Real-Time & Horizontal Scalability

- **Multi-Replica WebSockets:** `apps/core` attaches `@socket.io/redis-adapter` (`apps/core/src/chat/redis-io.adapter.ts`), while `apps/notifications` broadcasts bell alerts through `@socket.io/redis-emitter` (`apps/notifications/src/realtime-emitter.service.ts`) over Redis Pub/Sub—allowing `apps/core` to scale horizontally without cross-service HTTP chatter.
- **Distributed Rate Limiting:** `RedisThrottlerStorage` (`libs/common/src/redis-throttler.storage.ts`) centralizes `@nestjs/throttler` counters in Redis (global `120 req/min`, auth routes `5 req/min`, chat message send `30 req/min`) so limits hold consistently across replicas.

---

## 7. Observability & Performance Monitoring

- **Per-Request Latency Logging:** `TimingInterceptor` (`libs/common/src/timing.interceptor.ts`) uses `performance.now()` and RxJS `finalize()` to log `METHOD URL STATUS elapsedMs [correlationId]` for every HTTP request, including errored requests.
- **End-to-End Correlation Tracing:** Nginx preserves or generates `X-Correlation-Id` (`$request_id`), which `TimingInterceptor` echoes in responses and `OffersService` forwards to `apps/payments` during synchronous escrow holds.
- **Slow SQL Alerts:** All three TypeORM connections configure `maxQueryExecutionTime: 200` ms to flag slow queries immediately in service logs.
- **Lightweight Health Probes:** `@nestjs/terminus` separates zero-I/O process liveness (`/v1/health/live`) from dependency readiness (`/v1/health`, pinging PostgreSQL and Redis) so container orchestrators do not overload databases during frequent liveness checks.

---

## 8. Implemented vs. Future Production Enhancements

To keep this report accurate to what is deployed in code versus what is recommended for higher production traffic:

| Area | Status Today (Implemented) | Next Step for High-Scale Production |
| :--- | :--- | :--- |
| **Database Access** | Cursor pagination, `GROUP BY` batching, partial/FK indexes, `200ms` slow-query logs | Explicit `pg` pool sizing + **PgBouncer** transaction pooling and read replicas |
| **Caching** | Fail-open Redis cache-aside on Categories with Lua revision check & TTL jitter | Add short-TTL Redis caching for public provider profiles & admin KPI aggregates |
| **Redis Isolation** | Role-separated env URLs (`CACHE`, `QUEUE`, `PUBSUB`) ready in config | Deploy dedicated Redis instances (`allkeys-lru` for cache, `noeviction` AOF for BullMQ) |
| **Observability** | Structured request timing logs + `X-Correlation-Id` + Terminus probes | Export **OpenTelemetry** traces & **Prometheus** p50/p95/p99 latency histograms |
| **Load Testing** | Unit & Supertest E2E test suites verified in CI | Automated **k6** load-test suite establishing baseline RPS and p99 latency budgets |
| **Media & Gateway** | Local private Docker volume (`uploads_data`) + single-replica Nginx config | Move uploads to private **S3/R2** with signed URLs; enable Nginx sticky sessions or WS-only transport for multi-replica `core` |
