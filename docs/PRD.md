# Emergency Dispatch & Live Tracking Platform — PRD

Version 3.0 · Updated 2026-12-15 · Status: **testing phase, not launched**

This document describes what is actually built. Anything not built is listed
under [Known limits](#15-known-limits--not-built) — it is not claimed elsewhere.

## 1. Product overview

**Problem.** In an emergency, people do not know who to call, responders do not
know who is closest, and nobody can see where help is.

**Vision.** Match a person in distress to the best available responder within
seconds, keep both sides informed through live tracking, and give dispatchers
complete visibility and an auditable record — across all of Nigeria.

**Coverage.** All **36 states + FCT (37)** and all **774 LGAs / Area Councils**
(`packages/shared/src/nigeria.ts`, migration `006_nigeria_coverage.sql`).
State/LGA is selectable in the requester UI and stored on incidents and
responders; hospitals and dispatch/admin lists filter by state. LGA-level
coordinates are not included yet (state centroids only), and seeded responder
units sit around Lagos, so a far-state SOS matches the nearest available unit.

**Goals**

| ID | Goal | Measure |
| --- | --- | --- |
| G1 | Fast, correct matching | Assignment decided in under 2 s (p95) with 200 responders and 50 concurrent incidents |
| G2 | Zero double-assignment | 0 responders holding two active assignments, proven by test |
| G3 | Reliable live updates | No missed or duplicate events across forced disconnects and reconnects |
| G4 | Resilience | Responder dropping offline mid-incident is detected and the incident reassigned within 60 s |
| G5 | Least-privilege access | Every API route and WebSocket channel enforces role and ownership checks |

**Non-goals:** real emergency-service integration, real SMS, native mobile
apps, real personal data, payments, public production hosting (not yet).

**Personas**

| Persona | Who | Main needs |
| --- | --- | --- |
| Requester | Person in distress | Send SOS fast, see help approaching, cancel if safe |
| Responder | Ambulance, fire or police unit | Receive offers, accept/decline, navigate, update status |
| Dispatcher | Control-room operator | See every incident and unit live, intervene, review audit |
| Admin | Platform owner | Users/units, hospitals, system health, reports, permissions |

Nigeria's national emergency number **112** (Lagos also 767) is shown in the UI.

## 2. Functional requirements

| ID | Requirement | Acceptance criteria |
| --- | --- | --- |
| FR-1 | Requester creates a help request: emergency type, state/LGA, optional note, live GPS | Stored with PostGIS point (full stack) / memory engine (demo); duplicate Idempotency-Key creates one incident |
| FR-2 | Emergency types map to required capabilities (7 seeded types) | Mapping in `incident_types`; tests cover every type |
| FR-3 | Matching ranks available responders by distance, capability, freshness, idle load; offers to best | Hard filters then weighted score (§6); decision recorded with score breakdown |
| FR-4 | Responder accepts/declines within offer window (default 20 s) | Accept → assigned; decline/timeout → automatic offer to next best |
| FR-5 | Rematch excludes responders who declined/timed out | Verified by test; exhausted candidates → unmatched + dispatcher alert |
| FR-6 | Assignment lifecycle en_route → on_scene → completed, plus cancel | Only legal transitions; illegal returns 409 |
| FR-7 | Responder streams location every 2–5 s on an incident | Requester/dispatcher see moving marker |
| FR-8 | Requester tracking: status, unit, ETA, route map | Updates < 1 s; survives reconnect and page refresh |
| FR-9 | Dispatcher dashboard: map, filterable queue (incl. state), detail, assignment history | Live updates; filters by status, type, severity, state |
| FR-10 | Dispatcher manual actions: force-assign, reassign, cancel, resolve | Each audited with actor and reason |
| FR-11 | Append-only audit log | Not editable via API; searchable by incident, actor, date |
| FR-12 | Simulated SMS fallback when a responder connection drops | Signed single-use accept/decline link in `sms_outbox`, visible to dispatcher/admin; no real SMS |
| FR-13 | Offline detection mid-incident | Heartbeat loss → degraded → SMS check-in → reassignment (55 s trigger, 60 s limit) |
| FR-14 | Role-based access control | §11 matrix enforced in REST and WebSocket layers |
| FR-15 | Simulator: N responders, M incidents, chaos mode | CLI flags for counts, speed, city, seed, failure injection |
| FR-16 | Requester can cancel before arrival | Responder released and notified |
| FR-17 | Nigeria coverage | 37 states/FCT, 774 LGAs; state/LGA selector; hospitals per state |
| FR-18 | Session survives refresh | httpOnly refresh cookie (§10); logout revokes and clears |
| FR-19 | Installable PWA | Add to Home Screen (Chrome/Safari); install UI in Profile only |
| FR-20 | Admin operations | Hospitals, system health, reports/CSV export, permissions matrix, settings |
| FR-21 | In-app voice call | WebRTC, matched parties only (requester/responder/dispatcher), mute/end, call log |

## 3. Non-functional requirements

| Area | Requirement |
| --- | --- |
| Performance | Match p95 < 500 ms typical, always < 2 s in demo; ~70 location writes/s at 200 units |
| Correctness | Assignment mutations atomic and conditional; no in-memory correctness in full stack |
| Security | JWT + argon2, Zod validation, auth rate limiting, signed single-use SMS links, secrets from env, httpOnly refresh cookie |
| Privacy | Demo/synthetic data only; precise requester location hidden from unassigned responders |
| Observability | Structured JSON logs with correlation IDs, Prometheus-format `/metrics`, `/healthz`, `/readyz` |
| Time | UTC timestamps; offer deadlines stored in DB, not only timers |

## 4. Technology stack (as built)

| Layer | Choice | Notes |
| --- | --- | --- |
| Language | TypeScript on Node.js 22 | API, gateway, worker, web, simulator |
| API framework | Fastify 5 | REST + auth + RBAC |
| Database | PostgreSQL 16 + PostGIS (CI); 17 accepted locally | Source of truth in full stack; GiST spatial indexes |
| Cache/coordination | Redis 7 (ioredis) | GEO hot positions, presence TTLs, Pub/Sub fan-out, BullMQ queues, WS tickets, auth rate limits |
| Jobs | BullMQ on Redis | Match jobs, offer timeouts, watchdog triggers |
| WebSockets | `ws` with custom v1 resume protocol | Sequencing, replay, resync (§9) |
| Frontend | React 19 + Vite, Leaflet + OpenStreetMap tiles | Responsive PWA, all four roles |
| Icons / font | Phosphor Icons, Inter | Plain faded red `#D64541`, no green, no dark mode, no gradients |
| Design source | Figma file "EDLTP Rescue Dispatch UI" (19 core frames) | Frontend rebuilt to its tokens/effects; extra state frames pending Figma rate limit |
| Routing | Public OSRM (`router.project-osrm.org`) with direct-corridor fallback | Route line, distance, ETA, turn steps; no live traffic, ETA optimistic |
| Validation | Zod | Shared schemas, env config fails fast |
| Query layer | Plain SQL via `pg` | Spatial/locking SQL controlled directly; no ORM |
| Auth | `jose` JWT (HS256) + `@node-rs/argon2` | Rotating refresh tokens, httpOnly cookie for browsers |
| Testing | Vitest + Playwright (Chromium), native Postgres/Redis in CI | No Testcontainers, no k6 |
| Packaging | **No Docker.** Native services; GitHub Actions installs Postgres/PostGIS/Redis natively | See §5 runtime modes |
| Package manager | pnpm 9 (lockfile v9.0, CI-pinned) | |

Not used, despite earlier drafts: Docker/Docker Compose, Testcontainers, k6,
MapLibre, Kysely, Caddy/Nginx reverse proxy, a Prometheus server (only the
metrics exposition format), bcrypt, Valhalla, Socket.IO.

## 5. Runtime modes

Two ways the same codebase runs — do not confuse them:

1. **Demo mode (`pnpm dev`, `server.ts`)** — one Node process on port 3000:
   in-memory engine (`packages/db/src/memory-engine.ts`, seeded demo data),
   Fastify API under `/api`, WebSocket feed, Vite middleware (or built
   `apps/web/dist` in production mode). **No PostgreSQL or Redis needed.**
   Data resets on restart. This is what local previews use.
2. **Full stack** — separate processes `apps/api` (3100), `apps/gateway`
   (3101), `apps/sms-sim` (3102), `apps/worker` (3103) against native
   PostgreSQL+PostGIS and Redis 7. This is what CI and the integration,
   race, reconnect and offline tests exercise. `pnpm bootstrap` creates
   `dispatch` + `dispatch_test` databases and enables PostGIS/pgcrypto;
   development uses Redis DB 0, tests Redis DB 1.

## 6. Matching engine

1. Load incident + required capabilities.
2. Expanding rings 3 → 8 → 20 → 50 km; stop at first ring with ≥5 candidates
   after hard filters. PostGIS `ST_DWithin` + KNN (`<->`) on the GiST index.
   Redis GEO holds hot positions; Postgres is the claim-time authority.
3. Hard filters: available, connected (heartbeat < 15 s), capabilities ⊇
   required, not already declined/timed out for this incident.
4. Score (higher better), at most 50 candidates:

```
score = 100 * (wD*D + wC*C + wF*F + wL*L)
D = 1 - min(distance_m / maxRadius, 1)   nearer is better
C = share of preferred capabilities matched
F = 1 - min(location_age_s / 30, 1)      fresher is better
L = min(idle_minutes / 30, 1)            spreads load
Default weights wD=0.60 wC=0.25 wF=0.10 wL=0.05
Severity 3      wD=0.75 wC=0.20 wF=0.05 wL=0.00
```

5. Deterministic tie-break: score, distance, idle time, responder id.
6. Claim candidate 1 atomically; 0 rows updated → try candidate 2. Top 5 with
   score breakdowns stored in the offer event.
7. No candidate → unmatched, dispatcher notified, retry every 10 s for 2 min.
8. Match jobs: BullMQ, concurrency 8 (env), severity priority.

## 7. Concurrency design

- **Atomic conditional claim:** lock incident row `FOR UPDATE`, conditional
  `UPDATE responders SET status='reserved' WHERE status='available' AND
  conn_state='connected'`, insert assignment + event + audit in one transaction.
- **Partial unique indexes:** at most one live assignment per responder and
  per incident (`status IN ('offered','accepted','en_route','on_scene')`).
- **Conditional transitions:** accept/decline/timeout all
  `UPDATE ... WHERE status='offered'`; exactly one wins, loser gets 409.
- Idempotency-Key on incident creation and offer commands; deadlines in SQL,
  timers only trigger checks; no transaction held across network calls.
- Race scenarios tested: 2 incidents/1 responder; 50/10; accept vs timeout;
  decline vs reassign; disconnect while accepting; duplicate accept.

## 8. State machines

- **Incident:** `pending → matching → offered → assigned → en_route →
  on_scene → resolved`; side exits to `matching` (decline/timeout/lost),
  `unmatched`, `cancelled`. Terminal: resolved, cancelled.
- **Assignment:** `offered → accepted | declined | timed_out | cancelled`;
  `accepted → en_route → on_scene → completed`; `→ failed_offline | cancelled`.
- **Responder:** `offline ↔ available → reserved → busy → available`.

Transitions are a pure `canTransition(from, to, role)` with table-driven tests.

## 9. Data model (actual migrations 001–006)

Tables: `users`, `incident_types`, `responders`, `incidents`, `assignments`,
`incident_events` (replay + transactional outbox), `audit_log` (append-only),
`sms_outbox`, `location_breadcrumbs`, `refresh_tokens`, `offer_idempotency`,
`channel_cursors`, `channel_events`, `nigeria_states`, `nigeria_lgas`,
`hospitals`. Incidents/responders carry `state_id` + `lga` (FK to LGA table);
state/LGA pair validated (422 on mismatch). Geography points with GiST
indexes; capabilities GIN index; both partial unique assignment indexes.

Seeded incident types: `medical_cardiac` (ambulance, oxygen), `medical_general`,
`accident_injury`, `fire_structure` (fire, ladder), `fire_small`,
`crime_in_progress` (police), `crime_report` — each with default severity.
Demo seed: 28 users, 20 units (Lagos), 7 types, all states/LGAs/hospitals.
Hospital lists: verified named facilities for Lagos/FCT plus teaching
hospitals; other states are clearly labelled demo listings — no live
availability or bed data.

## 10. Real-time, offline, SMS, sessions

**WebSocket v1 protocol.** Envelope `{v, ch, seq, type, ts, data}`. Channels
`incident:<id>`, `responder:<id>`, `dispatch:all`. Client frames: `auth`
(single-use WS ticket from REST), `subscribe` with resume map, `ack`, `ping`,
`loc`. Transactional outbox relay publishes committed events via Redis Pub/Sub
(DB-qualified topics); reconnect replays `seq > lastSeq`, duplicates dropped,
gaps trigger replay, oversized replay → `resync_required` + REST snapshot with
`asOfSeq`. Location frames ephemeral, latest-wins by `locSeq`, never replayed.
Ping 5 s, silence 15 s closes, backoff with jitter capped 15 s, per-socket
backpressure limit.

**Offline watchdog** (every 2 s, idempotent): >15 s degraded + excluded from
matching (SMS immediately if offer pending); >30 s on incident → SMS check-in
+ dispatcher notice; ≥55 s → `failed_offline`, unit offline, rematch excluding
it (60 s end-to-end limit). Returning responder gets stand-down if reassigned.
Thresholds are env vars.

**Simulated SMS.** `apps/sms-sim` HTTP service records messages; token is 32
random bytes stored hashed, single-use, expires with the offer, scoped to one
assignment; `GET/POST /sms/r/:token` runs the same accept/decline command.
No real SMS is sent.

**Sessions.** Access JWT 15 min (memory-only in browser). Refresh token
rotates; for browsers it is delivered only as `edltp_refresh` cookie:
**HttpOnly, SameSite=Lax, Path=/api/auth, Max-Age 7 d, Secure on HTTPS** —
never in JS/localStorage. On load the web app silently restores via cookie
(no login flash, refresh stays logged in); cross-origin cookie calls rejected
403; logout revokes server-side and clears the cookie. Non-browser API
clients still receive the refresh token in the response body.

## 11. Role-based access control

| Resource | Requester | Responder | Dispatcher | Admin |
| --- | --- | --- | --- | --- |
| Create incident | Yes | No | Yes (on behalf) | Yes |
| View incident | Own only | Assigned (current/previous) | All | All |
| Responder live location | Own incident, while assigned | Self | All | All |
| Requester precise location | Self | After accepting | All | All |
| Accept/decline offer | No | Own offers | No | No |
| Change assignment status | No | Own, legal transitions | Any, with reason | Any |
| Force-assign / reassign | No | No | Yes | Yes |
| Cancel incident | Own, before on_scene | No | Yes | Yes |
| Audit log / SMS outbox | No | No | Yes | Yes |
| Manage users and units | No | No | No | Yes |
| dispatch:all channel | No | No | Yes | Yes |

Enforced at route guard, ownership check, and WS subscribe. 404 (not 403) for
resources a user should not know exist. 44 matrix cells tested.

## 12. REST API surface (actual)

Auth: `POST /auth/login|refresh|logout|ws-ticket`.
Incidents: `POST /incidents`, `GET /incidents`, `GET /incidents/mine`,
`GET /incidents/:id`, `POST /incidents/:id/cancel|reassign|force-assign`.
Offers/assignments: `POST /offers/:id/accept|decline`,
`POST /assignments/:id/status`. Responders: `PUT /responders/me/availability`,
`GET /responders`. Snapshots: `GET /snapshots/dispatch|responder`.
Catalog/coverage/geo: `GET /incident-types`, `GET /coverage`,
`GET /geo/search|reverse|route`, `GET /geo/tile/:z/:x/:y`.
Admin/audit/SMS: `GET /admin/users`, `PATCH /admin/users/:id`,
`PATCH /admin/responders/:id`, `GET /audit`, `GET /sms/outbox`,
`POST /sms/send`, `GET|POST /sms/r/:token`.
Calls: `GET /calls/ice`, `GET /calls?incidentId=` (log), signaling via WS `call` frames.
Ops: `GET /healthz`, `/readyz`, `/metrics` (Prometheus format, loopback).
Errors: `{error:{code,message,currentState}}`; conflicts 409, validation 422.
Demo mode serves the same surface under `/api` from the memory engine.

## 13. Frontend specification (as built)

Design source: Figma "EDLTP Rescue Dispatch UI". Style: plain faded red
`#D64541` (hover `#C94C4C`), white/light grey, Inter, compact density,
Phosphor icons everywhere, no green/dark/gradient, tap-SOS only (no hold).
Mobile and laptop layouts differ; laptop is a full-screen dashboard with
sidebar. **Map stays in its exact spot** (header/sidebar always visible, no
fullscreen map); the floating panel on the map minimizes and drag-resizes
(desktop) / collapses to a bottom bar (mobile). Map pan/zoom: drag, pinch,
scroll, Phosphor zoom controls, my-location and fit-route buttons.

- **Login:** mobile card / laptop split layouts; demo accounts behind a small
  icon dropdown; signup/Google/fingerprint/forgot honestly show
  "not enabled in this simulation" (no signup endpoint exists).
- **Requester:** home before map — location, State/LGA selector, Emergency
  SOS hero, request-by-type grid, Myself/Someone Else, form, recent
  dispatches; First Aid guides; Chats/Consult (demo, on-device); Profile &
  Medical ID (localStorage, demo-labelled) with **Install app** card;
  Nearby Hospitals by state; awaiting-responder banner; photo/video preview
  (demo, not uploaded); tracking with route/ETA; bottom nav (mobile) /
  sidebar (laptop). iPhone SE→Pro Max tested, safe-area aware, no overflow.
- **Responder:** duty toggle, offer card with countdown, accept/decline,
  en-route map with route/directions, status buttons, simulated movement.
- **Dispatcher:** queue with state filter, incident detail/assignment history,
  map with minimizable panel, manual assign/reassign/cancel/resolve, audit
  and SMS views, counters.
- **Admin:** map on top, KPI cards, users/units, incidents table with Area
  column and state filter, notifications, hospitals by state, system health,
  reports + CSV export, permissions matrix, device-local settings; mobile
  dropdown/accordion sections.
- **Voice calls:** after a match (assignment accepted/en route/on scene),
  requester, responder and dispatcher get small Phosphor call buttons for
  the other parties. WebRTC audio, signaling over the existing authenticated
  WebSocket (`call` frames, server-authorized per incident), ICE from
  `GET /calls/ice` (`STUN_URLS` default Google STUN; optional
  `TURN_URL`/`TURN_USERNAME`/`TURN_CREDENTIAL` for strict NATs). Incoming /
  outgoing / in-call card with mute and end; 30 s ring timeout. Every attempt
  is saved to the call log (`call_logs`, migration 007) with caller/callee
  profile names, roles, start time, status
  (ringing/answered/completed/declined/missed) and duration, readable via
  `GET /calls?incidentId=` by the incident parties and staff, and shown under
  the call buttons. Media is peer-to-peer; no audio is recorded or stored.
  Calls need HTTPS (or localhost) for microphone access.
- **PWA:** manifest + icons (192/512/maskable/Apple 180), service worker
  offline shell (never caches `/api/`, SMS or WebSocket), standalone display.
  Install UI lives in **Profile/Settings only** (all roles, via Settings pop-up; requester Profile card; admin Settings section), never on main pages; Chrome/Android uses
  `beforeinstallprompt`, iOS Safari shows Share → Add to Home Screen popup;
  hidden when already installed. Real install prompt needs HTTPS hosting.

## 14. Simulator, testing, success criteria

Simulator (`pnpm sim`) drives the real API/WebSocket: `--responders`,
`--incidents`, `--city`, `--speed`, `--seed`, `--burst`, `--chaos`; behaviour
85% accept / 10% decline / 5% ignore; invariant checker (no double live
assignment, contiguous event seq, terminal/unmatched end states) and latency
percentiles.

Tests: Vitest unit/integration/race/reconnect/offline/security suites against
native Postgres `dispatch_test` + Redis DB 1 (CI installs both natively),
Playwright Chromium browser flow, Nigeria coverage tests (37/774 counts).
Latest verified: GitHub Verify **106/106 tests pass** (2026-12-15, commit
`536f5be`); historical load matrix in [test-report.md](test-report.md)
(200 responders/50 incidents, worst p95 649.7 ms, 0 invariant violations,
offline replacement ≤56.2 s) predates the Nigeria/Figma/PWA work.

## 15. Known limits / not built

- **Not launched/hosted.** Testing phase only; no production deployment,
  domain, TLS, or real database hosting yet.
- Demo auth/accounts only; no real signup, password reset, Google or
  fingerprint login.
- SMS simulated; no real SMS, push notifications, or emergency-service link.
- Hospitals: no CRUD, no live beds/availability; non-verified listings demo.
- Admin: no real create/disable/delete users or units, role changes, or
  server-wide settings API (settings are device-local demo toggles).
- Chats/Consult and Medical ID are on-device demos; photo/video not uploaded.
- ETA from public OSRM, no live traffic (optimistic in Lagos traffic);
  endpoint snap >2 km falls back to direct corridor.
- LGA coordinates absent (state centroids); seeded units around Lagos only.
- Install card currently in requester Profile only.
- Native Android/iOS apps not built (PWA/Capacitor path identified, not done).
- Figma extra state frames (signup/forgot/loading/empty/error) blocked by
  Starter MCP rate limit; script prepared, frames not yet added.

## 16. Repository layout

```
/server.ts          demo-mode single process (memory engine + Vite + WS)
/apps/api           Fastify REST + auth + RBAC        (full stack)
/apps/gateway       WebSocket gateway                (full stack)
/apps/worker        matching, timers, watchdog, outbox relay, SMS dispatch
/apps/sms-sim       simulated SMS gateway
/apps/web           React PWA (all four roles) + public/ manifest, SW, icons
/packages/shared    Zod schemas, protocol, scoring, Nigeria/hospitals data,
                    session cookie, reconnecting socket
/packages/db        migrations 001–006, seed, queries, memory engine
/tools/simulator    load and chaos simulator, invariant checker
/scripts            bootstrap, db, load matrix, test report
/tests              Vitest suites incl. nigeria.test.ts
/docs               this PRD, architecture, decisions, acceptance, demo
/.github/workflows  Verify CI (native Postgres/PostGIS/Redis)
```

No Dockerfile or docker-compose file exists in this repository.
