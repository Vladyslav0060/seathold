# SeatHold Lite — MVP implementation plan

This document is the execution plan and handoff point for both the developer and AI assistants.
It intentionally covers only the required scope from the candidate brief. Optional features
(QR codes, live updates, guest checkout, admin UI, deployment) are excluded until every P0 task
is complete and the required tests pass.

## 1. Delivery principles

- Correctness of seat ownership is more important than UI polish.
- The server and database are the source of truth for identity, seat state, hold expiry and payment eligibility.
- A multi-seat hold is atomic: either every requested seat is held or none is.
- Payment success never overrides an expired hold.
- Keep the implementation as a modular monolith; do not introduce microservices, Redis or background workers.
- Prefer explicit SQL transactions and small services over generic repositories or unnecessary abstractions.
- Every task ends with runnable code, focused tests and a real Git commit.

## 2. Proposed architecture

### Stack

- Frontend: React, TypeScript, Vite, React Router, Tailwind CSS v4 and shadcn/ui (setup in T10).
- Backend: Node.js, TypeScript, Express.
- Validation: Zod at HTTP boundaries.
- Database: SQLite via the built-in Node.js `node:sqlite` module and small explicit SQL migrations.
- Tests: Vitest and Supertest.
- Repository: npm workspaces with `apps/web` and `apps/api`.

SQLite is the only persistence dependency; no Docker or database server is required.
Use a file-backed database and explicit SQL transactions. Acquire the SQLite write lock with
`BEGIN IMMEDIATE` before validating and changing seats; keep transactions short and configure
busy handling. T07 must exercise independent connections to the same database file.
Do not rely on the frontend countdown or an in-memory lock for correctness.

### Minimal domain model

- `users`: seeded credentials.
- `shows`: name, type, city and start time.
- `seats`: the venue's 100 physical seats.
- `show_seats`: one row per show/seat, with the current `hold_id` or `booking_id`.
- `holds`: owner, show, status, creation time and expiry time.
- `bookings`: confirmed purchase owned by a user and linked to its originating hold.

The exact schema may be simplified if the same invariants remain enforceable. `show_seats` has a
primary key on `(show_id, seat_id)` and a check preventing simultaneous hold and booking ownership.
Acquire the SQLite write lock before validation and mutation; process target seats in stable order.

### State transitions

```text
AVAILABLE -> HELD -> CONFIRMED/SOLD
                |-> EXPIRED -> AVAILABLE
                \-> CANCELLED -> AVAILABLE
```

`HELD -> CONFIRMED` is allowed only when the authenticated user owns the hold and
`expires_at > server_now` inside the same transaction that creates the booking.

## 3. Task index

| ID | Status | Priority | Task | Timebox | Depends on |
| --- | --- | --- | --- | --- | --- |
| T01 | DONE | P0 | Repository foundation and quality gates | 1 hour | None |
| T02 | DONE | P0 | Database schema, seed data and controllable clock | 1–1.5 hours | T01 |
| T03 | DONE | P0 | Authentication and show discovery API | 1–1.5 hours | T02 |
| T04 | DONE | P0 | Atomic seat hold and expiry engine | 1.5–2 hours | T02, T03 |
| T05 | DONE | P0 | Checkout and user-scoped bookings API | 1–1.5 hours | T04 |
| T10 | DONE | P0 | Frontend infrastructure and UI setup | 0.5–1 hour | T01, T09 |
| T06 | DONE | P0 | Frontend flow: login, shows, seats, checkout, bookings | 1.5–2 hours | T03, T04, T05, T10 |
| T07 | DONE | P0 | Required concurrency and expiry tests | 1–1.5 hours | T04, T05 |
| T08 | DONE | P0 | Documentation, review and submission hardening | 1–1.5 hours | T01–T07 |
| T09 | DONE | P0 | Unified development startup with Turborepo | 0.5 hour | T02 |
| T11 | DONE | P1 | Pending bookings and hold cancellation | 2–3 hours | T04, T05, T06, T07 |
| T12 | DONE | P1 | QR codes for confirmed tickets | 2–3 hours | T05, T10, T11 |
| T13 | DONE | P0 | Final audit corrections and submission readiness | 2–4 hours | T12 |

The official brief is timeboxed to 2–4 hours. The estimates above are safe task ceilings for
incremental work, not a promise to spend the sum of all timeboxes. With AI assistance, implement
the P0 path in order and stop polishing when the submission timebox is reached. Never cut T04,
T07 or the required files to save time.

## 4. Atomic task breakdown

### T01 — Repository foundation and quality gates

**Goal**

Create the smallest runnable full-stack workspace and establish commands that all later sessions use.

**Implementation notes**

- Create npm workspaces for `apps/api` and `apps/web`.
- Configure TypeScript in strict mode.
- Add root scripts for development, build, test and type-check.
- Use local SQLite storage; document the database path and ignore database artifacts. No Docker service is needed.
- Add `.env.example`, `.gitignore`, lint/format configuration only if it can be kept minimal.
- Add initial `AGENTS.md` with project rules and prohibited shortcuts.
- Make the initial commit before feature work.

**Definition of Done**

- `npm install` succeeds from the repository root.
- One command starts both applications in development mode.
- API exposes `GET /health` and the web app renders a basic shell.
- `npm run build`, `npm test` and `npm run typecheck` exist and complete successfully.
- No generated files, secrets or local database files are committed.
- A real Git commit records the foundation.

