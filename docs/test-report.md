# Verification report

> Historical report (2026-12-01, 102 tests). It predates Nigeria coverage, the Figma rebuild and the PWA; the latest CI run passed 106/106 tests on 2026-12-15. Regenerate with `pnpm verify:report`.

Generated from native-service test output on 2026-12-01T16:48:50.914Z.
Platform linux 6.18.64 (x64). Node v24.22.3. PostgreSQL 17.12 (Debian 17.12-0+deb13u1), PostGIS 3.5.2. Redis 7.0.15.

Full suite **passed** with 102 passed and 0 failed of 102 tests.
Load matrix **passed** with 20 distinct seed/mode pairs and 0 failing runs.

## Test suites

| Suite | Passed | Failed | Result |
| --- | ---: | ---: | --- |
| auth.test.ts | 19 | 0 | passed |
| dispatch.test.ts | 9 | 0 | passed |
| offline-sms.test.ts | 4 | 0 | passed |
| presence.test.ts | 3 | 0 | passed |
| rbac.test.ts | 52 | 0 | passed |
| reconnect.test.ts | 5 | 0 | passed |
| scaffold.test.ts | 7 | 0 | passed |
| simulator.test.ts | 2 | 0 | passed |
| web.test.ts | 1 | 0 | passed |

## Correctness evidence

- a: 100 iterations, two simultaneous incidents and one responder · passed
- b: 100 iterations, 50 simultaneous incidents and 10 responders · passed
- c: 100 iterations of accept competing with timeout · passed
- d: 100 iterations of decline competing with dispatcher reassign · passed
- e: 100 iterations of connection loss racing with accept · passed
- f: 100 iterations of duplicate accept with the same key · passed
- RBAC matrix · 44 of 44 role/resource cells passed.
- WebSocket replay · 0 gaps and 0 duplicates across the forced reconnect trace.
- Default offline timing trace · `{"scenario":"default-offline-deadline","msFromDisconnect":56061,"msFromHeartbeat":56045}`
- Requester browser delivery trace · `{"scenario":"requester-live-delivery","milliseconds":67}`

## Load results

Each row uses 200 responders, 50 burst incidents, real WebSocket positions every three seconds, and the same offline threshold. Movement uses the simulator’s 4× setting. Decision latency measures incident creation to first offer or unmatched decision.

| Seed | Mode | p50 ms | p95 ms | p99 ms | GPS frames/s | Declines | Timeouts | Rematches | Offline replacement ms | Invariant violations |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| 1 | Normal | 295.0 | 359.2 | 376.8 | 67.0 | 9 | 3 | 12 | — | 0 |
| 2 | Normal | 297.4 | 408.6 | 413.6 | 65.6 | 7 | 1 | 8 | — | 0 |
| 3 | Normal | 244.7 | 310.5 | 316.4 | 65.0 | 3 | 3 | 6 | — | 0 |
| 4 | Normal | 318.1 | 396.2 | 404.7 | 66.2 | 6 | 4 | 10 | — | 0 |
| 5 | Normal | 355.2 | 459.7 | 482.2 | 66.3 | 6 | 3 | 9 | — | 0 |
| 6 | Normal | 265.2 | 337.0 | 361.2 | 66.3 | 7 | 2 | 9 | — | 0 |
| 7 | Normal | 501.7 | 649.7 | 736.9 | 66.9 | 9 | 4 | 13 | — | 0 |
| 8 | Normal | 220.9 | 288.6 | 322.3 | 66.3 | 3 | 2 | 5 | — | 0 |
| 9 | Normal | 249.2 | 296.2 | 326.5 | 63.9 | 7 | 0 | 7 | — | 0 |
| 10 | Normal | 359.2 | 504.4 | 562.2 | 66.6 | 10 | 3 | 13 | — | 0 |
| 1 | Chaos | 235.6 | 340.7 | 378.5 | 71.4 | 5 | 5 | 11 | 53554 | 0 |
| 2 | Chaos | 265.3 | 374.4 | 376.6 | 71.2 | 4 | 2 | 7 | 53474 | 0 |
| 3 | Chaos | 379.9 | 516.6 | 530.9 | 71.6 | 10 | 7 | 18 | 55060 | 0 |
| 4 | Chaos | 207.6 | 322.4 | 351.4 | 72.1 | 1 | 3 | 5 | 55459 | 0 |
| 5 | Chaos | 354.0 | 452.7 | 469.2 | 71.7 | 6 | 4 | 11 | 53308 | 0 |
| 6 | Chaos | 337.2 | 398.0 | 414.6 | 71.4 | 11 | 3 | 15 | 55050 | 0 |
| 7 | Chaos | 252.5 | 380.7 | 428.4 | 71.7 | 10 | 5 | 16 | 53329 | 0 |
| 8 | Chaos | 318.7 | 423.2 | 433.3 | 72.3 | 5 | 1 | 7 | 56199 | 0 |
| 9 | Chaos | 286.0 | 345.1 | 381.0 | 71.5 | 12 | 4 | 17 | 53439 | 0 |
| 10 | Chaos | 318.6 | 382.0 | 397.1 | 71.2 | 7 | 2 | 10 | 55315 | 0 |

Repeat with `pnpm verify:report`. The runner uses only the isolated test database and Redis DB 1.
