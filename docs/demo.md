# Five-minute demo

Before the timer, run `pnpm dev` for demo mode (http://127.0.0.1:3000, in-memory seeded data), or `pnpm bootstrap && pnpm db:reset` plus the full-stack processes for the PostgreSQL/Redis path. Open requester, dispatcher, and two responder tabs. Sign in as requester1, dispatcher1, responder1, and responder4. Put both ambulance units on duty and let their positions flush.

| Time | Action |
| --- | --- |
| 0:00–0:45 | Submit a medical incident near the seeded Lagos units. Show the dispatcher queue and the first offer’s score breakdown. |
| 0:45–1:30 | Accept in the first responder terminal, choose **En route**, and enable simulated movement. Show the requester’s live marker and ETA. |
| 1:30–2:40 | Close the active responder tab. Watch the dispatcher’s simulated SMS outbox and audit log. Wait for the watchdog to release and rematch the mission. |
| 2:40–3:30 | Accept the replacement offer. Advance to **On scene** and then **Completed**, or resolve from the dispatcher with an audit reason. |
| 3:30–4:15 | Show the requester’s resolved state, both assignment attempts, the check-in SMS, and the event sequence. |
| 4:15–5:00 | Start `pnpm sim --responders 200 --incidents 50 --seed 1 --burst --speed 4x`. While it runs, open [test-report.md](test-report.md) and explain the measured decision latency and invariant checks. |

The simulator runs longer when seeded responders ignore offers. The report contains the completed 20-run matrix. Run it ahead of a demo to have recorded output ready.
