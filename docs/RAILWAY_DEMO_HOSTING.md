# Absher Backend — Remaining Railway Demo Hosting Steps

Since `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, and `INTERNAL_API_KEY` are already configured on the `core` Railway service, follow these remaining steps to finish the demo deployment.

---

## 1. Add the Remaining Variables on `core` (Railway → Core Service → Variables)

| Variable | Value | Why it's needed |
| :--- | :--- | :--- |
| `NODE_ENV` | `development` | **Required for Railway demo:** The `Dockerfile` defaults to `production`, which forces verified Postgres TLS and fails on Railway's internal Postgres URL. |
| `DATABASE_SSL` | `false` | Matches Railway's private Postgres network (`postgres.railway.internal`) without SSL errors. |
| `CORS_ORIGINS` | `https://<your-frontend-url>` | Exact URL of the hosted frontend (no trailing slash). Supports comma-separated origins, e.g. `https://absher-demo.vercel.app,http://localhost:5173`. **Do not use `*`** — CORS has `credentials: true`. |
| `PORT` | `3001` | Keeps the app port predictable to match Railway's Networking target port. |
| `DEMO_OTP_CODE` | `123456` | Enables a fixed 6-digit OTP (`123456`) for Sign Up and Forgot Password without needing Gmail SMTP (Railway Free/Hobby blocks outbound SMTP ports). Automatically blocked if `NODE_ENV=production`. |

---

## 2. Run Migrations + Seed Demo Data on `core`

A fresh Railway PostgreSQL database starts empty (no tables).

1. Go to **Core Service → Settings → Deploy → Pre-deploy Command**.
2. Paste:
   ```bash
   node ./node_modules/typeorm/cli.js migration:run -d dist-cli/core/apps/core/src/database/data-source.js && node dist-cli/core/apps/core/src/database/seed.js
   ```
3. Redeploy the service.

This creates all tables and safely upserts the **5 service categories** and **4 ready demo accounts** (safe to re-run on future deploys):

| Role | Email | Password |
| :--- | :--- | :--- |
| Admin | `admin@absher.sy` | `AbsherDemo123!` |
| Client | `client@absher.sy` | `AbsherDemo123!` |
| Verified Provider | `provider.verified@absher.sy` | `AbsherDemo123!` |
| Pending Provider | `provider.pending@absher.sy` | `AbsherDemo123!` |

---

## 3. Generate Public Domain & Verify `core`

1. Go to **Core Service → Settings → Networking → Generate Domain** (target port `3001`).
2. Wait until the deployment status in **Deployments** turns green (**Active**).
3. Open these two URLs in your browser to verify everything works:
   - **Health check (Postgres + Redis):** `https://<your-backend>.up.railway.app/v1/health`
     Expected: `"status": "ok"` with both `database` and `redis` `"up"`.
   - **Swagger API docs:** `https://<your-backend>.up.railway.app/docs`

---

## 4. Connect the Frontend

1. Update the frontend's API URL env var to point to the `core` Railway domain:
   - **REST API base:** `https://<your-backend>.up.railway.app/v1` *(or without `/v1` if the frontend already appends `/v1`)*
   - **WebSocket / Socket.IO origin (Chat):** `https://<your-backend>.up.railway.app`
2. Double-check that the frontend's exact origin (scheme + domain, no trailing `/`) is in `CORS_ORIGINS` on Railway.
3. Redeploy the frontend and test:
   - **Login** with `client@absher.sy` / `AbsherDemo123!`
   - **Sign Up / Forgot Password** with any email — enter `123456` on the OTP screen (no email service needed).

---

## Quick Troubleshooting

- **"The train has not arrived at the station":** No active deployment is running behind that domain yet — check **Deployments → Deploy Logs** and confirm the latest deploy is green (**Active**) and the Networking target port is `3001`.
- **`Production databases require verified TLS` / SSL error:** Make sure both `NODE_ENV=development` and `DATABASE_SSL=false` are set, then redeploy.
- **Browser shows CORS error:** Check that `CORS_ORIGINS` matches the frontend URL **exactly** (correct `https://`, no trailing slash) and redeploy.
- **OTP verification fails:** Make sure `DEMO_OTP_CODE=123456` (exact 6 digits) and `NODE_ENV=development` are set on `core`, and redeploy so the latest commit with `DEMO_OTP_CODE` support is live.
- **Offer acceptance without a separate `payments` service:** In non-production (`NODE_ENV=development`), `core` automatically skips the external escrow hold call when `PAYMENTS_SERVICE_URL` is unset (or when `DEMO_SKIP_PAYMENT_HOLD=true`). Never set `DEMO_SKIP_PAYMENT_HOLD` in `NODE_ENV=production`.
