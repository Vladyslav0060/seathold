# SeatHold Lite — decisions

MVP architecture and verification record. SQLite was explicitly confirmed by the user during T01.

## 1. Seat ownership and locking

- Considered: PostgreSQL row locks; SQLite write transactions.
- Chosen: SQLite via Node.js `node:sqlite`, a local database file and explicit SQL. Acquire the database write lock with `BEGIN IMMEDIATE` before validating and acquiring every requested seat in one transaction. Process seats in stable order.
- Trade-off: local startup needs no database server or Docker setup. SQLite serializes writes, so throughput is constrained by transaction duration. Connections use a five-second busy timeout and services keep write transactions short.
- T04 uses the existing transaction helper and SQLite busy timeout. Acquisition takes the write lock before reading time or validating target rows, visits sorted seat IDs, and rolls back cleanup and acquisition together if a target is unavailable.
- T07 verification: 50 authenticated buyers submitted competing HTTP requests across five API workers with independent connections to one file-backed database. A synchronized first request on each worker ensures overlapping contenders. Five consecutive focused runs verified exactly one `201`, 49 `409 SEAT_UNAVAILABLE` responses, one active hold belonging to the winner and no partial seat assignment. The dedicated multi-seat conflict test verified that the available seat stayed unassigned. No locking changes were needed.

## 2. Hold expiration

- Considered: scheduled cleanup; lazy expiration during reads and writes.
- Chosen: evaluate expiration using a server clock; reclaim expired target seats inside the acquisition transaction. Return `expiresAt` for the frontend countdown.
- Trade-off: expired records can remain stored until accessed; correctness must always use the timestamp, independent of cleanup.
- T04 reads derive availability without mutating the database. Acquisition reclaims the entire expired hold when any of its seats is targeted, preserving the expired hold record for lifecycle checks. Expiry is inclusive at the cutoff (`expires_at <= now`), and the default duration is 300 seconds, configurable at startup.
- Verification: exact-boundary expiry, complete expiration cleanup, rollback, configurable duration and two parallel competing acquisitions using independent SQLite connections passed in T04. The contention test verified exactly one active hold and both seat assignments in the database.
- T07 independently verified that a seat is still held one millisecond before expiration, becomes available exactly at expiration, and can be acquired by another buyer. SQLite retains the expired original hold and records the replacement owner and expiry. Each case uses a newly migrated database and a fixed fake clock.

## 3. Late payment and repeated checkout

- Considered: trusting payment success alone; validating ownership and expiration during confirmation.
- Chosen: confirm only an owned, unexpired hold inside the booking transaction. Reject late success; return the existing booking on repeated successful checkout.
- Trade-off: mock payment stays simple. A real integration would void or refund a successful payment received after expiry. Payment reconciliation and refunds are outside this MVP.
- T05 checks ownership under `BEGIN IMMEDIATE`, then returns an existing confirmed booking on successful retries, even after the original hold expires. For active holds, the injected clock determines eligibility. Failure leaves an eligible hold unchanged; a failure on a confirmed hold returns `HOLD_ALREADY_CONFIRMED`. Expired holds remain eligible for lazy reclamation and payment returns `HOLD_EXPIRED`; missing and foreign holds share `HOLD_NOT_FOUND`. The booking, seat ownership transfer and hold confirmation commit together, using the existing schema and unique booking per hold. Booking reads filter by the authenticated owner.
- Verification: seven focused API tests passed, including payment at the exact expiry boundary, late payment after another buyer acquires and buys the seat, overlapping success requests, retry after expiry, user isolation and rollback after a forced confirmation failure. The full suite passed (69 tests); build, type-check and lint passed.

## 4. AI workflow and review evidence

Use one task per session. The assistant implements the selected task from `TASKS.md` under the rules in `AGENTS.md`, runs its checks and records the verified handoff. Implementation and handoff commits preserve the review history. The user reviews focused changes and can correct architectural choices before subsequent tasks build on them.

The following are observed mistakes recorded during planning and implementation. Each entry describes the original problem, the detection method and the correction.

