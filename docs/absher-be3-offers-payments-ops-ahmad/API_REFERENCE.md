# Absher (أبشر) — REST API & Queue Contracts Reference

> **Machine-Readable Spec:** [openapi.yaml](./openapi.yaml) *(OpenAPI 3.0.3 — import directly into Swagger Editor, Postman, Insomnia, or `openapi-typescript`).*
> **Team Docs Pack ([`docs/README.md`](./docs/README.md)):**
> - Shared: [`docs/PRD.md`](./docs/PRD.md) · Backend Guides: [`docs/BACKEND_GUIDE.md`](./docs/BACKEND_GUIDE.md), [`docs/BACKEND_SPLIT.md`](./docs/BACKEND_SPLIT.md) · Frontend Guide: [`docs/FRONTEND_GUIDE.md`](./docs/FRONTEND_GUIDE.md)
> - Playbooks: [`docs/BE_1_DASHBOARD.md`](./docs/BE_1_DASHBOARD.md) · [`docs/FE_1_DASHBOARD.md`](./docs/FE_1_DASHBOARD.md) · [`docs/BE_2_CORE_AUTH_POSTS.md`](./docs/BE_2_CORE_AUTH_POSTS.md) · [`docs/BE_3_OFFERS_PAYMENTS_OPS.md`](./docs/BE_3_OFFERS_PAYMENTS_OPS.md) · [`docs/MAIN_APP_FEATURES.md`](./docs/MAIN_APP_FEATURES.md)
>
> **Backend Ownership Legend (`45/45` Endpoints):**
> - **`BE-1`** — Admin Dashboard ONLY (`admin/` + `categories/` — `12` ops: Overview KPIs, Users list, Posts list, Moderation, Suspend, Manual Provider ID Verification, Categories)
> - **`BE-2`** — Health, Auth, Users, Providers (ID upload), Posts & `apps/notifications` (`22` ops: `19` in `apps/core` + `3` in-app bell inbox ops & BullMQ worker in `apps/notifications`)
> - **`BE-3`** — Offers, Reviews, `apps/payments` & Docker/Nginx/CI (`11` ops + `payment-settlements` BullMQ worker)

---

## 1. Base URLs & Nginx Gateway Routing

Frontend talks to **one single base URL** via Nginx: **`http://localhost:8080/v1`**.

| URL Prefix | Routed To | Notes |
| :--- | :--- | :--- |
| `/v1/auth/*`, `/v1/users/*`, `/v1/providers/*`, `/v1/categories/*`, `/v1/posts/*`, `/v1/offers/*`, `/v1/admin/*`, `/v1/health*` | **`apps/core` (`:3001`)** | Owns `core_db` (8 tables) |
| `/v1/payments/*` | **`apps/payments` (`:3002`)** | Owns `payments_db` (`PAYMENTS`) |
| `/v1/notifications/*` | **`apps/notifications` (`:3003`)** | Owns `notifications_db` (`NOTIFICATIONS`); serves Client/Provider bell inbox + consumes `notifications` BullMQ queue |
| `/internal/*` | **Blocked (`403`/`404` in Nginx)** | Docker internal network only + `x-internal-api-key` |

---

## 2. Global API Conventions

- **Fail-Closed Auth & HttpOnly Refresh Cookie:** Send `Authorization: Bearer <accessToken>` on every route unless marked `Public` below. Access tokens live `15m` and stay in FE memory only. Rotating opaque refresh tokens are set and read strictly via the **`absher_refresh_token`** `HttpOnly; SameSite=Lax; Path=/v1/auth` cookie (`Secure` in production, `Max-Age=604800`) — FE must send `withCredentials: true` / `credentials: 'include'` on `/v1/auth/*` calls and never handles the refresh token in JS.
- **JSON Naming:** All JSON payloads use **`camelCase`** (`maxPrice`, `timingType`, `offersCount`); PostgreSQL columns use `snake_case`.
- **Strict Validation:** Unknown body fields are rejected with `400` (`ValidationPipe` `whitelist: true`, `forbidNonWhitelisted: true`, `transform: true`). Never pass `role`, `clientId`, or `providerId` in request bodies — roles are hardcoded per signup route and actors are read strictly from JWT `sub`. Text fields and text filters that contain a NUL character (`\u0000`) are rejected with `400`; password contents are not affected.
- **Headers & Responses:** `201 Created` resource endpoints (`POST /v1/categories`, `/v1/posts`, `/v1/posts/:id/offers`) return a `Location` header; `X-Correlation-Id` is propagated across internal service calls; async side effects return honest fields (`settlementQueued`, `paymentReleaseQueued`).
- **Unified Error Envelope (`400`, `401`, `403`, `404`, `409`, `429`, `500`, `502`, `504`):**
  ```json
  {
    "error": {
      "code": "CONFLICT",
      "message": "Cannot cancel post once work is in progress",
      "details": []
    }
  }
  ```
