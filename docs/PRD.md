# Emergency Dispatch & Live Tracking Platform

**Enhanced PRD, System Architecture, System Design and AI Build Prompts** | Version 2.0 | Built from PRD 1

## 1. How to use this document

Sections 2 to 17 are the specification: product requirements, architecture, data model, algorithms, protocols, tests and milestones. Section 18 contains copy-paste prompts that let you build the whole system phase by phase on any AI coding tool (Claude, ChatGPT, Gemini, Cursor, Copilot and so on). Build in the order given. Because you must explain every part of your code in a live review, each prompt also asks the AI to explain its decisions, and section 18 ends with a review-prep prompt.

## 2. Product overview

**Problem.** In an emergency, people do not know who to call, responders do not know who is closest, and nobody can see where help is.

**Vision.** A platform that matches a person in distress to the best available responder within seconds, keeps both sides informed through live tracking, and gives dispatchers complete visibility and an auditable record.

**Goals**

| ID | Goal | Measure |
| --- | --- | --- |
| G1 | Fast, correct matching | Assignment decided in under 2 s (p95) with 200 responders and 50 concurrent incidents |
| G2 | Zero double-assignment | 0 responders holding two active assignments, proven by test |
| G3 | Reliable live updates | No missed or duplicate events across forced disconnects and reconnects |
| G4 | Resilience | Responder dropping offline mid-incident is detected in under 60 s and the incident is reassigned |
| G5 | Least-privilege access | Every API route and WebSocket channel enforces role and ownership checks |

**Non-goals (out of scope):** real emergency-service integration, real SMS billing, native mobile apps (a responsive web app is used), real personal data, payments.

**Personas**

| Persona | Who | Main needs |
| --- | --- | --- |
| Requester | Person in distress | Send help fast with minimal typing, see help approaching, cancel if safe |
| Responder | Ambulance, fire or police unit | Receive offers, accept or decline, navigate, update status, stay reachable |
| Dispatcher | Control-room operator | See every incident and unit live, intervene manually, review audit trail |
| Admin | Platform owner (supporting role) | Manage users and responder units, view system health |

## 3. Functional requirements

| ID | Requirement | Acceptance criteria |
| --- | --- | --- |
| FR-1 | Requester creates a help request with emergency type, optional note and live GPS location | Request stored with PostGIS point; duplicate submits with same Idempotency-Key create one incident |
| FR-2 | Emergency types map to required capabilities (for example medical\_cardiac requires ambulance with oxygen) | Mapping stored in config table; unit tests cover every type |
| FR-3 | Matching engine ranks available responders by distance, availability and capability and offers the incident to the best one | Hard filters then weighted score (section 7); decision recorded with score breakdown |
| FR-4 | Responder accepts or declines within an offer window (default 20 s) | Accept moves incident to assigned; decline or timeout triggers automatic offer to next best |
| FR-5 | Rematch excludes responders who already declined or timed out for that incident | Verified by test; after candidates are exhausted the incident becomes unmatched and alerts the dispatcher |
| FR-6 | Responder status lifecycle: en\_route, on\_scene, completed, plus cancel | Only legal transitions allowed (section 9); illegal ones return 409 |
| FR-7 | Responder streams location every 2 to 5 s while on an incident | Requester and dispatcher see a moving marker with smoothed animation |
| FR-8 | Requester live tracking page: status, responder unit, ETA, map | Updates arrive in under 1 s; survives reconnect |
| FR-9 | Dispatcher dashboard: map of all units and incidents, filterable list, status counts | Updates live; filters by status, type, severity |
| FR-10 | Dispatcher manual actions: force-assign, reassign, cancel, resolve | Each action audited with actor and reason |
| FR-11 | Append-only audit log of every state change, offer, decision and access to sensitive data | Not editable through any API; searchable by incident, actor, date |
| FR-12 | SMS fallback when a responder connection drops (simulated gateway) | Message with secure accept/decline link stored in sms\_outbox and visible in dispatcher UI; link works without the app socket |
| FR-13 | Offline detection mid-incident | Heartbeat loss triggers SMS, then grace period, then automatic reassignment |
| FR-14 | Role-based access control | Matrix in section 13 enforced in REST and WebSocket layers |
| FR-15 | Simulator generates N responders moving on realistic paths and M incidents | CLI flags for counts, speed, city bounding box, failure injection |
| FR-16 | Requester can cancel before arrival | Responder is released and notified |

## 4. Non-functional requirements

| Area | Requirement |
| --- | --- |
| Performance | Match decision p95 under 500 ms typical and always under 2 s in the demo; location ingest at 200 units x 1 update per 3 s (about 70 writes/s) without lag |
| Correctness | All assignment mutations are atomic and conditional; no reliance on in-memory state for correctness |
| Availability | API and gateway are stateless and horizontally scalable; Redis loss degrades gracefully (rebuild from Postgres) |
| Security | JWT auth, bcrypt or argon2 passwords, input validation with a schema library, rate limiting, CORS allow-list, signed single-use SMS links, secrets from environment |
| Privacy | Test data only; requester sees only unit code and first name of responder; precise requester location hidden from unassigned responders |
| Observability | Structured JSON logs with correlation IDs, Prometheus metrics (match latency, offers, declines, timeouts, WS connections, event lag), health endpoints |
| Time | All timestamps UTC; offer deadlines are stored in the database, not only in timers |

## 5. Technology stack and justification

