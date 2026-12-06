# Frontend Fixes From Multi-Role Playwright QA

> **Target Repo:** `Absher-Frontend`  
> **Found via:** Real multi-role Playwright + adversarial QA (`http://localhost:5173`, `http://localhost:3000`, `http://localhost:8100/v1`)  
> **Status:** Action required on Frontend (`Absher-Frontend`); Backend endpoints are already live.

---

## 1. High · Provider Verification Submit Button Overlapped on `/provider/profile`

### Problem
On `src/pages/provider/ProviderProfilePage.tsx`, `<VerificationUpload />` renders above `<ProfileEditor />`:
```tsx
<VerificationUpload ... />
<ProfileEditor ... />
```
Inside `ProfileEditor`, `<div className="app-profile">` uses `.app-profile { margin-top: -120px; }` from `src/layouts/AppParts.css` (designed to overlap the `<PageHero />` banner on `client/ProviderProfilePage.tsx` where `.app-profile` is the first child). Because `<VerificationUpload />` sits above it on the provider's own profile page, `margin-top: -120px` pulls the avatar circle upward **directly over the `Replace photo` / `Submit for review` button**, intercepting pointer clicks/taps (verified at `390×844` mobile in Chrome).

### Recommended Fix
Pick **one** of these two clean options:
1. **Recommended (preserves the hero-avatar overlap design):** Render `<ProfileEditor />` (or the `.app-profile` header block) **above** `<VerificationUpload />` in `src/pages/provider/ProviderProfilePage.tsx` — or only apply `margin-top: -120px` when `.app-profile` is the first child of `<PageBody>` (`main .app-page-body > section > .app-profile:first-child` / `.app-page-body > .app-profile:first-child`).
2. **Alternative:** Move `<VerificationUpload />` into a normal card below `.app-stat-grid` inside `ProviderProfilePage.tsx` so `.app-profile` sits directly under `<PageHero />` as intended.

### Retest
- Open `/provider/profile` at `390×844` as a `pending` provider with an ID on file.
- Pick a replacement image and verify a normal user click/tap on **Replace photo** (and **Submit for review** when `rejected`/`unverified`) succeeds without being intercepted by `.app-profile` or the header.

---

## 2. Medium · Wire `Idempotency-Key` on `POST /v1/posts` Retries (`BE-02`)

### Problem
The backend (`apps/core/src/posts/posts.controller.ts`) now accepts an optional `Idempotency-Key` header (1–255 chars, no control characters) on `POST /v1/posts` and persists `(client_id, idempotency_key)` atomically with a hash of the request parameters:
- Same `clientId` + same `Idempotency-Key` + **identical** post parameters → returns **`200 OK`** with the original post (`post.id`), creating **only 1 database row**.
- Same `clientId` + same `Idempotency-Key` + **different** post parameters → returns **`409 Conflict`** (`code: 'CONFLICT'`, `"Idempotency-Key already used with different post parameters"`).

Currently, `src/features/client/posts/posts.api.ts` (`createPost`) does **not** send an `Idempotency-Key` header, so retrying after a dropped network response in `CreatePostPage.tsx` still creates **2 duplicate posts**.

### Recommended Fix
1. **Update `createPost` in `src/features/client/posts/posts.api.ts`:**
   Accept an optional `idempotencyKey?: string` and pass it as `'Idempotency-Key': idempotencyKey` in `authenticatedRequest('/posts', { method: 'POST', headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined, json: { ... } })`.
   *(Verify `authenticatedRequest` merges custom `headers` with `Authorization` and `Content-Type` without overwriting either.)*
2. **Manage the key per publication intent in `src/pages/client/CreatePostPage.tsx`:**
   - Keep `const idempotencyKey = useRef<string | null>(null)` (or state/ref tied to the current form payload).
   - Generate `idempotencyKey.current ??= crypto.randomUUID()` when submitting.
   - **Reuse** the exact same `idempotencyKey.current` if `createPost(...)` fails with an uncertain/network/5xx error and the user clicks **نشر الطلب** again without changing the inputs.
   - **Reset `idempotencyKey.current = null`** whenever:
     - Any form input changes (`onChange` on the form / location adapter), **or**
     - `createPost(...)` fails with a deterministic `4xx` (`400`, `409`), **or**
     - Submission succeeds and navigates away.
   - Rotating on edit prevents a `409 Conflict` if the user adjusts `max_price`, `description`, `localTime`, or location after a failed attempt.

### Retest
1. Fill `/client/posts/new` and submit while intercepting/aborting the first `201` response after it hits the server.
2. Verify the form preserves inputs and shows the retry error.
3. Click **نشر الطلب** again without editing → backend returns `200 OK` with the **same** post ID and only **1** row exists in `job_posts`.
4. Edit a field (e.g. `max_price`) after a dropped attempt and submit → a fresh `Idempotency-Key` is generated instead of hitting `409`.

---

## 3. Medium · Hide "Complete and Rate" Before Work Starts (Backend Updated)

### Problem
In `src/features/client/jobs/jobs.rules.ts`:
```ts
const clientActions: Record<Exclude<JobStatus, 'open'>, readonly ClientJobAction[]> = {
  assigned: ['cancelAndReopen', 'completeAndRate'],
  on_the_way: ['cancelAndReopen', 'completeAndRate'],
  in_progress: ['completeAndRate'],
  completed: [],
  cancelled: [],
}
```
Because `'completeAndRate'` is listed under `assigned` and `on_the_way`, the UI renders `CompleteAndRateForm` **before the provider has departed or started work**. The backend (`POST /v1/posts/:id/complete`) now enforces `status === 'in_progress'` only and returns `409 Conflict` for `assigned` and `on_the_way`.

### Recommended Fix
Update `src/features/client/jobs/jobs.rules.ts`:
```ts
const clientActions: Record<Exclude<JobStatus, 'open'>, readonly ClientJobAction[]> = {
  assigned: ['cancelAndReopen'],
  on_the_way: ['cancelAndReopen'],
  in_progress: ['completeAndRate'],
  completed: [],
  cancelled: [],
}
```
And check any unit tests in `src/features/client/jobs/` that assert `getClientJobActions` for `assigned` / `on_the_way`.
