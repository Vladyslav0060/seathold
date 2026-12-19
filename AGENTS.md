# SeatHold Lite

## Task context

For implementation, read the task index and selected task in `TASKS.md`.
Read `DECISIONS.md` when changing database locking, expiration, checkout or AI workflow.
Work on one task at a time; update its status and handoff with verified results before ending a session.
Mark a task DONE only when every Definition of Done item is satisfied.

## Git workflow

- Before starting each task from `TASKS.md`, create a separate branch from up-to-date `main` named `feature/T<number>-<short-slug>` (for example, `feature/T02-sqlite-setup`). Commit task changes only on that branch; direct commits to `main` are prohibited.
- On task completion, open a Pull Request targeting `main` with a brief description of the changes and actual build, test, typecheck and lint results. Explicitly identify any checks that could not be run and explain why.
- Keep each PR small and atomic, containing only changes directly related to the current task. Exclude unrelated refactoring, fixes and enhancements.

## Domain guardrails

- Derive user identity from server-side authentication and time from an injected clock.
- Acquire multiple seats atomically in SQLite; use `BEGIN IMMEDIATE` before validation and mutation, and process seats in stable order.
- Confirm payment only for an unexpired hold owned by the authenticated user, in the same transaction that creates the booking.
- Keep repeated successful checkout idempotent and bookings scoped to their owner.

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
Discover runnable commands from package scripts once T01 creates them.