**Handoff**

- Status: DONE
- Last verified commit: `db944cc` (foundation; final status recorded in the following documentation commit).
- Completed: npm workspaces for React/Vite and Express; strict TypeScript; health endpoint and Supertest test; root quality gates; SQLite setup documentation and ignored database artifacts.
- Remaining: none for T01; next task is T02.
- Verification: `npm install` succeeded (0 vulnerabilities); `npm run build`, `npm run typecheck`, `npm run lint` passed; `npm test` passed (1 test); `npm run dev` started both apps; browser rendered the React shell; `curl --fail --silent http://localhost:3000/health` and `curl --fail --silent http://localhost:5173/api/health` returned `{"status":"ok"}`; `git check-ignore` confirmed dependencies, build output, .env and SQLite artifacts are ignored.
- Known issue: local HTTP tests/dev require permission to bind ports in the Codex sandbox. No application failures remain. SQLite implementation begins in T02.

**Dependencies:** None.

---

### T02 — Database schema, seed data and controllable clock

**Goal**

Introduce persistent domain data and deterministic time handling before implementing reservation logic.

**Implementation notes**

- Create schema/migration code for users, shows, venue seats, holds and bookings.
- Seed 2 users, approximately 50 shows, one venue and exactly 100 seats per show view.
- Use stable IDs or deterministic seed generation so tests are repeatable.
- Introduce a tiny `Clock` interface (`now(): Date`) with production and fake implementations.
- Keep database initialization explicit and idempotent.

**Definition of Done**

- A fresh database can be created and seeded with one documented command.
- Re-running initialization does not duplicate seed data.
- The database contains 2 usable logins, about 50 shows and a 10 by 10 seat layout.
- Application services receive time from `Clock`; core logic does not call `Date.now()` directly.
- Schema-level constraints cover primary keys, foreign keys and important uniqueness rules.
- Seed and schema smoke tests pass.

**Handoff**

- Status: DONE
- Last verified commit: `1ce0fdc` (implementation; final status recorded in the following documentation commit).
- Completed: versioned SQLite schema with foreign keys, uniqueness, exclusive seat ownership and booking/hold owner matching; explicit idempotent `npm run db:init`; 2 salted-scrypt demo credentials, 1 venue, 50 shows, 100 seats and 5000 show-seat rows; injected production/fake clocks; documented UTC timestamps and seed policy selected by the user.
- Remaining: none for T02; next task is T03 (login/session and show discovery APIs). The current API shell does not query the database yet.
- Verification: `npm test -- apps/api/src/db/database.test.ts` passed (5 tests); `npm test` passed (6 tests); `npm run typecheck`, `npm run build`, `npm run lint`, `git diff --check` passed; `npm run db:init` succeeded twice; direct SQL confirmed users=2, shows=50, venues=1, seats=100, show_seats=5000 and an empty `PRAGMA foreign_key_check`; `git check-ignore .data/seathold.sqlite` passed. Tests cover persistent data, valid password hashes, unchanged data after reinitialization with a later clock, schema constraint failures and atomic seed rollback/retry.
- Known issue: sandbox blocks local sockets used by Supertest and the tsx CLI; both commands passed outside the sandbox. No application failures remain. Reservation concurrency verification belongs to T07.

**Dependencies:** T01.

---

### T03 — Authentication and show discovery API

**Goal**

Provide the minimum secure identity boundary and searchable show catalogue.

**Implementation notes**

- Implement login for the 2 seeded users; no registration or password reset.
- Store passwords as hashes even though credentials are seeded.
- Return a signed token or opaque session token after successful login.
- Add authentication middleware that derives `userId` server-side.
- Implement show listing with name search, type, city and inclusive date range filters.
- Validate query/body input with Zod and use consistent error responses.

**Definition of Done**

- Valid credentials return a usable session/token; invalid credentials return `401`.
- Protected endpoints reject missing or invalid credentials.
- No protected route accepts `userId` from request body or query parameters.
- `GET /shows` supports the four required filters and combinations of them.
- Filtering behavior and date boundaries have focused API tests.
- API contracts are briefly documented in code or README notes.

**Handoff**

- Status: DONE
- Last verified commit: `2e2c896` (implementation; final status recorded in the following documentation commit).
- Completed: login for both seeded users with existing salted scrypt hashes; persisted 24-hour opaque bearer sessions storing only token hashes; server-derived identity and protected `GET /me`; public `GET /shows` with literal name search, type, city and inclusive UTC date filters; strict Zod input validation and consistent JSON errors; app factory with injected database/Clock; startup migrations and connection shutdown; documented API contracts.
- Remaining: none for T03; next task is T04. Frontend login/logout stays in T06; sessions have no refresh, server logout or background cleanup.
- Verification: `npm install zod -w @seathold/api` succeeded (0 vulnerabilities); `npm test` passed (41 tests, 2 files); `npm run typecheck`, `npm run build`, `npm run lint` and `git diff --check` passed. Tests cover both users, failed/missing/invalid credentials, exact session expiry, identity injection, persistence across database reopen, populated v1 migration, individual/combined filters, literal search, invalid input and inclusive UTC boundaries.
- Known issue: none in application checks. GitHub CLI is not installed; PR publication is handled separately after the task commits.