- **Counterparty Privacy Rule:** Post owners always see their own data. Counterparty `counterpartyPhone`, `exactAddress`, `latitude`, and `longitude` are returned **only** while `post.status` is `assigned`, `on_the_way`, or `in_progress` — otherwise `null`.

---

## 3. Complete Endpoint Reference

### 3.1 Health (`apps/core`, `apps/payments` & `apps/notifications`)

| Method | Path | `operationId` | BE Owner | Auth | Purpose |
| :--- | :--- | :--- | :---: | :---: | :--- |
| `GET` | `/v1/health/live` | `getHealthLive` | **`BE-2`** *(core/notifications)* / **`BE-3`** *(payments)* | `Public` | Liveness probe (process alive; no DB check). |
| `GET` | `/v1/health` | `getHealthReady` | **`BE-2`** *(core/notifications)* / **`BE-3`** *(payments)* | `Public` | Readiness probe (`@nestjs/terminus` Postgres + Redis ping). |

---

### 3.2 Authentication (`apps/core` — Rate-Limited via `@nestjs/throttler`)

| Method | Path | `operationId` | BE Owner | Auth | Status | Purpose |
| :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| `POST` | `/v1/auth/register/client` | `registerClient` | **`BE-2`** | `Public` | `201` | Register Client (`fullName`, `email`, `phone`, `city`, `password`). Server hardcodes `role = 'client'`, sets `absher_refresh_token` `HttpOnly` cookie, returns `{ user, accessToken, expiresIn }`. |
| `POST` | `/v1/auth/register/provider` | `registerProvider` | **`BE-2`** | `Public` | `201` | Register Provider (+ optional `bio`). Creates `USERS` + `PROVIDER_PROFILES` atomically; hardcodes `role = 'provider'`, sets `absher_refresh_token` `HttpOnly` cookie, returns `{ user, accessToken, expiresIn }`. |
| `POST` | `/v1/auth/login` | `login` | **`BE-2`** | `Public` | `200` | Login (`email`, `password`). Uniform `401 Invalid email or password` on failure; sets `absher_refresh_token` `HttpOnly` cookie and returns `{ user, accessToken, expiresIn }`. |
| `POST` | `/v1/auth/refresh` | `refreshToken` | **`BE-2`** | `Cookie` | `200` | **No JSON body.** Reads `absher_refresh_token` `HttpOnly` cookie, verifies SHA-256 hash & `expiresAt > NOW()`, rotates cookie, and returns `{ accessToken, expiresIn }` (clears stale hash + cookie on `401`). |
| `POST` | `/v1/auth/logout` | `logout` | **`BE-2`** | `JWT` | `204` | Clears stored `refresh_token_hash` + `refresh_token_expires_at` and clears the `absher_refresh_token` cookie (`Max-Age=0`). |

---

### 3.3 Users & Provider Profiles (`apps/core`)

> **Controller Order Reminder:** Declare `GET /v1/providers/me` and `POST /v1/providers/me/verification` **above** `GET /v1/providers/:id` in `providers.controller.ts` so `ParseUUIDPipe` does not reject `"me"`.

