# Review guide

| Question | What to show |
| --- | --- |
| Can two incidents book the same unit? | The conditional reservation, per-incident row lock, and two partial unique indexes. Show both concurrent-request race cases. |
| What if Accept arrives when an offer expires? | The same persisted status and deadline choose one winner even if timeout triggers run late or repeat. |
| How does ranking work? | The expanding rings, hard capability and heartbeat filters, severity-specific weights, tie-break order, and stored top-five breakdown. |
| What if the worker crashes after commit? | The event exists in the outbox and the database scan recovers work whose queue wake-up was lost. |
| How does replay avoid missed or duplicated events? | Compare the last acknowledged cursor with the next sequence. Replay or fetch a snapshot when the window is too large. |
| What happens when a responder returns late? | The responder’s private channel replays the failed-offline stand-down event. The previous assignment cannot be accepted again. |
| How are permissions proven? | The 44 matrix tests plus requester cross-incident redaction and forbidden WebSocket subscription cases. |
| What performance did we measure? | Use the worst per-run p95 and the replacement-offer measurements in the generated report. Distinguish decision latency from human acceptance time. |

## Known limits

- This is a synthetic local demo in testing phase, not launched. SMS is simulated, map tiles come from OpenStreetMap, demo-mode data is in-memory and resets on restart. Hospital listings outside the verified set are labelled demo; no live bed/availability data.
- Routes/ETA come from the public OSRM service with a direct-corridor fallback; there is no live-traffic data, so Lagos ETAs are optimistic. Synthetic movement is demo-only.
- For production use, add managed secrets, TLS, replicated stores, backup and recovery exercises, telemetry retention controls, a supported routing provider, and a validated emergency-services integration.
- The Windows WSL 2 and macOS instructions are platform guidance. The full verification was executed on Linux.
