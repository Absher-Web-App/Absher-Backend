# Frontend Agent Task: Real-Time Chat & Live Bell Push (Client, Provider & Admin Read-Only)

> **Target Repo:** `Absher-Frontend` (root Client/Provider React 19 + Vite + React Query + Zod app, plus optional read-only audit viewer in `dashboard/`)  
> **Backend Status:** Live & verified behind Nginx Gateway at `http://localhost:8080` (`REST` under `/v1/conversations/*`, `Socket.IO` under `/socket.io/` → namespace `/realtime`).  
> **Goal:** Integrate **Client ↔ Provider real-time chat** (scoped 1:1 per accepted offer) and upgrade the **Notification Bell** to receive live `notification:new` Socket.IO pushes over the same authenticated connection.

---

## 1. Domain Rules & Lifecycle (Read First)

Understanding these backend invariants avoids almost every UI bug:

1. **1:1 per Accepted Offer (NOT per Post):**
   - A conversation is created automatically on the backend when a client accepts an offer (`POST /v1/offers/:id/accept`). There is **no** `POST /v1/conversations` endpoint.
   - Chat is writable only while `conversation.status === 'active'` **and** the job post is in `'assigned' | 'on_the_way' | 'in_progress'`.
2. **Read-Only After Close:**
   - When the job completes (`POST /v1/posts/:id/complete`) or is cancelled & re-opened (`POST /v1/posts/:id/cancel`), the backend closes the conversation (`status: 'closed'`, `closedReason: 'completed' | 'cancelled'`, `closedAt: <ISO>`).
   - History remains readable (`GET`), and `PATCH /v1/conversations/:id/read` still works, but `POST /v1/conversations/:id/messages` returns **`409 Conflict`** (`"Conversation is closed"`). Disable the composer and show a read-only banner when `status === 'closed'`.
3. **Cancel & Re-Open Isolation:**
   - If a client cancels Provider A and later accepts Provider B on the same post, Provider A's old conversation stays closed & isolated and a brand-new conversation opens for Provider B.
   - `GET /v1/conversations/by-post/:postId` always returns the **caller's most recent** conversation for that post (Client gets Provider B's active thread; Provider A still gets their own closed thread; unrelated users get `404`).
4. **Anti-Oracle Authorization & Privacy:**
   - Non-participants receive a uniform **`404 Conversation not found`** on conversation/message routes (never `403`).
   - `admin` accounts receive **`403 Forbidden`** on `/v1/conversations/*` and must use the dedicated read-only `/v1/admin/*` endpoints.
   - `counterparty` exposes **only** `{ id, fullName, avatarUrl }` — never phone numbers or emails.
5. **Unread Bell Notification Fallback (Offline & Away-From-Chat):**
   - If the recipient has **no active socket** on `/realtime`, the backend enqueues a `chat.message_received` bell notification immediately (with a 300s per-conversation cooldown, no email sent).
   - If the recipient **does** have an active socket (e.g. browsing another page), the backend schedules a 5-second unread check and enqueues `chat.message_received` if the message is still unread (`PATCH /v1/conversations/:id/read` was not called). Reading the conversation clears the per-conversation cooldown.

---

## 2. REST API Contract (Verified Source of Truth)

All Client/Provider chat routes are proxied by Nginx under `/v1/conversations` and require `Authorization: Bearer <accessToken>` with role **`client` or `provider`**.

> **Strict Validation Warning:** The backend runs `ValidationPipe` with `forbidNonWhitelisted: true`. Never send extra query params (like `pageSize`) or extra JSON body fields, or the request will fail with `400 VALIDATION_FAILED`.

### 2.1 List My Conversations
- **Endpoint:** `GET /v1/conversations`
- **Query Params:**
  - `status` — optional `'active' | 'closed'`
  - `page` — optional integer `>= 1` (default: `1`)
  - `limit` — optional integer `1..50` (default: `20`)
