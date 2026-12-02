# BE-1 Confirmation: Option B & OpenAPI Updates Applied on `dev`

> **To:** BE-1 (`feat/be1-categories` — Admin Dashboard & Moderation)
> **From:** Backend Team / BE-3
> **Status:** Both OpenAPI clarifications from your review are now committed on `dev`.

---

## Summary of `dev` Commits

1. **`6a174f2` — `GET /v1/admin/moderation` (`listModerationItems`)**
   - Updated `docs/absher-be3-offers-payments-ops-ahmad/openapi.yaml` and `API_REFERENCE.md` to document that when `type=all`, `page * limit <= 1000` (`400 VALIDATION_FAILED` if exceeded), while `type=admin_note` and `type=cancellation` have no `1000`-item window cap.
2. **`96585e7` — `POST /v1/posts/{id}/cancel-and-reopen` (`cancelAndReopenPost`) — Option B Locked**
   - Updated `openapi.yaml` (`'200'` description, operation description, and `CancelReopenRequest.newExpiresAt` description), `API_REFERENCE.md`, `PRD.md`, and `BE_3_OFFERS_PAYMENTS_OPS.md` to match the approved Option B rule (`status: open` when reopened, or `status: cancelled` when an expired ASAP post is cancelled without `newExpiresAt`).
   - `BE-3` (`feat/be3-offers`) and `BE-2` (`feat/be2-core-notifications`) are being aligned accordingly.

No action is needed on your **Categories PR #1** (`feat/be1-categories`), and as noted in [BE1_CLARIFICATIONS_AND_FORMAT_RESPONSE.md](file:///c:/devlab/mylab/Absher-Backend/absher-backend/docs/BE1_CLARIFICATIONS_AND_FORMAT_RESPONSE.md), `origin/dev` and `origin/feat/be1-categories` both pass `npm run format:check` cleanly in CI.
