# Architecture

Updated 2026-12-15. Testing phase — not launched or hosted.

## Two runtime modes

The same codebase runs two ways. Only the full stack uses PostgreSQL/Redis.

```mermaid
flowchart TB
    subgraph Demo["Demo mode — pnpm dev (server.ts, port 3000)"]
        Web1["React PWA + Leaflet"] -->|"/api REST"| Mem["Memory engine<br/>(seeded, resets on restart)"]
        Web1 <-->|WebSocket feed| Mem
        Mem --> OSRM1["Public OSRM routing<br/>(direct fallback)"]
    end
    subgraph Full["Full stack — CI / integration tests"]
        Web2["React PWA + Leaflet"] -->|REST| API["Fastify API :3100"]
        Web2 <-->|"v1 WebSocket protocol"| Gateway["WS gateway :3101"]
        Sim["Seeded simulator"] --> API
        Sim --> Gateway
        API --> PG[("PostgreSQL + PostGIS")]
        API --> Redis[("Redis 7")]
        Gateway --> PG
        Gateway <-->|"Pub/Sub, GEO, presence"| Redis
        Worker["BullMQ worker :3103"] --> PG
        Worker <--> Redis
        Worker -->|"Signed simulated request"| SMS["SMS simulator :3102"]
        SMS --> PG
        API --> OSRM2["Public OSRM routing"]
    end
```

No Docker, reverse proxy, or container tooling is used anywhere: CI installs
PostgreSQL 16 + PostGIS and Redis natively on the runner, and local full-stack
runs use native services. There is no Dockerfile or docker-compose file.

## Components

| Component | Responsibility |
| --- | --- |
| Web PWA (`apps/web`) | All four roles, mobile + laptop layouts, Leaflet/OpenStreetMap map in place with minimizable/resizable floating panel, installable (manifest + service worker; install UI in Profile only) |
| Demo server (`server.ts`) | Single process: memory engine, `/api` REST, WS feed, Vite middleware or built dist |
| API (`apps/api`) | Auth, validation, RBAC, state-changing commands, snapshots, coverage/geo, admin, audit, SMS outbox |
| WS gateway (`apps/gateway`) | Ticket auth, channel authorisation, replay/resync, live fan-out, location ingest; no business state |
| Worker (`apps/worker`) | BullMQ matching, offer timeouts, presence watchdog, outbox relay, SMS dispatch |
| SMS simulator (`apps/sms-sim`) | Records simulated messages, signed accept/decline links; no real SMS |
| PostgreSQL + PostGIS | Authoritative data, spatial queries, row locks, unique constraints, events/outbox, audit, Nigeria states/LGAs/hospitals |
| Redis 7 | GEO hot positions, presence TTLs, Pub/Sub fan-out, BullMQ, WS tickets, auth rate limits |
| OSRM (public) | Road route, distance, ETA, turn steps; direct-corridor fallback, no live traffic |
| Figma | Design source ("EDLTP Rescue Dispatch UI", 19 core frames); frontend tokens/effects rebuilt from it — not a runtime dependency |

## Create, offer, accept, track

```mermaid
sequenceDiagram
    participant R as Requester
    participant A as API
    participant P as PostgreSQL
    participant W as Worker
    participant G as Gateway
    participant U as Responder
    R->>A: Create SOS (type, state/LGA, GPS, Idempotency-Key)
    A->>P: Insert incident, event and audit atomically
    A-->>W: Enqueue match job
    W->>P: Expand PostGIS rings and rank units
    W->>P: Lock incident, conditionally reserve unit, persist offer and deadline
    W-->>G: Relay durable offer to responder channel
    G-->>U: Dispatch offer
    U->>A: Accept with Idempotency-Key
    A->>P: Conditionally accept unexpired offer and persist event
    W-->>G: Relay acceptance
    G-->>R: Accepted assignment + OSRM route/ETA
    U->>G: Location with locSeq
    G-->>R: Latest location
```

Demo mode runs the same flow inside the memory engine (nearest eligible unit,
dispatcher/admin can assign or reassign; requester does not pick a hospital).

## Offline reassignment

```mermaid
sequenceDiagram
    participant U as Assigned responder
    participant W as Watchdog
    participant P as PostgreSQL
    participant S as SMS simulator
    participant G as Gateway
    Note over U,W: Heartbeat stops
    W->>P: After 15 seconds, mark degraded
    W->>P: After 30 seconds, persist check-in SMS
    W->>S: Deliver simulated check-in
    W->>P: After 55 seconds, conditionally fail assignment and release unit
    W->>P: Rank and reserve replacement
    W-->>G: Relay offline and replacement events
    G-->>U: Stand-down event available on resume
```

## Sessions

Access JWT (15 min) is memory-only in the browser. The rotating refresh token
reaches browsers only as the `edltp_refresh` cookie (HttpOnly, SameSite=Lax,
Path=/api/auth, 7 days, Secure on HTTPS), so a page refresh silently restores
the session; logout revokes server-side and clears the cookie. Non-browser
clients receive the refresh token in the response body.

## Architecture decisions

| Decision | Rationale |
| --- | --- |
| PostgreSQL is authoritative (full stack) | Row locks, conditional SQL and two partial unique indexes preserve correctness across API and worker processes. Redis queues provide wake-up signals. |
| Memory-engine demo mode | One-command local preview on port 3000 with seeded data and no services to install; clearly not the production path. |
| Committed event outbox | A state change and its event share a transaction. The relay can republish after a crash, and stable sequence numbers make that safe. |
| Per-incident sequence | Contiguous replay per incident; aggregate responder/dispatcher feeds use persisted cursors. |
| Custom WebSocket protocol | Client acknowledges, detects gaps, replays, resyncs from scoped snapshot. |
| Expanding ring search | PostGIS index reduces candidates; ranking scores at most 50 units, conditional SQL confirms the claim. |
| Native services, no Docker | CI and local full stack install PostgreSQL/PostGIS/Redis natively; test isolation via separate databases and DB-qualified Pub/Sub topics. |
| Map in place, panel minimizes | Header/sidebar always visible on laptop and mobile; floating panel collapses/resizes instead of fullscreen map. |
| PWA over native apps (for now) | Add to Home Screen on Chrome/Safari from the same codebase; Capacitor/native only if background GPS/push demands it. |
| WebRTC voice, WS signaling | Matched parties only; server authorizes every `call` frame against the current assignment, relays to the callee role, logs outcome/duration. STUN by default, TURN via env. No media through the server, nothing recorded. |
| Public OSRM routing | Real road routes/ETA without an API key; direct fallback when routing is unavailable or endpoints snap too far. No live traffic. |

See [PRD.md](PRD.md) for the full specification and known limits, and
[DECISIONS.md](DECISIONS.md) for recorded decisions.
