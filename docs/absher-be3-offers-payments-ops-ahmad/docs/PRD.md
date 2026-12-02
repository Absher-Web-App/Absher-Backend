# Absher (أبشر) — Product Requirements Document (PRD)

> **Audience:** All 6 developers (`BE-1`, `BE-2`, `BE-3`, `FE-1`, `FE-2`, `FE-3`) & UI/UX Designers.
> **API Contract (SSOT):** [`../openapi.yaml`](../openapi.yaml) · [`../API_REFERENCE.md`](../API_REFERENCE.md)
> **Scope:** MVP Release · **Platform:** Responsive Website *(not a native mobile app)*.
>
> **ZERO BUSINESS INVENTION RULE (HARD CONSTRAINT):** **NEVER** invent, assume, or add business requirements, service categories, user roles, statuses, fields, pricing/fee policies, seed records, or domain copy not explicitly stated in this PRD, `openapi.yaml`, or the source spec (`الفكرة 9.pdf`). If a business detail is missing or ambiguous, **STOP and ask the team/product owner** instead of making it up.

---

## 1. Document Pack Map (Who Reads What)

| Team Member | Exact Files to Use | Ownership Rule |
| :--- | :--- | :--- |
| **All 6 Devs (Shared)** | `docs/PRD.md`, `openapi.yaml`, `API_REFERENCE.md` | Single source of truth for rules, statuses, and endpoints. |
| **`BE-1` (Dashboard BE)** | [`BE_1_DASHBOARD.md`](./BE_1_DASHBOARD.md) + [`BACKEND_GUIDE.md`](./BACKEND_GUIDE.md) | **Strictly Admin Dashboard Backend ONLY** (`12` APIs). |
| **`FE-1` (Dashboard FE)** | [`FE_1_DASHBOARD.md`](./FE_1_DASHBOARD.md) + [`FRONTEND_GUIDE.md`](./FRONTEND_GUIDE.md) | **Strictly Admin Dashboard UI ONLY** (`/admin/*`). |
| **`BE-2` & `BE-3` (Main App BE)** | [`BE_2_CORE_AUTH_POSTS.md`](./BE_2_CORE_AUTH_POSTS.md) / [`BE_3_OFFERS_PAYMENTS_OPS.md`](./BE_3_OFFERS_PAYMENTS_OPS.md) + [`BACKEND_GUIDE.md`](./BACKEND_GUIDE.md) | **Locked backend split** (`22` ops + `notifications` worker & DB vs `11` ops + `payments` worker & DB + Docker/CI). |
| **`FE-2` & `FE-3` (Main App FE)** | [`FRONTEND_GUIDE.md`](./FRONTEND_GUIDE.md) + [`MAIN_APP_FEATURES.md`](./MAIN_APP_FEATURES.md) | **100% identical files — zero FE pre-splitting.** FE-2 & FE-3 divide screens freely once Figma UI lands. |

---

## 2. Core Product Model & Locked Business Rules

**Absher** is a **Reverse-Marketplace (Job-Post & Bidding)** website connecting busy **Clients** who need quick errands done with local **Providers** (students / part-time workers).

### End-to-End Flow
1. **1-Step Role-Specific Registration & Manual Provider ID Verification (Hard Gate):**
   - Guests sign up directly via the Client route or Provider route (server hardcodes `role`).
   - **New Providers start as `unverified`.** They can browse open posts immediately, but **must upload a photo of their ID (`<= 5MB` JPEG/PNG/WebP)** and wait for **manual Admin approval (`verified`)** before submitting any price offer (**hard gate: `403 Forbidden`** while `unverified`, `pending`, or `rejected`). If rejected, the Admin provides a reason so the Provider can re-upload a clearer photo.
