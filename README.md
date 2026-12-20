# SeatHold Lite

SeatHold Lite lets two demo buyers discover shows, reserve one or more seats for five minutes,
simulate payment and view or cancel their own active reservations alongside confirmed bookings.
Atomic reservation, cancellation and checkout transactions prevent double allocation even when buyers compete for the same seat.

## Run locally

Requires Node.js 24+ and npm. SQLite uses Node's built-in `node:sqlite`;
no Docker or database server is required.

```sh
npm ci
npm run dev
```

Turborepo checks the development ports, initializes SQLite, and then starts the API
and frontend in watch mode. Open http://localhost:5173. The API runs at http://localhost:3000 by default;
`GET /health` returns `{"status":"ok"}`. Vite proxies `/api/*` to the API
(for example `/api/health`). Both processes stop with Ctrl+C.

Optional: copy `.env.example` to `.env` to override API settings. Vite automatically
uses the configured `PORT` for its API proxy. `WEB_PORT` defaults to 5173 and can
be overridden for a second local checkout. Shell
environment variables take precedence over `.env`. If a port is unavailable or invalid,
development startup fails with an error.
`DATABASE_PATH` defaults to `../../.data/seathold.sqlite`, resolved relative to
`apps/api` independently of the current working directory. Absolute paths also work.
Initialization is explicit: `npm run db:init` creates parent directories, runs versioned
SQL migrations and seeds the database. Repeating it preserves existing data and dates.
The API opens the database and applies pending migrations at startup; it does not seed automatically.
`HOLD_DURATION_SECONDS` defaults to 300 (five minutes) and must be a positive integer
within the supported timestamp range. It can be set in the shell or `.env`.

## Demo credentials

| Email | Password |
| --- | --- |
| alice@example.com | AliceDemo123! |
| bob@example.com | BobDemo123! |

The credentials above are intentionally public demo values.
Passwords are stored as salted scrypt hashes (`scrypt:<hex salt>:<hex key>`, 64-byte key,
Node default parameters). The seed creates one demo venue, 100 physical seats in rows
1–10 and columns 1–10, 50 English-named shows in Polish cities, and 100 available seats
per show. The catalogue includes concert, theatre, sport and stand-up events. IDs and
catalogue generation are stable; salts are random. Migration v5 converts the former cinema
demo entries and their Movie Night names, retaining event IDs, dates, seat assignments,
reservations, purchases and QR tokens. Dates span days
1–30 after the first initialization's UTC calendar date at 19:00 UTC. Demo Hall is a
shared synthetic layout for all cities. Seed dates and bookings persist across restarts.
To start a separate demo without affecting the existing data, use a fresh database path
via `DATABASE_PATH`.

## Reviewer walkthrough

Use a fresh database for this walkthrough, or choose a show with all three seats available.

1. Sign in as Alice and open a show from the catalogue. Try the name, type, city
   and UTC date filters.
2. In a separate browser tab, sign in as Bob and open the same show. Select seats
   1 and 3 of row 1 without submitting.
3. As Alice, select seats 1 and 2 of row 1 and click **Hold 2 seats**. Observe the
   five-minute countdown and the seats marked **Held by you**.
4. As Bob, submit the earlier selection. The overlapping seat causes a conflict,
   both of Alice's seats are marked **Held by someone else**, and seat 3 remains
   available.
5. As Alice, simulate a failed payment, then a successful one within the hold.
   Open **My Bookings** and verify the two confirmed seats.
6. As Bob, refresh the seat map and verify both seats are sold. Open **My Bookings**
   to see an empty list, then reserve and buy seat 3. Each buyer sees only their own
   confirmed booking, including after reload.
7. On an available show, reserve two seats as Alice and open **My Bookings** in another
   tab signed in as Alice. Confirm cancellation of the pending reservation. The original
   checkout clears automatically, both seats become available, and confirmed tickets remain.

For a quick expiry demonstration, start the app with `HOLD_DURATION_SECONDS=10 npm run dev`
after stopping the existing instance. Hold an available seat and wait for the expiry.
Refresh the other buyer's seat map and acquire the seat again. The automated tests verify
the exact expiry boundary and rejection of late payment without real-time delays.

## Quality checks

```sh
npm run build
npm test
npm run typecheck
npm run lint
```

For reproducible browser regression tests, install Chromium once and run the E2E suite:

```sh
npx playwright install chromium
npm run test:e2e
```

The E2E runner starts both dev servers with an isolated temporary database and removes
it after the run. Default test ports are 43621 and 43622; override `E2E_API_PORT` and
`E2E_WEB_PORT` if necessary. `E2E_CHROMIUM_PATH` optionally points to an installed
Chromium-compatible browser.

Vitest covers schema constraints and upgrades, persisted seed data, initialization idempotency,
seed rollback, the fake clock, authentication, catalogue filtering, atomic holds, expiry,
concurrent acquisitions using independent SQLite connections, checkout, booking ownership,
cancellation, concurrent migrations and server-based countdown calculations.
The required reservation KPI tests in `apps/api/src/reservation-kpis.test.ts` create a fresh
file-backed database for each case and 50 distinct authenticated buyers. They submit 50
competing HTTP requests across five API worker threads and assert exactly one `201` and 49
`409 SEAT_UNAVAILABLE` responses, with one active hold in SQLite. They also verify seat
availability and reacquisition at the exact fake-clock expiry boundary and all-or-nothing
multi-seat acquisition. The final clean-install verification passed 107 automated tests
across seven files, all six dedicated KPI tests and six Playwright browser regressions.
Build and typecheck passed. Lint passed with two existing Fast Refresh warnings in
the shadcn Button and Badge components. See [TASKS.md](TASKS.md) for the actual commands.

Build outputs live in each app's ignored `dist/` directory. After building, `npm start -w @seathold/api`
runs the API; `npm run preview -w @seathold/web` previews the frontend build.

## Architecture

```text
Browser (React / Vite / React Router)
  -> /api proxy -> Express (app.ts, Zod request validation)
      -> auth.ts / shows.ts / holds.ts / bookings.ts
          -> node:sqlite (db/database.ts, schema.ts, seed.ts)
```

The API is a modular monolith. Authentication derives identity from an opaque bearer
session, and services receive a server clock. SQLite stores users, sessions, shows,
physical seats, per-show seat ownership, holds and bookings. Each show-seat row can
have one hold or one booking. Timestamps are UTC Unix milliseconds. `systemClock`
supplies production time and `FakeClock` advances deterministically in tests.
Reservation, cancellation and payment writes acquire a
`BEGIN IMMEDIATE` transaction before checking eligibility. Cancellation releases all held
seats atomically; checkout commits the booking, seat ownership transfer and hold confirmation atomically.
Shared transport types are declared in `@seathold/contracts` and imported by both applications.
The frontend uses Tailwind CSS v4 and shadcn/ui (Radix, Nova, neutral light theme).
See [DECISIONS.md](DECISIONS.md) for locking, expiration, late payment and AI review evidence.

## MVP scope and limitations

- Payment is simulated. Real payment processing, voids, refunds and reconciliation are excluded.
- The catalogue is seeded and registration, password reset, guest checkout, admin UI and
  ticket scanning and admission tracking are excluded. There is no session refresh or server-side logout.
- Seat availability refreshes on demand and after relevant actions. Open tabs of the same
  browser notify one another after acquisition, cancellation and checkout. Server-pushed live updates and
  background cleanup are excluded. Expired holds can remain stored until a relevant write.
- The SQLite file uses serialized writes and a bounded busy timeout. Multi-host deployment,
  production hardening and load testing beyond the required contention test are outside the MVP.
- The browser stores bearer sessions in tab-scoped session storage and an optional selected
  hold ID in the checkout URL. Countdown displays use server timestamps and elapsed monotonic time.
  The server determines eligibility and returns the owner’s current hold state.

## AI workflow

Development used Codex with primary instructions in [AGENTS.md](AGENTS.md).
[CLAUDE.md](CLAUDE.md) is provided for compatibility with the submission format. The
observed AI mistakes, review process and three core architecture decisions are in [DECISIONS.md](DECISIONS.md).

## Frontend setup