| Method | Path | `operationId` | BE Owner | Auth | Status | Purpose |
| :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| `GET` | `/v1/users/me` | `getMe` | **`BE-2`** | `JWT` | `200` | Current user's own account details (strips password & token hashes). |
| `PATCH` | `/v1/users/me` | `updateMe` | **`BE-2`** | `JWT` | `200` | Update own `fullName`, `city`, or `avatarUrl`. |
| `GET` | `/v1/providers/me` | `getMyProviderProfile` | **`BE-2`** | `provider` | `200` | Provider's own profile, `verificationStatus`, `hasIdDocument`, and `verificationRejectionReason`. |
| `PATCH` | `/v1/providers/me` | `updateMyProviderProfile` | **`BE-2`** | `provider` | `200` | Update provider's own `bio`. |
| `POST` | `/v1/providers/me/verification` | `submitProviderVerification` | **`BE-2`** | `provider` | `200` | Upload/re-upload ID photo (`multipart/form-data`, field `file`, JPEG/PNG/WebP `<= 5MB`). Stored privately on backend volume; moves `verificationStatus -> 'pending'` (`409` if already `verified`; `413` if `> 5MB`). |
| `GET` | `/v1/providers/:id` | `getProviderProfile` | **`BE-2`** | `JWT` | `200` | Public provider profile (`bio`, `avgRating`, `completedJobsCount`, `verificationStatus` — no phone, no ID photo, no admin notes). |

---

### 3.4 Service Categories (`apps/core` — Redis Cache-Aside)

| Method | Path | `operationId` | BE Owner | Auth | Status | Purpose |
| :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| `GET` | `/v1/categories` | `listCategories` | **`BE-1`** | `Public` | `200` | List the **5 predefined active service categories** (`غسيل سيارة`, `تسوق`, `توصيل`, `استلام`, `انتظار` — served from fail-open Redis cache). |
| `POST` | `/v1/categories` | `createCategory` | **`BE-1`** | `admin` | `201` | Create category (`nameAr`, `nameEn`, `slug`, `iconName`); invalidates cache (`409` on duplicate slug). |
| `PATCH` | `/v1/categories/:id` | `updateCategory` | **`BE-1`** | `admin` | `200` | Edit category or toggle `isActive`; invalidates cache. |

---

### 3.5 Job Posts (`apps/core`)

> **Controller Order Reminder:** Declare `GET /v1/posts/mine` **above** `GET /v1/posts/:id` in `posts.controller.ts` so `ParseUUIDPipe` does not catch `"mine"`. Note: `POST /v1/posts/:id/cancel` lives inside `BE-3`'s `OffersController` (`@Controller()`) to keep the 1-way module DAG clean.

| Method | Path | `operationId` | BE Owner | Auth | Status | Purpose |
| :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| `POST` | `/v1/posts` | `createPost` | **`BE-2`** | `client` | `201` | Create post (`categoryId`, `description` only — no custom title or extra notes, `city`, `area`, optional `exactAddress` & `latitude`/`longitude`, `maxPrice`, `timingType`, `expiresAt` or `scheduledAt`). |
| `GET` | `/v1/posts` | `listOpenPosts` | **`BE-2`** | `provider` | `200` | Open Posts Feed (`?categoryId&city&timingType&minPrice&maxPrice&sort&limit&cursor`). Automatically excludes expired ASAP posts; omits counterparty phone/address/pin; includes `offersCount`. Blank or whitespace-only `minPrice` and `maxPrice` values are treated as not provided. |
| `GET` | `/v1/posts/mine` | `listMyPosts` | **`BE-2`** | `client` | `200` | Client's own posts (`?status&limit&cursor`). Includes `offersCount` (for *"Waiting"* vs *"Offers Received"*) and `isExpired`. |
| `GET` | `/v1/posts/:id` | `getPostById` | **`BE-2`** | `JWT` | `200` | Post details (open post readable by owner or any provider; non-open readable ONLY by owner, assigned provider, or admin — anti-oracle `404` otherwise; unlocks counterparty phone, `exactAddress`, and map pin ONLY while `assigned`/`on_the_way`/`in_progress`). |
| `POST` | `/v1/posts/:id/cancel` | `cancelOpenPost` | **`BE-3`** | `client` | `200` | Permanently cancel an `open` post (`open -> cancelled`, rejects pending offers). |
| `POST` | `/v1/posts/:id/depart` | `departForPost` | **`BE-2`** | `provider` | `200` | Assigned provider marks *"Left my place"* (`assigned -> on_the_way`, stamps `departedAt`, enables 50% cancel split, queues `provider.departed` notification). |
| `POST` | `/v1/posts/:id/start` | `startPostWork` | **`BE-2`** | `provider` | `200` | Assigned provider marks *"Started working"* (`on_the_way -> in_progress`, stamps `startedAt`, locks client cancel). |