| Layer | Choice | Why |
| --- | --- | --- |
| Language | TypeScript on Node.js 22 | One language across API, workers, web and simulator; strong typing for state machines. Go is a valid alternative if you know it better |
| API framework | Fastify | Fast, schema validation built in, good WebSocket plugin support |
| Database | PostgreSQL 16 + PostGIS | Source of truth; GiST spatial indexes; transactional guarantees for the race-condition requirement |
| Cache and coordination | Redis 7 | GEO index for hot responder positions, pub/sub fan-out between gateway nodes, delayed jobs, short locks, presence TTLs |
| Jobs and timers | BullMQ (on Redis) | Delayed jobs for offer timeouts and watchdogs; retries; survives restarts |
| WebSockets | ws library with a custom resume protocol | Full control over sequencing and replay (Socket.IO would hide the details you are judged on) |
| Frontend | React + Vite + TypeScript, MapLibre GL or Leaflet with OpenStreetMap tiles | No API key needed; responsive PWA covers all three roles |
| Validation | Zod | Shared schemas between client and server |
| Query layer | Kysely or plain SQL via pg | Spatial and locking SQL is easier to control than with a heavy ORM |
| Testing | Vitest, Testcontainers, k6 or a custom Node load script | Real Postgres and Redis in tests |
| Packaging | Docker Compose | One command to run Postgres, Redis, API, worker, web |

## 6. System architecture

```
+-------------------+   +--------------------+   +----------------------+
| Requester web app |   | Responder web app  |   | Dispatcher dashboard |
+---------+---------+   +---------+----------+   +----------+-----------+
          | HTTPS + WSS           | HTTPS + WSS             | HTTPS + WSS
          +-----------------------+-------------------------+
                                  |
                        +---------v----------+
                        |   Reverse proxy    |  (Caddy/Nginx, TLS)
                        +----+----------+----+
                             |          |
               +-------------v--+   +---v----------------+
               |  API service   |   |  WS gateway (N)    |
               |  REST + auth   |   |  auth, channels,   |
               |  RBAC, writes  |   |  resume, fan-out   |
               +---+--------+---+   +---+-----------+----+
                   |        |           |           |
                   |        +-----------+-----------+
                   |                    |   Redis: pub/sub, GEO, presence,
                   |                    |   BullMQ queues, rate limits
          +--------v----------+   +-----v--------------------+
          | PostgreSQL+PostGIS|<--+ Worker service           |
          | truth, events,    |   | matching, timeouts,      |
          | outbox, audit     |   | watchdog, outbox relay,  |
          +-------------------+   | SMS dispatch             |
                                  +------+-------------------+
                                         |
                                  +------v-------+
                                  | SMS gateway  |  (simulated HTTP service)
                                  +--------------+

   Simulator (CLI) drives responders and incidents through the same public API and WS
```

**Component responsibilities**

| Component | Responsibility |
| --- | --- |
| API service | Authentication, validation, RBAC, all state-changing commands (create incident, accept, decline, status change), snapshot endpoints. Writes state and an event row in one transaction |
| WS gateway | Authenticates sockets, manages channel subscriptions, replays missed events, pushes live events, ingests responder location frames. Holds no business state |
| Worker service | Runs matching jobs, offer timeouts, presence watchdog, outbox relay (publishes committed events to Redis), SMS sending |
| PostgreSQL + PostGIS | Authoritative data, spatial queries, row locks, unique constraints, event log, audit log |
| Redis | Fast location cache (GEO), presence keys with TTL, pub/sub between nodes, BullMQ |
| SMS gateway (simulated) | Accepts send requests, records them, exposes an outbox view and a link-click endpoint |

**End-to-end flow**

1. Requester posts a request. API validates, creates the incident (status pending) and an event in one transaction, and enqueues a match job.
2. Worker picks the job, takes the incident row lock, runs the matching pipeline (section 7) and claims the top candidate atomically (section 8).
3. The offer is written (assignment status offered, expires\_at set), an offer event is created, and a delayed timeout job is queued.
4. The outbox relay publishes the event; the gateway pushes it to that responder’s channel. If the responder is not connected, SMS fallback fires.
5. Responder accepts. A conditional update flips the assignment to accepted, the responder to busy and the incident to assigned.
6. Responder streams location frames. Gateway writes to Redis GEO, applies latest-wins, and fans the position out to the incident channel (requester and dispatcher).
7. Responder moves through en\_route, on\_scene and completed. Each change is a transactional command that writes an event and an audit row.
8. If the responder declines, times out or goes offline, the worker releases them and re-runs matching, excluding that responder.

## 7. Matching engine design

**Pipeline**

1. Load the incident and its required capabilities (from the type mapping).
2. Candidate search with expanding rings: 3 km, then 8, 20 and 50 km. Stop at the first ring that yields at least 5 candidates after hard filtering. Use PostGIS `ST_DWithin` plus KNN ordering (`<->`) against the GiST index. Redis `GEOSEARCH` can pre-select candidates when responder count grows, but Postgres remains the authority at claim time.
3. Hard filters: status is available, connection is connected (heartbeat younger than 15 s), required capabilities are a subset of responder capabilities, responder has not declined or timed out for this incident.
4. Scoring (higher is better):

```
score = 100 * ( wD*D + wC*C + wF*F + wL*L )

D = 1 - min(distance_m / maxRadius, 1)           nearer is better
C = share of preferred capabilities matched       for example ALS, oxygen
F = 1 - min(location_age_s / 30, 1)               fresher position is better
L = min(idle_minutes / 30, 1)                     spreads load across units

Default weights   : wD=0.60 wC=0.25 wF=0.10 wL=0.05
Severity 3 weights: wD=0.75 wC=0.20 wF=0.05 wL=0.00
```

