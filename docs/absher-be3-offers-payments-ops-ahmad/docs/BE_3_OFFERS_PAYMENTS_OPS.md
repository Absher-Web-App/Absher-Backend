# `BE-3` Individual Split & Playbook — Offers, Escrow Payments, Reviews & Infra (`BE_3_OFFERS_PAYMENTS_OPS.md`)

> [!IMPORTANT]
> **AI ASSISTANT ROLE & HARD BOUNDARY CONTRACT — READ FIRST:**
> - **YOUR IDENTITY:** You are **`BE-3`** (Offers, Escrow Payments, Reviews & Docker/CI Backend Developer — Layer 4 of `apps/core` + `apps/payments` + Ops).
> - **YOUR ONLY SCOPE (`11/45` OpenAPI ops + `payment-settlements` BullMQ worker + Docker/Nginx/CI):** You build and edit **ONLY** `docker-compose.yml`, `nginx/nginx.conf`, `Dockerfile`, `.dockerignore`, `.github/workflows/ci.yml`, `apps/payments/`, `apps/core/src/offers/`, and `apps/core/src/reviews/`.
> - **STRICT DO-NOT-TOUCH BOUNDARY (OWNED BY TEAMMATES — NEVER IMPLEMENT OR MODIFY):**
>   - Owned by **`BE-1`** (DO NOT EDIT): `apps/core/src/categories/` and `apps/core/src/admin/`.
>   - Owned by **`BE-2`** (DO NOT EDIT): `libs/common/`, `libs/contracts/` *(coordinate with `BE-2` before changing shared types)*, `apps/core/src/database/migrations/InitCore.ts`, `seed.ts`, `health/` *(in `core`)*, `auth/`, `users/`, `providers/`, `posts/`, and **`apps/notifications/`**. *(Use `@Controller()` with explicit subpaths in `offers.controller.ts` & `reviews.controller.ts` so you NEVER edit `posts.controller.ts`!)*
> - **GIT & CONTRACT RULES:** Never push directly to `main` or `dev`. Always branch off `dev` (`feat/be3-<topic>`, `chore/be3-<topic>`, `fix/be3-<topic>`), run `format:check`, `lint:check`, `build`, and `test`, sync `origin/dev`, and open a PR into **`dev`** (Squash & Merge after 1 review + green CI; delete branch after merge). Never change JSON request/response shapes without updating [`../openapi.yaml`](../openapi.yaml) + [`../API_REFERENCE.md`](../API_REFERENCE.md) first and notifying the team.
> - **ZERO BUSINESS INVENTION RULE (HARD CONSTRAINT):** **NEVER** invent, assume, or add business requirements, service categories, user roles, statuses, fields, pricing/fee policies, seed records, or domain copy that are not explicitly specified in [`PRD.md`](./PRD.md) or [`../openapi.yaml`](../openapi.yaml). If a business detail is missing or ambiguous, **STOP and ask the team/product owner** instead of making it up.
> - **MUST READ ALONGSIDE:** [`PRD.md`](./PRD.md) · [`BACKEND_GUIDE.md`](./BACKEND_GUIDE.md) · [`../openapi.yaml`](../openapi.yaml) · [`../API_REFERENCE.md`](../API_REFERENCE.md) *(you do NOT need `BACKEND_SPLIT.md`)*.

---

## 0. Exact Cross-Developer Interfaces You Call From `BE-2` (Read-Only Reference — Do Not Re-Implement)

Never inject raw `Repository<JobPost>` or `Repository<ProviderProfile>` into `OffersService` or `ReviewsService`! Call these frozen service helpers exported by **`BE-2`** (passing your transaction `manager` inside `dataSource.transaction`):

