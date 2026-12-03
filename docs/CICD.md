# Absher (أبشر) — CI/CD Pipeline & Deployment Guide

> **DevOps & Delivery Standard** — Documents the automated CI pipeline (`.github/workflows/ci.yml`), multi-stage Docker build (`Dockerfile`), pre-rollout migration strategy, Compose orchestration (`docker-compose.yml`), and production deployment workflow for the Absher Backend monorepo.

---

## 1. Pipeline Architecture & Workflow Stages

Absher enforces a **cheapest-first, gated CI pipeline** triggered on every `push` and `pull_request` targeting `main` or `dev`, with concurrency cancellation (`ci-${{ github.ref }}`) and least-privilege `contents: read` permissions.

```text
[ Push / PR to main | dev ]
            │
            ▼
┌───────────────────────────────────────────────────────────┐
│  Job 1: checks (Fast Static & Unit Gate)                  │
│  npm ci → Prettier → oxlint → tsc → build:all → Vitest    │
└──────────────────────────┬────────────────────────────────┘
                           │ (needs: checks)
             ┌─────────────┴─────────────┐
             ▼                           ▼
┌──────────────────────────┐  ┌────────────────────────────────┐
│  Job 2: integration      │  │  Job 3: docker                 │
│  Postgres 17 + Redis 7   │  │  Multi-stage Docker Build      │
│  + Mailpit Containers    │  │  Non-root USER node check      │
│  3x DB Migrations + E2E  │  │  ESM Entrypoints & SSL Check   │
└──────────────────────────┘  └──────────────┬─────────────────┘
                                             │
                                             ▼
                              ┌────────────────────────────────┐
                              │  CD Rollout (Target Pattern)   │
                              │  Push OCI Image → Pre-Rollout  │
                              │  Migrate → Rolling Health Boot │
                              └────────────────────────────────┘
```

### Stage Specifications (Implemented in `.github/workflows/ci.yml`)

| Job | Runner & Timeout | Steps Executed | Purpose |
| :--- | :--- | :--- | :--- |
| **`checks`** | `ubuntu-latest` (`15m`) | `npm ci` → `npm run format:check` → `npm run lint:check` → `npm run typecheck` → `npm run build:all` → `npm test` | Fast feedback loop: validates lockfile determinism, Prettier formatting, `oxlint`, TypeScript compilation (including tests), Rspack/NestJS builds for all 3 apps, and all 39 Vitest unit suites |
| **`integration`** | `ubuntu-latest` (`15m`) | Spins up `postgres:17-alpine`, `redis:7-alpine`, `axllent/mailpit:v1.27` → creates `payments_test` & `notifications_test` → runs `migration:run:core`, `migration:run:payments`, `migration:run:notifications` → runs `vitest.config.int.ts` (`--passWithNoTests`) → runs `npm run test:e2e` | Proves all TypeORM migrations apply cleanly from scratch and all 7 Supertest + Socket.IO E2E suites pass against real databases, queues, and SMTP |
| **`docker`** | `ubuntu-latest` (`15m`) | `docker build -t absher-backend:ci .` → runs runtime smoke script inside container | Verifies non-root execution (`process.getuid() !== 0`), presence of all 3 app bundles & CLI migration artifacts, production `ssl.rejectUnauthorized === true` on `coreDataSource` & `paymentsDataSource`, and native `bcrypt` binary loading |

---

## 2. Build & Containerization Strategy (`Dockerfile` & `.dockerignore`)

Absher uses a **single multi-stage `Dockerfile`** (`node:24-alpine`) to build one immutable artifact containing all three microservices (`core`, `payments`, `notifications`) plus compiled TypeORM CLI migration bundles (`dist-cli`):

1. **Stage 1 (`build`):**
   - Copies `package*.json` first and runs `npm ci` for optimal Docker layer caching.
   - Copies source code, builds all 3 NestJS applications (`npm run build:all`), compiles the 3 standalone TypeORM CLI data-source/migration trees (`dist-cli/core`, `dist-cli/payments`, `dist-cli/notifications`), and runs `npm prune --omit=dev`.