5. Sort by score, tie-break by shorter distance, then older idle time, then responder id (deterministic).
6. Try the claim on candidate 1; if the conditional update affects 0 rows (someone else took them), move to candidate 2. Store the top 5 with score breakdowns in the offer event for auditability.
7. If no candidate, mark the incident unmatched, notify dispatchers, and retry every 10 s for 2 minutes before escalating.

**Complexity.** The GiST index keeps the spatial search near O(log n) plus k results, so 200 or 20,000 responders behave similarly. Scoring is applied to at most 50 rows.

**Contention policy.** Match jobs run through a queue with limited concurrency (default 8). Higher severity jobs get higher BullMQ priority, so a severity 3 incident is processed before older severity 1 jobs.

## 8. Concurrency and race-condition design

Three independent layers protect against two incidents grabbing one responder.

**Layer 1: atomic conditional claim (primary).**

```sql
BEGIN;
  SELECT id FROM incidents WHERE id = $incident FOR UPDATE;          -- serialise per incident
  -- verify incident.status IN ('pending','matching')
  UPDATE responders
     SET status = 'reserved', version = version + 1
   WHERE id = $responder AND status = 'available' AND conn_state = 'connected'
  RETURNING id;                                                       -- 0 rows => lost the race, try next
  INSERT INTO assignments (incident_id, responder_id, status, attempt_no, score, distance_m, offered_at, expires_at)
  VALUES ($incident, $responder, 'offered', $n, $score, $dist, now(), now() + interval '20 seconds');
  UPDATE incidents SET status = 'offered', current_assignment_id = $assignment WHERE id = $incident;
  INSERT INTO incident_events (incident_id, seq, type, payload) VALUES (...);   -- seq from incidents.event_seq
  INSERT INTO audit_log (...);
COMMIT;
```

**Layer 2: database constraint (safety net).** A partial unique index guarantees at most one live assignment per responder and one live offer per incident, even if application code has a bug:

```sql
CREATE UNIQUE INDEX uniq_live_assignment_per_responder
  ON assignments (responder_id) WHERE status IN ('offered','accepted','en_route','on_scene');
CREATE UNIQUE INDEX uniq_live_assignment_per_incident
  ON assignments (incident_id) WHERE status IN ('offered','accepted','en_route','on_scene');
```

**Layer 3: idempotent, conditional transitions.** Accept, decline and timeout are all `UPDATE assignments SET status = ... WHERE id = $id AND status = 'offered'`. Exactly one of them can win. If a responder taps Accept at the same moment the timeout job fires, one update returns a row and the other returns zero, and the loser gets a clear 409 with the current state.

**Other guards**

- Optimistic version column on responders for dispatcher manual edits.
- Idempotency-Key on incident creation and on accept/decline calls.
- Timeout jobs are only a trigger. Correctness comes from `expires_at` checked in SQL, so a late or duplicated job is harmless.
- Never hold a transaction open across network calls (SMS, WebSocket).

**Race scenarios you must test:** (a) 2 incidents, 1 responder, simultaneous; (b) 50 incidents, 10 responders, simultaneous; (c) accept vs timeout at the same millisecond; (d) decline and dispatcher reassign at once; (e) responder disconnects while accepting; (f) duplicate accept requests.

## 9. State machines

**Incident:** `pending -> matching -> offered -> assigned -> en_route -> on_scene -> resolved`. Side exits: `offered -> matching` (decline or timeout), `assigned/en_route/on_scene -> matching` (responder lost), `any non-terminal -> cancelled`, `matching -> unmatched -> matching` (retry). Terminal states: resolved, cancelled.

**Assignment:** `offered -> accepted | declined | timed_out | cancelled`; `accepted -> en_route -> on_scene -> completed`; `accepted/en_route/on_scene -> failed_offline | cancelled`.

**Responder:** `offline <-> available -> reserved -> busy -> available`. Reserved returns to available on decline, timeout or cancel.

Implement transitions as a single pure function `canTransition(from, to, role)` with a table-driven unit test covering every pair.

## 10. Data model

