# Progress

## Phase 0 — Complete

- The workspace uses native PostgreSQL 17.12 with PostGIS 3.5.2 and Redis 7.0.15 as authorized. PostgreSQL 16 is the CI target. Local PostgreSQL listens on 55432 and Redis on 56379.
- `pnpm install` installed the monorepo dependencies. `pnpm bootstrap` verified the services, enabled PostGIS and pgcrypto, and confirmed development and test database access.
- `pnpm lint && pnpm typecheck && pnpm test` passed with seven tests, including real PostgreSQL and Redis readiness in the test environment.
- `pnpm dev` started all five processes. The four backend readiness endpoints and the web-to-API proxy returned ready.
- The browser shows API readiness at this phase. Authentication, migrations, seeding, and `pnpm db:reset` are Phase 1 work. Dispatch, role dashboards, and the simulator are later phases. CI is configured and remote execution has yet to be checked.

Use `.env.example` as the template, set the native service connection URLs and secrets, then run `pnpm install`, `pnpm bootstrap`, and `pnpm dev`.

## Phase 1 — Complete

- Added the PRD schema, both partial unique assignment indexes, refresh-token storage, repeatable migrations, append-only audit protection, and 28 demo users with 20 responder units and seven incident types.
- Added Argon2 login, rotating refresh tokens, logout, Redis single-use WebSocket tickets, Redis auth rate limiting, role and ownership guards, incident snapshots, and audit search.
- `pnpm db:reset` is the explicitly destructive local demo reset. It drops only `dispatch`, then bootstraps, migrates, and seeds. To apply migrations without a reset, use `pnpm db:migrate`; use `pnpm db:seed` to seed. The existing legacy development database was preserved during verification.
- `pnpm lint && pnpm typecheck && pnpm test` passed with 26 tests. Integration tests ran against PostgreSQL `dispatch_test` and Redis DB 1, and cleaned both between auth cases.
- Live presence, matching, WebSocket subscriptions, and role dashboards remain upcoming.
