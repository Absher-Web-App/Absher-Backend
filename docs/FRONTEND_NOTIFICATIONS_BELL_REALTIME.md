# Frontend Agent Task: Live WebSocket Notifications Bell (Client & Provider)

> **Target Repo:** `Absher-Frontend` (root Client/Provider React 19 + Vite + React Query + Zod app)  
> **Backend Status:** Live & verified behind Nginx Gateway at `http://localhost:8080` (`REST` under `/v1/notifications/*`, `Socket.IO` under `/socket.io/` → namespace `/realtime`).  
> **Related Docs:** Supersedes polling-only behavior in [FRONTEND_NOTIFICATIONS_BELL_INBOX.md](./FRONTEND_NOTIFICATIONS_BELL_INBOX.md) and shares the **exact same Socket.IO connection** described in [FRONTEND_CHAT_REALTIME.md](./FRONTEND_CHAT_REALTIME.md).  
> **Goal:** Power the `<NotificationBell />` inbox (badge, live list updates, and optional toast) in real time via Socket.IO `notification:new` events while keeping REST `/v1/notifications` for initial hydration, pagination, read mutations, and offline reconnect catch-up.

---

## 1. Architecture & Single-Socket Rule

```
Domain action (offer / job / verification / unread chat message)
  → BullMQ notifications queue
  → apps/notifications persists row in notifications_db (ON CONFLICT DO NOTHING)
  → RealtimeEmitterService (@socket.io/redis-emitter) publishes to Redis Pub/Sub
  → apps/core Socket.IO Gateway (/realtime) pushes `notification:new` to room `user-${userId}`
```

