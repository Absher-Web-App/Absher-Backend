# Frontend Agent Task: Provider ID Verification Upload UI

> **Target Repo:** `Absher-Frontend` (root Client/Provider React 19 + Vite + React Query + Zod app)  
> **Backend Status:** Live & verified behind Nginx Gateway at `http://localhost:8080/v1` (Core service).  
> **Goal:** Let providers see their current verification status (`unverified`, `pending`, `verified`, `rejected` + rejection reason) on `/provider/profile` and upload/re-upload their ID document photo via `POST /v1/providers/me/verification`.

---

## 1. Live Backend Contract (Verified Source of Truth)

### 1.1 Read Own Provider Profile
- **Endpoint:** `GET /v1/providers/me`
- **Auth:** `Authorization: Bearer <accessToken>` (Role: `provider`)
- **Success Response (`200 OK`):**
  ```json
  {
    "userId": "22222222-2222-4222-8222-222222222204",
    "fullName": "Khalid Al-Otaibi",
    "city": "Damascus",
    "avatarUrl": null,
    "bio": "Demo pending provider account.",
    "verificationStatus": "pending",
    "hasIdDocument": true,
    "verificationRejectionReason": null,
    "avgRating": 0,
    "completedJobsCount": 0
  }
  ```
- **Allowed `verificationStatus` enum values:** `'unverified' | 'pending' | 'verified' | 'rejected'`

### 1.2 Upload / Re-upload ID Verification Document
- **Endpoint:** `POST /v1/providers/me/verification`
- **Auth:** `Authorization: Bearer <accessToken>` (Role: `provider`)
- **Content-Type:** `multipart/form-data`
  - **Form field name MUST be exactly `file`** (`form.append('file', selectedFile)`).
  - **Do NOT manually set `Content-Type` header.** Use `authenticatedRequest('/providers/me/verification', { method: 'POST', form })` — `src/shared/api/httpClient.ts` already supports `form?: FormData` and omits `Content-Type` so the browser sets the multipart boundary.
- **File Constraints (enforced server-side via magic bytes + multer):**
  - **Allowed formats:** `image/jpeg`, `image/png`, `image/webp` (validated by file signature bytes, not just extension).
  - **Max size:** `5 MB` (`5 * 1024 * 1024` bytes = `5,242,880` bytes). Nginx allows up to `6m` total multipart body.
  - **Single file only** (`files: 1`).
- **Success Response (`200 OK`):** Returns the updated `MyProviderProfileResponse` (same JSON shape as `GET /v1/providers/me`, with `verificationStatus: "pending"`, `hasIdDocument: true`, `verificationRejectionReason: null`).
- **Error Responses (Standard Envelope `{ error: { code, message, details } }`):**
  - `400 Bad Request` — Missing file or invalid file type/magic bytes (`"Upload a JPEG, PNG, or WebP image"`).
  - `401 Unauthorized` — Missing/expired JWT.
  - `403 Forbidden` — Caller is not a `provider` or account is suspended.
  - `404 Not Found` — Provider profile not found.
  - `409 Conflict` — Provider is already verified (`"Provider already verified"` — re-uploading is blocked once verified).
  - `413 Payload Too Large` — File exceeds 5 MB (`"Verification image must not exceed 5 MB"`).

---

## 2. Existing Codebase Integration Points (`Absher-Frontend`)

