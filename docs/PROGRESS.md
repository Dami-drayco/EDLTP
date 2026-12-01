# Progress

## Phase 0 — Complete

- The workspace uses native PostgreSQL 17.12 with PostGIS 3.5.2 and Redis 7.0.15 as authorized. PostgreSQL 16 is the CI target. Local PostgreSQL listens on 55432 and Redis on 56379.
- `pnpm install` installed the monorepo dependencies. `pnpm bootstrap` verified the services, enabled PostGIS and pgcrypto, and confirmed development and test database access.
- `pnpm lint && pnpm typecheck && pnpm test` passed with seven tests, including real PostgreSQL and Redis readiness in the test environment.
- `pnpm dev` started all five processes. The four backend readiness endpoints and the web-to-API proxy returned ready.
- The browser shows API readiness at this phase. Authentication, migrations, seeding, and `pnpm db:reset` are Phase 1 work. Dispatch, role dashboards, and the simulator are later phases. CI is configured and remote execution has yet to be checked.

Use `.env.example` as the template, set the native service connection URLs and secrets, then run `pnpm install`, `pnpm bootstrap`, and `pnpm dev`.