**Dependencies:** T02.

---

### T04 — Atomic seat hold and expiry engine

**Goal**

Implement the core invariant: no seat can be held or sold to two buyers, including concurrent requests.

**Implementation notes**

- Implement `GET /shows/:showId/seats` with states: `available`, `held_by_me`,
  `held_by_other`, `sold`.
- Implement `POST /holds` for one or more seat IDs.
- Acquire all requested seats within one database write transaction.
- Acquire the SQLite write lock with `BEGIN IMMEDIATE`; process requested seats in stable order.
- Reclaim expired target holds inside the transaction before attempting acquisition.
- Validate all rows only after the write lock is acquired; update all or roll back all; map expected conflicts to `409`.
- Return server `expiresAt`; the client countdown is only a projection of this timestamp.
- Make hold duration configurable, defaulting to 5 minutes.
- Keep expiry lazy: evaluate/reclaim it on relevant reads and writes; no background worker is required.

**Definition of Done**

- A user can atomically hold one or several available seats.
- If any requested seat is unavailable, the request returns `409` and acquires no seats.
- Other users see the seat as `held_by_other`; the owner sees `held_by_me`.
- After the injected clock passes `expiresAt`, the same seat can be acquired again.
- Concurrent acquisition cannot create duplicate ownership.
- Transaction code is isolated in a small hold/reservation service and has no HTTP concerns.
- Expected conflicts are handled cleanly; unexpected database errors are not disguised as conflicts.

**Handoff**

- Status: DONE
- Last verified commit: `56a246a` (implementation; final status recorded in the following documentation commit).
- Completed: authenticated seat layout and hold acquisition endpoints; four seat states; atomic acquisition under `BEGIN IMMEDIATE` in stable seat ID order; complete lazy reclamation of expired target holds; server-derived owner and timestamps; configurable 300-second default; strict input validation and explicit conflict responses; existing schema retained.
- Remaining: none for T04. Next task is T05; the 50-buyer contention test remains T07.
- Verification: `npm test` passed (62 tests, 4 files, including 18 new hold tests); `npm run build`, `npm run typecheck`, `npm run lint`, `git diff --check` and staged diff check passed. Tests cover a 100-seat hold, sold/owned/other-held seats, exact expiration, atomic rollback of cleanup and acquisition, unexpected database errors, input and identity validation, and two competing workers using independent connections to one file with exactly one hold and two assigned seats. Turbo dry run with `HOLD_DURATION_SECONDS=2` confirmed environment passthrough. Built API integration using a temporary SQLite file verified that invalid duration 0 fails at startup and duration 7 produces a 7000 ms hold with a matching ISO response.
- Known issue: the built API integration needed permission to bind a local test socket; it passed outside the sandbox. No application failures remain.

**Dependencies:** T02 and T03.

---

### T05 — Checkout and user-scoped bookings API

**Goal**

Complete the reservation lifecycle with mock payment and server-enforced ownership.

**Implementation notes**

- Implement `POST /holds/:holdId/pay` with an explicit mock result (`success` or `failure`).
- On success, re-check ownership, status and expiry inside a write transaction.
- Create the booking and mark seats sold in the same transaction.
- Define idempotent behavior for a repeated success request.
- Reject a successful payment result arriving after expiry; document the real-world refund/void implication.
- Implement `GET /me/bookings` using only the authenticated server identity.

**Definition of Done**

- Successful payment during a valid hold creates exactly one confirmed booking.
- Failed payment creates no booking and leaves the valid hold unchanged until it expires.
- Payment after expiry returns a stable domain error and cannot take a seat from its new holder.
- Repeating an already completed payment does not create another booking or charge simulation.
- One user cannot access or list another user's holds/bookings.
- Booking response includes show, seats, booking time and status.
- Focused API/service tests cover happy path, payment failure, late payment and ownership.

**Handoff**

- Status: DONE
- Last verified commit: `0d71851` (implementation; final status recorded in the following documentation commit).
- Completed: authenticated mock payment and user-scoped bookings endpoints; ownership and expiry validation under `BEGIN IMMEDIATE`; atomic booking, seat sale and hold confirmation; successful retry returns the original booking; failure preserves an active hold; stable errors and documented API contracts. Existing SQLite schema retained.
- Remaining: none for T05. Next task is T10, followed by T06; the required 50-buyer contention test remains T07.
- Verification: `npm test -- apps/api/src/bookings.test.ts` passed (7 tests); `npm test` passed (69 tests, 5 files); `npm run build`, `npm run typecheck`, `npm run lint`, `git diff --check` and staged diff check passed. Tests cover server-time payment eligibility, expiry before and after reclamation, multi-seat confirmation, overlapping and repeated success, failure and retry, owner isolation, strict input/auth validation, foreign keys and rollback after a forced confirmation failure.
- Known issue: none.

**Dependencies:** T04.

---

### T10 — Frontend infrastructure and UI setup

**Goal**

Prepare the existing React/Vite workspace for implementing the user flow in T06.

**Implementation notes**