```ts
// From BE-2: UsersService (apps/core/src/users/users.service.ts)
findById(userId: string): Promise<User | null>; // check isSuspended & fetch recipient email/name

// From BE-2: PostsService (apps/core/src/posts/posts.service.ts)
findById(postId: string, manager?: EntityManager): Promise<JobPost | null>;
markAssigned(manager: EntityManager, postId: string, providerId: string): Promise<JobPost>;
reopen(manager: EntityManager, postId: string, newExpiresAt?: Date): Promise<JobPost>;
complete(manager: EntityManager, postId: string): Promise<JobPost>;
cancelIfOpen(manager: EntityManager, postId: string): Promise<JobPost>;
toPostResponseDto(post: JobPost, viewer: JwtPayload, offersCount: number): PostResponseDto;

// From BE-2: ProvidersService (apps/core/src/providers/providers.service.ts)
findByUserId(userId: string): Promise<ProviderProfile | null>;
findByUserIds(userIds: string[]): Promise<Map<string, ProviderProfile>>; // batch-load for listPostOffers (zero N+1)
updateStats(manager: EntityManager, providerId: string, avgRating: number, completedJobsCount: number): Promise<void>;
isVerified(userId: string): Promise<boolean>; // hard bidding gate in createOffer & acceptOffer
```

---

## 1. Your Exact Owned Scope (`11/45` OpenAPI Ops + `payment-settlements` Worker + Infra)

### Owned Folders, Services & DB Tables
- **Initial Docker, Nginx & CI:** `docker-compose.yml`, `nginx/nginx.conf`, `Dockerfile`, `.dockerignore`, `.github/workflows/ci.yml`.
- **`apps/core/src/` (Layer 4 — `@Controller()` explicit subpaths so `posts.controller.ts` is never touched!):** `offers/`, `reviews/`.
- **Service 2 (`:3002`):** **100% of `apps/payments/`** (`InitPayments.ts`, `PAYMENTS` entity, HTTP endpoints, `:3002` `/v1/health/live` & `/v1/health`, `settlements.processor.ts`).
- **Owned DB Tables:** `OFFERS`, `POST_CANCELLATIONS`, `REVIEWS`, `ADMIN_NOTES` *(in `core_db`)* + `PAYMENTS` *(in `payments_db`)*.

### All 11 Endpoints You Implement

