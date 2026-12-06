# Absher (أبشر) — Final MVP Blueprint, Diagrams & 3-Microservice NestJS Architecture

> [!NOTE]
> **Project Context:** Based on [الفكرة 9.pdf](file:///c:/devlab/mylab/project-absher/%D8%A7%D9%84%D9%81%D9%83%D8%B1%D8%A9%209.pdf) and aligned with [absher_client_user_story.pdf](file:///c:/devlab/mylab/project-absher/absher_client_user_story.pdf), designed as a **Job-Post & Offers (Bidding)** responsive web MVP.
>
> **Backend Architecture:** Aligned with [nestjs-universe/SKILL.md](file:///c:/devlab/mylab/project-absher/nestjs-universe/SKILL.md) and your **8-point Back-End Grading Rubric** — a **NestJS Monorepo with 3 Isolated Microservices (`apps/core`, `apps/payments`, `apps/notifications`)**, **Nginx API Gateway**, **3 Isolated PostgreSQL Databases (`core_db`, `payments_db`, `notifications_db`)**, **Redis (Cache + 2 BullMQ Queues)**, **Swagger `/docs` from the start**, and **GitHub Actions CI/CD**.
>
> **Zero Business Invention Rule:** **NEVER** invent, assume, or add business requirements, service categories, user roles, statuses, fields, pricing/fee policies, or seed data not explicitly stated in this spec or `الفكرة 9.pdf` — if anything is missing or ambiguous, stop and ask the team/product owner.

---

## 1. Core Product Model & Locked Rules

### How the Platform Works (MVP Scope)
1. **Client Creates a Service Post:** Picks one of the **5 predefined Service Categories from the spec** (`غسيل سيارة` / Car Wash, `تسوق` / Shopping, `توصيل` / Delivery, `استلام` / Pickup, `انتظار` / Waiting — never invent extra categories), writes a **`description`** (no custom title and no extra notes field — the selected Service Category is the post heading), optionally drops a **Map Pin** (free Leaflet / OpenStreetMap) + city/area, sets a **Maximum Total Price**, and picks either **ASAP (with a client-chosen expiry date/time `expires_at`)** or a **Specific Date & Time (`scheduled_at`)**.
2. **Providers Browse & Submit Offers:** Providers browse open posts like a feed and submit a **fixed-price offer** (`offered_price <= max_price`).
3. **Client Compares & Selects a Provider:** Client compares incoming offers by **offered price**, **star rating**, and **provider details** (including **total completed jobs**), then chooses one offer.
4. **Accept Offer, Payment Hold & Two-Way Contact/Pin Unlock:** When the client accepts an offer, **`apps/core`** synchronously places the offer amount **on hold in `apps/payments`** (using `Idempotency-Key` + Saga compensation), and **both the Client and chosen Provider unlock each other's phone number** (plus exact address & map pin for the provider) while the job is active (`assigned`, `on_the_way`, or `in_progress`).
5. **Two-Tier Cancellation Rules (With Mandatory Reason):**
   - **While `assigned` (provider has NOT left yet):** Client cancels & re-opens with a mandatory reason -> **`apps/payments` settles 100% refund** via BullMQ, phones/pin re-hide, post re-opens.
   - **While `on_the_way` (provider already left their place):** Client can still cancel & re-opens with a mandatory reason -> **`apps/payments` settles a 50/50 split** (50% payout to Provider, 50% refund to Client) via BullMQ, phones/pin re-hide, post re-opens (a future offer creates a fresh payment hold).
   - **While `in_progress` (work already started):** Cancellation is **locked (`409 Conflict`)**.
6. **Completion, Payment Release, Public Rating & Admin-Only Notes:** Once the job is done, **`apps/core`** saves the **public 1–5 star rating** (updating `avg_rating` & `completed_jobs_count`) + optional **private notes visible ONLY to the Admin**, and enqueues **`payment-settlements` (`release` minus `PLATFORM_FEE_PERCENT`)** to **`apps/payments`** and **`notifications`** to **`apps/notifications`**. Admins can **suspend** problematic providers.

> [!IMPORTANT]
> **Why `apps/core` + `apps/payments` + `apps/notifications` (Instead of Splitting Identity from Marketplace):**
> - Identity (`USERS`, `PROVIDER_PROFILES`) and Marketplace (`JOB_POSTS`, `OFFERS`, `REVIEWS`, `ADMIN_NOTES`) are tightly coupled across 8 core queries (offer cards, suspension checks, two-way phone unlock, rating updates, moderation inbox, recipient emails). Splitting them creates a chatty distributed monolith with duplicated sensitive phone numbers.
> - Extracting **`apps/payments`** (financial isolation, separate `payments_db`, escrow accounting) and **`apps/notifications`** (workload-isolated async BullMQ worker with retries & DLQ) gives you **true multi-DB microservices** along clean domain seams without sacrificing ACID safety or delivery velocity.

---

## 2. User Roles (Personas)

| Role | Who They Are | Core Goal on the Website |
| :--- | :--- | :--- |
| **Guest (Visitor)** | Unregistered web visitor | View service categories, understand how posting & offers work, and register via the Client or Provider signup flow. |
| **Client (Requester)** | Busy employee, parent, senior, or expat | Post a service request (category, description, map pin, max price, ASAP expiry or scheduled date), compare offers, place hold & unlock contact (or cancel & re-open under the 2-tier policy), and submit public rating + Admin-only notes. |
| **Provider (Worker)** | Student or part-time worker | Browse open posts, submit price offers (`<= max_price`), unlock client phone/pin upon acceptance, update `on_the_way` & `in_progress` statuses, track earnings, and build rating & completed-jobs count. |
| **Admin** | Platform moderator | Review **private client notes** and **cancellation reasons**, **suspend** bad providers (never self), and manage service categories. |

---

## 3. Prioritized User Stories & Acceptance Criteria

- **`P0 (MVP Must-Have)`** — Core end-to-end flow required for MVP demo
- **`P1 (Should-Have)`** — Important polish / pending UI/UX confirmation

---

### Epic 1: Accounts, Fail-Closed Auth & Provider Profiles (`apps/core`)

| ID | Priority | User Story | Acceptance Criteria |
| :--- | :---: | :--- | :--- |
| **US-01** | `P0` | **As a Guest**, I want to view the landing page showing the **5 predefined service categories** and how posting/bidding works so I can sign up quickly. | - Public endpoints opted out explicitly via `@Public()`.<br>- `GET /v1/categories` returns the **5 seeded predefined service categories** from the spec (`غسيل سيارة`, `تسوق`, `توصيل`, `استلام`, `انتظار`) served via **fail-open Redis cache-aside** (falls back cleanly to Postgres if Redis is unavailable; DB-first invalidation on Admin updates). |
| **US-02** | `P0` | **As a Guest**, I want to register and log in as a **Client** or **Provider** with my name, email, phone number, city, and password (`>= 8` chars) and safely refresh/log out of my session. | - **No client-supplied `role`:** Separate `@Public()` routes `POST /v1/auth/register/client` and `POST /v1/auth/register/provider` omit `role` from `RegisterDto` and assign role server-side. Provider registration creates `USERS` + `PROVIDER_PROFILES` in one `dataSource.transaction(manager)`.<br>- **Auth hygiene:** Normalize `email.trim().toLowerCase()`, `bcrypt` (cost >= 10), identical `401 Invalid email or password` on login failure, `@nestjs/throttler` rate limiting on `/v1/auth/*`, `15m` JWT access token (held in FE memory), CSPRNG opaque refresh token delivered via **`absher_refresh_token` `HttpOnly; SameSite=Lax; Path=/v1/auth` cookie** (`Secure` in prod) and stored as `SHA-256` hash + **`refresh_token_expires_at`** on `USERS`, rotated on `/v1/auth/refresh` (empty body), and revoked + cookie cleared (`204`) on `/v1/auth/logout`.<br>- Explicit Response DTOs strip `password_hash`, `refresh_token_hash`, and counterparty `phone` everywhere public. |
| **US-03** | `P0` | **As a Provider**, I want to upload my **ID image for manual Admin verification** and manage my public profile showing my bio, photo, city, **average star rating**, **Verified badge**, and **completed jobs count**. | - `GET /v1/providers/me` & `POST /v1/providers/me/verification` (`multipart/form-data`, JPEG/PNG/WebP `<= 5MB`, magic-byte verified) store the ID privately on a non-public backend volume and set `verification_status = 'pending'`.<br>- `GET /v1/providers/:id` returns public profile DTO (no phone, no ID photo, no admin notes); `PATCH /v1/providers/me` updates bio.<br>- **Hard Bidding Gate:** Unverified, pending, rejected, or suspended providers are strictly blocked (`403`) from submitting new offers until Admin manually approves their ID. |

---

### Epic 2: Creating & Browsing Job Posts (`apps/core`)

| ID | Priority | User Story | Acceptance Criteria |
| :--- | :---: | :--- | :--- |
| **US-04** | `P0` | **As a Client**, I want to create a **Service Post** by choosing a service category first, writing a **description** (no custom title), dropping a **map pin** (plus city/area), setting a **maximum total price**, and choosing **ASAP (with an expiry date/time)** or a **specific date & time**. | - `POST /v1/posts` derives actor strictly from JWT `req.user.sub` (never body `clientId`).<br>- **No custom `title` field:** only `categoryId` + required `description` (UI displays the Service Category as the post card header).<br>- Accepts `city`, `area`, optional `exact_address`, and **map pin (`latitude`, `longitude`)** via free Leaflet/OpenStreetMap (both provided together or both null; validated `[-90,90]` / `[-180,180]`).<br>- `max_price` validated `> 0` (`numeric(12,2)`).<br>- `timing_type` is `asap` (requires future **`expires_at` `timestamptz`**, `scheduled_at` is `null`) or `scheduled` (requires future `scheduled_at` `timestamptz`, `expires_at` is `null`).<br>- Publishes with status `open`. |
| **US-05** | `P0` | **As a Provider**, I want to browse **Open Service Posts** like a feed and filter them by service category, city/area, timing (`ASAP` vs `Scheduled`), and max price. | - `GET /v1/posts` uses a validated `FilterPostsDto` with **bounded `limit`**, pagination + `id DESC` tie-breaker, and a strict `sort` whitelist.<br>- Automatically hides expired ASAP posts (`WHERE status = 'open' AND (expires_at IS NULL OR expires_at > NOW())`) — zero cron lag.<br>- Returns public post DTOs including computed **`offersCount`** (via single SQL `GROUP BY`, zero N+1), category + description + city/area + `expires_at` if ASAP; counterparty `phone`, `exact_address`, `latitude`, and `longitude` strictly omitted. |
| **US-06** | `P0` | **As a Client**, I want a **"My Posts"** dashboard to track all my posts and permanently cancel an `Open` post I no longer need. | - `GET /v1/posts/mine` declared **above** `GET /v1/posts/:id` in `PostsController`.<br>- Returns **`offersCount`** on every `PostResponseDto` so Frontend cleanly renders *"Waiting for Providers"* (`open` + `offersCount === 0`) vs. *"Offers Received"* (`open` + `offersCount > 0`) without extra DB statuses (unpublished `draft` stays Frontend-only).<br>- Ownership enforced server-side with **anti-oracle uniform `404`** for missing or unowned posts (owner always sees their own details).<br>- Permanently cancelling an `open` post runs in a transaction: sets post to `cancelled` (`cancelled_at = NOW()`) and rejects all `pending` offers. |

---

### Epic 3: Bidding, Offer Selection, Payment Hold & Two-Way Contact Unlock (`apps/core` + `apps/payments` + `apps/notifications`)

| ID | Priority | User Story | Acceptance Criteria |
| :--- | :---: | :--- | :--- |
| **US-07** | `P0` | **As a Verified Provider**, I want to submit a **Price Offer** on an open post so the client can choose me for the job. | - **Locked Rules:** `POST /v1/posts/:id/offers` enforces **hard ID verification gate** (`verification_status === 'verified'` and `!is_suspended`, else `403 Forbidden`) and rejects offers where `offered_price <= 0` or **`offered_price > post.max_price`**.<br>- Actor derived from `req.user.sub`.<br>- Only allowed while `post.status === 'open'` **and** `(expires_at IS NULL OR expires_at > NOW())` (if past `expires_at`, returns `409 Conflict` without DB rollback traps).<br>- DB partial unique index enforces 1 active offer per provider per post (`PG 23505 -> 409 Conflict`).<br>- Enqueues `offer.created` job onto **`notifications`** queue (`apps/notifications`). |
| **US-08** | `P0` | **As a Client**, I want to see all offers on my post—comparing **offered price**, **provider rating**, and **completed jobs count**—inspect provider profiles, and **decline unsuitable offers** while waiting for others. | - `GET /v1/posts/:id/offers` uses a bounded Query DTO with strict sort whitelist (`offered_price`, `avg_rating`, `completed_jobs_count`) + `id` tie-breaker.<br>- Single local SQL join to `USERS` + `PROVIDER_PROFILES` in `core_db` (zero N+1 loops, zero cross-service chatter); returns explicit Response DTOs (NO phone number yet, NO private admin notes).<br>- **`POST /v1/posts/:id/offers/:offerId/decline` (client-owned open post):** Transitions that individual offer `pending -> rejected` while keeping the post `open` for other offers. |
| **US-09** | `P0` | **As a Client**, I want to choose one offer, **place the offer amount on hold in `apps/payments`**, and unlock each other's phone number with the chosen Provider. | - **Preconditions First:** `apps/core` verifies post ownership, `status === 'open'`, not expired, offer `pending`, and **re-checks `provider.is_suspended === false`** (`409` if suspended meanwhile).<br>- **Sync Hold + Compensation:** Calls `POST http://payments:3002/internal/payments/hold` (`AbortSignal.timeout(2000)`, `x-internal-api-key`, `X-Correlation-Id`, `Idempotency-Key: hold-${offerId}`; retries transient network/`5xx` only — never `4xx`). Then commits `OFFER.accepted` + `JOB_POST.assigned` (`assigned_at`) inside `core_db` transaction; if local commit fails, `catch` enqueues compensating `refund_full` to `payment-settlements`.<br>- **Two-Way Contact/Pin Reveal:** Counterparty `phone` (and exact address + map pin for provider) included ONLY when `post.status IN ('assigned', 'on_the_way', 'in_progress')`.<br>- Enqueues `offer.accepted` onto **`notifications`** queue. |
| **US-10** | `P0` | **As a Provider**, I want a **"My Offers & Active Jobs"** view so I can see my offer statuses, view the Client's phone number & **exact map pin** on active jobs, view my earnings, and mark when I **leave my place (`on_the_way`)** and **start working (`in_progress`)**. | - `GET /v1/offers/mine` returns bounded paginated offers; client `phone`, `exact_address`, `latitude`, and `longitude` (plus 1-click Google Maps link on FE) included ONLY when `offer.status === 'accepted'` and `post.status IN ('assigned', 'on_the_way', 'in_progress')`.<br>- **`POST /v1/posts/:id/depart` (assigned provider only):** Transitions `assigned -> on_the_way`, stamps `departed_at`, activates **50% cancellation payout protection**, and enqueues `provider.departed` notification.<br>- **`POST /v1/posts/:id/start` (assigned provider only):** Transitions `on_the_way -> in_progress`, stamps `started_at`, and **locks client cancellation**.<br>- **`GET /v1/payments/earnings`** (on `apps/payments`) returns provider payout history & totals. |

---

### Epic 4: Two-Tier Cancellation Settlement, Completion, Rating & Admin-Only Notes (`apps/core` + `apps/payments` + `apps/notifications`)

| ID | Priority | User Story | Acceptance Criteria |
| :--- | :---: | :--- | :--- |
| **US-11** | `P0` | **As a Client**, if I cancel after selecting a provider, I want to enter a **required reason** and have the held money automatically settled (**100% refund** before departure, or **50% to provider / 50% refund** if already on the way) while my post re-opens. | - **Locked Two-Tier Rule on `POST /v1/posts/:id/cancel-and-reopen`:**<br>&nbsp;&nbsp;• If `status === 'assigned'`: enqueues **`refund_full`** (`100%` client refund) to `payment-settlements`.<br>&nbsp;&nbsp;• If `status === 'on_the_way'`: enqueues **`split_50_50`** (`50%` provider / `50%` client using minor-unit integer math) to `payment-settlements`.<br>&nbsp;&nbsp;• If `status === 'in_progress'`: **strictly rejected (`409 Conflict`)**.<br>- Requires non-empty `reason`; auto-accepted immediately.<br>- **ASAP expiry edge case:** If `timing_type === 'asap'` and `expires_at <= NOW()`, `CancelReopenDto` accepts an optional future `newExpiresAt` to re-open (otherwise post closes cleanly instead of reopening stale).<br>- **Local `core_db` Transaction:** Inserts audit row in `POST_CANCELLATIONS` (`post_status_at_cancel`), marks accepted offer `cancelled`, resets post (`status = 'open'`, `assigned_provider_id = null`, `assigned_at = null`, `departed_at = null`).<br>- Enqueues idempotent **`payment-settlements`** job (`jobId: settle-${offerId}`) to **`apps/payments`** + **`post.cancelled`** to **`apps/notifications`**. |
| **US-12** | `P0` | **As a Client**, once the job is done, I want to mark the post as **Completed**, release the held payment to the provider, submit a **1–5 star public rating**, and optionally write **private notes visible ONLY to the Admin**. | - Allowed only from `in_progress` (`409 Conflict` if `assigned` or `on_the_way`).<br>- **Local `core_db` Transaction in `ReviewsService`:** Calls `postsService.complete(manager, postId)` (`status = 'completed'`, `completed_at = NOW()`), inserts row into `REVIEWS` (`UNIQUE(post_id)`, `23505 -> 409`), **computes `AVG(rating)` & `COUNT(*)` on `REVIEWS`** and passes them to `providersService.updateStats(manager, providerId, avgRating, completedJobsCount)`, and inserts into isolated `ADMIN_NOTES` if `privateNote` is provided.<br>- Enqueues idempotent **`payment-settlements`** (`release` minus `PLATFORM_FEE_PERCENT`, `jobId: settle-${offerId}`) to **`apps/payments`** + **`job.completed`** to **`apps/notifications`**.<br>- Counterparty phones/pin re-hide once `completed`; client can view history via **`GET /v1/payments/mine`** (`apps/payments`). |

---

### Epic 5: Admin Moderation & Private Notes Console (`apps/core`)

| ID | Priority | User Story | Acceptance Criteria |
| :--- | :---: | :--- | :--- |
| **US-13** | `P0` | **As an Admin**, I want to view live **Dashboard KPIs**, browse **Users** & **Service Posts**, **manually verify Provider ID images** (approve/reject), view all **private client notes** and **post-assignment cancellation reasons**, mark them as reviewed, and **suspend** problematic providers. | - Protected by global `APP_GUARD` + `@Roles('admin')`.<br>- **Overview & Directories:** `GET /v1/admin/overview` (live KPI counts), `GET /v1/admin/users` (paginated Clients/Providers w/ search & suspension filters), and `GET /v1/admin/posts` (paginated all posts across all 6 statuses; row click opens `GET /v1/posts/:id`).<br>- **Manual ID Verification:** `GET /v1/admin/verifications` lists pending providers; `GET /v1/admin/verifications/:id/document` streams the private ID photo (`Cache-Control: private, no-store`, never publicly exposed); `PATCH /v1/admin/verifications/:id` sets `verified` or `rejected` (with required `reason`) and queues `provider.verification_updated`.<br>- `GET /v1/admin/moderation` returns paginated `ADMIN_NOTES` and `POST_CANCELLATIONS` joined with client/provider details from `core_db`.<br>- `PATCH /v1/admin/users/:id/suspend` toggles `is_suspended`, **blocks admin self-suspension (`403 Forbidden`)**, and clears `refresh_token_hash` & `refresh_token_expires_at` (already-active jobs can still settle normally). |
| **US-14** | `P1` | **As an Admin**, I want to manage **Service Categories** (create, edit, enable/disable) so the platform supports the right errands. | - `@Roles('admin')` `POST /v1/categories` and `PATCH /v1/categories/:id`; invalidates Redis categories cache; unique slug `23505 -> 409 Conflict`. |

---

## 4. Essential System & UI/UX Diagrams

### 4.1 Use Case Diagram (Actors & Core Capabilities)

```mermaid
flowchart LR
    Guest["Guest Visitor"]
    Client["Client (Service Requester)"]
    Provider["Provider (Worker)"]
    Admin["Platform Admin"]

    subgraph Absher["Absher 3-Microservice Web Platform (MVP)"]
        UC1["Browse Service Categories & Landing Info"]
        UC2["Register (Dedicated Client/Provider Routes) & Log In"]
        UC3["Create Service Post (Category, Description, Map Pin, Max Price, Timing)"]
        UC4["Browse & Filter Open Service Posts Feed"]
        UC5["Submit Price Offer (<= Max Price)"]
        UC6["Compare Offers (Price, Rating, Jobs Completed, Profile)"]
        UC7["Accept Offer, Place Payment Hold & Unlock Contact / Pin"]
        UC8["Update Job Status (On the Way & In Progress)"]
        UC9["Cancel & Re-open (100% Refund vs 50/50 Split; Locked In Progress)"]
        UC10["Mark Job Done, Release Payment, Rate & Leave Admin-Only Note"]
        UC11["View Payment History / Provider Earnings & Receive Email Alerts"]
        UC12["Review Private Notes, Cancellation Logs & Suspend Providers"]
        UC13["Manage Service Categories"]
    end

    Guest --> UC1
    Guest --> UC2

    Client --> UC3
    Client --> UC6
    Client --> UC7
    Client --> UC9
    Client --> UC10
    Client --> UC11

    Provider --> UC4
    Provider --> UC5
    Provider --> UC7
    Provider --> UC8
    Provider --> UC11

    Admin --> UC12
    Admin --> UC13
```

---

### 4.2 Website Sitemap & User Flow Diagram (For UI/UX & Frontend)

```mermaid
flowchart TD
    Landing["Landing Page (Service Categories & How It Works)"] --> Auth["Sign Up (Client or Provider Tab) / Log In"]
    Auth --> RoleCheck{"User Role"}

    RoleCheck -- "Client" --> ClientDash["Client Dashboard (My Posts & Payment History)"]
    ClientDash --> CreatePost["Create Service Post (Category, Description Only, Map Pin, Max Price, ASAP Expiry or Date)"]
    CreatePost --> OpenPost["Post Detail View (Status: Open)"]
    OpenPost --> OffersList["Incoming Offers List (Price, Star Rating, Completed Jobs)"]
    OffersList --> ProvProfile["Provider Profile View (Bio, Rating, Jobs Count)"]
    OffersList --> ChooseOffer["Click Choose Offer & Confirm Hold"]
    ChooseOffer --> AssignedPost["Active Post View (Assigned -> On the Way -> In Progress, Phones Unlocked)"]
    AssignedPost --> CancelReopen["Cancel & Re-open Modal (100% Refund Assigned; 50/50 Split On the Way; Locked In Progress)"]
    CancelReopen --> OpenPost
    AssignedPost --> CompleteModal["Mark Job Done Modal (1-5 Star Rating + Optional Admin-Only Note)"]
    CompleteModal --> CompletedPost["Completed Post Archive"]

    RoleCheck -- "Provider" --> PostFeed["Open Service Posts Feed (Filter by Category, City, ASAP, Max Price)"]
    PostFeed --> PostView["Post Detail View (Client Phone & Exact Pin Hidden)"]
    PostView --> SubmitOffer["Submit Offer Form (Offered Price <= Max Price)"]
    SubmitOffer --> MyOffers["Provider Dashboard (Offers, Active Jobs & Earnings)"]
    MyOffers --> ActiveJob["Active Job View (Client Phone & Map Pin Unlocked + Depart & Start Buttons)"]
    RoleCheck -- "Provider" --> EditProfile["Provider Profile (Bio, Avatar, Rating & Jobs Stats)"]

    RoleCheck -- "Admin" --> AdminDash["Admin Moderation Dashboard"]
    AdminDash --> PrivateNotes["Private Client Notes & Cancellation Reasons Inbox"]
    PrivateNotes --> SuspendBtn["Suspend / Unsuspend Provider Account"]
    AdminDash --> ManageCats["Manage Service Categories"]
```

---

### 4.3 End-to-End Cross-Service Sequence Diagram (`Core` + `Payments` + `Redis/BullMQ` + `Notifications`)

```mermaid
sequenceDiagram
    actor C as Client Web
    participant GW as Nginx Gateway
    participant CORE as apps/core (core_db)
    participant PAY as apps/payments (payments_db)
    participant Q as Redis (BullMQ)
    participant NOTIF as apps/notifications
    actor P as Provider Web

    P->>GW: POST /v1/posts/{id}/offers
    GW->>CORE: Forward request (JWT verified)
    CORE->>CORE: Validate open, not expired, not suspended, offered_price <= max_price; save OFFER
    CORE->>Q: Enqueue notifications (offer.created)
    Q-->>NOTIF: Process email with retries + backoff + DLQ

    C->>GW: POST /v1/posts/{id}/offers/{offerId}/accept
    GW->>CORE: Forward request
    CORE->>CORE: Verify client owns post, open, not expired, provider not suspended
    CORE->>PAY: Sync POST /internal/payments/hold (INTERNAL_API_KEY + Idempotency-Key + 2s timeout)
    PAY-->>CORE: 201 Payment Held (status = held)
    CORE->>CORE: Local tx - Offer accepted, others rejected, Post assigned (assigned_at)
    Note right of CORE: If local tx fails, catch enqueues compensating refund_full!
    CORE->>Q: Enqueue notifications (offer.accepted)
    CORE-->>C: 200 PostResponseDto WITH Provider phone unlocked

    alt Client Cancels While Assigned (Before Departure)
        C->>GW: POST /v1/posts/{id}/cancel-and-reopen (reason)
        GW->>CORE: Local tx - Log POST_CANCELLATIONS, Offer cancelled, Post reopened
        CORE->>Q: Enqueue payment-settlements (refund_full, jobId=settle-{offerId})
        CORE->>Q: Enqueue notifications (post.cancelled)
        Q-->>PAY: Settle 100% client refund (attempts=3, exponential backoff)
    else Provider Departs (on_the_way) then Client Cancels
        P->>GW: POST /v1/posts/{id}/depart
        GW->>CORE: Set status = on_the_way, departed_at = NOW()
        CORE->>Q: Enqueue notifications (provider.departed)
        C->>GW: POST /v1/posts/{id}/cancel-and-reopen (reason)
        GW->>CORE: Local tx - Log POST_CANCELLATIONS (on_the_way), Offer cancelled, Post reopened
        CORE->>Q: Enqueue payment-settlements (split_50_50, jobId=settle-{offerId})
        CORE->>Q: Enqueue notifications (post.cancelled)
        Q-->>PAY: Settle 50% provider payout + 50% client refund
    else Provider Works (in_progress, Cancel Locked) and Client Completes
        P->>GW: POST /v1/posts/{id}/start
        GW->>CORE: Set status = in_progress, started_at = NOW() (cancel now 409)
        C->>GW: POST /v1/posts/{id}/complete (rating 1-5 + optional privateNote)
        GW->>CORE: Local tx - Post completed, insert REVIEWS & ADMIN_NOTES, updateStats(avg, count)
        CORE->>Q: Enqueue payment-settlements (release minus PLATFORM_FEE_PERCENT)
        CORE->>Q: Enqueue notifications (job.completed)
        Q-->>PAY: Settle release (provider payout + platform fee)
    end
```

---

### 4.4 Job Post Lifecycle State Diagram & Cancellation / Payment Hold Matrix

```mermaid
stateDiagram-v2
    [*] --> Open : Client creates post with category, description, map pin, max price, and timing

    Open --> Assigned : Client accepts offer, payments holds funds, and both phones unlock
    Open --> Cancelled : Client permanently cancels open post

    Assigned --> Open : Client cancels before departure, 100 percent refund queued, phones re-hidden
    Assigned --> OnTheWay : Provider leaves place, stamps departed_at, enables 50 percent cancel protection
    Assigned --> Completed : Client marks done, payment release queued, rating and optional admin note saved

    OnTheWay --> Open : Client cancels while provider on the way, 50-50 split queued, phones re-hidden
    OnTheWay --> InProgress : Provider arrives and starts job, stamps started_at, locks cancellation
    OnTheWay --> Completed : Client marks done directly, payment release queued

    InProgress --> Completed : Job finished, payment release queued, rating and optional admin note saved

    Completed --> [*]
    Cancelled --> [*]
```

*(Note on ASAP Expiry: Open posts with `expires_at <= NOW()` are automatically filtered out of the provider feed and rejected with `409 Conflict` on new offers/acceptances — avoiding DB rollback traps and cron drift; `PostResponseDto` exposes computed `isExpired: boolean` for the client's dashboard.)*

#### Status, Cancellation & Payment Hold Matrix (Backend Enforcement Spec)

| `JOB_POSTS.status` | Meaning | Client Cancel Allowed? | `apps/payments` Outcome (`PAYMENTS.status`) | Counterparty Phones & Map Pin Visible? | Timestamp Stamped |
| :--- | :--- | :---: | :--- | :---: | :--- |
| **`open`** | Live on provider feed (`expires_at IS NULL OR expires_at > NOW()`) | **Yes** (permanent cancel) | No payment hold yet | No *(Owner sees own data)* | `created_at` |
| **`assigned`** | Offer accepted; money held; provider has **not** left yet | **Yes — Cancel & Re-open** (mandatory reason) | **`refunded_full`** via BullMQ (100% back to Client) | **Yes (Both)** | `assigned_at` |
| **`on_the_way`** | Provider tapped *"Left my place / On the way"* | **Yes — Cancel & Re-open** (mandatory reason) | **`split_50_50`** via BullMQ (50% Provider, 50% Client) | **Yes (Both)** | `departed_at` |
| **`in_progress`** | Provider arrived and started doing the errand | **NO — Locked (`409 Conflict`)** | Stays **`held`** until completed | **Yes (Both)** | `started_at` |
| **`completed`** | Job done, public star rating (+ optional Admin note) saved | No *(Terminal)* | **`released`** via BullMQ (minus `PLATFORM_FEE_PERCENT`) | No (re-hidden) | `completed_at` |
| **`cancelled`** | Permanently cancelled by client while `open` | No *(Terminal)* | None | No | `cancelled_at` |

> [!TIP]
> **Anti-Abuse Protection:** Recording `assigned_at`, `departed_at`, `post_status_at_cancel`, and the client's mandatory cancellation `reason` lets the Admin immediately catch a dishonest provider who taps `on_the_way` 3 seconds after assignment just to farm a 50% cancellation payout — Admin marks the incident reviewed and **suspends** the abusive provider.

---

### 4.5 Offer (Bid) Lifecycle State Diagram

```mermaid
stateDiagram-v2
    [*] --> Pending : Provider submits offer at or below max price

    Pending --> Accepted : Client chooses offer, payment held, and both phones unlock
    Pending --> Rejected : Client declines offer, chooses another offer, or cancels post

    Accepted --> Cancelled : Client cancels and re-opens post with mandatory reason

    Rejected --> [*]
    Cancelled --> [*]
```

---

### 4.6 Database ERDs — Strict DB-per-Service (`core_db` + `payments_db` + `notifications_db`)

> [!IMPORTANT]
> **Database Engineering Standards (`nestjs-universe`):**
> - **True DB-per-Service:** `core_db` (owned exclusively by `apps/core`), `payments_db` (owned exclusively by `apps/payments`), and `notifications_db` (owned exclusively by `apps/notifications`) run as **3 separate PostgreSQL databases** (inside 1 lightweight Postgres Docker container locally) with **zero cross-DB foreign keys or cross-DB SQL queries**.
> - **PostgreSQL Native Types:** `uuid` PKs, `text` strings + `CHECK` constraints, `timestamptz`, `numeric(12,2)` for money, `onDelete: 'RESTRICT'` default, `synchronize: false` (versioned TypeORM migrations + deterministic UUID idempotent seeders per database).

#### Database 1: `core_db` (Owned by `apps/core` — 8 Tables)

```mermaid
erDiagram
    USERS ||--o| PROVIDER_PROFILES : "has profile"
    SERVICE_CATEGORIES ||--o{ JOB_POSTS : "classifies"
    USERS ||--o{ JOB_POSTS : "creates as client"
    USERS ||--o{ JOB_POSTS : "assigned as provider"
    JOB_POSTS ||--o{ OFFERS : "receives"
    USERS ||--o{ OFFERS : "submits as provider"
    JOB_POSTS ||--o{ POST_CANCELLATIONS : "logs reopen cancels"
    OFFERS ||--o| POST_CANCELLATIONS : "cancelled in"
    USERS ||--o{ POST_CANCELLATIONS : "cancelled by client"
    USERS ||--o{ POST_CANCELLATIONS : "affected provider"
    JOB_POSTS ||--o| REVIEWS : "rated by"
    USERS ||--o{ REVIEWS : "rates"
    USERS ||--o{ REVIEWS : "receives rating"
    JOB_POSTS ||--o| ADMIN_NOTES : "has private note"
    USERS ||--o{ ADMIN_NOTES : "submitted by client"
    USERS ||--o{ ADMIN_NOTES : "about provider"

    USERS {
        uuid id PK
        text full_name
        text email UK "stored lowercase trimmed"
        text phone UK "counterparty revealed ONLY while active"
        text password_hash "bcrypt cost >= 10, never in DTOs"
        text refresh_token_hash "nullable, indexed, SHA-256 hex digest"
        timestamptz refresh_token_expires_at "nullable, verified on refresh"
        text role "CHECK: client, provider, admin"
        text city
        text avatar_url "nullable"
        boolean is_suspended "default false, blocks new offers and accepts"
        timestamptz created_at
    }

    PROVIDER_PROFILES {
        uuid id PK
        uuid user_id FK "UNIQUE 1-to-1 with USERS"
        text bio "nullable"
        text verification_status "CHECK: unverified, pending, verified, rejected"
        text id_document_url "nullable, private storage filename only"
        text verification_rejection_reason "nullable, set when Admin rejects ID"
        numeric avg_rating "NUMERIC 3,2 default 0"
        int completed_jobs_count "default 0"
        timestamptz updated_at
    }

    SERVICE_CATEGORIES {
        uuid id PK
        text name_ar
        text name_en
        text slug UK
        text icon_name
        boolean is_active "default true"
    }

    JOB_POSTS {
        uuid id PK
        uuid client_id FK "indexed"
        uuid category_id FK "indexed"
        uuid assigned_provider_id FK "nullable, indexed, reset on reopen"
        text description "required, no custom title; card uses category"
        text city
        text area "visible on public feed"
        text exact_address "nullable, counterparty revealed ONLY while active"
        numeric latitude "NUMERIC 9,6 nullable, revealed ONLY while active"
        numeric longitude "NUMERIC 9,6 nullable, revealed ONLY while active"
        numeric max_price "NUMERIC 12,2 CHECK > 0"
        text timing_type "CHECK: asap, scheduled"
        timestamptz scheduled_at "required if scheduled, null if asap"
        timestamptz expires_at "required future expiry if asap, null if scheduled"
        text status "CHECK: open, assigned, on_the_way, in_progress, completed, cancelled"
        timestamptz assigned_at "nullable, reset on reopen"
        timestamptz departed_at "nullable, reset on reopen, triggers 50 pct cancel rule"
        timestamptz started_at "nullable, locks cancellation once in_progress"
        timestamptz completed_at "nullable"
        timestamptz cancelled_at "nullable, permanent cancel while open"
        timestamptz created_at
    }

    OFFERS {
        uuid id PK
        uuid post_id FK "indexed, partial UK when accepted"
        uuid provider_id FK "indexed, partial UK with post_id when active"
        numeric offered_price "NUMERIC 12,2 CHECK > 0 and service enforces <= max_price"
        text note "nullable"
        text status "CHECK: pending, accepted, rejected, cancelled"
        timestamptz created_at
    }

    POST_CANCELLATIONS {
        uuid id PK
        uuid post_id FK "indexed"
        uuid offer_id FK "UNIQUE"
        uuid client_id FK "indexed"
        uuid provider_id FK "indexed"
        text post_status_at_cancel "CHECK: assigned, on_the_way"
        text reason "mandatory non-empty reason"
        text admin_status "CHECK: unread, reviewed, action_taken"
        text admin_action_log "nullable"
        timestamptz created_at
    }

    REVIEWS {
        uuid id PK
        uuid post_id FK "UNIQUE 1 review per completed post"
        uuid client_id FK "indexed"
        uuid provider_id FK "indexed"
        int rating "CHECK BETWEEN 1 AND 5"
        timestamptz created_at
    }

    ADMIN_NOTES {
        uuid id PK
        uuid post_id FK "UNIQUE strictly admin-only table"
        uuid client_id FK "indexed"
        uuid provider_id FK "indexed"
        text note_text
        text admin_status "CHECK: unread, reviewed, action_taken"
        text admin_action_log "nullable"
        timestamptz created_at
    }
```

#### Database 2: `payments_db` (Owned by `apps/payments` — 1 Isolated Financial Table)

```mermaid
erDiagram
    PAYMENTS {
        uuid id PK
        uuid post_id "plain UUID ref, indexed, NO cross-DB FK"
        uuid offer_id UK "plain UUID ref, UNIQUE 1-to-1 per accepted offer"
        uuid client_id "plain UUID ref, indexed"
        uuid provider_id "plain UUID ref, indexed"
        text idempotency_key UK "prevents duplicate holds on retry"
        numeric total_amount "NUMERIC 12,2 CHECK > 0"
        numeric provider_payout_amount "NUMERIC 12,2 default 0"
        numeric client_refund_amount "NUMERIC 12,2 default 0"
        numeric platform_fee_amount "NUMERIC 12,2 default 0"
        text status "CHECK: held, released, refunded_full, split_50_50"
        timestamptz held_at
        timestamptz settled_at "nullable"
    }
```

#### Database 3: `notifications_db` (Owned by `apps/notifications` — 1 Isolated Bell Inbox Table)

```mermaid
erDiagram
    NOTIFICATIONS {
        uuid id PK
        text event_id UK "idempotent key matching BullMQ eventId"
        uuid user_id "plain UUID ref, indexed"
        text type "CHECK: offer.created, offer.accepted, provider.departed, post.cancelled, job.completed, provider.verification_updated"
        text title
        text body
        uuid post_id "nullable plain UUID ref for FE deep-link"
        boolean is_read "default false"
        timestamptz read_at "nullable"
        timestamptz created_at
    }
```

#### Mandatory Constraints & Indexes (In Each Service's Initial Migration)
- **`core_db` (`InitCore` Migration):**
  - **Concurrency & Uniqueness (`PG 23505 -> 409`):**
    - `CREATE UNIQUE INDEX uq_one_accepted_offer_per_post ON offers (post_id) WHERE status = 'accepted';`
    - `CREATE UNIQUE INDEX uq_one_active_offer_per_provider_post ON offers (post_id, provider_id) WHERE status IN ('pending', 'accepted');`
    - `UNIQUE` constraints on `users(email)`, `users(phone)`, `provider_profiles(user_id)`, `reviews(post_id)`, `admin_notes(post_id)`, and `post_cancellations(offer_id)`.
  - **Integrity `CHECK`s:** `max_price > 0`, `offered_price > 0`, `rating BETWEEN 1 AND 5`, timing consistency `CHECK ((timing_type = 'asap' AND expires_at IS NOT NULL AND scheduled_at IS NULL) OR (timing_type = 'scheduled' AND scheduled_at IS NOT NULL AND expires_at IS NULL))`, map-pin consistency `CHECK ((latitude IS NULL AND longitude IS NULL) OR (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180))`, and status/role `CHECK`s.
  - **Partial Feed & Moderation Indexes (with `id DESC` tie-breaker):**
    - `idx_job_posts_open_cat_city ON job_posts (category_id, city, created_at DESC, id DESC) WHERE status = 'open'`
    - `idx_job_posts_open_city ON job_posts (city, created_at DESC, id DESC) WHERE status = 'open'`
    - `idx_admin_notes_unread ON admin_notes (created_at DESC, id DESC) WHERE admin_status = 'unread'`
    - `idx_post_cancellations_unread ON post_cancellations (created_at DESC, id DESC) WHERE admin_status = 'unread'`
    - `idx_provider_profiles_verification_pending ON provider_profiles (updated_at DESC, id DESC) WHERE verification_status = 'pending'`
  - **Child FK & Auth Indexes:** `users(refresh_token_hash) WHERE refresh_token_hash IS NOT NULL`, `job_posts(client_id)`, `job_posts(category_id)`, `job_posts(assigned_provider_id)`, `offers(post_id)`, `offers(provider_id)`, `post_cancellations(post_id)`, `post_cancellations(client_id)`, `post_cancellations(provider_id)`, `reviews(client_id)`, `reviews(provider_id)`, `admin_notes(client_id)`, `admin_notes(provider_id)`.
- **`payments_db` (`InitPayments` Migration):**
  - **Uniqueness:** `UNIQUE(offer_id)` and `UNIQUE(idempotency_key)`.
  - **Conservation-of-Money `CHECK`:** `CHECK (total_amount > 0 AND provider_payout_amount >= 0 AND client_refund_amount >= 0 AND platform_fee_amount >= 0 AND (status = 'held' OR provider_payout_amount + client_refund_amount + platform_fee_amount = total_amount))`.
  - **Query Indexes:** `payments(post_id)`, `payments(client_id, held_at DESC)`, `payments(provider_id, held_at DESC)`.
- **`notifications_db` (`InitNotifications` Migration):**
  - **Uniqueness:** `UNIQUE(event_id)` (prevents duplicate bell items on BullMQ retries).
  - **Query Indexes:** `idx_notifications_user_created ON notifications (user_id, created_at DESC, id DESC)` and partial `idx_notifications_user_unread ON notifications (user_id) WHERE is_read = false`.

---

### 4.7 Final 3-Microservice System Architecture Diagram

```mermaid
flowchart TB
    subgraph Clients["Responsive Web Frontend (React or Next.js + Tailwind + Leaflet/OSM Map Pin)"]
        WebApp["Client Portal · Provider Portal · Admin Console"]
    end

    GW["Nginx API Gateway (:8080) - Routes /v1/* & Blocks /internal/*"]

    subgraph Monorepo["NestJS Monorepo (Shared libs/common + libs/contracts)"]
        subgraph CoreSvc["Service 1: apps/core (:3001) - 5-Layer One-Way Module DAG"]
            CoreMods["Users · Categories · Providers · Auth · Posts · Offers · Reviews · Admin · Health"]
        end

        subgraph PaySvc["Service 2: apps/payments (:3002)"]
            PayHTTP["HTTP: /v1/payments/* & /internal/payments/hold (API Key + Idempotency-Key)"]
            PayWorker["BullMQ Worker: payment-settlements (Retries + Backoff + DLQ)"]
        end

        subgraph NotifSvc["Service 3: apps/notifications (:3003)"]
            NotifHTTP["HTTP: /v1/notifications/* & Health"]
            NotifWorker["BullMQ Worker: notifications (Retries + Backoff + DLQ)"]
        end
    end

    subgraph Infra["Infrastructure (docker-compose.yml)"]
        CoreDB[("PostgreSQL: core_db (8 Tables)")]
        PayDB[("PostgreSQL: payments_db (PAYMENTS)")]
        NotifDB[("PostgreSQL: notifications_db (NOTIFICATIONS)")]
        Redis[("Redis (Categories Cache + 2 Isolated BullMQ Queues)")]
        Mail["Mailpit (Local) / SMTP (Prod)"]
    end

    WebApp -- "HTTPS /v1/*" --> GW
    GW -- "/v1/auth, /users, /providers, /categories, /posts, /offers, /admin" --> CoreMods
    GW -- "/v1/payments/*" --> PayHTTP
    GW -- "/v1/notifications/*" --> NotifHTTP

    CoreMods --> CoreDB
    CoreMods -- "Sync HTTP Hold (2s timeout)" --> PayHTTP
    CoreMods -- "Cache Categories + Enqueue Jobs" --> Redis

    PayHTTP --> PayDB
    PayWorker --> PayDB
    NotifHTTP --> NotifDB
    NotifWorker --> NotifDB
    Redis -- "Queue: payment-settlements" --> PayWorker
    Redis -- "Queue: notifications" --> NotifWorker
    NotifWorker --> Mail
```

---

### 4.8 Locked NestJS Monorepo Structure (`absher-backend/`)

```text
absher-backend/
├── .env.example                            # Shared env placeholders (DATABASE_URLs, REDIS_URL, JWT_SECRET, INTERNAL_API_KEY, PLATFORM_FEE_PERCENT)
├── .github/workflows/ci.yml                # Automated lint, build, unit + integration tests, and deploy
├── Dockerfile                              # Multi-stage Node LTS build (USER node, exec CMD ["node", ...], .dockerignore)
├── .dockerignore                           # Excludes node_modules, dist, coverage, .git, .env*
├── docker-compose.yml                      # Runs nginx, core, payments, notifications, postgres (3 DBs), redis (--appendonly yes), mailpit
├── nginx/nginx.conf                        # Single /v1/* entry point (/v1/payments/* -> :3002, /v1/notifications/* -> :3003, /v1/* -> :3001); blocks /internal/*
├── nest-cli.json                           # Monorepo mode + @nestjs/swagger CLI plugin
├── package.json
├── tsconfig.json
│
├── libs/
│   ├── common/                             # Cross-cutting HTTP & Security infrastructure shared by all apps
│   │   ├── configure-app.ts                # /v1 prefix, helmet(), compression(), CORS, ValidationPipe, HttpErrorFilter, TimingInterceptor, shutdown hooks
│   │   ├── http-error.filter.ts            # Unified error envelope + PG 23505 -> 409 Conflict
│   │   ├── timing.interceptor.ts           # RxJS finalize() latency logging
│   │   ├── validation-exception.factory.ts # Structured field errors
│   │   ├── dto/error-response.dto.ts       # Shared Swagger 4xx error schema
│   │   └── guards/                         # JwtAuthGuard, RolesGuard, InternalApiKeyGuard, @Public(), @Roles(), @CurrentUser()
│   └── contracts/                          # Shared Queue constants & TypeScript event/internal HTTP interfaces ONLY
│       ├── queues.ts                       # PAYMENT_SETTLEMENTS_QUEUE, NOTIFICATIONS_QUEUE
│       ├── payment.contracts.ts            # HoldPaymentRequest, SettlePaymentJob
│       └── notification.contracts.ts       # NotificationJob payloads
│
└── apps/
    ├── core/                               # Service 1 (:3001) — owns core_db (8 tables)
    │   └── src/
    │       ├── main.ts                     # Bootstraps core + Swagger at /docs
    │       ├── core.module.ts              # Joi env validation, TypeORM (core_db, synchronize=false, migrationsRun=false), Redis/BullMQ producer
    │       ├── app.module.ts               # Imports CoreModule + 8 feature modules + HealthModule + global APP_GUARDs
    │       ├── config/                     # env.validation.ts, database.config.ts, jwt.config.ts, redis.config.ts
    │       ├── database/                   # data-source.ts, seed.ts (5 spec services + demo users), migrations/InitCore.ts
    │       ├── health/                     # @Public() GET /v1/health/live & /v1/health (Postgres + Redis ping)
    │       ├── users/                      # Layer 1 — USERS table
    │       ├── categories/                 # Layer 1 — SERVICE_CATEGORIES table (5 spec services) + fail-open Redis cache-aside
    │       ├── providers/                  # Layer 2 — PROVIDER_PROFILES table (updateStats helper)
    │       ├── auth/                       # Layer 2 — register/client, register/provider, login, refresh, logout, Redis-backed @nestjs/throttler
    │       ├── posts/                      # Layer 3 — JOB_POSTS table (GET /mine ABOVE /:id!, offersCount in DTO, depart, start)
    │       ├── offers/                     # Layer 4 — OFFERS, POST_CANCELLATIONS (bid, decline, accept+hold, cancel-reopen) + BullMQ publisher
    │       ├── reviews/                    # Layer 4 — REVIEWS, ADMIN_NOTES (computes AVG/COUNT -> providersService.updateStats + queues release)
    │       └── admin/                      # Layer 5 — Moderation inbox & suspend (no own tables; blocks self-suspend 403)
    │
    ├── payments/                           # Service 2 (:3002) — owns payments_db (PAYMENTS table)
    │   └── src/
    │       ├── main.ts                     # Bootstraps payments HTTP (global prefix 'v1' excluding 'internal/payments/hold') + BullMQ worker + Swagger /docs
    │       ├── app.module.ts               # Joi validation, TypeORM (payments_db, synchronize=false, migrationsRun=false), BullMQ worker, Health
    │       ├── database/                   # data-source.ts, migrations/InitPayments.ts
    │       ├── payments.controller.ts      # GET /v1/payments/mine, GET /v1/payments/earnings, POST /internal/payments/hold
    │       ├── payments.service.ts         # Idempotent hold, exact minor-unit 50/50 split & PLATFORM_FEE_PERCENT release
    │       ├── settlements.processor.ts    # @Processor(PAYMENT_SETTLEMENTS_QUEUE) WorkerHost (attempts=3, exp backoff, DLQ)
    │       └── entities/payment.entity.ts
    │
    └── notifications/                      # Service 3 (:3003) — owns notifications_db (NOTIFICATIONS table)
        └── src/
            ├── main.ts                     # Bootstraps notifications HTTP + BullMQ worker + Swagger /docs (enableShutdownHooks)
            ├── app.module.ts               # Joi validation, TypeORM (notifications_db, synchronize=false, migrationsRun=false), BullMQ worker, Mailer, Health
            ├── database/                   # data-source.ts, migrations/InitNotifications.ts
            ├── entities/notification.entity.ts
            ├── notifications.controller.ts # GET /v1/notifications, PATCH /v1/notifications/:id/read, POST /v1/notifications/read-all
            ├── notifications.service.ts    # Idempotent event_id insert + unreadCount & paginated bell inbox queries
            ├── notifications.processor.ts  # @Processor(NOTIFICATIONS_QUEUE) WorkerHost (persist bell row + send email, attempts=3, exp backoff, DLQ)
            └── mailer.service.ts           # Nodemailer adapter (Mailpit locally / SMTP in prod)
```

> [!TIP]
> **`nestjs-universe` Initial Setup Guardrails:**
> - **ESM vs. CommonJS:** Decide module mode on Commit #1 — under Native ESM (`"type": "module"`), append `.js` to all relative imports and wrap every TypeORM relation property in `Relation<T>` (`import type { Relation } from 'typeorm'`); under CommonJS, omit `.js`.
> - **Never auto-migrate on boot:** Keep `synchronize: false` AND `migrationsRun: false` in all 3 services (`apps/core`, `apps/payments`, `apps/notifications`); run `migration:run` once pre-rollout before starting containers.
> - **Persistent Redis:** Always start Redis with `--appendonly yes` in `docker-compose.yml` so queued `payment-settlements` and `notifications` jobs survive restarts.
> - **Global Prefix Exclusion in `apps/payments`:** Call `app.setGlobalPrefix('v1', { exclude: ['internal/payments/hold'] })` so internal calls hit `http://payments:3002/internal/payments/hold` cleanly.

---

## 5. Alignment with the 8-Point Back-End Grading Rubric

| # | Grading Criterion | Exact Implementation in This Architecture |
| :---: | :--- | :--- |
| **1** | **API Design** | `/v1` global prefix, contract-first [openapi.yaml](file:///c:/devlab/mylab/project-absher/openapi.yaml) + Swagger `/docs` (`@nestjs/swagger` plugin) with `Location` headers on `201` and shared `ErrorResponseDto`, global `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })`, unified `HttpErrorFilter` (`PG 23505 -> 409`), explicit Response DTOs. |
| **2** | **Architecture & Design** | **3 isolated microservices** (`core`, `payments`, `notifications`) + **Nginx Gateway** + shared `libs/common` & `libs/contracts`; strict 5-layer one-way DAG inside `core` (service-only exports, zero `forwardRef()`); Saga compensation, `Idempotency-Key`, `X-Correlation-Id` propagation, and transient-only retries (never `4xx`). |
| **3** | **Performance & Scalability** | Partial feed & moderation indexes (`WHERE status = 'open'` / `unread`), child-FK B-tree indexes, bounded pagination with `id DESC` tie-breakers & sort whitelists, single SQL `GROUP BY` for `offersCount` (zero N+1), **fail-open Redis cache-aside** on Categories (DB-first invalidation), `compression()`, and `TimingInterceptor` latency logs. |
| **4** | **Background Processing** | **Persistent Redis (`--appendonly yes`) + `@nestjs/bullmq`** with **2 workload-isolated queues** (`payment-settlements` → `apps/payments`, `notifications` → `apps/notifications`), `attempts: 3`, exponential backoff (`1s -> 2s -> 4s`), deterministic `jobId` idempotency, catch-log-rethrow, and `@OnWorkerEvent('failed')` DLQ logging. |
| **5** | **Database Engineering** | **Strict DB-per-Service** (`core_db` + `payments_db`), PostgreSQL native types (`uuid`, `text` + `CHECK`, `timestamptz`, `numeric(12,2)`), conservation-of-money `CHECK` constraint, `synchronize: false` & `migrationsRun: false` with pre-rollout versioned TypeORM migrations, deterministic UUID seeders, and `dataSource.transaction(manager)`. |
| **6** | **Security Engineering** | Fail-closed global `APP_GUARD` (`JwtAuthGuard` + `RolesGuard`), `@Public()` / `@Roles()` via `getAllAndOverride`, zero client-supplied `role` on signup, `bcrypt` + uniform `401` login, `15m` JWT + `HttpOnly; SameSite=Lax` cookie SHA-256 refresh token + expiry + `204` logout revocation, `helmet()`, **Redis-backed `@nestjs/throttler`** on `/v1/auth/*`, Nginx blocks `/internal/*` + `INTERNAL_API_KEY` (`Boolean(expected)` check), anti-oracle uniform `404`, and strict counterparty phone/map-pin DTO hiding. |
| **7** | **Testing & Quality** | Focused **Unit Tests** (`Test.createTestingModule` + `getRepositoryToken`, mocking boundaries only: 50/50 split rounding math, `offered_price <= max_price`, phone/pin DTO privacy) + **Supertest Integration/E2E Tests** reusing shared `configureApp(app)` against dedicated test DBs (`core_test`, `payments_test`) with `fileParallelism: false`, `TRUNCATE ... RESTART IDENTITY CASCADE` in `beforeEach`, and `afterAll` close. |
| **8** | **CI/CD Pipeline** | Multi-stage Node LTS `Dockerfile` (non-root `USER node`, exec-form `CMD ["node", ...]`, `.dockerignore`), `docker-compose.yml` (`nginx`, `core`, `payments`, `notifications`, `postgres`, `redis --appendonly yes`, `mailpit`), `@nestjs/terminus` process-only `/v1/health/live` & DB/Redis `/v1/health`, pre-rollout `migration:run`, and `.github/workflows/ci.yml` (cheapest-first: `npm ci` → `format:check` → `lint:check` → `build` → unit tests → gated Postgres integration job → deploy). |

---

## 6. Open Decisions Handoff — For the UI/UX Team

> [!TIP]
> Share this table with your **2 UI/UX designers** (and Frontend team) so they can finalize UX details before wireframes lock. Safe defaults are noted so Backend is never blocked!

| # | Decision Topic | Question for UI/UX Team | Suggested Safe Default (If Unsure) |
| :---: | :--- | :--- | :--- |
| **UX-1** | **Offer Edit / Withdraw** | Can a Provider **edit or withdraw** their `Pending` offer before the Client picks someone? | Keep offers **locked once submitted** for cleanest MVP (add `withdraw` only if UI/UX specifically needs it). |
| **UX-2** | **Completion Trigger** | Does the **Client** directly click *"Mark Done & Rate"*, OR does the **Provider** click *"Mark Work Done"* first to notify the Client to confirm & rate? | **Client clicks directly** for simplest MVP; optionally add a *"Notify Client I'm Done"* button for Providers. |
| **UX-3** | **Payment Hold & 50% Penalty UI** | Payment is **held on offer acceptance** (simulated escrow in `apps/payments`): should the UI show a quick **Hold Confirmation Modal** + an explicit **"50% fee applies if cancelled after provider is on the way"** warning? | **Instant Hold Confirmation Modal** + clear 50% warning inside Cancel Modal when `on_the_way`. |
| **UX-4** | **Provider Verification Gate** | **LOCKED:** Manual Admin ID verification is a **hard gate** (`403` on bidding until Admin approves the provider's uploaded ID photo). Unverified providers can still browse open posts and upload/re-upload their ID. | **Locked — Hard Gate + Private ID Upload (`<= 5MB` JPEG/PNG/WebP)** |
| **UX-5** | **Provider Rating Visibility** | On their own dashboard, does a Provider see **only their overall star average** (more private for clients), or individual per-job star scores? *(Note: Written notes are ALWAYS Admin-only.)* | Show **overall average + total completed jobs** only. |
| **UX-6** | **Map Pin Requirement & ASAP Expiry Picker** | Location uses **City + Area dropdown + Leaflet Map Pin** (pin hidden until offer accepted): should dropping a map pin be **required** or **optional**? And should ASAP expiry offer quick presets (`1h / 3h / 6h / Custom`)? | **Optional map pin** (with *"Use My Location"* button) + quick ASAP expiry presets (`1h / 3h / 6h / Custom`). |
| **UX-7** | **Re-opened Post Edge Case** | When a Client **Cancels & Re-opens** a post: (a) Can the previously cancelled provider bid again on that same post? (b) Should previously `rejected` offers stay rejected or re-open? | **(a) Block the cancelled provider** (via `POST_CANCELLATIONS` check in `OffersService`) from re-bidding on that post; **(b) Keep old rejected offers closed**. |
| **UX-8** | **Contact UX & Language** | Should unlocked phone cards include 1-click **Call (`tel:`)** & **WhatsApp (`wa.me`)** buttons? Will the website be **Arabic (RTL)**, **English (LTR)**, or bilingual? | Include **Call + WhatsApp** quick buttons; decide RTL/LTR up front before Frontend scaffolding. |
