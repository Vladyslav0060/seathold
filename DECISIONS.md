# SeatHold Lite — decisions

Status: T01 in progress. SQLite was explicitly confirmed by the user during T01; persistence implementation begins in T02.

## 1. Seat ownership and locking

- Considered: PostgreSQL row locks; SQLite write transactions.
- Chosen: SQLite via Node.js `node:sqlite`, a local database file and explicit SQL. Acquire the database write lock with `BEGIN IMMEDIATE` before validating and acquiring every requested seat in one transaction. Process seats in stable order.
- Trade-off: no database server or Docker setup; writes are serialized. Configure busy handling and keep transactions short. T07 must verify contention through independent connections to the same file.
- Evidence pending: T04 implementation and T07 concurrency tests.

## 2. Hold expiration

- Considered: scheduled cleanup; lazy expiration during reads and writes.
- Chosen: evaluate expiration using a server clock; reclaim expired target seats inside the acquisition transaction. Return `expiresAt` for the frontend countdown.
- Trade-off: expired records can remain stored until accessed; correctness must always use the timestamp, independent of cleanup.
- Evidence pending: deterministic expiry tests with an injected clock.

## 3. Late payment and repeated checkout

- Considered: trusting payment success alone; validating ownership and expiration during confirmation.
- Chosen: confirm only an owned, unexpired hold inside the booking transaction. Reject late success; return the existing booking on repeated successful checkout.
- Trade-off: mock payment stays simple. Real payment reconciliation and refunds are outside this MVP.
- Evidence pending: expired-hold, authorization and idempotency tests in T05/T07.

## 4. AI workflow and review evidence

Use one task per session, focused verification and a truthful handoff in `TASKS.md`.
Record a real AI mistake here when observed: original behavior, how review or a test exposed it, the fix and verification.
- T01 observed mistake: the assistant followed stale PostgreSQL instructions, adding Compose despite the user's intended SQLite choice. The user caught the mismatch before any database implementation. Fix: remove Compose and align TASKS.md, AGENTS.md and this decision with SQLite; verify no PostgreSQL runtime configuration remains.

## Workspace handoff

T01 uses npm workspaces `apps/api` and `apps/web`. The original empty `backend/` and `frontend/` directories are unused. SQLite schema, seed data and contention handling remain T02/T04 work.