- **Success Response (`200 OK`):**
  ```json
  {
    "data": [
      {
        "id": "5a46d26e-d4b8-44d6-9e57-90dae08a2bb4",
        "offerId": "d3c2b1a0-4e5f-4a6b-8c7d-1e2f3a4b5c6d",
        "postId": "74f505b2-9008-4260-a3c5-5297d7c4ead0",
        "clientId": "11111111-1111-4111-8111-111111111111",
        "providerId": "22222222-2222-4222-8222-222222222222",
        "status": "active",
        "closedReason": null,
        "counterparty": {
          "id": "22222222-2222-4222-8222-222222222222",
          "fullName": "Omar Provider",
          "avatarUrl": null
        },
        "post": {
          "id": "74f505b2-9008-4260-a3c5-5297d7c4ead0",
          "status": "assigned",
          "categoryNameAr": "غسيل سيارات",
          "categoryNameEn": "Car Wash"
        },
        "lastMessagePreview": "I am on my way now, ETA 15 mins.",
        "lastActivityAt": "2026-12-03T11:30:12.456Z",
        "unreadCount": 2,
        "clientLastReadAt": "2026-12-03T11:25:00.000Z",
        "providerLastReadAt": "2026-12-03T11:30:12.456Z",
        "createdAt": "2026-12-03T11:20:00.000Z",
        "closedAt": null
      }
    ],
    "total": 1,
    "page": 1,
    "limit": 20
  }
  ```

### 2.2 Get Conversation By Post ID (Primary Entry Point from Post / Active Job Pages)
- **Endpoint:** `GET /v1/conversations/by-post/:postId`
- **Path Param:** `:postId` (UUID)
- **Success Response (`200 OK`):** Returns a single `ConversationSummaryDto` (same shape as an item in `data[]` above).
- **Error Responses:** `400` (invalid UUID), `401`, `403` (`admin`), `404` (`Conversation not found` — normal when the post is still `open` with no accepted offer yet).

### 2.3 Get Single Conversation Details
- **Endpoint:** `GET /v1/conversations/:id`
- **Path Param:** `:id` (UUID)
- **Success Response (`200 OK`):** Returns a single `ConversationSummaryDto`.
- **Error Responses:** `400`, `401`, `403`, `404`.

### 2.4 List Messages (Keyset Cursor Pagination — Newest First)
- **Endpoint:** `GET /v1/conversations/:id/messages`
- **Path Param:** `:id` (UUID)
- **Query Params:**
  - `limit` — optional integer `1..50` (default: `30`)
  - `cursor` — optional opaque string (max length `200`, returned as `nextCursor` from the previous page)
- **Success Response (`200 OK`):**
  ```json
  {
    "data": [
      {
        "id": "9f8e7d6c-5b4a-4321-8765-abcdef123456",
        "conversationId": "5a46d26e-d4b8-44d6-9e57-90dae08a2bb4",
        "senderId": "22222222-2222-4222-8222-222222222222",
        "body": "I am on my way now, ETA 15 mins.",
        "clientMessageId": "f1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c",
        "createdAt": "2026-12-03T11:30:12.456Z"
      }
    ],
    "nextCursor": "MjAyNi0xMi0wM1QxMTozMDoxMi40NTYwMDBafDlmOGU3ZDZjLTViNGEtNDMyMS04NzY1LWFiY2RlZjEyMzQ1Ng",
    "hasMore": true
  }
  ```
- **Ordering Note:** `data` is returned **newest-first** (`createdAt DESC, id DESC`). Reverse it for chronological top-to-bottom rendering, and when loading older history with `cursor: nextCursor`, prepend older items above the existing timeline.

### 2.5 Send a Text Message
- **Endpoint:** `POST /v1/conversations/:id/messages`
- **Rate Limit:** **30 requests / 60 seconds** per user/IP (`429 Too Many Requests` with `Retry-After` if exceeded).
- **Request Body:**
  ```json
  {
    "body": "Please ring the side gate bell when you arrive.",
    "clientMessageId": "f1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c"
  }
  ```
  - `body` — required string, trimmed server-side, length `1..2000`, no NUL (`\0`) bytes.
  - `clientMessageId` — optional UUID. **Strongly recommended:** generate `crypto.randomUUID()` once per send action and reuse it on retry so network retries are 100% idempotent (backend returns the original message without duplicating or re-emitting).
