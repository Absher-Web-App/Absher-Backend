# Frontend Agent Task: Notifications Bell Inbox UI (Client & Provider)

> **Target Repo:** `Absher-Frontend` (root Client/Provider React 19 + Vite + React Query + Zod app)  
> **Backend Status:** Live & verified behind Nginx Gateway at `http://localhost:8080/v1` (Notifications microservice + BullMQ worker).  
> **Goal:** Add a shared **Notifications Bell button + unread badge + dropdown/drawer inbox** in both `ClientLayout` and `ProviderLayout`, backed by `GET /v1/notifications`, `PATCH /v1/notifications/:id/read`, and `POST /v1/notifications/read-all`.

---

## 1. Live Backend Contract (Verified Source of Truth)

All 3 routes are proxied by Nginx under `/v1/notifications` and require `Authorization: Bearer <accessToken>` with role **`client` or `provider`** (`admin` receives `403 Forbidden`).

### 1.1 List My Notifications
- **Endpoint:** `GET /v1/notifications`
- **Query Params (strict validation — `forbidNonWhitelisted: true`, do NOT send extra keys like `pageSize`):**
  - `unreadOnly` — optional boolean string `'true' | 'false'` (default: `false`)
  - `page` — optional integer `>= 1` (default: `1`)
  - `limit` — optional integer `1..50` (default: `20`)
- **Success Response (`200 OK`):**
  ```json
  {
    "data": [
      {
        "id": "b7c42d90-2b3d-4f08-9e94-7a610b61a9e1",
        "type": "offer.created",
        "title": "New offer received",
        "body": "You received a new offer of 75 SAR on your Car Wash request.",
        "postId": "74f505b2-9008-4260-a3c5-5297d7c4ead0",
        "isRead": false,
        "readAt": null,
        "createdAt": "2026-12-02T13:38:10.123Z"
      }
    ],
    "unreadCount": 3,
    "total": 8,
    "page": 1,
    "limit": 20
  }
  ```
