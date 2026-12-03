# Absher (أبشر) — AI Tools & Engineering Workflow

> **Spec-Driven, Decision-First AI Development** — How the Absher Backend team used **OpenAI Codex**, **Google Antigravity**, and **Claude Code** in a structured, collaborative workflow to deliver a clean 3-microservice backend without falling into unstructured "AI slop."

---

## 1. Tools Used

The backend team used three AI coding agents throughout the project:

- **OpenAI Codex**
- **Google Antigravity**
- **Claude Code**

All three were used under the same shared NestJS engineering standards, locked product specification, and monorepo architecture so the codebase stayed uniform across every service and contributor.

### Purpose Across the Development Lifecycle

| Area | How AI Tools Were Used |
| :--- | :--- |
| **Design Exploration & Options** | Generating structured technical options and trade-offs in Markdown before locking implementation choices. |
| **Feature & Module Implementation** | Building NestJS modules, DTOs, TypeORM migrations, BullMQ workers, Socket.IO real-time handlers, and Nginx/Docker configs strictly within assigned boundaries. |
| **Automated Testing** | Authoring unit tests (`*.spec.ts`) and Supertest E2E suites (`*.e2e-spec.ts`) to validate business rules, edge cases, and contracts. |
| **Cross-Team Communication (FE ↔ BE)** | Drafting clear Markdown integration guides, payload examples, and decision summaries shared directly between Frontend and Backend. |
| **Architecture & Deliverable Documentation** | Generating standards-aligned diagrams (`system-design.svg`, `database-erd.svg`, `role-permission-design.svg`), extracting `swagger.json`, and documenting performance, testing, and CI/CD. |

---

## 2. How We Worked With AI (Options → Decision → Edit → Approve)

Instead of prompting AI blindly to write entire features in one shot, we enforced a simple, repeatable decision loop:

```text
  [ Requirement / Edge Case ]
               │
               ▼
  1. AI presents structured Options in Markdown
               │
               ▼
  2. Team makes the decision (Zero Business Invention)
               │
               ▼
  3. Team instructs AI on the exact edits to make
               │
               ▼
  4. Automated checks (Prettier, oxlint, tsc, build, Vitest, CI)
               │
               ▼
  5. Final team approval
```

---

## 3. Team Collaboration & Markdown-Driven Contracts

### Clean Work Splitting (`BE-1`, `BE-2`, `BE-3`)
Work was split across the three backend developers along clear domain and microservice seams (`apps/core`, `apps/payments`, `apps/notifications`), backed by shared libraries (`libs/common`, `libs/contracts`) and a shared OpenAPI contract. This kept parallel development fast and prevented conflicting architectural patterns.

### Markdown as the Frontend ↔ Backend Protocol
Rather than relying on scattered chat messages, decisions and integration contracts between Frontend and Backend (and across backend tracks) were exchanged as structured `.md` files during development—covering API contracts, real-time Socket.IO events, notification bell behavior, file upload specs, and edge-case business decisions (such as cancellation & reopen policies). Once finalized and implemented, those temporary coordination notes were retired to keep the delivery repository clean.

---

## 4. Guardrails That Kept Output Production-Ready

- **Zero Business Invention Rule:** AI was explicitly instructed never to invent extra service categories, roles, statuses, or pricing rules beyond the locked product specification.
- **Automated Quality Gates:** Every change ran through deterministic automated checks—`Prettier`, `oxlint`, `tsc --noEmit`, multi-app `nest build`, **39 unit test suites (286 tests)**, E2E tests, and Docker runtime smoke checks in CI.
- **Code-Grounded Artifacts:** Final diagrams ([system-design.svg](./system-design.svg), [database-erd.svg](./database-erd.svg), [role-permission-design.svg](./role-permission-design.svg)) and [swagger.json](./swagger.json) were produced directly from the real migrations, NestJS controllers, guards, and configs in the repository.