```sql
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TYPE user_role AS ENUM ('requester','responder','dispatcher','admin');
CREATE TYPE responder_kind AS ENUM ('ambulance','fire','police');
CREATE TYPE responder_status AS ENUM ('offline','available','reserved','busy');
CREATE TYPE incident_status AS ENUM ('pending','matching','offered','assigned','en_route','on_scene','resolved','cancelled','unmatched');
CREATE TYPE assignment_status AS ENUM ('offered','accepted','declined','timed_out','en_route','on_scene','completed','cancelled','failed_offline');

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  role user_role NOT NULL,
  display_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE incident_types (
  code text PRIMARY KEY,                       -- e.g. medical_cardiac, fire_structure, crime_in_progress
  label text NOT NULL,
  responder_kind responder_kind NOT NULL,
  required_capabilities text[] NOT NULL DEFAULT '{}',
  preferred_capabilities text[] NOT NULL DEFAULT '{}',
  default_severity smallint NOT NULL CHECK (default_severity BETWEEN 1 AND 3)
);

CREATE TABLE responders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid UNIQUE REFERENCES users(id),
  unit_code text UNIQUE NOT NULL,
  kind responder_kind NOT NULL,
  capabilities text[] NOT NULL DEFAULT '{}',
  status responder_status NOT NULL DEFAULT 'offline',
  conn_state text NOT NULL DEFAULT 'disconnected',   -- connected | degraded | disconnected
  location geography(Point,4326),
  location_updated_at timestamptz,
  last_seen_at timestamptz,
  last_completed_at timestamptz,
  version integer NOT NULL DEFAULT 0
);
CREATE INDEX responders_location_gix ON responders USING GIST (location);
CREATE INDEX responders_caps_gin ON responders USING GIN (capabilities);
CREATE INDEX responders_avail_idx ON responders (status, conn_state);

CREATE TABLE incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_id uuid NOT NULL REFERENCES users(id),
  type_code text NOT NULL REFERENCES incident_types(code),
  severity smallint NOT NULL CHECK (severity BETWEEN 1 AND 3),
  note text,
  location geography(Point,4326) NOT NULL,
  status incident_status NOT NULL DEFAULT 'pending',
  current_assignment_id uuid,
  event_seq integer NOT NULL DEFAULT 0,          -- per-incident event counter
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  UNIQUE (requester_id, idempotency_key)
);
CREATE INDEX incidents_location_gix ON incidents USING GIST (location);
CREATE INDEX incidents_active_idx ON incidents (status) WHERE status NOT IN ('resolved','cancelled');

CREATE TABLE assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id uuid NOT NULL REFERENCES incidents(id),
  responder_id uuid NOT NULL REFERENCES responders(id),
  status assignment_status NOT NULL,
  attempt_no integer NOT NULL,
  score numeric(6,2),
  distance_m numeric(10,1),
  score_breakdown jsonb,
  offered_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  responded_at timestamptz,
  decline_reason text
);
-- plus the two partial unique indexes from section 8

CREATE TABLE incident_events (                   -- replayable, per-incident ordered, doubles as outbox
  id bigserial PRIMARY KEY,
  incident_id uuid NOT NULL REFERENCES incidents(id),
  seq integer NOT NULL,
  type text NOT NULL,
  payload jsonb NOT NULL,
  actor_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  UNIQUE (incident_id, seq)
);

CREATE TABLE audit_log (                         -- append-only: revoke UPDATE/DELETE from the app role
  id bigserial PRIMARY KEY,
  actor_id uuid,
  actor_role user_role,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid,
  before jsonb,
  after jsonb,
  ip inet,
  correlation_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_entity_idx ON audit_log (entity_type, entity_id, created_at);

CREATE TABLE sms_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  responder_id uuid NOT NULL REFERENCES responders(id),
  incident_id uuid REFERENCES incidents(id),
  assignment_id uuid REFERENCES assignments(id),
  body text NOT NULL,
  token_hash text NOT NULL,                      -- hash of single-use accept/decline token
  status text NOT NULL DEFAULT 'queued',         -- queued | sent | clicked | expired
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE location_breadcrumbs (              -- downsampled trail for replay, not every frame
  responder_id uuid NOT NULL,
  incident_id uuid,
  geom geography(Point,4326) NOT NULL,
  recorded_at timestamptz NOT NULL
);
CREATE INDEX breadcrumbs_idx ON location_breadcrumbs (incident_id, recorded_at);
```

Seed `incident_types` with at least: medical\_cardiac (ambulance, requires oxygen), medical\_general (ambulance), accident\_injury (ambulance), fire\_structure (fire, requires ladder), fire\_small (fire), crime\_in\_progress (police), crime\_report (police), each with a default severity.

## 11. Real-time (WebSocket) design

**Message envelope**

```json
{ "v": 1, "ch": "incident:<uuid>", "seq": 12, "type": "assignment.accepted", "ts": "2026-11-27T10:15:02Z", "data": { } }
```

**Channels.** `incident:<id>` (requester who owns it, assigned responder, dispatchers), `responder:<id>` (that responder only: offers, cancellations), `dispatch:all` (dispatchers only: incident and unit summaries). Location frames use a separate ephemeral type that carries `locSeq` and is never replayed.

**Client to server frames:** `auth` (short-lived WS ticket obtained from REST), `subscribe` with a `resume` map of last seen `seq` per channel, `ack`, `ping`, `loc` (responder only: lat, lng, heading, speed, accuracy, locSeq).

**Guarantees and how they are achieved**

| Problem | Solution |
| --- | --- |
| Lost publish after commit | Transactional outbox: the event row is written in the same transaction as the state change; the relay publishes rows where `published_at IS NULL` in per-incident `seq` order and then marks them |
| Missed events during disconnect | On reconnect the client sends its last `seq` per channel; the gateway replays `seq > last` from `incident_events`, then sends `resume_complete` and switches to live |
| Duplicates | Client keeps `lastSeq` per channel and drops any frame with `seq <= lastSeq`; reducers are idempotent |
| Gaps | If a live frame arrives with `seq > lastSeq + 1`, the client pauses live handling and requests replay for the missing range |
| Replay too large or history pruned | Gateway sends `resync_required`; client fetches a REST snapshot that includes `asOfSeq`, then continues from there |
| Dispatcher feed across many incidents | On every reconnect the dispatcher client loads the full active-incident snapshot first, then applies live events newer than the snapshot |
| Out-of-order GPS | Latest-wins using `locSeq`; stale frames dropped |
| Dead connections | App-level ping every 5 s from the client; server closes after 15 s of silence; client reconnects with exponential backoff, full jitter, cap 15 s |
| Slow consumers | Per-socket send buffer limit; if exceeded, close with a code that makes the client resync |
| Multi-node fan-out | Gateways subscribe to Redis pub/sub channels; any node can serve any user |
| Token expiry on long sockets | Gateway closes with an auth-expired code; client refreshes token and resumes |