- **Known `type` values stored in the bell inbox:**
  - `'offer.created'` (client receives when a provider submits an offer)
  - `'offer.accepted'` (provider receives when their offer is accepted)
  - `'provider.departed'` (client receives when assigned provider departs)
  - `'post.cancelled'` (provider receives when client cancels)
  - `'job.completed'` (provider receives when client completes job)
  - `'provider.verification_updated'` (provider receives when admin approves/rejects ID verification)
  - *(Note: validate `type` gracefully as `z.string().min(1)` or known enum + fallback so future backend event types don't break the inbox.)*

### 1.2 Mark Single Notification as Read
- **Endpoint:** `PATCH /v1/notifications/:id/read`
- **Path Param:** `:id` (UUID)
- **Body:** None
- **Success Response (`200 OK`):** Returns the updated `Notification` object (`isRead: true`, `readAt: "<ISO timestamp>"`). Idempotent if already read.
- **Error Responses:** `400` (invalid UUID), `401`, `403`, `404` (`Notification not found` if ID doesn't exist or belongs to another user).

### 1.3 Mark All Notifications as Read
- **Endpoint:** `POST /v1/notifications/read-all`
- **Body:** None
- **Success Response (`200 OK`):**
  ```json
  {
    "updatedCount": 3
  }
  ```

### Standard Error Envelope
All errors return:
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

## 2. Existing Codebase Integration Points (`Absher-Frontend`)

Follow the exact conventions already established in `Absher-Frontend`:

1. **Create a new shared feature folder:** `src/features/notifications/`
   - `notifications.types.ts` — Zod schemas & TypeScript types for `NotificationItem`, `NotificationsPage`, `NotificationsQueryParams`, and `MarkAllReadResponse`.
   - `notifications.api.ts` — Gateway calls via `authenticatedRequest` (plus dev mock support when `import.meta.env.DEV && appConfig.useMockApi`):
     - `listNotifications(accountId, params, signal)` → `GET /notifications?page=1&limit=20&unreadOnly=false`
     - `markNotificationRead(accountId, notificationId)` → `PATCH /notifications/${encodeURIComponent(notificationId)}/read`
     - `markAllNotificationsRead(accountId)` → `POST /notifications/read-all`
     - Guard account identity (`getSession()` check before and after async calls) so account switches cannot write stale notifications into the new user's cache.
   - `notifications.queries.ts` — React Query hooks:
     - `useNotifications(params)` — polls gently (e.g. `refetchInterval: 30_000` when window is focused, `staleTime: 10_000`) and refetches when the bell dropdown opens.
     - `useMarkNotificationRead()` — mutation that marks one item read and updates/invalidates the user's notifications queries.
     - `useMarkAllNotificationsRead()` — mutation that marks all read (`unreadCount` → `0`) and invalidates notifications queries.
   - `components/NotificationBell.tsx` — Reusable bell button + badge + popover/panel component.
2. **Query Keys & Logout Cache Cleanup (CRITICAL):**
   - Add notification keys to `src/shared/lib/queryKeys.ts`, e.g.:
     ```ts
     const notificationsRoot = ['notifications'] as const
     // ...
     notificationsRoot,
     notifications: (userId: string) => [...notificationsRoot, userId] as const,
     notificationsList: (userId: string, params: QueryParams = {}) =>
       [...notificationsRoot, userId, params] as const,
     ```
   - **Update `src/app/providers/sessionCache.ts`** to ALSO call:
     ```ts
     queryClient.removeQueries({ queryKey: queryKeys.notificationsRoot })
     ```
     whenever the authenticated session logs out or changes accounts/roles! (Without this, a user signing out and another user signing in could briefly see the previous user's cached notifications.)
3. **Mount the Bell in BOTH Layouts:**
   - `src/layouts/ClientLayout.tsx` — Add `<NotificationBell />` inside the client navigation bar.
   - `src/layouts/ProviderLayout.tsx` — Add `<NotificationBell />` inside the provider navigation bar.

---

## 3. UI & UX Requirements

1. **Bell Trigger Button:**
   - Accessible `<button type="button">` with `aria-label` (e.g., `"Notifications (3 unread)"`), `aria-expanded`, and `aria-haspopup="dialog"` (or `"menu"`).
   - Unread badge showing `unreadCount` when `unreadCount > 0` (cap display like `99+` if large; hide badge when `0`).
2. **Dropdown / Popover Panel:**
   - Toggle open/close on click; close on `Escape` key and outside click.
   - Header with:
     - Title (`Notifications`)
     - Filter toggle (`All` / `Unread only` → toggles `unreadOnly`)
     - `"Mark all as read"` button (disabled when `unreadCount === 0` or mutation pending)
   - List states:
     - Loading state
     - Error state with Retry button (never silently pretend an error is an empty list!)
     - Empty state (`No notifications yet` / `No unread notifications`)
     - Notification rows showing: `title`, `body`, relative/formatted `createdAt`, and clear visual indicator for unread (`isRead === false`).
   - Clicking a notification:
     - If `isRead === false`, call `PATCH /v1/notifications/:id/read`.
     - Deep-link navigation based on `user.role`, `notification.type`, and `notification.postId`:
       - **Client:** if `postId` is present → navigate to `/client/posts/${postId}`.
       - **Provider:**
         - If `type === 'provider.verification_updated'` → navigate to `/provider/profile`.
         - If `type === 'offer.accepted'` and `postId` is present → navigate to `/provider/jobs/${postId}`.
         - If `postId` is present (e.g. `post.cancelled`, `job.completed`) → navigate to `/provider/offers` or `/provider/jobs/${postId}` as appropriate.
     - Close the panel after navigating.
   - Pagination (`Load more` or `Previous / Next` page controls when `total > page * limit`).

---

## 4. Verification & Tests Checklist

1. **Unit / DOM tests (`npm test` using `node --test "src/**/*.test.mjs"`):**
   - Validates `GET /v1/notifications?page=1&limit=20&unreadOnly=false` query params (never sends `pageSize`) and parses `{ data, unreadCount, total, page, limit }`.
   - Rejects malformed gateway responses cleanly and preserves errors rather than rendering empty state.
   - Marking one item read calls `PATCH /v1/notifications/:id/read` and decrements/refreshes `unreadCount`.
   - Marking all read calls `POST /v1/notifications/read-all` and clears unread indicators.
   - Switching accounts or signing out clears `queryKeys.notificationsRoot` via `sessionCache.ts`.
   - Renders inside both `ClientLayout` and `ProviderLayout` with proper keyboard (`Escape`) & ARIA attributes.
2. **Typecheck & Build:**
   - `npm run typecheck` passes with 0 errors.
   - `npm run build` succeeds cleanly.
3. **Manual / Live E2E check against `http://localhost:8080/v1`:**
   - Log in as `client@absher.sa` / `AbsherDemo123!` → confirm bell badge shows real unread count from `GET /v1/notifications` (`200 OK`).
   - Open bell dropdown → click one unread notification → confirm `PATCH /v1/notifications/:id/read` (`200 OK`), unread badge decrements, and navigation opens the linked post.
   - Click `"Mark all as read"` → confirm `POST /v1/notifications/read-all` (`200 OK`) and unread count becomes `0`.
   - Log out and log in as `provider.verified@absher.sa` → confirm provider sees their own notifications (no client notifications leaked).