---

### 3.6 Offers & 2-Tier Cancellation (`apps/core` + `apps/payments` + BullMQ)

| Method | Path | `operationId` | BE Owner | Auth | Status | Purpose |
| :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| `POST` | `/v1/posts/:id/offers` | `createOffer` | **`BE-3`** | `provider` | `201` | Submit bid (`offeredPrice <= post.maxPrice`, optional `note`). **Hard gate:** requires `verificationStatus === 'verified'` and not suspended (`403` otherwise); post must be open/not expired (`409` on duplicate active offer). Queues `offer.created` notification. |
| `GET` | `/v1/posts/:id/offers` | `listPostOffers` | **`BE-3`** | `client` | `200` | List offers on client's post (`?sort=offeredPriceAsc\|ratingDesc\|completedJobsDesc\|newest&page&limit`). Includes provider rating & jobs count; no phones yet. |
| `GET` | `/v1/offers/mine` | `listMyOffers` | **`BE-3`** | `provider` | `200` | Provider's offers & active jobs (`?status&page&limit`). Unlocks client phone, `exactAddress`, and map pin ONLY on active accepted jobs. |
| `POST` | `/v1/posts/:id/offers/:offerId/decline` | `declineOffer` | **`BE-3`** | `client` | `200` | Decline one pending offer (`pending -> rejected`) while keeping the post `open`. |
| `POST` | `/v1/posts/:id/offers/:offerId/accept` | `acceptOffer` | **`BE-3`** | `client` | `200` | Accept one offer: re-checks provider not suspended → sync `POST /internal/payments/hold` (`Idempotency-Key: hold-{offerId}`) → local tx assigns post & rejects other offers (compensating `refund_full` on failure) → unlocks two-way phone/pin → queues `offer.accepted` notification. |
| `POST` | `/v1/posts/:id/cancel-and-reopen` | `cancelAndReopenPost` | **`BE-3`** | `client` | `200` | Mandatory `reason` (+ optional `newExpiresAt` for expired ASAP). `assigned` → queues `refund_full` (100%); `on_the_way` → queues `split_50_50` (50/50); `in_progress` → `409 Conflict`. Re-opens post, logs `POST_CANCELLATIONS`, re-hides phones/pin. |

---

### 3.7 Completion, Public Rating & Admin-Only Notes (`apps/core` + BullMQ)

| Method | Path | `operationId` | BE Owner | Auth | Status | Purpose |
| :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| `POST` | `/v1/posts/:id/complete` | `completePost` | **`BE-3`** | `client` | `200` | Allowed from `assigned`, `on_the_way`, or `in_progress`. Saves 1–5 star `REVIEWS`, updates provider `avgRating` & `completedJobsCount`, stores optional `privateNote` strictly in `ADMIN_NOTES`, re-hides phones/pin, and queues `release` (minus `PLATFORM_FEE_PERCENT`) + `job.completed` notification. |

---

### 3.8 Admin Dashboard — Overview, Users, Posts, Moderation & Manual ID Verification (`apps/core`)