**Location pipeline.** Responder `loc` frame to gateway, which validates, writes Redis `GEOADD` and a presence heartbeat, then publishes the position to the incident channel when the responder has an active assignment. A background flush writes the latest position to `responders.location` every 5 s, and breadcrumbs are stored every 10 s during an incident. The client interpolates between frames so the marker moves smoothly.

## 12. Offline detection and SMS fallback

**Presence.** Every ping or location frame refreshes the Redis key `presence:<responderId>` (TTL 15 s) and updates `last_seen_at`. The watchdog worker runs every 2 s.

| Elapsed since last heartbeat | State | Action |
| --- | --- | --- |
| over 15 s | degraded | Mark conn\_state degraded; excluded from new matching |
| over 15 s with a pending offer | degraded | Send SMS with signed accept/decline link immediately; offer window continues |
| over 30 s while on an incident | degraded | Send SMS check-in; notify dispatcher |
| 55 s or more while on an incident | disconnected | Mark assignment failed\_offline, set responder offline, notify requester (“finding another unit”), re-run matching excluding this unit |
| heartbeat returns | connected | Resume channels via replay; if the incident was already reassigned, tell the responder to stand down |

All thresholds are environment variables. Make the watchdog idempotent so it can run on several workers.

**SMS link.** Token is random 32 bytes, stored only as a hash, single use, expires with the offer, and is scoped to one assignment and one action pair (accept or decline). `GET /sms/r/:token` shows a minimal confirm page and calls the same accept or decline command as the app, so race protection is identical. The simulated gateway is a small HTTP service that records every message and exposes `GET /sms/outbox` for the dispatcher UI.

## 13. Role-based access control

| Resource | Requester | Responder | Dispatcher | Admin |
| --- | --- | --- | --- | --- |
| Create incident | Yes | No | Yes (on behalf) | Yes |
| View incident | Own only | Only incidents currently or previously assigned to them | All | All |
| See responder live location | Only for own incident while assigned | Self | All | All |
| See requester precise location | Self | Only after accepting | All | All |
| Accept or decline offer | No | Own offers only | No | No |
| Change assignment status | No | Own assignment, legal transitions | Any, with reason | Any |
| Force assign or reassign | No | No | Yes | Yes |
| Cancel incident | Own, before on\_scene | No | Yes | Yes |
| Read audit log | No | No | Yes | Yes |
| Manage users and units | No | No | No | Yes |
| Subscribe to dispatch:all | No | No | Yes | Yes |

Enforce in three places: route-level role guard, resource-level ownership check in the service layer (never trust IDs from the client), and channel-level authorisation in the WebSocket gateway on every subscribe. Add a test per matrix cell. Return 404 rather than 403 for resources a user should not know exist.

## 14. REST API surface

| Method and path | Role | Purpose |
| --- | --- | --- |
| POST /auth/login, /auth/refresh, /auth/logout | Public | JWT access (15 min) and refresh (7 days, rotating) |
| POST /auth/ws-ticket | Any | Short-lived single-use ticket for WebSocket auth |
| POST /incidents | Requester, Dispatcher | Create incident (Idempotency-Key header) |
| GET /incidents/:id | Scoped | Snapshot with `asOfSeq` |
| POST /incidents/:id/cancel | Requester, Dispatcher | Cancel |
| GET /incidents | Dispatcher | Filterable, paginated list |
| POST /offers/:assignmentId/accept | Responder | Accept offer |
| POST /offers/:assignmentId/decline | Responder | Decline with reason |
| POST /assignments/:id/status | Responder, Dispatcher | en\_route, on\_scene, completed |
| POST /incidents/:id/reassign | Dispatcher | Manual reassignment with reason |
| POST /incidents/:id/force-assign | Dispatcher | Assign a chosen unit |
| PUT /responders/me/availability | Responder | Go on or off duty |
| GET /responders | Dispatcher | Unit list with status and last seen |
| GET /audit | Dispatcher, Admin | Query audit log |
| GET /sms/outbox | Dispatcher | Simulated SMS messages |
| GET /sms/r/:token, POST /sms/r/:token | Public with token | SMS accept or decline |
| GET /healthz, /readyz, /metrics | Internal | Health and Prometheus metrics |

Use consistent error bodies: `{ "error": { "code": "OFFER_EXPIRED", "message": "...", "currentState": { } } }`. Conflicts return 409; validation errors return 422.

## 15. Frontend specification

- **Requester screen:** a single “Get help” flow: pick emergency type (icons), confirm location (auto GPS with manual pin fallback), optional note, send. After sending: status timeline (finding unit, unit assigned, on the way, arrived), unit code, ETA, live map with responder and requester markers, cancel button. Offline banner and automatic resync.
- **Responder screen:** large availability toggle, incoming offer card with countdown ring, incident type, distance, accept and decline buttons. After accepting: map with route line, status buttons (en route, on scene, completed), connection indicator. Uses the browser Geolocation API, plus a “simulate movement” switch for demos.
- **Dispatcher dashboard:** full-screen map with unit markers colour-coded by status and incident markers by severity; left list of active incidents with status chips; right detail drawer with timeline, assignment history, score breakdown and manual actions; tabs for audit log and SMS outbox; header counters (active incidents, available units, unmatched, average assignment time).
- **Cross-cutting:** shared TypeScript types, one WebSocket client class implementing section 11, responsive layouts, accessible contrast, large tap targets, light and dark mode.

## 16. Simulator

A Node CLI (`pnpm sim`) that drives the real API and WebSocket, so it tests the real system.