Inspect these existing files and follow their conventions:
- `src/shared/api/httpClient.ts` — Already supports `form?: FormData` via `gatewayRequest` / `authenticatedRequest`.
- `src/shared/model/publicProviderProfile.ts` — Keep `publicProviderProfileSchema` strictly for **public** provider fields (do not leak private verification rejection details into client-facing caches).
- `src/features/provider/profile/profile.api.ts`, `profile.types.ts`, `profile.queries.ts`, `profile.mutations.ts` (or equivalent):
  - Currently `getProviderProfile` parses `GET /providers/me` through `gatewayProviderProfileSchema`, which drops `verificationStatus`, `hasIdDocument`, and `verificationRejectionReason`.
  - Add an own-profile schema (`myProviderProfileSchema` / `OwnProviderProfile`) that preserves:
    - `verificationStatus: 'unverified' | 'pending' | 'verified' | 'rejected'`
    - `hasIdDocument: boolean`
    - `verificationRejectionReason: string | null`
  - Add `submitProviderVerification(accountId: string, file: File): Promise<OwnProviderProfile>`:
    - Enforce `providerRequestGuard(accountId)` before and after the request.
    - Client-side validate file type (`image/jpeg`, `image/png`, `image/webp`) and size (`<= 5 * 1024 * 1024` bytes) before sending.
    - In mock mode (`import.meta.env.DEV && appConfig.useMockApi`), update the mock provider state to `verificationStatus: 'pending'`, `hasIdDocument: true`, `verificationRejectionReason: null`.
    - In live mode, send `FormData` with `form.append('file', file)` to `POST /providers/me/verification` via `authenticatedRequest` (do **not** auto-retry writes on `401`).
    - Parse and validate the returned `MyProviderProfileResponse` with Zod, then update/invalidate the own-profile React Query cache.
- `src/pages/provider/ProviderProfilePage.tsx` (and optionally a status banner on `ProviderDashboardPage.tsx` / `PostFeedPage.tsx` when `unverified` or `rejected` linking to `/provider/profile`).

---

## 3. UI & UX Requirements

Add a **Verification Section** on `/provider/profile` (`ProviderProfilePage.tsx`) alongside `ProfileEditor`:

1. **Status Display (All 4 States):**
   - `unverified`: Clear status badge + short guidance explaining that ID verification is required before submitting offers, plus the upload form.
   - `pending`: Status badge (`Pending review`), confirmation that an ID document is on file (`hasIdDocument === true`), and option to upload a replacement photo if needed.
   - `rejected`: Status badge (`Rejected`), prominently display `verificationRejectionReason` (if non-null), and show the upload form so the provider can submit a new photo.
   - `verified`: Status badge (`Verified`) and **hide/disable** the upload form (backend returns `409` once verified).
2. **Upload Form Behavior:**
   - `<input type="file" accept="image/jpeg,image/png,image/webp" />` with an accessible label.
   - Show selected file name and size, plus an optional local preview using `URL.createObjectURL(file)` (always revoke the object URL on file change and component unmount to avoid memory leaks!).
   - Client-side validation messages for:
     - No file selected
     - Unsupported MIME type (only JPEG, PNG, WebP)
     - File > 5 MB
   - Disable submit while upload is in flight (prevent duplicate submissions) and show loading text (`Uploading…`).
   - Clear error messages for `400`, `409`, `413`, `403`, and network/timeout failures.
   - On `200 OK`: immediately reflect `pending` status in the UI, clear the file input & object URL preview, and show a success confirmation banner.
3. **Security / Cache Hygiene:**
   - Never cache raw `File` objects or object URLs in React Query.
   - Keep `verificationRejectionReason` and `hasIdDocument` scoped strictly to the provider's private own-profile query under `queryKeys.providerAccount(accountId)` (so logout/account switch removes it automatically via `sessionCache.ts`).

---

## 4. Verification & Tests Checklist

1. **Unit / DOM tests (`npm test` using `node --test "src/**/*.test.mjs"`):**
   - Rejects non-image MIME types and files > 5 MB before calling the gateway.
   - Sends `FormData` with field name `file` to `POST /providers/me/verification` and parses the returned `MyProviderProfileResponse`.
   - Renders all 4 verification states (`unverified`, `pending`, `rejected` with reason, `verified` without upload form).
   - Handles `409 Conflict` (already verified) and `413 Payload Too Large` cleanly without corrupting cached stats (`avgRating`, `completedJobsCount`).
2. **Typecheck & Build:**
   - `npm run typecheck` passes with 0 errors.
   - `npm run build` succeeds cleanly.
3. **Manual / Live E2E check against `http://localhost:8080/v1`:**
   - Register a new provider (`/register/provider`) → log in → go to `/provider/profile` → sees `unverified` → upload a valid PNG/JPEG (< 5 MB) → `POST /v1/providers/me/verification` returns `200 OK` → status switches to `pending`.
   - Open Admin Dashboard (`http://localhost:3000/admin/verifications`) → confirm the newly uploaded ID image appears and can be previewed and approved/rejected.