Sign in at `/login`, browse and filter `/shows`, choose seats and checkout at `/shows/:showId`,
and view confirmed tickets and unexpired seat reservations at `/bookings`. Pending reservations
show their remaining time and can be cancelled there after confirmation, immediately releasing
all reserved seats. Use **Resume checkout** on a pending reservation to continue from
its server-issued hold ID. A single active hold resumes automatically on the show page,
and multiple active holds can be selected there. Each confirmed seat has a QR button that opens its ticket in a fullscreen
dialog on mobile or a large centered dialog on wider screens. The QR encodes a persistent
server-issued ticket token. Treat the displayed code as a bearer credential because anyone
with a copy can present it. The browser retains the session in tab-scoped session storage. Checkout reconciles the
selected URL hold ID against the current show and the owner’s active server reservations,
including after reload, response loss or a new session. Sign out
from the navigation bar to switch accounts. The server decides whether payment or cancellation can succeed.
Shared UI components live in `apps/web/src/components/ui`. The `@/*` alias maps to
`apps/web/src/*` in TypeScript and Vite. Add components through the shadcn CLI
from the repository root, for example:

```sh
npx shadcn@latest add button -c apps/web
```

Register the shadcn MCP server in Codex from the repository root. Replace the example
path with the absolute path to the checkout's `apps/web` directory.

```sh
codex mcp add shadcn -- npx -y shadcn@latest mcp -c /absolute/path/to/seathold/apps/web
codex mcp get shadcn
```