- **Success Response (`201 Created`):** Returns `MessageResponseDto`.
- **Error Responses:**
  - `400 VALIDATION_FAILED` — empty/whitespace body, > 2000 chars, NUL byte, or invalid UUID `clientMessageId`.
  - `401 UNAUTHORIZED` — expired/missing JWT.
  - `403 FORBIDDEN` — `"Account is suspended"` or `"Cannot send messages while counterparty account is suspended"`.
  - `404 NOT_FOUND` — `"Conversation not found"`.
  - `409 CONFLICT` — `"Conversation is closed"`.
  - `429 TOO_MANY_REQUESTS` — rate limit hit.

### 2.6 Mark Conversation as Read
- **Endpoint:** `PATCH /v1/conversations/:id/read`
- **Path Param:** `:id` (UUID)
- **Body:** None
- **Success Response (`200 OK`):**
  ```json
  {
    "conversationId": "5a46d26e-d4b8-44d6-9e57-90dae08a2bb4",
    "readAt": "2026-12-03T11:32:00.123Z"
  }
  ```
- **Side Effect:** Updates `clientLastReadAt` or `providerLastReadAt` and pushes `chat:conversation:read` to the counterparty over Socket.IO.

### 2.7 Admin Read-Only Endpoints (For `dashboard/` App — Role `admin` Only)
- `GET /v1/admin/posts/:id/conversations` → `200 OK`:
  ```json
  {
    "data": [ /* ConversationSummaryDto[] ordered newest first, unreadCount is always 0 */ ]
  }
  ```
- `GET /v1/admin/conversations/:id/messages?limit=30&cursor=...` → `200 OK` (`CursorMessagesDto`, identical to 2.4).

### Standard Error Envelope
All REST errors return:
```json
{
  "error": {
    "code": "CONFLICT",
    "message": "Conversation is closed",
    "details": []
  }
}
```

---

## 3. Socket.IO Real-Time Contract (`/realtime`)

### 3.1 Dependency & Connection Setup
Install `socket.io-client` in `Absher-Frontend`:
```bash
npm install socket.io-client
```

Connect to the **`/realtime`** namespace through Nginx (`/socket.io/`):
```ts
import { io, type Socket } from 'socket.io-client'

/**
 * Derive Socket.IO origin from appConfig.apiBaseUrl:
 * - "http://localhost:8080/v1" -> "http://localhost:8080"
 * - "/v1" (same-origin Vite proxy) -> ""
 */
function getRealtimeBaseUrl(apiBaseUrl: string): string {
  if (apiBaseUrl.startsWith('/')) return ''
  return new URL(apiBaseUrl).origin
}

export function createRealtimeSocket(apiBaseUrl: string, accessToken: string): Socket {
  const origin = getRealtimeBaseUrl(apiBaseUrl)
  return io(`${origin}/realtime`, {
    path: '/socket.io',
    auth: { token: accessToken },
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 10_000,
  })
}
```

> **CRITICAL Rules for Socket Auth & Lifecycle:**
> 1. **Never pass the JWT in URL query params.** The gateway reads ONLY `handshake.auth.token` (raw JWT or `"Bearer <jwt>"`) or the `Authorization: Bearer` header.
> 2. **No room-join emit is needed.** On connection, the server verifies the JWT + checks `isSuspended === false` and automatically joins the socket to `user-${userId}`. Invalid/expired/suspended tokens are immediately disconnected by the server.
> 3. **Access-Token Refresh:** Access tokens expire after 15 minutes, and the gateway checks `exp` on incoming frames (`chat:typing`). Whenever the auth session rotates `accessToken`, update `socket.auth = { token: nextAccessToken }` and reconnect cleanly (`socket.disconnect(); socket.connect()`) — or tear down & recreate on user/role change or logout.
> 4. **Reconnect Catch-Up:** Redis Pub/Sub does **not** replay missed events while a browser tab is offline. On reconnect (`socket.io.on('reconnect', ...)` or non-initial `connect`), invalidate `queryKeys.chatRoot` and `queryKeys.notificationsRoot` so React Query fetches any missed messages/notifications from REST.
> 5. **Vite Proxy Note:** If running `Absher-Frontend` with relative `apiBaseUrl = '/v1'` instead of `VITE_API_BASE_URL=http://localhost:8080/v1`, make sure `vite.config.ts` proxies `/socket.io` with `ws: true` to `http://localhost:8080`.