| Group | # | Method & Path | `operationId` | Auth | Status | Key Rules |
| :--- | :-: | :--- | :--- | :---: | :---: | :--- |
| **Offers & 2-Tier Cancel (`7`)**<br>*(`apps/core/src/offers/`)* | **1** | `POST /v1/posts/:id/cancel` | `cancelOpenPost` | `@Roles('client')` | `200` | Single tx: calls `PostsService.cancelIfOpen(manager, postId)` & marks all `pending` offers `rejected`. |
| | **2** | `POST /v1/posts/:id/offers` | `createOffer` | `@Roles('provider')` | `201` | **HARD GATE:** requires `ProvidersService.isVerified(userId) === true` AND `!user.isSuspended` (`403` otherwise). Post must be `open` & not expired (`409` if expired — NEVER write inside a throwing tx!). Compare minor units `0 < offeredMinor <= maxMinor`. Block previously cancelled provider on this post (`UX-7`, `409`). Partial unique index blocks duplicate active bid (`23505 → 409`). Set `Location` via **`@Res({ passthrough: true })`**. Queue `offer.created`. |
| | **3** | `GET /v1/posts/:id/offers` | `listPostOffers` | `@Roles('client')` | `200` | Owning client only (`404` otherwise); class Query DTO (`sort` whitelist `offeredPriceAsc\|ratingDesc\|completedJobsDesc\|newest`, `page`, `limit <= 50`); single SQL join to `USERS` + `PROVIDER_PROFILES`; **NO phones**. |
| | **4** | `GET /v1/offers/mine` | `listMyOffers` | `@Roles('provider')` | `200` | Class Query DTO (`status`, `page`, `limit <= 50`); map nested `post` via `BE-2`'s `PostsService.toPostResponseDto` so client phone/address/pin unlock ONLY on active accepted jobs. |
| | **5** | `POST /v1/posts/:id/offers/:offerId/decline` | `declineOffer` | `@Roles('client')` | `200` | Transitions single offer `pending → rejected`; post stays `open`. |
| | **6** | `POST /v1/posts/:id/offers/:offerId/accept` | `acceptOffer` | `@Roles('client')` | `200` | Validate **all local preconditions FIRST** (owner, `open`, not expired, offer `pending`, `!provider.isSuspended`, `isVerified`) → sync `POST http://payments:3002/internal/payments/hold` (`AbortSignal.timeout(2000)`, `x-internal-api-key`, `X-Correlation-Id`, `Idempotency-Key: hold-${offerId}`, max 2 attempts + jittered backoff on network/`5xx` only → `502`/`504`) → local tx accepts offer, rejects siblings, calls `PostsService.markAssigned(manager, ...)` (**on catch, enqueue compensating `refund_full`!**) → queue `offer.accepted`. |
| | **7** | `POST /v1/posts/:id/cancel-and-reopen` | `cancelAndReopenPost` | `@Roles('client')` | `200` | Mandatory `reason` (+ optional future `newExpiresAt` if ASAP expired). **`assigned`** → `refund_full` (100%); **`on_the_way`** → `split_50_50` (50/50); **`in_progress`** → **`409 Conflict`**. Single tx: inserts `POST_CANCELLATIONS` (`post_status_at_cancel`), marks accepted offer `cancelled`, calls `PostsService.reopen(manager, ...)` (reopens `open`, or marks `cancelled` if expired ASAP without `newExpiresAt`). Queues `payment-settlements` (`jobId: settle-${offerId}`) + `post.cancelled`. |
| **Completion (`1`)**<br>*(`apps/core/src/reviews/`)* | **8** | `POST /v1/posts/:id/complete` | `completePost` | `@Roles('client')` | `200` | Allowed only from `in_progress` (`409 Conflict` from `assigned` or `on_the_way`). Single tx: calls `PostsService.complete(manager, postId)`, inserts `REVIEWS` (`1..5`, `UNIQUE(post_id)` → `409`), computes `AVG`/`COUNT` & calls `ProvidersService.updateStats(manager, ...)`, inserts optional `privateNote` into isolated `ADMIN_NOTES`. Queues `payment-settlements` (`release`, `jobId: settle-${offerId}`) + `job.completed`. |
| **Payments (`3`)**<br>*(`apps/payments/`)* | **9** | `POST http://payments:3002/internal/payments/hold` | `createInternalPaymentHold` | `InternalApiKeyGuard` | `201`/`200` | **Excluded from `/v1` prefix & blocked externally by Nginx!** Idempotent by `Idempotency-Key: hold-${offerId}` (replay returns existing row with `200`; first call inserts `status = 'held'` with `201`). |
| | **10** | `GET /v1/payments/mine` | `listMyPayments` | `@Roles('client')` | `200` | Class Query DTO (`page`, `limit <= 50`); client's own `PAYMENTS` rows (`held_at DESC, id DESC`). |
| | **11** | `GET /v1/payments/earnings` | `getMyEarnings` | `@Roles('provider')` | `200` | Aggregates `totalEarned` (`released` + `split_50_50` `provider_payout_amount`) and `heldPending` (`held` `total_amount`) in SQL + offset-paginated `payouts`. |

### Service Helpers You Export to `BE-1`'s `AdminService` (Single Table Ownership)
Because `BE-3` owns `POST_CANCELLATIONS` (`offers/`) and `ADMIN_NOTES` (`reviews/`), export these 6 read/count/update helpers so `BE-1` never injects raw repositories:
```ts
// OffersService (called by BE-1's AdminService & your own ReviewsService)
findAcceptedOfferByPostId(postId: string, manager?: EntityManager): Promise<Offer | null>;
listCancellationsForAdmin(filter: { adminStatus?: AdminStatus; page: number; limit: number }): Promise<{ items: ModerationItemResponse[]; total: number }>;
updateCancellationModeration(id: string, adminStatus: 'reviewed' | 'action_taken', adminActionLog?: string): Promise<ModerationItemResponse>;
countUnreadCancellations(): Promise<number>;

// ReviewsService (called by BE-1's AdminService)
listAdminNotesForAdmin(filter: { adminStatus?: AdminStatus; page: number; limit: number }): Promise<{ items: ModerationItemResponse[]; total: number }>;
updateAdminNoteModeration(id: string, adminStatus: 'reviewed' | 'action_taken', adminActionLog?: string): Promise<ModerationItemResponse>;
countUnreadAdminNotes(): Promise<number>;
```

