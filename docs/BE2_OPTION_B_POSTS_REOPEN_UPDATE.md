# BE-2 Handoff: Update `PostsService.reopen` for Option B (Expired ASAP Cancel & Re-open)

> **To:** BE-2 (`abdullah-ald`, branch `feat/be2-core-notifications`)
> **From:** Backend Team / BE-3
> **Status:** **Option B Approved** — `openapi.yaml` on `dev` (`96585e7`) and `OffersService.cancelAndReopenPost` on `feat/be3-offers` have been updated to match.

---

## 1. What Changed

Previously, `POST /v1/posts/:id/cancel-and-reopen` rejected expired ASAP posts without `newExpiresAt` (`400 Bad Request`).

Under the approved **Option B**, when a client calls `POST /v1/posts/:id/cancel-and-reopen` on an `assigned` or `on_the_way` ASAP post whose `expiresAt` has already passed:
- **If `newExpiresAt` is provided (future timestamp):** Reopen the post (`status: 'open'`, `expiresAt: newExpiresAt`), clearing assignment fields (`assignedProviderId`, `assignedAt`, `departedAt`, `startedAt`).
- **If `newExpiresAt` is omitted (`undefined`):** Do **not** fail with `409 Conflict` — transition the post directly to **`status: 'cancelled'`**, stamp `cancelledAt: new Date()`, and clear assignment fields (`assignedProviderId`, `assignedAt`, `departedAt`, `startedAt`).

*(If the post is **not** expired — `expires_at IS NULL OR expires_at > NOW()` — and `newExpiresAt` is omitted, it still reopens as `status: 'open'` as before.)*

---

## 2. Required Change in `apps/core/src/posts/posts.service.ts`

Keep the **exact frozen signature** on `PostsService.reopen`:
```ts
async reopen(
  manager: EntityManager,
  postId: string,
  newExpiresAt?: Date,
): Promise<JobPost>
```

### Current BE-2 Implementation (`feat/be2-core-notifications`)
Right now `reopen` does a single `this.transition(...)` with `condition = '(expires_at IS NULL OR expires_at > NOW())'` when `newExpiresAt` is omitted, which throws `409 Conflict` when an ASAP post is expired.

### Updated Logic (Atomic, No Signature Change)
1. **When `newExpiresAt` is provided:**
   - Keep the future-date check (`newExpiresAt.getTime() <= Date.now()` → `BadRequestException`).
   - Run `this.transition(manager, postId, ['assigned', 'on_the_way'], { status: 'open', assignedProviderId: null, assignedAt: null, departedAt: null, startedAt: null, expiresAt: newExpiresAt }, "timing_type = 'asap'")`.
2. **When `newExpiresAt` is omitted (`undefined`):**
   - First attempt the reopen update for non-expired posts (`condition = '(expires_at IS NULL OR expires_at > NOW())'`), setting:
     - `status: 'open'`
     - `assignedProviderId: null`, `assignedAt: null`, `departedAt: null`, `startedAt: null`
   - If `affected === 0`, attempt the cancel update for expired ASAP posts (`condition = "timing_type = 'asap' AND expires_at IS NOT NULL AND expires_at <= NOW()"`), setting:
     - `status: 'cancelled'`
     - `cancelledAt: new Date()`
     - `assignedProviderId: null`, `assignedAt: null`, `departedAt: null`, `startedAt: null`
   - If still `affected === 0`, fetch the post (`findById`) and throw `NotFoundException('Post not found')` if missing, or `ConflictException('Post is not in the required state')` otherwise.

*(Using the two conditional SQL `UPDATE`s inside the existing `manager` transaction avoids any `NOW()` JS-vs-Postgres clock skew or race condition.)*

---

## 3. Tests to Add / Update in `apps/core/src/posts/posts.service.spec.ts`

1. `reopen` without `newExpiresAt` on a non-expired `assigned` / `on_the_way` post → sets `status = 'open'` and clears assignment fields.
2. `reopen` with a future `newExpiresAt` on an expired ASAP post → sets `status = 'open'`, updates `expiresAt`, and clears assignment fields.
3. `reopen` **without** `newExpiresAt` on an expired ASAP post (`expiresAt <= NOW()`) → sets **`status = 'cancelled'`**, stamps `cancelledAt`, and clears assignment fields.
4. `reopen` with `newExpiresAt` on a `scheduled` post → throws `409` (or `400` in `OffersService`).
