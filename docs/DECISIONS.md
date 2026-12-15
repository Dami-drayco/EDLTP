# Decisions

## Native local services, no Docker

No Docker or container tooling is used in this project — there is no Dockerfile or docker-compose file. The full stack and CI use native PostgreSQL 16 with PostGIS (PostgreSQL 17 accepted locally) and Redis 7, with databases `dispatch`/`dispatch_test` and Redis DB 0/1. Earlier PRD drafts referenced Docker Compose, Testcontainers and similar tooling; PRD v3 (2026-12-15) removed those claims to match the code.

## Demo mode vs full stack

`pnpm dev` (`server.ts`, port 3000) runs a single-process in-memory engine with seeded demo data for local previews — no PostgreSQL/Redis, data resets on restart. The separate API/gateway/worker/SMS-simulator processes against native PostgreSQL+Redis are the correctness path exercised by CI and integration tests.

## Nigeria coverage

All 36 states + FCT (37) and 774 LGAs are first-class data (`packages/shared/src/nigeria.ts`, migration 006), selectable in the UI and stored/filterable on incidents. LGA coordinates are not included yet; seeded units remain around Lagos. Hospital listings outside the verified set are labelled demo.

## Design source and map behaviour

Figma ("EDLTP Rescue Dispatch UI", 19 core frames) is the design source; the frontend was rebuilt to its tokens: plain faded red `#D64541`, Inter, Phosphor icons, no green/dark mode/gradients, tap-SOS only. The map stays in its exact spot with header/sidebar visible — no fullscreen map; the floating panel minimizes/resizes (desktop) or collapses to a bottom bar (mobile).

## Sessions and PWA

Browser refresh tokens travel only in the httpOnly `edltp_refresh` cookie so page refresh stays logged in; logout revokes and clears it. The web app is an installable PWA (manifest + service worker offline shell); install UI lives only in Profile, never on main/admin pages.

## Authentication and access

Access JWTs use HS256 with a configured secret. Rotation uses a transactional delete and insert of SHA-256 refresh token digests. The PRD names a role priority ambiguity between the headline channel rules and the matrix; the more specific section 13 matrix controls authorization. Precise incident coordinates and notes are redacted from offers and previously assigned responders. Demo users use reserved .test addresses and a configured demo password.

## Assignment commands

Offer idempotency keys use a separate durable relation so that a retry can replay its successful action even when the assignment advances. Unmatched scheduling fields persist the next retry and escalation time in PostgreSQL. No preferred capabilities yields a zero capability component. Administrative force assignment uses an offer and requires the responder version shown in the dispatcher list.

## Channel sequencing

Incident feeds use `incidents.event_seq` and replay directly from incident events. Responder and dispatcher feeds aggregate events from multiple incidents, so the relay allocates a durable separate cursor per aggregate channel. An advisory session lock protects relay order while Redis publication runs outside an open SQL transaction. Retrying a relay reuses the durable cursor. The dispatcher loads a scoped snapshot before replay on each connection.

## Approved offline recovery deadline

Section 12 starts reassignment after 60 seconds without a heartbeat and runs the watchdog every two seconds. The acceptance criterion requires a replacement assignment within 60 seconds of disconnect. If the socket drops immediately after its last heartbeat, the watchdog cannot begin the reassignment before that deadline, and the matching queue still needs time to issue a replacement offer.

Decision: start offline reassignment after 55 seconds of silence, leaving five seconds for the two-second watchdog interval and the matching and delivery path. Keep the 15-second degraded and 30-second check-in thresholds. The user approved this change. The 60-second end-to-end acceptance limit still applies.

## Redis Pub/Sub isolation

Redis Pub/Sub is global even when command keys use different logical databases. Qualify event topics by the selected logical database so local development and test gateways cannot receive one another's events. The test suite verifies both topic identities and real replay on DB 1.
