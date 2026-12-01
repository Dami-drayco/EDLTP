# Architecture

```mermaid
flowchart LR
    Web["React + Leaflet workspaces"] -->|REST| API["Fastify API"]
    Web <-->|"v1 WebSocket protocol"| Gateway["WS gateway"]
    Sim["Seeded simulator"] --> API
    Sim --> Gateway
    API --> PG[("PostgreSQL + PostGIS")]
    API --> Redis[("Redis 7")]
    Gateway --> PG
    Gateway <-->|"Pub/Sub, GEO, presence"| Redis
    Worker["BullMQ dispatch worker"] --> PG
    Worker <--> Redis
    Worker -->|"Signed simulated request"| SMS["SMS simulator"]
    SMS --> PG
```

## Create, offer, accept, track

```mermaid
sequenceDiagram
    participant R as Requester
    participant A as API
    participant P as PostgreSQL
    participant W as Worker
    participant G as Gateway
    participant U as Responder
    R->>A: Create with Idempotency-Key
    A->>P: Insert incident, event and audit atomically
    A-->>W: Enqueue match job
    W->>P: Expand PostGIS rings and rank units
    W->>P: Lock incident, conditionally reserve unit, persist offer and deadline
    W-->>G: Relay durable offer to responder channel
    G-->>U: Dispatch offer
    U->>A: Accept with Idempotency-Key
    A->>P: Conditionally accept unexpired offer and persist event
    W-->>G: Relay acceptance
    G-->>R: Accepted assignment
    U->>G: Location with locSeq
    G-->>R: Latest location
```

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

## Architecture decisions

| Decision | Rationale |
| --- | --- |
| PostgreSQL is authoritative | Row locks, conditional SQL and two partial unique indexes preserve correctness across API and worker processes. Redis queues provide wake-up signals. |
| Committed event outbox | A state change and its event share a transaction. The relay can republish after a crash, and stable sequence numbers make that safe. |
| Per-incident sequence | It gives each incident contiguous replay. Aggregate responder and dispatcher feeds use their own persisted cursors. |
| Custom WebSocket protocol | The client explicitly acknowledges, detects gaps, replays, and resyncs from a scoped snapshot. |
| Expanding ring search | A PostGIS index reduces the initial candidate set. Ranking scores at most 50 units, then a conditional SQL update confirms the claim. |
| Native test isolation | Separate PostgreSQL databases, logical Redis databases, and DB-qualified Pub/Sub topics keep development and test events separate. |

See [DECISIONS.md](DECISIONS.md) for the approved offline threshold and other decisions.