- Flags: `--responders 200 --incidents 50 --city lagos --speed 1x --seed 42 --chaos on`.
- Responders: spawned inside a bounding box, given kinds and capabilities from a weighted distribution, move toward the incident once they accept, and send `loc` frames every 3 s.
- Behaviour model: accept 85 percent, decline 10 percent, ignore 5 percent (to trigger timeouts), reaction delay 1 to 8 s.
- Chaos mode: randomly kill sockets, pause heartbeats, drop a responder mid-incident, duplicate requests, send stale frames.
- Incident generator: Poisson arrivals, or burst mode that fires all incidents at once.
- Report: JSON and console output with match latency percentiles, declines, timeouts, reassignments and invariant results.
- Invariant checker, run after the simulation: no responder with two live assignments, no incident with two live assignments, event sequences contiguous per incident, every incident ends resolved, cancelled or unmatched.

## 17. Testing, success criteria and milestones

**Test layers**

| Layer | Examples |
| --- | --- |
| Unit | Scoring function, ring expansion, state-transition table, token signing, RBAC guards |
| Integration (real Postgres and Redis) | Claim query under concurrency, accept vs timeout, decline then rematch, outbox relay ordering |
| Race tests | Scenarios (a) to (f) from section 8, repeated 100 times each, asserting invariants |
| Reconnect tests | Kill socket mid-stream, reconnect, assert no duplicates and no gaps; force `resync_required`; token expiry during socket life |
| Offline tests | Stop heartbeats mid-incident, assert SMS, then reassignment within 60 s |
| Security tests | One test per RBAC matrix cell, WS subscribe to a forbidden channel, expired SMS token, replayed SMS token |
| Load | 200 responders and 50 concurrent incidents; record p50, p95, p99 match latency; location ingest at 70 frames per second |

**Success criteria (from the original PRD, made measurable)**

| Criterion | Pass condition |
| --- | --- |
| 200 responders, 50 concurrent incidents, no incorrect assignments | Invariant checker reports zero violations over 10 consecutive runs with different seeds |
| Assignment under 2 s | p95 under 2 s, recorded in the test report |
| Offline mid-incident handled | Reassignment completes within 60 s in 100 percent of injected cases |

**Milestones**

| Phase | Output |
| --- | --- |
| 0 | Repo, Docker Compose, CI, lint, env handling |
| 1 | Schema, migrations, seed data, auth and RBAC |
| 2 | Responder presence, location ingest, geo queries |
| 3 | Matching engine, claim, offers, timeouts, rematch |
| 4 | WebSocket gateway with resume, outbox relay |
| 5 | Offline watchdog and simulated SMS |
| 6 | Requester, responder and dispatcher web apps |
| 7 | Simulator and invariant checker |
| 8 | Race, reconnect and offline tests; load test; test report |
| 9 | README, architecture diagram, demo script, review prep |

**Repository layout**

```
/apps/api          Fastify REST + auth + RBAC
/apps/gateway      WebSocket gateway
/apps/worker       matching, timers, watchdog, outbox relay, SMS dispatch
/apps/sms-sim      simulated SMS gateway
/apps/web          React app (requester, responder, dispatcher routes)
/packages/shared   Zod schemas, types, state machine, constants
/packages/db       migrations, seed, query helpers
/tools/simulator   load and chaos simulator, invariant checker
/docs              architecture diagram, test report, ADRs
docker-compose.yml, .env.example, README.md
```

## 18. AI build prompts

### 18.1 How to use these prompts

1. Open a new chat in your AI tool (or a new project or workspace). Paste the **Master context prompt** (18.2), then paste this entire PRD below it. In Cursor, Claude Code or Copilot, save the master prompt as a rules file (for example CLAUDE.md, AGENTS.md or .cursorrules) so every session starts with it.
2. Run the phase prompts (18.3) one at a time, in order. Start a fresh chat for each phase if the conversation gets long, and re-paste the master prompt plus the sections the phase names.
3. After each phase: run the tests, run the app, commit to Git, and only then continue. If something fails, use the repair prompt (18.4) with the exact error output.
4. Do not accept code you cannot explain. Each prompt ends with an explanation request; read it, and use the review-prep prompt (18.5) before your live review.
5. Prompts name PRD sections so the AI knows what to read. If your tool has a small context window, paste only those sections plus the data model (section 10).

### 18.2 Master context prompt (paste first, every time)

```
You are a senior backend and full-stack engineer building a production-quality demo of an Emergency Dispatch and Live Tracking Platform. Below this message I will paste the full PRD and architecture. Follow these rules for the whole project:

1. Follow the PRD exactly: stack, data model, state machines, WebSocket protocol, RBAC matrix. If you believe something should change, tell me why and wait for my approval before changing it.
2. Work one phase at a time. Never generate the whole project at once.
3. Correctness over cleverness. Every assignment state change must be an atomic conditional SQL update. Never depend on in-memory state for correctness. Timers are triggers only; deadlines live in the database.
4. TypeScript strict mode, Zod validation at every boundary, no any, structured JSON logging with correlation IDs.
5. Output complete files with their full paths. No placeholders such as "..." or "rest of code here".
6. Every phase ends with runnable tests and the exact commands to run the code and tests.
7. Use simulated or test data only. No real personal data, no real SMS or payment services.
8. After the code, add a section called Explain It To Me: the key design decisions, the trade-offs you made, and three hard questions a reviewer could ask me with strong answers.
9. If something is missing from the PRD, state your assumption in one line and continue.

Reply with the single word Ready and wait for Phase 0.
```

### 18.3 Phase prompts