2. **Client Creates a Service Post:**
   - Selects **1 of the 5 predefined Service Categories from the spec** (`غسيل سيارة` / Car Wash, `تسوق` / Shopping, `توصيل` / Delivery, `استلام` / Pickup, `انتظار` / Waiting — never invent extra categories; the selected category acts as the post card heading).
   - Writes a **`description`** (**NO custom `title` field and NO extra `notes` field**).
   - Enters `city`, `area`, optional `exactAddress`, and an optional **Map Pin (`latitude`, `longitude`)** using free Leaflet / OpenStreetMap.
   - Sets a **fixed total `maxPrice`** (`> 0`, NOT hourly).
   - Picks **`timingType`**:
     - **`asap`** → requires a client-chosen future **`expiresAt`** (`scheduledAt` must be `null`).
     - **`scheduled`** → requires a future **`scheduledAt`** (`expiresAt` must be `null`).
3. **Providers Browse Open Posts & Submit Offers:**
   - Open feed automatically hides expired ASAP posts (`expires_at <= NOW()`).
   - Each provider can hold **at most 1 active offer** per post, and **`0 < offeredPrice <= post.maxPrice`**.
4. **Client Compares, Declines, or Accepts One Offer (Escrow Hold + Contact Unlock):**
   - Client compares incoming offers by **offered price**, **provider star average**, and **completed jobs count** (and can view the provider's public profile).
   - Client can **decline** individual offers while keeping the post `open`, OR **accept** one offer.
   - Accepting an offer **places the offered price on hold** (simulated escrow in `apps/payments`), assigns the provider, rejects all other pending offers, and **unlocks both parties' phone numbers** (plus `exactAddress` & map pin for the provider).
5. **Provider Status Progression & Two-Tier Cancellation:**
   - **`assigned`** *(provider has NOT left yet)* → Client can **Cancel & Re-open** with a mandatory `reason` → **100% refund** to Client.
   - **`on_the_way`** *(provider tapped "Left my place")* → Client can still **Cancel & Re-open** with a mandatory `reason` → **50% payout to Provider / 50% refund to Client**.
   - **`in_progress`** *(provider tapped "Started working")* → Client cancellation is **LOCKED (`409 Conflict`)**.
6. **Completion, Public Rating & Strictly Admin-Only Notes:**
   - Client clicks **Complete** (allowed from `assigned`, `on_the_way`, or `in_progress`), submits a **1–5 star public rating**, and may add an optional **`privateNote` stored strictly for Admin moderation** (providers NEVER see written notes).
   - Held money is queued for **release to the Provider** (minus `PLATFORM_FEE_PERCENT`), phones/pin re-hide, and Admin can suspend abusive accounts.

---

## 3. User Roles (Personas)

| Role | Who They Are | Core Capabilities |
| :--- | :--- | :--- |
| **Guest** | Unregistered visitor | View landing page + 5 predefined service categories; sign up as Client or Provider; log in. |
| **Client** | Busy employee, parent, senior, expat | Create posts, track "My Posts", compare/decline/accept offers, hold payment, cancel & re-open (2-tier rules), complete + rate + submit Admin-only note, view payment history, check in-app bell notifications. |
| **Provider** | Student / part-time worker | Upload ID photo for Admin verification, browse/filter open posts, submit price offers once verified (`<= maxPrice`), track "My Offers & Active Jobs", view unlocked client phone/pin on active jobs, tap `Depart` & `Start`, edit bio, view earnings, check in-app bell notifications. |
| **Admin** | Platform moderator | Log into `/admin/*`, monitor live KPI overview, browse Clients/Providers & all Service Posts, manually review & approve/reject Provider ID images, review private client notes & cancellation reasons, mark items `reviewed`/`action_taken`, suspend/unsuspend users (never self), manage service categories. |

---

## 4. Prioritized User Stories (`US-01` – `US-14`)

- **`P0`** = Must-have for MVP demo · **`P1`** = Important polish

| ID | Priority | Role | Story & Key Acceptance Rules |
| :--- | :---: | :---: | :--- |
| **US-01** | `P0` | Guest | Browse the landing page and **5 predefined active service categories** (`غسيل سيارة`, `تسوق`, `توصيل`, `استلام`, `انتظار` via `GET /v1/categories`, public, Redis-cached). |
| **US-02** | `P0` | Guest | Register via dedicated Client or Provider signup routes (never client-supplied `role`), log in, refresh `15m` in-memory JWT via a rotating `HttpOnly` `SameSite=Lax` cookie (`absher_refresh_token`), and log out (`204` + clears cookie). |
| **US-03** | `P0` | Provider | Upload an ID photo (`POST /v1/providers/me/verification`, private backend storage `<= 5MB` JPEG/PNG/WebP) for manual Admin verification, view own verification status & rejection reason (`GET /v1/providers/me`), edit own `bio`, and expose public profile (`avgRating`, `completedJobsCount`, `verificationStatus` — **no phone, no ID photo, no admin notes**). |
| **US-04** | `P0` | Client | Create a Service Post (`categoryId`, `description` only, `city`, `area`, optional `exactAddress` & `latitude`/`longitude` pair, `maxPrice > 0`, `asap`+`expiresAt` or `scheduled`+`scheduledAt`). |
| **US-05** | `P0` | Provider | Browse & filter **Open Service Posts** (`categoryId`, `city`, `timingType`, `minPrice`, `maxPrice`, `sort`, cursor pagination). Expired ASAP posts are auto-hidden; counterparty phone/address/pin strictly omitted. |
| **US-06** | `P0` | Client | View **"My Posts"** with `offersCount` (to render *"Waiting for Providers"* vs *"Offers Received"*) and `isExpired`, and permanently cancel an `open` post. |
| **US-07** | `P0` | Provider | Submit 1 active **Price Offer** (`0 < offeredPrice <= maxPrice`) on an open, non-expired post (**hard gate:** unverified, pending, rejected, or suspended providers blocked `403`; duplicate active offer `409`). |
| **US-08** | `P0` | Client | List & sort incoming offers (`offeredPriceAsc`, `ratingDesc`, `completedJobsDesc`, `newest`), inspect provider profiles, and **decline** individual offers while keeping the post `open`. |
| **US-09** | `P0` | Client | **Accept** one offer → synchronously place `offeredPrice` **on hold** in `apps/payments`, assign provider, reject other bids, and **unlock two-way phones + address/map pin**. |
| **US-10** | `P0` | Provider | View **"My Offers & Active Jobs"** (unlocked client phone & map pin on active jobs), view **Earnings**, and transition `assigned → on_the_way` (`depart`) and `on_the_way → in_progress` (`start`). |
| **US-11** | `P0` | Client | **Cancel & Re-open** with mandatory `reason` (+ optional `newExpiresAt` if ASAP expired): `assigned` → `100%` client refund; `on_the_way` → `50/50` split; `in_progress` → blocked (`409`). Logs `POST_CANCELLATIONS`, re-opens post (or marks `cancelled` if ASAP expired without `newExpiresAt`), re-hides phones/pin. |
| **US-12** | `P0` | Client | **Complete** an active job (`assigned`/`on_the_way`/`in_progress`), save **1–5 star rating** (updates provider `avgRating` & `completedJobsCount`), save optional **Admin-only `privateNote`**, re-hide phones/pin, queue payment `release`, and view payment history. |
| **US-13** | `P0` | Admin | View live **Dashboard Overview KPIs** (`GET /v1/admin/overview`), browse & search **Users** (`GET /v1/admin/users`) and **Service Posts** (`GET /v1/admin/posts`), manually review **Provider ID Verification requests** (view private ID photo stream, approve `verified` or reject `rejected` with reason), review paginated **Moderation Inbox** (`ADMIN_NOTES` & `POST_CANCELLATIONS`), mark items `reviewed`/`action_taken`, and **suspend/unsuspend** users (self-suspend blocked `403`; refresh token revoked; active jobs still settle). |
| **US-14** | `P1` | Admin | Create, edit, and enable/disable **Service Categories** (clears Redis cache; duplicate slug `409`). |
| **US-15** | `P0` | Client & Provider | View an **in-app Bell Notification Inbox** (`GET /v1/notifications`, smart-polled ~15–30s + on window focus, showing unread badge count, clickable deep-links to posts/verification, mark 1 read, mark all read) backed by `notifications_db` alongside email alerts. *(Admin keeps live KPI cards on `/admin` instead of a bell inbox.)* |

---

## 5. Lifecycle Diagrams & Enforcement Matrices

### 5.1 Job Post Lifecycle State Machine

```mermaid
stateDiagram-v2
    [*] --> Open : Client creates post with category, description, maxPrice, and timing

    Open --> Assigned : Client accepts offer, payment held, phones and pin unlock
    Open --> Cancelled : Client permanently cancels open post

    Assigned --> Open : Client cancels before departure, 100 pct refund queued, phones re-hidden
    Assigned --> OnTheWay : Provider taps Depart, stamps departed_at, enables 50 pct split rule
    Assigned --> Completed : Client marks done, release queued, rating and optional admin note saved

    OnTheWay --> Open : Client cancels while provider on the way, 50-50 split queued, phones re-hidden
    OnTheWay --> InProgress : Provider taps Start, stamps started_at, locks cancellation
    OnTheWay --> Completed : Client marks done directly, release queued

    InProgress --> Completed : Job finished, release queued, rating and optional admin note saved

    Completed --> [*]
    Cancelled --> [*]
```

> **ASAP Expiry Rule (No DB `expired` status needed):** Open posts with `expiresAt <= NOW()` are hidden from the Provider feed and rejected with `409 Conflict` if someone tries to bid or accept. `PostResponse.isExpired` is computed dynamically for the Client dashboard.

### 5.2 Status, Cancellation, Payment & Privacy Enforcement Matrix

| `JOB_POSTS.status` | Meaning | Client Cancel Allowed? | Payment Outcome (`PAYMENTS.status`) | Counterparty Phone, `exactAddress` & Map Pin Visible? | Timestamp Stamped |
| :--- | :--- | :---: | :--- | :---: | :--- |
| **`open`** | Live on provider feed (`expiresAt` null or future) | **Yes** (permanent cancel) | None | **No** *(Owner always sees own data)* | `createdAt` |
| **`assigned`** | Offer accepted; funds held; provider has **not** departed | **Yes — Cancel & Re-open** (mandatory `reason`) | **`refunded_full`** *(100% back to Client)* | **Yes (Both Parties)** | `assignedAt` |
| **`on_the_way`** | Provider tapped *"Left my place / On the way"* | **Yes — Cancel & Re-open** (mandatory `reason`) | **`split_50_50`** *(50% Provider / 50% Client)* | **Yes (Both Parties)** | `departedAt` |
| **`in_progress`** | Provider arrived & started work | **NO — Locked (`409 Conflict`)** | Stays **`held`** until completed | **Yes (Both Parties)** | `startedAt` |
| **`completed`** | Done + 1–5 star rating (+ optional Admin note) | No *(Terminal)* | **`released`** *(minus `PLATFORM_FEE_PERCENT`)* | **No (Re-hidden)** | `completedAt` |
| **`cancelled`** | Permanently cancelled while `open` | No *(Terminal)* | None | **No** | `cancelledAt` |

### 5.3 Offer Lifecycle State Machine

```mermaid
stateDiagram-v2
    [*] --> Pending : Provider submits offer at or below maxPrice

    Pending --> Accepted : Client accepts offer, payment held, phones unlock
    Pending --> Rejected : Client declines offer, picks another offer, or cancels post

    Accepted --> Cancelled : Client cancels and re-opens post with mandatory reason

    Rejected --> [*]
    Cancelled --> [*]
```

### 5.4 High-Level Website User Flow

```mermaid
flowchart TD
    Landing["Landing Page (5 Categories & How It Works)"] --> Auth["Sign Up (Client or Provider) / Log In"]
    Auth --> Role{"User Role"}

    Role -- "Client" --> ClientHome["Client: My Posts & Payment History"]
    ClientHome --> CreatePost["Create Post (Category, Description, Pin, Max Price, Timing)"]
    CreatePost --> ClientDetail["Client Post Detail & Offers Comparison"]
    ClientDetail --> AcceptHold["Accept Offer + Payment Hold"]
    AcceptHold --> ActiveClient["Active Job (Phone Unlocked, 2-Tier Cancel, Complete + Rate + Admin Note)"]

    Role -- "Provider" --> Feed["Provider: Open Posts Feed (Filters)"]
    Feed --> ProvView["Post Detail (Phone/Pin Hidden) + Submit Offer"]
    ProvView --> MyOffers["Provider: My Offers, Active Jobs & Earnings"]
    MyOffers --> ActiveProv["Active Job (Phone/Pin Unlocked + Depart & Start)"]

    Role -- "Admin" --> AdminDash["Admin Dashboard (/admin/*) - Live KPI Overview"]
    AdminDash --> UsersMgmt["Users Management (Clients & Providers + Suspend)"]
    AdminDash --> PostsMgmt["Service Requests Monitor (All 6 Statuses + Details)"]
    AdminDash --> IdVerify["Manual Provider ID Verification (View Private Photo, Approve / Reject)"]
    AdminDash --> ModInbox["Moderation Inbox (Private Notes & Cancellations)"]
    AdminDash --> CatsCRUD["Manage Service Categories"]
```

---

## 6. Explicit Out-of-Scope (Do NOT Build in MVP)

To guarantee a rock-solid MVP demo, **do not add any of the following**:
- Native iOS / Android mobile apps (responsive web only).
- Real-time in-app chat or WebSockets (phone/WhatsApp unlock replaces chat).
- Live GPS provider tracking on a map (static destination pin only).
- Real payment gateway integration (Stripe / HyperPay / Apple Pay) — simulated escrow ledger in `apps/payments` is the locked MVP design.
- Custom post `title` or extra `notes` columns on `JOB_POSTS` (category + `description` only).
- Database-persisted `draft` posts (if Frontend wants draft autosave, keep it in `localStorage` only).
- Provider-initiated post cancellation or mid-job dispute arbitration flows.
- Hourly pricing, multi-currency conversion, or promo/coupon codes.

---

## 7. Open UI/UX Decisions & Backend-Safe Defaults

Backend is **never blocked** on these UI/UX choices — safe defaults are already locked into `openapi.yaml`:

| # | Topic | Safe Default Locked in Contract |
| :-: | :--- | :--- |
| **UX-1** | Offer Edit / Withdraw | Offers stay locked once submitted (`pending` until client declines/accepts). |
| **UX-2** | Completion Trigger | Client clicks *"Mark Done & Rate"* directly. |
| **UX-3** | Hold & 50% Penalty Copy | Show Hold Confirmation modal on Accept, and a clear *"50% cancellation fee applies"* banner when cancelling while `on_the_way`. |
| **UX-4** | Provider Verification | **LOCKED (Hard Gate):** Providers upload a private ID photo (`<= 5MB` JPEG/PNG/WebP) and are blocked (`403`) from submitting offers until Admin manually approves (`verified`). |
| **UX-5** | Provider Rating View | Show overall `avgRating` + `completedJobsCount` only (written `privateNote` is NEVER exposed to providers). |
| **UX-6** | Map Pin & ASAP Presets | Optional Leaflet map pin + quick ASAP expiry chips (`1h / 3h / 6h / Custom`). |
| **UX-7** | Cancelled Provider Re-bid | Cancelled provider is blocked from re-bidding on that same re-opened post (`POST_CANCELLATIONS` check); previously `rejected` offers stay closed. |
| **UX-8** | Contact Buttons & RTL | Include 1-click Call (`tel:`) + WhatsApp (`wa.me`) buttons on unlocked phone cards; confirm Arabic RTL vs English LTR with UI/UX before Frontend scaffolding. |
