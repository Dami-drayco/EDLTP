# Build plan

Complete phases in order. Each phase ends with lint, typecheck, the full suite, an updated progress log, and one phase commit. Integration, race, and reconnect tests use native PostgreSQL database `dispatch_test` and Redis DB 1 with cleanup between tests.

| Phase | Expected files | Evidence required |
| --- | --- | --- |
| 0 — Scaffold | `package.json` (workspaces field), shared TypeScript, ESLint, Prettier, and Vitest config, `.env.example`, `packages/shared/src/config.ts`, service entry points, bootstrap/reset tools, CI workflow | Invalid environment fails fast, readiness checks reach PostgreSQL and Redis, and lint, typecheck, and tests pass. |
| 1 — Schema, auth, and RBAC | `packages/db/migrations/`, migration and seed tools, `apps/api/src/auth/`, role and ownership guards, audit helpers | Migrations and seeds work on isolated services. Login and refresh rotation, ticket single use, append-only audit, and all applicable RBAC cases pass. |
| 2 — Presence and geo queries | `packages/db/src/candidates.ts`, Redis presence and GPS modules, gateway ingest, responder routes, `docs/spatial-query.md` | Verify ring expansion, capability subset, presence TTL, stale location handling, and GiST use with an executed plan over 20,000 seeded rows. |
| 3 — Matching and assignment | Worker matching and timeout jobs, shared scoring and transitions, DB claim queries, API incident and offer commands | Verify exact scores, deterministic ordering, idempotency, legal transitions, exclusion and rematch. Run each §8 scenario (a)–(f) 100 times and check both live-assignment invariants. |
| 4 — WebSocket resume and outbox | Gateway protocol and channel permissions, worker outbox relay, shared reconnecting socket, API snapshots | Force disconnects, catch up from persisted events, assert zero gaps and duplicates, force resync, verify expiry and channel authorization. |
| 5 — Watchdog and SMS | Worker watchdog, simulated SMS service and token handlers, SMS outbox routes | Verify degradation, check-in, offline reassignment timing, concurrent watchdog safety, and expired or reused token rejection. |
| 6 — Web workspaces | `apps/web/src/` role routes, maps, live reducer, requester/responder/dispatcher screens | Browser tests cover role restrictions, a complete incident and live movement, reconnect banners, and dispatcher actions using the real stack. |
| 7 — Simulator | `tools/simulator/src/` CLI, seeded movement and chaos, invariant checker and reporting | Run the real API/WS simulation at 200 responders and 50 concurrent incidents. Fix invariant failures before advancing. |
| 8 — Measured verification | Test harness, metrics endpoints, load runner, generated `docs/test-report.md` | Run all suites and 10 distinct seeds each in normal and chaos mode. Record invariant counts, p50/p95/p99, race iterations, gaps, duplicates and offline timings from actual runs. |
| 9 — Handover and acceptance | `README.md`, `docs/architecture.md`, demo and review guides, `docs/ACCEPTANCE.md` | Audit FR-1 through FR-16 and each success criterion against running services. Verify every RBAC matrix cell. Fix unmet requirements and rerun all checks. |

Phases 0–9 are complete. Post-plan work (2026-12-15): Nigeria 774 coverage, Figma frontend rebuild, session cookie, admin expansion, PWA. See [PROGRESS.md](PROGRESS.md). No Docker is used in any phase.
