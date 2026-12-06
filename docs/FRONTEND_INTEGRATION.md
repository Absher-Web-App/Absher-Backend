# Absher (أبشر) Backend — Frontend Integration Guide

This guide gives a frontend developer everything needed to run, understand, and integrate with the Absher Reverse-Marketplace Backend without reading backend source code.

---

## 1. Quick Start (Run the Full Backend Locally)

The backend consists of 3 NestJS microservices (`core`, `payments`, `notifications`), PostgreSQL, Redis, Mailpit, and an **Nginx API Gateway** that exposes everything through **one single URL**.

### Prerequisites
- [Docker Desktop](https://www.docker.com/products/docker-desktop/) (recommended — runs everything automatically)
- Node.js 22+ (only needed if running the seed script from your host)

### Start the Stack
```bash
# 1. Create local env file
cp .env.example .env

# 2. Boot Postgres, Redis, Mailpit, Migrations, Core, Payments, Notifications & Nginx
docker compose up -d --build

# 3. (Optional) Seed 5 service categories + 4 demo accounts
npm install
npm run seed:core
```

### Local URLs

| Service / Tool | URL | Notes |
| --- | --- | --- |
| **API Gateway (Use this in frontend)** | `http://localhost:8080/v1` | Single entry point for all services |
| **Core Swagger UI** | `http://localhost:8080/docs` | Interactive API docs (`core`) |
| **Core OpenAPI JSON** | `http://localhost:8080/docs-json` | Import into Postman or generate TS types |
| **Payments Swagger UI** | `http://localhost:8080/docs/payments` | Interactive API docs (`payments`) |
| **Payments OpenAPI JSON** | `http://localhost:8080/docs/payments-json` | Import into Postman or generate TS types |
| **Mailpit (Local Email Inbox)** | `http://localhost:8025` | View all emails sent by `notifications` |

> **Note:** The `notifications` service does not mount Swagger yet; its 3 endpoints are fully documented in [Section 6.8](#68-notifications-bell-inbox).

### Seeded Demo Accounts (`npm run seed:core`)

All seeded accounts share the default password: **`AbsherDemo123!`**

| Role | Email | Notes |
| --- | --- | --- |
| **Admin** | `admin@absher.sy` | Full access to `/v1/admin/*` and category management |
| **Client** | `client@absher.sy` | Can create posts, accept/decline offers, complete/review jobs |
| **Verified Provider** | `provider.verified@absher.sy` | Verified; can browse open posts, submit offers, depart/start jobs |
| **Pending Provider** | `provider.pending@absher.sy` | Has a sample ID photo uploaded (`pending` verification) for testing admin review |

### Seeded Service Categories

| ID | English | Arabic | Slug | Icon |
| --- | --- | --- | --- | --- |
| `11111111-1111-4111-8111-111111111101` | Car Wash | غسيل سيارة | `car-wash` | `car` |
| `11111111-1111-4111-8111-111111111102` | Shopping | تسوق | `shopping` | `shopping-cart` |
| `11111111-1111-4111-8111-111111111103` | Delivery | توصيل | `delivery` | `package` |
| `11111111-1111-4111-8111-111111111104` | Pickup | استلام | `pickup` | `package-check` |
| `11111111-1111-4111-8111-111111111105` | Waiting | انتظار | `waiting` | `clock` |

---

## 2. Environment, CORS & Gateway Routing

Point your frontend to the single Nginx base URL:

```env
# Vite
VITE_API_BASE_URL=http://localhost:8080/v1

# Next.js
NEXT_PUBLIC_API_BASE_URL=http://localhost:8080/v1
```

Nginx routes automatically behind the scenes:
- `/v1/payments/*` → Payments service
- `/v1/notifications/*` → Notifications service
- `/v1/*` (everything else) → Core service

### Allowed Frontend Origins (CORS)
By default, CORS allows `credentials: true` for:
- `http://localhost:5173` (Vite)
- `http://localhost:3000` (Next.js / React)
- `http://localhost:8080`

If your frontend runs on another port (e.g. `http://localhost:4200` or `5174`), add it to `CORS_ORIGINS` in `.env` and restart Docker Compose.

---

## 3. Authentication, Refresh Cookies & Rate Limits

### How Sessions Work
1. **Register or Login**:
   - **Registration (2-step email OTP):**
     1. Submit `POST /v1/auth/register/client` or `/register/provider` → returns `202 Accepted` `{ email, expiresInSeconds, resendCooldownSeconds }` and emails a 6-digit OTP (no session yet).
     2. Verify via `POST /v1/auth/register/verify` `{ email, code }` (or request a new code via `POST /v1/auth/register/resend` `{ email }` after 60s cooldown) → creates the account and returns `201 Created` `{ accessToken, expiresIn, user }` + refresh cookie.
   - **Login** (`POST /v1/auth/login`):
     - Returns JSON: `{ accessToken, expiresIn, user }` (`expiresIn` is seconds, default `900` = 15 minutes).
     - Also sets an **`HttpOnly` cookie** named `absher_refresh_token` (`SameSite=Lax`, `Path=/v1/auth`, `HttpOnly=true`, `Secure` in production).
2. **Authenticated Requests**:
   - Store `accessToken` in memory (recommended) and send it on every protected request:
     ```http
     Authorization: Bearer <accessToken>
     ```
3. **Refreshing Expired Access Tokens (`401`)**:
   - Call `POST /v1/auth/refresh` with **`credentials: 'include'`** (or `withCredentials: true` in Axios) and an empty body.
   - The browser automatically attaches the `absher_refresh_token` cookie.
   - The backend rotates the cookie and returns `{ accessToken, expiresIn }`.
   - **Important:** Do **not** retry refresh in an infinite loop — deduplicate concurrent `401` refreshes with a single in-flight promise. Auth endpoints use separate, env-configurable rate limits:
     - `POST /v1/auth/refresh`: **60 req / 60s per IP** (plus **5 req / 60s** per replayed stale cookie hash).
     - `POST /v1/auth/login`: **30 req / 60s per IP** for normal traffic, plus **failure-only** abuse limits over a 15-minute window (**5** wrong passwords per IP+email, **15** per IP, **10** per email). Valid logins do not trip credential-abuse limits for other users on the same IP.
     - `POST /v1/auth/register/client` & `provider`: **10 req / 60s per IP**; `POST /v1/auth/register/verify`: **15 req / 60s per IP** (max 5 wrong attempts per OTP); `POST /v1/auth/register/resend`: **5 req / 60s per IP** (plus 60s per-email resend cooldown); `POST /v1/auth/password/forgot` & `verify`: **5 req / 60s per IP**; `POST /v1/auth/password/reset`: **10 req / 60s per IP**; `POST /v1/auth/logout`: unthrottled.
     - On `429 Too Many Requests`, the backend returns both an RFC `Retry-After` header (exposed via CORS `Access-Control-Expose-Headers`) and `error.retryAfterSeconds` in the JSON body.
4. **Logout**:
   - Call `POST /v1/auth/logout` with both `Authorization: Bearer <accessToken>` and `credentials: 'include'`. Returns `204 No Content` and clears the cookie.

---

## 4. Standard Error Format & Strict Validation

Every error from all 3 services follows **one exact JSON shape**:

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "Request payload is invalid",
    "details": [
      { "field": "email", "message": "email must be an email" }
    ]
  }
}
```

### Common HTTP Status Codes
- `400 Bad Request` — Validation failed (`code: "VALIDATION_FAILED"`, field errors in `error.details[]`) or invalid UUID/query param.
- `401 Unauthorized` — Missing/expired access token or invalid credentials. Trigger one refresh attempt, then redirect to login.
- `403 Forbidden` — Authenticated, but wrong role (`client` vs `provider` vs `admin`), suspended account, or unverified provider.
- `404 Not Found` — Resource does not exist or not visible to current user.
- `409 Conflict` — Duplicate resource (`ALREADY_EXISTS`) or invalid state transition (e.g. cancelling an `in_progress` post, or approving a provider without an ID document).
- `429 Too Many Requests` — Rate limit hit (`code: "TOO_MANY_REQUESTS"`). Includes `Retry-After` response header (CORS-exposed) and `error.retryAfterSeconds` in the JSON body so clients can show a cooldown before retrying.

> **Strict DTO Rule (`forbidNonWhitelisted: true`):** Never send extra fields that are not defined in the endpoint's schema (for example, don't send `confirmPassword` or `id` inside a create/update body) — the backend will reject the request with `400 VALIDATION_FAILED`.

---

## 5. Marketplace Lifecycle (Happy Path)

```text
[Client]   POST /v1/posts                              -> status: "open"
[Provider] POST /v1/posts/:id/offers                   -> offer status: "pending"
[Client]   POST /v1/posts/:id/offers/:offerId/accept   -> status: "assigned" (+ escrow hold created)
[Provider] POST /v1/posts/:id/depart                   -> status: "on_the_way"
[Provider] POST /v1/posts/:id/start                    -> status: "in_progress"
[Client]   POST /v1/posts/:id/complete                 -> status: "completed" (+ review & payout queued)
```

### Cancellation Rules (Client)
- While `open`: call `POST /v1/posts/:id/cancel` → permanently `cancelled` (all pending offers rejected).
- While `assigned`: call `POST /v1/posts/:id/cancel-and-reopen` → **100% refund**, post reopens as `open` (or `cancelled` if ASAP post already expired and no `newExpiresAt` is given).
- While `on_the_way`: call `POST /v1/posts/:id/cancel-and-reopen` → **50/50 split** (50% refund to client, 50% to provider), post reopens as `open`.
- While `in_progress`: cancellation is blocked (`409 Conflict`).

---

## 6. Endpoint Reference

> **Pagination Note:**
> - **Posts** (`GET /v1/posts`, `GET /v1/posts/mine`) use **cursor pagination**: `?limit=20&cursor=...` → `{ data, nextCursor }`.
> - **Offers, Payments, Notifications, Admin** use **page pagination**: `?page=1&limit=20` → `{ data, total, page, limit }` (Notifications also returns `unreadCount`).

### 6.1 Auth (`/v1/auth`)

| Method | Path | Auth | Body / Notes | Response |
| --- | --- | --- | --- | --- |
| `POST` | `/v1/auth/register/client` | Public | `{ fullName, email, phone, city, password }` (emails 6-digit OTP; `409` if email/phone taken) | `202` `{ email, expiresInSeconds, resendCooldownSeconds }` |
| `POST` | `/v1/auth/register/provider` | Public | `{ fullName, email, phone, city, password, bio? }` (emails 6-digit OTP; `409` if email/phone taken) | `202` `{ email, expiresInSeconds, resendCooldownSeconds }` |
| `POST` | `/v1/auth/register/verify` | Public | `{ email, code }` (6 digits, 10m TTL, max 5 attempts) | `201` `{ accessToken, expiresIn, user }` + refresh cookie |
| `POST` | `/v1/auth/register/resend` | Public | `{ email }` (60s cooldown, max 5 resends) | `202` `{ email, expiresInSeconds, resendCooldownSeconds }` |
| `POST` | `/v1/auth/login` | Public | `{ email, password }` | `200` `{ accessToken, expiresIn, user }` + refresh cookie |
| `POST` | `/v1/auth/refresh` | Cookie (`absher_refresh_token`) | Empty body; requires `credentials: 'include'` | `200` `{ accessToken, expiresIn }` + rotated cookie |
| `POST` | `/v1/auth/logout` | Bearer + Cookie | Empty body | `204 No Content` (clears cookie) |
| `POST` | `/v1/auth/password/forgot` | Public | `{ email }` (emails 6-digit OTP; always `204`) | `204 No Content` |
| `POST` | `/v1/auth/password/verify` | Public | `{ email, code }` (6 digits, 10m TTL, max 5 attempts) | `200` `{ resetToken }` |
| `POST` | `/v1/auth/password/reset` | Public | `{ resetToken, password }` (single-use; revokes refresh sessions) | `204 No Content` |

Password rules: `8–72` chars (max 72 UTF-8 bytes). Phone: `8–20` chars.

### 6.2 Users & Providers

| Method | Path | Role | Body / Notes | Response |
| --- | --- | --- | --- | --- |
| `GET` | `/v1/users/me` | Any | Current user profile | `200` `UserResponse` |
| `PATCH` | `/v1/users/me` | Any | `{ fullName?, city?, avatarUrl? }` (`avatarUrl` needs `http://` or `https://`, or `null`) | `200` `UserResponse` |
| `GET` | `/v1/providers/me` | `provider` | Own profile + `hasIdDocument`, `verificationStatus`, `verificationRejectionReason` | `200` `MyProviderProfileResponse` |
| `PATCH` | `/v1/providers/me` | `provider` | `{ bio? }` (max 500 chars or `null`) | `200` `MyProviderProfileResponse` |
| `POST` | `/v1/providers/me/verification` | `provider` | `multipart/form-data` with field **`file`** (JPEG/PNG/WebP, max 5 MB) | `200` `MyProviderProfileResponse` |
| `GET` | `/v1/providers/:id` | Any | Public provider profile (`:id` is provider's `userId`) | `200` `ProviderPublicProfileResponse` |

### 6.3 Categories

| Method | Path | Role | Body / Notes | Response |
| --- | --- | --- | --- | --- |
| `GET` | `/v1/categories` | Public | Active categories list | `200` `{ data: Category[] }` |
| `POST` | `/v1/categories` | `admin` | `{ nameAr, nameEn, slug, iconName }` (`slug`: lowercase `a-z0-9-`) | `201` `Category` |
| `PATCH` | `/v1/categories/:id` | `admin` | `{ nameAr?, nameEn?, iconName?, isActive? }` | `200` `Category` |

### 6.4 Posts

| Method | Path | Role | Query / Body | Response |
| --- | --- | --- | --- | --- |
| `POST` | `/v1/posts` | `client` | `{ categoryId, description (10–1000), city, area, maxPrice (>0, <=2 decimals), timingType ("asap"\|"scheduled"), expiresAt (required future ISO8601 when "asap"), scheduledAt (required future ISO8601 when "scheduled"), exactAddress?, latitude?, longitude? }` | `201` `PostResponse` |
| `GET` | `/v1/posts` | `provider` | Query: `categoryId?`, `city?`, `timingType?`, `minPrice?`, `maxPrice?`, `sort?` (`newest`\|`maxPriceDesc`\|`maxPriceAsc`), `limit?` (1–50), `cursor?` | `200` `{ data: PostResponse[], nextCursor }` |
| `GET` | `/v1/posts/mine` | `client` | Query: `status?`, `limit?` (1–50), `cursor?` | `200` `{ data: PostResponse[], nextCursor }` |
| `GET` | `/v1/posts/:id` | Any | Post details (`exactAddress`, `latitude`, `longitude`, `counterpartyPhone` are `null` when hidden by privacy rules) | `200` `PostResponse` |
| `POST` | `/v1/posts/:id/depart` | `provider` | Assigned provider marks `on_the_way` | `200` `PostResponse` |
| `POST` | `/v1/posts/:id/start` | `provider` | Assigned provider marks `in_progress` | `200` `PostResponse` |
| `POST` | `/v1/posts/:id/cancel` | `client` | Permanently cancel an `open` post | `200` `PostResponse` |
| `POST` | `/v1/posts/:id/cancel-and-reopen` | `client` | `{ reason (5–500), newExpiresAt? (ISO8601) }` | `200` `{ post, postStatusAtCancel, settlementQueued }` |

### 6.5 Offers

| Method | Path | Role | Query / Body | Response |
| --- | --- | --- | --- | --- |
| `POST` | `/v1/posts/:id/offers` | `provider` | `{ offeredPrice (>0, <=post.maxPrice, <=2 decimals), note? (max 300) }` | `201` `OfferResponse` |
| `GET` | `/v1/posts/:id/offers` | `client` | Query: `sort?` (`offeredPriceAsc`\|`ratingDesc`\|`completedJobsDesc`\|`newest`), `page?`, `limit?` | `200` `{ data, total, page, limit }` |
| `GET` | `/v1/offers/mine` | `provider` | Query: `status?` (`pending`\|`accepted`\|`rejected`\|`cancelled`), `page?`, `limit?` | `200` `{ data, total, page, limit }` |
| `POST` | `/v1/posts/:id/offers/:offerId/decline` | `client` | Decline one pending offer (post stays `open`) | `200` `OfferResponse` |
| `POST` | `/v1/posts/:id/offers/:offerId/accept` | `client` | Accept offer + place escrow hold | `200` `{ post, acceptedOfferId, paymentHoldId, heldAmount }` |

### 6.6 Completion & Reviews

| Method | Path | Role | Body | Response |
| --- | --- | --- | --- | --- |
| `POST` | `/v1/posts/:id/complete` | `client` | `{ rating (int 1–5), privateNote? (max 1000, admin-only) }` | `200` `{ postId, status: "completed", rating, paymentReleaseQueued, completedAt }` |

### 6.7 Payments (`/v1/payments`)

| Method | Path | Role | Query | Response |
| --- | --- | --- | --- | --- |
| `GET` | `/v1/payments/mine` | `client` | `page?`, `limit?` (1–50) | `200` `{ data: Payment[], total, page, limit }` |
| `GET` | `/v1/payments/earnings` | `provider` | `page?`, `limit?` (1–50) | `200` `{ totalEarned, heldPending, payouts: { data, total, page, limit } }` |

### 6.8 Notifications Bell Inbox (`/v1/notifications`)

Roles allowed: `client`, `provider`.

| Method | Path | Query / Notes | Response |
| --- | --- | --- | --- |
| `GET` | `/v1/notifications` | `unreadOnly?` (`true`\|`false`), `page?` (default 1), `limit?` (1–50, default 20) | `200` `{ data: Notification[], unreadCount, total, page, limit }` |
| `PATCH` | `/v1/notifications/:id/read` | Marks one notification as read | `200` `Notification` |
| `POST` | `/v1/notifications/read-all` | Marks all notifications as read | `200` `{ updatedCount: number }` |

`Notification` object:
```json
{
  "id": "uuid",
  "type": "offer_received",
  "title": "New offer received",
  "body": "...",
  "postId": "uuid-or-null",
  "isRead": false,
  "readAt": null,
  "createdAt": "2026-12-02T12:00:00.000Z"
}
```

### 6.9 Admin Dashboard (`/v1/admin` — Role: `admin`)

| Method | Path | Query / Body | Response |
| --- | --- | --- | --- |
| `GET` | `/v1/admin/overview` | Platform summary metrics | `200` `AdminOverviewResponse` |
| `GET` | `/v1/admin/categories` | All categories (including inactive) | `200` `AdminCategoriesResponse` |
| `GET` | `/v1/admin/users` | Query: `role?` (`all`\|`client`\|`provider`), `isSuspended?`, `search?`, `page?`, `limit?` | `200` `{ data, total, page, limit }` |
| `PATCH` | `/v1/admin/users/:id/suspend` | `{ isSuspended: boolean, reason? (max 300) }` | `200` `SuspendedUserResponse` |
| `GET` | `/v1/admin/posts` | Query: `status?`, `city?`, `categoryId?`, `page?`, `limit?` | `200` `{ data, total, page, limit }` |
| `GET` | `/v1/admin/verifications` | Query: `status?` (`all`\|`pending`\|`verified`\|`rejected`\|`unverified`, default `pending`), `page?`, `limit?` | `200` `{ data, total, page, limit }` |
| `GET` | `/v1/admin/verifications/:id/document` | Streams private ID image (`image/jpeg`, `image/png`, `image/webp`) | `200` binary image |
| `PATCH` | `/v1/admin/verifications/:id` | `{ status: "verified" \| "rejected", reason? (3–300) }` | `200` `ProviderVerificationItem` |
| `GET` | `/v1/admin/moderation` | Query: `type?` (`all`\|`admin_note`\|`cancellation`), `adminStatus?` (`unread`\|`reviewed`\|`action_taken`), `page?`, `limit?` | `200` `{ data, total, page, limit }` |
| `PATCH` | `/v1/admin/moderation/:type/:id` | `:type` is `admin_note` or `cancellation`; Body: `{ adminStatus: "reviewed"\|"action_taken", adminActionLog? (max 500) }` | `200` `ModerationItem` |

---

## 7. Frontend Gotchas (Read Before Coding)

1. **Uploading Provider ID Verification (`FormData`):**
   ```ts
   const form = new FormData();
   form.append('file', selectedFile); // exact field name MUST be "file"

   // Do NOT set Content-Type manually; let the browser add multipart boundary
   await fetch(`${API_BASE}/providers/me/verification`, {
     method: 'POST',
     headers: { Authorization: `Bearer ${accessToken}` },
     body: form,
   });
   ```
2. **Displaying Private Admin ID Verification Images:**
   Because `GET /v1/admin/verifications/:id/document` requires an `Authorization: Bearer` header, `<img src="/v1/admin/verifications/...">` will fail with `401`. Fetch it as a Blob instead:
   ```ts
   const res = await fetch(`${API_BASE}/admin/verifications/${providerUserId}/document`, {
     headers: { Authorization: `Bearer ${accessToken}` },
   });
   const blobUrl = URL.createObjectURL(await res.blob());
   // Render <img src={blobUrl} /> and call URL.revokeObjectURL(blobUrl) on unmount
   ```
3. **Price Precision:**
   Both `maxPrice` and `offeredPrice` reject numbers with more than **2 decimal places** (e.g. `65.125` → `400`).
4. **Generating TypeScript Types Automatically:**
   Once Docker is running, you can generate full TypeScript types from Swagger in one command:
   ```bash
   npx openapi-typescript http://localhost:8080/docs-json -o src/api/core.types.ts
   npx openapi-typescript http://localhost:8080/docs/payments-json -o src/api/payments.types.ts
   ```

---

## 8. Copy-Paste Starter API Client (TypeScript)

```ts
const API_BASE = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:8080/v1';

let accessToken: string | null = null;
let refreshPromise: Promise<boolean> | null = null;

export function setAccessToken(token: string | null) {
  accessToken = token;
}

async function refreshAccessToken(): Promise<boolean> {
  if (!refreshPromise) {
    refreshPromise = fetch(`${API_BASE}/auth/refresh`, {
      method: 'POST',
      credentials: 'include',
    })
      .then(async (res) => {
        if (!res.ok) {
          accessToken = null;
          return false;
        }
        const data = (await res.json()) as { accessToken: string };
        accessToken = data.accessToken;
        return true;
      })
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
}

export async function apiFetch<T>(
  path: string,
  init: RequestInit = {},
  retryOn401 = true,
): Promise<T> {
  const isFormData = init.body instanceof FormData;
  const headers = new Headers(init.headers);
  if (!isFormData && init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (accessToken) {
    headers.set('Authorization', `Bearer ${accessToken}`);
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers,
    credentials: 'include',
  });

  if (res.status === 401 && retryOn401 && !path.startsWith('/auth/')) {
    const refreshed = await refreshAccessToken();
    if (refreshed) {
      return apiFetch<T>(path, init, false);
    }
  }

  if (res.status === 204) return undefined as T;

  const payload = await res.json().catch(() => null);
  if (!res.ok) {
    throw payload?.error ?? { code: 'HTTP_ERROR', message: res.statusText, details: [] };
  }
  return payload as T;
}
```