**Phase 0: Project scaffold**

```
Phase 0. Read PRD sections 5, 6 and 17 (repository layout). Create a pnpm monorepo with the exact folder layout from the PRD: apps/api, apps/gateway, apps/worker, apps/sms-sim, apps/web, packages/shared, packages/db, tools/simulator, docs. Use TypeScript strict mode, ESLint, Prettier, Vitest, and a shared tsconfig. Create docker-compose.yml with PostgreSQL 16 with PostGIS, Redis 7, and services for api, gateway, worker, sms-sim and web, plus a .env.example with every variable (database URL, Redis URL, JWT secrets, offer timeout seconds, heartbeat thresholds, match concurrency). Add a config module that validates environment variables with Zod and fails fast. Add Fastify skeletons for api, gateway and sms-sim with /healthz and /readyz that check Postgres and Redis. Add a GitHub Actions workflow that runs lint, typecheck and tests. Deliver all files, then the commands to start everything with one command and to verify the health endpoints.
```

**Phase 1: Database, auth and RBAC**

```
Phase 1. Read PRD sections 10, 13 and 14. In packages/db create SQL migrations for the full data model exactly as written (enums, tables, GiST and GIN indexes, both partial unique indexes from section 8, outbox columns on incident_events). Add a migration runner and a seed script that creates: 1 admin, 2 dispatchers, 5 requesters, 20 responder users with responder units across ambulance, fire and police with varied capabilities, and the incident_types table from section 10. Revoke UPDATE and DELETE on audit_log from the application database role. In apps/api implement: login, refresh with rotating refresh tokens, logout, argon2 password hashing, JWT access tokens, and a ws-ticket endpoint that issues single-use 30 second tickets stored in Redis. Implement route-level role guards, a reusable ownership-check helper, and an audit helper that writes audit_log rows inside the caller's transaction. Add rate limiting on auth routes. Write tests proving each cell of the RBAC matrix in section 13 that exists at this phase, including that unauthorised access to another user's incident returns 404.
```

**Phase 2: Presence, location ingest and geospatial queries**

```
Phase 2. Read PRD sections 7, 11 and 12. Implement in packages/db a typed function findCandidates(incident, radiusMeters, requiredCapabilities, excludeResponderIds, limit) using ST_DWithin plus KNN ordering on the GiST index, returning distance and location age. Implement a Redis location module: GEOADD on each location frame, a presence key with 15 second TTL, and a background flush that writes the latest position to responders.location every 5 seconds. Implement REST for responders to go on or off duty (status available or offline) and a dispatcher endpoint listing responders. Use EXPLAIN ANALYZE in a test or script with 20,000 seeded responders to prove the spatial query uses the GiST index and returns in a few milliseconds; include the output in docs. Write unit tests for ring expansion and for the capability subset filter. Explain why Postgres remains the authority even though Redis GEO exists.
```

**Phase 3: Matching, claim, offers, timeouts and rematch**

```
Phase 3. Read PRD sections 7, 8 and 9. In apps/worker implement the matching engine: a BullMQ queue for match jobs with configurable concurrency and priority by severity; the ring search, hard filters and scoring function from section 7 with the exact weights, written as a pure, unit-tested function; and the transactional claim from section 8 (lock the incident row with FOR UPDATE, conditional UPDATE on the responder, insert the assignment, bump incidents.event_seq, insert the incident event and audit row, all in one transaction). Implement the REST commands in apps/api: create incident (with Idempotency-Key), accept, decline, status changes, cancel, dispatcher reassign and force-assign. Every transition must use a conditional UPDATE with a WHERE status clause and return 409 with the current state if it affects zero rows. Implement the offer timeout as a delayed BullMQ job that performs the same conditional update, so accept and timeout can never both succeed. Implement automatic rematch excluding previously declined or timed-out responders, and the unmatched retry loop. Implement the pure canTransition function with a table-driven test of every state pair. Then write the race tests for scenarios (a) to (f) in section 8 using real Postgres and Redis (Testcontainers), repeating each 100 times and asserting no responder or incident ever has two live assignments.
```

**Phase 4: WebSocket gateway with resume and outbox relay**

```
Phase 4. Read PRD section 11 carefully. In apps/gateway implement the ws server: authenticate with the single-use ticket, enforce channel authorisation per the RBAC matrix on every subscribe, support the frames auth, subscribe with a resume map, ack, ping and loc, and the server messages event, resume_complete, resync_required and error. Implement replay from incident_events using seq greater than the client's last seq, a REST snapshot endpoint that returns asOfSeq, per-socket backpressure limits and a heartbeat that closes silent sockets after 15 seconds. In apps/worker implement the transactional outbox relay: publish unpublished incident_events to Redis pub/sub in per-incident seq order and mark published_at; make it safe to run on several workers. Gateways subscribe to Redis and fan out to their sockets. Ephemeral location frames use latest-wins with locSeq and are never replayed. In packages/shared write a framework-agnostic ReconnectingSocket client class: exponential backoff with full jitter capped at 15 seconds, last-seq tracking per channel, duplicate dropping, gap detection with replay request, automatic snapshot resync, and token refresh on auth-expired close. Write reconnect tests that kill the socket mid-stream and assert zero duplicates and zero gaps, and a test that forces resync_required.
```

**Phase 5: Offline detection and SMS fallback**

