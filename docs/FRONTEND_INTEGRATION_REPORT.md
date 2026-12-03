# Absher Frontend ↔ Backend Integration Test Report (Final)

- **Backend repo:** `absher-backend` (Nginx Gateway `http://localhost:8080/v1`, Core `:3001`, Payments `:3002`, Notifications `:3003`, Postgres `:5433`, Redis `:6379`, Mailpit `:8025`)
- **Frontend repo:** `https://github.com/Absher-Web-App/Absher-Frontend` (`main` @ `0b5c3da` — *"Align frontend flows with gateway API contracts"*)
  - **Root app (`http://localhost:5173`):** Client + Provider SPA (React 19 + Vite 8 + React Query + Zod)
  - **Admin app (`http://localhost:3000`):** Admin Dashboard SPA (React 19 + Vite 8 + MUI + Axios + `@hey-api/openapi-ts`)

---

## Executive Summary

| App | Production Build (`tsc -b && vite build`) | Live Browser E2E vs `http://localhost:8080/v1` | Result |
| --- | --- | --- | --- |
| **Client & Provider SPA (`src/`)** | **PASS** (`✓ built in 685ms`) | **ALL 6 E2E STEPS PASS** (zero 4xx/5xx errors) | **INTEGRATED & VERIFIED** |
| **Admin Dashboard (`dashboard/`)** | **PASS** (`✓ built in 3.03s`) | **ALL PAGES PASS** (zero 4xx/5xx errors) | **INTEGRATED & VERIFIED** |
| **Backend Microservices (`docker compose`)** | **PASS** (all 7 containers healthy) | Core + Payments + Notifications + BullMQ + Nginx | **HEALTHY & VERIFIED** |

All 13 previously reported Client/Provider contract mismatches and both Admin Dashboard fixes (`CategoriesPage.tsx` build error + `GET /v1/admin/categories`) were resolved in `0b5c3da` and verified live in real browser sessions.

---

## Live Browser E2E Results (Post-Fix `0b5c3da`)

### 1. Full Client ↔ Provider Marketplace Journey (`http://localhost:5173`)
Created and completed live end-to-end:
- **Post ID:** `74f505b2-9008-4260-a3c5-5297d7c4ead0` (`"Full E2E browser test car wash request"`)
- **Offer ID:** `7700aa81-ff0f-4c43-aa16-75063d7fa441` (`75` SYP by Omar Al-Harbi)

| Step | Flow & Route | Verified Live HTTP Calls | Result |
| --- | --- | --- | --- |
| **1** | Landing Page (`/`) | `GET /v1/categories` (`200`) — all 5 categories rendered | **PASS** |
| **2a** | Client Login & My Posts (`/login` → `/client/posts`) | `POST /v1/auth/login` (`200`), `GET /v1/posts/mine?limit=20` (`200`) | **PASS** |
| **2b** | Client Payment History (`/client/payments`) | `GET /v1/payments/mine?page=1&limit=50` (`200`) | **PASS** |
| **2c** | Client Create Post (`/client/posts/new`) | `POST /v1/posts` (`201`) — camelCase payload + future `expiresAt` | **PASS** |
| **2d** | Client Logout | `POST /v1/auth/logout` (`204`) | **PASS** |
| **3a** | Provider Login & Open Posts Feed (`/provider/posts`) | `GET /v1/posts?limit=20` (`200`), categories dropdown loaded | **PASS** |
| **3b** | Provider Post Details & Submit Offer (`/provider/posts/:id`) | `GET /v1/posts/:id` (`200`), `POST /v1/posts/:id/offers` (`201`) | **PASS** |
| **3c** | Provider Pages (My Offers, Active Jobs, Earnings, Profile, Dashboard) | `GET /v1/offers/mine`, `GET /v1/payments/earnings`, `GET /v1/providers/me`, `GET /v1/users/me` — all `200` | **PASS** |
| **4** | Client View & Accept Offer (`/client/posts/:id`) | `GET /v1/posts/:id/offers` (`200`), `POST /v1/posts/:id/offers/:offerId/accept` (`200`) — escrow hold + provider phone revealed | **PASS** |
| **5** | Provider Depart & Start (`/provider/jobs/:id`) | `POST /v1/posts/:id/depart` (`200`), `POST /v1/posts/:id/start` (`200`) — client phone visible while active | **PASS** |
| **6** | Client Complete & Rate (`/client/posts/:id`) | `POST /v1/posts/:id/complete` (`200`) — `5/5` rating + private note `"Browser E2E verified end-to-end"`, status → `Completed` | **PASS** |

### 2. Admin Dashboard (`http://localhost:3000`) — Cross-App Verification

