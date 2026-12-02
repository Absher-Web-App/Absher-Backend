# Frontend UX Decision Needed: Cancelling an Active ASAP Job After Its Deadline Passed

> **To:** Frontend Team
> **From:** Backend Team
> **Endpoint affected:** `POST /v1/posts/:id/cancel-and-reopen` (Cancel Modal when a job is `assigned` or `on_the_way`)
> **Decision needed:** Please pick **Option A** or **Option B** below so we can lock in the behavior across Backend and OpenAPI.

---

## 1. The Real-Life Scenario

Imagine a client needs a plumber **ASAP** and sets a deadline of **4:00 PM**.

1. At **2:30 PM**, the client accepts a plumber (job is now `assigned` or `on_the_way`).
2. At **4:30 PM**, the plumber hasn't arrived or stopped responding, so the client opens the **Cancel** modal and types their reason.
3. Because it is already **4:30 PM**, the post's original **4:00 PM deadline has already passed**.

Normally, cancelling an active job automatically **reopens** the post so other providers can send new offers — **but here, the post is already expired**.

What should the client see in the Cancel modal?

---

## 2. The Two Options

### Option A — Client MUST pick a new deadline to cancel
- **What the user sees:** Because the original deadline passed, the Cancel modal **requires** the client to pick a new future deadline (e.g., `+1h / +3h / +6h / Custom`) before they can click Confirm. If they don't, the button is disabled / backend returns `400`.
- **What happens:** The provider is cancelled (with the normal refund or 50/50 split) and the post is **always reopened** (`status: open`) with the new deadline.
- **Pros:**
  - Simple mental model: *"Cancel & Re-open"* always reopens the post.
- **Cons:**
  - **Awkward if the client no longer wants the job** (very common once an urgent ASAP window has passed — e.g., they already solved it or it's too late). They are forced to pick a fake new deadline, reopen the post publicly, and then click **Cancel a second time** to close it.

---

### Option B — New deadline is optional (Reopen OR Close in 1 step) *(Recommended)*
- **What the user sees:** When the original deadline has already passed, the Cancel modal shows a clear choice (e.g., a toggle or optional expiry picker):
  - **Reopen for new offers** → client picks a new future deadline (`+1h / +3h / +6h / Custom`).
  - **Just cancel the post** → client leaves the new deadline empty (or chooses *"Don't reopen"*).
- **What happens:**
  - If a new deadline is chosen → provider is cancelled (refund / 50-50 split), and the post **reopens** (`status: open`).
  - If no new deadline is chosen → provider is cancelled (refund / 50-50 split), and the post is **permanently cancelled** (`status: cancelled`) in **one step**.
- **Pros:**
  - Best user experience: clients who still want a provider can reopen in 1 step, and clients who gave up after the deadline passed can close everything cleanly in 1 step.
- **Cons:**
  - The Cancel modal needs to handle showing an optional *"Reopen with new deadline?"* section when `post.timingType === 'asap' && post.expiresAt && new Date(post.expiresAt) <= new Date()`, and the UI toast/redirect after submit checks `response.post.status` (`'open'` vs `'cancelled'`).

---

## 3. API Impact (Quick Reference for FE)

For `POST /v1/posts/:id/cancel-and-reopen` with `{ reason, newExpiresAt? }`:

| Case (Expired ASAP post) | Option A | Option B (Recommended) |
| :--- | :--- | :--- |
| `newExpiresAt` **provided** (future time) | `200 OK` → `post.status = "open"` | `200 OK` → `post.status = "open"` |
| `newExpiresAt` **omitted / null** | `400 Bad Request` (blocked) | `200 OK` → `post.status = "cancelled"` |

*(For non-expired ASAP posts and Scheduled posts, nothing changes — the post always reopens as `status: "open"`.)*

---

## 4. Please Reply With Your Choice

- [ ] **Option A** — Always require `newExpiresAt` on expired ASAP posts (`400` if omitted)
- [ ] **Option B** — Allow cancelling without `newExpiresAt` to close the post (`status: "cancelled"`) *(Recommended)*