Restart Codex after registration. Use its shadcn MCP tools to search the registry and
retrieve component examples before adding components. See [shadcn MCP setup](https://ui.shadcn.com/docs/mcp#codex).

Setup references: [Vite scaffolding](https://vite.dev/guide/),
[Express installation](https://expressjs.com/en/5x/starter/installing/).

## API contracts

Paths below are API paths; through Vite, prefix them with `/api`.
Requests and responses use JSON. Errors have the shape
`{"error":{"code":"INVALID_INPUT","message":"Invalid request input"}}`.
Unknown/repeated query parameters and unknown body fields are rejected (`400`),
as are invalid JSON, malformed URL encoding, dates and filter values. Unsupported request
encodings return `415`; bodies over the limit return `413`. Unexpected failures return `500`
without database details.

- `POST /auth/login` — body `{"email":"alice@example.com","password":"AliceDemo123!"}`.
  Returns `200` with `{token, expiresAt, user: {id, email}}`. Email matching is case-insensitive;
  passwords are exact. Wrong credentials return `401 INVALID_CREDENTIALS`.
- `GET /me` — requires `Authorization: Bearer <token>`; returns `{id, email}`.
  Identity comes solely from the server session; body/query `userId` is rejected.
  Missing, malformed, unknown or expired tokens return `401 UNAUTHORIZED`.
- `GET /shows` — public; returns `{shows: [{id, name, type, city, startsAt}]}`,
  ordered by start time then ID, without pagination. An empty result is `{shows: []}`.
  Optional filters combine with AND: `search` (literal substring, ASCII case-insensitive
  for the English catalogue; `%` and `_` are literal), `type` (`concert`, `theatre`, `sport`, `stand-up`),
  `city` (exact, case-sensitive), `dateFrom` and `dateTo` (real `YYYY-MM-DD` dates).
  Dates include the whole UTC calendar day; either bound may be omitted, and the lower
  bound must not exceed the upper. Text filters are trimmed, non-empty and at most 200 characters.
- `GET /shows/:showId/seats` — requires a bearer token. Returns
  `{show, seats: [{id, rowNumber, seatNumber, state}], activeHolds, serverNow, selectedHoldStatus}`.
  Seats are ordered by row and seat number. Active holds belong to the authenticated user
  for this show only and contain `{id, showId, seatIds, expiresAt}`. Optional query `holdId`
  selects a hold whose status is `active`, `confirmed`, `cancelled`, `expired` or `null`
  (absent, foreign or wrong-show hold). Expired active records project as expired at the cutoff.
  Show, layout and hold state are read from a consistent database snapshot. Ticket payloads are omitted.
  States are `available`, `held_by_me`, `held_by_other` and `sold`.
  Expired holds appear available at and after their expiry timestamp.
  An unknown show returns `404 SHOW_NOT_FOUND`.
- `POST /holds` — requires a bearer token. Body
  `{"showId":"show-01","seatIds":["seat-1-1","seat-1-2"]}`.
  Accepts 1–100 unique, nonempty seat IDs (at most 200 characters each, without
  surrounding whitespace), and returns
  `201` with `{id, showId, seatIds, expiresAt}`. IDs are returned in stable order.
  If any requested seat does not exist for that show, is actively held (including by
  the caller), or is sold, the entire operation returns `409 SEAT_UNAVAILABLE`.
  Unknown shows return `404 SHOW_NOT_FOUND`. Invalid or missing tokens return
  `401 UNAUTHORIZED` for both seat endpoints.
  The service releases all seats of affected expired holds within the acquisition
  transaction. Reads calculate availability without mutating stored holds.
- `POST /holds/:holdId/pay` — requires a bearer token. Body `{"result":"success"}` or
  `{"result":"failure"}`. Success returns `200` with `{result: "success", booking}`.
  The booking, sold seats and confirmed hold are committed in one write transaction.
  Failure for an active, unexpired hold returns `200` with `{result: "failure"}` and
  preserves the hold and its original expiry. Repeating a successful checkout returns
  the original booking even after the initial expiry; a failure on a confirmed hold
  returns `409 HOLD_ALREADY_CONFIRMED`. Expired holds return `409 HOLD_EXPIRED` at
  and after expiry. Missing and other users' holds both return `404 HOLD_NOT_FOUND`.
  Cancelled holds return `409 HOLD_CANCELLED` for both payment results.
  In a real payment integration, a late payment would need to be voided or refunded.
- `POST /holds/:holdId/cancel` — requires a bearer token and accepts an empty body or `{}`.
  Returns `200` with `{holdId, status: "cancelled"}` for an owned, active, unexpired hold.
  Marks the hold cancelled and releases all its seats in one write transaction. Repeating
  cancellation returns the same response, even after the initial expiry. Expired and confirmed
  holds return `409 HOLD_EXPIRED` and `409 HOLD_ALREADY_CONFIRMED` respectively. Missing and
  foreign holds return `404 HOLD_NOT_FOUND`.
- `GET /me/bookings` — requires a bearer token. Returns `{bookings: [...], serverNow}` for
  the authenticated owner, ordered by booking or hold creation time (newest first; ID breaks ties).
  Confirmed entries contain `{id, holdId, status: "confirmed", bookedAt, show, seats}`;
  pending entries contain `{id, holdId, status: "pending", createdAt, expiresAt, show, seats}`
  with `id` equal to `holdId`. Show includes `{id, name, type, city, startsAt}` and seats include
  `{id, rowNumber, seatNumber}`, ordered by row and seat number. Only active holds with
  `expiresAt > serverNow` appear. Confirmed seats additionally have `qrPayload`
  (`seathold:v1:<token>`, or `null` if unavailable), also returned by successful checkout.
  Each token is unique to a purchased show-seat, persisted across retries and restarts, and
  backfilled by migration v4 for previous purchases. Pending seats contain only their position.
  The `bookings` array is empty if the owner has neither confirmed
  bookings nor active holds. The API rejects supplied identity fields and returns `401 UNAUTHORIZED`
  for missing or invalid authentication.

All response timestamps are ISO 8601 UTC strings. Sessions last 24 hours and persist across
API restarts. Only SHA-256 token hashes are stored; bearer tokens are returned only at login.
Expiry uses the injected server Clock, including rejection exactly at `expiresAt`.
There is no refresh, server logout or background cleanup in T03. Clients can discard a token;
it remains valid until expiry. Registration and password reset are outside the MVP.

```sh
curl -s http://localhost:3000/auth/login -H 'Content-Type: application/json' --data '{"email":"alice@example.com","password":"AliceDemo123!"}'
curl -s http://localhost:3000/me -H 'Authorization: Bearer <token-from-login>'
curl -s 'http://localhost:3000/shows?search=concert&type=concert&city=Warsaw&dateFrom=2030-01-01&dateTo=2030-01-31'
curl -s http://localhost:3000/shows/show-01/seats -H 'Authorization: Bearer <token-from-login>'
curl -s http://localhost:3000/holds -H 'Authorization: Bearer <token-from-login>' -H 'Content-Type: application/json' --data '{"showId":"show-01","seatIds":["seat-1-1","seat-1-2"]}'
curl -s 'http://localhost:3000/holds/<hold-id>/pay' -H 'Authorization: Bearer <token-from-login>' -H 'Content-Type: application/json' --data '{"result":"success"}'
curl -s http://localhost:3000/me/bookings -H 'Authorization: Bearer <token-from-login>'
```

The date example is illustrative: use dates from your seeded catalogue.
`createApp({db, clock, holdDurationSeconds})` keeps HTTP construction separate from the listener and supports isolated tests. The duration is optional.
