# SeatHold Lite

Minimal React + Express workspace with SQLite schema and demo data.
Authentication, show discovery, seat holds and checkout are planned in TASKS.md.

Requires Node.js 24+ and npm. SQLite uses Node's built-in `node:sqlite`;
no Docker or database server is required.

```sh
npm install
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
Development initialization creates parent directories, runs versioned SQL migrations
and seeds the database before either server starts. You can also initialize manually
with `npm run db:init`. Repeating initialization preserves existing data and dates.
The API shell does not yet query the database.

Demo credentials (login API arrives in T03):

| Email | Password |
| --- | --- |
| alice@example.com | AliceDemo123! |
| bob@example.com | BobDemo123! |

Passwords are stored as salted scrypt hashes (`scrypt:<hex salt>:<hex key>`, 64-byte key,
Node default parameters). The seed creates one demo venue, 100 physical seats in rows
1–10 and columns 1–10, 50 English-named shows in Polish cities, and 100 available seats
per show. IDs and catalogue generation are stable; salts are random. Dates span days
1–30 after the first initialization's UTC calendar date at 19:00 UTC. Demo Hall is a
shared synthetic layout for all cities, rather than a real venue address.

Database timestamps are UTC Unix milliseconds. Time-dependent services take a `Clock`
(`now(): Date`); `systemClock` supplies production time and `FakeClock` advances without
waiting in tests. Seed generation receives this dependency explicitly.

```sh
npm run build
npm test
npm run typecheck
npm run lint
```

Vitest covers schema constraints, persisted seed data, initialization idempotency,
seed rollback, the fake clock and the health endpoint (Supertest). Build outputs live in each
app's ignored `dist/` directory. After building, `npm start -w @seathold/api`
runs the API; `npm run preview -w @seathold/web` previews the frontend build.

`apps/api/src/app.ts` defines HTTP behavior separately from the listener.
`apps/web` starts from the official Vite React TypeScript template. Both apps use
strict TypeScript. Root scripts coordinate npm workspaces; npm's lockfile is committed.
Future database services will use explicit SQL and short SQLite write transactions.

Setup references: [Vite scaffolding](https://vite.dev/guide/),
[Express installation](https://expressjs.com/en/5x/starter/installing/).
