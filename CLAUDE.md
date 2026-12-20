<!-- The assignment requested a `CLAUDE.md` file. Since I am currently using Codex in my workflow, I maintained the primary instructions in `AGENTS.md`. `CLAUDE.md` is an exact copy of it, added for compatibility and to meet the formal requirements. -->

# SeatHold Lite

## Task context

For implementation, read the task index and selected task in `TASKS.md`.
Read `DECISIONS.md` when changing database locking, expiration, checkout or AI workflow.
Work on one task at a time; update its status and handoff with verified results before ending a session.
Mark a task DONE only when every Definition of Done item is satisfied.

## AI workflow

- A deviation from the original plan occurred because `AGENTS.md` was created before all final decisions had been made. This was overlooked while planning continued in chat. The discrepancy was identified during task planning, and `AGENTS.md` was promptly updated and checked against the current plan.
- When planning decisions in chat affect project rules, update `AGENTS.md` and verify it against the current plan before implementation.

## Git workflow

- Before starting each task from `TASKS.md`, create a separate branch from up-to-date `main` named `feature/T<number>-<short-slug>` (for example, `feature/T02-sqlite-setup`). Commit task changes only on that branch; direct commits to `main` are prohibited.
- On task completion, open a Pull Request targeting `main` with a brief description of the changes and actual build, test, typecheck and lint results. Explicitly identify any checks that could not be run and explain why.
- Keep each PR small and atomic, containing only changes directly related to the current task. Exclude unrelated refactoring, fixes and enhancements.

## Domain guardrails

- Derive user identity from server-side authentication and time from an injected clock.
- Keep HTTP validation and domain error mapping in `apps/api/src/app.ts`. Put persistence rules in the existing services.
- Use `writeTransaction` from `apps/api/src/db/database.ts` for reservation writes. It acquires `BEGIN IMMEDIATE` before validation and mutation. Process seats in stable order.
- Treat `expires_at <= now` as expired. Seat reads project availability without writes. Acquisition reclaims the whole expired hold and assigns seats in one transaction.
- Confirm payment only for an unexpired hold owned by the authenticated user, in the same transaction that creates the booking.
- Keep repeated successful checkout idempotent and bookings scoped to their owner.
- For expiry tests, inject `FakeClock`; for contention tests, use independent SQLite connections to the same fresh file-backed database. Preserve the required KPI tests in `apps/api/src/reservation-kpis.test.ts`.
- Use server responses for seat state and payment results. Browser-held timestamps, session metadata and countdowns are UI state.

## UI & shadcn/ui rules

- Используем shadcn/ui + Tailwind CSS (v4).
- Используй shadcn MCP для поиска компонентов, документации и примеров.
- Всегда проверяй `components.json` для актуальных алиасов (`@/components/ui`, `@/lib/utils`).
- Перед созданием нового UI-элемента проверяй, установлен ли он уже в `src/components/ui` (или `components/ui`). Держи компоненты простыми.
- Если компонента нет — устанавливай его командой `npx shadcn@latest add <name>`, а не пиши вручную с нуля.
- Не редактируй базовые файлы в `components/ui`, если об этом не просили; лучше делай обёртки или передавай `className`.

## Delivery

Keep the MVP a modular monolith with explicit SQL and small services.
Use the selected task's DoD to choose verification; report actual commands and results.
Record observed AI mistakes and their fixes in `DECISIONS.md`; never invent review evidence.
Check the root package scripts for runnable commands. For submission verification, run `npm ci`, build, test, typecheck and lint.
