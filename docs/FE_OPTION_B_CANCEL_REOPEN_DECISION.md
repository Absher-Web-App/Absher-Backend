# Frontend Spec Update: Option B Locked for Cancel & Re-open (`POST /v1/posts/:id/cancel-and-reopen`)

> **To:** Frontend Team
> **From:** Backend Team
> **Status:** **Approved & Locked (Option B)** — `openapi.yaml` and `API_REFERENCE.md` on `dev` are updated (`96585e7`).

---

## 1. Decision Summary

When a client cancels an active job (`assigned` or `on_the_way`) via `POST /v1/posts/:id/cancel-and-reopen`:

- **Non-expired ASAP or Scheduled posts:** Always reopens the post (`response.post.status === 'open'`). Do **not** send `newExpiresAt` on scheduled posts (`400 Bad Request` if sent).
- **Expired ASAP posts (`post.timingType === 'asap'` and `post.expiresAt` is in the past):**
  - **If `newExpiresAt` is provided (future ISO-8601 timestamp):** Cancels the accepted offer, runs settlement (`refund_full` or `split_50_50`), and **reopens** the post with the new expiry (`response.post.status === 'open'`).
  - **If `newExpiresAt` is omitted / `null`:** Cancels the accepted offer, runs settlement (`refund_full` or `split_50_50`), and **permanently closes** the post (`response.post.status === 'cancelled'`) in one step.

---

## 2. Important Frontend Implementation Details

### Detecting Whether an Active Post's Deadline Has Passed
Do **not** rely on `post.isExpired` inside the Cancel modal for an active (`assigned` / `on_the_way`) post — the backend computes `isExpired` as `false` whenever `status !== 'open'`.

Instead, check `expiresAt` directly:
```ts
const isExpiredAsap =
  post.timingType === 'asap' &&
  post.expiresAt !== null &&
  new Date(post.expiresAt).getTime() <= Date.now();
```

### Cancel Modal UX
- **Always show:**
  - `reason` textarea (required, `5..500` chars after trimming).
  - If `post.status === 'on_the_way'`: clear 50/50 split fee warning.
- **Show only when `isExpiredAsap === true`:**
  - An optional choice:
    - **"Reopen for new offers"** → show quick expiry presets (`+1h / +3h / +6h / Custom`) and send `{ reason, newExpiresAt }`.
    - **"Cancel post permanently (don't reopen)"** → omit `newExpiresAt` (send `{ reason }`).
- **After `200 OK`:**
  - Read `response.post.status`:
    - `'open'` → show *"Provider cancelled and post reopened for new offers"* toast.
    - `'cancelled'` → show *"Job and post cancelled"* toast (post moves to cancelled state).
  - Either way, `response.settlementQueued` (`'refund_full'` or `'split_50_50'`) indicates the escrow settlement queued.