2. **Stage 2 (Runtime):**
   - Copies only `package.json` (required by Native ESM `"type": "module"`), pruned `node_modules`, `dist/`, and `dist-cli/`.
   - Sets `NODE_ENV=production` by default.
   - Pre-creates `/app/uploads/verifications` owned by `node:node` and switches to **`USER node`** (non-root execution).
   - Uses exec-form `CMD ["node", "dist/apps/core/main.js"]`, overridden per service in `docker-compose.yml`:
     - `core`: `node dist/apps/core/main.js`
     - `payments`: `node dist/apps/payments/main.js`
     - `notifications`: `node dist/apps/notifications/main.js`
3. **`.dockerignore` Hygiene:** Excludes `node_modules`, `dist`, `dist-cli`, `coverage`, `.git`, `.env*`, `docs`, `uploads`, `*.log`, and `*.tsbuildinfo` from the Docker build context.

---

## 3. Testing & Quality Gates in CI

1. **Static Gates (No Infra):**
   - `npm run format:check` (Prettier rules from `.prettierrc`)
   - `npm run lint:check` (`oxlint` across `apps/` and `libs/`)
   - `npm run typecheck` (`tsc -p tsconfig.spec.json --noEmit`)
2. **Build Gate:**
   - `npm run build:all` (`nest build core && nest build payments && nest build notifications`)
3. **Automated Test Gates:**
   - Unit gate: `npm test` (Vitest)
   - E2E gate: `npm run test:e2e` (Vitest + Supertest against real PostgreSQL 17, Redis 7, and Mailpit service containers — see [TESTING.md](./TESTING.md) for suite inventory).

---

## 4. Deployment & Pre-Rollout Migration Workflow

### 4.1 Safe Pre-Rollout Migrations (Zero Auto-Migration on Boot)
All three microservices enforce **`synchronize: false`** and **`migrationsRun: false`** at runtime so multiple replicas never race to alter schemas during startup. Instead:

- **In Docker Compose (`docker-compose.yml`):** A dedicated one-shot container **`absher-migrate`** (`restart: 'no'`) runs all three TypeORM migrations (`core`, `payments`, `notifications`) after `postgres` is healthy, and `core` / `payments` declare `depends_on: migrate: condition: service_completed_successfully`.
- **In Production Rollouts:** Execute the migration job once against the target databases before updating service containers:
  ```bash
  node ./node_modules/typeorm/cli.js migration:run -d dist-cli/core/apps/core/src/database/data-source.js
  node ./node_modules/typeorm/cli.js migration:run -d dist-cli/payments/apps/payments/src/database/data-source.js
  node ./node_modules/typeorm/cli.js migration:run -d dist-cli/notifications/apps/notifications/src/database/data-source.js
  ```

### 4.2 Health Checks & Graceful Shutdown
- **Liveness Probes (zero DB/Redis I/O):** `/v1/health/live` (Core & Payments) and `/v1/notifications/health/live` (Notifications).
- **Readiness Probes:** `/v1/health` checks PostgreSQL (`TypeOrmHealthIndicator`) and Redis (`PING`) via `@nestjs/terminus`.
- **Graceful Shutdown:** `app.enableShutdownHooks()` is enabled globally via `configureApp()` in `libs/common` so in-flight HTTP requests and BullMQ workers drain cleanly on `SIGTERM`.
- **Compose Boot Order:** `postgres`, `redis` (`--appendonly yes`), and `mailpit` → `absher-migrate` → `core`, `payments`, `notifications` → `nginx` (`:8080`).

---

## 5. DevOps Practices & Current vs. Target CD Scope

| Aspect | Currently Implemented | Target Production CD Extension |
| :--- | :--- | :--- |
| **CI Checks & Matrix** | `.github/workflows/ci.yml` (`checks` → `integration` + `docker`) | Add `.gitlab-ci.yml` mirror if primary CI runs on GitLab Runners |
| **Security & Secrets** | Secrets injected via env/CI vars (`JWT_SECRET`, `INTERNAL_API_KEY`); `.env*` git/docker-ignored; non-root `USER node`; strict SSL check in Docker smoke test | Add container vulnerability scanning (Trivy) + dependency audit in CI |
| **Artifact Registry & Deploy** | Multi-stage OCI build & smoke-verification verified on every push/PR | Push tagged images (`:${GIT_SHA}`) to GHCR / GitLab Registry and trigger staging/production rollout after `integration` + `docker` pass |
| **Build Once, Deploy Many** | Single image runs `core`, `payments`, `notifications`, and `migrate` via command + env injection | Promote exact digest across staging → production with automated health-check rollback |