### 3.2 Server → Client Events

| Event Name | Recipients | Payload Shape | Recommended Frontend Handling |
| :--- | :--- | :--- | :--- |
| `chat:message:new` | **Both** client & provider | `MessageResponseDto` (`{ id, conversationId, senderId, body, clientMessageId, createdAt }`) | Dedupe by `id` (and `clientMessageId` for optimistic/own sends). Append to open thread cache, update conversation list `lastMessagePreview`, `lastActivityAt`, and increment `unreadCount` if `senderId !== me` and thread is not actively viewed. |
| `chat:conversation:opened` | Both client & provider | `{ conversationId, offerId, postId, clientId, providerId, status: 'active', createdAt }` | Invalidate conversation list & `chatByPost(me, postId)` so the "Chat" button / inbox thread appears immediately when an offer is accepted. |
| `chat:conversation:closed` | Both client & provider | `{ conversationId, offerId, postId, status: 'closed', closedReason: 'completed' \| 'cancelled', closedAt }` | Update cached conversation to `status: 'closed'`, disable message composer, clear typing indicator, and show read-only notice. |
| `chat:conversation:read` | Counterparty only | `{ conversationId, readerId, readAt }` | Update `clientLastReadAt` (if `readerId === clientId`) or `providerLastReadAt` (if `readerId === providerId`) so sent messages immediately flip to "Seen" ticks. |
| `chat:typing` | Counterparty only | `{ conversationId, userId, isTyping }` | Show `"Typing..."` indicator for that conversation; auto-clear after ~3.5s safety timer in case the counterparty closes their tab mid-typing. |
| `notification:new` | Recipient user | `NotificationItem` (`{ id, type, title, body, postId, isRead, readAt, createdAt }`) | Prepend (deduped by `id`) into `notifications` cache & increment `unreadCount` immediately — gives instant Bell updates without waiting for the 30s poll! |

### 3.3 Client → Server Events

| Event Name | Payload | Rules |
| :--- | :--- | :--- |
| `chat:typing` | `{ conversationId: string, isTyping: boolean }` | Server enforces a **400ms cooldown** per socket and ignores closed/non-participant conversations. On the client, emit `isTyping: true` throttled (~1s) while typing, and emit `isTyping: false` after 2s of inactivity, on blur, or immediately on send. |

---

## 4. Integration Points in `Absher-Frontend`

Follow the exact architecture already used in `Absher-Frontend`:

### 4.1 Shared Realtime Layer (`src/features/realtime/`)
- `src/features/realtime/realtime.events.ts` — Export event name constants matching `REALTIME_EVENTS` above + Zod schemas for incoming Socket.IO payloads so malformed frames never crash the UI.
- `src/features/realtime/RealtimeProvider.tsx` — Mount inside `src/app/providers/AppProviders.tsx` (under `QueryClientProvider`):
  - Subscribes to `src/features/auth/session.ts` (`getSession` / `subscribeSession`).
  - Connects when `session.status === 'authenticated'` and `session.user.role` is `'client'` or `'provider'` (skip in mock mode when `appConfig.useMockApi === true`).
  - Disconnects immediately on logout or account switch.
  - Exposes `{ isConnected, emitTyping, typingByConversationId }` via React context.
  - Bridges `chat:message:new`, `chat:conversation:opened`, `chat:conversation:closed`, `chat:conversation:read`, and `notification:new` directly into `queryClient`.