---

## 2. Payments BullMQ Worker & Core Infra (`nestjs-universe` Guardrails)

### 2.1 `payment-settlements` Worker (`apps/payments/src/settlements.processor.ts`)
- Use **`@nestjs/bullmq`** (`WorkerHost` + `@Processor(PAYMENT_SETTLEMENTS_QUEUE)` — NEVER legacy `@nestjs/bull`).
- **ID-Only Payload:** Consumes `{ offerId, postId, action }` (`jobId: settle-${offerId}`, `attempts: 3`, `backoff: { type: 'exponential', delay: 1000 }`, **`removeOnFail: false`**).
- **Idempotent Settlement in 1 Transaction (`payments_db`):**
  - Load fresh `PAYMENTS` row by `offerId`. If missing → throw **`UnrecoverableError`** (straight to DLQ!). If `status !== 'held'` → log & return cleanly (already settled).
  - **Exact Minor-Unit Integer Math (Satisfies Conservation `CHECK` Constraint!):**
    - `totalMinor = Math.round(Number(payment.totalAmount) * 100)` *(remember TypeORM `numeric` returns `string`!)*
    - `refund_full`: `clientMinor = totalMinor`, `providerMinor = 0`, `feeMinor = 0`.
    - `split_50_50`: `providerMinor = Math.floor(totalMinor / 2)`, `clientMinor = totalMinor - providerMinor`, `feeMinor = 0`.
    - `release`: `feeMinor = Math.round(totalMinor * platformFeePercent / 100)`, `providerMinor = totalMinor - feeMinor`, `clientMinor = 0`.
- **Error Handling:** Catch, log (`job.id`, `job.attemptsMade`), and **re-throw** transient errors; log exhausted jobs in `@OnWorkerEvent('failed')`.
- **Bootstrap:** `apps/payments/src/main.ts` MUST call `app.setGlobalPrefix('v1', { exclude: ['internal/payments/hold'] })`, include its own `:3002` `/v1/health/live` & `/v1/health`, and call **`app.enableShutdownHooks()`**.

