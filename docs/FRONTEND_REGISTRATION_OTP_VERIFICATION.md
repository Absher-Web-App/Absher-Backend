# Frontend Task: Registration Email OTP Verification Flow

> **Target Repo:** `Absher-Frontend`  
> **Backend Status:** Implemented on `absher-backend` (`POST /v1/auth/register/client`, `/provider`, `/verify`, `/resend`) behind `/v1` (`http://localhost:8080/v1` via Nginx, or Core `:3001`).  
> **Goal:** Replace the mock-only signup confirmation step with the live 2-step email OTP verification flow so users must enter the 6-digit emailed OTP to create their account and receive a session.

---

## 1. Breaking Change Overview

Previously, `POST /v1/auth/register/client` and `POST /v1/auth/register/provider` immediately created the database user and returned `201 Created` with `{ accessToken, expiresIn, user }` + the `absher_refresh_token` cookie.

Now, registration is **2-step** (matching the Forgot Password OTP pattern):
1. **`POST /v1/auth/register/client`** or **`POST /v1/auth/register/provider`** stages the pending signup in Redis, emails a **6-digit single-use OTP**, and returns **`202 Accepted`** with OTP metadata (**no `accessToken`, no `user`, and no refresh cookie yet**).
2. **`POST /v1/auth/register/verify`** validates `{ email, code }`, creates the account in Postgres, sets the `absher_refresh_token` `HttpOnly` cookie, and returns **`201 Created`** with `{ accessToken, expiresIn, user }`.
3. **`POST /v1/auth/register/resend`** sends a fresh 6-digit OTP for an active pending registration (with a 60-second cooldown).

> [!IMPORTANT]
> **Disable Frontend Mock Mode when testing live OTPs:** Ensure `VITE_USE_MOCK_API` (or `.env.local` mock flag) is `false` so signup calls the real backend and emails arrive in Mailpit (`http://localhost:8125` in Docker Compose).

---

## 2. Live Backend API Contract

All routes are `@Public()` and reject unknown fields (`forbidNonWhitelisted: true` — do **not** send `confirmPassword`, `role`, etc.).

### 2.1 Step 1 — Start Registration (`202 Accepted`)

- **Client:** `POST /v1/auth/register/client`
  ```json
  {
    "fullName": "Noura Al-Saud",
    "email": "noura@example.com",
    "phone": "+963912345678",
    "city": "Damascus",
    "password": "StrongPassword123!"
  }
  ```
- **Provider:** `POST /v1/auth/register/provider`
  ```json
  {
    "fullName": "Tariq Al-Zahrani",
    "email": "tariq@example.com",
    "phone": "+963987654321",
    "city": "Damascus",
    "password": "StrongPassword123!",
    "bio": "Optional bio up to 500 chars"
  }
  ```
- **Success Response (`202 Accepted`):**
  ```json
  {
    "email": "noura@example.com",
    "expiresInSeconds": 600,
    "resendCooldownSeconds": 60
  }
  ```
  *(Note: `email` is returned trimmed & lowercased.)*
- **Error Responses (`{ error: { code, message, retryAfterSeconds?, details } }`):**
  - `400 VALIDATION_FAILED` — Invalid input fields (password must be `8–72` UTF-8 bytes; phone `8–20` chars).
  - `409 ALREADY_EXISTS` — An account with that `email` or `phone` already exists.
  - `429 TOO_MANY_REQUESTS` — Rate limit (`10 req / 60s` per IP, or max OTP sends reached for that email). Read `error.retryAfterSeconds` or `Retry-After` header.
  - `503 SERVICE_UNAVAILABLE` — Redis/email queue temporarily unavailable.

---

### 2.2 Step 2 — Verify Email OTP & Create Session (`201 Created`)

- **Endpoint:** `POST /v1/auth/register/verify`
- **Credentials:** Send with `credentials: 'include'` (or `withCredentials: true`) so the browser stores the `absher_refresh_token` `HttpOnly` cookie (`SameSite=Lax`, `Path=/v1/auth`).
- **Request Body:**
  ```json
  {
    "email": "noura@example.com",
    "code": "482910"
  }
  ```
  - `code` must be an exact 6-digit string (`/^\d{6}$/`).
- **Success Response (`201 Created`):**
  ```json
  {
    "accessToken": "<jwt>",
    "expiresIn": 900,
    "user": {
      "id": "uuid",
      "fullName": "Noura Al-Saud",
      "email": "noura@example.com",
      "phone": "+963912345678",
      "role": "client",
      "city": "Damascus",
      "avatarUrl": null,
      "isSuspended": false,
      "createdAt": "2026-12-06T16:00:00.000Z"
    }
  }
  ```
  Plus `Set-Cookie: absher_refresh_token=...; HttpOnly; SameSite=Lax; Path=/v1/auth`.