### Key Guarantees & Constraints
1. **One Shared Socket.IO Connection:** Do **not** create a separate Socket.IO client for notifications. Mount a single shared `RealtimeProvider` (see [FRONTEND_CHAT_REALTIME.md](./FRONTEND_CHAT_REALTIME.md#41-shared-realtime-layer-srcfeaturesrealtime)) that connects once to `/realtime` and dispatches both `chat:*` and `notification:new` events into React Query.
2. **At-Most-Once Live Push (No Duplicate Emits on Retry):** The backend inserts with `ON CONFLICT (event_id) DO NOTHING RETURNING *` and emits `notification:new` **only** when a brand-new row is created — never on BullMQ SMTP retries.
3. **Persistence Over Ephemerality:** Redis Pub/Sub does **not** buffer events while a user is offline. Every bell notification is persisted in `notifications_db` *before* emitting, so missed notifications are always recovered via `GET /v1/notifications` on initial load and on socket reconnect.
4. **No OTP Leaks:** `auth.password_reset` and `auth.email_verification` OTP emails are never stored in the bell inbox and never emitted over Socket.IO.
5. **Read Mutations Are REST-Only:** `PATCH /v1/notifications/:id/read` and `POST /v1/notifications/read-all` do **not** emit a Socket.IO event back. Use React Query cache updates on mutation success (and refetch on window focus / reconnect to keep multi-tab read state aligned).

---

## 2. Live WebSocket Event Contract (`notification:new`)

### 2.1 Connection Details
- **Library:** `socket.io-client` (`npm install socket.io-client`)
- **Namespace:** `/realtime`
- **Socket Path:** `/socket.io` (proxied by Nginx `location ^~ /socket.io/` with WebSocket upgrade)
- **Origin Derivation:** Strip `/v1` from `appConfig.apiBaseUrl` (`http://localhost:8080/v1` → `http://localhost:8080`; relative `/v1` → same-origin `""`, requires Vite `/socket.io` WS proxy).
- **Authentication:** Pass JWT via `auth: { token: accessToken }` (never in query string). Server verifies JWT + checks `isSuspended === false` and auto-joins `user-${userId}`. No client room-join emit is required.
- **Token Rotation:** When `accessToken` refreshes (15m TTL), update `socket.auth = { token: newAccessToken }` and reconnect (`socket.disconnect(); socket.connect()`).

### 2.2 Incoming Event: `notification:new`
- **Event Name:** `'notification:new'`
- **Payload Shape (identical to an item from `GET /v1/notifications`):**
  ```json
  {
    "id": "b7c42d90-2b3d-4f08-9e94-7a610b61a9e1",
    "type": "offer.created",
    "title": "New offer received",
    "body": "You received a new offer of 1200 SYP on your Car Wash request.",
    "postId": "74f505b2-9008-4260-a3c5-5297d7c4ead0",
    "isRead": false,
    "readAt": null,
    "createdAt": "2026-12-03T11:38:10.123Z"
  }
  ```

### 2.3 All 7 Bell Notification Types & Deep-Link Map

> Always validate `type` gracefully as `z.string().min(1)` (with known-type switch + safe default fallback) so future backend event types never break the bell inbox.

| `type` | Recipient Role | Also Sends Email? | Suggested Deep-Link Route | Bonus Cache Invalidation on Live Push |
| :--- | :--- | :--- | :--- | :--- |
| `'offer.created'` | `client` | Yes | `/client/posts/${postId}` | `postOffers(userId, postId)` & `clientPost(userId, postId)` |
| `'offer.accepted'` | `provider` | Yes | `/provider/jobs/${postId}` | `providerOffers(userId)` & `providerActiveJobs(userId)` |
| `'provider.departed'` | `client` | Yes | `/client/posts/${postId}` | `clientPost(userId, postId)` & `clientJob(userId, postId)` |
| `'post.cancelled'` | `provider` | Yes | `/provider/offers` (or `/provider/jobs/${postId}`) | `providerActiveJobs(userId)` & `providerOffers(userId)` |
| `'job.completed'` | `provider` | Yes | `/provider/earnings` (or `/provider/jobs/${postId}`) | `providerActiveJobs(userId)` & `providerEarnings(userId)` |
| `'provider.verification_updated'` | `provider` | Yes | `/provider/profile` | Provider profile / auth session refresh |
| `'chat.message_received'` *(new)* | `client` or `provider` | **No** (bell-only: immediate when offline, or after 5s if online and still unread; 300s cooldown per conversation, reset on read) | Client: `/client/posts/${postId}` (or `/client/messages`) · Provider: `/provider/jobs/${postId}` (or `/provider/messages`) | `chatConversations(userId)` |

*(Note: When the recipient is online on another page and doesn't read the message within 5s, `chat.message_received` arrives live over `notification:new`; when offline, it is persisted in `notifications_db` and fetched via `GET /v1/notifications` on reconnect.)*

---

## 3. REST API Contract (Hydration, Pagination & Read Mutations)

All 3 routes require `Authorization: Bearer <accessToken>` with role **`client` or `provider`** (`admin` receives `403 Forbidden`). Strict validation (`forbidNonWhitelisted: true`) applies — do **not** send extra query params like `pageSize`.

| Method & Path | Query / Body | Response (`200 OK`) |
| :--- | :--- | :--- |
| `GET /v1/notifications` | `?unreadOnly=false&page=1&limit=20` (`unreadOnly`: `'true' \| 'false'`, `page >= 1`, `limit 1..50`) | `{ data: NotificationResponse[], unreadCount: number, total: number, page: number, limit: number }` |
| `PATCH /v1/notifications/:id/read` | Path `:id` (UUID), no body | Updated `NotificationResponse` (`isRead: true`, `readAt: <ISO>`). Idempotent. `404` if not found / not owned. |
| `POST /v1/notifications/read-all` | No body | `{ updatedCount: number }` |

Standard error envelope:
```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "Request payload is invalid",
    "details": []
  }
}
```

---

## 4. `Absher-Frontend` Implementation Guide

### 4.1 Feature Files (`src/features/notifications/`)
1. `notifications.types.ts` — Zod schemas (`NotificationItemSchema`, `NotificationsPageSchema`, `MarkAllReadResponseSchema`) accepting `type: z.string().min(1)` (including `'chat.message_received'`).
2. `notifications.api.ts` — Gateway calls via `authenticatedRequest` with `getSession()` account-identity guard before & after async calls (matching existing client/provider APIs).
3. `notifications.queries.ts`:
   - `useNotifications(params)`:
     - Read `isConnected` from `useRealtime()`.
     - **Adaptive polling:** Set `refetchInterval: isConnected ? false : 30_000` (so WebSocket handles real-time delivery with zero polling waste when connected, and 30s polling automatically takes over if WebSocket drops!).
     - Keep `staleTime: 10_000` and refetch when the bell popover opens.
   - `useMarkNotificationRead()` — `PATCH /notifications/:id/read`, optimistically or post-response marks item read and decrements `unreadCount` cleanly (clamped `>= 0`).
   - `useMarkAllNotificationsRead()` — `POST /notifications/read-all`, sets `unreadCount: 0` and marks cached items read.
4. `notifications.realtime.ts` — Helper called by `RealtimeProvider` when `'notification:new'` arrives:
   ```ts
   export function applyLiveNotification(
     queryClient: QueryClient,
     accountId: string,
     rawPayload: unknown,
   ): NotificationItem | null {
     const parsed = NotificationItemSchema.safeParse(rawPayload)
     if (!parsed.success) return null
     const incoming = parsed.data

     // Update all cached notification list queries for this user
     const queries = queryClient.getQueriesData<NotificationsPage>({
       queryKey: queryKeys.notifications(accountId),
     })

     for (const [key, pageData] of queries) {
       if (!pageData) continue
       const alreadyExists = pageData.data.some((item) => item.id === incoming.id)
       if (alreadyExists) continue

       const nextUnreadCount = incoming.isRead
         ? pageData.unreadCount
         : pageData.unreadCount + 1

       // Only prepend to page 1 lists; for page > 1, update counts only
       const nextData =
         pageData.page === 1
           ? [incoming, ...pageData.data].slice(0, pageData.limit)
           : pageData.data

       queryClient.setQueryData<NotificationsPage>(key, {
         ...pageData,
         data: nextData,
         unreadCount: nextUnreadCount,
         total: pageData.total + 1,
       })
     }

     return incoming
   }
   ```
   - Also trigger the bonus domain invalidations from Section 2.3 (e.g., `offer.created` → invalidate `postOffers`, `offer.accepted` → invalidate `providerActiveJobs`, `provider.departed` → invalidate `clientJob`) so the active page updates live alongside the bell!

### 4.2 Reconnect Catch-Up & Logout Safety (CRITICAL)
1. **On Socket Reconnect (`socket.io.on('reconnect', ...)`):**
   - Call `queryClient.invalidateQueries({ queryKey: queryKeys.notificationsRoot })` so any notifications created while disconnected are immediately pulled from `GET /v1/notifications`.
2. **In `src/shared/lib/queryKeys.ts`:**
   ```ts
   const notificationsRoot = ['notifications'] as const
   // inside queryKeys:
   notificationsRoot,
   notifications: (userId: string) => [...notificationsRoot, userId] as const,
   notificationsList: (userId: string, params: QueryParams = {}) =>
     [...notificationsRoot, userId, params] as const,
   ```
3. **In `src/app/providers/sessionCache.ts`:**
   - Synchronously clear notifications cache on logout or account/role switch:
     ```ts
     queryClient.removeQueries({ queryKey: queryKeys.notificationsRoot })
     ```
   - And ensure `RealtimeProvider` disconnects the socket before switching sessions so a late event from User A can never write into User B's cache.

### 4.3 UI & UX Requirements (`components/NotificationBell.tsx`)
Mount `<NotificationBell />` in **both** `src/layouts/ClientLayout.tsx` and `src/layouts/ProviderLayout.tsx`:
- **Bell Button:** Accessible `<button type="button">` with `aria-label` (e.g. `"Notifications (3 unread)"`), `aria-expanded`, `aria-haspopup="dialog"`, and unread badge (`1..99`, `99+`, hidden when `0`).
- **Live Indicator / Subtle Feedback:**
  - When a new `notification:new` arrives while the bell dropdown is closed, animate the badge briefly and optionally display a dismissible toast (`role="status"`, `aria-live="polite"`) that deep-links on click.
  - Suppress the toast for `chat.message_received` if the user already has that chat conversation open in view.
- **Popover / Drawer Panel:**
  - Close on `Escape` and outside click.
  - `All` / `Unread only` filter toggle + `"Mark all as read"` button (disabled when `unreadCount === 0` or pending).
  - Proper loading, error (with Retry button — never fake an empty state on error), and empty states.
  - Clicking an item marks it read (`PATCH /v1/notifications/:id/read` if `!isRead`), navigates using the Section 2.3 deep-link map, and closes the panel.
  - Pagination controls when `total > page * limit`.

---

## 5. Verification & Tests Checklist

1. **Unit & DOM Tests (`npm test`):**
   - `applyLiveNotification` prepends a valid `notification:new` payload to `page === 1`, increments `unreadCount` and `total`, and deduplicates duplicate `id`s without double-incrementing `unreadCount`.
   - Malformed `notification:new` payloads are safely ignored without crashing or corrupting cache.
   - `useNotifications` disables 30s polling while WebSocket is connected and falls back to 30s polling when disconnected.
   - Socket reconnect triggers `invalidateQueries` on `queryKeys.notificationsRoot`.
   - Logout / account switch clears `queryKeys.notificationsRoot` in `sessionCache.ts` and tears down the Socket.IO listener.
   - `chat.message_received` renders cleanly in the inbox and deep-links to the post/chat route.
2. **Typecheck, Lint & Build:**
   - `npm run typecheck`, `npm run lint`, and `npm run build` pass with 0 errors.
3. **Live Two-Browser E2E Check Against `http://localhost:8080`:**
   - Log in as **Client** (`client@absher.sy` / `AbsherDemo123!`) in Window A and **Provider** (`provider.verified@absher.sy` / `AbsherDemo123!`) in Window B.
   - Create a post in Window A → submit an offer in Window B → confirm Window A's Bell badge increments **immediately** (`< 1s`, zero page refresh, zero polling request) with `"New offer received"`.
   - Accept the offer in Window A → confirm Window B's Bell badge increments **immediately** with `"Offer accepted"`.
   - Click the notification in Window B → confirm `PATCH /v1/notifications/:id/read` (`200 OK`), badge decrements, and browser navigates to `/provider/jobs/:postId`.
   - Simulate offline/reconnect (toggle DevTools Network Offline → trigger a notification from the other user → restore Online) → confirm reconnect catch-up fetches the missed notification via `GET /v1/notifications`.
   - Log out of Window A and sign in as another account → confirm zero notifications leak across accounts.