| Method | Path | `operationId` | BE Owner | Auth | Status | Purpose |
| :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| `GET` | `/v1/admin/overview` | `getAdminOverview` | **`BE-1`** | `admin` | `200` | Live KPI counts (`totalUsers`, `clientsCount`, `providersCount`, `suspendedProvidersCount`, `openPostsCount`, `activePostsCount`, `completedPostsCount`, `cancelledPostsCount`, `unreadModerationCount`, `pendingVerificationsCount`). |
| `GET` | `/v1/admin/users` | `listAdminUsers` | **`BE-1`** | `admin` | `200` | Paginated Clients & Providers list (`?role=all\|client\|provider&isSuspended&search&page&limit`) with rating, jobs count & `verificationStatus`. |
| `GET` | `/v1/admin/posts` | `listAdminPosts` | **`BE-1`** | `admin` | `200` | Paginated list of all platform service posts (`?status&city&categoryId&page&limit`); click any row to open `GET /v1/posts/:id`. |
| `GET` | `/v1/admin/moderation` | `listModerationItems` | **`BE-1`** | `admin` | `200` | Paginated inbox of `ADMIN_NOTES` & `POST_CANCELLATIONS` (`?type=all\|admin_note\|cancellation&adminStatus&page&limit`). |
| `PATCH` | `/v1/admin/moderation/:type/:id` | `updateModerationStatus` | **`BE-1`** | `admin` | `200` | Update `adminStatus` (`reviewed` \| `action_taken`) and optional `adminActionLog`. |
| `PATCH` | `/v1/admin/users/:id/suspend` | `setUserSuspension` | **`BE-1`** | `admin` | `200` | Toggle `isSuspended` (`403` on self-suspend). Revokes refresh token; blocks new bids/acceptances while allowing already-active jobs to settle cleanly. |
| `GET` | `/v1/admin/verifications` | `listProviderVerifications` | **`BE-1`** | `admin` | `200` | Paginated queue of provider ID verification requests (`?status=pending\|verified\|rejected\|unverified\|all&page&limit`). |
| `GET` | `/v1/admin/verifications/:id/document` | `getProviderVerificationDocument` | **`BE-1`** | `admin` | `200` | Stream provider's private uploaded ID photo (`image/jpeg\|png\|webp`, `Cache-Control: private, no-store`; `{id}` = provider `userId`). FE fetches as authenticated Blob. |
| `PATCH` | `/v1/admin/verifications/:id` | `reviewProviderVerification` | **`BE-1`** | `admin` | `200` | Manually approve (`verified`) or reject (`rejected` with required `reason`). Requires uploaded ID (`409` otherwise); queues `provider.verification_updated` notification. Repeating the same decision for the same document (including the same `reason` when rejecting) returns `200` and does not send another notification. A different decision on an already reviewed document returns `409`. |

---

### 3.9 Payments (`apps/payments`)

| Method | Path | `operationId` | BE Owner | Auth | Status | Purpose |
| :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| `GET` | `/v1/payments/mine` | `listMyPayments` | **`BE-3`** | `client` | `200` | Client's payment hold, refund, and release history (`?page&limit`). `page` must be at most `2147483647`. |
| `GET` | `/v1/payments/earnings` | `getMyEarnings` | **`BE-3`** | `provider` | `200` | Provider's `totalEarned`, `heldPending`, and paginated payout list (`?page&limit`). `page` must be at most `2147483647`. |
| `POST` | `http://payments:3002/internal/payments/hold` | `createInternalPaymentHold` | **`BE-3`** | `Internal API Key` | `201` / `200` | **Blocked by Nginx** (excluded from `/v1` prefix in `apps/payments`). Called synchronously by `apps/core` (`2000ms` timeout, `X-Correlation-Id`, `Idempotency-Key: hold-{offerId}`) to lock `totalAmount` in `payments_db` (`504` on timeout). |

---

### 3.10 In-App Notifications Bell Inbox (`apps/notifications` — `:3003`)

| Method | Path | `operationId` | BE Owner | Auth | Status | Purpose |
| :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| `GET` | `/v1/notifications` | `listMyNotifications` | **`BE-2`** | `client`, `provider` | `200` | Paginated bell inbox (`?unreadOnly&page&limit`), ordered `created_at DESC, id DESC`, returning `{ data, unreadCount, total, page, limit }`. Polled by FE (~15–30s + window focus). |
| `PATCH` | `/v1/notifications/:id/read` | `markNotificationRead` | **`BE-2`** | `client`, `provider` | `200` | Mark one of caller's notifications as read (`isRead = true`, `readAt = NOW()`). Idempotent; anti-oracle `404` if missing or owned by another user. |
| `POST` | `/v1/notifications/read-all` | `markAllNotificationsRead` | **`BE-2`** | `client`, `provider` | `200` | Mark all unread notifications for caller as read; returns `{ updatedCount }`. |

