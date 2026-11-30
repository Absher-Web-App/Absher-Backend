# PR #4 (`feat/be2-core-notifications`) — Code Review Fixes Prompt

> **For:** BE-2 (`abdullah-ald` / coding agent)
> **Branch:** `feat/be2-core-notifications` (PR #4 into `dev`)
> **Base status:** `origin/dev` has been restored to `73ba1c3` (PR #1 merge).

---

## 1. Git & Branch Setup (Read First)

1. Stay on `feat/be2-core-notifications`. **Do NOT delete, force-push, or recreate `dev` or `main`.**
2. Sync with `origin/dev` cleanly before making changes:
   ```bash
   git fetch origin
   git merge origin/dev   # should already be up-to-date (73ba1c3)
   ```
3. Commit all fixes below to `feat/be2-core-notifications` and run:
   ```bash
   git push origin feat/be2-core-notifications
   ```
   (Pushing will also refresh GitHub's PR #4 diff so it shows only your BE-2 commits.)

---

## 2. Hard Boundaries (Do Not Break)

- **Never edit BE-1 or BE-3 files:** `apps/core/src/categories/`, `apps/core/src/admin/`, `apps/core/src/offers/`, `apps/core/src/reviews/`, `apps/payments/`, `docker-compose.yml`, `nginx/`, `Dockerfile`, `.dockerignore`, `.github/workflows/ci.yml`, `libs/`.
  - *Note:* BE-3 will update `Dockerfile` after PR #4 merges to compile `apps/notifications/tsconfig.cli.json` into `dist-cli/`. Do not touch `Dockerfile` in this PR.
- **Keep all 17 frozen helper signatures intact** (`UsersService`, `PostsService`, `ProvidersService` per `BE_2_CORE_AUTH_POSTS.md` §2.2).

---

## 3. Must-Fix Items (Blocking)

### 3.1 Remove unspec'd `notification_outbox` table & polling relay; enqueue `provider.departed` directly
- **Why:** `BACKEND_GUIDE.md` (§1, §3) locks `core_db` to **8 tables** (`BE_2_CORE_AUTH_POSTS.md` §1 limits BE-2 to `USERS`, `PROVIDER_PROFILES`, `JOB_POSTS` + **Zero Business Invention Rule**). `BE_2_CORE_AUTH_POSTS.md` §1 (`departForPost`) & `BACKEND_GUIDE.md` §1 specify that `POST /v1/posts/:id/depart` enqueues `provider.departed` directly onto `NOTIFICATIONS_QUEUE`. Also, `PostsModule` currently overrides `CoreModule`'s `BullModule.forRootAsync` connection with `BullModule.registerQueueAsync({ connection: redis })`, forcing BullMQ onto the shared `REDIS` client (`enableOfflineQueue: false`, `maxRetriesPerRequest: 1`).
- **What to do:**
  1. Delete `apps/core/src/database/migrations/1764200000002-CreateNotificationOutbox.ts` and remove it from `apps/core/src/database/data-source.ts`.
  2. Delete `apps/core/src/posts/post-notification-relay.service.ts` and `apps/core/src/posts/post-notification-relay.service.spec.ts`.
  3. In `apps/core/src/posts/posts.module.ts`, remove `PostNotificationRelay` and replace `BullModule.registerQueueAsync({ inject: [REDIS], useFactory: (redis) => ({ connection: redis }) })` with `BullModule.registerQueue({ name: NOTIFICATIONS_QUEUE })` so it inherits `CoreModule`'s `BullModule.forRootAsync` connection and `defaultJobOptions` (`attempts: 3`, exponential `1000ms` backoff, `removeOnFail: false`).
  4. In `apps/core/src/posts/posts.service.ts` (`advance` / `depart`), inject `@InjectQueue(NOTIFICATIONS_QUEUE)` and enqueue the `provider.departed` `NotificationJob` directly with deterministic `jobId: \`notify-${eventId}\`` after the DB status transition commits (keeping `departForPost` fast and spec-compliant; add a unit test if appropriate).
  5. Update `README.md` if it mentions the removed outbox table/migration.

### 3.2 Fix single-table ownership in `AuthService`
- **Why:** `nestjs-universe/SKILL.md` §2 & `BACKEND_GUIDE.md` §2 require each module to own its table via `TypeOrmModule.forFeature([Entity])` and interact with sibling modules **only through exported services**.
- **Files:** `apps/core/src/auth/auth.service.ts`, `apps/core/src/users/users.service.ts`, `apps/core/src/providers/providers.service.ts`
- **What to do:**
  - Stop importing `User` / `ProviderProfile` entities or calling `this.db.getRepository(User)` and `manager.insert(ProviderProfile, ...)` directly inside `AuthService`.
  - Inject `UsersService` and `ProvidersService` into `AuthService` and add/use clean service methods on `UsersService` (e.g., lookup by email/id, create user with optional `EntityManager`, update refresh session) and `ProvidersService` (e.g., create initial `'unverified'` profile with optional `EntityManager`), passing `manager` inside `dataSource.transaction(async (manager) => ...)` for atomic `registerProvider`.

### 3.3 Fix owner location visibility in `PostsService.toPostResponseDto`
- **Why:** `PRD.md` §5.2 & `openapi.yaml` ("Owners always see their own data") require the post owner to see their own address/coordinates, whereas `BE_2_CORE_AUTH_POSTS.md` §1 restricts `counterpartyPhone` (and provider access to `exactAddress`, `latitude`, `longitude`) to active statuses (`assigned`, `on_the_way`, `in_progress`). Currently `PostsService.toPostResponseDto` sets `reveal = active && (owner || assigned)`, hiding `exactAddress`, `latitude`, and `longitude` from the owning client when the post is `open`, `completed`, or `cancelled`.
- **Files:** `apps/core/src/posts/posts.service.ts`, `apps/core/src/posts/posts.service.spec.ts`
- **What to do:**
  - Show `exactAddress`, `latitude`, and `longitude` when `owner || (active && assigned)` (or `admin`).
  - Keep `counterpartyPhone` gated strictly to `active && (owner || assigned)`.
  - Update `apps/core/src/posts/posts.service.spec.ts` assertions accordingly (covering all 6 statuses across owner, assigned provider, and stranger).

### 3.4 Add missing `refreshToken` unit test (`*.spec.ts`)
- **Why:** `BE_2_CORE_AUTH_POSTS.md` §3 explicitly requires a **unit test (`*.spec.ts`)** verifying `refreshToken` clears the expired refresh token hash in DB before throwing `401`. Currently no `auth.service.spec.ts` exists.
- **File:** Create `apps/core/src/auth/auth.service.spec.ts`
- **What to do:** Add unit tests using `Test.createTestingModule` + mocked `UsersService` / `ProvidersService` / `JwtService` / `DataSource`, covering expired-token hash cleanup before `UnauthorizedException` (`401`) as well as valid rotation.

### 3.5 Fix unit test DI & mock reset hygiene
- **Why:** `BACKEND_GUIDE.md` §5 & `nestjs-universe/references/testing-and-quality.md` require `Test.createTestingModule` + `getRepositoryToken(Entity)` and `vi.clearAllMocks()` in `beforeEach`.
- **Files:**
  - `apps/core/src/users/users.service.spec.ts`: refactor from `new UsersService(...)` to `Test.createTestingModule` with `getRepositoryToken(User)`, and switch `vi.resetAllMocks()` to `vi.clearAllMocks()`.
  - `apps/notifications/src/notifications.controller.spec.ts`: rename to `apps/notifications/src/notifications.processor.spec.ts` (since it tests `NotificationsProcessor`) and build it via `Test.createTestingModule` with `getRepositoryToken(Notification)` + `vi.clearAllMocks()`. Optionally add controller unit tests in `notifications.controller.spec.ts`.

### 3.6 Fix E2E test DB isolation & missing `POST /v1/posts` timing cases
- **Why:** `BACKEND_GUIDE.md` §5 requires `TRUNCATE ... RESTART IDENTITY CASCADE` in `beforeEach` against dedicated test DBs (instead of manual `delete()` cleanup and `baseline` row-count snapshots), and `BE_2_CORE_AUTH_POSTS.md` §3 requires E2E coverage for `POST /v1/posts` timing & pin pair validation.
- **Files:** `apps/core/test/app.e2e-spec.ts`, `apps/notifications/test/app.e2e-spec.ts`, `vitest.config.e2e.ts`
- **What to do:**
  1. Replace manual `delete()` cleanup / baseline count workarounds with `TRUNCATE ... RESTART IDENTITY CASCADE` in `beforeEach` (re-seeding only what the test suite needs in `beforeEach`).
  2. In `apps/core/test/app.e2e-spec.ts`, add `POST /v1/posts` E2E tests for valid `scheduled` post creation and `400` rejection when `asap` includes `scheduledAt` (or `scheduled` includes `expiresAt` / past `scheduledAt`).
  3. In `vitest.config.e2e.ts`, fall back to `process.env.DATABASE_URL`, `process.env.NOTIFICATIONS_DATABASE_URL`, and `process.env.REDIS_URL` before falling back to local defaults (`TEST_DATABASE_URL ?? DATABASE_URL ?? ...`) so CI/runner `env` overrides work without requiring `TEST_*` names.

---

## 4. Minor Standards & Cleanup Items

1. **Typed config in `AuthController` (`apps/core/src/auth/auth.controller.ts`):** Replace raw `this.config.get('NODE_ENV') === 'production'` in `cookieOptions()` with a typed `registerAs` `.KEY` config namespace (e.g., `appConfig` or adding `isProduction` to `jwtConfig`).
2. **`listVerifications` sort order (`apps/core/src/providers/providers.service.ts`):** Change `order: { updatedAt: 'DESC', userId: 'DESC' }` to `order: { updatedAt: 'DESC', id: 'DESC' }` so it matches `idx_provider_profiles_verification_pending` (`updated_at DESC, id DESC`) in `InitCore.ts`.
3. **`package.json` `migration:run:notifications`:** Use `npx typeorm migration:run ...` to match `migration:run:core`.
4. **DTO / Smell cleanups:**
   - Remove the duplicate `PostResponseDto` interface in `apps/core/src/posts/posts.service.ts` and reuse `PostResponse` (or a shared public/detail DTO) from `post-responses.dto.ts` with proper Swagger typing on `listOpen`.
   - Extract a shared email normalization transform/decorator or base DTO in `apps/core/src/auth/auth.dto.ts` instead of repeating `@Transform(...)` on `RegisterClientRequest` and `LoginRequest`.
   - Convert `NotificationResponse` in `apps/notifications/src/notifications.dto.ts` from a TS `interface` to a DTO class with `@ApiProperty` decorators for Swagger schema parity.

---

## 5. Verification Checklist (Run Before Pushing)

Run all of the following in `absher-backend/` and verify zero failures/skips:

```bash
npm run format:check
npm run lint:check
npm run build:all
npm test
npm run test:e2e
```

Also verify `tsc -p apps/core/tsconfig.cli.json --noEmit` and `tsc -p apps/notifications/tsconfig.cli.json --noEmit` succeed cleanly after removing `1764200000002-CreateNotificationOutbox.ts`.
