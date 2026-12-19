# SeatHold Lite

Minimal React + Express workspace. T01 provides the application shell and quality gates;
authentication, shows, seat holds and checkout are planned in TASKS.md.

Requires Node.js 24+ and npm. SQLite will use Node's built-in `node:sqlite` in T02;
no Docker or database server is required.

```sh
npm install
npm run dev
```

Open http://localhost:5173. The API runs at http://localhost:3000;
`GET /health` returns `{"status":"ok"}`. Vite proxies `/api/*` to the API
(for example `/api/health`). Both processes stop with Ctrl+C.

Optional: copy `.env.example` to `.env` to override API settings. Keep port 3000
when using the default Vite proxy, or update its target in `apps/web/vite.config.ts`.
`DATABASE_PATH` is reserved for T02; no database is created in T01.

```sh
npm run build
npm test
npm run typecheck
npm run lint
```

The health endpoint is covered by Vitest + Supertest. Build outputs live in each
app's ignored `dist/` directory. After building, `npm start -w @seathold/api`
runs the API; `npm run preview -w @seathold/web` previews the frontend build.

`apps/api/src/app.ts` defines HTTP behavior separately from the listener.
`apps/web` starts from the official Vite React TypeScript template. Both apps use
strict TypeScript. Root scripts coordinate npm workspaces; npm's lockfile is committed.
Future database services will use explicit SQL and short SQLite write transactions.

Setup references: [Vite scaffolding](https://vite.dev/guide/),
[Express installation](https://expressjs.com/en/5x/starter/installing/).