### 4.2 Chat Feature Folder (`src/features/chat/`)
- `chat.types.ts` — Zod schemas & TS types for `ChatParticipant`, `ChatPostSummary`, `ConversationSummary`, `PaginatedConversations`, `ChatMessage`, `CursorMessages`, `MarkReadResponse`, `SendMessageInput`.
- `chat.api.ts` — Gateway calls via `authenticatedRequest` (with `getSession()` account-identity checks before & after async calls, matching `notifications.api.ts` and client/provider APIs):
  - `listConversations(accountId, params, signal)` → `GET /conversations`
  - `getConversationByPost(accountId, postId, signal)` → `GET /conversations/by-post/${encodeURIComponent(postId)}`
  - `getConversation(accountId, conversationId, signal)` → `GET /conversations/${encodeURIComponent(conversationId)}`
  - `listMessages(accountId, conversationId, params, signal)` → `GET /conversations/${encodeURIComponent(conversationId)}/messages`
  - `sendMessage(accountId, conversationId, input)` → `POST /conversations/${encodeURIComponent(conversationId)}/messages`
  - `markConversationRead(accountId, conversationId)` → `PATCH /conversations/${encodeURIComponent(conversationId)}/read`
- `chat.queries.ts` — React Query hooks:
  - `useConversations(params)`
  - `useConversationByPost(postId, enabled)`
  - `useConversationMessages(conversationId)` (`useInfiniteQuery` using `pageParam = nextCursor`, `initialPageParam: undefined`)
  - `useSendMessage(conversationId)` (optimistic append with `clientMessageId = crypto.randomUUID()`, reconcile with server response & dedupe with `chat:message:new`, show retry action on failure reusing the same `clientMessageId`)
  - `useMarkConversationRead(conversationId)`
