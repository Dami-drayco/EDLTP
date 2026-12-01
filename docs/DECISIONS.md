# Decisions

## Native local services

The uploaded PRD is preserved verbatim. It has a section 5 and no section 5.1. Its packaging row and several phase prompts reference container tooling. The direct project rules override those passages: use native PostgreSQL 16 with PostGIS and Redis 7, with PostgreSQL databases `dispatch` and `dispatch_test` and Redis databases 0 and 1. The user authorized proceeding on the existing PostgreSQL 17.12 and PostGIS 3.5.2 instance. PostgreSQL 16 remains the CI target. The local workspace uses ports 55432 and 56379.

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