### 2.2 Docker, Nginx & GitHub Actions CI
- **`docker-compose.yml`:** Runs `postgres` (init script creating **3 DBs**: `core_db`, `payments_db`, and **`notifications_db`**), `redis` with **`--appendonly yes`**, `mailpit` (`:1025` SMTP + `:8025` UI), `nginx` (`:8080`), `core` (`:3001`, mounts named private volume **`uploads_data:/app/uploads`**), `payments` (`:3002`), and `notifications` (`:3003`, wired to `NOTIFICATIONS_DATABASE_URL`, `JWT_SECRET`, `REDIS_URL`, Mailpit).
- **`nginx/nginx.conf`:**
  - Routes `/v1/payments/*` → `payments:3002`, **`/v1/notifications/*` → `notifications:3003`**, and `/v1/*` → `core:3001`.
  - Sets **`client_max_body_size 6m;`** so `<= 5MB` Provider ID uploads reach `apps/core` (instead of hitting Nginx's default `1m` cap with raw HTML `413`).
  - Preserves cookies (`Set-Cookie` / `Cookie`) and standard proxy headers (`Host`, `X-Real-IP`, `X-Forwarded-For`, `X-Forwarded-Proto`) so `absher_refresh_token` works seamlessly through `:8080`.
  - **Blocks `/internal/*` (`return 404;`)** and **NEVER serves `/uploads/*`**.
  - **Strips untrusted client identity headers:** `proxy_set_header X-User-Id ""; proxy_set_header X-User-Role ""; proxy_set_header X-User-Email "";` and forwards `X-Correlation-Id`.
  - Sets `proxy_read_timeout 10s;` (strictly larger than `acceptOffer`'s inner `2 × 2000ms + jitter ≈ 4.3s` budget!).
- **Multi-Stage `Dockerfile` (`node:<lts>-alpine`):** `COPY package*.json ./` → `npm ci` → `COPY . .` → `npm run build && npm prune --omit=dev` → runtime stage copies **`package.json`** (mandatory for Node ESM!), `node_modules/`, and `dist/` → `USER node` → exec-form `CMD ["node", "dist/apps/.../main.js"]` (zero secrets in `ENV`/`ARG`).
- **`.github/workflows/ci.yml`:** triggers on `pull_request` & `push` to **`[main, dev]`**, `concurrency: { cancel-in-progress: true }`, `timeout-minutes: 15`, `actions/setup-node` `cache: npm`, cheapest-first check-only (`npm ci` → `format:check` → `lint:check` → `build` → unit tests — never `--fix` or `continue-on-error: true`) → `needs: checks` Postgres/Redis integration job.
- **Note on Enqueueing Notifications:** Always pass `recipientUserId` alongside `recipientEmail` & `recipientName` on every `NotificationJob` (`offer.created`, `offer.accepted`, `post.cancelled`, `job.completed`) so `BE-2`'s `apps/notifications` writes the in-app bell inbox row as well as sending the email.

---

## 3. Required Tests Owned by `BE-3`
- **Unit (`*.spec.ts`):**
  - Minor-unit conservation math on odd amounts (`15.01` → `split_50_50` = `7.50 + 7.51 + 0`; `release` with `PLATFORM_FEE_PERCENT`; `refund_full`).
  - `createOffer`: rejects `offeredPrice > maxPrice` (including numeric-string edge `"100" > "80"`), rejects unverified provider (`403`), rejects suspended provider (`403`), rejects expired ASAP post (`409`), rejects previously cancelled provider (`UX-7`, `409`).
  - `acceptOffer` Saga compensation: when local tx fails after hold succeeds, verifies `refund_full` job is enqueued.
  - Worker `UnrecoverableError` on missing payment row.
- **Supertest E2E (`*.e2e-spec.ts`, `fileParallelism: false`, `TRUNCATE ... RESTART IDENTITY CASCADE`):**
  - Concurrent double-accept race (`Promise.all`) → 1 × `200`, 1 × `409` (`uq_one_accepted_offer_per_post`).
  - Idempotent `/internal/payments/hold` replay with same `Idempotency-Key` returns `200` with identical hold ID (zero duplicate rows).
  - 2-tier cancel (`assigned` → `refund_full`, `on_the_way` → `split_50_50`, `in_progress` → `409`).
  - `completePost` updates provider `avgRating` & `completedJobsCount`, stores `privateNote` only in `ADMIN_NOTES` (invisible to provider), and queues `release`.

---

## 4. `BE-3` Phased Checklist
- **Phase 1 (Infra & Payments — Zero Wait on `BE-2`!):** Land `docker-compose.yml` (+ `uploads_data`), `nginx/nginx.conf`, and start **`apps/payments/`** (`InitPayments.ts`, `PAYMENTS` entity, `/internal/payments/hold`).
- **Phase 2 (Payments Complete):** Finish **`apps/payments/`** (`mine`, `earnings`, `settlements.processor.ts`, `:3002` health).
- **Phase 3 (Offers Core):** Pull latest `dev` (with `BE-2`'s foundation stubs) and branch `feat/be3-offers` to ship **`offers/`** (`cancelOpenPost`, `createOffer` w/ hard verified gate, `listPostOffers`, `listMyOffers`, `declineOffer`) + multi-stage `Dockerfile`.
- **Phase 4 (Escrow Saga & Completion):** Ship **`acceptOffer`** (sync hold + Saga compensation), **`cancelAndReopenPost`** (2-tier rules), **`reviews/completePost`**, and the 6 Admin moderation helpers; test live against your own `apps/payments/` and `BE-2`'s `apps/notifications/`.
- **Phase 5 (Integration, CI & Demo):** Integrate Offers, Active Cancel/Complete & Payments/Earnings with `FE-2`/`FE-3`, land `.github/workflows/ci.yml`, complete unit + E2E concurrency suites, and run full Docker Compose dress rehearsal.