---

## 4. Key Request & Response Examples

### Create ASAP Post (`POST /v1/posts`)
```json
// Request
{
  "categoryId": "11111111-1111-4111-8111-111111111111",
  "description": "Wash my white Camry parked outside Building B before 4 PM.",
  "city": "Riyadh",
  "area": "Al Olaya",
  "exactAddress": "King Fahd Rd, Tower B, Parking Spot 14",
  "latitude": 24.713552,
  "longitude": 46.675296,
  "maxPrice": 80,
  "timingType": "asap",
  "expiresAt": "2026-11-26T20:00:00.000Z"
}
```

### Accept Offer Response (`POST /v1/posts/:id/offers/:offerId/accept`)
```json
{
  "post": {
    "id": "22222222-2222-4222-8222-222222222222",
    "status": "assigned",
    "offersCount": 3,
    "isExpired": false,
    "counterpartyPhone": "+966559876543",
    "assignedProviderId": "33333333-3333-4333-8333-333333333333",
    "assignedAt": "2026-11-26T18:10:00.000Z"
  },
  "acceptedOfferId": "44444444-4444-4444-8444-444444444444",
  "paymentHoldId": "55555555-5555-4555-8555-555555555555",
  "heldAmount": 65
}
```

### 2-Tier Cancel & Re-open (`POST /v1/posts/:id/cancel-and-reopen`)
```json
// Request
{
  "reason": "Changed plans after provider departed"
}

// Response (when post was on_the_way)
{
  "post": {
    "id": "22222222-2222-4222-8222-222222222222",
    "status": "open",
    "counterpartyPhone": null,
    "assignedProviderId": null
  },
  "postStatusAtCancel": "on_the_way",
  "settlementQueued": "split_50_50"
}
```

### Complete Job + Rating + Admin-Only Note (`POST /v1/posts/:id/complete`)
```json
// Request
{
  "rating": 5,
  "privateNote": "Very polite and arrived on time — great provider."
}

// Response
{
  "postId": "22222222-2222-4222-8222-222222222222",
  "status": "completed",
  "rating": 5,
  "paymentReleaseQueued": true,
  "completedAt": "2026-11-26T19:05:00.000Z"
}
```

---

## 5. Async BullMQ Queue Contracts (`libs/contracts`)

All BullMQ queues use **`attempts: 3`**, **`backoff: { type: 'exponential', delay: 1000 }`**, deterministic **`jobId`** for idempotency, catch-log-rethrow in workers, and `@OnWorkerEvent('failed')` DLQ logging.

### Queue 1: `payment-settlements` (`apps/core` → `apps/payments`)
```ts
export const PAYMENT_SETTLEMENTS_QUEUE = 'payment-settlements';

export interface SettlePaymentJob {
  offerId: string;                              // jobId = `settle-${offerId}`
  postId: string;
  action: 'release' | 'refund_full' | 'split_50_50';
}
```

### Queue 2: `notifications` (`apps/core` → `apps/notifications`)
```ts
export const NOTIFICATIONS_QUEUE = 'notifications';

export interface NotificationJob {
  eventId: string;                              // jobId = `notify-${eventId}` & UNIQUE(event_id) in notifications_db
  type:
    | 'offer.created'
    | 'offer.accepted'
    | 'provider.departed'
    | 'post.cancelled'
    | 'job.completed'
    | 'provider.verification_updated';
  recipientUserId: string;                      // owner of the in-app bell inbox row
  recipientEmail: string;
  recipientName: string;
  postId?: string;                              // omitted on provider.verification_updated
  categoryName?: string;                        // omitted on provider.verification_updated
  amount?: number;
  verificationStatus?: 'verified' | 'rejected'; // set on provider.verification_updated
  rejectionReason?: string;                     // set when rejected
}
```