- **Error Responses:**
  - `400 VALIDATION_FAILED` — `code` is not 6 digits or `email` is invalid.
  - `401 UNAUTHORIZED` — `"Invalid or expired verification code"`.
    - **Lockout rule:** After **5 wrong attempts**, the backend deletes the pending OTP in Redis. Prompt the user to click **Resend** or restart registration.
  - `409 ALREADY_EXISTS` — Rare race condition if someone else completed registration with the same email/phone first.
  - `429 TOO_MANY_REQUESTS` — IP limit (`15 req / 60s`).
  - `503 SERVICE_UNAVAILABLE` — Rate-limiter/Redis outage.

---

### 2.3 Optional — Resend Verification OTP (`202 Accepted`)

- **Endpoint:** `POST /v1/auth/register/resend`
- **Request Body:**
  ```json
  {
    "email": "noura@example.com"
  }
  ```
- **Success Response (`202 Accepted`):**
  ```json
  {
    "email": "noura@example.com",
    "expiresInSeconds": 600,
    "resendCooldownSeconds": 60
  }
  ```
- **Error Responses:**
  - `401 UNAUTHORIZED` — `"Registration verification has expired or does not exist"` (the 10-minute pending session expired or was locked out after 5 wrong tries). Route the user back to the signup form to submit again.
  - `429 TOO_MANY_REQUESTS` — Hit during the **60-second cooldown**, after **5 resends**, or IP limit (`5 req / 60s`). Use `error.retryAfterSeconds` to drive the resend countdown timer.
  - `503 SERVICE_UNAVAILABLE` — Redis/email queue unavailable.

---

## 3. Frontend Implementation Checklist

1. **Auth API Client (`src/features/auth/auth.api.ts` or equivalent):**
   - Update `registerClient` / `registerProvider` return schema from `AuthResponse` to `RegistrationOtpResponse` (`{ email, expiresInSeconds, resendCooldownSeconds }`) — do **not** call `setSession()` on step 1.
   - Add `verifyRegistration({ email, code })` → calls `POST /v1/auth/register/verify` with `credentials: 'include'`, validates `AuthResponse`, and passes `{ accessToken, expiresIn, user }` into the normal authenticated session state (same as `login`).
   - Add `resendRegistrationCode({ email })` → calls `POST /v1/auth/register/resend` and returns `RegistrationOtpResponse`.
   - Ensure live mode uses these real endpoints instead of any local/mock-only OTP bypass (`import.meta.env.DEV && appConfig.useMockApi` should only run in explicit mock mode).

2. **Signup & OTP Verification UI:**
   - **Step 1 (Signup Form):**
     - On `202 Accepted`: store the returned `email` (and `resendCooldownSeconds` / `expiresInSeconds`) in local step/route state (keep the user's password only in component memory if needed, or don't keep it at all since step 2 only needs `{ email, code }`).
     - Transition to the **6-digit Email OTP verification screen** (mirroring the Forgot Password OTP UI).
     - Show inline `409 ALREADY_EXISTS` errors cleanly on the signup form.
     - If the user clicks **"Back / Edit details"**, let them edit the signup form and resubmit `POST /v1/auth/register/*` (the backend allows updating pending signup details with the same email up to the resend cap).
   - **Step 2 (OTP Screen):**
     - Start a **60-second resend countdown** initialized from `resendCooldownSeconds` (`60`) on both initial `202` and resend `202`, or from `error.retryAfterSeconds` on `429`.
     - Disable submit while request is in flight (`isPending`) to prevent double-submit (OTPs are single-use — a second concurrent request would receive `401`).
     - Handle `401` on `/register/verify` with a clear error message (`"Invalid or expired code. After 5 wrong tries, please register again."`).
     - Handle `401` on `/register/resend` by explaining the verification session expired and offering a button back to the signup form.
     - On `201 Created`: hydrate the auth session (`accessToken` + `user`) and redirect to the client/provider dashboard (or provider ID verification flow).

3. **Mock Mode Parity (Optional for `DEV` offline work):**
   - If keeping `useMockApi` for offline frontend development, keep the same 2-step state transition in the mock layer so live and mock modes have identical component flows.

---

## 4. End-to-End Verification Checklist (Against Live Stack)

1. Run the updated `absher-core` and `absher-notifications` services and confirm frontend mock mode is **off**.
2. Submit a new Client or Provider registration → confirm `POST /v1/auth/register/client` (or `/provider`) returns `202` with **no** `Set-Cookie` header and **no** user row yet in Postgres.
3. Open Mailpit (`http://localhost:8125`) → confirm the **"Absher email verification code"** email arrived with a 6-digit code.
4. Test failure cases:
   - Wrong 6-digit code → `401` error shown; form stays on OTP screen.
   - Clicking **Resend** before 60s → button disabled by countdown (or backend returns `429` with `retryAfterSeconds`).
   - Clicking **Resend** after 60s → new email arrives in Mailpit; old code no longer works, new code works.
5. Enter the valid 6-digit code → `POST /v1/auth/register/verify` returns `201`, sets `absher_refresh_token` cookie, logs the user in immediately, and persists across page reload (`POST /v1/auth/refresh` returns `200`).
6. Verify `POST /v1/auth/register/verify` rejects replaying the same code (`401`), and registering again with the same email or phone returns `409`.