- `components/ChatThread.tsx` — Reusable chat thread (header with counterparty name/avatar + job category + status badge, scrollable message timeline with `"Load older messages"`, `"Seen"` read receipt derived from counterparty's `LastReadAt >= message.createdAt`, typing indicator, composer with `Enter` to send / `Shift+Enter` for newline / 2000-char counter, and read-only banner when `status === 'closed'`).
- `components/ConversationList.tsx` — Inbox list showing active/closed filter tabs, counterparty name, category badge, `lastMessagePreview`, relative `lastActivityAt`, and `unreadCount` pill.

### 4.3 Query Keys & Session Cache Cleanup (CRITICAL)
1. In `src/shared/lib/queryKeys.ts`, add:
   ```ts
   const chatRoot = ['chat'] as const
   // inside queryKeys:
   chatRoot,
   chatConversations: (userId: string, params: QueryParams = {}) =>
     [...chatRoot, userId, 'conversations', params] as const,
   chatConversation: (userId: string, conversationId: string) =>
     [...chatRoot, userId, 'conversation', conversationId] as const,
   chatByPost: (userId: string, postId: string) =>
     [...chatRoot, userId, 'by-post', postId] as const,
   chatMessages: (userId: string, conversationId: string) =>
     [...chatRoot, userId, 'messages', conversationId] as const,
   ```
2. In `src/app/providers/sessionCache.ts`, **remove `queryKeys.chatRoot`** alongside `clientRoot` and `providerRoot` whenever the user logs out or switches accounts/roles:
   ```ts
   queryClient.removeQueries({ queryKey: queryKeys.chatRoot })
   ```

### 4.4 Where to Mount Chat in Existing Pages & Layouts
- **Navigation (`src/layouts/ClientLayout.tsx` & `src/layouts/ProviderLayout.tsx`):**
  - Add a **Messages** link (`/client/messages` and `/provider/messages`) with a total unread badge computed from `useConversations({ limit: 50 })`.
- **Job Context Entry Points:**
  - `src/pages/client/PostDetailsPage.tsx`: When post status is `'assigned' | 'on_the_way' | 'in_progress' | 'completed' | 'cancelled'`, query `useConversationByPost(postId)` and render an embedded Chat section or `"Open Chat"` drawer/link (hide cleanly on `404` when a post was cancelled before any offer was accepted).
  - `src/pages/provider/ActiveJobDetailsPage.tsx`: Same — render direct chat access via `useConversationByPost(postId)` so the provider can message the client right alongside the job lifecycle buttons (`Depart`, `Start Work`).
- **Notification Bell Integration (Bonus):**
  - Handle `notification.type === 'chat.message_received'` in `<NotificationBell />` deep-linking:
    - Client → `/client/posts/${notification.postId}` (or open chat drawer)
    - Provider → `/provider/jobs/${notification.postId}` (or `/provider/messages`)

---

## 5. UX Best Practices (Important Details)

1. **Automatic Mark-as-Read (No Manual Button):**
   - Users should never have to click a "Mark Read" button inside an open chat.
   - Automatically trigger `PATCH /v1/conversations/:id/read` (debounced ~500ms, guarded against duplicate in-flight requests):
     1. When the user opens a conversation whose `unreadCount > 0`.
     2. When `chat:message:new` arrives from the counterparty while that conversation is open **and** `document.visibilityState === 'visible'`.
     3. On `window` `visibilitychange` / `focus` if unread messages arrived while the tab was hidden.
2. **Seen Ticks Calculation:**
   - For a message sent by the current user (`message.senderId === currentUser.id`):
     - Compare `new Date(counterpartyLastReadAt) >= new Date(message.createdAt)` where `counterpartyLastReadAt` is `providerLastReadAt` (for a client viewer) or `clientLastReadAt` (for a provider viewer).
3. **Closed & Suspended Error Handling:**
   - On `409 CONFLICT` (`Conversation is closed`): transition the thread to closed read-only state and refetch conversation details.
   - On `403 FORBIDDEN` (suspended account or counterparty): surface the backend `error.message` clearly in an inline alert; do not loop retries.
   - On `429 TOO_MANY_REQUESTS`: use `src/shared/api/useRetryAfter.ts` to show a cooldown message.
4. **Preventing Duplicate Own Messages:**
   - Because `chat:message:new` is emitted to **both** sender and recipient (to keep multiple open tabs in sync), always deduplicate by `message.id` **and** `message.clientMessageId` when inserting into the `chatMessages` cache.

---

## 6. Verification & Tests Checklist

1. **Unit & DOM Tests (`npm test`):**
   - Zod schemas parse real `ConversationSummaryDto`, `CursorMessagesDto`, `MessageResponseDto`, `MarkReadResponseDto`, and reject malformed responses.
   - Query params for `GET /v1/conversations` (`status`, `page`, `limit`) and `GET /v1/conversations/:id/messages` (`limit`, `cursor`) never send non-whitelisted keys.
   - Message deduplication handles optimistic send + REST `201` + Socket.IO `chat:message:new` without rendering duplicates.
   - Auto-mark-as-read fires when viewing a thread with unread incoming messages and does not fire when `document.visibilityState === 'hidden'`.
   - Closed conversation (`status === 'closed'`) disables the composer and displays the read-only banner (`completed` vs `cancelled`).
   - Account logout / switch removes `queryKeys.chatRoot` via `sessionCache.ts` and disconnects the Socket.IO client.
2. **Typecheck, Lint & Build:**
   - `npm run typecheck`, `npm run lint`, and `npm run build` pass with 0 errors.
3. **Live E2E Verification Against `http://localhost:8080`:**
   - Open two browser windows (normal + incognito) logged in as:
     - **Client:** `client@absher.sy` / `AbsherDemo123!`
     - **Provider:** `provider.verified@absher.sy` / `AbsherDemo123!`
   - Create a post → submit an offer → accept the offer → confirm both windows receive `chat:conversation:opened` and can open the chat from the post/job page.
   - Send messages from both sides → confirm instant delivery (`chat:message:new`), typing indicator (`chat:typing`), auto read receipt (`PATCH /v1/conversations/:id/read` + `chat:conversation:read` seen ticks), and `"Load older messages"` cursor pagination.
   - Close Provider's tab and send a message from Client → confirm `chat.message_received` appears in Provider's Notification Bell on reconnect.
   - Complete (or Cancel & Re-open) the post → confirm both windows receive `chat:conversation:closed`, composer disables immediately, and history remains readable.
