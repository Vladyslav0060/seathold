# SeatHold Lite

## Task context

For implementation, read the task index and selected task in `TASKS.md`.
Read `DECISIONS.md` when changing database locking, expiration, checkout or AI workflow.
Work on one task at a time; update its status and handoff with verified results before ending a session.
Mark a task DONE only when every Definition of Done item is satisfied.

## Domain guardrails

- Derive user identity from server-side authentication and time from an injected clock.
- Acquire multiple seats atomically in SQLite; use `BEGIN IMMEDIATE` before validation and mutation, and process seats in stable order.
- Confirm payment only for an unexpired hold owned by the authenticated user, in the same transaction that creates the booking.
- Keep repeated successful checkout idempotent and bookings scoped to their owner.

## Delivery

Keep the MVP a modular monolith with explicit SQL and small services.
Use the selected task's DoD to choose verification; report actual commands and results.
Record observed AI mistakes and their fixes in `DECISIONS.md`; never invent review evidence.
Discover runnable commands from package scripts once T01 creates them.