| Page / Check | Verified Live HTTP Calls | Result |
| --- | --- | --- |
| **Login & Cookie Refresh on Reload** | `POST /v1/auth/login` (`200`), `POST /v1/auth/refresh` (`200`), `GET /v1/users/me` (`200`) | **PASS** |
| **Overview (`/admin`)** | `GET /v1/admin/overview` (`200`) — real KPIs | **PASS** |
| **Users (`/admin/users`)** | `GET /v1/admin/users?page=1&limit=20` (`200`) | **PASS** |
| **Verifications + Private ID Photo (`/admin/verifications`)** | `GET /v1/admin/verifications?status=pending` (`200`), `GET /v1/admin/verifications/:id/document` (`200`, rendered via `blob:`) | **PASS** |
| **Categories (`/admin/categories`)** | `GET /v1/admin/categories` (`200`) — updated from `/v1/categories`, renders all 5 categories | **PASS** |
| **Requests (`/admin/posts`) + Drawer** | `GET /v1/admin/posts` (`200`), `GET /v1/posts/74f505b2-...` (`200`) — shows newly completed browser E2E post (`مكتمل`) | **PASS** |
| **Moderation (`/admin/moderation`)** | `GET /v1/admin/moderation` (`200`) — shows newly submitted private note `"Browser E2E verified end-to-end"` | **PASS** |

### 3. Edge-Case & Mutation Flows — **ALL PASS**

| Category | Flow Verified Live | Verified HTTP Calls | Result |
| --- | --- | --- | --- |
| **Admin Mutations (`:3000`)** | Deactivate & re-activate category (`Waiting`), stays visible when inactive | `PATCH /v1/categories/:id` (`200`), `GET /v1/admin/categories` (`200`) | **PASS** |
| **Admin Mutations (`:3000`)** | Suspend & unsuspend user (`Khalid Al-Otaibi`) | `PATCH /v1/admin/users/:id/suspend` (`200` × 2) | **PASS** |
| **Admin Mutations (`:3000`)** | Mark moderation item as `reviewed` with action log | `PATCH /v1/admin/moderation/admin_note/:id` (`200`) | **PASS** |
| **Admin Mutations (`:3000`)** | Approve pending provider verification (`Khalid Al-Otaibi` moved to Verified) | `PATCH /v1/admin/verifications/:id` (`200`) | **PASS** |
| **Sign-Up (`:5173`)** | Register new Client (`Noura Al-Saud`) and new Provider (`Tariq Al-Zahrani`) | `POST /v1/auth/register/client` (`201`), `POST /v1/auth/register/provider` (`201`) | **PASS** |
| **Decline & Cancel Open (`:5173`)** | Decline incoming offer (post stays `open`), then permanently cancel open post | `POST /v1/posts/:id/offers/:offerId/decline` (`200`), `POST /v1/posts/:id/cancel` (`200`) | **PASS** |
| **2-Tier Cancel & Re-open — Tier 1 (`:5173`)** | Cancel while `assigned` (`80` SYP) → reopened to `open`, phone removed, `80 · Fully refunded` | `POST /v1/posts/:id/cancel-and-reopen` (`200`), `GET /v1/payments/mine` (`200`) | **PASS** |
| **2-Tier Cancel & Re-open — Tier 2 (`:5173`)** | Cancel while `on_the_way` (`80` SYP) → reopened to `open`, phone removed, `80 · 50/50 split confirmed` | `POST /v1/posts/:id/depart` (`200`), `POST /v1/posts/:id/cancel-and-reopen` (`200`), `GET /v1/payments/mine` (`200`) | **PASS** |
| **Password Reset Flow (`:5173` + Mailpit)** | Forgot → 6-digit OTP email → wrong OTP rejected (`401`) → verify OTP (`200`) → reset password (`204`) → old password rejected (`401`) → new password login (`200`) | `POST /v1/auth/password/forgot` (`204`), `/verify` (`401`/`200`), `/reset` (`204`), `/login` (`401`/`200`) | **PASS** *(tested with `supportsPasswordReset = true` in `src/features/auth/auth.api.ts`)* |

---

## Remaining Optional / Future Scope Items (Not Blocking Core Integration)
1. **Enable Password Reset Link in Frontend:** Backend routes (`POST /v1/auth/password/forgot`, `/verify`, `/reset`) are now live and verified; in `Absher-Frontend/src/features/auth/auth.api.ts`, update `export const supportsPasswordReset = true` to expose the link and routes.
2. **Provider ID Verification Upload & Notifications Bell UI:** Backend endpoints (`POST /v1/providers/me/verification`, `GET/PATCH/POST /v1/notifications/*`) are live and tested at the API layer, ready whenever the Client/Provider frontend wires UI screens for them.
3. **Minor Dev-Mode UI Overlap:** At narrow viewports (`942×770`) on `/client/posts/new`, the Vite DevTools floating button (`#devframes-dock-container`, dev-only) slightly overlaps the bottom-left `Publish post` button.
