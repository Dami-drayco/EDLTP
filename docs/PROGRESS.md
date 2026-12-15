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

## Phase 2 — Complete

- Added responder duty controls and dispatcher unit listing with authenticated, scoped access.
- Added one-time-ticket gateway authentication and real location ingestion. Redis GEO and presence are updated from authenticated frames, stale sequences are rejected, and the worker persists the latest positions every five seconds.
- Added PostGIS ring search and typed candidate selection. `WRITE_SPATIAL_PLAN=1 pnpm test` regenerated `docs/spatial-query.md` with real 20,000-unit plans. PostgreSQL used GiST for candidate lookup and used a KNN index scan for the larger rings.
- `pnpm lint && pnpm typecheck && pnpm test` passed with 29 tests. The new gateway test used a real socket, PostgreSQL `dispatch_test`, and Redis DB 1.
- Matching and assignment commands are the next phase. Full subscriptions and replay remain Phase 4.

## Phase 3 — Complete

- Implemented ranked PostGIS matching with the two sets of weights, conditional SQL claims, persisted deadlines, idempotent create and offer commands, and audited incident, offer, and mission transitions.
- Added BullMQ severity priority and delayed offer jobs. The worker also scans PostgreSQL for committed work to recover missed queue entries and replay due timeouts safely.
- `pnpm lint && pnpm typecheck && pnpm test` passed with 38 tests in 33.08 seconds. The six race scenarios ran 100 iterations each. The real API and BullMQ integration test verified one incident for duplicate submissions, expiry, and a second offer to a different unit.
- Disconnect-versus-accept exercises the SQL and Redis presence race. Watchdog-driven failure and reassignment are Phase 5.

## Phase 4 — Complete

- Added the v1 channel protocol, role checks, bounded replay, acknowledgements, heartbeat and token expiry, gap recovery, backpressure handling, and scoped snapshots.
- Added the PostgreSQL outbox relay and Redis fan-out. Real integration tests forced disconnect, duplicate publication, auth expiry, forbidden subscription, and replay-window overflow.
- `pnpm lint && pnpm typecheck && pnpm test` passed with 42 tests in 31.25 seconds. The reconnect test observed sequences 1 through 6 once each after disconnect and replay.
- Added live GPS fan-out and ten-second breadcrumb downsampling. Phase 5 adds watchdog recovery and the simulated SMS service.

## Phase 5 — Complete

- Implemented the durable watchdog, simulated SMS delivery, signed single-use offer links, check-in messages, and automatic rematch.
- Applied the approved 55-second threshold. Degradation stays at 15 seconds, check-in at 30 seconds, and the watchdog interval at two seconds.
- Lint and typecheck passed. All 46 tests passed on native PostgreSQL and Redis, including the real socket test requiring a replacement offer within 60 seconds of disconnect.
- Disabled per-connection PostgreSQL JIT for short dispatch queries after the PostgreSQL 16 CI spatial test timed out. The production query and its test assertions were preserved.

## Phase 6 — Complete

- Added the React requester, responder, and dispatcher workspaces, with role-scoped routes and HTTP authorization, Leaflet maps, GPS and synthetic movement, offer countdowns, incident timelines, queue filters, audited manual controls, and audit and SMS views.
- The three screens use the shared reconnect client and authoritative snapshots. Location updates drive smoothly animated markers, and reconnect reloads the applicable snapshot when replay cannot recover the channel.
- `pnpm build:web`, lint, typecheck, and all 47 tests passed. The Chromium test completed a requester report, responder acceptance and simulated movement, dispatcher inspection, a gateway disconnect and reconnect, and incident resolution against the real isolated stack.
- GitHub Actions passed at Phase 5 on Node.js 22 and PostgreSQL 16 after the JIT change.

## Phase 7 — Complete

- Added seeded normal and chaos modes, Poisson and burst arrival, configurable city/bounds and movement speed, real API and WebSocket clients, and a PostgreSQL invariant checker.
- `pnpm sim:test --responders 200 --incidents 50 --seed 1 --burst --speed 4x` completed with 50 evaluated incidents, zero invariant violations, and p50/p95/p99 decision times of 253/356/368 ms. Nine declines and three timeouts produced 12 reassignments.
- The first run exposed that a fixed 65-second total simulation window could miss the end of a mission after several offer expirations. The runner now waits for terminal state through a bounded overall retry window. The decision latency limit and invariant assertions are unchanged.
- Lint, typecheck, and all 49 tests passed after the changes. Phase 6 also passed GitHub Actions on PostgreSQL 16. Next is the ten-seed normal and chaos verification matrix.

## Phase 8 — Complete

- Added loopback-only Prometheus metrics and automated coverage for all 44 cells of the role-permission matrix. Added explicit capability mapping and live browser delivery checks.
- Lint, typecheck, and all 101 tests passed on native services. The browser status event arrived in 34 ms. The real disconnect test measured 56.057 seconds.
- The load matrix passed all 20 runs. Each used 200 responders and 50 burst incidents. There were zero invariant violations, the worst per-run p95 was 649.7 ms, and all 10 injected offline cases received replacement offers within 56.199 seconds.
- Reproduce with `pnpm verify:report`. The generated measurements are in `docs/test-report.md` and the scrape guide is in `docs/metrics.md`.

## Phase 9 — Complete

- Added the local README, architecture and sequence diagrams, five-minute demo, review guide, and FR-1–FR-16 acceptance audit in `docs/ACCEPTANCE.md`.
- Verified a clean bootstrap and reset, every service readiness response, all four seeded logins, and the live development simulator CLI. Preserved the old workspace database under `dispatch_before_rebuild`.
- Verified the running dispatcher filters, the stored offer ranking breakdown, unmatched notification, and audit filters.
- The final gate passed lint, typecheck, web build, and all 102 tests. The recorded 20-run matrix passed with zero violations, worst per-run p95 of 649.7 ms, and slowest chaos replacement offer of 56.199 seconds. The handoff audit records each criterion and the supporting evidence.

## 2026-12-15 — Nigeria, Figma rebuild, PWA, admin (testing phase)

- Nigeria-wide coverage: 36 states + FCT, 774 LGAs, state/LGA selectors and filters, hospitals per state, migration 006, coverage tests.
- Frontend rebuilt from Figma design tokens (plain faded red, Inter, Phosphor); map stays in place with minimizable/resizable floating panel; iPhone SE→Pro Max checked.
- Session persistence via httpOnly refresh cookie; admin gained hospitals, system health, reports/CSV export, permissions and settings sections.
- PWA: manifest, icons, service-worker offline shell, Install card in requester Profile only.
- CI fixes (env newline, seed grants for Nigeria tables, config URL handling, label fixes): GitHub Verify green, 106/106 tests.
- Docs audit: PRD rewritten as v3 to match the code — Docker/Testcontainers/k6/MapLibre/Kysely/reverse-proxy/AI-prompt sections removed; known limits listed honestly. Still not launched or hosted.