- Planning observed mistake: `AGENTS.md` was created before all final decisions had been made. This was overlooked while planning continued in chat, resulting in a deviation from the original plan. The discrepancy was identified during task planning. Fix: `AGENTS.md` was promptly updated and checked against the current plan.
- T01 observed mistake: the assistant followed stale PostgreSQL instructions, adding Compose despite the user's intended SQLite choice. The user caught the mismatch before any database implementation. Fix: remove Compose and align TASKS.md, AGENTS.md and this decision with SQLite; verify no PostgreSQL runtime configuration remains.
- T04 observed mistake: the initial configuration change read `HOLD_DURATION_SECONDS` in the API listener but omitted it from Turbo's strict-mode environment allowlist. Inspection of `turbo.json` caught the omission. Fix: pass the variable through to the dev task. The Turbo dry run confirmed the shell override reaches the task, and a live built-API check verified the configured duration in the database.
- T10 observed mistake: the first shadcn CLI invocation used the generated style name (`radix-nova`) as the preset name. The CLI rejected it. Fix: use `--base radix --preset nova`; initialization succeeded and generated the intended neutral Radix Nova configuration. Build and browser verification passed.
- T06 observed mistake: the initial seat grid used a 340px minimum width, causing the tenth column to be partially hidden at a 390px mobile viewport. Browser screenshot inspection exposed the issue. Fix: reduce the minimum grid width to 288px and keep horizontal scrolling available for narrower viewports. A repeated browser flow and screenshot confirmed all ten columns fit at 390px without document overflow.

- T11 observed mistake: the first cached-hold reconciliation updated React state synchronously inside an effect, triggering a `react(set-state-in-effect)` lint warning. Fix: reconcile against the asynchronous bookings response within the seat-page load, guard aborted requests and only clear the matching stored hold. Lint then reported only the two pre-existing shadcn warnings.

- T11 review found that checkout still cleared holds using the browser wall clock, cancellation accepted nonempty bodies skipped by the JSON parser, and cancelled holds could remain in another checkout tab. The unsupported-body HTTP regression returned 200 before the fix. Fix: validate the raw fallback body only for cancellation, anchor both countdowns to the server response, reconcile cached hold identity against a fresh server response, and notify other open tabs after cancellation or checkout.

T08 reviewed the recorded implementation steps in Git history, reran the full suite
after a clean dependency install and manually exercised the application as Alice and Bob.
The T04 configuration correction is present in `turbo.json` and the T06 seat-grid
correction is present in `apps/web/src/pages/seats.tsx`. See the T08 handoff for current
check results.

## Workspace handoff

T01 uses npm workspaces `apps/api` and `apps/web`. The original empty `backend/` and `frontend/` directories are unused.

## T02 — seed and time conventions

- User choice: generate events over the next 30 days from first initialization; use English event names, Polish cities and Alice/Bob demo logins.
- Chosen: days 1–30 after the injected clock's UTC calendar date at 19:00 UTC; stable IDs; a transactional seed marker prevents later runs from changing dates or duplicating data. Store timestamps as UTC Unix milliseconds.
- Trade-off: the demo catalogue eventually becomes historical; normal initialization deliberately preserves it. Demo Hall is one synthetic seat layout reused across cities.
- Use salted scrypt hashes for seeded passwords, with the stored format documented in README. T03 added login and persisted sessions.
- Schema migrations and seed writes each use a short `BEGIN IMMEDIATE` transaction. Foreign keys, unique originating hold per booking and exclusive seat ownership constraints support reservation services. T04 and T05 enforce runtime expiry and checkout eligibility.
- Verification: database smoke tests passed (5 tests); complete suite passed (6 tests); build, type-check and lint passed. Two real `npm run db:init` invocations succeeded. Local HTTP tests and the tsx CLI required running outside the sandbox to open local sockets; this was an environment restriction, not an application failure.

## T03 — authentication and catalogue defaults

- Chosen: opaque 32-byte random bearer tokens with 24-hour persisted SQLite sessions; store only SHA-256 token hashes. Password verification uses the existing salted scrypt format and asynchronous derivation. Identity and session expiry come from the server and injected Clock.
- Considered: JWT and HttpOnly cookie sessions. Opaque bearer sessions avoid signing-key configuration and fit the planned API client; clients must protect tokens. Refresh, server logout and cleanup are outside T03.
- Catalogue is public. Combine literal name substring search, exact type/city and inclusive UTC calendar dates; use a next-day exclusive upper SQL boundary. SQLite ASCII case folding matches the English seed names; full Unicode search is outside the MVP.
- Verification: 41 tests passed, including session persistence, exact expiry, populated v1 upgrade and date boundaries; build, type-check and lint passed.
## T09 — development startup

- Chosen: Turbo runs a port preflight and the existing SQLite migration/seed command before both persistent development tasks. These tasks are uncached because they depend on local state. The API and frontend ports default to 3000 and 5173 and can be overridden explicitly.
- Observed AI mistake: the initial preflight used wildcard network listeners only. Integration testing on macOS showed that an existing IPv4 loopback listener was missed and the dev servers started. The corrected preflight checks IPv4 and IPv6 loopback and wildcard addresses. Regression tests and live occupied-port checks passed for both address families. Port availability is checked before initialization; it can change before the servers bind.


## T11 — pending reservations and explicit cancellation

