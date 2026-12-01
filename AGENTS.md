# Project rules for Codex

The project is the Emergency Dispatch and Live Tracking Platform. Read the relevant sections of docs/PRD.md before every task. It is the project specification. Where the uploaded PRD references container tooling, the user's explicit local-only rule takes precedence.

- Use PostgreSQL 16 with PostGIS and Redis 7 running natively. PostgreSQL 17 is approved for the current workspace. Never create, use, or suggest container tooling for this project.
- Use database dispatch and Redis DB 0 for development. Use dispatch_test and Redis DB 1 for tests. Clean test state between cases and never touch development data from tests.
- Load configuration from .env (copied from .env.example) and validate it with Zod at startup. Never commit secrets.
- Follow the specified stack, schema, state machines, WebSocket protocol, permissions, and thresholds. Record proposals and defaults in docs/DECISIONS.md.
- Use atomic conditional SQL updates for assignment state changes and persist deadlines. Timers only trigger checks.
- Enable TypeScript strict mode, avoid any, validate boundaries with Zod, and use structured JSON logs with correlation IDs.
- Fix failing tests at the root cause. Never weaken, delete, or skip a test to pass.
- Use simulated data only. Do not send real SMS, process payments, or store real personal data.
- Deliver complete, runnable files without placeholder code.
- Finish each phase by passing lint, typecheck, and all tests, updating docs/PROGRESS.md, and making one commit named phase N: <summary>.

Keep these commands working:

- pnpm install
- pnpm bootstrap
- pnpm db:reset
- pnpm dev
- pnpm lint && pnpm typecheck && pnpm test
- pnpm sim --responders 200 --incidents 50 --seed 1
