# Final acceptance audit

Reviewed PRD sections 3, 13 and 17 against the running local services, the full native-service suite, and the recorded 20-run load matrix. The local audit used PostgreSQL 17.12 with PostGIS 3.5.2 and Redis 7.0.15. The approved 55-second offline recovery threshold and the unchanged 60-second acceptance limit apply.

## Functional requirements

| ID | Result | Evidence |
| --- | --- | --- |
| FR-1 | Pass | The Chromium handoff submits a location-backed incident. The real queue test submits the same Idempotency-Key concurrently and checks that both responses resolve to one incident ID. |
| FR-2 | Pass | Seven `maps the configured … emergency` tests read the seeded incident types and verify kind and required capabilities. |
| FR-3 | Pass | Scoring and spatial candidate tests check the weight sets, eligibility, and ring search. The runtime audit inspected a persisted first-offer event and verified its ranked candidates and score components. |
| FR-4 | Pass | The concurrent accept/timeout cases select one winner. The real queue test observes expiry and automatic rematch. Normal and chaos runs also exercised declines and timeouts. |
| FR-5 | Pass | The queue integration test verifies that the next offer excludes the timed-out unit. The load matrix records repeated rematches and the runtime audit received `incident.unmatched` on `dispatch:all` when no unit was eligible. |
| FR-6 | Pass | State-pair tests enforce legal transitions. Browser verification advanced a real assignment through en route, on scene and completed. The RBAC suite verifies a premature completion returns 409. |
| FR-7 | Pass | The browser subscribed to live positions and observed the animated responder marker change. Native ingest tests reject stale sequences, and load results measure accepted three-second position streams. |
| FR-8 | Pass | The Chromium handoff exercised status, ETA, map tracking, and reconnection after gateway restart. The latest requester status frame arrived in **67 ms** against the 1-second limit. |
| FR-9 | Pass | Chromium opened the live command queue and assignment history. The running dispatcher API returned only incidents matching all three requested status, type, and severity filters. |
| FR-10 | Pass | The matrix exercises manual force-assignment, reassignment, cancellation, and legal completion; it asserts the completion audit records the actor and reason. |
| FR-11 | Pass | Database permissions and the audit trigger reject mutation. The runtime audit queried by incident, actor, and date range and verified the returned actor and entity. |
| FR-12 | Pass | Offline-SMS tests run the real HTTP service, exercise the signed fallback link against the conditional offer command, and verify that reuse, expiry, and tampering are rejected. The dispatcher exposes the simulated outbox. |
| FR-13 | Pass | The live responder socket was terminated immediately after a heartbeat. A replacement offer arrived in **56.061 seconds**. All ten chaos cases also recovered within 60 seconds. |
| FR-14 | Pass | All 44 role/resource cells passed. The suite also verifies resource redaction, a forbidden incident channel and dispatcher subscription, and separate development/test Pub/Sub topics. |
| FR-15 | Pass | CLI parsing and seeded randomness tests passed. The live development CLI and the exact-size isolated load runs used real HTTP and WebSocket services. |
| FR-16 | Pass | The requester cancellation test verifies that the unit is released and a responder-targeted cancellation event is persisted. The state-pair test rejects requester cancellation after arrival. |

## Success criteria

| Criterion | Result | Evidence |
| --- | --- | --- |
| 200 responders and 50 concurrent incidents | Pass | All 20 burst runs, ten normal and ten chaos, had 200 responders and 50 incidents with zero invariant violations. |
| Assignment decision p95 below 2 seconds | Pass | Worst per-run p95 **649.7 ms**. The report records each run’s p50, p95 and p99. |
| Mid-incident offline recovery below 60 seconds | Pass | **10 of 10** injected chaos cases received a replacement offer within the limit. The slowest was **56.199 seconds**. |
| No lost or duplicate events across reconnect | Pass | The reconnect test recovered sequences 1 through 6 once each after a forced drop. Resync and token expiry tests passed. |
| Role-based access | Pass | **44 of 44** permission cells passed against real services. |
| Reproducible local startup | Pass | `pnpm bootstrap`, `pnpm db:reset`, and `pnpm dev` ran on native services. API, gateway, worker, and SMS readiness responded, the web page served, and all four seeded roles signed in. `pnpm sim` on that development stack completed five incidents with zero violations. |

The final gate passed lint, strict typecheck, the production web build, and **102 of 102 tests**. The six race scenarios each ran 100 iterations. The matrix was executed during Phase 8 and its captured measurements were reused in the final report. The Phase 9 change isolates Redis Pub/Sub topics between databases and is covered by the final reconnect tests.

See the [generated test report](test-report.md), [architecture](architecture.md), and [demo script](demo.md) for exact commands and supporting details.

## Addendum — 2026-12-15

The audit above predates Nigeria-wide coverage, the Figma frontend rebuild, session-cookie persistence, admin expansion and the PWA. Since then GitHub Verify CI passed **106/106 tests** (commit `536f5be`) including Nigeria coverage tests. The project remains in testing phase and is not launched; current scope and known limits are in [PRD.md](PRD.md).