- Install React Router and configure basic routing with a minimal working App.
- Install Tailwind CSS v4 and initialize shadcn/ui in `apps/web` with a neutral light theme and Radix UI.
- Configure `components.json` and matching `@/*` aliases in TypeScript and Vite.
- Configure the [shadcn MCP server for Codex](https://ui.shadcn.com/docs/mcp#codex), verify registry access and follow the UI rules in `AGENTS.md`.
- Use shadcn MCP to find components and examples. Install a representative component with the shadcn CLI and render it to verify the setup.
- Remove obsolete styles, placeholder content and unused boilerplate. Preserve the existing Vite API proxy and Turborepo startup workflow.
- Update the frontend setup notes and npm lockfile as needed. User-facing pages belong to T06.

**Definition of Done**

- The frontend and API start together with `npm run dev`, and the frontend API proxy still works.
- React Router renders the minimal App and navigation works.
- Tailwind CSS v4 utilities and an installed shadcn/ui component render correctly.
- `components.json` and TypeScript/Vite aliases resolve the generated UI components and utilities.
- The shadcn MCP server is connected and can retrieve registry components or documentation.
- Obsolete styles, placeholder content and unused boilerplate are removed.
- The UI & shadcn/ui rules are documented in `AGENTS.md`.
- `npm run build`, `npm test`, `npm run typecheck` and `npm run lint` pass.
- A commit and PR from `feature/T10-frontend-setup` to `main` record the implementation and verified results.

**Handoff**

- Status: DONE
- Last verified commit: `e7d4689` (implementation). [PR #5](https://github.com/Vladyslav0060/seathold/pull/5) was merged into `main` (`0371bf9`).
- Completed: React Router with `/` and `/about`, Tailwind CSS v4, shadcn/ui Radix Nova with a neutral light theme, matching TypeScript/Vite aliases and generated Button/utilities; obsolete custom CSS and placeholder copy removed. Updated AGENTS.md UI rules and README setup notes. Configured the local Codex shadcn MCP server for `apps/web` and verified its stdio connection, registry search (33 Button matches), and examples (2 matches). Installed Button using `npx shadcn@latest add button --yes`.
- Remaining: none for T10. Next task is T06.
- Verification: clean-copy `npm ci` passed (0 vulnerabilities); `npm run build`, `npm run typecheck`, `npm run lint`, `git diff --check` and staged diff check passed; `npm test` passed (69 tests, 5 files). Clean-copy `PORT=30311 WEB_PORT=5179 npm run dev` started both applications. Direct API and Vite-proxied health returned `{"status":"ok"}`. Browser verification confirmed both route transitions, direct reload, keyboard navigation, rendered Tailwind utilities and neutral shadcn Button styles, with no console warnings or errors.
- Known issue: the original workspace already had development processes listening on ports 3000/5173, so verification used alternate ports and a clean copy. Lint reports one warning for the generated `buttonVariants` export (exit code 0); the generated component is preserved. Restart Codex to expose the newly registered shadcn MCP tools in subsequent sessions.

**Dependencies:** T01 and T09.

---

### T06 — Frontend end-to-end user flow

**Goal**

Expose every mandatory capability through the React interface prepared in T10.

**Implementation notes**

- Implement a typed API client for the existing API, including bearer authentication and error handling.
- Add login/logout, session handling and protected routes.
- Add pages/routes for login, shows, show seats/checkout and My Bookings using the UI stack configured in T10.
- Implement show search and filters; synchronize them with API parameters.
- Render the 100-seat grid with accessible labels and four distinct states.
- Allow multi-seat selection, submit a hold and display backend conflict feedback.
- Render a countdown from server `expiresAt`; disable payment at zero and refresh authoritative state.
- Add mock success/failure payment actions, clear result states and retry after a failed payment while the hold is valid.
- Display the authenticated user's bookings with show details, seats, booking time and status.
- Provide loading, empty and error states and responsive layouts using shadcn/ui and Tailwind CSS.
- Verify the end-to-end flow with both seeded users, including conflicts, expiry, payment and booking ownership.

**Definition of Done**

- Both seeded users can log in and log out without manually editing storage.
- Shows can be searched and filtered by every required field.
- Available seats are selectable; other users' held seats and sold seats are not.
- A successful hold displays selected seats and a countdown.
- Expiry and `409` conflicts are understandable and recoverable without a page reload.
- Failed mock payment can be retried while the hold is valid.
- Successful mock payment appears in My Bookings.
- Both users see only their own bookings.
- Empty, loading and error states exist for the main screens.
- Keyboard focus and seat labels make the grid minimally accessible.

**Handoff**

- Status: DONE
- Last verified commit: `cc8a6ee` (implementation; final status recorded in the following documentation commit).
- Completed: typed API client, tab-scoped session and hold metadata, protected routes, login/logout, catalogue filters, accessible 10×10 seat grid, multi-seat holds, conflict recovery, countdown and expiry refresh, mock payment and owner-scoped bookings. Added generated shadcn components through the CLI; verified registry search and examples using shadcn MCP. Restored the verified T10 handoff that was missing from the merged `main`.
- Remaining: none for T06. Next task is T07.
- Verification: `npm run build`, `npm run typecheck`, `npm run lint`, `git diff --check` and staged diff check passed; `npm test` passed (69 tests, 5 files). Clean-copy `npm ci` passed (0 vulnerabilities); `PORT=30317 WEB_PORT=5186 DATABASE_PATH=/private/tmp/seathold-t06-verify-2.sqlite HOLD_DURATION_SECONDS=15 npm run dev` started both applications. Playwright with two independent browser contexts verified protected redirects, both logins/logout, invalid credentials, all combined filters, empty results and invalid dates, 100 accessible seats and keyboard selection, atomic 409 conflict recovery, failed payment with retry, hold restoration after reload, successful payment, sold seats, owner-isolated bookings, expiry and reacquisition, mobile layout at 390px, loading/error states with retry and 401 redirect. Browser reported no JavaScript errors.
- Known issue: lint exits successfully with two warnings for variant exports in generated shadcn Button and Badge components. The existing workspace Vite server was left running; browser verification used a temporary clean copy and separate database. Session and hold metadata are tab-scoped; the API does not expose a list of active holds for recovery across tabs.

**Dependencies:** T03, T04, T05 and T10.

---

### T07 — Required concurrency and expiry tests

**Goal**

Prove the two KPIs required by the brief with deterministic automated tests.

**Implementation notes**

- The concurrency test creates its own 50 users.
- Submit 50 competing hold attempts for the same show/seat and assert exactly one success.
- Assert the database has exactly one active owner after the requests finish.
- Use a fake clock for expiry; never use `sleep` or real waiting.
- Add a multi-seat all-or-nothing assertion because it protects the central invariant.
- Keep tests isolated with a dedicated test database and deterministic truncate/reseed between test cases.

**Definition of Done**

- The 50-buyer test produces exactly 1 winner and 49 conflicts on repeated runs.
- The expiry test advances a controlled clock and proves the seat becomes available.
- Tests assert final database state, not only HTTP status codes.
- No test depends on execution order, wall-clock timing or existing seed data.
- `npm test` runs both required tests from a clean checkout.
- The final test output can be included or summarized in the README.

**Handoff**

- Status: DONE
- Last verified commit: `d2066b0` (implementation; final status recorded in the following documentation commit).
- Completed: three required KPI tests using fresh, dedicated SQLite files, deterministic fixtures with 50 buyers and authenticated sessions, and a fixed clock. Fifty simultaneous HTTP hold attempts across five independent API workers and SQLite connections produce exactly one `201` and 49 `409 SEAT_UNAVAILABLE` responses; SQL verifies the winner's single active hold and seat ownership. Separate tests verify availability and reacquisition exactly at expiry and multi-seat all-or-nothing behavior, including the final database state. README and DECISIONS.md record the results.
- Remaining: none for T07; next task is T08.
- Verification: `npm test -- apps/api/src/reservation-kpis.test.ts` passed five consecutive runs (3 tests each); clean-copy `npm ci --offline` succeeded (0 vulnerabilities); clean-copy `npm test` passed (72 tests, 6 files); `npm run build`, `npm run typecheck`, `npm run lint`, `git diff --check` and staged diff check passed.
- Known issue: lint exits successfully with two existing `react(only-export-components)` warnings in shadcn Badge and Button. HTTP tests require permission to bind local sockets in the sandbox; the tests passed with that permission.

**Dependencies:** T04 and T05. It can be developed alongside T06 once the API is stable.

---

### T08 — Documentation, review and submission hardening

**Goal**

Make the repository understandable, reproducible and honest about trade-offs.

**Implementation notes**

- Complete `README.md`: purpose, prerequisites, 3-or-fewer run commands, test logins,
  test command, architecture summary and intentionally cut scope.
- Complete `DECISIONS.md`: locking, hold expiry, late payment and AI workflow.
- Record one real AI mistake and how code review or a test caught it.
- Update `AGENTS.md` with stable architecture rules learned during implementation.
- Run build, type-check and tests from a clean state.
- Manually run the main flow with both users.
- Review Git history; do not squash or manufacture commits after the fact.

**Definition of Done**

- A reviewer can run the app in 3 commands or fewer using only README instructions.
- All four required deliverables exist: working code/tests, `README.md`, `DECISIONS.md`, `CLAUDE.md`; `AGENTS.md` is the primary instruction source for Codex.
- The three mandatory decisions include options considered, chosen approach and accepted trade-off.
- Build, type-check and tests pass from a clean install.
- No secrets, database artifacts, debug logs or dead code are committed.
- Git history shows small, meaningful implementation steps.
- Any incomplete or cut feature is stated explicitly rather than hidden.

**Handoff**

- Status: DONE
- Last verified commit: `372248e` (documentation; final status recorded in the following handoff commit).
- Completed: reviewer setup in two commands, demo credentials, two-user walkthrough, architecture summary, API contracts and explicit scope limitations in README; three mandatory architecture decisions and observed AI mistakes in DECISIONS; stable transaction, clock and verification rules in AGENTS. Reviewed tracked source and Git history through the T07 merge, including prior implementation and handoff commits.
- Remaining: none for T08.
- Verification: on Node.js 24.19.0 and npm 11.17.0, `npm ci` succeeded (0 vulnerabilities); `npm run build`, `npm run typecheck`, `npm run lint`, `npm test` (72 tests, 6 files), API TypeScript unused-locals/parameters check and `git diff --check` passed. `npm run dev` with a fresh temporary database and alternate ports initialized SQLite and started both servers. In separate browser tabs, Alice and Bob signed in, Alice filtered the catalogue by name/type/city, held two seats and encountered a failed payment before successful retry; Bob's overlapping two-seat hold was rejected atomically, the unclaimed third seat stayed available, and Bob later bought it. Each user saw only their own booking after checkout; Alice's list remained isolated after reload. Direct SQLite verification showed Alice's two confirmed seats, Bob's one confirmed seat, no active holds and no foreign-key violations. Ctrl+C stopped the test servers. Tracked-file review found no local database, build/dependency artifacts, private-key/token patterns or debug-only logging; demo credentials are intentional.
- Known issues: lint reports the two pre-existing shadcn Button/Badge Fast Refresh warnings; npm reports pending install-script allowlisting warnings for esbuild and fsevents, with installation and build successful. The standard development ports were already occupied, so manual verification used ports 13080/15180 and preserved the existing database. Date filtering and exact expiry boundaries were covered by automated tests; the manual browser walkthrough verified the name/type/city filters.

**Dependencies:** T01–T07.

---

### T09 — Unified development startup with Turborepo

**Goal**

Run the frontend, API and SQLite initialization with `npm run dev` after installing dependencies.

**Definition of Done**

- Turbo validates ports and initializes the database before either development server starts.
- Initialization is uncached and idempotent, including with a custom database path.
- The frontend proxy follows the configured API port, and invalid or occupied ports fail startup.
- Both servers support hot reload and stop together on Ctrl+C.
- Existing manual initialization, build, test, typecheck and lint commands remain usable.
- README and the committed npm lockfile reflect the new startup workflow.

**Handoff**

- Status: DONE
- Last verified commit: `2a11d58` (implementation; final status recorded in the following documentation commit).
- Completed: Turbo development task graph, uncached SQLite initialization, strict port preflight, configurable API and frontend ports, and updated startup documentation and lockfile.
- Remaining: none for T09.
- Verification: `npm install` succeeded (0 vulnerabilities); `npm run dev -- --dry=json` confirmed `dev:check` -> `db:init` -> parallel API/web dev tasks with caching disabled; `npm test` passed (9 tests), `npm run build`, `npm run typecheck`, `npm run lint`, and `git diff --check` passed. Live integration checks confirmed fresh and repeated initialization (2 users, 50 shows, 1 venue, 100 seats, 5000 show-seat rows), preservation of edited records and seed dates, custom paths and ports, `.env` and shell precedence, direct/proxied health, Vite HMR, API watch restart, Ctrl+C shutdown, invalid and occupied IPv4/IPv6 ports, migration failure preventing both dev servers, and manual `db:init` with an occupied port.
- Known issue: preflight detects conflicts at check time; another process can claim a port before a server binds. Live socket checks required permission outside the sandbox. The existing API shell is unchanged.

**Dependencies:** T02.

---

### T11 — Pending bookings and hold cancellation

**Goal**

Allow authenticated users to view and cancel their active seat holds directly from My Bookings.

**Implementation notes**

- Extend `GET /me/bookings` with active, unexpired holds, expiration timestamps and server time. Read confirmed bookings and pending holds in one SQL snapshot.
- Add a `cancelled` hold status through a backward-compatible SQLite migration.
- Implement authenticated, atomic and idempotent hold cancellation; release every seat of the hold in the same transaction.
- Reject checkout of cancelled holds and preserve successful checkout retries.
- Display active reservations first, with a pending badge, countdown and confirmation dialog for cancellation; refresh at expiry and after cancellation.
- Reconcile cached holds on return to the seat screen and handle cancellation from another tab.
- Document the API contracts and lifecycle decisions.

**Definition of Done**

- My Bookings displays active holds and confirmed bookings belonging to the authenticated user.
- Pending reservations display their remaining lifetime.
- Cancellation requires confirmation and releases all reserved seats atomically.
- Cancelled and expired holds disappear from the active bookings list.
- Repeated cancellation, concurrent checkout and ownership checks are covered by tests.
- Existing databases migrate without data loss.
- The checkout page handles cancelled holds correctly.
- Build, test, typecheck and lint pass.
- README, DECISIONS.md and TASKS.md are updated.

**Handoff**

- Status: DONE
- Last verified commit: `d08b302` (PR #9 review fixes; final status recorded in the following documentation commit).
- Completed: SQLite v3 migration preserving existing hold and booking references; one owner-scoped bookings read for confirmed purchases and active holds; atomic, idempotent authenticated cancellation with stable errors; pending and confirmed cards, server-based countdowns, confirmation dialog, automatic expiry refresh and cached-hold reconciliation. PR #9 was reviewed independently against the domain guardrails and T11 spec; fixed unsupported cancellation bodies, checkout wall-clock dependence, stale same-tab and cross-tab checkout state. Merged the updated main containing T08 and resolved the documentation conflict.
- Remaining: none for T11.
- Verification: clean `npm ci --offline` succeeded (0 vulnerabilities); focused API, migration, concurrency and countdown tests passed (28 tests, 4 files); `npm test` passed (84 tests, 7 files); `npm run build`, `npm run typecheck`, `npm run lint`, `git diff --check` and staged diff check passed. The unsupported-body regression initially failed with 200 instead of 400, then passed. `npm test -- apps/api/src/db/database.test.ts apps/api/src/reservation-kpis.test.ts` passed three consecutive runs (14 tests each), including concurrent v3 migrations and cancellation racing payment or reacquisition on independent SQLite connections. The 50-buyer KPI remains covered. Initial T11 browser verification covered Alice's two-seat cancellation, Bob's immediate reacquisition, expiry from My Bookings and preservation of confirmed tickets. Review browser verification used `PORT=3482 WEB_PORT=5482 DATABASE_PATH=/private/tmp/seathold-t11-review-mj9.sqlite HOLD_DURATION_SECONDS=120 npm run dev`: cancellation in Alice's second tab automatically cleared checkout in the first; failed payment followed by successful retry updated both tabs; a subsequent hold expired on checkout and returned its seat to selection after server verification. No browser console errors observed. Test data and build output are excluded from Git.
- Known issue: lint exits successfully with two pre-existing `react(only-export-components)` warnings in shadcn Badge and Button. No new warnings. HTTP tests require permission to bind a local socket in the sandbox.

**Dependencies:** T04, T05, T06, T07.

---

### T12 — QR codes for confirmed tickets

**Goal**

Allow authenticated users to reveal a unique QR code for every confirmed ticket in My Bookings.

**Implementation notes**

- Issue and persist a unique 256-bit server-generated ticket token for each purchased seat in the existing checkout transaction.
- Backfill previously confirmed tickets through SQLite migration v4.
- Include `qrPayload` in owner-scoped confirmed booking and successful checkout responses.
- Generate QR codes locally using `qrcode.react` and display a QR icon per confirmed seat.
- Use the shadcn Dialog and Tooltip, with fullscreen mobile dialogs below 768 px and large tablet/desktop dialogs.
- Keep ticket verification and admission tracking as future tasks.

**Definition of Done**

- Every confirmed seat has a unique, persistent QR code, including tickets purchased before migration.
- Pending, cancelled and expired reservations have no QR codes.
- Ticket tokens remain isolated by authenticated owner.
- QR codes are readable and dialogs are accessible across screen sizes; missing payloads have clear feedback.
- Migration, checkout and concurrency tests pass.
- Build, tests, typecheck and lint pass.
- README.md, DECISIONS.md and TASKS.md are updated.
- A commit and PR targeting main record the task and actual verification results.

**Handoff**

- Status: DONE
- Last verified commit: `9d02f4f` (implementation; final status recorded in the following documentation commit). [PR #10](https://github.com/Vladyslav0060/seathold/pull/10) opened against `main`.
- Completed: migration v4 with backfill and unique ticket tokens, transaction-scoped issuance, owner-scoped QR payloads, responsive per-seat ticket Dialog and Tooltip, and documentation.
- Remaining: none for T12.
- Verification: `npm ci` succeeded (0 vulnerabilities); `npm run build`, `npm run typecheck`, `npm run lint`, `git diff --check` and `npm test` (87 tests, 7 files) passed. Tests cover token uniqueness and persistence, v4 backfill and rollback/retry, concurrent migrations, concurrent successful payments, cancellation/payment contention, owner isolation, and failed/expired checkout. With `PORT=3483 WEB_PORT=5483 DATABASE_PATH=/private/tmp/seathold-t12-check-20261220-b.sqlite HOLD_DURATION_SECONDS=120 npm run dev`, Playwright checked single- and three-seat bookings, QR absence for pending/cancelled reservations, failed payment, owner isolation, tooltip, keyboard focus restoration, Esc, overlay and Close dismissal, loading/error/retry, missing/malformed payloads and logout. An independent jsQR decoder read the rendered QR screenshots at 320×568, 390×844, 768×1024 and 1440×900, matching the API payloads; all purchased tickets were distinct and stable after reload. No browser page errors or warnings. Test servers stopped.
- Known issue: lint exits successfully with two pre-existing shadcn Button and Badge warnings. QR readability was verified with a software decoder using browser screenshots; a physical scanner was not used.

**Dependencies:** T05, T10, T11.

---

### T13 — Final audit corrections and submission readiness

**Goal**

Resolve the final audit findings and verify the candidate brief deliverables, including an honest compatibility copy of the agent instructions.

**Definition of Done**

- The catalogue supports concert, theatre, sport and stand-up across migration, seed, API and UI; migration retains IDs, dates, reservations, bookings and QR tokens.
- HTTP input validation is at the application boundary, including malformed URL and unsupported request encodings; client errors have appropriate statuses.
- The API and frontend share transport contracts. Seat checkout loads only the current show and its owner-scoped hold state.
- Checkout resumes from server state after response loss, reload or a new session, handles multiple holds and terminal/foreign holds, and retains idempotent payment and cancellation behavior.
- Countdown rendering is isolated from the seat grid and confirmed booking list; frontend regression tests are reproducible.
- All required KPI tests, clean install, build, test, typecheck, lint, E2E and diff checks pass; README, DECISIONS and TASKS reflect verified results.
- CLAUDE.md contains the complete AGENTS.md content and the user's compatibility comment. Public repository and all four deliverables are verified; a PR targeting main records the work.

**Handoff**

- Status: DONE
- Base: `9735126`; AI workflow correction cherry-picked as `0956e12`. Implementation commits: `2c6ad13`, `0cfef5f`, `2cd49ec`.
- Completed: v5 catalogue migration and four required show types, shared transport contracts, HTTP validation, show/owner-scoped seat snapshot, server-backed checkout recovery including copied links and multiple holds, isolated countdowns, six checked-in browser regression scenarios, audit documentation and CLAUDE.md compatibility copy.
- Independent review: fixed stale payment feedback when navigating between holds, stale success banner masking an acquisition conflict, and loss of checkout destination through login. All three are covered by browser regression tests.
- PR: [#12 — T13 final audit corrections and submission readiness](https://github.com/Vladyslav0060/seathold/pull/12), targeting `main`.
- Remaining: none for T13.
- Verification: `npm ci` (463 packages; two pending install-script warnings), `npm run build`, `npm test` (107 tests, 7 files), `npm test -- apps/api/src/reservation-kpis.test.ts` (6 tests), `npm run typecheck`, `npm run lint`, `git diff --check` all passed. Initial HTTP suite run in sandbox failed with `listen EPERM`; approved local socket access allowed a successful rerun. `E2E_CHROMIUM_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' npm run test:e2e` passed 6/6 in 28.6s. The two existing shadcn Fast Refresh lint warnings remain.

**Dependencies:** T12.

---

## 5. Minimal repository documentation

Keep the required project context at the repository root so both reviewers and AI assistants find it immediately:

```text
README.md       # How to install, run, test and evaluate the result
AGENTS.md       # Primary instructions and constraints for Codex
CLAUDE.md       # Compatibility copy of the primary instructions
TASKS.md        # Ordered work plan, status and session handoffs (this file)
DECISIONS.md    # Required architecture decisions and AI workflow evidence
```

Do not add a `docs/` directory until there is content that does not belong in these four files.
Avoid duplicating the same architectural description across all files:

- `README.md` is for the reviewer.
- `AGENTS.md` is for persistent AI operating rules.
- `TASKS.md` is for execution state and next actions.
- `DECISIONS.md` is for rationale and trade-offs.

## 6. Task status and handoff convention

Update the task index before ending a work session. Use only these states:

- `TODO`: not started.
- `IN_PROGRESS`: the only task currently being changed.
- `BLOCKED`: cannot continue; add a one-line reason.
- `DONE`: all Definition of Done items are satisfied.

For the active task, append a small handoff block beneath its Definition of Done:

```md
**Handoff**

- Status: IN_PROGRESS
- Last verified commit: `<sha>`
- Completed: `<facts only>`
- Remaining: `<specific unchecked items>`
- Verification: `<commands and results>`
- Known issue: `<none or concise issue>`
```

Remove obsolete handoff text when the task becomes `DONE`; Git history preserves it if needed.

## 7. AI workflow for low-token sessions

### Start a new session for one task

1. Select the first `TODO` task whose dependencies are `DONE` and mark only it `IN_PROGRESS`.
2. Start a fresh chat/session. Do not paste the whole candidate PDF or previous conversation.
3. Give the assistant access to the repository, then ask it to read only:
   - `AGENTS.md` in full;
   - the Task Index and the selected task section in `TASKS.md`;
   - `DECISIONS.md` only when the task touches an existing decision;
   - the directly relevant source files and tests discovered from imports.
4. Provide one concrete goal: implement only the selected task and satisfy its DoD.
5. Require a short plan before edits, then implementation, focused verification and a concise handoff.
6. Review the diff yourself. Ask questions about suspicious code instead of requesting broad rewrites.
7. Run the relevant commands locally. Commit only after the DoD is satisfied.
8. Update the task status and handoff, then end the session.

### Minimum prompt template

```text
We are implementing SeatHold Lite. Work only on task <Txx> from TASKS.md.

Read first:
1. AGENTS.md (entire file)
2. TASKS.md: Delivery principles, Task Index and section <Txx>
3. DECISIONS.md only if <Txx> touches an existing architecture decision
4. Relevant implementation files and tests; discover them from imports, do not scan unrelated files

Current state:
- Dependencies complete: <IDs>
- Last verified commit: <SHA>
- Known issue/constraint: <one sentence or none>

Your job:
- Propose a short implementation plan.
- Implement only <Txx>; do not add optional features or refactor unrelated code.
- Preserve the domain invariants in AGENTS.md.
- Run focused tests, type-check affected packages and report exact results.
- Update TASKS.md status/handoff, but do not claim DONE unless every DoD item is met.
- Summarize changed files, trade-offs and any remaining risk.
```

### What not to send to every session

- The full original PDF after its requirements are captured in the repository files.
- Entire chat transcripts or previous AI explanations.
- Full source trees copied into the prompt; let the coding assistant read relevant files.
- Build logs from successful old runs.
- Optional feature ideas while a P0 task is active.

### When to reset context

Start a new session when any of these is true:

- The current task is committed and the next task has a different concern.
- The assistant repeatedly forgets constraints or proposes unrelated refactors.
- The conversation contains several superseded designs or large error logs.
- More than one major implementation approach has been attempted.
- You need an independent review of concurrency, security or tests.

Continue the same session only for a small correction directly caused by the current task. Before
resetting an unfinished session, update the handoff block with verified facts, current commit, failing
command and remaining work. The next session should trust repository state, not a prose reconstruction.

## 8. Suggested commit sequence

```text
chore: initialize full-stack workspace and AI instructions
feat: add database schema and deterministic seed data
feat: add authentication and show discovery
feat: implement atomic seat holds and expiry
feat: add mock checkout and user bookings
chore: configure frontend routing and UI infrastructure
feat: build SeatHold user flow
test: verify concurrent holds and deterministic expiry
docs: document decisions, setup and cut scope
```

Commit messages may differ, but each commit should be buildable, focused and truthful. Do not create
empty commits merely to imitate activity, and do not squash the history before submission.