- Chosen: keep temporary reservations in `holds` and purchases in `bookings`. Extend the owner-scoped bookings read with active, unexpired holds using one SQL statement and a single server-clock sample. A pending entry is a projection of an active hold. Cancelled and expired holds remain recorded for lifecycle checks and are omitted from this read.
- Chosen: retain the original expiry when explicitly cancelling and record a distinct `cancelled` status. Cancellation validates ownership and eligibility under `BEGIN IMMEDIATE`, releases all owned seats and changes status in one transaction. Repeated cancellation of the same owned hold returns its original terminal result; expired and confirmed holds return stable conflicts. Checkout rejects cancelled holds while preserving confirmed retries.
- Trade-off: adding a value to the SQLite status constraint requires a v3 table rebuild. The migration temporarily disables foreign-key enforcement on its connection, checks all references inside the transaction before committing and restores enforcement afterward. Existing bookings and seat references are preserved.
- Both checkout and My Bookings derive countdowns from a server response and elapsed monotonic time. Reaching zero triggers server revalidation; storage is cleared only for the matching hold after server-confirmed terminal state. Same-origin browser notifications after cancellation and checkout trigger revalidation in other tabs, with a focus refresh fallback. SQLite remains the source of truth for cancellation, expiration and payment races.
- Verification: 79 tests passed, including a populated v2 migration with active, expired and confirmed holds, migration rollback, cancellation rollback, exact-boundary expiry, idempotency, and an HTTP race on two independent SQLite connections. Browser checks verified confirmation, release, re-reservation by another user, automatic expiry and stale checkout recovery. Build, typecheck and lint passed.
- PR #9 review verification: full suite passed (84 tests), including consecutive successful runs of the migration and contention tests on independent connections, invalid cancellation body rejection and countdown tests with skewed wall clocks. The browser verified cancellation clearing checkout in another tab, failed-payment retry, confirmed-list refresh in the other tab and server-verified expiry on checkout. Build, typecheck and lint passed.

## T12 — ticket QR codes

- Chosen: one ticket per purchased show-seat. Store a unique 32-byte random base64url token in `show_seats.ticket_token`. Migration v4 adds the column, rejects tokens on unsold seats, creates a unique index and backfills existing purchases under the write lock.
- Issue tokens with seat sale in the existing checkout transaction. Successful retries read the originally committed tokens. Owner-scoped confirmed booking and checkout responses expose `seathold:v1:<token>` as `qrPayload`; pending reservations and seat availability responses omit it.
- Trade-off: persist the opaque token to support repeated display and future server lookup. The SQLite file and ticket payloads must be protected. Ticket copies remain equivalent until admission validation and redemption are implemented.
- Generate an SVG locally with qrcode.react and render it in a responsive shadcn Dialog. The client uses the server-issued payload.
- Verification: 87 tests passed, including independent SQLite connections racing migrations and successful payments, rollback after a failed backfill or confirmation, and owner isolation. A Playwright flow and an independent jsQR decoder verified the rendered tickets at four viewport sizes and their stability after reload. The first browser harness used a fixed delay for its loading-state assertion and missed the transient state; gating the mocked response until the loading indicator appeared resolved it. The repeated flow passed without browser errors or warnings. Build, typecheck and lint passed.

## T13 — final audit corrections

- The original brief specifies concert, theatre, sport and stand-up. The initial plan omitted those concrete enum values and used cinema. The final acceptance review identified the discrepancy. Migration v5 converts legacy cinema demo entries deterministically and preserves existing seat ownership, booking references and ticket tokens. Fresh seed data uses the four required types.
- The audit identified that checkout recovery required tab-scoped hold metadata. Chosen: derive current checkout from a show-scoped, owner-scoped server snapshot, with a URL hold ID identifying the reservation to resume. A missing acquisition response or browser metadata no longer loses the checkout path. The server remains authoritative at expiry, cancellation and payment.
- Shared TypeScript transport contracts define the responses used by both applications. Request validation remains in the HTTP boundary; targeted show reads avoid downloading unrelated catalogue and booking history.
- The primary AI tool used for development was Codex. The original task requests CLAUDE.md; the final compatibility copy records that fact explicitly. This does not claim the project was built using Claude Code.

- Independent T13 review detected that delayed payment results could display a message for the previously selected hold, that a confirmed-hold banner could obscure a subsequent acquisition failure, and that protected checkout links lost their destination at login. The frontend now scopes asynchronous feedback to the selected route, displays current acquisition failures, and preserves local checkout destinations through authentication. The added Playwright cases passed for all three regressions.
- Verification: clean `npm ci` installed 463 packages with two pending install-script warnings; build, typecheck, lint and diff checks passed. `npm test` passed 107 tests across seven files and the focused KPI suite passed all six cases. The initial sandbox run failed with `listen EPERM`; the same tests passed when local socket access was permitted. Six Playwright E2E cases passed using local Chrome and a fresh temporary database. The root lint command retains the two existing shadcn Fast Refresh warnings.