```
Phase 5. Read PRD section 12. In apps/worker implement the presence watchdog that runs every 2 seconds and is safe to run on multiple workers: mark degraded after 15 seconds of silence; send an SMS immediately if a pending offer exists; send a check-in SMS after 30 seconds on an incident; after 55 seconds on an incident mark the assignment failed_offline, set the responder offline, notify the requester and dispatchers, and rematch excluding that unit. Handle the responder returning (stand down if already reassigned). Implement apps/sms-sim as a separate HTTP service that accepts send requests, stores messages, and serves GET /sms/outbox. Implement single-use signed accept and decline links (32 random bytes, hash stored, expires with the offer) at GET and POST /sms/r/:token that call the same accept and decline commands as the app. Add tests: heartbeat stops mid-incident then SMS then reassignment within 60 seconds; reused token is rejected; expired token is rejected.
```

**Phase 6: Web apps (requester, responder, dispatcher)**

```
Phase 6. Read PRD sections 13 and 15. In apps/web build a responsive React and Vite TypeScript app with routes for requester, responder and dispatcher, protected by role. Use MapLibre GL or Leaflet with OpenStreetMap tiles (no API keys). Use the ReconnectingSocket from packages/shared with an idempotent event reducer (state derived from snapshot plus events). Requester: emergency type picker, GPS confirmation with manual pin fallback, send help, live timeline, ETA and smoothly animated responder marker, cancel button, offline banner. Responder: duty toggle, offer card with countdown from the server expires_at, accept and decline, status buttons, connection indicator, simulate-movement switch. Dispatcher: full map with colour-coded units and incidents, incident list with filters, detail drawer with timeline, score breakdown and assignment history, manual reassign and force-assign with required reason, audit log tab, SMS outbox tab, header counters. Add loading, error and empty states everywhere, large tap targets, and light and dark mode. Do not trust the client for permissions; hide UI by role but rely on the server.
```

**Phase 7: Simulator and invariant checker**

```
Phase 7. Read PRD section 16. In tools/simulator build the CLI with flags --responders, --incidents, --city, --speed, --seed, --burst and --chaos. It logs in as simulated users through the real API, opens real WebSockets, moves responders realistically toward incidents, sends loc frames every 3 seconds, and follows the behaviour model (accept 85 percent, decline 10 percent, ignore 5 percent, delay 1 to 8 seconds). Chaos mode kills sockets, pauses heartbeats, drops responders mid-incident, sends duplicate and stale requests. Seeded randomness so runs are reproducible. After the run, execute the invariant checker against the database: no responder or incident with two live assignments, contiguous event seq per incident, all incidents terminal or unmatched, and report match latency p50, p95 and p99, counts of declines, timeouts, reassignments and offline recoveries as JSON and a readable summary.
```

**Phase 8: Test report and load test**

```
Phase 8. Read PRD section 17. Create a repeatable test run that executes unit, integration, race, reconnect, offline and security suites, then the simulator with 200 responders and 50 concurrent incidents for 10 different seeds in normal and chaos modes. Generate docs/test-report.md automatically containing: environment details, every test suite with pass or fail counts, the six race scenarios with iteration counts, reconnect results (duplicates and gaps found, expected zero), offline reassignment times, load results with p50, p95 and p99 match latency against the 2 second target, and the invariant checker output for each seed. Add a Prometheus metrics endpoint and a short dashboard description for match latency, offers, declines, timeouts, WebSocket connections and outbox lag. If any criterion fails, diagnose and fix the root cause, not the test.
```

**Phase 9: Documentation and demo**

```
Phase 9. Write README.md with prerequisites, one-command setup, seeded demo accounts, how to run the simulator, how to run every test suite, and troubleshooting. Create docs/architecture.md with a Mermaid architecture diagram, a sequence diagram of create, match, offer, accept and track, a sequence diagram of offline detection and reassignment, and an ADR list (why Postgres is the authority, why the outbox, why per-incident seq, why custom WebSocket protocol, why ring search). Write a 5 minute demo script: start the stack, open the three roles side by side, run the burst simulation, kill a responder mid-incident, show reassignment, SMS outbox, audit log and the test report. List known limitations and what would change for real production use.
```

### 18.4 Repair prompt (use when a phase fails)

```
The phase I just ran fails. Here is the exact command I ran, the full error output, and the relevant file contents: [paste]. First explain the root cause in two or three sentences. Then give the minimal fix as complete changed files. Do not weaken or delete tests to make them pass. Tell me which PRD rule the bug would have violated, and add a regression test.
```

### 18.5 Review-prep prompt (use before your live review)

```
I must explain every part of this system in a live review. Act as a strict technical reviewer who has read the code. Ask me 25 questions in increasing difficulty covering: geospatial indexing and the ranking formula, the atomic claim and the partial unique indexes, accept versus timeout races, the transactional outbox, per-incident sequencing, replay and resync on reconnect, offline detection thresholds, RBAC enforcement on REST and WebSocket, the simulator invariants, and the load test results. Ask one question at a time, wait for my answer, grade it, point out gaps, and show the ideal answer. After every five questions, summarise my weak areas and point me to the exact files and PRD sections to revise.
```

### 18.6 Optional upgrade prompts

Use these only after the core demo passes.

- **Real routing and ETA:** replace straight-line distance with a routing engine (OSRM or Valhalla in Docker) for travel-time scoring, with a distance fallback if routing is unavailable.
- **Priority pre-emption:** allow a severity 3 incident to pre-empt a responder who is only en route to a severity 1 incident, with dispatcher approval and full audit.
- **Horizontal scale test:** run three gateway instances and two workers behind the proxy, repeat the reconnect and race tests, and report any difference.
- **Replay viewer:** a dispatcher page that replays a finished incident from events and breadcrumbs with a time slider.
